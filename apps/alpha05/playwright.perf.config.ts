/**
 * The speed tier (#4443 part 2): the common tasks timed and counted on a
 * phone-sized touch device under a slow network and processor profile,
 * against a production build of the app served compressed over HTTP/2
 * (`e2e/perf/global-setup.ts`). Its figures land in
 * `e2e/.state/perf-figures.json`, and `scripts/perf-budget.mjs --source
 * tasks` checks them against `perf/budgets.json`.
 *
 * One project only: the budgets are stated for a phone, and the run is
 * timed, so it runs once, serially, with no retries (a retry would hide a
 * slow run behind a fast one).
 */
import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config';

export default defineConfig({
  testDir: './e2e/perf',
  testMatch: '*.perf.ts',
  globalSetup: './e2e/perf/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 600_000,
  retries: 0,
  reporter: baseConfig.reporter,
  use: {
    baseURL: 'https://127.0.0.1:4176',
    // The run's own server on the loopback address, with the certificate the
    // setup made for it (HTTP/2 needs TLS).
    launchOptions: { args: ['--ignore-certificate-errors'] },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } },
  ],
});
