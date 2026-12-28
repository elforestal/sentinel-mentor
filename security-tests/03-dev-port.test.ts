/**
 * Control 3: DEV PORT (CC6.6).
 *
 * The development tests run the real Vite server. Every blocking request has a
 * valid Host, and a valid Origin unless the Origin is what is being tested.
 * Gemini is a STUB.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { request, startTestServer } from './helpers/harness.ts';

type App = Awaited<ReturnType<typeof startTestServer>>;

const get = (app: App, path: string) =>
  request(app.port, { path, headers: { Host: app.host, Origin: app.origin } });

/** Resolves with the first hot reload message, or the refusal status. */
function openHotReload(app: App, path: string, origin = app.origin) {
  return new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}${path}`, 'vite-hmr', {
      headers: { Host: app.host, Origin: origin },
    });
    ws.on('message', (data) => {
      resolve(data.toString());
      ws.close();
    });
    ws.on('unexpected-response', (_req, res) => {
      res.resume();
      resolve(`refused ${res.statusCode}`);
    });
    ws.on('error', reject);
  });
}

describe('Development (npm run dev)', () => {
  let app: App;
  let hotReloadPath: string;

  before(async () => {
    app = await startTestServer({}, { dev: true });
    // Vite puts a secret token in its page code. A real page would send it.
    const client = await get(app, '/@vite/client');
    const token = /const wsToken = "([^"]+)"/.exec(client.body)?.[1];
    assert.ok(token, 'found the Vite token');
    hotReloadPath = `/?token=${token}`;
  });
  after(() => app.stop());

  test('opens only one listening port in the whole process', () => {
    const listening = process
      .getActiveResourcesInfo()
      .filter((name) => name === 'TCPServerWrap');
    assert.equal(listening.length, 1);
  });

  test('ALLOWS the page and hot reload on the main port', async () => {
    const page = await get(app, '/');
    assert.equal(page.status, 200);
    assert.match(page.body, /<div id="root">/);
    assert.match(await openHotReload(app, hotReloadPath), /connected/);
  });

  test('BLOCKS hot reload when only the Origin is wrong', async () => {
    assert.equal(
      await openHotReload(app, hotReloadPath, 'https://evil.example'),
      'refused 403'
    );
  });

  test('BLOCKS WebSockets on any other path', async () => {
    assert.equal(await openHotReload(app, '/other'), 'refused 404');
  });

  test('BLOCKS the editor route, including names Vite also accepts', async () => {
    // No file is named, so nothing could open even if the block failed.
    // Vite itself would answer 500, so a 404 shows it was never reached.
    for (const path of [
      '/__open-in-editor',
      '/__open-in-editor/',
      '/__open-in-editor.x',
      '/__OPEN-in-editor',
    ]) {
      const res = await get(app, path);
      assert.equal(res.status, 404, path);
      assert.match(res.body, /Not found/);
    }
  });
});

describe('Production (npm start)', () => {
  let app: App;
  before(async () => {
    app = await startTestServer();
  });
  after(() => app.stop());

  test('ALLOWS the app', async () => {
    assert.equal((await get(app, '/api/health')).status, 200);
  });

  test('BLOCKS hot reload and the editor route', async () => {
    assert.equal(await openHotReload(app, '/'), 'refused 404');
    assert.equal((await get(app, '/__open-in-editor')).status, 404);
  });
});
