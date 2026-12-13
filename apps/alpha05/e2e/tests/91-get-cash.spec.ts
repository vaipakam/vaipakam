/**
 * #3763 / #3760 — "Get cash from this loan", the lender position's one door
 * for getting lent funds back before the due date, against loans opened
 * through the protocol's public entry points on the fixture chain. Sell now
 * finds a standing buy offer and states what the lender receives (the
 * sale's own figure), and the sale goes through one reviewed transaction;
 * Sell at my price quotes the least the lender receives as the rate is
 * typed, lists the loan, and afterwards the door says listing is not open,
 * in the protocol's words, with when it can open again. Runs on the desktop
 * and the phone project; the chain is reverted after each test.
 */
import type { Page } from '@playwright/test';
import { maxUint256, parseEther } from 'viem';
import { TOKEN_ABI } from '@vaipakam/anvil-harness';
import { openLoan, postLenderOffer, waitOutTermsAge, WETH } from '@vaipakam/anvil-harness/lending';
import { anvilRpc } from '../lib/anvil';
import { scenario, txDeadline } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

const terms = { principalWeth: '0.5', collateralTliq: '15000', rateBps: 800, days: 30 };

async function openDoor(page: Page, loanId: bigint): Promise<void> {
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await expect(page.getByTestId('position-status')).toHaveText('Active: the loan is running.', { timeout: 60_000 });
  await page.getByTestId('get-cash-open').click();
  await expect(page.getByTestId('get-cash-leave')).toBeVisible();
}

test('sell now: a standing buy offer is listed with what the seller receives, and the sale goes through one review', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });
  await anvilRpc('evm_increaseTime', [5 * 86_400]);
  await anvilRpc('evm_mine');
  const buyOfferId = await postLenderOffer(sc, { lender: 'other', ...terms });
  const { termsSetAt } = await sc.read<{ termsSetAt: bigint }>('getOffer', [buyOfferId]);
  await waitOutTermsAge(sc, termsSetAt);

  const { page } = await launchWallet('lender');
  await openDoor(page, loanId);
  const options = page.getByTestId('get-cash-options');
  await expect(options).toBeVisible({ timeout: 90_000 });
  const option = options.getByTestId('get-cash-option').first();
  await expect(option).toHaveAttribute('data-kind', 'buyOffer');
  await expect(option).toHaveAttribute('data-offer', buyOfferId.toString());
  // Same rate as the loan: no interest difference, so the lender receives the principal.
  await expect(option).toHaveAttribute('data-received', '500000000000000000');
  await expect(option).toContainText(`Standing offer #${buyOfferId}, at 8% a year`);
  await expect(option).toContainText('You receive 0.5 WETH into your vault now.');
  await expect(options).toContainText('Interest earned and not yet paid stays yours.');
  await fitsWidth(page);

  await options.getByTestId('get-cash-now-go').click();
  const flow = page.getByTestId('get-cash-now-panel');
  await expect(flow).toContainText('Sell this loan now', { timeout: 60_000 });
  await expect(flow).toContainText(`Standing offer #${buyOfferId}, at 8% a year`);
  await expect(flow).toContainText('If no listed buyer pays at least this when it runs, the sale stops and nothing moves.');
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(flow.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  await expect(flow).toContainText('Sold: 0.5 WETH paid to your vault');
});

test('sell at my price: the quote follows the typed rate, the listing goes through, and the door then says listing is not open', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });

  const { page } = await launchWallet('lender');
  await openDoor(page, loanId);
  await expect(page.getByTestId('get-cash-now-none')).toBeVisible({ timeout: 90_000 });
  await page.getByTestId('get-cash-list-go').click();
  const form = page.getByTestId('get-cash-list-form');
  await form.getByTestId('get-cash-rate').fill('9');
  await form.getByTestId('get-cash-days').fill('7');
  await expect(form.getByTestId('get-cash-quote')).toContainText('If it fills, you receive at least', { timeout: 60_000 });
  await fitsWidth(page);
  await form.getByTestId('get-cash-list-review').click();

  const flow = page.getByTestId('get-cash-list-panel');
  await expect(flow).toContainText('List this loan for sale', { timeout: 60_000 });
  await expect(flow).toContainText('7 days, or to the due date if sooner');
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(flow.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  await expect(flow).toContainText('Listed for sale');

  await flow.getByRole('button', { name: 'Close' }).first().click();
  const closed = page.getByTestId('get-cash-list-closed');
  await expect(closed).toBeVisible({ timeout: 90_000 });
  await expect(closed.locator('li').first()).toHaveAttribute('data-code', 'SaleOfferAlreadyExists');
});

test('the vault keeps lent funds apart: the loan’s principal shows as in loans, not withdrawable', async ({ launchWallet }) => {
  const sc = scenario();
  await openLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });
  const { page } = await launchWallet('lender');
  await page.goto('/vault');
  await connectWallet(page);
  const balances = page.getByTestId('vault-balances');
  await expect(balances).toBeVisible({ timeout: 90_000 });
  await expect(balances).toContainText('In loans, not withdrawable');
  await expect(balances.locator('[data-testid^="vault-in-loans-"]').filter({ hasText: '0.5 WETH' })).toHaveCount(1);
  await fitsWidth(page);
});

test('buy a listed loan: the offer page states the loan for sale, and the purchase goes through one review', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  // The seller is the fresh lender wallet, so the suite's lender wallet can
  // buy from the browser with WETH wrapped from its own ETH.
  const sc = scenario({ lender: 'freshLender' });
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', ...terms });
  await scenario().write('lender', WETH, TOKEN_ABI, 'deposit', [], parseEther('1'));
  // Listed at the protocol at the loan's own rate (the form is covered above),
  // so the seller owes no top-up and the buyer pays the principal.
  const listed = await sc.diamondWrite('lender', 'createLoanSaleOffer', [loanId, 800n, true, 3600n, 0n, maxUint256, await txDeadline(sc)]);
  const offerId = BigInt(sc.decodeDiamondLogs(listed.logs).find((e) => e.eventName === 'OfferCreated')!.args.offerId as bigint);
  const { termsSetAt } = await sc.read<{ termsSetAt: bigint }>('getOffer', [offerId]);
  await waitOutTermsAge(sc, termsSetAt);

  const { page } = await launchWallet('lender');
  await page.goto(`/offers/${offerId}`);
  await connectWallet(page);
  const facts = page.getByTestId('offer-sale-facts');
  await expect(facts).toContainText('The loan for sale', { timeout: 90_000 });
  await expect(facts).toContainText('Paid to earlier holders first');
  await expect(facts).toContainText('The seller’s unpaid interest, paid to them first');
  await expect(page.getByTestId('offer-elsewhere')).toHaveCount(0);
  await fitsWidth(page);
  await page.getByTestId('offer-page-take').click();

  const review = page.locator(`.accept-offer[data-offer-id="${offerId}"]`);
  const receipt = review.locator('.receipt');
  await expect(receipt).toContainText(`Buy the lender position of loan #${loanId}`, { timeout: 60_000 });
  await expect(receipt).toContainText('None: a sale charges no initiation fee');
  await expect(receipt).toContainText('None: the listing’s rate is not above the loan’s');
  await expect(receipt).toContainText('You buy a running loan as it stands');
  await expect(receipt).toContainText(`The lender position of loan #${loanId}, as a new position token`);
  await expect(receipt).toContainText(`${terms.days} days`);
  await expect(receipt).toContainText('Interest schedule');
  await expect(receipt).toContainText('becomes their claim');
  await expect(receipt).toContainText('Another buyer can take this listing first.');
  await fitsWidth(page);
  await review.getByTestId('accept-consent').check();
  await review.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = review.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 120_000 });
  await expect(finish).toContainText(`Bought: you are the lender of loan #${loanId}`);
  await expect(finish).toContainText('Paid 0.5 WETH');
});
