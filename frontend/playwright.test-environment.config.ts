import { defineConfig, devices } from '@playwright/test';

// The enabled test-environment notice needs its own SvelteKit dev server: two
// dev servers in one checkout would share `.svelte-kit` and interfere with the
// acceptance suite. CI runs this config as a separate chromium step.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    baseURL: 'http://127.0.0.1:4179'
  },
  projects: [
    {
      name: 'test-env-chromium',
      testMatch: '**/test-environment.spec.ts',
      use: { ...devices['Desktop Chrome'] }
    }
  ],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4179',
    url: 'http://127.0.0.1:4179/en',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      ...process.env,
      PUBLIC_API_BASE: 'http://localhost:8080/v1',
      PUBLIC_GOOGLE_CLIENT_ID: '',
      PUBLIC_TEST_ENVIRONMENT: 'true',
      PUBLIC_OFFICIAL_URL: 'https://morsewell.com'
    }
  }
});
