/**
 * The page a speed-tier task runs on (#4770): the shared wallet fixture's
 * page, opened once, on the task's own address, with a record of what
 * happens to it printed as it happens.
 *
 * - **Opened once.** The meter is on before the page's first request, so
 *   nothing has to be opened first and replaced. Replacing one page with
 *   another is where Playwright loses track of a page's responses, which
 *   ends the run.
 * - **Recorded.** When the page is lost under a wait, Playwright reports
 *   "element(s) not found" and not the loss. The lines here say whether the
 *   page crashed, closed or navigated, and what the app logged, so a failure
 *   shows whose it is. They are printed at once, not kept for the end of the
 *   test, so an error that ends the run leaves them behind.
 */
import type { Page } from '@playwright/test';
import { expect, test as base } from '../../lib/wallet';
import type { Role } from '../../lib/wallets';
import { PageMeter, TaskMeter } from './measure';

export { expect };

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

export interface Task {
  page: Page;
  task: TaskMeter;
}

export const test = base.extend<{ openTask: (name: string, role: Role, path: string) => Promise<Task> }>({
  launchWallet: async ({ launchWallet, browser }, use, testInfo) => {
    const log = pageLog(testInfo.title.split(':')[0]);
    const lost = (): void => log('the browser itself went away');
    browser.on('disconnected', lost);
    await use((role, opts = {}) =>
      launchWallet(role, {
        ...opts,
        beforeOpen: async (session) => {
          watch(session.page, log);
          await opts.beforeOpen?.(session);
        },
      }),
    );
    // What closes from here on is the fixture's own teardown.
    log('task over');
    browser.off('disconnected', lost);
  },
  openTask: async ({ launchWallet }, use) => {
    await use(async (name, role, path) => {
      let task: TaskMeter | undefined;
      const { page } = await launchWallet(role, {
        path,
        beforeOpen: async (s) => {
          task = new TaskMeter(name, await PageMeter.on(s.page), s.flags);
        },
      });
      if (!task) throw new Error('the page opened before its meter was on');
      await page.waitForLoadState('load');
      return { page, task };
    });
  },
});
