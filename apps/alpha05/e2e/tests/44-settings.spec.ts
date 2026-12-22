/**
 * Settings (#3180; ACC-06, ACC-13, ACC-14, ACC-15 status, ACC-35, ACC-61;
 * RB-SETTINGS), against the suite's chain. Settings is reached from the
 * navigation on every width; mode, theme and language need no wallet, apply
 * at once and survive a reload; a language not yet translated is said to
 * show English. A connected wallet sees which Terms it has accepted on its
 * network (none in force, then a version in force not yet accepted, asked at
 * the first action that needs it), and the fee-discount setting. The page
 * says this build sends no diagnostics. Your data (ACC-55): the count an
 * erasure would remove is stated before confirming; the download carries the
 * app's records and names the connected wallet; erasure disconnects the
 * wallet, resets every preference after the reload and reports what it
 * removed. Runs on the desktop and the phone; the chain is reverted.
 */
import { readFile } from 'node:fs/promises';
import { keccak256, toHex } from 'viem';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { closeOutOnly, connectWallet, expect, openMenu, test } from '../lib/wallet';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Click the download button and parse the file it saves. */
async function download(page: Page): Promise<{ records: Record<string, unknown>; walletAddresses: string[]; notIncluded: Record<string, unknown> }> {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('settings-data-download').click()]);
  expect(file.suggestedFilename()).toMatch(/^vaipakam-app-data-\d{4}-\d{2}-\d{2}\.json$/);
  return JSON.parse(await readFile((await file.path())!, 'utf8'));
}

/** Erase after reading the stated count; returns that count. */
async function erase(page: Page): Promise<number> {
  const data = page.getByTestId('settings-data');
  await data.getByTestId('settings-data-erase').click();
  const confirm = data.getByTestId('settings-data-confirm');
  await expect(confirm).toContainText('cannot be undone');
  await expect(confirm).toContainText('Your positions and history on chain are public and cannot be erased from here.');
  const count = Number(await data.getByTestId('settings-data-count').getAttribute('data-count'));
  expect(count).toBeGreaterThan(0);
  await expect(confirm).toContainText(`This erases ${count} items`);
  await confirm.getByTestId('settings-data-erase-confirm').click();
  await expect(page.getByTestId('settings-data-report')).toContainText('Erased at', { timeout: 15_000 });
  return count;
}

test('without a wallet: reached from the navigation; mode, theme and language apply at once and persist', async ({ page }) => {
  await page.goto('/');
  await openMenu(page);
  await page.getByTestId('nav-settings').click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

  // Mode: the page's switch and the reader's choice agree after a reload.
  const mode = page.getByTestId('settings-mode');
  await mode.getByRole('button', { name: 'Advanced' }).click();
  await expect(mode.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-pressed', 'true');
  await expect(mode).not.toContainText('Advanced adds');
  const modeHelp = mode.locator('.settings-card-heading').getByRole('button', { name: 'Why?' });
  await modeHelp.click();
  await expect(page.getByRole('dialog')).toContainText('Advanced adds the exit and settlement tools');
  await page.keyboard.press('Escape');
  await expect(modeHelp).toBeFocused();
  await page.reload();
  await expect(mode.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-pressed', 'true');
  await mode.getByRole('button', { name: 'Basic' }).click();
  await expect(mode.getByRole('button', { name: 'Basic' })).toHaveAttribute('aria-pressed', 'true');

  // Theme: a choice stamps the page and is kept; System follows the device.
  await page.emulateMedia({ colorScheme: 'light' });
  const theme = page.getByTestId('settings-theme');
  for (const choice of ['light', 'dark']) {
    await page.getByTestId(`settings-theme-${choice}`).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', choice);
    const headingIsInside = await theme.evaluate((card) => {
      const title = card.querySelector('h3')!.getBoundingClientRect();
      const controls = card.querySelector('.segment')!.getBoundingClientRect();
      return title.top > card.getBoundingClientRect().top && title.bottom < controls.top;
    });
    expect(headingIsInside).toBe(true);
  }
  await expect(page.getByTestId('settings-theme-dark')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('settings-theme-system').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('settings-theme-state')).toContainText('Using your device theme (Light).');

  // Language: ten offered; one not translated yet says it shows English.
  const select = page.getByTestId('settings-language-select');
  await expect(select.locator('option')).toHaveCount(10);
  const language = page.getByTestId('settings-language');
  await expect(language.locator('.settings-card-heading .settings-topic svg')).toHaveAttribute('aria-hidden', 'true');
  await language.locator('.settings-card-heading').getByRole('button', { name: 'Why?' }).click();
  await expect(page.getByRole('dialog', { name: 'Language' })).toContainText('applies across Vaipakam sites');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-language-state')).toHaveCount(0);
  await select.selectOption('es');
  await expect(page.getByTestId('settings-language-state')).toContainText('not translated into that language yet, so it shows English');
  // The page declares the language its text is in, which is still English.
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.reload();
  await expect(page.getByTestId('settings-language-select')).toHaveValue('es');
  await page.getByTestId('settings-language-select').selectOption('en');
  await expect(page.getByTestId('settings-language-state')).toHaveCount(0);

  // Without a wallet: no Terms read, no fee setting; privacy said plainly.
  await expect(page.getByTestId('settings-legal')).toContainText('Connect a wallet to see which Terms it has accepted.');
  await expect(page.getByTestId('settings-fees')).toHaveCount(0);
  const privacy = page.getByTestId('settings-privacy');
  await expect(page.getByTestId('settings-display')).toHaveAttribute('open', '');
  await expect(page.getByTestId('settings-wallet')).not.toHaveAttribute('open', '');
  await expect(page.getByTestId('settings-install')).toHaveCount(0);
  await expect(page.getByTestId('settings-diagnostics')).toBeHidden();
  await privacy.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(privacy.getByRole('heading', { name: 'Browser privacy' })).toBeVisible();
  await expect(page.getByTestId('settings-diagnostics')).toBeVisible();
  await expect(page.getByTestId('settings-diagnostics')).toContainText('sends no error reports or diagnostics to any server');

  // Your data: choose a dark theme and Advanced, download, then erase; after
  // the reload every preference is back to its default and the report stays.
  await page.getByTestId('settings-theme-dark').click();
  await mode.getByRole('button', { name: 'Advanced' }).click();
  await expect(page.getByTestId('settings-install')).toBeVisible();
  const body = await download(page);
  expect(body.records['app.theme']).toBe('dark');
  expect(body.records['app.mode']).toBe('advanced');
  expect(body.walletAddresses).toEqual([]);
  expect(Object.keys(body.records).every((k) => k.startsWith('app.') || k.startsWith('alpha05.') || k.startsWith('vaipakam:language'))).toBe(true);
  await erase(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('settings-theme-state')).toContainText('Using your device theme');
  await expect(page.getByTestId('settings-mode').getByRole('button', { name: 'Basic' })).toHaveAttribute('aria-pressed', 'true');
  await expect(privacy).toHaveAttribute('open', '');
  await expect(page.getByTestId('settings-data-report')).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('app.')))).toEqual([]);
  await fitsWidth(page);
});

test('when the browser will not keep the report for the reload, the page stays and shows it', async ({ page }) => {
  await page.goto('/settings');
  await page.getByTestId('settings-theme-dark').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // This tab's storage refuses the report alone.
  await page.evaluate((key) => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === key) throw new Error('refused');
      return set.call(this, k, v);
    };
  }, 'alpha05.dataRights.report');
  await page.getByRole('link', { name: 'Privacy and your data' }).click();
  await erase(page);
  await expect(page.getByTestId('settings-data-unsaved')).toContainText('would not keep the report through a reload, so the page did not reload');
  await page.getByTestId('settings-data-reload').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light', { timeout: 30_000 });
  await expect(page.getByTestId('settings-data-report')).toHaveCount(0);
  await fitsWidth(page);
});

test('with a wallet: the Terms state on this network and the no-holding-discount fee line', async ({ launchWallet }) => {
  test.setTimeout(180_000);
  const sc = scenario({ lender: 'freshLender' });
  const { page, account } = await launchWallet('freshLender');
  await page.goto('/settings');
  await connectWallet(page);
  const jumps = page.getByRole('navigation', { name: 'Settings sections' });
  await jumps.getByRole('link', { name: 'Risk access' }).click();
  const riskHeading = page.getByTestId('settings-risk').locator('.settings-card-heading').getByRole('heading', { name: 'Risk access' });
  await expect(riskHeading).toBeFocused();
  await expect(page.getByTestId('settings-wallet')).toHaveAttribute('open', '');
  const automation = page.getByTestId('settings-automation');
  await expect(automation).not.toHaveAttribute('open', '');
  await jumps.getByRole('link', { name: 'Automation and sharing' }).click();
  await expect(automation.getByTestId('settings-keepers')).toBeVisible();
  await expect(automation.getByTestId('settings-view-links')).toBeVisible();
  await jumps.getByRole('link', { name: 'Risk access' }).click();
  const terms = page.getByTestId('settings-terms');
  await expect(terms).toHaveAttribute('data-terms', 'none', { timeout: 30_000 });
  await expect(terms).toContainText('No Terms of Service are in force on');
  // The fixture installs no platform token, so the fee section says no
  // holding discount applies and offers no discount setting.
  const fees = page.getByTestId('settings-fees').getByRole('region', { name: 'Fee discount', exact: true });
  await expect(fees).toHaveAttribute('data-consent', 'no-hold-discount', { timeout: 30_000 });
  await expect(fees.getByTestId('consent-no-hold-discount')).toBeVisible();
  await expect(fees.getByTestId('consent-toggle')).toHaveCount(0);

  await sc.diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
  await page.reload();
  await closeOutOnly(page);
  await expect(terms).toHaveAttribute('data-terms', 'needed', { timeout: 30_000 });
  await expect(terms).toContainText('Version 1 is in force on');
  await expect(terms).toContainText('Without accepting, you can still deposit, repay, claim, withdraw and change safety settings.');
  await expect(terms.getByRole('link', { name: 'Read the Terms (version 1)' })).toBeVisible();
  await fitsWidth(page);

  // The download names the connected wallet and leaves the wallet
  // connection's own items out; erasure ends the connection.
  await jumps.getByRole('link', { name: 'Privacy and your data' }).click();
  const body = await download(page);
  expect(body.walletAddresses).toContain(account.address.toLowerCase());
  expect(Number(body.notIncluded.walletConnectionItems)).toBeGreaterThan(0);
  await erase(page);
  await expect(page.getByTestId('settings-data-report')).toContainText('Your wallet was disconnected.');
  await expect(page.getByTestId('settings-data-report')).toContainText('wallet marker(s) were written back so no wallet reconnects by itself');
  await expect(page.getByTestId('settings-legal')).toContainText('Connect a wallet to see which Terms it has accepted.');
  // The wallet still authorises this site, yet a later load does not
  // reconnect it: only the kept marker stands between them.
  await page.reload();
  await expect(page.getByTestId('settings-legal')).toContainText('Connect a wallet to see which Terms it has accepted.', { timeout: 30_000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('wagmi.store') ?? '{}') as { state?: { current?: string | null } });
  expect(stored.state?.current ?? null).toBeNull();
});
