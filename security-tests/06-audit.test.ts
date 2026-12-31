/**
 * Control 6: AUDIT AND RESPONSE (CC7.2, CC7.3, CC7.4).
 *
 * Every secret here is FAKE. Gemini is a STUB. Each server writes a real audit
 * log in its own temporary folder, never in the project's logs folder.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { AUDIT_LOG_FILE, AuditLog, verifyAuditLog } from '../server/audit.ts';
import { LIMITS, type Limits } from '../server/policy.ts';
import { CHAT_TIMEOUT_MS } from '../src/services/chatService.ts';
import {
  connectLive,
  openLive,
  rawRequest,
  request,
  startSession,
  startTestServer,
  waitUntil,
} from './helpers/harness.ts';

type App = Awaited<ReturnType<typeof startTestServer>>;
let app: App | null = null;
async function start(limits: Partial<Limits> = {}) {
  app = await startTestServer(limits);
  return app;
}
const tempDirs: string[] = [];
function tempLogFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-audit-unit-'));
  tempDirs.push(dir);
  return path.join(dir, 'audit.jsonl');
}
afterEach(async () => {
  await app?.stop();
  app = null;
  // Only the temporary folders made above.
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const post = (server: App, url: string, body: unknown, headers = {}) =>
  request(server.port, {
    method: 'POST',
    path: url,
    headers: {
      Host: server.host,
      Origin: server.origin,
      Cookie: server.cookie,
      ...headers,
    },
    body,
  });
const say = (server: App, text: string, headers = {}) =>
  post(server, '/api/chat', { text, focusArea: 'general' }, headers);

interface Entry {
  seq: number;
  session: string | null;
  decision: string;
  reason: string;
  control: string;
  skipped?: number;
}
const parse = (text: string) =>
  text.trimEnd().split('\n').map((line) => JSON.parse(line) as Entry);
const entries = (server: App) => parse(server.auditText());
const reasons = (server: App) => entries(server).map((entry) => entry.reason);

const TOO_LONG = 'a'.repeat(LIMITS.textChars + 1);

describe('Hash chain', () => {
  function sampleLog() {
    const file = tempLogFile();
    const log = new AuditLog(file, 60);
    log.record('server_started');
    log.record('origin_not_allowed');
    log.record('session_started', 'abcd1234');
    log.record('ssn_masked', 'abcd1234');
    return { file, text: fs.readFileSync(file, 'utf8') };
  }

  test('ALLOWS an untouched log', () => {
    const result = verifyAuditLog(sampleLog().text);
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.entries, 4);
  });

  test('BLOCKS every kind of edit to earlier lines', () => {
    const { text } = sampleLog();
    const [a, b, c, d] = text.trimEnd().split('\n');
    const join = (...lines: string[]) => `${lines.join('\n')}\n`;
    const tampered: Record<string, [string, number]> = {
      'changed value': [text.replace('"blocked"', '"allowed"'), 2],
      'removed line': [join(a, c, d), 2],
      'removed first line': [join(b, c, d), 1],
      'swapped lines': [join(a, c, b, d), 2],
      'repeated line': [join(a, b, b, c, d), 3],
      'added space': [text.replace('"seq":2', '"seq": 2'), 2],
      'half-written line': [text.slice(0, -10), 4],
      'line that is not JSON': [join(a, 'hello', c, d), 2],
    };
    for (const [name, [content, line]] of Object.entries(tampered)) {
      const result = verifyAuditLog(content);
      assert.equal(result.ok, false, name);
      assert.equal(!result.ok && result.line, line, name);
    }
  });

  test('lines cut off the end are found only with a noted hash', () => {
    const { text } = sampleLog();
    const full = verifyAuditLog(text);
    assert.ok(full.ok);
    const cut = `${text.trimEnd().split('\n').slice(0, 3).join('\n')}\n`;
    // An honest limit: without the noted hash, nothing looks wrong.
    assert.equal(verifyAuditLog(cut).ok, true);
    assert.equal(verifyAuditLog(cut, full.lastHash).ok, false);
    assert.equal(verifyAuditLog(text, full.lastHash).ok, true);
  });

  test('continues the same chain after a restart', () => {
    const { file } = sampleLog();
    new AuditLog(file, 60).record('server_started');
    const result = verifyAuditLog(fs.readFileSync(file, 'utf8'));
    assert.equal(result.ok && result.entries, 5);
  });

  test('keeps a damaged log as evidence and records the incident in a new one', () => {
    const { file, text } = sampleLog();
    const damaged = text.replace('"blocked"', '"allowed"');
    fs.writeFileSync(file, damaged);
    new AuditLog(file, 60);
    const kept = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('damaged'));
    assert.equal(kept.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(file), kept[0]), 'utf8'), damaged);
    assert.equal(parse(fs.readFileSync(file, 'utf8'))[0].reason, 'previous_log_damaged');
  });

  test('the verify command reports both results', () => {
    const { file } = sampleLog();
    const verify = () =>
      spawnSync(process.execPath, ['server/verifyAudit.ts', file], { encoding: 'utf8' });
    const good = verify();
    assert.equal(good.status, 0);
    assert.match(good.stdout, /OK: 4 entries/);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"blocked"', '"allowed"'));
    const bad = verify();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /FAILED at line 2: this line was changed/);
  });

  test('Git ignores the log', () => {
    const result = spawnSync('git', ['check-ignore', '-q', AUDIT_LOG_FILE]);
    assert.equal(result.status, 0);
  });
});

describe('What is logged', () => {
  test('ALLOWS an ordinary message without adding an entry', async () => {
    const server = await start();
    assert.equal((await say(server, 'hello')).status, 200);
    assert.deepEqual(reasons(server), ['session_started']);
  });

  test('blocked requests, limits, masking, and session start and end', async () => {
    const server = await start();
    await say(server, 'hello', { Host: 'evil.example' });
    await say(server, 'hello', { Origin: 'https://evil.example' });
    await say(server, 'hello', { Cookie: '' });
    await request(server.port, {
      path: '/__open-in-editor?file=x',
      headers: { Host: server.host },
    });
    await say(server, TOO_LONG);
    await say(server, 'x'.repeat(LIMITS.httpBodyBytes));
    await say(server, 'ssn 000-12-3456 password: FakePass1');
    // The page masks first, so this is what normal use sends.
    await say(server, 'my key is [API_KEY_MASKED]');
    const live = await connectLive(server);
    await live.waitFor('ready');
    live.ws.close();
    await waitUntil(() => reasons(server).includes('voice_ended'), 'voice end logged');
    await post(server, '/api/session/reset', {});

    const ref = entries(server)[0].session;
    assert.match(ref ?? '', /^[0-9a-f]{8}$/);
    assert.deepEqual(
      entries(server).slice(0, -1).map((e) => [e.session, e.decision, e.reason, e.control]),
      [
        [ref, 'started', 'session_started', 'CTRL-4'],
        [null, 'blocked', 'host_not_allowed', 'CTRL-1'],
        [null, 'blocked', 'origin_not_allowed', 'CTRL-1'],
        [null, 'blocked', 'session_invalid', 'CTRL-4'],
        [null, 'blocked', 'route_blocked', 'CTRL-3'],
        [ref, 'limited', 'message_too_long', 'CTRL-2'],
        [ref, 'limited', 'request_too_large', 'CTRL-2'],
        [ref, 'masked', 'password_masked', 'CTRL-5'],
        [ref, 'masked', 'ssn_masked', 'CTRL-5'],
        [ref, 'masked', 'api_key_masked', 'CTRL-5'],
        [ref, 'started', 'voice_started', 'CTRL-4'],
        [ref, 'ended', 'voice_ended', 'CTRL-4'],
        [ref, 'ended', 'session_reset', 'CTRL-4'],
      ]
    );
    assert.equal(entries(server).at(-1)?.reason, 'session_started');
    assert.equal(verifyAuditLog(server.auditText()).ok, true);
  });

  test('BLOCKS a planted secret from reaching the log by any route', async () => {
    const server = await start();
    const secret = 'FakePlantedSecret123';
    const encoded = encodeURIComponent(secret);
    const planted = `password: ${secret}`;

    // Typed text: accepted, too long, and unreadable.
    await say(server, planted);
    await say(server, `${planted} ${TOO_LONG}`);
    const broken = `{"text": ${secret}`;
    await rawRequest(
      server.port,
      `POST /api/chat HTTP/1.1\r\nHost: ${server.host}\r\nOrigin: ${server.origin}\r\n` +
        `Cookie: ${server.cookie}\r\nContent-Type: application/json\r\n` +
        `Content-Length: ${broken.length}\r\n\r\n${broken}`
    );
    // Headers, cookies, and addresses.
    await say(server, 'hi', { Host: `${secret}.example` });
    await say(server, 'hi', { Origin: `https://${secret}.example` });
    await say(server, 'hi', { Cookie: `sentinel_session=${secret}` });
    await request(server.port, {
      path: `/__open-in-editor?file=${encoded}`,
      headers: { Host: server.host },
    });
    await openLive(server.port, {
      query: `?focusArea=${encoded}`,
      headers: { Host: server.host, Origin: server.origin, Cookie: server.cookie },
    });
    // Google's error text.
    server.stub.chatError = new Error(secret);
    await say(server, 'hi');
    // Voice: typed, spoken, and said by the mentor.
    const live = await connectLive(server);
    await live.waitFor('ready');
    live.send({ type: 'text', text: planted });
    live.send({ type: 'text', text: `${planted} ${TOO_LONG}` });
    await live.waitFor('rejected');
    server.stub.liveEvent({ inputTranscription: { text: planted } });
    server.stub.liveEvent({ outputTranscription: { text: planted } });
    live.ws.close();
    await waitUntil(() => reasons(server).includes('voice_ended'), 'voice end logged');

    // Proof that each of those really was logged, so the check below means something.
    for (const reason of [
      'password_masked',
      'message_too_long',
      'request_unreadable',
      'host_not_allowed',
      'origin_not_allowed',
      'session_invalid',
      'route_blocked',
      'focus_area_not_allowed',
    ]) {
      assert.ok(reasons(server).includes(reason), reason);
    }
    const log = server.auditText();
    assert.ok(!log.toLowerCase().includes(secret.toLowerCase()));

    // Nor the session ID, whole or in part.
    const id = server.cookie.split('=')[1];
    for (let i = 0; i + 8 <= id.length; i++) {
      assert.ok(!log.includes(id.slice(i, i + 8)));
    }
    // And no line has a field that could hold anything else.
    const allowed = ['seq', 'time', 'session', 'decision', 'reason', 'control', 'prev', 'hash'];
    for (const entry of entries(server)) assert.deepEqual(Object.keys(entry), allowed);
  });

  test('a flood of blocked requests is counted instead of filling the disk', async () => {
    const server = await start({ auditRepeatsPerMinute: 3 });
    for (let i = 0; i < 10; i++) await say(server, 'hi', { Origin: 'https://evil.example' });
    const blocked = () => entries(server).filter((e) => e.reason === 'origin_not_allowed');
    assert.equal(blocked().length, 3);
    server.audit.writeSkipped();
    assert.equal(blocked().length, 4);
    assert.equal(blocked()[3].skipped, 7);
    assert.equal(verifyAuditLog(server.auditText()).ok, true);
  });
});

describe('Response to repeated violations', () => {
  const limit = LIMITS.violationsBeforeClose;

  test('ALLOWS a session just below the limit to continue', async () => {
    const server = await start();
    for (let i = 0; i < limit - 1; i++) {
      assert.equal((await say(server, TOO_LONG)).status, 400);
    }
    assert.equal((await say(server, 'hello')).status, 200);
  });

  test('BLOCKS the session at the limit, ends its voice, and logs an incident', async () => {
    const server = await start();
    const other = await startSession(server);
    const live = await connectLive(server);
    await live.waitFor('ready');
    for (let i = 0; i < limit - 1; i++) await say(server, TOO_LONG);

    const last = await say(server, TOO_LONG);
    assert.equal(last.status, 403);
    assert.match(last.body, /closed after repeated blocked requests/);
    await live.waitForClose();
    assert.match(live.find('error')?.message ?? '', /closed after repeated/);
    assert.equal(server.calls.liveClosed, 1);

    assert.equal((await say(server, 'hello')).status, 401);
    assert.equal((await say(server, 'hello', { Cookie: other })).status, 200);
    const incident = entries(server).find((e) => e.decision === 'incident');
    assert.equal(incident?.reason, 'repeated_violations');
    assert.equal(incident?.session, entries(server)[0].session);
    assert.ok(reasons(server).includes('session_closed_by_response'));
  });

  test('BLOCKS repeated violations sent through voice', async () => {
    const server = await start();
    const live = await connectLive(server);
    await live.waitFor('ready');
    for (let i = 0; i < limit; i++) live.send({ type: 'text', text: TOO_LONG });
    await live.waitForClose();
    assert.match(live.find('error')?.message ?? '', /closed after repeated/);
    assert.equal((await say(server, 'hello')).status, 401);
  });

  test("another website cannot get the user's session closed", async () => {
    const server = await start();
    for (let i = 0; i < limit + 5; i++) {
      await say(server, 'hi', { Origin: 'http://localhost:9999' });
      await request(server.port, {
        path: '/__open-in-editor',
        headers: { Host: server.host, Cookie: server.cookie },
      });
    }
    assert.equal((await say(server, 'hello')).status, 200);
  });
});

describe('When the log stops working', () => {
  async function assertBlocked(server: App) {
    const chats = server.calls.chat;
    assert.equal((await say(server, 'hello')).status, 503);
    assert.equal((await post(server, '/api/session', {})).status, 503);
    const live = await openLive(server.port, {
      headers: { Host: server.host, Origin: server.origin, Cookie: server.cookie },
    });
    assert.equal(live.status, 503);
    assert.equal(server.calls.chat, chats);
  }

  test('BLOCKS new requests when the log is changed, and ends voice', async () => {
    const server = await start();
    assert.equal((await say(server, 'hello')).status, 200);
    const live = await connectLive(server);
    await live.waitFor('ready');
    fs.appendFileSync(server.auditFile, 'tampered\n');
    live.send({ type: 'text', text: 'must not be sent' });
    await live.waitForClose();
    assert.equal(server.calls.liveInputs.length, 0);
    await assertBlocked(server);
  });

  test('BLOCKS new requests when the log is removed', async () => {
    const server = await start();
    fs.renameSync(server.auditFile, `${server.auditFile}.moved`);
    await assertBlocked(server);
  });

  test('BLOCKS new requests when the log is read-only', async () => {
    const server = await start();
    fs.chmodSync(server.auditFile, 0o444);
    await assertBlocked(server);
    fs.chmodSync(server.auditFile, 0o644);
  });

  test('BLOCKS a message whose own log entry cannot be written', async (t) => {
    const server = await start();
    // STUB: makes only the write fail, as on a full disk.
    t.mock.method(fs, 'appendFileSync', () => {
      throw new Error('STUB: disk full');
    });
    assert.equal((await say(server, 'password: FakePass1')).status, 503);
    assert.equal(server.calls.chat, 0);
    await assertBlocked(server);
  });
});

describe('Test cleanup', () => {
  test('stopping a test server logs the voice end before deleting the log', async (t) => {
    const server = await start();
    const live = await connectLive(server);
    await live.waitFor('ready');
    const record = t.mock.method(server.audit, 'record');
    app = null;
    await server.stop();
    assert.deepEqual(record.mock.calls.map((call) => call.arguments[0]), ['voice_ended']);
    assert.equal(server.audit.failed, false);
  });
});

describe('Busy message', () => {
  test('the page waits longer than the server', () => {
    assert.ok(CHAT_TIMEOUT_MS >= LIMITS.chatMaxMs + 10_000);
  });

  test('a 503 followed by a slow retry still says the mentor is busy', async () => {
    const server = await start({ chatMaxMs: 1500 });
    server.stub.chatError = Object.assign(new Error('UNAVAILABLE'), { status: 503 });
    server.stub.chatHangs = true;
    const reply = say(server, 'hello');
    await waitUntil(() => server.calls.chat === 1, 'first try');
    server.stub.chatError = null;
    const { body } = await reply;
    assert.equal(server.calls.chat, 2);
    assert.match(body, /The mentor is busy right now/);
    assert.doesNotMatch(body, /took too long/);
  });
});
