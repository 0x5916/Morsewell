import { defineConfig, devices } from '@playwright/test';

const acceptance = {
  command: 'npm run acceptance',
  url: 'http://127.0.0.1:4174/__acceptance',
  reuseExistingServer: !process.env.CI,
  timeout: 120_000
};

const preview = {
  command: process.env.PLAYWRIGHT_SKIP_BUILD
    ? 'npm run preview -- --host 127.0.0.1 --port 4177'
    : 'npm run build && npm run preview -- --host 127.0.0.1 --port 4177',
  url: 'http://127.0.0.1:4177/en',
  reuseExistingServer: !process.env.CI,
  timeout: 240_000
};

// A development build with the opt-in test-environment notice enabled. The
// default acceptance/preview servers deliberately keep it disabled, which is
// also the production default.
const testEnvironment = {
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
};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: process.env.CI ? 15_000 : 7_000 },
  reporter: 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    ...(
      [
        ['chromium', devices['Desktop Chrome']],
        ['firefox', devices['Desktop Firefox']],
        ['webkit', devices['Desktop Safari']]
      ] as const
    ).flatMap(([id, device]) => {
      // Firefox hydration occasionally outlasts the default expectation window
      // on loaded CI runners; the failed pages rendered moments after the cutoff.
      const firefoxTiming = id === 'firefox' ? { expect: { timeout: 15_000 } } : {};
      return [
        {
          name: `acceptance-${id}`,
          testMatch: '**/*.acceptance.spec.ts',
          use: { ...device, baseURL: 'http://127.0.0.1:4174' },
          ...firefoxTiming
        },
        {
          name: `preview-${id}`,
          testMatch: ['**/*.offline.spec.ts', '**/*.preview.spec.ts'],
          use: { ...device, baseURL: 'http://127.0.0.1:4177' },
          ...firefoxTiming
        }
      ];
    }),
    {
      // Chromium covers the opt-in dialog, dismissal and localization states.
      name: 'test-env-chromium',
      testMatch: '**/test-environment.spec.ts',
      use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:4179' }
    }
  ],
  webServer: [acceptance, preview, testEnvironment]
});
