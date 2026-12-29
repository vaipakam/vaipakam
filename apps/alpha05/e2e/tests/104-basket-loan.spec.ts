/**
 * #4537: the page of a basket loan (one loan, two collateral assets) and its
 * lender's ways out, against a loan opened through the protocol's public
 * entry points on the fixture chain. The borrower position's holder adds a
 * named asset from the wallet and from the vault and takes some back, one
 * decision per screen; the lender sees that neither sale is open, and why. Every outcome is also read back from the chain. Runs on the
 * desktop and the phone project; the chain is reverted after each test.
 *
 * Basket loans are switched off on every network; `openBasketLoan` turns
 * them on for this local chain only.
 */
import type { Locator, Page } from '@playwright/test';
import { erc20Abi, maxUint256, parseEther, type Address } from 'viem';
import { TOKEN_ABI, type ScenarioChain } from '@vaipakam/anvil-harness';
import { openBasketLoan, type BasketLoan } from '@vaipakam/anvil-harness/basket';
import { scenario, txDeadline } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

const terms = { principalWeth: '0.5', tliq: '2', musdc: '3000', capBps: 6000, rateBps: 800, days: 30 };

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** What the loan holds of one asset, from the chain. */
async function held(sc: ScenarioChain, loanId: bigint, asset: Address): Promise<bigint> {
  const [, legs] = await sc.read<readonly [number, readonly { asset: Address; amount: bigint }[]]>('getLoanCollateral', [loanId]);
  return legs.find((l) => l.asset.toLowerCase() === asset.toLowerCase())!.amount;
}

async function openCard(page: Page, loan: BasketLoan): Promise<Locator> {
  await page.goto(`/positions/${loan.loanId}`);
  await connectWallet(page);
  const card = page.getByTestId('position-basket-legs');
  await expect(card.getByTestId('basket-leg')).toHaveCount(2, { timeout: 90_000 });
  return card;
}

/** Chooses the step, the asset and the amount, and returns the review. */
async function choose(card: Locator, action: 'wallet' | 'vault' | 'back', symbol: string, amount: string): Promise<Locator> {
  await card.getByTestId(`basket-leg-open-${action}`).click();
  // Nothing is picked for the reader: moving on without a choice says so.
  await expect(card.locator('[data-testid="basket-leg-choice"]:checked')).toHaveCount(0);
  await card.getByTestId('basket-leg-next').click();
  await expect(card).toContainText('Choose one of the assets.');
  await card.locator('label').filter({ hasText: symbol }).getByTestId('basket-leg-choice').check();
  await card.getByTestId('basket-leg-next').click();
  const field = card.getByTestId('basket-leg-amount');
  await expect(field).toBeEnabled({ timeout: 60_000 });
  await field.fill(amount);
  await card.getByTestId('basket-leg-review').click();
  return card.getByTestId('basket-leg-panel');
}

async function confirm(panel: Locator): Promise<Locator> {
  await panel.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = panel.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  return finish;
}

test('add from the wallet, then from the vault: the named asset grows and the other stays as it is', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario({ lender: 'freshLender' });
  const loan = await openBasketLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });
  // Half a tLIQ in the wallet, and 200 mUSDC free in the vault.
  await sc.write('borrower', loan.tliq, TOKEN_ABI, 'mint', [sc.address('borrower'), parseEther('0.5')]);
  await sc.write('borrower', loan.musdc, TOKEN_ABI, 'mint', [sc.address('borrower'), parseEther('200')]);
  await sc.write('borrower', loan.musdc, erc20Abi, 'approve', [sc.diamond, parseEther('200')]);
  await sc.diamondWrite('borrower', 'depositToVault', [0, loan.musdc, 0n, parseEther('200')]);

  const { page } = await launchWallet('borrower');
  const card = await openCard(page, loan);
  await expect(card).toContainText('2 tLIQ held');
  await expect(card).toContainText('3,000 mUSDC held');
  // The single-collateral actions do not appear on a basket loan.
  await expect(page.getByText('Add collateral to loan')).toHaveCount(0);
  await fitsWidth(page);

  let panel = await choose(card, 'wallet', 'tLIQ', '0.5');
  let receipt = panel.locator('.receipt');
  await expect(receipt).toContainText(`Add collateral to loan #${loan.loanId}`, { timeout: 60_000 });
  await expect(receipt).toContainText('tLIQ the loan holds after');
  await expect(receipt).toContainText('mUSDC the loan holds (unchanged)');
  await expect(receipt).toContainText('Collateral you add can be lost with the rest');
  await fitsWidth(page);
  let finish = await confirm(panel);
  await expect(finish).toContainText('Collateral now 2.5 tLIQ');
  await expect(finish).toContainText('Health factor after:');
  await expect(finish).toContainText('0.5 tLIQ left your wallet');
  expect(await held(sc, loan.loanId, loan.tliq)).toBe(parseEther('2.5'));
  expect(await held(sc, loan.loanId, loan.musdc)).toBe(parseEther('3000'));
  // The approval was for this amount only, and it is used up.
  expect(await sc.pub.readContract({ address: loan.tliq, abi: erc20Abi, functionName: 'allowance', args: [sc.address('borrower'), sc.diamond] })).toBe(0n);
  await finish.getByRole('button', { name: 'Close' }).click();

  const walletBefore = await sc.pub.readContract({ address: loan.musdc, abi: erc20Abi, functionName: 'balanceOf', args: [sc.address('borrower')] });
  panel = await choose(card, 'vault', 'mUSDC', '200');
  receipt = panel.locator('.receipt');
  await expect(receipt).toContainText('Your vault’s free balance', { timeout: 60_000 });
  await expect(receipt).toContainText('No token moves: the amount stays in your vault and becomes locked to this loan');
  finish = await confirm(panel);
  await expect(finish).toContainText('Collateral now 3,200 mUSDC');
  await expect(finish).toContainText('200 mUSDC of your vault balance is now locked to this loan');
  expect(await held(sc, loan.loanId, loan.musdc)).toBe(parseEther('3200'));
  expect(await held(sc, loan.loanId, loan.tliq)).toBe(parseEther('2.5'));
  expect(await sc.pub.readContract({ address: loan.musdc, abi: erc20Abi, functionName: 'balanceOf', args: [sc.address('borrower')] })).toBe(walletBefore);
});

test('take back: the most is stated and enforced, and what is taken goes to the holder’s vault', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario({ lender: 'freshLender' });
  const loan = await openBasketLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });

  const { page } = await launchWallet('borrower');
  const card = await openCard(page, loan);
  // More than the loan holds is refused at the field, before any review.
  await card.getByTestId('basket-leg-open-back').click();
  await card.locator('label').filter({ hasText: 'tLIQ' }).getByTestId('basket-leg-choice').check();
  await card.getByTestId('basket-leg-next').click();
  await card.getByTestId('basket-leg-amount').fill('5');
  await expect(card.getByTestId('basket-leg-amount')).toHaveAttribute('aria-invalid', 'true');
  await card.getByTestId('basket-leg-review').click();
  await expect(card.getByTestId('basket-leg-panel')).toHaveCount(0);
  await card.getByTestId('basket-leg-cancel').click();

  const panel = await choose(card, 'back', 'tLIQ', '0.25');
  const receipt = panel.locator('.receipt');
  await expect(receipt).toContainText(`Take back collateral from loan #${loan.loanId}`, { timeout: 60_000 });
  await expect(receipt).toContainText('Most you can take back now');
  await expect(receipt).toContainText('it moves closer to liquidation');
  await fitsWidth(page);
  const finish = await confirm(panel);
  await expect(finish).toContainText('Collateral now 1.75 tLIQ');
  await expect(finish).toContainText('0.25 tLIQ credited to your vault, free to withdraw');
  expect(await held(sc, loan.loanId, loan.tliq)).toBe(parseEther('1.75'));
  expect(await held(sc, loan.loanId, loan.musdc)).toBe(parseEther('3000'));
});

test('the lender side of a basket loan is not sold: the page states the refusal for both ways and offers neither', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const loan = await openBasketLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });
  // The protocol refuses a listing by name.
  await expect(sc.diamondWrite('lender', 'createLoanSaleOffer', [loan.loanId, BigInt(terms.rateBps), true, 3600n, 0n, maxUint256, await txDeadline(sc)])).rejects.toThrow(/BasketNotSupported/);

  const { page } = await launchWallet('lender');
  await page.goto(`/positions/${loan.loanId}`);
  await connectWallet(page);
  await expect(page.getByTestId('position-statement-lender')).toContainText('this position cannot be sold in the app', { timeout: 90_000 });
  await page.getByTestId('get-cash-open').click();
  for (const route of ['get-cash-now-closed', 'get-cash-list-closed']) {
    const closed = page.getByTestId(route);
    await expect(closed.locator('[data-code="BasketNotSupported"]')).toContainText('basket of collateral assets', { timeout: 60_000 });
    await expect(closed).toContainText('No time is set when this lifts.');
  }
  await expect(page.getByTestId('get-cash-now-go')).toHaveCount(0);
  await expect(page.getByTestId('get-cash-list-go')).toHaveCount(0);
  await fitsWidth(page);
});
