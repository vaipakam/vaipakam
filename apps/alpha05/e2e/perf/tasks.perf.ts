/**
 * The speed tier (#4443 part 2): the common tasks on a mid-range phone over
 * a slow mobile network (`lib/measure.ts`), against the built app served
 * compressed (`lib/static-server.mjs`) and the same local chain as the
 * scenario suite. Each test drives one task the way its scenario spec does,
 * with fewer checks on the copy (the scenario suite holds those), and
 * records:
 *
 * - `<task>.signatures`, `<task>.transactions`: the wallet's prompts;
 * - `<task>.reads`: the chain reads the app's read client sent, from the
 *   task's first navigation to its finish card;
 * - `<task>.quoteMs` (borrow, lend): from asking for the review to the
 *   review stating its wallet prompts, the point its figures can be sent;
 * - `<task>.confirmToScreenMs`: from the app's read of the last receipt to
 *   the finish card showing the measured outcome.
 *
 * The app's root page is left to settle before a task starts (`lib/page.ts`).
 * A task's page then opens and its wallet connects before the profile applies,
 * so the connect step's own retries are not timed; the reads of opening
 * the page are counted. `firstLoad` is measured cold, with the profile on
 * from the start. The figures are checked by `scripts/perf-budget.mjs
 * --source tasks` against `perf/budgets.json`.
 */
import { erc20Abi, parseEther, type Hex } from 'viem';
import { WETH, openLoan, postLenderOffer, repayInFull } from '@vaipakam/anvil-harness/lending';
import { TOKEN_ABI } from '@vaipakam/anvil-harness/scenarioChain';
import { scenario } from '../lib/chain';
import { accountFor } from '../lib/wallets';
import { connectWallet } from '../lib/wallet';
import { PageMeter, TaskMeter, record, throttle } from './lib/measure';
import { expect, test } from './lib/page';

const SLOW = 180_000;
const MINT_ABI = [{ type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] }] as const;
const WETH_KEY = `erc20:${WETH.toLowerCase()}:0`;

test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

test('first load: what a cold visit downloads before the first screen can act, and how long it takes', async ({ launchWallet }) => {
  const { page } = await launchWallet('visitor', { preAuthorized: false });
  const cdp = await page.context().newCDPSession(page);
  await throttle(page);
  // The response events below fire only once the Network domain is on.
  await cdp.send('Network.enable');
  // Cold: no HTTP cache and no service worker copy from the fixture's first visit.
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  const scripts = new Set<string>();
  let scriptBytes = 0;
  let counting = true;
  cdp.on('Network.responseReceived', (e) => {
    if (e.type === 'Script') scripts.add(e.requestId);
  });
  cdp.on('Network.loadingFinished', (e) => {
    if (counting && scripts.has(e.requestId)) scriptBytes += e.encodedDataLength;
  });
  const start = Date.now();
  await page.goto('/', { waitUntil: 'commit' });
  await expect(page.getByRole('button', { name: /^connect wallet$/i }).first()).toBeEnabled({ timeout: SLOW });
  const timeMs = Date.now() - start;
  counting = false;
  record({ 'firstLoad.timeMs': timeMs, 'firstLoad.scriptBytes': scriptBytes });
});

test('borrow: take a lender offer whole', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const offerId = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.4', collateralTliq: '2000', rateBps: 450, days: 30 });
  const borrower = accountFor('borrower').address;
  await sc.write('borrower', tliq, MINT_ABI, 'mint', [borrower, parseEther('2000')]);
  await sc.write('borrower', tliq, erc20Abi, 'approve', [sc.diamond, 0n]);

  const { page, flags } = await launchWallet('borrower');
  const task = new TaskMeter('borrow', await PageMeter.on(page), flags);
  await page.goto('/borrow');
  await connectWallet(page);
  await throttle(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(WETH, { timeout: SLOW });
  await page.getByTestId('pick-collateral').locator('select').selectOption(tliq);
  const row = page.getByRole('region', { name: 'Offers you can take' }).locator(`[data-offer-id="${offerId}"]`);
  await expect(row).toHaveAttribute('data-takeable', 'true', { timeout: SLOW });
  task.quoteAsked();
  await row.getByRole('button', { name: 'Take this offer' }).click();
  const review = page.locator(`.accept-offer[data-offer-id="${offerId}"]`);
  await expect(review.locator('.receipt')).toContainText('Wallet prompts:', { timeout: SLOW });
  task.quoteShown();
  await review.getByTestId('accept-consent').check();
  await review.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(review.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: SLOW });
  task.finished();
});

test('lend: set up Auto-lend', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  await sc.write('lender', WETH, TOKEN_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, 0n]);

  const { page, flags } = await launchWallet('lender');
  const task = new TaskMeter('lend', await PageMeter.on(page), flags);
  await page.goto('/lend');
  await connectWallet(page);
  await throttle(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(WETH, { timeout: SLOW });
  await page.getByTestId('pick-collateral').locator('select').selectOption(tliq);
  await expect(page.getByTestId('lend-choice')).toHaveAttribute('data-autolend', 'open', { timeout: SLOW });
  await page.getByTestId('lend-offer-open').click();
  await page.getByTestId('autolend-amount').fill('0.5');
  await page.getByTestId('autolend-renewCeiling').fill('0');
  await page.getByTestId('autolend-rate').fill('5');
  await page.getByTestId('autolend-ltv').fill('50');
  await page.getByTestId('autolend-days').fill('30');
  task.quoteAsked();
  await page.getByTestId('autolend-review').click();
  const setup = page.getByTestId('autolend-setup');
  await expect(setup.locator('.receipt')).toContainText('Wallet prompts:', { timeout: SLOW });
  task.quoteShown();
  await setup.getByTestId('autolend-consent').check();
  await setup.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(setup.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: SLOW });
  task.finished();
});

test('repay: repay a loan in full', async ({ launchWallet }) => {
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.3', collateralTliq: '1500', rateBps: 600, days: 30 });
  await sc.write('borrower', WETH, TOKEN_ABI, 'deposit', [], parseEther('0.35'));
  await sc.write('borrower', WETH, erc20Abi, 'approve', [sc.diamond, 0n]);

  const { page, flags } = await launchWallet('borrower');
  const task = new TaskMeter('repay', await PageMeter.on(page), flags);
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await throttle(page);
  await page.getByRole('region', { name: 'Actions' }).getByTestId('repay-open').click({ timeout: SLOW });
  const flow = page.getByTestId('repay-panel');
  await expect(flow.locator('.receipt')).toContainText('Wallet prompts:', { timeout: SLOW });
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(flow.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: SLOW });
  task.finished();
});

test('claim: the lender collects the payout of a repaid loan', async ({ launchWallet }) => {
  const sc = scenario();
  const { loanId } = await openLoan(sc, { lender: 'lender', borrower: 'borrower', principalWeth: '0.05', collateralTliq: '1500', rateBps: 500, days: 30 });
  await repayInFull(sc, 'borrower', loanId);

  const { page, flags } = await launchWallet('lender');
  const task = new TaskMeter('claim', await PageMeter.on(page), flags);
  await page.goto(`/positions/${loanId}`);
  await connectWallet(page);
  await throttle(page);
  const section = page.getByRole('region', { name: 'Your payout' });
  await section.getByTestId('loan-claim-open-lender').click({ timeout: SLOW });
  const flow = page.getByTestId('loan-claim-panel-lender');
  await expect(flow.locator('.receipt')).toContainText('Wallet prompts:', { timeout: SLOW });
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  // The claim alone; the withdrawal it then offers is the withdraw task's.
  await expect(flow.locator(':scope > [data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: SLOW });
  task.finished();
});

test('withdraw: free WETH from the vault to the wallet', async ({ launchWallet }) => {
  const sc = scenario({ borrower: 'freshBorrower' });
  const amount = parseEther('0.03');
  await sc.write('borrower', WETH, TOKEN_ABI, 'deposit', [], amount);
  await sc.write('borrower', WETH, TOKEN_ABI, 'approve', [sc.diamond, amount]);
  await sc.diamondWrite('borrower', 'depositToVault', [0, WETH, 0n, amount]);

  const { page, flags } = await launchWallet('freshBorrower');
  const task = new TaskMeter('withdraw', await PageMeter.on(page), flags);
  await page.goto('/vault');
  await connectWallet(page);
  await throttle(page);
  await page.getByTestId(`vault-withdraw-open-${WETH_KEY}`).click({ timeout: SLOW });
  await expect(page.getByTestId('vault-withdraw-form')).toContainText('Free to withdraw now: 0.03 WETH', { timeout: SLOW });
  await page.getByTestId('vault-withdraw-amount').fill('0.01');
  await page.getByTestId('vault-withdraw-review').click();
  const flow = page.getByTestId('vault-withdraw-panel');
  await expect(flow.locator('.receipt')).toContainText('Wallet prompts:', { timeout: SLOW });
  await flow.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(flow.locator('[data-phase="measured"]')).toHaveAttribute('data-verdict', 'done', { timeout: SLOW });
  task.finished();
});
