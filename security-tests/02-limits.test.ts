/**
 * Control 2: LIMITS (A1.1).
 *
 * Every request here has a valid Host and Origin, so the boundary control
 * cannot be what blocks it. Gemini is a STUB. Tests that would take minutes use
 * shorter times; all other numbers are the real ones from policy.ts.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, test } from 'node:test';
import { LIMITS, type Limits } from '../server/policy.ts';
import { float32ToInt16Base64 } from '../src/lib/audioUtils.ts';
import { liveSocketService } from '../src/services/liveSocketService.ts';
import {
  STUB_REPLY,
  connectLive,
  request,
  startTestServer,
  waitUntil,
} from './helpers/harness.ts';

type App = Awaited<ReturnType<typeof startTestServer>>;
let app: App;

/** A new server per test, so one test cannot use up another's allowance. */
async function start(limits: Partial<Limits> = {}) {
  app = await startTestServer(limits);
}
afterEach(() => app.stop());

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const chat = (messages: { role: string; text: string }[]) =>
  request(app.port, {
    method: 'POST',
    path: '/api/chat',
    headers: { Host: app.host, Origin: app.origin },
    body: { focusArea: 'general', messages },
  });
const say = (text: string) => chat([{ role: 'user', text }]);

async function assertStillRunning() {
  const res = await request(app.port, {
    path: '/api/health',
    headers: { Host: app.host },
  });
  assert.equal(res.status, 200);
}

/** Built with the app's own browser code, so it matches real traffic. */
const audioFrame = (samples: number) =>
  liveSocketService.serializeFrame({
    type: 'audio',
    data: float32ToInt16Base64(new Float32Array(samples)),
  });
const WORKLET_SAMPLES = 128;
const FALLBACK_SAMPLES = 4096;

describe('Voice message size', () => {
  test('ALLOWS the largest real audio frame', async () => {
    await start();
    const live = await connectLive(app);
    await live.waitFor('ready');
    live.ws.send(audioFrame(FALLBACK_SAMPLES));
    await waitUntil(() => app.calls.liveInputs.length === 1, 'audio forwarded');
  });

  test('BLOCKS an oversized message without crashing the server', async () => {
    await start();
    const live = await connectLive(app);
    await live.waitFor('ready');
    live.ws.send('a'.repeat(LIMITS.wsMaxPayloadBytes + 1));
    await live.waitForClose();
    assert.equal(live.state.closeCode, 1009);
    await waitUntil(() => app.calls.liveClosed === 1, 'Gemini session closed');
    await assertStillRunning();
  });
});

describe('Voice message rate', () => {
  test('ALLOWS ten seconds of real speech arriving all at once', async () => {
    await start();
    const live = await connectLive(app);
    await live.waitFor('ready');
    for (let i = 0; i < 1250; i++) live.ws.send(audioFrame(WORKLET_SAMPLES));
    await waitUntil(() => app.calls.liveInputs.length === 1250, 'all audio forwarded');
    assert.equal(live.state.closeCode, null);
  });

  test('BLOCKS too many messages, even small ones', async () => {
    await start();
    const live = await connectLive(app);
    await live.waitFor('ready');
    for (let i = 0; i <= LIMITS.liveFramesPer10s; i++) live.ws.send('{}');
    await live.waitForClose();
    assert.match(live.find('error')?.message ?? '', /too much data/);
    assert.equal(app.calls.liveClosed, 1);
  });

  test('BLOCKS too many bytes, even in few messages', async () => {
    await start();
    const live = await connectLive(app);
    await live.waitFor('ready');
    const frame = audioFrame(FALLBACK_SAMPLES);
    const count = Math.ceil(LIMITS.liveBytesPer10s / frame.length) + 1;
    assert.ok(count < LIMITS.liveFramesPer10s);
    for (let i = 0; i < count; i++) live.ws.send(frame);
    await live.waitForClose();
    assert.match(live.find('error')?.message ?? '', /too much data/);
  });
});

describe('Text length', () => {
  const longest = 'a'.repeat(LIMITS.textChars);

  test('ALLOWS the longest message on both paths', async () => {
    await start();
    assert.equal((await say(longest)).status, 200);

    const live = await connectLive(app);
    await live.waitFor('ready');
    live.send({ type: 'text', text: longest });
    await waitUntil(() => app.calls.liveInputs.length === 1, 'text forwarded');
  });

  test('BLOCKS one character more on both paths, and voice stays open', async () => {
    await start();
    assert.equal((await say(`${longest}a`)).status, 400);
    assert.equal(app.calls.chat, 0);

    const live = await connectLive(app);
    await live.waitFor('ready');
    live.send({ type: 'text', text: `${longest}a` });
    await live.waitFor('rejected');
    assert.equal(app.calls.liveInputs.length, 0);
    assert.equal(live.state.closeCode, null);
  });
});

describe('Text rate', () => {
  test('ALLOWS chat up to the limit, then BLOCKS', async () => {
    await start();
    for (let i = 0; i < LIMITS.chatRequestsPerMinute; i++) {
      assert.equal((await say('hello')).status, 200);
    }
    assert.equal((await say('hello')).status, 429);
    assert.equal(app.calls.chat, LIMITS.chatRequestsPerMinute);
  });

  test('ALLOWS typed voice messages up to the limit, then BLOCKS', async () => {
    await start();
    const live = await connectLive(app);
    await live.waitFor('ready');
    for (let i = 0; i <= LIMITS.liveTextPerMinute; i++) {
      live.send({ type: 'text', text: 'hello' });
    }
    await live.waitFor('rejected');
    assert.equal(app.calls.liveInputs.length, LIMITS.liveTextPerMinute);
    assert.equal(live.state.closeCode, null);
  });
});

describe('History size', () => {
  test('ALLOWS a normal history unchanged', async () => {
    await start();
    await chat([
      { role: 'user', text: 'one' },
      { role: 'model', text: 'two' },
      { role: 'user', text: 'three' },
    ]);
    assert.equal(app.calls.lastChatContents.length, 3);
  });

  test('drops the oldest turns beyond each limit', async () => {
    await start();
    const many = Array.from({ length: LIMITS.historyMessages + 5 }, (_, i) => ({
      role: 'user',
      text: `turn ${i}`,
    }));
    await chat(many);
    assert.equal(app.calls.lastChatContents.length, LIMITS.historyMessages);
    assert.equal(app.calls.lastChatContents[0].parts[0].text, 'turn 5');

    await chat([
      { role: 'model', text: 'x'.repeat(LIMITS.historyChars) },
      { role: 'user', text: 'newest' },
    ]);
    assert.equal(app.calls.lastChatContents.length, 1);
    assert.equal(app.calls.lastChatContents[0].parts[0].text, 'newest');
  });
});

describe('Concurrent work', () => {
  test('ALLOWS voice sessions up to the limit, then BLOCKS until one closes', async () => {
    await start();
    const open = [];
    for (let i = 0; i < LIMITS.liveConcurrent; i++) {
      const live = await connectLive(app);
      await live.waitFor('ready');
      open.push(live);
    }
    const extra = await connectLive(app);
    await extra.waitForClose();
    assert.match(extra.find('error')?.message ?? '', /Too many voice sessions are open/);
    assert.equal(app.calls.liveConnect, LIMITS.liveConcurrent);

    open[0].ws.close();
    await waitUntil(() => app.calls.liveClosed === 1, 'slot freed');
    const next = await connectLive(app);
    await next.waitFor('ready');
  });

  test('BLOCKS starting voice sessions too quickly', async () => {
    await start();
    for (let i = 0; i < LIMITS.liveStartsPerMinute; i++) {
      const live = await connectLive(app);
      await live.waitFor('ready');
      live.ws.close();
      await waitUntil(() => app.calls.liveClosed === i + 1, 'session closed');
    }
    const extra = await connectLive(app);
    await extra.waitForClose();
    assert.match(extra.find('error')?.message ?? '', /Too many voice sessions started/);
  });

  test('BLOCKS chat requests beyond the number allowed at once', async () => {
    await start();
    app.stub.chatHangs = true;
    const hanging = Array.from({ length: LIMITS.chatConcurrent }, () =>
      say('hello').catch(() => null)
    );
    await waitUntil(() => app.calls.chat === LIMITS.chatConcurrent, 'chats started');
    assert.equal((await say('hello')).status, 429);
    void hanging;
  });
});

describe('Time limits', () => {
  test('ends a voice session at the session limit, even when active', async () => {
    await start({ liveSessionMs: 300, liveIdleMs: 150 });
    const live = await connectLive(app);
    await live.waitFor('ready');
    const talking = setInterval(() => app.stub.mentorSpeaks(), 30);
    await live.waitForClose();
    clearInterval(talking);
    assert.match(live.find('error')?.message ?? '', /time limit/);
    assert.equal(app.calls.liveClosed, 1);
  });

  test('ALLOWS an active session past the idle time', async () => {
    await start({ liveIdleMs: 150 });
    const live = await connectLive(app);
    await live.waitFor('ready');
    for (let i = 0; i < 10; i++) {
      await wait(30);
      app.stub.mentorSpeaks();
    }
    assert.equal(live.state.closeCode, null);
  });

  test('ends an idle session, even while silent audio keeps arriving', async () => {
    await start({ liveIdleMs: 150 });
    const live = await connectLive(app);
    await live.waitFor('ready');
    const silence = setInterval(() => live.ws.send(audioFrame(WORKLET_SAMPLES)), 30);
    await live.waitForClose();
    clearInterval(silence);
    assert.match(live.find('error')?.message ?? '', /idle/);
    assert.equal(app.calls.liveClosed, 1);
  });

  test('gives up when Gemini voice setup hangs, and closes it if it opens late', async () => {
    await start({ liveSetupMs: 100 });
    let finishSetup = () => {};
    app.stub.liveSetup = new Promise((resolve) => (finishSetup = resolve));
    const live = await connectLive(app);
    await live.waitForClose();
    assert.match(live.find('error')?.message ?? '', /too long to connect/);
    finishSetup();
    await waitUntil(() => app.calls.liveClosed === 1, 'late session closed');
  });

  test('stops a text reply that takes too long', async () => {
    await start({ chatMaxMs: 100 });
    app.stub.chatHangs = true;
    const res = await say('hello');
    assert.match(res.body, /took too long/);
    assert.equal(app.calls.chatAborted, 1);
  });
});

describe('Browser disconnects', () => {
  test('stops the Gemini text request', async () => {
    await start();
    app.stub.chatHangs = true;
    const req = http.request({
      host: '127.0.0.1',
      port: app.port,
      method: 'POST',
      path: '/api/chat',
      headers: {
        Host: app.host,
        Origin: app.origin,
        'Content-Type': 'application/json',
      },
    });
    req.on('error', () => {});
    const firstChunk = new Promise<string>((resolve) =>
      req.on('response', (res) => {
        res.on('error', () => {});
        res.once('data', (chunk) => resolve(String(chunk)));
      })
    );
    req.end(JSON.stringify({ messages: [{ role: 'user', text: 'hello' }] }));
    assert.ok((await firstChunk).includes(STUB_REPLY));
    assert.equal(app.calls.chatAborted, 0);

    req.destroy();
    await waitUntil(() => app.calls.chatAborted === 1, 'Gemini request stopped');
  });

  test('closes a Gemini voice session that was still connecting', async () => {
    await start();
    let finishSetup = () => {};
    app.stub.liveSetup = new Promise((resolve) => (finishSetup = resolve));
    const live = await connectLive(app);
    await waitUntil(() => app.calls.liveConnect === 1, 'setup started');
    live.ws.close();
    await live.waitForClose();
    finishSetup();
    await waitUntil(() => app.calls.liveClosed === 1, 'Gemini session closed');
    assert.equal(app.calls.liveInputs.length, 0);
  });

  test('tells the user when text arrives before the mentor is ready', async () => {
    await start();
    let finishSetup = () => {};
    app.stub.liveSetup = new Promise((resolve) => (finishSetup = resolve));
    const live = await connectLive(app);
    live.send({ type: 'text', text: 'too early' });
    await live.waitFor('rejected');
    assert.equal(live.find('ready'), undefined);
    finishSetup();
    await live.waitFor('ready');
  });
});
