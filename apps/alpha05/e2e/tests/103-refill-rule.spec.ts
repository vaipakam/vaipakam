/**
 * The reserve refill rule on a loan's page (#4534 step 3b), against a loan
 * with a collateral top-up opened through the protocol's public entry points
 * on the fixture chain. The borrower sets a rule one decision per step, signs
 * it and sends it; the page and the borrower's own vault then hold exactly
 * what was reviewed. They replace it from a form filled with the rule on
 * record, and end it with one transaction on their vault. No token moves in
 * any of the three. While the network has refills switched off no rule can be
 * set, and one on record can still be ended; the lender is shown none of it.
 * Runs on the desktop and the phone project; the chain is reverted after each
 * test.
 */
import { parseEther, parseUnits } from 'viem';
import type { Locator, Page } from '@playwright/test';
import { openToppedUpLoan, type ToppedUpLoan } from '@vaipakam/anvil-harness/borrowing';
import type { ScenarioChain } from '@vaipakam/anvil-harness/scenarioChain';
import { scenario } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';

const hf = (v: string) => parseUnits(v, 18);
const DAY_MS = 86_400_000;

interface VaultRule {
  triggerHf: bigint;
  targetHf: bigint;
  floor: bigint;
  maxPerRefill: bigint;
  maxPerWindow: bigint;
  endsAt: bigint;
  ended: boolean;
}

/** The rule as the borrower's vault holds it, by the platform's own plan. */
const ruleOf = async (sc: ScenarioChain, b: bigint): Promise<VaultRule> => (await sc.read<{ vault: { rule: VaultRule } }>('refillPlan', [b])).vault.rule;
const freeOf = (sc: ScenarioChain, l: ToppedUpLoan) => sc.read<bigint>('withdrawableNow', [sc.address('borrower'), 0, l.collateral, 0n]);

const open = (sc: ScenarioChain): Promise<ToppedUpLoan> =>
  openToppedUpLoan(sc, {
    lender: 'lender',
    borrower: 'borrower',
    principalWeth: '0.05',
    collateralTliq: '1500',
    rateBps: 500,
    days: 30,
    topUpTriggerHf: hf('1.3'),
    topUpTargetHf: hf('1.6'),
    reserve: '100',
    free: '400',
  });

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** A `YYYY-MM-DD` some days from now, in the browser's own calendar. */
const dayFrom = (page: Page, days: number) =>
  page.evaluate((ms) => {
    const d = new Date(Date.now() + ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, days * DAY_MS);

async function openLoanPage(page: Page, loanId: bigint): Promise<Locator> {
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  const card = page.getByTestId('position-refill-rule');
  await expect(card).toBeVisible({ timeout: 60_000 });
  return card;
}

/** Types a rule through the form's three steps and opens its review. */
async function typeRule(page: Page, card: Locator, until: string): Promise<Locator> {
  await card.getByTestId('refill-open-set').click();
  await card.getByTestId('refill-trigger').fill('1.25');
  await card.getByTestId('refill-target').fill('1.5');
  await card.getByTestId('wizard-next').click();
  await card.getByTestId('refill-floor').fill('50');
  await card.getByTestId('refill-perRefill').fill('100');
  await card.getByTestId('refill-perDay').fill('200');
  await card.getByTestId('wizard-next').click();
  await card.getByTestId('refill-until').fill(until);
  await fitsWidth(page);
  await card.getByTestId('request-review').click();
  return card.getByTestId('refill-panel');
}

async function confirm(flow: Locator, outcome: string): Promise<void> {
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  await expect(finish).toContainText(outcome);
  await finish.getByRole('button', { name: 'Close' }).click();
}

test('the borrower sets a refill rule, replaces it and ends it; the vault holds what was reviewed and no token moves', async ({ launchWallet }) => {
  test.setTimeout(420_000);
  const sc = scenario();
  const loan = await open(sc);
  const free = await freeOf(sc, loan);

  const { page, flags } = await launchWallet('borrower');
  const card = await openLoanPage(page, loan.loanId);
  await expect(card.getByTestId('refill-status')).toHaveAttribute('data-kind', 'none', { timeout: 60_000 });
  await expect(card.getByTestId('refill-facts')).toContainText('100 tLIQ');
  await expect(card.getByTestId('refill-facts')).toContainText('400 tLIQ');
  await expect(card.getByTestId('refill-open-end')).toHaveCount(0);
  await fitsWidth(page);

  // Set. The form refuses a target that is not above the start level before
  // it moves on, and nothing is filled in for a first rule.
  await card.getByTestId('refill-open-set').click();
  await expect(card.getByTestId('refill-trigger')).toHaveValue('');
  await expect(card.getByTestId('refill-form')).toContainText('The top-up starts below 1.3 and aims for 1.6.');
  await card.getByTestId('refill-trigger').fill('1.25');
  await card.getByTestId('refill-target').fill('1.2');
  await card.getByTestId('wizard-next').click();
  await expect(card.locator('.field-error')).toContainText('The target must be above the start level.');
  await card.getByTestId('refill-form').getByRole('button', { name: 'Cancel' }).click();

  const until = await dayFrom(page, 20);
  const flow = await typeRule(page, card, until);
  const receipt = flow.locator('.receipt');
  await expect(receipt).toContainText(`Set the refill rule for borrowing #${loan.borrowingId}`, { timeout: 60_000 });
  await expect(receipt).toContainText('Acts below 1.25, up to 1.5');
  await expect(receipt).toContainText('50 tLIQ');
  await expect(receipt).toContainText('200 tLIQ, across all your borrowings with this token');
  await expect(receipt).toContainText('Nothing moves now.');
  await expect(receipt).toContainText('A refill does not stop a liquidation');
  await expect(receipt).not.toContainText('This replaces your current rule.');
  await expect(receipt).toContainText('Wallet prompts: 2');
  await fitsWidth(page);
  let sent = flags.sentTransactions;
  await confirm(flow, 'Refill rule set');
  expect(flags.sentTransactions).toBe(sent + 1);
  const first = await ruleOf(sc, loan.borrowingId);
  expect(first).toMatchObject({ triggerHf: hf('1.25'), targetHf: hf('1.5'), floor: parseEther('50'), maxPerRefill: parseEther('100'), maxPerWindow: parseEther('200'), ended: false });
  await expect(card.getByTestId('refill-status')).toHaveAttribute('data-kind', 'ready', { timeout: 60_000 });
  await expect(card.getByTestId('refill-now')).toContainText('Nothing: no top-up is due that the reserve cannot cover.');

  // Replace. The form opens on the rule on record; only the floor changes.
  await card.getByTestId('refill-open-set').click();
  await expect(card.getByTestId('refill-trigger')).toHaveValue('1.25');
  await expect(card.getByTestId('refill-target')).toHaveValue('1.5');
  await card.getByTestId('wizard-next').click();
  await expect(card.getByTestId('refill-perRefill')).toHaveValue('100');
  await card.getByTestId('refill-floor').fill('80');
  await card.getByTestId('wizard-next').click();
  await expect(card.getByTestId('refill-until')).toHaveValue(until);
  await card.getByTestId('request-review').click();
  await expect(receipt).toContainText('This replaces your current rule.', { timeout: 60_000 });
  await expect(receipt).toContainText('80 tLIQ');
  sent = flags.sentTransactions;
  await confirm(flow, 'Refill rule set');
  expect(flags.sentTransactions).toBe(sent + 1);
  expect(await ruleOf(sc, loan.borrowingId)).toMatchObject({ ...first, floor: parseEther('80'), commitment: expect.any(String), ended: false });
  await expect(card.getByTestId('refill-facts')).toContainText('80 tLIQ', { timeout: 60_000 });

  // End, on the borrower's own vault, in one step.
  await card.getByTestId('refill-open-end').click();
  await expect(receipt).toContainText(`End the refill rule for borrowing #${loan.borrowingId}`, { timeout: 60_000 });
  await expect(receipt).toContainText('No refill can run under this rule once this is confirmed.');
  await expect(receipt).toContainText('Wallet prompts: 1');
  await fitsWidth(page);
  sent = flags.sentTransactions;
  await confirm(flow, 'Refill rule ended');
  expect(flags.sentTransactions).toBe(sent + 1);
  expect((await ruleOf(sc, loan.borrowingId)).ended).toBe(true);
  await expect(card.getByTestId('refill-status')).toHaveAttribute('data-kind', 'ended', { timeout: 60_000 });
  await expect(card.getByTestId('refill-open-end')).toHaveCount(0);
  await expect(card.getByTestId('refill-open-set')).toHaveText('Set a refill rule');

  // Three steps later no token has moved: the reserve and the free balance
  // are what they were.
  expect(await freeOf(sc, loan)).toBe(free);
  expect((await sc.read<{ collateralReserve: bigint }>('getBorrowingReserve', [loan.borrowingId, sc.address('borrower')])).collateralReserve).toBe(parseEther('100'));
});

test('with refills switched off no rule can be set, one on record can still be ended, and the lender is shown none of it', async ({ launchWallet }) => {
  test.setTimeout(300_000);
  const sc = scenario();
  const loan = await open(sc);

  const { page, flags } = await launchWallet('borrower');
  const card = await openLoanPage(page, loan.loanId);
  const flow = await typeRule(page, card, await dayFrom(page, 20));
  await expect(flow.locator('.receipt')).toContainText('Wallet prompts: 2', { timeout: 60_000 });
  await confirm(flow, 'Refill rule set');

  await sc.diamondWrite('admin', 'setReserveRefillEnabled', [false]);
  await expect(card.getByTestId('refill-switch-off')).toContainText('Reserve refills are switched off on this network', { timeout: 60_000 });
  await expect(card.getByTestId('refill-switch-off')).toContainText('Your rule stays on record, and you can still end it.');
  await expect(card.getByTestId('refill-open-set')).toHaveCount(0);
  await fitsWidth(page);
  await card.getByTestId('refill-open-end').click();
  await expect(flow.locator('.receipt')).toContainText('Wallet prompts: 1', { timeout: 60_000 });
  const sent = flags.sentTransactions;
  await confirm(flow, 'Refill rule ended');
  expect(flags.sentTransactions).toBe(sent + 1);
  await expect(card.getByTestId('refill-status')).toHaveAttribute('data-kind', 'ended', { timeout: 60_000 });

  const l = await launchWallet('lender');
  await l.page.goto(`/positions/${loan.loanId}`);
  await connectWallet(l.page);
  await expect(l.page.getByTestId('position-role')).toBeVisible({ timeout: 60_000 });
  await expect(l.page.getByTestId('position-refill-rule')).toHaveCount(0);
});
