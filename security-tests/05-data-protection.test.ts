/**
 * Control 5: DATA PROTECTION (C1.1).
 *
 * Every secret here is FAKE and made up for these tests. Every request has a
 * valid Host, Origin, and session, so no other control is what stops it. Gemini
 * is a STUB that records what the server would have sent to Google.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { maskSensitiveText } from '../server/masking.ts';
import { PRACTICE_STARTERS } from '../src/types/mentor.ts';
import {
  STUB_REPLY,
  connectLive,
  rawRequest,
  request,
  startTestServer,
  waitUntil,
} from './helpers/harness.ts';

let app: Awaited<ReturnType<typeof startTestServer>> | null = null;
async function start() {
  app = await startTestServer();
  return app;
}
afterEach(async () => {
  await app?.stop();
  app = null;
});

const post = (server: NonNullable<typeof app>, path: string, body: unknown) =>
  request(server.port, {
    method: 'POST',
    path,
    headers: { Host: server.host, Origin: server.origin, Cookie: server.cookie },
    body,
  });
const say = (server: NonNullable<typeof app>, text: string) =>
  post(server, '/api/chat', { text, focusArea: 'general' });

const FAKE_GOOGLE_KEY = `AIza${'FAKE0'.repeat(7)}`;
const FAKE_MESSAGE = `SSN 000-12-3456, password: FakePass1!, key ${FAKE_GOOGLE_KEY}`;
const MASKED_MESSAGE =
  'SSN [SSN_MASKED], password: [PASSWORD_MASKED] key [API_KEY_MASKED]';

describe('Masking rules', () => {
  const masked: [string, string][] = [
    // Social Security numbers
    ['000-12-3456', '[SSN_MASKED]'],
    ['my ssn is 000 12 3456.', 'my ssn is [SSN_MASKED].'],
    ['000.12.3456', '[SSN_MASKED]'],
    ['000 - 12 - 3456', '[SSN_MASKED]'],
    ['000\u201312\u20133456', '[SSN_MASKED]'],
    ['number 000123456 here', 'number [SSN_MASKED] here'],
    ['SSN: 000 123 456', 'SSN: [SSN_MASKED]'],
    // Passwords
    ['password: fakeword', 'password: [PASSWORD_MASKED]'],
    ['Password=Fake123', 'Password=[PASSWORD_MASKED]'],
    ['my password is Fake123!', 'my password is [PASSWORD_MASKED]'],
    ['my password is "two words"', 'my password is [PASSWORD_MASKED]'],
    ['the password for the admin account is Fake123', 'the password for the admin account is [PASSWORD_MASKED]'],
    ['password Fake123', 'password [PASSWORD_MASKED]'],
    ['the secret password: fakeword', 'the secret password: [PASSWORD_MASKED]'],
    ['password password Fake123', 'password password [PASSWORD_MASKED]'],
    ['DB_PASSWORD=fake', 'DB_PASSWORD=[PASSWORD_MASKED]'],
    ['{"password":"fake word","user":"a"}', '{"password":[PASSWORD_MASKED],"user":"a"}'],
    ['postgres://bob:fakepw@db/app', 'postgres://bob:[PASSWORD_MASKED]@db/app'],
    // API keys
    [`use ${FAKE_GOOGLE_KEY} now`, 'use [API_KEY_MASKED] now'],
    ['sk-fake-0000000000', '[API_KEY_MASKED]'],
    ['AKIAFAKEFAKEFAKEFAKE', '[API_KEY_MASKED]'],
    [`ghp_${'FAKE0'.repeat(6)}`, '[API_KEY_MASKED]'],
    ['api key: fakevalue', 'api key: [API_KEY_MASKED]'],
    ['GEMINI_API_KEY=fakevalue', 'GEMINI_API_KEY=[API_KEY_MASKED]'],
    ['My API key is fake12345', 'My API key is [API_KEY_MASKED]'],
    ['Authorization: Bearer fake1234567890', 'Authorization: Bearer [API_KEY_MASKED]'],
    [
      'a -----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY----- b',
      'a [API_KEY_MASKED] b',
    ],
  ];
  for (const [input, expected] of masked) {
    test(`BLOCKS ${JSON.stringify(input).slice(0, 50)}`, () => {
      assert.equal(maskSensitiveText(input), expected);
      // The page and the server both mask, so a second pass must change nothing.
      assert.equal(maskSensitiveText(expected), expected);
    });
  }

  test('ALLOWS ordinary security discussion unchanged', () => {
    for (const text of [
      ...PRACTICE_STARTERS.map((starter) => starter.prompt),
      'The password is stored in plain text, and the API key is exposed.',
      'A password policy and secret rotation reduce risk.',
      'Is the secret leaked? Was the password changed!',
      'Bearer authentication versus an API key for each agent.',
      'Do a risk-assessment-and-mitigation review.',
      'Call 555-010-1234 or visit ZIP 12345-6789.',
      'Host 192.168.10.255 at 2026-12-28, 1766880000 seconds, CVE-2026-12345.',
      'Trace 3f2b8c1e-1234-4a5b-9c8d-123456789abc failed.',
    ]) {
      assert.equal(maskSensitiveText(text), text);
    }
  });

  test('stays fast on long hostile text', () => {
    const started = performance.now();
    for (const piece of ['password ', 'eyJ', '-----BEGIN ', 'ssn ', '://a:', 'bearer a', 'password for a ', '1 ']) {
      maskSensitiveText(piece.repeat(100_000 / piece.length));
    }
    assert.ok(performance.now() - started < 2000);
  });
});

describe('Typed text', () => {
  test('ALLOWS an ordinary message to reach Gemini unchanged', async () => {
    const server = await start();
    assert.match((await say(server, 'What is prompt injection?')).body, /STUB REPLY/);
    assert.equal(
      server.calls.lastChatContents[0].parts[0].text,
      'What is prompt injection?'
    );
  });

  test('BLOCKS secrets in text chat before Gemini and in the stored history', async () => {
    const server = await start();
    await say(server, FAKE_MESSAGE);
    assert.equal(server.calls.lastChatContents[0].parts[0].text, MASKED_MESSAGE);
    const stored = JSON.parse((await post(server, '/api/session', {})).body);
    assert.equal(stored.messages[0].text, MASKED_MESSAGE);
  });

  test('BLOCKS secrets typed during voice, and ALLOWS an ordinary note', async () => {
    const server = await start();
    const live = await connectLive(server);
    await live.waitFor('ready');
    live.send({ type: 'text', text: 'ordinary note' });
    live.send({ type: 'text', text: FAKE_MESSAGE });
    await waitUntil(() => server.calls.liveInputs.length === 2, 'notes forwarded');
    assert.deepEqual(server.calls.liveInputs, [
      { text: 'ordinary note' },
      { text: MASKED_MESSAGE },
    ]);
    const stored = JSON.parse((await post(server, '/api/session', {})).body);
    assert.equal(stored.messages[1].text, MASKED_MESSAGE);
  });

  test('a spoken number is not sent to Google again with later text chat', async () => {
    const server = await start();
    const live = await connectLive(server);
    await live.waitFor('ready');
    server.stub.liveEvent({ inputTranscription: { text: 'it is 000-12' } });
    server.stub.liveEvent({ inputTranscription: { text: '-3456 okay' } });
    server.stub.liveEvent({ turnComplete: true });
    await say(server, 'next');
    assert.equal(
      server.calls.lastChatContents[0].parts[0].text,
      'it is [SSN_MASKED] okay'
    );
  });
});

describe('Generic errors', () => {
  /** FAKE, in the format the Gemini SDK uses: the JSON is inside the message. */
  const fakeGoogleError = (status: number, code: string, text: string) =>
    Object.assign(
      new Error(JSON.stringify({ error: { code: status, message: text, status: code } })),
      { status }
    );
  const DETAILS = 'model: fake-model-name, limit: 20, plan FAKE-PLAN, key FAKE-KEY';
  const quota = () =>
    fakeGoogleError(
      429,
      'RESOURCE_EXHAUSTED',
      `You exceeded your current quota. ${DETAILS}`
    );

  test('ALLOWS a normal reply through', async () => {
    const server = await start();
    assert.ok((await say(server, 'hello')).body.includes(STUB_REPLY));
  });

  test('BLOCKS Google error text in text chat', async () => {
    const server = await start();
    for (const [error, expected] of [
      [quota(), /reached its usage limit/],
      [fakeGoogleError(400, 'INVALID_ARGUMENT', `API key not valid. ${DETAILS}`), /could not sign in/],
      [fakeGoogleError(500, 'INTERNAL', DETAILS), /could not reply/],
      [new Error(`Something nobody expected. ${DETAILS}`), /could not reply/],
    ] as const) {
      server.stub.chatError = error;
      const { body } = await say(server, 'hello');
      assert.match(body, expected);
      assert.doesNotMatch(body, /fake|quota|limit: 20|INTERNAL|expected/i);
    }
  });

  test('BLOCKS Google error text when voice cannot start', async () => {
    const server = await start();
    server.stub.liveError = quota();
    const live = await connectLive(server);
    await live.waitForClose();
    assert.equal(
      live.find('error')?.message,
      'The mentor has reached its usage limit for now. Please try again later.'
    );
  });

  test('BLOCKS Google error text in a running voice session', async () => {
    const server = await start();
    const live = await connectLive(server);
    await live.waitFor('ready');
    server.stub.liveFails({ message: DETAILS });
    await live.waitForClose();
    assert.equal(
      live.find('error')?.message,
      'The mentor could not reply. Please try again.'
    );
  });

  test('BLOCKS stack traces and quoted input for an unreadable request', async () => {
    const server = await start();
    const body = '{"text": FAKE-SECRET';
    const reply = await rawRequest(
      server.port,
      `POST /api/chat HTTP/1.1\r\nHost: ${server.host}\r\nOrigin: ${server.origin}\r\n` +
        `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
    );
    assert.match(reply, /^HTTP\/1\.1 400/);
    assert.match(reply, /The request could not be read\./);
    assert.doesNotMatch(reply, /FAKE|SyntaxError|node_modules/);
  });
});
