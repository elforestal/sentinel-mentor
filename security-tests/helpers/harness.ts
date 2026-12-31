/**
 * TEST STUB: a fake Gemini client and a throwaway server on a random port.
 * Nothing here loads .env, holds an API key, or contacts Google.
 */
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createSentinelServer, type GeminiClients } from '../../server/app.ts';
import { AuditLog } from '../../server/audit.ts';
import { LIMITS, type Limits } from '../../server/policy.ts';

export const STUB_REPLY = 'STUB REPLY (not from Gemini)';

interface StubChatRequest {
  contents: { role: string; parts: { text: string }[] }[];
  config: { abortSignal: AbortSignal };
}

/**
 * Pass `limits` to shorten times or lower counts. The rest stay real. With
 * `dev`, the real Vite development server is added, as in `npm run dev`.
 */
export async function startTestServer(
  limits: Partial<Limits> = {},
  { dev = false } = {}
) {
  /** What the server tried to send to Gemini. */
  const calls = {
    chat: 0,
    chatAborted: 0,
    lastChatContents: [] as StubChatRequest['contents'],
    liveConnect: 0,
    liveClosed: 0,
    liveInputs: [] as unknown[],
  };

  /** Switches that make the stub misbehave the way a slow Gemini would. */
  const stub = {
    /** The text reply starts, then never finishes. */
    chatHangs: false,
    /** Text requests fail with this error. */
    chatError: null as unknown,
    /** Voice setup fails with this error. */
    liveError: null as unknown,
    /** Makes the newest voice session report an error after it has started. */
    liveFails: (_err: unknown) => {},
    /** Voice setup waits for this promise. */
    liveSetup: Promise.resolve(),
    /** Makes the newest voice session send mentor speech to the server. */
    mentorSpeaks: () => {},
    /** Sends any voice event from the newest session, such as a transcript. */
    liveEvent: (_serverContent: object) => {},
  };

  // STUB: stands in for the Gemini text API.
  const stubChat = {
    models: {
      generateContentStream: async ({ contents, config }: StubChatRequest) => {
        calls.chat += 1;
        calls.lastChatContents = contents;
        if (stub.chatError) throw stub.chatError;
        config.abortSignal.addEventListener('abort', () => {
          if (stub.chatHangs) calls.chatAborted += 1;
        });
        return (async function* () {
          yield { text: STUB_REPLY };
          if (stub.chatHangs) {
            await new Promise((_resolve, reject) => {
              config.abortSignal.addEventListener('abort', () =>
                reject(new Error('STUB: aborted'))
              );
            });
          }
        })();
      },
    },
  };

  // STUB: stands in for the Gemini Live API.
  const stubLive = {
    live: {
      connect: async (options: {
        callbacks: {
          onmessage: (message: unknown) => void;
          onerror: (err: unknown) => void;
        };
      }) => {
        calls.liveConnect += 1;
        if (stub.liveError) throw stub.liveError;
        stub.liveFails = options.callbacks.onerror;
        stub.liveEvent = (serverContent) =>
          options.callbacks.onmessage({ serverContent });
        stub.mentorSpeaks = () =>
          stub.liveEvent({ outputTranscription: { text: STUB_REPLY } });
        await stub.liveSetup;
        return {
          sendRealtimeInput: (input: unknown) => calls.liveInputs.push(input),
          close: () => {
            calls.liveClosed += 1;
          },
        };
      },
    },
  };

  // A real audit log, in a temporary folder instead of the project's logs folder.
  const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-test-'));
  const auditFile = path.join(auditDir, 'audit.jsonl');
  const allLimits = { ...LIMITS, ...limits };
  const audit = new AuditLog(auditFile, allLimits.auditRepeatsPerMinute);

  const sentinel = createSentinelServer(
    {
      getChatClient: () => stubChat,
      getLiveClient: () => stubLive,
      isConfigured: () => true,
    } as unknown as GeminiClients,
    audit,
    allLimits
  );

  const { server } = sentinel;
  const vite = dev
    ? await (await import('../../server/devServer.ts')).addDevServer(sentinel)
    : null;

  // server.closeAllConnections() skips WebSockets, so track every socket.
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const host = `localhost:${port}`;
  const origin = `http://${host}`;

  return {
    port,
    calls,
    stub,
    host,
    origin,
    /** A real session cookie, so tests of other controls are not blocked. */
    cookie: await startSession({ port, host, origin }),
    audit,
    auditFile,
    auditText: () => fs.readFileSync(auditFile, 'utf8'),
    /** Cuts every open connection, as when a browser tab is closed. */
    dropConnections: () => {
      for (const socket of sockets) socket.destroy();
    },
    stop: async () => {
      // Voice connections finish closing after their sockets do, and then log
      // voice_ended. Wait for both, so the log is not deleted before that.
      const closed = Promise.all([
        new Promise((resolve) => server.close(resolve)),
        new Promise((resolve) => sentinel.voiceServer.close(resolve)),
      ]);
      for (const socket of sockets) socket.destroy();
      await closed;
      await vite?.close();
      // Only the temporary folder made above.
      fs.rmSync(auditDir, { recursive: true, force: true });
    },
  };
}

/** Starts a new session the way the page does. Returns "name=value". */
export async function startSession(app: { port: number; host: string; origin: string }) {
  const res = await request(app.port, {
    method: 'POST',
    path: '/api/session',
    headers: { Host: app.host, Origin: app.origin },
  });
  return (res.headers['set-cookie']?.[0] ?? '').split(';')[0];
}

/** Sends exactly these headers. fetch() would not let a test set Host. */
export function request(
  port: number,
  options: {
    method?: string;
    path: string;
    headers: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const payload =
      options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path,
        agent: false,
        headers: {
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...options.headers,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers })
        );
        // The connection was cut before the reply finished.
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/** Resolves with the first server message, or the refusal status and reason. */
export function openLive(
  port: number,
  options: { query?: string; headers: Record<string, string> }
): Promise<{ accepted: boolean; status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/live${options.query ?? ''}`,
      { headers: options.headers }
    );
    ws.on('message', (data) => {
      resolve({ accepted: true, status: 101, body: data.toString() });
      ws.close();
    });
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () =>
        resolve({ accepted: false, status: res.statusCode ?? 0, body })
      );
    });
    ws.on('error', reject);
  });
}

/** Waits until `check` is true, or fails after two seconds. */
export async function waitUntil(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

interface ServerEvent {
  type: string;
  message?: string;
}

/** A voice connection with a valid Host, Origin, and session that stays open. */
export async function connectLive(app: {
  port: number;
  host: string;
  origin: string;
  cookie: string;
}) {
  const events: ServerEvent[] = [];
  const state = { closeCode: null as number | null };
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/api/live?greet=0`, {
    headers: { Host: app.host, Origin: app.origin, Cookie: app.cookie },
  });
  ws.on('message', (data) => events.push(JSON.parse(data.toString())));
  ws.on('close', (code) => (state.closeCode = code));
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  return {
    ws,
    events,
    state,
    send: (frame: unknown) => ws.send(JSON.stringify(frame)),
    find: (type: string) => events.find((event) => event.type === type),
    waitFor: (type: string) =>
      waitUntil(() => events.some((event) => event.type === type), type),
    waitForClose: () => waitUntil(() => state.closeCode !== null, 'socket close'),
  };
}

/** Writes raw bytes, for headers that normal clients refuse to send. */
export function rawRequest(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
    let reply = '';
    socket.on('data', (chunk) => {
      reply += chunk;
      socket.end();
    });
    socket.on('close', () => resolve(reply));
    socket.on('error', reject);
  });
}
