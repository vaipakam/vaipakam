/**
 * Facts beside a choice (#4531): the line under a rate that already meets an
 * offer waiting on the other side, and a pair's Prices view with the sources
 * the platform reads. Neither changes or blocks anything on the form.
 */
import type { Hex } from 'viem';
import { postLenderOffer, WETH } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';
import { chooseTerm, formField } from '../lib/wizard';

const CHAIN = 84532;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('a request at a rate lenders already offer says so, and one below it does not', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.05', collateralTliq: '250', rateBps: 500, days: 30 });

  const { page } = await launchWallet('borrower');
  await page.goto('/borrow');
  await connectWallet(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(WETH);
  await page.getByTestId('pick-collateral').locator('select').selectOption(tliq);
  await page.getByTestId('request-open').click();
  await expect(await formField(page, 'request-duration')).toContainText('30 days', { timeout: 60_000 });
  await chooseTerm(page, '30 days');
  const rate = await formField(page, 'request-rate');
  await rate.fill('6');
  const line = page.getByTestId('waiting-rates');
  await expect(line).toHaveAttribute('data-state', 'crosses', { timeout: 60_000 });
  await expect(line).toContainText('Lenders are offering 5% for this pair and term now. Your request asks 6%.');
  await fitsWidth(page);
  await rate.fill('4');
  await expect(page.locator('[data-testid="waiting-rates"][data-state="crosses"]')).toHaveCount(0);
  await expect(rate).toHaveValue('4');
});

test('a pair’s Prices view lists each asset’s sources, its latest price, and whether the pair is calm', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.05', collateralTliq: '250', rateBps: 500, days: 30 });

  const { page } = await launchWallet('visitor');
  await page.goto(`/markets?chain=${CHAIN}&lending=${WETH}&collateral=${tliq}&side=borrow`);
  await page.getByTestId('market-prices').click({ timeout: 60_000 });
  const view = page.getByTestId('price-sources');
  await expect(view).toContainText('never from the person who made an offer');
  const assets = view.getByTestId('price-source');
  await expect(assets).toHaveCount(2, { timeout: 60_000 });
  for (const i of [0, 1]) {
    await expect(assets.nth(i)).toHaveAttribute('data-state', 'priced');
    await expect(assets.nth(i)).toContainText('Main source: Chainlink');
  }
  await expect(view.getByTestId('price-calm')).toContainText('calm');
  await fitsWidth(page);
});
