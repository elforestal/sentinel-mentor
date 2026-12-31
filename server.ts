import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { createSentinelServer } from './server/app.ts';
import { AUDIT_LOG_FILE, AuditLog } from './server/audit.ts';
import { hideErrorDetails } from './server/errors.ts';
import { BIND_ADDRESS, LIMITS } from './server/policy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

// Production unless --dev is given, so forgetting a setting is the safe case.
// A flag works the same in every Windows, Mac, and Linux shell.
const IS_DEV = process.argv.includes('--dev');
if (!IS_DEV) {
  // Express reads this. It keeps stack traces out of error responses.
  process.env.NODE_ENV = 'production';
}

function createGeminiClient(apiVersion?: string) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const ai = createGeminiClient();
const liveAi = createGeminiClient('v1beta');

async function startServer() {
  const audit = new AuditLog(AUDIT_LOG_FILE, LIMITS.auditRepeatsPerMinute);
  const sentinel = createSentinelServer(
    {
      getChatClient: () => ai ?? createGeminiClient(),
      getLiveClient: () => liveAi ?? createGeminiClient('v1beta'),
      isConfigured: () => Boolean(process.env.GEMINI_API_KEY),
    },
    audit
  );
  const { app, server } = sentinel;

  if (IS_DEV) {
    // Imported here so production never loads Vite.
    const { addDevServer } = await import('./server/devServer.ts');
    await addDevServer(sentinel);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      throw new Error('The app is not built yet. Use "npm start", which builds it first.');
    }
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }
  // Must stay after every route, so it also covers the page files.
  app.use(hideErrorDetails);

  server.listen(PORT, BIND_ADDRESS, () => {
    // Only after the port is ours. A second copy that fails to start must not
    // write to the log of the one already running.
    audit.record('server_started');
    console.log(`Sentinel Mentor server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
