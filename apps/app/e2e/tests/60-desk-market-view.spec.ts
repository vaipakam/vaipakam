/** #4147 — the Rate Desk market view: the money waiting to lend on one pair,
 *  by rate and loan term range, from Auto-lend slots, offers on the book and
 *  signed offers, each stated apart, with its source and time.
 *
 *  The rule that turns slots, balances and offers into levels is pinned by
 *  `packages/lib/src/lendBookAnswer.test.ts`, and the read against the
 *  migrated schema by `apps/indexer/test/autoLendBook.test.ts`. What they
 *  cannot show is the surface, so this serves `/market/lend-book` from the
 *  shared rule and checks the page states it:
 *
 *   1. Advanced: per-source columns, the "at least" row of a linked slot,
 *      the slots' longest term and instant part, the as-of block, the depth
 *      chart, the three switch lines, the linked slot kept out of the running
 *      total, and a range no slot reaches reading empty.
 *   2. Basic: the simple view (rate, amount, running total), no per-source
 *      columns.
 *   3. An answer the shared parser refuses is stated, never rendered.
 *   4. The asset view: open offers from the index with their block, the
 *      chain's market ledger figures (or their stated failure), and the
 *      flash-loan line as not available yet.
 *
 *  Nothing here writes to the chain; the switch lines read the local
 *  Diamond, which may have either switch on or off, so they are checked for
 *  a stated state, not a particular one. */
import { test, expect } from '../lib/wallet-fixture';
import { CHAIN_ID, WETH } from '../lib/chain';
import { TLIQ, openMarketViaCustomPair } from '../lib/desk';
import { offerTotal } from '@vaipakam/lib/assetDepthAnswer';
import {
  AUTO_LEND_BOOK_ALLOCATION,
  AUTO_LEND_BOOK_NOTICE,
  LEND_BOOK_SOURCE,
  autoLendRanges,
  offerRanges,
  type BookSlot,
} from '@vaipakam/lib/lendBookAnswer';

const E18 = 10n ** 18n;
const OWNER_A = '0x' + '1a'.repeat(20);
const OWNER_B = '0x' + '2b'.repeat(20);

function answer() {
  const judgedAt = Math.floor(Date.now() / 1000);
  const slot = (o: Partial<BookSlot>): BookSlot => ({
    owner: OWNER_A,
    slot: 0,
    minRateBps: 700,
    linked: false,
    maxExposure: 5n * E18,
    live: 0n,
    minFill: E18 / 100n,
    maxDurationDays: 60,
    lendUntil: 0,
    instant: true,
    ...o,
  });
  return {
    chainId: CHAIN_ID,
    lendingAsset: WETH.toLowerCase(),
    collateralAsset: TLIQ.toLowerCase(),
    notice: AUTO_LEND_BOOK_NOTICE,
    source: LEND_BOOK_SOURCE,
    allocation: AUTO_LEND_BOOK_ALLOCATION,
    asOf: { block: 4242, chainTime: judgedAt - 30 },
    judgedAt,
    indexBehind: false,
    autoLend: {
      state: 'shown',
      activeSlots: 2,
      ranges: autoLendRanges(
        [slot({}), slot({ owner: OWNER_B, minRateBps: 900, linked: true, instant: false, maxDurationDays: 20 })],
        new Map([
          [OWNER_A, 3n * E18],
          [OWNER_B, 2n * E18],
        ]),
        judgedAt,
      ),
    },
    offers: { state: 'shown', count: 1, ranges: offerRanges([{ rateBps: 800, termDays: 14, remaining: E18, linked: false }]) },
    signed: { state: 'too-many', cap: 5000 },
  };
}

const cors = { 'access-control-allow-origin': '*' };
const lendBook = (url: URL) => url.pathname.endsWith('/market/lend-book');
const assetDepth = (url: URL) => url.pathname.endsWith('/market/asset-depth');

test('the market view states each source by term range, with its source and time', async ({ launchWallet }) => {
  const { page } = await launchWallet('newBorrower', { advanced: true });
  await page.route(lendBook, (route) =>
    route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(answer()) }),
  );
  await openMarketViaCustomPair(page, 30);
  const view = page.getByTestId('market-view');
  await expect(view).toBeVisible({ timeout: 30_000 });
  await view.getByRole('button', { name: '8–30 days', exact: true }).click();

  const ladder = view.getByTestId('market-ladder');
  await expect(ladder.getByRole('columnheader', { name: 'Auto-lend slots' })).toBeVisible();
  await expect(ladder.getByRole('columnheader', { name: 'Signed offers' })).toBeVisible();
  const rows = ladder.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('7%');
  await expect(rows.nth(0)).toContainText(/1 slot, lending up to 60 days/);
  await expect(rows.nth(0)).toContainText(/also fills instant borrowing/);
  await expect(rows.nth(1)).toContainText('8%');
  await expect(rows.nth(1)).toContainText(/1 offer/);
  await expect(rows.nth(2)).toContainText('at least 9%');

  await expect(view.getByTestId('market-as-of')).toContainText('block 4242');
  await expect(view.getByText(/Signed offers: not shown/)).toBeVisible();
  await expect(view.getByTestId('market-depth')).toBeVisible();
  await expect(view.getByTestId('market-switch-paused')).toContainText(/network is (not )?paused|could not be read/);
  await expect(view.getByTestId('market-switch-auto-lend')).toContainText(/Auto-lend is (on|off) for this network|could not be read/);
  await expect(view.getByTestId('market-switch-instant')).toContainText(/instant market is (on|off) for this network|could not be read/);
  await expect(view.getByTestId('market-switch-matching')).toContainText(/Matching is (on|off) for this network|could not be read/);
  // The linked slot's money is stated beside the running totals, never in them.
  await expect(rows.nth(2).locator('td').last()).toHaveText('—');
  await expect(view.getByTestId('market-linked-note')).toContainText('left out of the running totals');

  // No slot lends past 60 days and no offer read sits there; the signed
  // offers were not read, so the view does not say nothing is waiting.
  await view.getByRole('button', { name: '91–180 days', exact: true }).click();
  await expect(view.getByTestId('market-empty')).toContainText('from the sources that were read');
  // Above the network's longest loan term the view says so (or that the cap is not read yet).
  await view.getByRole('button', { name: 'Over 365 days', exact: true }).click();
  await expect(view.getByTestId('market-term-cap')).toContainText('longest loan term');
});

test('Basic mode shows the simple view', async ({ launchWallet }) => {
  const { page } = await launchWallet('newBorrower');
  await page.route(lendBook, (route) =>
    route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(answer()) }),
  );
  await openMarketViaCustomPair(page, 30);
  const view = page.getByTestId('market-view');
  await view.getByRole('button', { name: '8–30 days', exact: true }).click();
  const ladder = view.getByTestId('market-ladder');
  await expect(ladder.getByRole('columnheader', { name: 'Amount' })).toBeVisible({ timeout: 30_000 });
  await expect(ladder.getByRole('columnheader', { name: 'Auto-lend slots' })).toHaveCount(0);
  await expect(ladder.locator('tbody tr')).toHaveCount(3);
  await expect(view.getByTestId('market-depth')).toHaveCount(0);
});

test('an answer the shared parser refuses is stated, not rendered', async ({ launchWallet }) => {
  const { page } = await launchWallet('newBorrower', { advanced: true });
  await page.route(lendBook, (route) =>
    route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({ ...answer(), notice: 'forecast' }),
    }),
  );
  await openMarketViaCustomPair(page, 30);
  const view = page.getByTestId('market-view');
  await expect(view.getByText(/form the app cannot check/)).toBeVisible({ timeout: 30_000 });
  await expect(view.getByTestId('market-ladder')).toHaveCount(0);
});

test('the asset view states each figure with its source, and flash loans as not available yet', async ({ launchWallet }) => {
  const { page } = await launchWallet('newBorrower', { advanced: true });
  await page.route(lendBook, (route) =>
    route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(answer()) }),
  );
  const judgedAt = Math.floor(Date.now() / 1000);
  await page.route(assetDepth, (route) =>
    route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        chainId: CHAIN_ID,
        lendingAsset: WETH.toLowerCase(),
        notice: AUTO_LEND_BOOK_NOTICE,
        source: LEND_BOOK_SOURCE,
        asOf: { block: 4242, chainTime: judgedAt - 30 },
        judgedAt,
        indexBehind: false,
        offers: offerTotal(2, [E18, E18 / 2n], 5000),
        signed: { state: 'too-many', cap: 5000 },
      }),
    }),
  );
  await openMarketViaCustomPair(page, 30);
  const view = page.getByTestId('asset-depth');
  await expect(view).toBeVisible({ timeout: 30_000 });
  await expect(view.getByTestId('asset-depth-offers')).toContainText(/2 offers/);
  await expect(view.getByTestId('asset-depth-offers')).toContainText('block 4242');
  await expect(view.getByTestId('asset-depth-signed')).toContainText(/Not shown/);
  await expect(view.getByTestId('asset-depth-flash')).toContainText('Not available yet');
  // The chain's market ledger is read live from the local Diamond: a figure or a stated failure, never blank.
  await expect(view.getByTestId('asset-depth-slots')).toContainText(/\d|Could not be read/);
  await expect(view.getByTestId('asset-depth-rule-ledger')).toContainText('A borrow preview is the binding answer');
  await expect(view.getByTestId('asset-depth-lent-instant')).toContainText(/\d|Could not be read/);
});
