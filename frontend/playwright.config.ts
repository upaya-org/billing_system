import { defineConfig, devices } from '@playwright/test';

// End-to-end tests against the real API (see e2e/README section in frontend/README.md).
// The API must already be running on E2E_API_URL with a fresh, migrated database and
// AUTH_DEV_SHARED_SECRET / AUTH_ISSUER equal to E2E_DEV_SECRET / E2E_ISSUER.
const apiUrl = process.env.E2E_API_URL ?? 'http://localhost:3010';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  // One database, one book: tests post into the same ledger, so run them in order.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 900 } }, testIgnore: /(signin|setup)\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /screens\.spec\.ts/ },
    // Password sign-in and email 2FA through the real session cookie (production build on 5174).
    { name: 'signin', use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:5174' }, testMatch: /signin\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'npm run dev',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
      env: { VITE_API_PROXY_TARGET: apiUrl, VITE_AUTH_MODE: 'dev-token' },
    },
    {
      // A production build (always password sign-in) served with the same proxy; Vite allows one dev server.
      // --mode e2e skips .env.production (its VITE_API_BASE points at a deployed API); same origin here.
      command: 'npx vite build --mode e2e --outDir dist-e2e --emptyOutDir --logLevel warn && npx vite preview --outDir dist-e2e --port 5174 --strictPort',
      url: 'http://localhost:5174',
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: { VITE_API_PROXY_TARGET: apiUrl, VITE_API_BASE: '' },
    },
  ],
});
