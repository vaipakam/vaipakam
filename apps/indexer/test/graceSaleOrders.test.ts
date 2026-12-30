/**
 * #3334 — grace-period sale orders in the indexer.
 *
 * GraceSaleOrderPosted writes one row per order hash; the order ends by the
 * event that ended it (GraceSaleOrderEnded, or the intent fill and cancels
 * that a grace order shares with swap-to-repay, matched by ORDER HASH); a
 * loan closed by any other route ends it too. The loan page serves the open
 * order with the agent's relay status, and no status as null (the app reads
 * that as unknown, never as shown to buyers). Runs against the real migrated
 * schema.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { GRACE_SALE_END_REASONS, graceSaleEndReason, processLoanLogs } from '../src/chainIndexer';
import { handleLoanById } from '../src/loanRoutes';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const NOW = 1_800_000_000;
const DIAMOND = '0x00000000000000000000000000000000000d1a90' as never;
const HASH_A = `0x${'a1'.repeat(32)}`;
const HASH_B = `0x${'b2'.repeat(32)}`;
const POSTER = '0x00000000000000000000000000000000000000Aa';
const ZERO = '0x0000000000000000000000000000000000000000';
const stubClient = {
  readContract: async () => {
    throw new Error('unexpected RPC in a grace-sale scan');
  },
} as never;

function seedActiveLoan(h: SqliteD1, loanId: number) {
  h.db
    .prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
         principal, collateral_amount, asset_type, collateral_asset_type,
         lending_asset, collateral_asset, duration_days, token_id,
         collateral_token_id, lender_token_id, borrower_token_id,
         lender_current_owner, borrower_current_owner, interest_rate_bps,
         start_time, start_block, start_at, updated_at)
       VALUES (?, ?, 1, 'active', '0xlend', '0xborrow', '100', '200', 0, 0,
         '0xasset', '0xcoll', 30, '0', '0', '1', '2', '0xlend', '0xborrow',
         500, 0, 0, 0, 0)`,
    )
    .run(CHAIN, loanId);
}

let logIndex = 0;
const log = (eventName: string, args: Record<string, unknown>, block = 100n) => ({
  eventName,
  args,
  blockNumber: block,
  transactionHash: `0x${'cd'.repeat(32)}`,
  transactionIndex: 1,
  logIndex: logIndex++,
});

const posted = (loanId: number, orderHash: string, extra: Record<string, unknown> = {}) =>
  log('GraceSaleOrderPosted', {
    loanId: BigInt(loanId),
    orderHash,
    poster: POSTER,
    lot: 50n,
    startPrice: 900n,
    minPrice: 0n,
    startTime: BigInt(NOW - 100),
    endTime: BigInt(NOW + 3_600),
    namedTaker: ZERO,
    byAnyone: true,
    route: 0,
    sizing: 1,
    ...extra,
  });

const run = (h: SqliteD1, logs: ReturnType<typeof log>[]) =>
  processLoanLogs(
    logs,
    { DB: h.d1 } as unknown as Env,
    CHAIN,
    new Map([[100n, NOW - 50], [101n, NOW - 10]]),
    stubClient,
    DIAMOND,
  );

const row = (h: SqliteD1, orderHash: string) =>
  h.db
    .prepare(
      `SELECT loan_id, poster, lot, start_price, min_price, end_time, named_taker,
              by_anyone, route, sizing, ended_at, end_reason, ended_by,
              last_event_block, last_event_log_index
         FROM grace_sale_orders WHERE chain_id = ? AND order_hash = ?`,
    )
    .get(CHAIN, orderHash) as Record<string, unknown> | undefined;

const byId = async (h: SqliteD1, loanId: number) =>
  (await (
    await handleLoanById(
      new Request(`https://idx/loans/${loanId}?chainId=${CHAIN}`),
      { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env,
      String(loanId),
    )
  ).json()) as { graceSale?: Record<string, unknown> | null };

describe('grace-period sale orders (#3334)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records a posted order as the event states it', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    await run(h, [posted(7, HASH_A)]);
    const r = row(h, HASH_A);
    expect(r).toMatchObject({
      loan_id: 7,
      poster: POSTER.toLowerCase(),
      lot: '50',
      start_price: '900',
      min_price: '0',
      end_time: NOW + 3_600,
      named_taker: null,
      by_anyone: 1,
      route: 0,
      sizing: 1,
      ended_at: null,
      last_event_block: 100,
    });
  });

  it('keeps a named buyer and the not-read route of a holder order', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    const buyer = '0x00000000000000000000000000000000000000Bb';
    await run(h, [posted(7, HASH_A, { byAnyone: false, namedTaker: buyer, route: 255, sizing: 0, minPrice: 400n })]);
    expect(row(h, HASH_A)).toMatchObject({ named_taker: buyer.toLowerCase(), by_anyone: 0, route: 255, sizing: 0, min_price: '400' });
  });

  it('ends the order by GraceSaleOrderEnded with its reason', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    seedActiveLoan(h, 8);
    await run(h, [posted(7, HASH_A), posted(8, HASH_B)]);
    await run(h, [
      log('GraceSaleOrderEnded', { loanId: 7n, orderHash: HASH_A, reason: 0, by: POSTER }, 101n),
      log('GraceSaleOrderEnded', { loanId: 8n, orderHash: HASH_B, reason: 1, by: DIAMOND }, 101n),
    ]);
    expect(row(h, HASH_A)).toMatchObject({ ended_at: NOW - 10, end_reason: 'holder_cancelled', ended_by: POSTER.toLowerCase(), last_event_block: 101 });
    expect(row(h, HASH_B)).toMatchObject({ end_reason: 'repaid_in_full' });
  });

  it('names an order\'s end in the order of the contracts\' own list', () => {
    const src = readFileSync(new URL('../../../contracts/src/libraries/LibLiveOrder.sol', import.meta.url), 'utf8');
    const members = /enum OrderEnd \{([^}]*)\}/.exec(src)![1]!.split(',').map((m) => m.trim()).filter(Boolean);
    const words = members.map((m) => m.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase());
    // The holder's own cancel keeps the word its rows have always had.
    expect(words[0]).toBe('cancelled_by_holder');
    expect(GRACE_SALE_END_REASONS).toEqual(['holder_cancelled', ...words.slice(1)]);
    expect(graceSaleEndReason(words.length)).toBe('ended_by_step');
  });

  it('drops a standing swap order that gave way to another step, and leaves the loan and a grace order alone', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    seedActiveLoan(h, 8);
    await run(h, [
      posted(8, HASH_B),
      log('SwapToRepayIntentCommitted', {
        loanId: 7n, committedBy: POSTER, orderHash: HASH_A, fillOrKill: true, makerAmount: 5n, takerAmount: 4n,
         deadline: BigInt(NOW + 600),
      }),
    ]);
    const intents = () => h.db.prepare('SELECT loan_id FROM swap_to_repay_intents').all();
    expect(intents()).toEqual([{ loan_id: 7 }]);
    await run(h, [log('SwapToRepayIntentEndedByStep', { loanId: 7n, orderHash: HASH_A, reason: 2, by: POSTER }, 101n)]);
    expect(intents()).toEqual([]);
    expect(h.db.prepare('SELECT status FROM loans WHERE loan_id = 7').get()).toEqual({ status: 'active' });
    expect(row(h, HASH_B)).toMatchObject({ ended_at: null });
  });

  it('ends the order by the intent cancel and force-cancel, by order hash only', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    seedActiveLoan(h, 8);
    await run(h, [posted(7, HASH_A), posted(8, HASH_B)]);
    await run(h, [
      // A swap-to-repay cancel on loan 8 carries another hash: no grace row moves.
      log('SwapToRepayIntentCancelled', { loanId: 8n, orderHash: `0x${'ee'.repeat(32)}`, cancelledBy: POSTER }, 101n),
      log('SwapToRepayIntentCancelled', { loanId: 7n, orderHash: HASH_A, cancelledBy: POSTER }, 101n),
    ]);
    expect(row(h, HASH_A)).toMatchObject({ end_reason: 'cancelled' });
    expect(row(h, HASH_B)).toMatchObject({ ended_at: null });
    await run(h, [log('SwapToRepayIntentForceCancelled', { loanId: 8n, orderHash: HASH_B, reason: 1, by: DIAMOND }, 101n)]);
    expect(row(h, HASH_B)).toMatchObject({ end_reason: 'force_cancelled' });
  });

  it('keeps an order ended when its posting is read again', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const all = (hash: string) =>
      h.db.prepare(`SELECT * FROM grace_sale_orders WHERE chain_id = ? AND order_hash = ?`).get(CHAIN, hash);
    const HASH_C = `0x${'c3'.repeat(32)}`;
    for (const id of [7, 8, 9]) seedActiveLoan(h, id);
    const postings = [posted(7, HASH_A), posted(8, HASH_B), posted(9, HASH_C)];
    await run(h, postings);
    await run(h, [
      log('GraceSaleOrderEnded', { loanId: 7n, orderHash: HASH_A, reason: 0, by: POSTER }, 101n),
      log('SwapToRepayIntentFilled', { loanId: 8n, orderHash: HASH_B, consumed: 50n, delivered: 900n, residualToBorrowerVault: 0n }, 101n),
      log('LoanRepaid', { loanId: 9n, repayer: POSTER, interestPaid: 1n, lateFeePaid: 0n }, 101n),
    ]);
    const before = [HASH_A, HASH_B, HASH_C].map(all);
    expect(before.map((r) => (r as { end_reason: string }).end_reason)).toEqual(['holder_cancelled', 'filled', 'loan_closed']);
    await run(h, postings);
    expect([HASH_A, HASH_B, HASH_C].map(all)).toEqual(before);
  });

  it('opens again only for a later posting, which an earlier ending never ends', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    const first = posted(7, HASH_A);
    const ending = log('GraceSaleOrderEnded', { loanId: 7n, orderHash: HASH_A, reason: 0, by: POSTER }, 101n);
    const second = posted(7, HASH_A);
    const later = { ...second, blockNumber: 101n };
    await run(h, [first, ending, later]);
    expect(row(h, HASH_A)).toMatchObject({ ended_at: null, last_event_block: 101 });
    await run(h, [ending]);
    expect(row(h, HASH_A)).toMatchObject({ ended_at: null });
    // The whole range read again comes to the same row.
    await run(h, [first, ending, later]);
    expect(row(h, HASH_A)).toMatchObject({ ended_at: null, last_event_block: 101, last_event_log_index: later.logIndex });
  });

  it('ends the order as filled when the fill closes the loan', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    await run(h, [posted(7, HASH_A)]);
    await run(h, [
      log('SwapToRepayIntentFilled', { loanId: 7n, orderHash: HASH_A, consumed: 50n, delivered: 900n, residualToBorrowerVault: 0n }, 101n),
    ]);
    expect(row(h, HASH_A)).toMatchObject({ end_reason: 'filled' });
  });

  it('a close by another route ends an order still open', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    await run(h, [posted(7, HASH_A)]);
    await run(h, [log('HFLiquidationTriggered', { loanId: 7n, liquidator: POSTER, proceeds: 0n }, 101n)]);
    const r = row(h, HASH_A);
    expect(r?.end_reason).toBe('loan_closed');
    expect(r?.ended_at).not.toBeNull();
  });

  it('serves the open order with its relay status, and null when none is recorded', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    await run(h, [posted(7, HASH_A)]);
    let body = await byId(h, 7);
    expect(body.graceSale).toMatchObject({ orderHash: HASH_A, byAnyone: true, lot: '50', relay: null });
    h.db
      .prepare(
        `INSERT INTO grace_sale_relay (chain_id, order_hash, loan_id, status, attempts, last_attempt_at, acknowledged_at, updated_at)
         VALUES (?, ?, 7, 'acknowledged', 1, ?, ?, ?)`,
      )
      .run(CHAIN, HASH_A, NOW - 5, NOW - 5, NOW - 5);
    body = await byId(h, 7);
    expect(body.graceSale).toMatchObject({ relay: { status: 'acknowledged', attempts: 1, acknowledgedAt: NOW - 5 } });
    // A part of the service's set-up is not named in a public answer.
    h.db.prepare(`UPDATE grace_sale_relay SET status = 'failed', last_error = 'relay_key_missing'`).run();
    expect((await byId(h, 7)).graceSale).toMatchObject({ relay: { status: 'failed', lastError: 'not_set_up_here' } });
  });

  it('does not serve an ended order, or one past its end time', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedActiveLoan(h, 7);
    seedActiveLoan(h, 8);
    await run(h, [posted(7, HASH_A), posted(8, HASH_B, { endTime: BigInt(NOW - 1) })]);
    await run(h, [log('GraceSaleOrderEnded', { loanId: 7n, orderHash: HASH_A, reason: 0, by: POSTER }, 101n)]);
    expect((await byId(h, 7)).graceSale).toBeNull();
    expect((await byId(h, 8)).graceSale).toBeNull();
  });
});
