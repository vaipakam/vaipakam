/** #4103 — the activity statement page.
 *
 *  The statement is built by the indexer from its stored events and prices,
 *  which the fork tier's anvil (no indexer) cannot stage. So the indexer's
 *  `/statements/{address}` answer is replaced in the page with the exact shape
 *  the Worker serves (`apps/indexer/src/statement/route.ts`, pinned by the
 *  indexer's own `statementRoute.test.ts`).
 *
 *  Asserted contract:
 *  1. The page asks for the connected wallet's statement for the chosen
 *     period, with the asset and loan filters as given.
 *  2. A row with a value shows it; a row whose amount no event states shows
 *     "Not stated" and its reason, never a figure; a derived row shows the
 *     derived mark; the statement's own marks are listed.
 *  3. A loan filter shows the per-loan view; the CSV link points at the same
 *     statement with `format=csv`.
 *  4. A period over a year is refused on the page, before any request.
 *  5. Asking again for the same statement after a failed read reads it
 *     again, rather than showing the kept failure.
 *  6. The first page is the statement's snapshot: a network reconnect does
 *     not read it again behind the continuation pages already shown, so the
 *     totals and the rows always come from one read.
 *  7. Every "Show statement" is a fresh read, including one that switches
 *     back to a statement shown earlier.
 *  8. (#4145 part 2b) The wallet's own share of money lent is read from
 *     `/statements/{address}/lender-share` for the same period and shown per
 *     asset with its days and sums and every day left out by its reason; an
 *     answer whose share its own sums do not give is refused, not shown.
 *     The other tests answer that read apart, so their counts of statement
 *     reads stay the statement's.
 */
import type { Page } from '@playwright/test';
import { test, expect, connectWallet } from '../lib/wallet-fixture';
import { CHAIN_ID } from '../lib/chain';

const cors = { 'access-control-allow-origin': '*' };
const USDC = '0x' + 'ee'.repeat(20);

function row(over: Record<string, unknown>) {
  return {
    at: Date.parse('2026-03-01T00:00:00Z') / 1000,
    chainId: CHAIN_ID,
    block: 10,
    logIndex: 0,
    txIndex: 2,
    txHash: '0x' + '10'.repeat(32),
    rule: 'LoanInitiated.principal',
    event: 'LoanInitiated',
    kind: 'Principal lent',
    direction: 'out',
    side: 'lender',
    loanId: 7,
    asset: USDC,
    amount: '1000000000',
    amountDecimal: '1000',
    assetDecimals: 6,
    counterAsset: null,
    counterAmount: null,
    fee: null,
    feeAsset: null,
    feeReason: null,
    value: '1000',
    unit: 'USD',
    valueReason: null,
    priceDetail: null,
    note: null,
    marks: [],
    markCodes: [],
    ...over,
  };
}

const DAY = 86_400;

/** The lender-share answer for the period a request asks for, as the indexer serves it. */
function shareAnswer(url: URL, assets: unknown[] = [], daysLeftOut: unknown[] = []) {
  const from = Date.parse(`${url.searchParams.get('from')}T00:00:00Z`) / 1000;
  const to = Date.parse(`${url.searchParams.get('to')}T00:00:00Z`) / 1000 + DAY;
  return {
    chainId: CHAIN_ID,
    wallet: url.pathname.match(/statements\/([^/]+)\/lender-share/)?.[1],
    from,
    to,
    notice: 'past-facts-not-a-forecast',
    rule: 'daily-0000-utc-lent-over-lent-plus-waiting',
    daysInPeriod: (to - from) / DAY,
    daysLeftOut,
    assets,
  };
}

const isShareRead = (url: URL) => url.pathname.endsWith('/lender-share');

async function stubStatement(page: Page, seen: URL[], failFirst = 0) {
  await page.route('**/statements/**', (route) => {
    const url = new URL(route.request().url());
    if (isShareRead(url)) {
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(shareAnswer(url)) });
    }
    seen.push(url);
    if (seen.length <= failFirst) return route.fulfill({ status: 503, headers: cors, body: 'unavailable' });
    const loan = url.searchParams.get('loan');
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        address: url.pathname.split('/').pop(),
        chainId: CHAIN_ID,
        from: 0,
        to: 1,
        asset: url.searchParams.get('asset'),
        loan: loan === null ? null : Number(loan),
        readThroughBlock: 100,
        rows: [
          row({}),
          row({
            block: 20,
            rule: 'LoanSettlementBreakdown.interest',
            kind: 'Interest received',
            direction: 'in',
            amount: '6575342',
            amountDecimal: '6.575342',
            value: null,
            valueReason: 'price not trusted at that block',
            priceDetail: 'StalePriceData',
            markCodes: ['holder-derived'],
          }),
          row({
            block: 30,
            rule: 'LoanInitiated.openingFee',
            kind: 'Opening fee paid',
            side: 'borrower',
            amount: null,
            amountDecimal: null,
            value: null,
            valueReason: 'amount not stated',
            priceDetail: 'The events do not state the opening fee charged on this loan.',
            // A mark this app does not know: its own text is shown.
            marks: ['A newer note the app has no words for.'],
            markCodes: ['a-newer-mark'],
          }),
        ],
        nextAfter: null,
        totals: [
          { asset: USDC, direction: 'out', rows: 2, amount: '1000000000', incomplete: true, value: '1000', unit: 'USD', valueIncomplete: true },
        ],
        marks: [{ code: 'index-reach', block: 100, text: 'The index has read this network to block 100.' }],
        loanView:
          loan === null
            ? null
            : {
                loanId: 7,
                // An opening that states no due date, and a loan that ended by default or liquidation.
                terms: {
                  principalAsset: USDC,
                  collateralAsset: null,
                  collateralAmount: null,
                  interestRateBps: 800,
                  durationDays: 30,
                  dueTimestamp: null,
                  openedAt: Date.parse('2026-03-01T00:00:00Z') / 1000,
                },
                sides: ['lender'],
                closed: { status: 2, at: Date.parse('2026-04-15T00:00:00Z') / 1000 },
                // A seller claim in a token the page cannot read: base units, labelled, with the asset.
                // Its terminal close is stated apart, as it paid: here in kind
                // (the collateral), short of the full claim.
                sellerClaim: {
                  grossOwed: '1234567',
                  grossPaid: '0',
                  paidAtClose: [{ asset: '0x' + 'dd'.repeat(20), paid: '5', grossOwed: '1000000', netOwed: '980000', fullyPaid: false }],
                  open: false,
                },
              },
      }),
    });
  });
}

test('the statement shows values, empty cells with reasons, marks and the downloads', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  const seen: URL[] = [];
  await stubStatement(page, seen);
  await page.goto('/statement', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  await page.getByLabel('From').fill('2026-01-01');
  await page.getByLabel('To (included)').fill('2026-12-31');
  await page.getByLabel('Loan (optional)').fill('7');
  await page.getByRole('button', { name: 'Show statement' }).click();

  await expect(page.getByText('Principal lent')).toBeVisible({ timeout: 30_000 });
  const asked = seen[seen.length - 1]!;
  expect(asked.searchParams.get('chainId')).toBe(String(CHAIN_ID));
  expect(asked.searchParams.get('from')).toBe('2026-01-01');
  expect(asked.searchParams.get('to')).toBe('2026-12-31');
  expect(asked.searchParams.get('loan')).toBe('7');

  // A stated value, a value refused with its reason, an amount no event states.
  await expect(page.getByRole('cell', { name: '1000 USD' })).toBeVisible();
  await expect(page.getByText(/Price not trusted at that block \(StalePriceData\)/)).toBeVisible();
  await expect(page.getByText(/^Not stated/)).toBeVisible();
  await expect(page.getByText(/No event states this amount/)).toBeVisible();
  // The derived row says so; the statement's own mark is listed.
  await expect(page.getByText(/^Derived:/)).toHaveCount(1);
  await expect(page.getByText('A newer note the app has no words for.')).toBeVisible();
  await expect(page.getByText(/to block 100/)).toBeVisible();
  // Totals and the per-loan view.
  await expect(page.getByText('Incomplete', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Loan #7 in this period' })).toBeVisible();
  // Its dates and how it ended; a date the opening did not state says so.
  await expect(page.getByText('Opened on 2026-03-01')).toBeVisible();
  await expect(page.getByText('Due date: not stated at opening')).toBeVisible();
  await expect(page.getByText('Ended on 2026-04-15: defaulted or liquidated')).toBeVisible();
  await expect(page.getByText(/1234567 base units of/)).toBeVisible();
  // The close: what it paid, in its own asset, beside what the claim still owed then.
  await expect(page.getByText(/Paid when the claim closed: 5 base units of/)).toBeVisible();
  await expect(page.getByText(/still owed then, before the fee: 1000000 base units of .* after the fee: 980000 base units of .* Not paid in full/)).toBeVisible();
  // The CSV is the same statement as a file.
  const csv = await page.getByRole('link', { name: /Download CSV/ }).getAttribute('href');
  expect(new URL(csv!).searchParams.get('format')).toBe('csv');
  expect(new URL(csv!).searchParams.get('loan')).toBe('7');
});

test('a period over one year is refused before any request', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  const seen: URL[] = [];
  await stubStatement(page, seen);
  await page.goto('/statement', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  await page.getByLabel('From').fill('2026-01-01');
  await page.getByLabel('To (included)').fill('2027-01-02');
  await expect(page.getByText(/at most one year/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Show statement' })).toBeDisabled();
  expect(seen).toHaveLength(0);
});

test('asking again for the same statement after a failure reads it again', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  const seen: URL[] = [];
  await stubStatement(page, seen, 1);
  await page.goto('/statement', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  await page.getByLabel('From').fill('2026-01-01');
  await page.getByLabel('To (included)').fill('2026-12-31');
  const showButton = page.getByRole('button', { name: 'Show statement' });
  await showButton.click();
  await expect.poll(() => seen.length, { timeout: 30_000 }).toBe(1);
  await expect(page.getByText('Principal lent')).toHaveCount(0);
  // Same inputs, asked again: a second read, and this time the rows.
  await showButton.click();
  await expect(page.getByText('Principal lent')).toBeVisible({ timeout: 30_000 });
  expect(seen.length).toBe(2);
});

test('a reconnect does not refresh the first page behind the pages already shown', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  const firstReads: URL[] = [];
  const laterReads: URL[] = [];
  await page.route('**/statements/**', (route) => {
    const url = new URL(route.request().url());
    if (isShareRead(url)) {
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(shareAnswer(url)) });
    }
    const after = url.searchParams.get('after');
    (after === null ? firstReads : laterReads).push(url);
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        address: url.pathname.split('/').pop(),
        chainId: CHAIN_ID,
        from: 0,
        to: 1,
        asset: null,
        loan: null,
        readThroughBlock: 100,
        rows: after === null ? [row({})] : [row({ block: 40, kind: 'Interest received', direction: 'in' })],
        nextAfter: after === null ? 'cursor-1' : null,
        totals: [],
        marks: [],
        loanView: null,
      }),
    });
  });
  await page.goto('/statement', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  await page.getByLabel('From').fill('2026-01-01');
  await page.getByLabel('To (included)').fill('2026-12-31');
  await page.getByRole('button', { name: 'Show statement' }).click();
  await expect(page.getByText('Principal lent')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Show more rows' }).click();
  await expect(page.getByText('Interest received')).toBeVisible({ timeout: 30_000 });
  expect(laterReads).toHaveLength(1);

  // Offline, then back online: the first page is not read again, and the
  // continuation already shown stays with the snapshot it followed.
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await page.waitForTimeout(1_000);
  expect(firstReads).toHaveLength(1);
  await expect(page.getByText('Interest received')).toBeVisible();
});

test('switching back to a statement shown earlier reads it again', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  const seen: URL[] = [];
  await stubStatement(page, seen);
  await page.goto('/statement', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  const showButton = page.getByRole('button', { name: 'Show statement' });
  await page.getByLabel('From').fill('2026-01-01');
  await page.getByLabel('To (included)').fill('2026-12-31');
  await showButton.click();
  await expect.poll(() => seen.length, { timeout: 30_000 }).toBe(1);
  await page.getByLabel('Loan (optional)').fill('7');
  await showButton.click();
  await expect.poll(() => seen.length, { timeout: 30_000 }).toBe(2);
  // Back to the first statement: read again, not answered from a cache.
  await page.getByLabel('Loan (optional)').fill('');
  await showButton.click();
  await expect.poll(() => seen.length, { timeout: 30_000 }).toBe(3);
  expect(seen[2]!.searchParams.get('loan')).toBeNull();
  await expect(page.getByText('Principal lent')).toBeVisible({ timeout: 30_000 });
});

test('the own share of money lent is read for the same period and stated with what it left out', async ({ launchWallet }) => {
  const { page } = await launchWallet('lender');
  const seen: URL[] = [];
  const shareReads: URL[] = [];
  await stubStatement(page, seen);
  // Registered after the statement stub, so it answers the share read first.
  await page.route('**/statements/*/lender-share*', (route) => {
    const url = new URL(route.request().url());
    shareReads.push(url);
    const bad = shareReads.length > 1;
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify(
        shareAnswer(
          url,
          [
            {
              lendingAsset: USDC,
              daysCounted: 2,
              lentSum: '3000000',
              waitingSum: '1000000',
              // The second answer states a share its own sums do not give.
              shareBps: bad ? 9000 : 7500,
              daysLeftOut: [{ reason: 'principal-after-match-not-read', days: 1 }],
            },
          ],
          [{ reason: 'index-not-past', days: 3 }],
        ),
      ),
    });
  });
  await page.goto('/statement', { waitUntil: 'domcontentloaded' });
  await connectWallet(page);

  await page.getByLabel('From').fill('2026-03-01');
  await page.getByLabel('To (included)').fill('2026-03-31');
  await page.getByRole('button', { name: 'Show statement' }).click();

  const panel = page.getByTestId('own-share');
  await expect(panel).toHaveAttribute('data-state', 'answer', { timeout: 30_000 });
  const asked = shareReads[0]!;
  expect(asked.pathname.toLowerCase()).toContain('/lender-share');
  expect(asked.searchParams.get('from')).toBe('2026-03-01');
  expect(asked.searchParams.get('to')).toBe('2026-03-31');
  await expect(panel.getByText('Share lent: 75%')).toBeVisible();
  await expect(panel.getByText('Days counted: 2', { exact: false })).toBeVisible();
  await expect(panel.getByText('a loan’s principal after an internal match was not read', { exact: false })).toBeVisible();
  await expect(panel.getByText('the index had not read the network that far', { exact: false })).toBeVisible();
  await expect(panel.getByText('A day left out is never estimated.')).toBeVisible();

  // Asked again: the answer's share does not match its sums, so no figure is shown.
  await page.getByRole('button', { name: 'Show statement' }).click();
  await expect(panel).toHaveAttribute('data-state', 'malformed', { timeout: 30_000 });
  await expect(panel.getByText('Share lent:', { exact: false })).toHaveCount(0);
});
