import { defineConfig, devices } from '@playwright/test';

// The setup guide (e2e/setup.spec.ts) on its own database: the API on E2E_SETUP_API_URL must run on
// a freshly installed one (npm run setup:install -w apps/api -- --country LK ...), with the same
// AUTH_DEV_SHARED_SECRET / AUTH_ISSUER as E2E_DEV_SECRET / E2E_ISSUER. The main suite needs setup
// complete, so the guide can't share its database.
const apiUrl = process.env.E2E_SETUP_API_URL ?? 'http://localhost:3012';

export default defineConfig({
  testDir: 'e2e',
  testMatch: /setup\.spec\.ts/,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://localhost:5175', trace: 'retain-on-failure' },
  projects: [{ name: 'setup', use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 900 } } }],
  webServer: {
    command: 'npx vite --port 5175 --strictPort',
    url: 'http://localhost:5175',
    reuseExistingServer: !process.env.CI,
    env: { VITE_API_PROXY_TARGET: apiUrl, VITE_AUTH_MODE: 'dev-token' },
  },
});
