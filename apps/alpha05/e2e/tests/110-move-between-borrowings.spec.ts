/**
 * Move value between two of the wallet's own borrowings (#4533), against
 * loans opened through the protocol's public entry points on the fixture
 * chain. Both loans use the same collateral, so the amount taken from one is
 * added to the other in one transaction with one prompt. The review shows
 * both loans before and after with a bar each, the amount is checked against
 * the first loan's own limit, and the finish card reports what each loan
 * recorded. A move that sells needs a venue quote, which the local chain has
 * none of. Runs on the desktop and the phone project.
 */
import { parseEther } from 'viem';
import { openLoan } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('the borrower moves collateral from one loan to another in one transaction, with both loans measured', async ({ launchWallet }) => {
  const sc = scenario();
  const terms = { lender: 'lender', borrower: 'borrower', principalWeth: '0.05', collateralTliq: '1500', rateBps: 500, days: 30 } as const;
  const { loanId: from } = await openLoan(sc, terms);
  const { loanId: to } = await openLoan(sc, terms);
  expect(await sc.read<bigint>('calculateMaxWithdrawable', [from])).toBeGreaterThan(parseEther('200'));

  const { page, flags } = await launchWallet('borrower');
  await page.goto('/positions');
  await connectWallet(page);
  await page.getByTestId('positions-move-link').click({ timeout: 60_000 });

  // Nothing is chosen for the reader; Next names what is missing and stays.
  const form = page.getByTestId('move-form');
  await expect(form.locator('input:checked[type="radio"]')).toHaveCount(0, { timeout: 60_000 });
  await form.getByTestId('wizard-next').click();
  await expect(form).toContainText('Choose a borrowing.');
  await form.getByTestId('move-from').locator(`input[value="${from}"]`).check();
  await form.getByTestId('wizard-next').click();
  await expect(form.getByTestId('move-to').locator(`input[value="${from}"]`)).toHaveCount(0);
  await form.getByTestId('move-to').locator(`input[value="${to}"]`).check();
  await expect(form.getByTestId('move-kind')).toContainText('Both use the same collateral');
  await form.getByTestId('wizard-next').click();
  const amount = form.getByTestId('move-amount');
  await expect(amount).toHaveValue('');
  await expect(form.getByTestId('move-below')).toHaveCount(0);
  await expect(form).toContainText(/At most (≈ )?[\d,.]+ tLIQ now\./, { timeout: 30_000 });
  await amount.fill('1500');
  await expect(form).toContainText(/The protocol lets you take back at most (≈ )?[\d,.]+ tLIQ now\./);
  await amount.fill('200');
  await fitsWidth(page);
  await form.getByTestId('request-review').click();

  const flow = page.getByTestId('move-panel');
  const receipt = flow.locator('.receipt');
  await expect(receipt).toContainText(`Move value from loan #${from} to loan #${to}`, { timeout: 60_000 });
  await expect(receipt).toContainText('200 tLIQ');
  await expect(receipt).toContainText('1,300 tLIQ');
  await expect(receipt).toContainText('1,700 tLIQ');
  await expect(receipt.getByTestId('risk-bar')).toHaveCount(2);
  await expect(receipt).toContainText('If either is refused, nothing moves.');
  await expect(receipt).toContainText('Wallet prompts: 1');
  await fitsWidth(page);

  const sent = flags.sentTransactions;
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText(`Loan #${from} collateral now 1,300 tLIQ`);
  await expect(finish).toContainText(`Loan #${to} collateral now 1,700 tLIQ`);
  expect(flags.sentTransactions).toBe(sent + 1);

  const held = async (id: bigint) => (await sc.read<{ collateralAmount: bigint }>('getLoanDetails', [id])).collateralAmount;
  expect(await held(from)).toBe(parseEther('1300'));
  expect(await held(to)).toBe(parseEther('1700'));
});
