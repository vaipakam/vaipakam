/**
 * Set up lending (#4102): one lending token, one balance and limits for two
 * collaterals, reviewed and sent as ONE transaction against the fixture
 * chain. Nothing is typed for the reader, Next names what is missing, the
 * review states each collateral on its own and how they share the balance,
 * and the finish card reports each one as the transaction recorded it.
 * Opened again, a collateral already set shows its recorded limits and is
 * changed, not set twice. Positions then shows one card for the token, with what
 * each collateral could lend or why it lends nothing, and stops one of them.
 * Runs on the desktop and the phone project.
 */
import { erc20Abi, parseEther, type Hex } from 'viem';
import { waitOutTermsAge, WETH } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet, expect, test } from '../lib/wallet';

const WETH_ABI = [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }] as const;

async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

interface StoredIntent {
  active: boolean;
  maxExposure: bigint;
  minRateBps: bigint;
  maxInitLtvBps: number;
  maxDurationDays: number;
}

test('a lender sets limits for two collaterals over one balance in one transaction, then changes one', async ({ launchWallet }) => {
  const sc = scenario();
  const { liquidToken, liquidToken2, illiquidToken } = sc.fixture.artifact.testnetMocks as Record<string, Hex>;
  const lender = accountFor('lender').address;
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, 0n]);

  const { page, flags } = await launchWallet('lender');
  await page.goto('/lend');
  await connectWallet(page);
  await page.getByTestId('lend-setup-link').click();

  const form = page.getByTestId('setup-form');
  await form.getByTestId('wizard-next').click();
  await expect(form).toContainText('Choose the token you lend.');
  await form.getByTestId('setup-lending').locator('select').selectOption(WETH);
  await expect(form.getByTestId('setup-balance-now')).toContainText('0 WETH', { timeout: 60_000 });
  await expect(form.getByTestId('setup-money')).toHaveValue('');
  await form.getByTestId('setup-money').fill('0.5');
  await expect(form.getByTestId('setup-change')).toContainText('the balance becomes 0.5 WETH');
  await expect(form.getByTestId('setup-renewCeiling')).toHaveValue('');
  await form.getByTestId('setup-renewCeiling').fill('0');
  await fitsWidth(page);
  await form.getByTestId('wizard-next').click();

  // Two collaterals, each with its own limits; a repeated one is refused.
  await form.getByTestId('setup-collateral-1').locator('select').selectOption(liquidToken!);
  await expect(form.getByTestId('setup-1-exposure')).toHaveValue('', { timeout: 60_000 });
  await form.getByTestId('setup-1-exposure').fill('0.4');
  await form.getByTestId('setup-1-rate').fill('5');
  await form.getByTestId('setup-1-days').fill('30');
  await form.getByTestId('setup-1-ltv').fill('50');
  await form.getByTestId('setup-add-row').click();
  await form.getByTestId('setup-collateral-2').locator('select').selectOption(liquidToken!);
  await expect(form.getByTestId('setup-row-2')).toContainText('already chosen above');
  // A token without a price is refused where it is chosen.
  await form.getByTestId('setup-collateral-2').locator('select').selectOption(illiquidToken!);
  await expect(form.getByTestId('setup-row-2')).toContainText('It has no price on the platform now, so it cannot be set here.', { timeout: 60_000 });
  await expect(form.getByTestId('setup-2-exposure')).toHaveCount(0);
  await form.getByTestId('setup-collateral-2').locator('select').selectOption(liquidToken2!);
  await expect(form.getByTestId('setup-2-exposure')).toHaveValue('', { timeout: 60_000 });
  await form.getByTestId('setup-2-exposure').fill('0.3');
  await form.getByTestId('setup-2-rate').fill('9');
  await form.getByTestId('setup-2-days').fill('14');
  await form.getByTestId('setup-2-ltv').fill('40');
  await fitsWidth(page);
  await form.getByTestId('wizard-next').click();
  await expect(form.getByTestId('setup-choices-1')).toBeVisible();
  await expect(form.getByTestId('setup-choices-2')).toBeVisible();
  await form.getByTestId('request-review').click();

  const flow = page.getByTestId('setup-flow');
  const receipt = flow.locator('.receipt');
  await expect(receipt).toContainText('Set up lending WETH', { timeout: 60_000 });
  const parts = receipt.getByTestId('receipt-group');
  await expect(parts).toHaveCount(2);
  await expect(parts.nth(0)).toContainText('5% a year');
  await expect(parts.nth(1)).toContainText('9% a year');
  await expect(receipt).toContainText('is lent against');
  await expect(receipt).toContainText('It does not set money aside for that pair.');
  await fitsWidth(page);

  const confirm = flow.getByRole('button', { name: 'Confirm in wallet' });
  await expect(confirm).toBeDisabled();
  await flow.getByTestId('setup-consent').check();
  const sent = flags.sentTransactions;
  await confirm.click();
  const finish = flow.locator('[data-phase="measured"]');
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  // The approval, then the balance and both collaterals as one transaction.
  expect(flags.sentTransactions).toBe(sent + 2);

  const intent = (coll: Hex) => sc.read<StoredIntent>('getLenderIntent', [lender, WETH, coll, 0]);
  expect(await intent(liquidToken!)).toMatchObject({ active: true, maxExposure: parseEther('0.4'), minRateBps: 500n, maxInitLtvBps: 5000, maxDurationDays: 30 });
  expect(await intent(liquidToken2!)).toMatchObject({ active: true, maxExposure: parseEther('0.3'), minRateBps: 900n, maxInitLtvBps: 4000, maxDurationDays: 14 });
  expect(await sc.read<bigint>('getLendingBalance', [lender, WETH])).toBe(parseEther('0.5'));
  expect(await sc.pub.readContract({ address: WETH, abi: erc20Abi, functionName: 'allowance', args: [lender, sc.diamond] })).toBe(0n);

  // New terms wait before they lend. Pass both waits on the chain's own
  // clock, so that later only the terms changed next are waiting.
  await waitOutTermsAge(sc, BigInt(await sc.now()));

  // Again: the recorded limits are shown, and only what is typed changes.
  await page.goto('/lend/setup');
  await connectWallet(page);
  await form.getByTestId('setup-lending').locator('select').selectOption(WETH);
  await expect(form.getByTestId('setup-balance-now')).toContainText('0.5 WETH', { timeout: 60_000 });
  await form.getByTestId('wizard-next').click();
  await form.getByTestId('setup-collateral-1').locator('select').selectOption(liquidToken!);
  await expect(form.getByTestId('setup-1-opens')).toContainText('This pair already lends', { timeout: 60_000 });
  await expect(form.getByTestId('setup-1-exposure')).toHaveValue('0.4');
  await form.getByTestId('setup-1-rate').fill('6');
  await form.getByTestId('wizard-next').click();
  await form.getByTestId('request-review').click();
  await expect(receipt.getByTestId('receipt-group')).toHaveCount(1, { timeout: 60_000 });
  await expect(receipt).toContainText('Your running Auto-lend is changed');
  await expect(receipt).toContainText('from this same balance');
  await flow.getByTestId('setup-consent').check();
  await confirm.click();
  await expect(finish).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  expect(await intent(liquidToken!)).toMatchObject({ active: true, maxExposure: parseEther('0.4'), minRateBps: 600n });
  expect(await sc.read<bigint>('getLendingBalance', [lender, WETH])).toBe(parseEther('0.5'));

  // Positions: one card for the token, a line per collateral. The terms just
  // changed are waiting.
  await page.goto('/positions');
  await connectWallet(page);
  const card = page.getByTestId('lend-card');
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  await expect(card).toContainText('Lending balance, not lent: 0.5 WETH');
  const pair = (coll: Hex) => card.locator(`[data-testid="lend-pair"][data-collateral="${coll.toLowerCase()}"]`);
  await expect(pair(liquidToken!)).toHaveAttribute('data-why', 'waiting');
  await expect(pair(liquidToken!).getByTestId('lend-pair-now')).toContainText('up to 0 WETH');
  // No hourly price was recorded for the second collateral, and its line says so.
  await expect(pair(liquidToken2!)).toHaveAttribute('data-why', 'calmNoCheckpoint');
  await fitsWidth(page);

  // Stopping one collateral leaves the other, and the balance, as they are.
  await pair(liquidToken!).getByTestId('lend-pair-stop').click();
  const stop = page.getByTestId('lend-card-stop');
  await expect(stop.locator('.receipt')).toContainText('Open loans continue on their own terms', { timeout: 60_000 });
  await expect(stop.locator('.receipt')).toContainText('your other settings for this token still lend it');
  await stop.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(stop.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: 90_000 });
  expect(await intent(liquidToken!)).toMatchObject({ active: false });
  expect(await intent(liquidToken2!)).toMatchObject({ active: true });
  expect(await sc.read<bigint>('getLendingBalance', [lender, WETH])).toBe(parseEther('0.5'));
  await expect(pair(liquidToken!)).toHaveCount(0, { timeout: 60_000 });
});
