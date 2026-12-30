/**
 * Position, new terms for a running loan by agreement of both sides (#4192),
 * against a loan opened through the protocol's public entry points on the
 * fixture chain. The borrower names terms step by step, nothing filled in
 * for them, and the review says it records an agreement only; the lender
 * sees those terms on its own page, agrees to exactly them, and that
 * agreement changes the loan, which the chain confirms. A payment on the
 * loan ends an agreement, and an agreement can be taken back. Runs on the
 * desktop and the phone project; the suite reverts the chain after each
 * test.
 */
import { erc20Abi, parseEther } from 'viem';
import { openLoan, WETH } from '@vaipakam/anvil-harness/lending';
import { TOKEN_ABI } from '@vaipakam/anvil-harness/scenarioChain';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

type LoanRead = { status: number; interestRateBps: bigint; durationDays: bigint; principal: bigint };

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** A 6% loan for 30 days whose borrower keeps enough free in their vault to
 *  pay the interest and the opening fee of a change. */
async function openWithFunds() {
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.3', collateralTliq: '1500', rateBps: 600, days: 30 });
  const funds = parseEther('0.05');
  await sc.write('borrower', WETH, TOKEN_ABI, 'deposit', [], parseEther('0.1'));
  await sc.write('borrower', WETH, erc20Abi, 'approve', [sc.diamond, funds]);
  await sc.diamondWrite('borrower', 'depositToVault', [0, WETH, 0n, funds]);
  // Free balance pays for a change only once the borrower side has been held
  // for the withdrawal delay (a day).
  await sc.warp(25 * 3_600);
  return { sc, loanId };
}

async function openPosition(page: Page, loanId: bigint): Promise<void> {
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await expect(page.getByTestId('position-change-terms')).toBeVisible({ timeout: 60_000 });
}

/** The borrower names 5% a year and ten more days, and sends the agreement. */
async function borrowerAgrees(page: Page): Promise<void> {
  await page.getByTestId('change-open').click({ timeout: 60_000 });
  const form = page.getByTestId('change-form');
  await expect(form.locator('input:checked')).toHaveCount(0);
  await form.getByTestId('change-what-both').check();
  await form.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(form.getByTestId('change-rate')).toHaveValue('');
  await form.getByTestId('change-rate').fill('5');
  await form.getByTestId('change-days').fill('10');
  await form.getByRole('button', { name: 'Next', exact: true }).click();
  await form.getByTestId('change-max').fill('0.04');
  await form.getByTestId('change-stand-7').check();
  await fitsWidth(page);
  await form.getByRole('button', { name: 'Review', exact: true }).click();
}

test('both sides agree to the same terms, and the second agreement changes the loan', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const { sc, loanId } = await openWithFunds();
  const before = await sc.read<LoanRead>('getLoanDetails', [loanId]);

  const b = await launchWallet('borrower');
  await openPosition(b.page, loanId);
  await expect(b.page.getByTestId('change-agreement-lender')).toHaveAttribute('data-standing', 'none');
  await borrowerAgrees(b.page);
  const panel = b.page.getByTestId('change-panel');
  const receipt = panel.locator('.receipt');
  await expect(receipt).toContainText('6% a year → 5% a year', { timeout: 60_000 });
  await expect(receipt).toContainText('Opening fee for the days added');
  await expect(receipt).toContainText('0.04 WETH');
  await expect(receipt).toContainText('Records your agreement only.');
  await fitsWidth(b.page);
  await panel.getByRole('button', { name: 'Confirm in wallet' }).click();
  const recorded = panel.locator('[data-phase="measured"]');
  await expect(recorded).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(recorded).toContainText('Your agreement was recorded');
  // An agreement alone changes nothing on the loan.
  expect((await sc.read<LoanRead>('getLoanDetails', [loanId])).interestRateBps).toBe(before.interestRateBps);
  await b.ctx.close();

  const l = await launchWallet('lender');
  await openPosition(l.page, loanId);
  await expect(l.page.getByTestId('change-agreement-borrower')).toContainText('5% a year, due 10 day(s) later.', { timeout: 60_000 });
  await l.page.getByTestId('change-accept').click();
  // Only the lender's own choice is asked: the terms are the borrower's.
  const form = l.page.getByTestId('change-form');
  await expect(form.getByTestId('change-rate')).toHaveCount(0);
  await expect(form.getByTestId('change-max')).toHaveCount(0);
  await form.getByTestId('change-stand-3').check();
  await form.getByRole('button', { name: 'Review', exact: true }).click();
  const flow = l.page.getByTestId('change-panel');
  await expect(flow.locator('.receipt')).toContainText('Changes the loan now.', { timeout: 60_000 });
  await expect(flow.locator('.receipt')).toContainText('You would receive less interest from the change on.');
  await fitsWidth(l.page);
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const done = flow.locator('[data-phase="measured"]');
  await expect(done).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(done).toContainText('The loan’s terms are now: 5% a year, due 10 day(s) later.');
  await expect(done).toContainText('left the borrower’s vault');
  await l.ctx.close();

  const after = await sc.read<LoanRead>('getLoanDetails', [loanId]);
  expect(Number(after.status)).toBe(0);
  expect(after.interestRateBps).toBe(500n);
  expect(after.durationDays).toBe(before.durationDays + 10n);
  expect(after.principal).toBe(before.principal);
});

test('an agreement can be taken back, and a payment on the loan ends one', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const { sc, loanId } = await openWithFunds();
  const { page } = await launchWallet('borrower');
  await openPosition(page, loanId);
  await borrowerAgrees(page);
  const panel = page.getByTestId('change-panel');
  await panel.getByRole('button', { name: 'Confirm in wallet' }).click({ timeout: 60_000 });
  await expect(panel.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('change-agreement-borrower')).toHaveAttribute('data-standing', 'counts', { timeout: 60_000 });

  // Paying part of the loan ends the agreement: its figures are no longer
  // the ones agreed to.
  await sc.write('borrower', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.05')]);
  await sc.diamondWrite('borrower', 'repayPartial', [loanId, parseEther('0.03')]);
  await page.reload();
  await expect(page.getByTestId('change-agreement-borrower')).toHaveAttribute('data-standing', 'ended', { timeout: 60_000 });

  await borrowerAgrees(page);
  await panel.getByRole('button', { name: 'Confirm in wallet' }).click({ timeout: 60_000 });
  await expect(panel.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId('change-withdraw').click({ timeout: 60_000 });
  await expect(panel.locator('.receipt')).toContainText('The loan keeps its terms.', { timeout: 60_000 });
  await panel.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(panel.locator('[data-phase="measured"]')).toContainText('Your agreement was taken back', { timeout: 90_000 });
  expect((await sc.read<LoanRead>('getLoanDetails', [loanId])).interestRateBps).toBe(600n);
});
