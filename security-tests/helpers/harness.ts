/**
 * TEST STUB: a fake Gemini client and a throwaway server on a random port.
 * Nothing here loads .env, holds an API key, or contacts Google.
 */
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createSentinelServer, type GeminiClients } from '../../server/app.ts';

export const STUB_REPLY = 'STUB REPLY (not from Gemini)';

export async function startTestServer() {
  /** What the server tried to send to Gemini. */
  const calls = { chat: 0, liveConnect: 0, liveInputs: [] as unknown[] };

  // STUB: stands in for the Gemini text API.
  const stubChat = {
    models: {
      generateContentStream: async () => {
        calls.chat += 1;
        return (async function* () {
          yield { text: STUB_REPLY };
        })();
      },
    },
  };

  // STUB: stands in for the Gemini Live API.
  const stubLive = {
    live: {
      connect: async (options: { callbacks: { onopen: () => void } }) => {
        calls.liveConnect += 1;
        options.callbacks.onopen();
        return {
          sendRealtimeInput: (input: unknown) => calls.liveInputs.push(input),
          close: () => {},
        };
      },
    },
  };

  const { server } = createSentinelServer({
    getChatClient: () => stubChat,
    getLiveClient: () => stubLive,
    isConfigured: () => true,
  } as unknown as GeminiClients);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    calls,
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
    stop: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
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
): Promise<{ status: number; body: string }> {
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
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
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
