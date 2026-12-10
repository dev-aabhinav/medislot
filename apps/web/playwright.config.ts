import { defineConfig, devices } from '@playwright/test';

// Browser end-to-end tests: a real Chromium clicks through the real app
// (Vite dev server → API → Postgres + Redis). Run with `npm run e2e`.
//
// They use their OWN database (<name>_e2e, reset and re-seeded each run) and
// Redis database 1, so they never disturb your development data.

const baseDb = process.env.DATABASE_URL ?? 'postgres://medislot:medislot@localhost:5432/medislot';
const e2eDb = new URL(baseDb);
e2eDb.pathname = `${e2eDb.pathname}_e2e`;
const redis = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
redis.pathname = '/1';

const API_PORT = 4100;
const WEB_PORT = 5174;

export default defineConfig({
  testDir: './e2e',
  // Tests share one seeded database; running them one at a time keeps them
  // from taking each other's slots.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    // Optional: point at a Chromium that is already installed (e.g. in a
    // container where `playwright install` isn't possible).
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /mobile/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile/ },
  ],
  webServer: [
    {
      command: 'node ../api/src/scripts/prepare-e2e-db.ts && node ../api/src/server.ts',
      url: `http://localhost:${API_PORT}/api/health/ready`,
      env: {
        NODE_ENV: 'test',
        API_PORT: String(API_PORT),
        DATABASE_URL: e2eDb.toString(),
        REDIS_URL: redis.toString(),
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      env: { API_PROXY_TARGET: `http://localhost:${API_PORT}` },
      reuseExistingServer: false,
    },
  ],
});
