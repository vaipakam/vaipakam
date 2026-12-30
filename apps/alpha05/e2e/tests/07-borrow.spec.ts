/**
 * Borrow (matrix OFF-02/03/05/17/19/28/29/34/35/36/40/41/44/50/78, RW-07,
 * RW-17): pick the pair, see the lender offers open for it read from the
 * protocol, take one whole through the shared signing flow, and read the
 * MEASURED outcome (the loan the acceptance opened, what arrived in the
 * wallet, what was locked in the vault). Runs on the desktop and the phone
 * project; each test posts its own offer, so the second project never
 * depends on the first.
 */
import { erc20Abi, parseEther, type Hex } from 'viem';
import { WETH, postLenderOffer } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';

/** Nothing on the page is wider than the window (a phone never scrolls sideways). */
async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

const BURN = '0x000000000000000000000000000000000000dEaD';
const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const;

async function pickPair(page: Page, lending: Hex, collateral: Hex): Promise<void> {
  await page.getByTestId('pick-lending').locator('select').selectOption(lending);
  await page.getByTestId('pick-collateral').locator('select').selectOption(collateral);
}

test('a borrower takes a lender offer whole: signed terms, an exact approval, and a measured loan', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const offerId = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.4', collateralTliq: '2000', rateBps: 450, days: 30 });
  const borrower = accountFor('borrower').address;
  await sc.write('borrower', tliq, MINT_ABI, 'mint', [borrower, parseEther('2000')]);
  // Whatever allowance an earlier spec left, this one starts from none, so
  // the approval step is observable.
  await sc.write('borrower', tliq, erc20Abi, 'approve', [sc.diamond, 0n]);

  const { page, flags } = await launchWallet('borrower');
  await page.goto('/borrow');
  await expect(page.getByRole('heading', { level: 1, name: 'Borrow' })).toBeVisible();
  await connectWallet(page);
  await pickPair(page, WETH, tliq);
  await expect(page.getByTestId('pick-lending')).toContainText('priced and liquid');

  const offers = page.getByRole('region', { name: 'Offers you can take' });
  const row = offers.locator(`[data-offer-id="${offerId}"]`);
  await expect(row).toHaveAttribute('data-takeable', 'true', { timeout: 60_000 });
  await expect(row).toContainText(`Offer #${offerId}: borrow 0.4`);
  await expect(row).toContainText('4.5% a year for 30 days');
  await expect(row).toContainText('Collateral asked: 2,000');
  await expect(row).toContainText('Repay any day before the due date.');
  await expect(row).toContainText('Partial repayment allowed.');
  await expect(row).toContainText('You would receive');
  await fitsWidth(page);
  await row.getByRole('button', { name: 'Take this offer' }).click();

  // The review: every figure, the consequences, and three prompts (sign,
  // approve exactly the collateral, send).
  const review = page.locator(`.accept-offer[data-offer-id="${offerId}"]`);
  const receipt = review.locator('.receipt');
  await expect(receipt).toContainText('Paid into your vault, yours to withdraw', { timeout: 60_000 });
  await expect(receipt).toContainText('Loan initiation fee, taken from the amount');
  await expect(receipt).toContainText('You lock in your vault');
  // No part of the fee is paid to a party of the loan (#4226): a direct take pays the borrower none.
  await expect(receipt).not.toContainText('as the sender');
  await expect(receipt).toContainText('2,000');
  await expect(receipt).toContainText('You owe on the due date, if the protocol never pauses');
  // Every lifecycle term the signature binds is stated, defaults included.
  await expect(receipt).toContainText('Partial repayment');
  await expect(receipt).toContainText('Selling the collateral during the loan');
  await expect(receipt).toContainText('Collateral listed for sale before the loan');
  await expect(receipt).toContainText('Refinances a loan');
  await expect(receipt).toContainText('Linked loan');
  await expect(receipt).toContainText('interest keeps accruing through it');
  // A first loan opens the vault in the same transaction; a later one (the
  // second project's run) names the vault it already has.
  const vault = await sc.read<Hex>('getUserVaultAddress', [borrower]).catch(() => null);
  const hasVault = vault !== null && !/^0x0{40}$/i.test(vault);
  await expect(receipt).toContainText(hasVault ? vault! : 'Opened for you in this same transaction');
  await expect(receipt).toContainText('Exactly 2,000');
  await expect(receipt).toContainText('Signing records a binding agreement for the life of the loan.');
  await expect(receipt).toContainText('Wallet prompts: 3.');
  await expect(page.getByRole('region', { name: 'Offers you can take' })).toHaveCount(0);
  await fitsWidth(page);

  // Confirm waits for the consent, which links the disclosures and Terms.
  const confirm = review.getByRole('button', { name: 'Confirm in wallet' });
  await expect(confirm).toBeDisabled();
  await expect(review).toContainText('Tick the box above to continue.');
  await expect(review.getByRole('link', { name: 'Risk Disclosures' })).toHaveAttribute('href', /borrow-risks/);
  await review.getByTestId('accept-consent').check();
  await expect(confirm).toBeEnabled();

  const sent = flags.sentTransactions;
  const signed = flags.typedDataRequests.Accept ?? 0;
  const balance = (who: Hex) => sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
  const before = await balance(borrower);
  const vaultBefore = hasVault ? await balance(vault!) : 0n;
  await confirm.click();
  const finish = review.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText('with you as the borrower');
  await expect(finish).toContainText('credited to your vault, free to withdraw');
  await expect(finish).not.toContainText('as the sender');
  await expect(finish).not.toContainText('previewed');
  await expect(review.getByTestId('accept-withdraw')).toHaveAttribute('href', '/vault');
  await expect(finish).toContainText('locked in your vault');
  expect(flags.typedDataRequests.Accept ?? 0).toBe(signed + 1);
  expect(flags.sentTransactions).toBe(sent + 2);

  // The chain agrees: the offer is taken, the borrower's new vault holds
  // the amount less the fee, the wallet receives nothing of the fee, and no
  // approval is left standing.
  const offer = await sc.read<{ accepted: boolean }>('getOffer', [offerId]);
  expect(offer.accepted).toBe(true);
  const vaultAfter = await sc.read<Hex>('getUserVaultAddress', [borrower]);
  // The opening fee runs by time: 1.2% a year of the amount, for 30 days.
  const fee = (parseEther('0.4') * 120n * 30n) / (10_000n * 365n);
  expect((await balance(vaultAfter)) - vaultBefore).toBe(parseEther('0.4') - fee);
  expect(await balance(borrower)).toBe(before);
  expect(await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'allowance', args: [borrower, sc.diamond] })).toBe(0n);
  const next = finish.locator('a[href^="/positions/"]');
  await expect(next).toContainText(/Open loan #\d+/);
  await finish.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('region', { name: 'Offers you can take' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Offers you can take' }).locator(`[data-offer-id="${offerId}"]`)).toHaveCount(0);
});

test('a wallet without the collateral is told the shortfall and cannot confirm, until it is funded', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  // More collateral than the wallet holds. #4164: the offer must stay inside
  // the platform's pledged-total limit for tLIQ, so it cannot simply ask for
  // millions more than whatever earlier specs left the wallet. The wallet's
  // tLIQ is sent away first (the chain is reverted after the test), and the
  // offer asks for an amount that fits the limit.
  const visitor = accountFor('visitor').address;
  const held = await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'balanceOf', args: [visitor] });
  if (held > 0n) await scenario({ borrower: 'visitor' }).write('borrower', tliq, erc20Abi, 'transfer', [BURN, held]);
  expect(await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'balanceOf', args: [visitor] })).toBe(0n);
  const needed = 1_500n;
  const offerId = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.05', collateralTliq: needed.toString(), rateBps: 300, days: 7 });
  const { page, flags } = await launchWallet('visitor');
  await page.goto('/borrow');
  await connectWallet(page);
  await pickPair(page, WETH, tliq);
  const row = page.getByRole('region', { name: 'Offers you can take' }).locator(`[data-offer-id="${offerId}"]`);
  await expect(row).toHaveAttribute('data-takeable', 'true', { timeout: 60_000 });
  await row.getByRole('button', { name: 'Take this offer' }).click();
  const review = page.locator(`.accept-offer[data-offer-id="${offerId}"]`);
  await expect(review).toContainText('short of the', { timeout: 60_000 });
  await expect(review.getByTestId('accept-consent')).toHaveCount(0);
  await expect(review.getByRole('button', { name: 'Confirm in wallet' })).toBeDisabled();
  expect(flags.sentTransactions).toBe(0);
  expect(flags.typedDataRequests.Accept ?? 0).toBe(0);
  await fitsWidth(page);

  // RB-RAILS: the review is read again each block, so funding the wallet
  // lifts the blocker without reopening the panel.
  await sc.write('other', tliq, MINT_ABI, 'mint', [visitor, parseEther(needed.toString())]);
  await expect(review).not.toContainText('short of the', { timeout: 60_000 });
  await expect(review.getByTestId('accept-consent')).toBeVisible();
  expect(flags.sentTransactions).toBe(0);
});

test('without a wallet no offer is read and Borrow asks for one; once it connects the offers are listed', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const offerId = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.06', collateralTliq: '300', rateBps: 520, days: 10 });
  const { page } = await launchWallet('visitor', { preAuthorized: false });
  await page.goto('/borrow');
  await expect(page.getByText('Connect your wallet to check what you can borrow or post a request.')).toBeVisible();
  await expect(page.getByTestId('pair-browser')).toBeVisible();
  await expect(page.getByTestId('pick-lending')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Offers you can take' })).toHaveCount(0);
  await fitsWidth(page);

  // The wallet control settles after the page; connect once it offers to.
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await connectWallet(page);
  await pickPair(page, WETH, tliq);
  const row = page.getByRole('region', { name: 'Offers you can take' }).locator(`[data-offer-id="${offerId}"]`);
  await expect(row).toContainText(`Offer #${offerId}: borrow 0.06`, { timeout: 60_000 });
  // The same token on both sides is refused before anything is read.
  await page.getByTestId('pick-collateral').locator('select').selectOption(WETH);
  await expect(page.getByText('What you borrow and what you lock must be different tokens.')).toBeVisible();
  await fitsWidth(page);
});
