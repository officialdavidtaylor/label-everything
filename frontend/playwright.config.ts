import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: {
    ...devices['iPhone 13'],
    baseURL: 'http://127.0.0.1:4173',
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: [
    {
      command: 'node --experimental-strip-types tests/serve-print-core.ts',
      url: 'http://127.0.0.1:8097/healthz',
    },
    {
      command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173/app/',
      env: { LABEL_API_ORIGIN: 'http://127.0.0.1:8097' },
    },
  ],
});
