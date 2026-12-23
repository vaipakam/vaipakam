/**
 * Borrowing reserves (matrix LN-62; RB-RESERVE), against a loan opened and
 * repaid through the protocol's public entry points on the fixture chain.
 * The borrower sets aside the loan's token in their own vault for the loan's
 * borrowing (opened for the loan at first use); Claims lists the reserve
 * (found in the index) under its borrowing, names the loan, says an
 * extension of a loan in it can draw on it first, and once the loan has
 * ended says nothing can draw on it any more. The whole reserve is then
 * taken back through one flow whose finish card reports what the
 * transaction's own logs show, and the list says nothing is left. Runs on
 * the desktop and the phone project; the chain is reverted after each test.
 */
import { erc20Abi, parseEther } from 'viem';
import { openLoan, repayInFull, WETH } from '@vaipakam/anvil-harness/lending';
import { TOKEN_ABI } from '@vaipakam/anvil-harness/scenarioChain';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';
import { fundBorrowingReserveSigned } from '@vaipakam/anvil-harness/vaultFunding';

type Hex = `0x${string}`;
type ReserveView = { paymentReserve: bigint };

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('a borrower’s extension reserve is listed, drawable while the loan runs, and taken back in full once it has ended', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario();
  const borrowerAddr = sc.address('borrower');
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.3', collateralTliq: '1500', rateBps: 600, days: 30 });

  // The borrower sets 0.05 WETH aside for the loan's extensions.
  const reserve = parseEther('0.05');
  await sc.write('borrower', WETH, TOKEN_ABI, 'deposit', [], reserve);
  await sc.write('borrower', WETH, erc20Abi, 'approve', [sc.diamond, reserve]);
  // The payment reserve is the reserve of kind 0 (#3681); naming the loan
  // and no borrowing opens one for it.
  await fundBorrowingReserveSigned(sc, 'borrower', { asset: WETH, amount: reserve, borrowingId: 0n, loanId, kind: 0 });
  const borrowingId = await sc.read<bigint>('borrowingOf', [loanId]);
  expect(borrowingId).toBeGreaterThan(0n);
  const b = borrowingId.toString();
  expect((await sc.read<ReserveView>('getBorrowingReserve', [borrowingId, borrowerAddr])).paymentReserve).toBe(reserve);

  const { page, flags } = await launchWallet('borrower');
  await page.goto('/claims');
  await connectWallet(page);
  // Every kind of payout Claims lists is on the page: nothing points elsewhere.
  await expect(page.getByTestId('claims-not-yet')).toHaveCount(0);
  const section = page.getByRole('region', { name: 'Borrowing reserves' });
  const row = section.locator(`[data-reserve-row="${b}"]`);
  await expect(row.getByTestId(`reserve-amount-${b}`)).toContainText('0.05 WETH', { timeout: 60_000 });
  await expect(row).toContainText(`Borrowing #${b}`);
  await expect(row.getByTestId(`reserve-loans-${b}`).getByRole('link', { name: `Loan #${loanId}` })).toHaveAttribute('href', `/positions/${loanId}`);
  await expect(row.getByTestId(`reserve-draw-${b}`)).toHaveAttribute('data-drawable', 'true');
  await expect(row).toContainText('An extension of a loan in this borrowing can draw on this reserve first.');
  await expect(row.getByTestId(`reserve-withdraw-${b}`)).toBeVisible();
  await fitsWidth(page);

  // The loan is repaid: no extension can draw on the reserve; it stays the
  // borrower's to take back.
  await repayInFull(sc, 'borrower', loanId);
  await page.reload();
  await connectWallet(page);
  await expect(row.getByTestId(`reserve-draw-${b}`)).toHaveAttribute('data-drawable', 'false', { timeout: 60_000 });
  await expect(row).toContainText('No extension can draw on this reserve now.');
  await expect(row.getByTestId(`reserve-amount-${b}`)).toContainText('0.05 WETH');
  await row.getByTestId(`reserve-withdraw-${b}`).click();

  const flow = row.getByTestId(`reserve-panel-${b}`);
  const receipt = flow.locator('.receipt');
  await expect(receipt).toContainText(`Take back your payment reserve for borrowing #${b}`, { timeout: 60_000 });
  await expect(receipt).toContainText('Reserved in your vault for this borrowing');
  await expect(receipt).not.toContainText('no longer has this reserve to draw on');
  await expect(receipt).toContainText('Wallet prompts: 1');
  await fitsWidth(page);

  // The payout rule: the reserve is released as free balance in the
  // borrower's own vault; only their own Withdraw reaches the wallet.
  await expect(receipt).toContainText('Your vault, as your own funds, free to withdraw');
  const free = () => sc.read<bigint>('withdrawableNow', [borrowerAddr, 0, WETH, 0n]);
  const wallet = () => sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [borrowerAddr] });
  const before = await free();
  const walletBefore = await wallet();
  const sent = flags.sentTransactions;
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText(/credited to your vault, free to withdraw/);
  expect(flags.sentTransactions).toBe(sent + 1);
  expect(await free()).toBe(before + reserve);
  expect(await wallet()).toBe(walletBefore);
  expect((await sc.read<ReserveView>('getBorrowingReserve', [borrowingId, borrowerAddr])).paymentReserve).toBe(0n);

  // The finish card stays until closed; then nothing is left to list.
  await finish.getByRole('button', { name: 'Close' }).click();
  await expect(section.getByTestId('reserve-empty')).toContainText('You have no reserve left for any borrowing.', { timeout: 60_000 });
  await expect(section.locator(`[data-reserve-row="${b}"]`)).toHaveCount(0);
});
