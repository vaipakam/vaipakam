/**
 * Asset trust (#3446, #4077, RB-ASSET-TRUST): a chosen token's badge is the
 * platform's own liquidity tier, read from the chain; a public market rank,
 * matched by contract address, is an extra line shown only from a fresh
 * list. The stand-in index stores no list by default, as on the live test
 * networks; each step stores the list it needs and reloads the page.
 * Then the search: ranked tokens by name or symbol with their full address,
 * a suggested test token with its label, and the address filled on a pick.
 * Nothing is signed. Runs on the desktop and the phone project.
 */
import { erc20Abi, type Hex } from 'viem';
import { WETH } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { setRankings, type StubRankingSource } from '../lib/stub';
import { connectWallet, expect, test } from '../lib/wallet';

const CHAIN = 84532;
const NOW = Math.floor(Date.now() / 1000);
const stored = (at = NOW - 3600): StubRankingSource => ({ listFetchedAt: at, lastRun: { fetchedAt: at, ok: true, rowCount: 2, detail: null } });
const weth = WETH.toLowerCase();
/** Addresses with no code, standing in for ranked tokens elsewhere. */
const LOOKALIKE = '0x' + '1'.repeat(40);
const USDC = '0x' + '2'.repeat(40);
const rank = (n: number, symbol: string, name: string) => ({ rank: n, symbol, name });

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Open Borrow afresh (so the rankings are read again) and pick `lending`. */
async function pick(page: Page, lending: Hex): Promise<void> {
  await page.goto('/borrow');
  await connectWallet(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(lending);
}

const lendingTrust = (page: Page) => page.getByTestId('pick-lending').getByTestId('asset-trust');

test('a chosen token shows the platform’s own liquidity tier; an outside rank is an extra line, only from a fresh list', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const { page } = await launchWallet('borrower');

  // No list stored: the badge is the platform's own measurement, and
  // nothing is said about rank.
  await pick(page, WETH);
  await expect(lendingTrust(page)).toHaveAttribute('data-trust', 'tier', { timeout: 30_000 });
  const tier = lendingTrust(page).getByTestId('trust-tier');
  await expect(tier).toHaveAttribute('data-tier', /^[0-3]$/, { timeout: 30_000 });
  await expect(tier).toContainText(/Liquidity tier [1-3] of 3|No liquidity tier/);
  if ((await tier.getAttribute('data-tier')) !== '0') {
    await expect(tier).not.toContainText('A simulated sale of');
    await tier.getByRole('button', { name: 'Why?' }).click();
    await expect(page.getByRole('dialog', { name: 'How this badge is measured' })).toContainText('A simulated sale of');
    await page.keyboard.press('Escape');
    await expect(tier.getByRole('button', { name: 'Why?' })).toBeFocused();
  }
  await expect(lendingTrust(page)).toContainText('Base Sepolia is a test network');
  await expect(lendingTrust(page).getByTestId('trust-rank-line')).toHaveCount(0);
  await expect(lendingTrust(page)).not.toContainText('not in the top 500');
  // A test token the deployment publishes is labelled one.
  await page.getByTestId('pick-collateral').locator('select').selectOption(tliq);
  await expect(page.getByTestId('pick-collateral').getByTestId('asset-trust')).toHaveAttribute('data-trust', 'test');
  await fitsWidth(page);

  // A fresh list: the rank shows as an extra line with its attribution,
  // and the badge is unchanged.
  await setRankings({
    chainId: CHAIN,
    sources: { cg: stored(), cp: stored() },
    assets: [{ address: weth, ranks: { cg: rank(3, 'WETH', 'Wrapped Ether') } }],
  });
  await pick(page, WETH);
  const line = lendingTrust(page).getByTestId('trust-rank-line');
  await expect(line).toHaveCount(1, { timeout: 30_000 });
  await expect(line).toContainText('#3 by market value on Base Sepolia');
  await expect(line).toContainText('Ranking data from CoinGecko.');
  await expect(lendingTrust(page).getByTestId('trust-tier')).toBeVisible();

  // The symbol ranked at another address, in a fresh list: a possible copy.
  await setRankings({
    chainId: CHAIN,
    sources: { cg: stored(), cp: stored() },
    assets: [{ address: LOOKALIKE, ranks: { cg: rank(2, 'WETH', 'Wrapped Ether') } }],
  });
  await pick(page, WETH);
  await expect(lendingTrust(page)).toContainText(
    `Possible copy: WETH shares the name or symbol of WETH (Wrapped Ether), ranked #2 at a different address, ${LOOKALIKE}.`,
    { timeout: 30_000 },
  );

  // A stale list says nothing, not even the copy warning it would carry.
  await setRankings({
    chainId: CHAIN,
    sources: { cg: stored(NOW - 3 * 86_400), cp: { listFetchedAt: null, lastRun: null } },
    assets: [{ address: LOOKALIKE, ranks: { cg: rank(2, 'WETH', 'Wrapped Ether') } }],
  });
  await pick(page, WETH);
  await expect(lendingTrust(page).getByTestId('trust-tier')).toBeVisible({ timeout: 30_000 });
  await expect(lendingTrust(page)).not.toContainText('Possible copy');

  // The index cannot answer: the badge stands, and no warning is raised.
  await setRankings({ down: true });
  await pick(page, WETH);
  await expect(lendingTrust(page).getByTestId('trust-tier')).toBeVisible({ timeout: 30_000 });
  await expect(lendingTrust(page)).not.toContainText('could not be read');
  await fitsWidth(page);
});

test('token search lists ranked tokens with their full address and fills the one picked', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const tliqSymbol = await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'symbol' });
  await setRankings({
    chainId: CHAIN,
    sources: { cg: stored(), cp: stored() },
    assets: [
      { address: weth, ranks: { cg: rank(2, 'WETH', 'Wrapped Ether') } },
      { address: USDC, ranks: { cg: rank(5, 'USDC', 'USD Coin'), cp: rank(6, 'USDC', 'USD Coin') } },
    ],
  });
  const { page } = await launchWallet('borrower');
  await page.goto('/borrow');
  await connectWallet(page);
  const leg = page.getByTestId('pick-lending');
  await leg.locator('select').selectOption('other');
  const search = leg.getByRole('textbox', { name: 'Search by name or symbol, or paste the address' });

  // By symbol: the ranked token, its tier and its full address.
  await search.fill('usd');
  const hits = leg.getByTestId('token-hit');
  // Ranked tokens come first; a suggested test token may follow.
  await expect(hits.first()).toContainText('USDC · USD Coin', { timeout: 30_000 });
  await expect(hits.first()).toContainText('Top 100, #5');
  await expect(hits.first()).toContainText(USDC);
  await expect(hits.first().getByRole('link', { name: USDC })).toHaveAttribute('href', `https://sepolia.basescan.org/token/${USDC}`);

  // A suggested test token is found by its symbol, with its label.
  await search.fill(tliqSymbol.slice(0, 3));
  await expect(leg.getByTestId('token-search')).toContainText('test token');
  await expect(leg.getByTestId('token-search')).toContainText(tliq);

  // By name, then picked: the address fills in and its tier is read.
  await search.fill('wrapped');
  await expect(hits.first()).toContainText(weth);
  await hits.first().locator('.token-hit-select').click();
  await expect(search).toHaveValue(weth);
  await expect(leg.getByTestId('token-search')).toHaveCount(0);
  await expect(lendingTrust(page).getByTestId('trust-rank-line')).toContainText('#2 by market value', { timeout: 30_000 });
  await fitsWidth(page);

  // Nothing ranked matches: say so.
  await search.fill('zzzz');
  await expect(leg.getByTestId('token-search')).toContainText('No ranked token on Base Sepolia matches; paste the contract address instead.');

  // An address attempt is checked as an address, not searched.
  await search.fill('0x12');
  await expect(leg).toContainText('This is not a token address.');
  await expect(leg.getByTestId('token-search')).toHaveCount(0);

  // The index down: the search says it cannot list ranked tokens.
  await setRankings({ down: true });
  await page.goto('/borrow');
  await connectWallet(page);
  await leg.locator('select').selectOption('other');
  await search.fill('usd');
  await expect(leg.getByTestId('token-search')).toContainText('The public rankings could not be read, so only suggested tokens are listed', {
    timeout: 30_000,
  });
  await fitsWidth(page);
});
