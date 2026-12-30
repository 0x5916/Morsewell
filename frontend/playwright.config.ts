import { defineConfig, devices } from '@playwright/test';
import { release } from './scripts/release.ts';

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

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: process.env.CI ? 2 : '50%',
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: process.env.CI ? 15_000 : 7_000 },
  reporter: 'list',
  use: {
    serviceWorkers: 'block',
    // Most flows start after the release tour. Its own suite uses fresh storage.
    storageState: {
      cookies: [],
      origins: [acceptance.url, preview.url].map((url) => ({
        origin: new URL(url).origin,
        localStorage: [{ name: 'morsewell.whats-new', value: release }]
      }))
    },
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
    })
  ],
  webServer: [acceptance, preview]
});
