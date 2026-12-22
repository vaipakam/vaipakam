/**
 * Borrow: the two ways and the rate ladder (#3319). After the pair, the page
 * shows Borrow now and the offer ladder before set your own rate; the open
 * offers read as a ladder grouped by rate, lowest first, each step stating
 * how many offers it holds and their amounts per offer, never summed; the
 * borrower's highest rate (and in Advanced, highest loan-to-value) hides
 * offers and says how many; and the way to set your own rate states the
 * lenders standing ready for the pair from the protocol's list of active
 * intents, with the plain statement that a fill is likely but neither
 * instant nor guaranteed, only while the network's switches are on and its
 * keepers are not paused, and only for request terms a standing lender can
 * fill. Runs on the desktop and the phone project; each
 * test posts what it reads, so the second project never depends on the
 * first.
 */
import { erc20Abi, parseEther, type Hex } from 'viem';
import { WETH, postLenderOffer } from '@vaipakam/anvil-harness/lending';
import type { Page } from '@playwright/test';
import { scenario, txDeadline } from '../lib/chain';
import { connectWallet, expect, test } from '../lib/wallet';
import { formField } from '../lib/wizard';
import { addLendingBalanceSigned } from '@vaipakam/anvil-harness/vaultFunding';

/** Nothing on the page is wider than the window (a phone never scrolls sideways). */
async function fitsWidth(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

const E18 = 10n ** 18n;
/** The lowest finer-schedule threshold the protocol accepts (1,000 numeraire units). */
const THRESHOLD = 1_000n * E18;

const WETH_ABI = [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }] as const;

async function openPair(page: Page, tliq: Hex): Promise<void> {
  await page.goto('/borrow');
  await connectWallet(page);
  await page.getByTestId('pick-lending').locator('select').selectOption(WETH);
  await page.getByTestId('pick-collateral').locator('select').selectOption(tliq);
}

test('the Borrow now quote and existing offers appear before request creation', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const low1 = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.2', collateralTliq: '1000', rateBps: 400, days: 30 });
  const low2 = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.3', collateralTliq: '1500', rateBps: 400, days: 30 });
  const high = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.1', collateralTliq: '500', rateBps: 700, days: 30 });

  const { page } = await launchWallet('borrower');
  await openPair(page, tliq);

  // The request form is available below Borrow now and the market.
  const ways = page.getByRole('region', { name: 'Set your own rate' });
  await expect(ways).toBeVisible({ timeout: 60_000 });
  const quote = page.getByRole('region', { name: 'Borrow now' });
  await expect(quote.getByTestId('borrownow-form')).toBeVisible();
  await expect(ways.getByRole('heading', { name: 'Set your own rate' })).toBeVisible();
  await expect(ways.getByTestId('request-open')).toBeVisible();
  await expect(ways.getByTestId('standing-lenders')).not.toContainText('Checking', { timeout: 60_000 });

  // The ladder: one step per rate, lowest first, amounts per offer.
  const offers = page.getByRole('region', { name: 'Offers you can take' });
  const step400 = offers.locator('.ladder-step[data-rate-bps="400"]');
  await expect(step400.locator(`[data-offer-id="${low1}"]`)).toBeVisible({ timeout: 60_000 });
  await expect(step400.locator(`[data-offer-id="${low2}"]`)).toBeVisible();
  await expect(step400.locator('.ladder-head')).toContainText(/At 4% a year: \d+ offers, from [\d.]+ \S+ to [\d.]+ \S+ each\./);
  await expect(offers.locator(`.ladder-step[data-rate-bps="700"] [data-offer-id="${high}"]`)).toBeVisible();
  const rates = await offers.locator('.ladder-step').evaluateAll((els) => els.map((e) => BigInt(e.getAttribute('data-rate-bps')!)));
  expect(rates).toEqual([...rates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  await expect(offers).toContainText('Grouped by rate, lowest first');
  await fitsWidth(page);

  // The highest rate hides the 7% offer and says so; the rest stay.
  const limit = offers.getByTestId('limit-rate');
  await limit.fill('5');
  await expect(offers.locator(`[data-offer-id="${high}"]`)).toHaveCount(0);
  await expect(offers.getByTestId('hidden-rate')).toContainText(/Hidden: \d+ offers above your highest rate\./);
  await expect(offers.locator(`[data-offer-id="${low1}"]`)).toBeVisible();
  // An unreadable limit applies none, and says so.
  await limit.fill('five');
  await expect(offers).toContainText('until then no limit applies');
  await expect(offers.locator(`[data-offer-id="${high}"]`)).toBeVisible();
  await limit.fill('');
  await expect(offers.getByTestId('hidden-rate')).toHaveCount(0);
  // Basic offers no loan-to-value limit.
  await expect(offers.getByTestId('limit-ltv')).toHaveCount(0);

  await expect(quote.locator('xpath=following-sibling::section[@aria-labelledby="borrow-matches"]')).toHaveCount(1);
  await expect(offers.locator('xpath=following-sibling::section[@aria-labelledby="borrow-custom-request"]')).toHaveCount(1);
  await quote.getByRole('link', { name: 'Browse lender offers' }).click();
  await expect(offers.getByRole('heading', { name: 'Offers you can take' })).toBeFocused();
  await fitsWidth(page);
});

test('Advanced adds a loan-to-value limit, and the standing lenders are stated without promising a fill', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  const offerId = await postLenderOffer(sc, { lender: 'lender', principalWeth: '0.2', collateralTliq: '1000', rateBps: 450, days: 30 });
  // A standing intent for the pair, funded with 0.5 WETH under a 1 WETH cap.
  await sc.diamondWrite('lender', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 350n, 7000, 60, parseEther('0.1'), false, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await addLendingBalanceSigned(sc, 'lender', WETH, parseEther('0.5'));
  // A fill against an intent needs both network switches on.
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  // A monthly schedule is open from the threshold up, so the form can offer it.
  await sc.diamondWrite('admin', 'setPeriodicInterestEnabled', [true]);
  await sc.diamondWrite('admin', 'setMinPrincipalForFinerCadence', [THRESHOLD]);
  const perWeth = await sc.read<bigint>('getNumeraireValue', [WETH, E18, false]);
  const wholeWeth = (THRESHOLD * 3n) / 2n / perWeth + 1n;

  const { page } = await launchWallet('borrower', { advanced: true });
  await openPair(page, tliq);

  const ways = page.getByRole('region', { name: 'Set your own rate' });
  const standing = ways.getByTestId('standing-ready');
  await expect(standing).toContainText(/Auto-lenders? lists? up to [\d.]+ \S+/, { timeout: 60_000 });
  await expect(standing).toContainText(/[Ss]tored minimum [\d.]+%/);
  await expect(ways).toContainText('a fill is likely but neither instant nor guaranteed');
  await expect(ways).toContainText(/Their limits reach \d+ days and [\d.]+% loan-to-value at most, end dates counted as read now\./);

  // The loan-to-value limit: zero hides every offer whose ratio is a figure.
  const offers = page.getByRole('region', { name: 'Offers you can take' });
  await expect(offers.locator(`[data-offer-id="${offerId}"]`)).toBeVisible({ timeout: 60_000 });
  await offers.getByTestId('limit-ltv').fill('0');
  await expect(offers.getByTestId('hidden-ltv')).toContainText(/Hidden: \d+ offers above your highest loan-to-value\./);
  await expect(offers.locator(`[data-offer-id="${offerId}"]`)).toHaveCount(0);
  await expect(offers).toContainText('clear them to see all');
  await fitsWidth(page);

  // The request form states the same lenders under its heading.
  await ways.getByTestId('request-open').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Your borrow request' })).toBeVisible();
  await expect(page.getByTestId('standing-ready')).toContainText(/Linked rates and availability are unconfirmed/, { timeout: 60_000 });
  // Pro-rata interest no lender here opted into (#3619) says so instead of a likely fill.
  await (await formField(page, 'request-prorata')).check();
  await expect(page.getByTestId('standing-blocked')).toContainText('none of the lenders here has opted in to that');
  await expect(page.locator('form')).not.toContainText('a fill is likely');
  // A longer pro-rata lender offer may match; the loan keeps the borrower's term (#3615).
  await expect(await formField(page, 'request-prorata-term')).toContainText('a lender’s pro-rata offer for a longer term');
  await expect(await formField(page, 'request-prorata-term')).toContainText('Your loan always runs for exactly the term you ask for.');
  // Back to the full term's interest, the likely fill returns…
  await page.locator('input[name="request-interest"]').first().check();
  await expect(page.getByTestId('standing-blocked')).toHaveCount(0);
  await expect(await formField(page, 'request-prorata-term')).toHaveCount(0);
  await expect(page.locator('form')).toContainText('a fill is likely');
  // …and an interest schedule rules every standing lender out again.
  await (await formField(page, 'request-amount')).fill(String(wholeWeth));
  await (await formField(page, 'request-duration')).getByRole('radio', { name: '60 days' }).check();
  const monthly = (await formField(page, 'request-cadence')).getByRole('radio', { name: /Every month/ });
  await expect(monthly).toBeEnabled({ timeout: 60_000 });
  await monthly.check();
  await expect(page.getByTestId('standing-blocked')).toContainText('This request pays interest on a schedule, so no standing lender can fill it');
  await expect(page.locator('form')).not.toContainText('a fill is likely');
  await fitsWidth(page);
});

test('with the standing-intent switch off, the lenders are not offered as a likely fill', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await sc.diamondWrite('lender', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 350n, 7000, 60, parseEther('0.1'), false, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await addLendingBalanceSigned(sc, 'lender', WETH, parseEther('0.5'));
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [false]);

  const { page } = await launchWallet('borrower');
  await openPair(page, tliq);
  const ways = page.getByRole('region', { name: 'Set your own rate' });
  const standing = ways.getByTestId('standing-lenders');
  await expect(standing).toContainText('Matching against standing lenders is switched off on this network', { timeout: 60_000 });
  await expect(standing.getByTestId('standing-ready')).toHaveCount(0);
  await expect(ways).not.toContainText('a fill is likely');
  await fitsWidth(page);
});

test('with every keeper paused, the matching service is said to fill none and others still may', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await sc.diamondWrite('lender', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 350n, 7000, 60, parseEther('0.1'), false, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await addLendingBalanceSigned(sc, 'lender', WETH, parseEther('0.5'));
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  await sc.diamondWrite('admin', 'setKeepersPaused', [true]);

  const { page } = await launchWallet('borrower');
  await openPair(page, tliq);
  const ways = page.getByRole('region', { name: 'Set your own rate' });
  await expect(ways.getByTestId('standing-ready')).toContainText(/Linked rates and availability are unconfirmed/, { timeout: 60_000 });
  await expect(ways.getByTestId('standing-paused')).toContainText('The protocol has paused every keeper on this network, its matching service included');
  await expect(ways.getByTestId('standing-paused')).toContainText('A lender can still fill a request from its own standing offer');
  await expect(ways).not.toContainText('a fill is likely');
  await fitsWidth(page);
});

test('with the protocol paused, nothing is said to fill against the standing lenders', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await sc.diamondWrite('lender', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 350n, 7000, 60, parseEther('0.1'), false, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await addLendingBalanceSigned(sc, 'lender', WETH, parseEther('0.5'));
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  await sc.diamondWrite('admin', 'pause');

  const { page } = await launchWallet('borrower');
  await openPair(page, tliq);
  const ways = page.getByRole('region', { name: 'Set your own rate' });
  await expect(ways.getByTestId('standing-halted')).toContainText('The protocol is paused on this network', { timeout: 60_000 });
  await expect(ways.getByTestId('standing-ready')).toHaveCount(0);
  await expect(ways).not.toContainText('a fill is likely');
  await fitsWidth(page);
});

test('a lender that chooses its fillers is stated apart, without a likely fill', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  // requiresKeeperAuth: only the lender or a filler it authorized may fill.
  await sc.diamondWrite('lender', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 350n, 7000, 60, parseEther('0.1'), true, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await sc.write('lender', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('lender', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await addLendingBalanceSigned(sc, 'lender', WETH, parseEther('0.5'));
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);
  await sc.diamondWrite('admin', 'setKeepersPaused', [false]);

  const { page } = await launchWallet('borrower');
  await openPair(page, tliq);
  const ways = page.getByRole('region', { name: 'Set your own rate' });
  await expect(ways.getByTestId('standing-limited')).toContainText('One lender stands ready for this pair', { timeout: 60_000 });
  await expect(ways.getByTestId('standing-limited')).toContainText('whether the matching service is one is not known');
  await expect(ways.getByTestId('standing-ready')).toHaveCount(0);
  await expect(ways).not.toContainText('a fill is likely');
  await fitsWidth(page);
});

test('a borrower’s own standing intent is never counted as a lender ready for them', async ({ launchWallet }) => {
  const sc = scenario();
  const tliq = (sc.fixture.artifact.testnetMocks as Record<string, Hex>).liquidToken;
  await sc.diamondWrite('borrower', 'setLenderIntent', [WETH, tliq, 0, parseEther('1'), 350n, 7000, 60, parseEther('0.1'), false, 0n, false, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, await txDeadline(sc)]);
  await sc.write('borrower', WETH, WETH_ABI, 'deposit', [], parseEther('0.5'));
  await sc.write('borrower', WETH, erc20Abi, 'approve', [sc.diamond, parseEther('0.5')]);
  await addLendingBalanceSigned(sc, 'borrower', WETH, parseEther('0.5'));
  await sc.diamondWrite('admin', 'setPartialFillEnabled', [true]);
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true]);

  const { page } = await launchWallet('borrower');
  await openPair(page, tliq);
  const standing = page.getByRole('region', { name: 'Set your own rate' }).getByTestId('standing-lenders');
  await expect(standing).toContainText('No lender stands ready on this pair now', { timeout: 60_000 });
  await expect(standing.getByTestId('standing-ready')).toHaveCount(0);
});
