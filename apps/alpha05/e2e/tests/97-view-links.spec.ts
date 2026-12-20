/**
 * Read-only links (#4207). The owner makes a link on Settings by signing a
 * message (no transaction); the request carries only the hash of the link's
 * secret, and the link shown once carries the secret after `#`. Opened in a
 * browser with no wallet, the page loads no wallet code, says it covers one
 * network only, and reads that address there. The owner's list shows the
 * label, the network and when it was last opened; once withdrawn, the link
 * shows "no longer active" and nothing about the account. A link the
 * service cannot check is said to be unchecked, never withdrawn.
 */
import { keccak256, verifyMessage, type Hex } from 'viem';
import type { Browser, Page } from '@playwright/test';
import { requestKeyHash } from '@vaipakam/lib/alertsMessage';
import { buildViewLinkCreateMessage } from '@vaipakam/lib/viewLinkMessage';
import { agentState, controlAgent } from '../lib/stub';
import { connectWallet, expect, test } from '../lib/wallet';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** A browser with no wallet at all: what a person the link was shared with has. */
async function viewer(browser: Browser, url: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(url);
  return page;
}

/** No module this page loaded is wallet code (the dev server serves each
 *  dependency as its own file, so a wallet library would be listed). */
async function loadedNoWalletCode(page: Page): Promise<void> {
  const names = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
  expect(names.length).toBeGreaterThan(0);
  expect(names.filter((n) => /wagmi|connectkit|walletconnect|coinbase|metamask|src\/chain\/wagmi/i.test(n))).toEqual([]);
}

test('a read-only link is made by signing, opens without a wallet on one network, and stops when withdrawn', async ({ launchWallet, browser }) => {
  await controlAgent({ reset: true });
  const { page, account } = await launchWallet('lender');
  const me = account.address;
  await page.goto('/settings#settings-view-links');
  await connectWallet(page);
  const section = page.getByTestId('settings-view-links');
  await expect(section).toBeVisible({ timeout: 30_000 });
  await expect(section.getByTestId('view-links-limit')).toContainText('cannot make a person forget an address they have already seen');
  await expect(section.getByTestId('view-links-scope')).toContainText('Base Sepolia only');

  await section.getByTestId('view-links-label').fill('Accountant');
  await section.getByTestId('view-links-expiry').selectOption('30');
  await section.getByTestId('view-links-create').click();
  const urlText = section.getByTestId('view-links-url');
  await expect(urlText).toBeVisible({ timeout: 30_000 });
  const url = (await urlText.textContent())!;
  expect(url).toMatch(/\/view#0x[0-9a-f]{64}$/);
  const secret = url.split('#')[1] as Hex;

  // The request named the hash, never the secret, and the wallet signed
  // exactly the words the service rebuilds.
  const { requests } = await agentState();
  const made = requests.filter((r) => r.path === '/view-links').at(-1)!;
  const b = made.body as { wallet: Hex; chain_id: number; issuedAt: number; signature: Hex; requestKey: Hex; id: string; label: string; expiresAt: number };
  expect(b.id).toBe(keccak256(secret));
  expect(JSON.stringify(made.body)).not.toContain(secret.slice(2));
  expect(b.label).toBe('Accountant');
  expect(b.expiresAt - b.issuedAt).toBeGreaterThan(29 * 86_400);
  expect(
    await verifyMessage({
      address: me,
      message: buildViewLinkCreateMessage(b.wallet, b.chain_id, { id: b.id, label: b.label, expiresAt: b.expiresAt }, b.issuedAt, requestKeyHash(b.requestKey)),
      signature: b.signature,
    }),
  ).toBe(true);
  await fitsWidth(page);

  // Opened in a browser with no wallet: one network, stated as such.
  const view = await viewer(browser, url);
  const active = view.getByTestId('view-active');
  await expect(active).toBeVisible({ timeout: 30_000 });
  await expect(view.getByTestId('view-address')).toHaveText(me.toLowerCase());
  await expect(view.getByTestId('view-network')).toHaveText('Base Sepolia');
  await expect(view.getByTestId('view-scope')).toHaveText('This view covers Base Sepolia only. This address may hold positions on other networks that are not shown here.');
  await expect(view.getByTestId('view-read-at')).toBeVisible({ timeout: 30_000 });
  for (const id of ['view-loans', 'view-offers', 'view-vault']) await expect(view.getByTestId(id)).toBeVisible();
  await expect(view.getByText('Accountant')).toHaveCount(0);
  await loadedNoWalletCode(view);
  await fitsWidth(view);

  // The owner's list: label, network, last opened.
  await section.getByTestId('view-links-show').click();
  const row = section.getByTestId('view-link-row');
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText('Accountant on Base Sepolia');
  await expect(row).toContainText('Last opened');

  // Withdrawn: the page shows one line and nothing about the account.
  await row.getByTestId('view-link-withdraw').click();
  await expect(section.getByTestId('view-links-run')).toContainText('Withdrawn: 1', { timeout: 30_000 });
  await view.reload();
  await expect(view.getByTestId('view-inactive')).toContainText('This link is no longer active.', { timeout: 30_000 });
  await expect(view.getByTestId('view-active')).toHaveCount(0);
  await expect(view.getByText(me.toLowerCase())).toHaveCount(0);
});

test('an unchecked link is never called withdrawn, and a damaged one is named', async ({ browser, baseURL }) => {
  await controlAgent({ reset: true });
  const secret = `0x${'ab'.repeat(32)}`;
  // Every open is refused while the route stands: the dev build runs the
  // check twice (React's strict mode), so a one-shot refusal could be spent
  // on the discarded first run.
  const context = await browser.newContext();
  await context.route('**/view-links/open', (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'view-links-unavailable' }) }),
  );
  const down = await context.newPage();
  await down.goto(`${baseURL}/view#${secret}`);
  await expect(down.getByTestId('view-unknown')).toContainText('says nothing about whether it is still active', { timeout: 30_000 });
  await expect(down.getByTestId('view-inactive')).toHaveCount(0);

  // A link nobody made answers exactly as a withdrawn one does.
  await context.unroute('**/view-links/open');
  await down.reload();
  await expect(down.getByTestId('view-inactive')).toContainText('This link is no longer active.', { timeout: 30_000 });

  const damaged = await viewer(browser, `${baseURL}/view#0x12`);
  await expect(damaged.getByTestId('view-no-secret')).toContainText('the part after the # is missing or damaged');
});
