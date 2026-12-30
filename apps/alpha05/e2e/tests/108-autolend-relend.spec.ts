/**
 * "Lend again what comes back" on a running Auto-lend's card, on Positions,
 * against the suite's chain (#3934). An Auto-lend with no end date lends
 * again by default, and the card says so. Its owner switches that off
 * through a reviewed, dry-run flow measured from the transaction's own log,
 * the chain agrees, and the card then says it is off by choice; switched
 * back on, it is on by choice. The suite reverts the chain after every test.
 */
import type { Page } from '@playwright/test';
import { erc20Abi, parseEther, type Hex } from 'viem';
import { WETH } from '@vaipakam/anvil-harness/lending';
import { addLendingBalanceSigned } from '@vaipakam/anvil-harness/vaultFunding';
import { scenario, txDeadline } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';

const WETH_ABI = [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }] as const;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** Sign the open review and wait for the measured outcome. */
async function sign(page: Page, now: string, after: string, outcome: string): Promise<void> {
  const flow = page.getByTestId('autolend-relend-review');
  await expect(flow.locator('.receipt')).toContainText(now, { timeout: 60_000 });
  await expect(flow.locator('.receipt')).toContainText(after);
  await expect(flow.locator('.receipt')).toContainText('This moves no money now');
  await fitsWidth(page);
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  await expect(finish).toContainText(outcome);
  await finish.getByRole('button', { name: 'Close' }).click();
  await expect(flow).toHaveCount(0);
}

test('a running Auto-lend says whether repaid money is lent again, and its owner switches it', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const lender = accountFor('lender').address;
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('1'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await sc.diamondWrite('lender', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 500n, 5000, 30, parseEther('0.05'), false, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await addLendingBalanceSigned(sc, 'lender', WETH, parseEther('0.5'));
  const setting = () => sc.read<readonly [boolean, boolean]>('getRelendReturns', [lender, WETH, tliq, 0]);
  expect(await setting()).toEqual([true, false]);

  const { page } = await launchWallet('lender');
  await page.goto('/positions');
  await connectWallet(page);
  const card = page.getByTestId('autolend-relend');
  // No end date: the usual setting is on.
  await expect(card).toHaveAttribute('data-state', 'on', { timeout: 60_000 });
  await expect(card.getByTestId('autolend-relend-state')).toHaveText('On, the usual setting for an Auto-lend with no end date');
  await fitsWidth(page);

  // Switched off, measured, and the chain agrees.
  await card.getByTestId('autolend-relend-off').click();
  await sign(page, 'On, the usual setting', 'Off, as you chose', 'Re-lending of repayments switched off');
  expect(await setting()).toEqual([false, true]);
  await expect(card).toHaveAttribute('data-state', 'off', { timeout: 60_000 });
  await expect(card.getByTestId('autolend-relend-state')).toHaveText('Off, as you chose');

  // Back on, now by choice.
  await card.getByTestId('autolend-relend-on').click();
  await sign(page, 'Off, as you chose', 'On, as you chose', 'Re-lending of repayments switched on');
  expect(await setting()).toEqual([true, true]);
  await expect(card).toHaveAttribute('data-state', 'on', { timeout: 60_000 });
});
