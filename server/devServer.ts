/**
 * Control 3: DEV PORT (CC6.6). Development only; `npm start` never loads this.
 *
 * By default Vite opens port 24678 on every network interface for hot reload.
 * Giving it a server to use stops that. The relay below never listens on a
 * port. app.ts passes it connections from the main port, after the Host and
 * Origin checks.
 */
import http from 'http';
import { createServer as createViteServer } from 'vite';
import type { createSentinelServer } from './app.ts';

export async function addDevServer(
  sentinel: ReturnType<typeof createSentinelServer>
) {
  const relay = http.createServer();
  const vite = await createViteServer({
    server: {
      middlewareMode: true,
      ws: { server: relay },
      fs: {
        // Setting this replaces Vite's own list, so that list is repeated here.
        deny: [
          '.env',
          '.env.*',
          '*.{crt,pem,key,p12,pfx,cer,der}',
          '.npmrc',
          '.yarnrc.yml',
          '**/.git/**',
          '**/logs/**', // the audit log (Control 6)
        ],
      },
    },
    appType: 'spa',
  });
  sentinel.setHotReload(relay);
  sentinel.app.use(vite.middlewares);
  return vite;
}
