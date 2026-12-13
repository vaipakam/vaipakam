/**
 * Run it yourself (#4428): a step anyone may take on a loan, which the
 * platform's automatic runner should have taken and has not, is offered to
 * the parties once it is overdue on the chain's clock (due for longer than
 * the runner's interval plus a fifteen-minute margin). Here: a loan past its
 * grace shows nothing until the margin has passed, then the lender sees the
 * overdue default with a review that names who may send it and that the
 * wallet pays the network fee. A wallet that holds neither side sees no
 * card. Whether the send itself is offered rests on the protocol's dry run,
 * which the unit tests cover (an unread or refused dry run offers no send).
 * Runs on the desktop and the phone project; the suite reverts the chain and
 * the clock after every test.
 */
import { openLoan } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { increaseTime, mine } from '../lib/anvil';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

/** The default's runner interval (graceDefault, five minutes) plus the margin. */
const OVERDUE_AFTER = 5n * 60n + 15n * 60n;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function chainTo(sc: ReturnType<typeof scenario>, at: bigint): Promise<void> {
  const block = await sc.pub.getBlock();
  const gap = Number(at - block.timestamp);
  if (gap > 0) await increaseTime(gap);
  await mine();
}

test('an overdue default is offered to the lender only after the runner margin, with who may send it and who pays', async ({ launchWallet }) => {
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.05', collateralTliq: '250', rateBps: 500, days: 30 });
  const [, , , graceEnd] = await sc.read<readonly [bigint, bigint, bigint, bigint]>('getLoanDeadlines', [loanId]);

  // Past grace, inside the runner's margin: the default is due, nothing is offered.
  await chainTo(sc, graceEnd + 60n);
  const { page } = await launchWallet('lender');
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await expect(page.getByText('anyone may now start the default')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('position-run-yourself')).toHaveCount(0);

  // Past the margin: the card appears for the lender.
  await chainTo(sc, graceEnd + OVERDUE_AFTER + 60n);
  await page.reload();
  const card = page.getByTestId('position-run-yourself');
  await expect(card).toHaveAttribute('data-step', 'default', { timeout: 60_000 });
  await expect(card.getByTestId('run-yourself-overdue')).toContainText('has not defaulted this loan yet');
  await card.getByTestId('run-yourself-open').click();
  const receipt = card.locator('.receipt');
  await expect(receipt).toContainText(`Default loan #${loanId}`, { timeout: 60_000 });
  await expect(receipt).toContainText('Anyone');
  await expect(receipt).toContainText('Paid by your wallet');
  await expect(receipt).toContainText('Paid to the caller');
  await fitsWidth(page);
});

test('a wallet that holds neither side is not offered the step', async ({ launchWallet }) => {
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.05', collateralTliq: '250', rateBps: 500, days: 30 });
  const [, , , graceEnd] = await sc.read<readonly [bigint, bigint, bigint, bigint]>('getLoanDeadlines', [loanId]);
  await chainTo(sc, graceEnd + OVERDUE_AFTER + 60n);

  const { page } = await launchWallet('visitor');
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await expect(page.getByText('anyone may now start the default')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('position-run-yourself')).toHaveCount(0);
});
