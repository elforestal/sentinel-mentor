import fs from 'fs';
import { defineConfig } from '@playwright/test';

const preinstalledShell =
  '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';

export default defineConfig({
  testDir: './tests',
  timeout: 30000,
  use: {
    baseURL: 'http://localhost:3000',
    headless: true,
    ...(fs.existsSync(preinstalledShell)
      ? { launchOptions: { executablePath: preinstalledShell } }
      : {}),
  },
});
