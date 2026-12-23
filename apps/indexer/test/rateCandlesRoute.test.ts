/**
 * GET /loans/rate-candles — the ROUTE-level scan cap (#1247 PAG-009).
 *
 * `range=all` has no lower time bound, so before the cap this was the
 * indexer's one per-request unbounded loans read. The route now scans
 * the NEWEST `CANDLE_SCAN_CAP` (10,000) fills — `ORDER BY start_at
 * DESC, loan_id DESC LIMIT cap+1`, then reversed back to ascending for
 * the fold — and reports `truncated` when older fills were dropped.
 * The behaviour under test IS the SQL ordering + slice + reverse, so
 * this runs against the real migrated schema (the fold itself is pinned
 * separately in rateCandles.test.ts).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { handleLoansRateCandles } from '../src/loanRoutes';
import { leftOutOfRatesSql, ratesEligibleSql } from '../src/figureRules';
import { repairOpeningParties } from '../src/chainIndexer';
import {
  PLACED_IN_TENOR_SQL,
  UNPLACED_COUNT_CAP,
  unplacedOnPairStatement,
} from '../src/marketPlacement';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort() // wrangler applies in filename order
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN_ID = 84532;
const LEND = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const COLL = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DAYS = 30;
/** Mirrors CANDLE_SCAN_CAP in loanRoutes.ts. */
const CAP = 10_000;

interface CandlesBody {
  chainId: number;
  buckets: Array<{ t: number; open: number; close: number; fills: number }>;
  unplaced: { count: number; capped: boolean };
  truncated: boolean;
}

function makeHarness() {
  const h: SqliteD1 = createSqliteD1(ALL_MIGRATIONS);
  // Every batch the route sends, so a test can pin that its reads share one.
  const batches: unknown[][] = [];
  const db = {
    prepare: (sql: string) => h.d1.prepare(sql),
    batch: (stmts: unknown[]) => {
      batches.push(stmts);
      return h.d1.batch(stmts as Parameters<typeof h.d1.batch>[0]);
    },
  };
  const env = { DB: db, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  const insert = h.db.prepare(
    `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
       principal, collateral_amount, asset_type, collateral_asset_type,
       lending_asset, collateral_asset, duration_days, token_id,
       collateral_token_id, lender_token_id, borrower_token_id,
       lender_current_owner, borrower_current_owner, interest_rate_bps,
       start_time, start_block, start_at, updated_at,
       init_rate_bps, init_duration_days, init_principal,
       init_terms_unbacked, init_principal_unbacked, init_lender, init_borrower)
     VALUES (?, ?, 1, 'active', '0xl', '0xb', '1000', '200', 0, 0, ?, ?,
       ?, '0', '0', '1', '2', '0xl', '0xb', ?, 0, 0, ?, 0,
       ?, ?, '1000', ?, 0, '0xl', '0xb')`,
  );
  // A seeded fill carries a BACKED initiation snapshot unless `termsUnbacked`
  // is set, in which case the candle route must count it and draw nothing.
  const seed = (loanId: number, startAt: number, rateBps: number, termsUnbacked = 0) =>
    insert.run(CHAIN_ID, loanId, LEND, COLL, DAYS, rateBps, startAt, rateBps, DAYS, termsUnbacked);
  const call = async (): Promise<CandlesBody> => {
    const res = await handleLoansRateCandles(
      new Request(
        `https://idx/loans/rate-candles?chainId=${CHAIN_ID}` +
          `&lendingAsset=${LEND}&collateralAsset=${COLL}&durationDays=${DAYS}` +
          `&interval=1h&range=all`,
      ),
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as CandlesBody;
  };
  return { ...h, env, seed, call, batches };
}

describe('GET /loans/rate-candles — scan cap (#1247 PAG-009)', () => {
  it('refuses the zero collateral address: a basket is no market (#4537)', async () => {
    const h = makeHarness();
    const res = await handleLoansRateCandles(
      new Request(
        `https://idx/loans/rate-candles?chainId=${CHAIN_ID}` +
          `&lendingAsset=${LEND}&collateralAsset=0x0000000000000000000000000000000000000000&durationDays=${DAYS}` +
          `&interval=1h&range=all`,
      ),
      h.env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'basket-not-a-market' });
  });

  it('keeps the newest fills, drops the partial boundary bucket, and flags truncation', async () => {
    const h = makeHarness();
    // CAP + 1 fills: loans 1–2 sit in the FIRST 1h bucket, the rest in
    // later buckets. The scan keeps the newest CAP rows, dropping only
    // loan 1 — which cuts MID-bucket: the oldest retained bucket holds
    // loan 2 but not loan 1, so its open/fills would lie. The route
    // must drop that boundary bucket entirely (Codex #1269 r3 P3).
    h.db.exec('BEGIN');
    h.seed(1, 1_000, 111);
    h.seed(2, 1_001, 222);
    for (let i = 3; i <= CAP + 1; i++) h.seed(i, 3_600 + i, 500);
    h.db.exec('COMMIT');
    const body = await h.call();
    expect(body.truncated).toBe(true);
    // Bucket t=0 (the cut-through boundary) is GONE, not partial.
    expect(body.buckets[0].t).toBe(3_600);
    const totalFills = body.buckets.reduce((n, b) => n + b.fills, 0);
    expect(totalFills).toBe(CAP - 1); // CAP kept minus the boundary bucket's lone fill
    // Buckets stay ascending by t (the fold's output contract).
    const ts = body.buckets.map((b) => b.t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
  });

  it('a single-bucket truncated series keeps its (partial) candle instead of blanking (Codex r4)', async () => {
    // CAP+1 fills inside ONE 1h bucket: dropping the boundary bucket
    // here would return `buckets: []` and the chart would claim "no
    // fills in range" about the market's busiest hour. The partial
    // candle stays, disclosed by `truncated`.
    const h = makeHarness();
    h.db.exec('BEGIN');
    for (let i = 1; i <= CAP + 1; i++) h.seed(i, 1_000 + (i % 2_000), 500);
    h.db.exec('COMMIT');
    const body = await h.call();
    expect(body.truncated).toBe(true);
    expect(body.buckets).toHaveLength(1);
    expect(body.buckets[0].fills).toBe(CAP); // newest CAP kept, one dropped
  });

  it('reports truncated: false and untouched ascending buckets under the cap', async () => {
    const h = makeHarness();
    h.seed(1, 0, 400);
    h.seed(2, 7_200, 600); // separate 1h bucket
    const body = await h.call();
    expect(body.truncated).toBe(false);
    expect(body.buckets.map((b) => [b.t, b.open])).toEqual([
      [0, 400],
      [7_200, 600],
    ]);
  });

  it('places only confirmed fills and counts the rest pair-wide as unplaced (#1142)', async () => {
    const h = makeHarness();
    h.seed(1, 0, 400);
    h.seed(2, 100, 9_999, 1); // same pair and tenor, agreed terms NOT confirmed
    h.seed(3, 7_200, 9_999, 1);
    const body = await h.call();
    expect(body.truncated).toBe(false);
    expect(body.buckets.map((b) => [b.t, b.open, b.close, b.fills])).toEqual([[0, 400, 400, 1]]);
    expect(body.unplaced).toEqual({ count: 2, capped: false });
  });

  it('files a fill by its agreed tenor, never the live one, and counts an unconfirmed loan whatever tenor it names', async () => {
    const h = makeHarness();
    h.seed(1, 0, 400);
    // Agreed at another tenor: not this market's fill, and not unplaced.
    h.db
      .prepare('UPDATE loans SET init_duration_days = ? WHERE loan_id = 1')
      .run(DAYS + 30);
    h.seed(2, 10, 500, 1);
    h.db
      .prepare('UPDATE loans SET init_duration_days = ? WHERE loan_id = 2')
      .run(DAYS + 30);
    const body = await h.call();
    expect(body.buckets).toEqual([]);
    expect(body.unplaced).toEqual({ count: 1, capped: false });
  });

  it('reads the candles through the eligible-loans index, so left-out loans are never walked (#3888)', () => {
    const h = makeHarness();
    const plan = h.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT loan_id, start_at FROM loans l
          WHERE chain_id = ? AND lending_asset = ? AND collateral_asset = ?
            AND ${PLACED_IN_TENOR_SQL} AND is_sale_vehicle = 0
            AND asset_type = 0 AND collateral_asset_type = 0 AND start_at >= ?
            AND ${ratesEligibleSql('l')}
          ORDER BY start_at DESC, loan_id DESC LIMIT ?`,
      )
      .all(CHAIN_ID, LEND, COLL, DAYS, 0, 10) as Array<{ detail: string }>;
    expect(plan.map((r) => r.detail).join(' | ')).toContain('idx_loans_rates_eligible_tenor_start_at');
  });

  it('counts the left-out loans through their own partial index (#3879)', () => {
    const h = makeHarness();
    const plan = h.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM (
           SELECT 1 FROM loans l
            WHERE chain_id = ? AND lending_asset = ? AND collateral_asset = ?
              AND ${PLACED_IN_TENOR_SQL} AND is_sale_vehicle = 0
              AND asset_type = 0 AND collateral_asset_type = 0 AND start_at >= ?
              AND ${leftOutOfRatesSql('l')}
            LIMIT ?)`,
      )
      .all(CHAIN_ID, LEND, COLL, DAYS, 0, 10) as Array<{ detail: string }>;
    expect(plan.map((r) => r.detail).join(' | ')).toContain('idx_loans_rates_left_out_tenor_start_at');
  });

  it('fills unknown opening parties from the ledger, once, and never changes known ones (#3879)', async () => {
    const h = makeHarness();
    const A = '0x1111111111111111111111111111111111111111';
    const B = '0x2222222222222222222222222222222222222222';
    const ledger = h.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, args_json, block_at)
       VALUES (?, ?, 0, ?, 'LoanInitiated', ?, ?, 0)`,
    );
    const unknown = h.db.prepare('UPDATE loans SET init_lender = NULL, init_borrower = NULL WHERE loan_id = ?');
    // Loan 1: written by an older Worker, parties unknown, ledger names A to A.
    h.seed(1, 0, 400);
    unknown.run(1);
    ledger.run(CHAIN_ID, 1, '0x' + '01'.repeat(32), 1, JSON.stringify({ loanId: '1', lender: A.toUpperCase().replace('0X', '0x'), borrower: A }));
    // Loan 2: parties known (A to B); a ledger row naming others must not move them.
    h.seed(2, 10, 500);
    h.db.prepare('UPDATE loans SET init_lender = ?, init_borrower = ? WHERE loan_id = 2').run(A, B);
    ledger.run(CHAIN_ID, 2, '0x' + '02'.repeat(32), 2, JSON.stringify({ loanId: '2', lender: B, borrower: B }));
    // Loan 3: no ledger record; stays unknown.
    h.seed(3, 20, 600);
    unknown.run(3);
    expect(await repairOpeningParties({ DB: h.d1 } as unknown as Env, CHAIN_ID)).toBe(1);
    const rows = h.db
      .prepare('SELECT loan_id, init_lender, init_borrower FROM loans ORDER BY loan_id')
      .all() as Array<{ loan_id: number; init_lender: string | null; init_borrower: string | null }>;
    expect(rows).toEqual([
      { loan_id: 1, init_lender: A, init_borrower: A },
      { loan_id: 2, init_lender: A, init_borrower: B },
      { loan_id: 3, init_lender: null, init_borrower: null },
    ]);
    expect(await repairOpeningParties({ DB: h.d1 } as unknown as Env, CHAIN_ID)).toBe(0);
  });

  it('range-scans the placed fills through the placement index', () => {
    const h = makeHarness();
    const plan = h.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT loan_id FROM loans
         WHERE chain_id = ? AND lending_asset = ? AND collateral_asset = ?
           AND ${PLACED_IN_TENOR_SQL} AND is_sale_vehicle = 0
           AND asset_type = 0 AND collateral_asset_type = 0 AND start_at >= ?
         ORDER BY start_at DESC, loan_id DESC LIMIT ?`,
      )
      .all(CHAIN_ID, LEND, COLL, DAYS, 0, 10) as Array<{ detail: string }>;
    expect(plan.map((r) => r.detail).join(' | ')).toContain('idx_loans_placed_tenor_start_at');
  });

  it('reads the candles and both counts in one batch, so all describe one snapshot', async () => {
    const h = makeHarness();
    h.seed(1, 0, 400);
    h.seed(2, 100, 500, 1);
    await h.call();
    expect(h.batches).toHaveLength(1);
    // Candles, the unplaced count, the one-address count (#3879).
    expect(h.batches[0]).toHaveLength(3);
  });

  it('leaves one-address loans and loans with unknown opening parties out of the candles, and counts each (#3879)', async () => {
    const h = makeHarness();
    const opened = h.db.prepare(
      'UPDATE loans SET init_lender = ?, init_borrower = ?, lender = ?, borrower = ? WHERE loan_id = ?',
    );
    const A = '0x1111111111111111111111111111111111111111';
    const B = '0x2222222222222222222222222222222222222222';
    h.seed(1, 0, 400); // A to B
    opened.run(A, B, A, B, 1);
    h.seed(2, 10, 9_000); // A to A: a rate nobody else agreed to
    opened.run(A, A, A, A, 2);
    // Opened A to B; B later bought the lender side. Stays in.
    h.seed(3, 20, 500);
    opened.run(A, B, B, B, 3);
    // Opened A to A; A later sold the lender side. Stays out.
    h.seed(4, 30, 9_500);
    opened.run(A, A, B, A, 4);
    // Opening parties unknown: never assumed to be two parties. Stays out.
    h.seed(5, 40, 9_900);
    opened.run(null, null, A, B, 5);
    const body = (await h.call()) as CandlesBody & {
      oneAddress: number;
      openingPartiesUnknown: number;
      leftOutAtLeast: boolean;
      counting: { valueTotal: null; oneAddress: number; openingPartiesUnknown: number };
    };
    expect(body.buckets.map((b) => [b.open, b.close, b.fills])).toEqual([[400, 500, 2]]);
    expect(body.oneAddress).toBe(2);
    expect(body.openingPartiesUnknown).toBe(1);
    expect(body.leftOutAtLeast).toBe(false);
    expect(body.counting.valueTotal).toBeNull();
    expect(body.counting.oneAddress).toBe(2);
    expect(body.counting.openingPartiesUnknown).toBe(1);
  });

  it('stops counting at the cap and says "more than" past it', async () => {
    const h = makeHarness();
    h.db.exec('BEGIN');
    for (let i = 1; i <= UNPLACED_COUNT_CAP; i++) h.seed(i, i, 500, 1);
    h.db.exec('COMMIT');
    expect((await h.call()).unplaced).toEqual({ count: UNPLACED_COUNT_CAP, capped: false });
    h.seed(UNPLACED_COUNT_CAP + 1, 0, 500, 1);
    expect((await h.call()).unplaced).toEqual({ count: UNPLACED_COUNT_CAP, capped: true });
  });

  it('range-scans the unplaced count through its own partial index', () => {
    const h = makeHarness();
    // The statement's own SQL, captured rather than restated.
    let sql = '';
    let binds: unknown[] = [];
    const recorder = {
      prepare: (q: string) => {
        sql = q;
        return { bind: (...b: unknown[]) => ((binds = b), {}) };
      },
    } as unknown as D1Database;
    unplacedOnPairStatement(recorder, CHAIN_ID, LEND, COLL, 0);
    const plan = h.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as Array<{
      detail: string;
    }>;
    expect(plan.map((r) => r.detail).join(' | ')).toContain('idx_loans_unplaced_start_at');
  });
});
