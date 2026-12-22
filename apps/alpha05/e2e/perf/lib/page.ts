/**
 * The page a speed-tier task starts from (#4770): the shared wallet
 * fixture's page, left to finish opening before the task begins, with a
 * record of what happens to it printed as it happens.
 *
 * - **Settled first.** The shared fixture returns while the app's root page
 *   is still loading. A task that navigates on top of that replaces a page
 *   mid-load, and shares the network and the processor with what that page
 *   was still doing.
 * - **Recorded.** When the page is lost under a wait, Playwright reports
 *   "element(s) not found" and not the loss. The lines here say whether the
 *   page crashed, closed or navigated, and what the app logged, so a failure
 *   shows whose it is. They are printed at once, not kept for the end of the
 *   test, so an error that ends the run leaves them behind.
 */
import type { Page } from '@playwright/test';
import { expect, test as base } from '../../lib/wallet';

export { expect };

const QUIET_LIMIT_MS = 5_000;
const LINE_MAX = 400;

type Log = (what: string) => void;

function pageLog(task: string): Log {
  const from = Date.now();
  return (what) => {
    const at = ((Date.now() - from) / 1000).toFixed(1);
    console.log(`[page: ${task}] +${at}s ${what.replace(/\s+/g, ' ').slice(0, LINE_MAX)}`);
  };
}

function watch(page: Page, log: Log): void {
  page.on('crash', () => log('CRASHED: the browser lost this page'));
  page.on('close', () => log('closed'));
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) log(`navigated to ${frame.url()}`);
  });
  page.on('pageerror', (e) => log(`uncaught error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') log(`console error: ${m.text()}`);
  });
}

/** The app's root page loaded and drawn, and its opening requests done. */
async function settle(page: Page, log: Log): Promise<void> {
  await page.waitForLoadState('load');
  await page.locator('#root > *').first().waitFor({ state: 'visible' });
  // Not a condition of the task: with a wallet connected the app keeps
  // retrying what this tier does not serve. The line says which way it went.
  const quiet = await page.waitForLoadState('networkidle', { timeout: QUIET_LIMIT_MS }).then(
    () => true,
    (e: Error) => {
      if (e.name !== 'TimeoutError') throw e;
      return false;
    },
  );
  log(quiet ? 'first page settled' : `first page loaded, still sending requests after ${QUIET_LIMIT_MS / 1000}s`);
}

export const test = base.extend({
  launchWallet: async ({ launchWallet, browser }, use, testInfo) => {
    const log = pageLog(testInfo.title.split(':')[0]);
    const lost = (): void => log('the browser itself went away');
    browser.on('disconnected', lost);
    await use(async (...args) => {
      const session = await launchWallet(...args);
      watch(session.page, log);
      await settle(session.page, log);
      return session;
    });
    // What closes from here on is the fixture's own teardown.
    log('task over');
    browser.off('disconnected', lost);
  },
});
