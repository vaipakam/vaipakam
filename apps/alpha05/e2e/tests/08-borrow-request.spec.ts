/**
 * Borrow: the borrower's own request (matrix OFF-04/05/07/12/13/16/17/18/19):
 * type the request with exact parsing, review the protocol's own verdict on
 * it with every figure it binds, approve exactly the collateral, post it, and
 * read the MEASURED outcome (the request recorded, the collateral locked in
 * the vault). Runs on the desktop and the phone project, where the form's
 * primary action is pinned above the bottom bar.
 */
import { erc20Abi, parseEther, type Hex } from 'viem';
import { WETH } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';
import { chooseTerm, formField, openStep } from '../lib/wizard';

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const;

async function openForm(page: Page, collateral: Hex): Promise<void> {
  await page.goto('/borrow');
  await connectWallet(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(WETH);
  await page.getByTestId('pick-collateral').locator('select').selectOption(collateral);
  await page.getByTestId('request-open').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Your borrow request' })).toBeVisible();
  // The terms offered are the protocol's own, read before a review opens.
  await expect(await formField(page, 'request-duration')).toContainText('30 days', { timeout: 60_000 });
  // #4520: no term is chosen for the user; this spec posts for 30 days.
  await expect((await formField(page, 'request-duration')).getByRole('radio', { checked: true })).toHaveCount(0);
  await chooseTerm(page, '30 days');
}

interface StoredOffer {
  creator: Hex;
  fillMode: number;
  offerType: number;
  amount: bigint;
  amountMax: bigint;
  interestRateBps: bigint;
  collateralAmount: bigint;
  durationDays: bigint;
  expiresAt: bigint;
  useFullTermInterest: boolean;
  allowsPartialRepay: boolean;
}

test('a borrower posts their own request: exact figures, an exact approval, and a measured request', async ({ launchWallet }, testInfo) => {
  const sc = scenario();
  // The request stays open until the suite reverts the chain after the
  // test, so later specs (Home lists a wallet's open offers) and the other
  // project start without it.
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const borrower = accountFor('borrower').address;
  await sc.write('borrower', tliq, MINT_ABI, 'mint', [borrower, parseEther('2000')]);
  await sc.write('borrower', tliq, erc20Abi, 'approve', [sc.diamond, 0n]);

  const { page, flags } = await launchWallet('borrower');
  await openForm(page, tliq);

  // Exact parsing: more decimals than the token has are refused, not rounded.
  await (await formField(page, 'request-amount')).fill('0.1234567890123456789');
  await (await formField(page, 'request-amount')).blur();
  await expect(page.getByText('has 18 decimals; enter at most that many.')).toBeVisible();
  await (await formField(page, 'request-amount')).fill('0.25');
  await (await formField(page, 'request-collateral')).fill('2000');
  await (await formField(page, 'request-rate')).fill('7.25');
  await (await formField(page, 'request-duration')).getByRole('radio', { name: '14 days' }).check();
  await (await formField(page, 'request-expiry')).selectOption('1d');
  await (await formField(page, 'request-partial')).check();
  await expect(page.getByTestId('request-summary')).toContainText("at today's fee");
  await fitsWidth(page);

  // On a phone the primary action rests above the bottom bar, full width.
  const action = page.locator('.thumb-action');
  if (testInfo.project.name === 'phone') {
    expect(await action.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
    const button = await (await formField(page, 'request-review')).boundingBox();
    expect(button!.width).toBeGreaterThan(300);
  }
  await (await formField(page, 'request-review')).click();

  // The review: what is locked now, what a lender taking it gives and asks
  // back, every term it binds, and the prompts (approve, sign the vault commitment, post).
  const receipt = page.locator('.post-request .receipt');
  await expect(receipt).toContainText('You lock in your vault now', { timeout: 60_000 });
  await expect(receipt).toContainText('2,000');
  await expect(receipt).toContainText('Amount you ask to borrow');
  await expect(receipt).toContainText('All of it by one lender, or not at all');
  await expect(receipt).toContainText('7.25% a year');
  await expect(receipt).toContainText('14 days after a lender takes it');
  await expect(receipt).toContainText("Paid into your vault if a lender takes it, at today's fee rate");
  await expect(receipt).toContainText('Full term, with partial repayments allowed');
  await expect(receipt).toContainText('Request open until');
  await expect(receipt).toContainText('Exactly 2,000');
  await expect(receipt).toContainText('used up by posting');
  await expect(receipt).toContainText('A lender who takes the request opens the loan at once');
  await expect(receipt).toContainText('When the request lapses it can no longer be taken');
  // The Offers page is built: the review sends nobody elsewhere to follow or cancel it.
  await expect(receipt).not.toContainText('This app cannot follow or cancel a request yet.');
  await expect(page.getByTestId('request-manage-link')).toHaveCount(0);
  await expect(receipt).toContainText('Wallet prompts: 3.');
  await fitsWidth(page);

  const flow = page.locator('.post-request');
  const confirm = flow.getByRole('button', { name: 'Confirm in wallet' });
  await expect(confirm).toBeDisabled();
  await flow.getByTestId('request-consent').check();
  await expect(confirm).toBeEnabled();

  const sent = flags.sentTransactions;
  await confirm.click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText('posted and open for lenders');
  await expect(finish).toContainText('locked in your vault');
  expect(flags.sentTransactions).toBe(sent + 2);

  // The chain agrees: the request is stored as typed, the approval was used
  // up, and the collateral is in the borrower's vault.
  const id = BigInt((await finish.textContent())!.match(/Request #(\d+)/)![1]!);
  const offer = await sc.read<StoredOffer>('getOffer', [id]);
  expect(offer.creator.toLowerCase()).toBe(borrower.toLowerCase());
  expect(offer.offerType).toBe(1);
  expect([offer.amount, offer.amountMax]).toEqual([parseEther('0.25'), parseEther('0.25')]);
  // One size posts all-or-none (#3520): it only ever fills whole.
  expect(offer.fillMode).toBe(1);
  expect(offer.interestRateBps).toBe(725n);
  expect(offer.collateralAmount).toBe(parseEther('2000'));
  expect(offer.durationDays).toBe(14n);
  expect(offer.expiresAt > 0n).toBe(true);
  expect(offer.useFullTermInterest).toBe(true);
  expect(offer.allowsPartialRepay).toBe(true);
  expect(await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'allowance', args: [borrower, sc.diamond] })).toBe(0n);
  const vault = await sc.read<Hex>('getUserVaultAddress', [borrower]);
  expect(await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'balanceOf', args: [vault] })).toBeGreaterThanOrEqual(parseEther('2000'));
  // The finish card hands on to this app's own Offers page.
  await expect(finish.getByRole('link', { name: 'See it under Offers' })).toHaveAttribute('href', '/offers');

  // Closing returns to the offers, and the next request starts from a clean form.
  await finish.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('request-open')).toBeVisible();
  await page.getByTestId('request-open').click();
  await expect(await formField(page, 'request-amount')).toHaveValue('');
});

test('a request the wallet cannot fund is blocked in place, and changing it keeps what was typed', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const visitor = accountFor('visitor').address;
  const held = (await sc.pub.readContract({ address: tliq, abi: erc20Abi, functionName: 'balanceOf', args: [visitor] })) / 10n ** 18n;
  const needed = (held + 9_000_000n).toString();

  const { page, flags } = await launchWallet('visitor');
  await openForm(page, tliq);
  // Errors wait until a review is asked; then every field names its own.
  await (await formField(page, 'request-review')).click();
  // #4520: a review opens on a complete form only; the wizard returns to the
  // first step that is not, and every other step keeps its own error.
  await expect(page.getByTestId('wizard-step-amount')).toBeVisible();
  await expect(page.getByText('Enter an amount.').first()).toBeVisible();
  await openStep(page, 'rate');
  await expect(page.getByText('Enter a rate.')).toBeVisible();
  await (await formField(page, 'request-rate')).fill('101');
  await expect(page.getByText('The highest rate a request may carry is 100% a year.')).toBeVisible();
  // A typed term and a typed expiry are checked against their bounds too.
  await (await formField(page, 'request-duration')).getByRole('radio', { name: 'Other' }).check();
  await (await formField(page, 'request-term-days')).fill('99999');
  await expect(page.getByText(/The longest term open on this network is \d+ days\./)).toBeVisible();
  await (await formField(page, 'request-term-days')).fill('45');
  await (await formField(page, 'request-expiry')).selectOption('custom');
  await (await formField(page, 'request-expiry-days')).fill('400');
  await (await formField(page, 'request-expiry-days')).blur();
  await expect(page.getByText('A request can stay open for at most 365 days.')).toBeVisible();
  await (await formField(page, 'request-expiry-days')).fill('10');

  await (await formField(page, 'request-amount')).fill('0.05');
  await (await formField(page, 'request-collateral')).fill(needed);
  await (await formField(page, 'request-rate')).fill('3');
  await (await formField(page, 'request-review')).click();
  const flow = page.locator('.post-request');
  await expect(flow).toContainText('short of the', { timeout: 60_000 });
  await expect(flow.locator('.receipt')).toContainText('45 days after a lender takes it');
  await expect(flow.getByTestId('request-consent')).toHaveCount(0);
  await expect(flow.getByRole('button', { name: 'Confirm in wallet' })).toBeDisabled();
  expect(flags.sentTransactions).toBe(0);
  await fitsWidth(page);

  await flow.getByTestId('request-edit').click();
  await expect(await formField(page, 'request-collateral')).toHaveValue(needed);
  await expect(await formField(page, 'request-rate')).toHaveValue('3');
  await expect(await formField(page, 'request-term-days')).toHaveValue('45');
  expect(flags.sentTransactions).toBe(0);
});

test('the request is a step wizard: one decision per step, nothing chosen for the borrower, Back keeps every value', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const { page, flags } = await launchWallet('visitor');
  await page.goto('/borrow');
  await connectWallet(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(WETH);
  await page.getByTestId('pick-collateral').locator('select').selectOption(tliq);
  await page.getByTestId('request-open').click();

  const title = page.getByTestId('wizard-step-title');
  await expect(title).toContainText('Step 1 of 5: Amount');
  const amountHelp = title.getByRole('button', { name: 'Why?' });
  await expect(amountHelp).toHaveAccessibleDescription('Step 1 of 5: Amount');
  await amountHelp.click();
  const help = page.getByRole('dialog', { name: 'The exact amount you ask to borrow, in the token itself.' });
  await expect(help.locator('p')).toHaveCount(2);
  await expect(help).toContainText('Enter the number of tokens you want to borrow.');
  await page.keyboard.press('Escape');
  await expect(amountHelp).toBeFocused();
  // A step chosen from the list before anything is typed stays chosen.
  await page.getByTestId('wizard-goto-term').click();
  await expect(title).toContainText('Step 3 of 5: Term');
  await page.getByTestId('wizard-goto-amount').click();
  await expect(title).toContainText('Step 1 of 5: Amount');
  // Next on an empty step names the problem and stays on that step.
  await page.getByTestId('wizard-next').click();
  await expect(page.getByText('Enter an amount.').first()).toBeVisible();
  await expect(title).toContainText('Step 1 of 5');
  await page.getByTestId('request-amount').fill('0.05');
  await page.getByTestId('wizard-next').click();
  await expect(title).toContainText('Step 2 of 5: Collateral');
  await page.getByTestId('request-collateral').fill('100');
  await page.getByTestId('wizard-next').click();

  // The term step: no term is chosen for the borrower, and Next asks for one.
  await expect(title).toContainText('Step 3 of 5: Term');
  await expect(page.getByTestId('request-duration')).toContainText('30 days', { timeout: 60_000 });
  await expect(page.getByTestId('request-duration').getByRole('radio', { checked: true })).toHaveCount(0);
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('request-term-missing')).toHaveText('Choose a term.');
  await expect(title).toContainText('Step 3 of 5');

  // Back keeps every value typed.
  await page.getByTestId('wizard-back').click();
  await expect(page.getByTestId('request-collateral')).toHaveValue('100');
  await page.getByTestId('wizard-back').click();
  await expect(page.getByTestId('request-amount')).toHaveValue('0.05');
  // The one-page view is an Advanced switch only.
  await expect(page.getByTestId('wizard-one-page')).toHaveCount(0);
  await fitsWidth(page);
  expect(flags.sentTransactions).toBe(0);
});

test('a short term states what does not shrink with it, and a borrower’s interest by time says they may repay any day', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await sc.write('borrower', tliq, MINT_ABI, 'mint', [accountFor('borrower').address, parseEther('2000')]);
  const { page } = await launchWallet('borrower');
  await openForm(page, tliq);
  await (await formField(page, 'request-amount')).fill('0.25');
  await (await formField(page, 'request-collateral')).fill('2000');
  await (await formField(page, 'request-rate')).fill('7.25');
  await expect((await formField(page, 'request-duration')).getByRole('radio', { name: '1 day', exact: true })).toBeVisible();
  await chooseTerm(page, '3 days');
  await (await formField(page, 'request-prorata')).check();
  await expect(page.getByTestId('request-repay-any-day')).toContainText('You pay interest only up to the moment you repay.');
  await (await formField(page, 'request-review')).click();

  const receipt = page.locator('.post-request .receipt');
  const short = receipt.getByTestId('receipt-section').filter({ hasText: 'What a short term changes' });
  await expect(short).toContainText(/the grace period for this term is .+ under today’s settings\./, { timeout: 60_000 });
  await expect(short).toContainText('The late fee does not shrink with the term. On 0.25 WETH it is 0.0025 WETH (1%)');
  await expect(short).toContainText('at most 0.0125 WETH (5%)');
  await expect(short).toContainText('The initiation fee is set by the full term when the loan opens');
  const due = receipt.getByTestId('receipt-section').filter({ hasText: 'What you repay, and by when' });
  await expect(due).toContainText(/WETH/);
  await expect(due).toContainText('3 days');
  await expect(receipt.getByTestId('risk-bar')).toBeVisible();
  await fitsWidth(page);
});
