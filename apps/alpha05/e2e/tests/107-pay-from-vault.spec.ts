/**
 * #4211 — paying from the borrower's own vault, against loans opened through
 * the protocol's public entry points on the fixture chain. A repayment from
 * the vault waits while the borrower side is newly held, and the review says
 * so with the wallet still open; once the withdrawal delay has passed it
 * takes one transaction, no approval, and nothing from the wallet. Adding
 * collateral from the vault does not wait. Both outcomes are the protocol's
 * own record of what left the vault.
 */
import { erc20Abi, parseEther } from 'viem';
import { openLoan, WETH } from '@vaipakam/anvil-harness/lending';
import { increaseTime, mine } from '../lib/anvil';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

type Hex = `0x${string}`;

const WETH_ABI = [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }] as const;
const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const;

test('the borrower repays from their vault once the borrower side is held long enough: one transaction, no approval, nothing from the wallet', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.05', collateralTliq: '250', rateBps: 500, days: 30 });
  const amount = parseEther('0.06');
  const borrower = sc.address('borrower');
  await sc.write('borrower', WETH, WETH_ABI, 'deposit', [], amount);
  await sc.write('borrower', WETH, erc20Abi, 'approve', [sc.diamond, amount]);
  await sc.diamondWrite('borrower', 'depositToVault', [0, WETH, 0n, amount]);

  const { page, flags } = await launchWallet('borrower');
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await page.getByTestId('repay-open').click({ timeout: 60_000 });
  const flow = page.getByTestId('repay-panel');
  await expect(flow.getByTestId('pay-source-wallet')).toBeChecked({ timeout: 60_000 });
  await expect(flow.getByTestId('pay-source-vault')).toBeDisabled();
  await expect(flow.getByTestId('pay-source-note')).toContainText('A repayment from the vault opens once the borrower side has been held for the withdrawal delay.');
  await flow.getByRole('button', { name: 'Cancel' }).click();

  // The longest delay the protocol allows is 72 hours.
  await increaseTime(73 * 60 * 60);
  await mine();
  await page.reload();
  await page.getByTestId('repay-open').click({ timeout: 60_000 });
  await flow.getByTestId('pay-source-vault').check({ timeout: 60_000 });
  const receipt = flow.locator('.receipt');
  await expect(receipt).toContainText('Your vault, with no token approval');
  await expect(receipt).toContainText('No approval caps this payment.');
  await expect(receipt).not.toContainText('The approval caps the amount');
  await expect(receipt).toContainText('Wallet prompts: 1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const walletBefore = await sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [borrower] });
  const sent = flags.sentTransactions;
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText(`Loan #${loanId} repaid`);
  await expect(finish).toContainText(/Paid (≈ )?0\.05\d* WETH from your vault/);
  expect(flags.sentTransactions).toBe(sent + 1);
  expect(Number((await sc.read<{ status: number }>('getLoanDetails', [loanId])).status)).toBe(1);
  expect(await sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [borrower] })).toBe(walletBefore);
});

test('the borrower adds collateral from their vault at once: one transaction, and the collateral grows by what left the vault', async ({ launchWallet }) => {
  test.setTimeout(240_000);
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.05', collateralTliq: '1500', rateBps: 500, days: 30 });
  const { collateralAsset } = await sc.read<{ collateralAsset: Hex }>('getLoanDetails', [loanId]);
  const amount = parseEther('250');
  await sc.write('borrower', collateralAsset, MINT_ABI, 'mint', [sc.address('borrower'), amount]);
  await sc.write('borrower', collateralAsset, erc20Abi, 'approve', [sc.diamond, amount]);
  await sc.diamondWrite('borrower', 'depositToVault', [0, collateralAsset, 0n, amount]);

  const { page, flags } = await launchWallet('borrower');
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await page.getByTestId('add-collateral-open').click({ timeout: 60_000 });
  await page.getByTestId('add-collateral-amount').fill('250');
  await page.getByTestId('add-collateral-review').click();
  const flow = page.getByTestId('add-collateral-panel');
  await flow.getByTestId('pay-source-vault').check({ timeout: 60_000 });
  await expect(flow.locator('.receipt')).toContainText('Your vault, with no token approval');

  const sent = flags.sentTransactions;
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText('Collateral now 1,750 tLIQ');
  await expect(finish).toContainText('Paid 250 tLIQ from your vault');
  expect(flags.sentTransactions).toBe(sent + 1);
  const after = await sc.read<{ collateralAmount: bigint }>('getLoanDetails', [loanId]);
  expect(after.collateralAmount).toBe(parseEther('1750'));
});
