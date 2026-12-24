/**
 * #4944 r6 — every public read, answered by this build on the schema of the
 * release before it and on each step from there to today's.
 *
 * The schedule is gated on the whole schema (`schemaGate.ts`); HTTP is not. A
 * publish that runs ahead of its migrations must therefore cost only the reads
 * that need the new columns. Those are named in {@link NEEDS}, each with the
 * migration it waits for; they answer an error and no figure. Any other read
 * that fails on an earlier step is a read lost to a table it doesn't need.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';
import worker from '../src/index';
import type { Env } from '../src/env';

const DIR = new URL('../migrations/', import.meta.url);
const FILES = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
/** What the live database holds before this release (58e372f92c). The keeper's
 *  0159 and 0160 shipped ahead of the batch's own files. */
const BEFORE = FILES.filter((f) => f < '0152' || f.startsWith('0159') || f.startsWith('0160'));
const ADDED = FILES.filter((f) => !BEFORE.includes(f));

const CHAIN = 84532;
const WALLET = `0x${'11'.repeat(20)}`;
const LEND = `0x${'c1'.repeat(20)}`;
const COLL = `0x${'e1'.repeat(20)}`;
const HASH = `0x${'ab'.repeat(32)}`;
const PAIR = `lendingAsset=${LEND}&collateralAsset=${COLL}`;
const PERIOD = 'from=1760000000&to=1766000000';

const READS = [
  '/health/ingest',
  `/assets/rankings?chainId=${CHAIN}`,
  `/config/${CHAIN}`,
  `/metrics/recycling?chainId=${CHAIN}`,
  `/metrics/loop-closure?chainId=${CHAIN}`,
  `/offers/stats?chainId=${CHAIN}`,
  `/offers/active?chainId=${CHAIN}`,
  `/offers/active?chainId=${CHAIN}&${PAIR}&durationDays=30`,
  `/offers/markets?chainId=${CHAIN}`,
  `/offers/recent?chainId=${CHAIN}`,
  `/offers/by-creator/${WALLET}?chainId=${CHAIN}`,
  `/offers/by-current-holder/${WALLET}?chainId=${CHAIN}`,
  `/offers/1?chainId=${CHAIN}`,
  `/offers/1/nearest?chainId=${CHAIN}`,
  `/signed-offers?chainId=${CHAIN}&${PAIR}&durationDays=30`,
  `/signed-offers/status?chainId=${CHAIN}&orderHash=${HASH}`,
  `/loans/active?chainId=${CHAIN}`,
  `/loans/recent?chainId=${CHAIN}`,
  `/loans/stats?chainId=${CHAIN}`,
  `/loans/timeseries?chainId=${CHAIN}`,
  `/loans/rate-candles?chainId=${CHAIN}&${PAIR}&durationDays=30`,
  `/loans/by-participant?chainId=${CHAIN}&wallet=${WALLET}`,
  `/loans/by-lender/${WALLET}?chainId=${CHAIN}`,
  `/loans/by-borrower/${WALLET}?chainId=${CHAIN}`,
  `/loans/by-current-holder/${WALLET}?chainId=${CHAIN}`,
  `/loans/1?chainId=${CHAIN}`,
  `/offers/kept-amounts/${WALLET}?chainId=${CHAIN}`,
  `/rates/curve?chainId=${CHAIN}&asset=${LEND}`,
  `/lenders/auto-lend-share?chainId=${CHAIN}&lendingAsset=${LEND}`,
  `/loans/slot-history?chainId=${CHAIN}&owner=${WALLET}&${PAIR}&slot=0`,
  `/lenders/wait?chainId=${CHAIN}&${PAIR}`,
  `/market/lend-book?chainId=${CHAIN}&${PAIR}`,
  `/market/asset-depth?chainId=${CHAIN}&${PAIR}`,
  `/repayment-record/${WALLET}?chainId=${CHAIN}`,
  `/statements/${WALLET}?chainId=${CHAIN}&${PERIOD}`,
  `/statements/${WALLET}/lender-share?chainId=${CHAIN}&${PERIOD}`,
  `/activity?chainId=${CHAIN}`,
  `/claim-candidates/${WALLET}?chainId=${CHAIN}`,
  `/claimables/${WALLET}?chainId=${CHAIN}`,
  `/notifications/${WALLET}?chainId=${CHAIN}`,
] as const;

/** The reads whose own figure is over a new column, and the migration that
 *  brings it. */
const NEEDS: Partial<Record<(typeof READS)[number], string>> = {
  [`/offers/active?chainId=${CHAIN}&${PAIR}&durationDays=30`]: '0163',
  [`/offers/1/nearest?chainId=${CHAIN}`]: '0165',
  [`/signed-offers?chainId=${CHAIN}&${PAIR}&durationDays=30`]: '0165',
  [`/signed-offers/status?chainId=${CHAIN}&orderHash=${HASH}`]: '0165',
  [`/lenders/wait?chainId=${CHAIN}&${PAIR}`]: '0162',
  [`/market/lend-book?chainId=${CHAIN}&${PAIR}`]: '0165',
  [`/market/asset-depth?chainId=${CHAIN}&${PAIR}`]: '0165',
  [`/statements/${WALLET}/lender-share?chainId=${CHAIN}&${PERIOD}`]: '0165',
  [`/offers/kept-amounts/${WALLET}?chainId=${CHAIN}`]: '0169',
};

const OPEN = { limit: async () => ({ success: true }) };

async function answersOn(applied: readonly string[]) {
  const h = createSqliteD1(applied.map((f) => readFileSync(new URL(f, DIR), 'utf8')));
  const now = Math.floor(Date.now() / 1000);
  h.db
    .prepare(
      `INSERT INTO offers (chain_id, offer_id, creator, offer_type, lending_asset, collateral_asset,
         asset_type, collateral_asset_type, amount, interest_rate_bps, collateral_amount, duration_days,
         first_seen_block, first_seen_at, updated_at, created_at, status)
       VALUES (?, 1, ?, 1, ?, ?, 0, 0, '1000', 500, '2000', 30, 5, ?, ?, ?, 'active')`,
    )
    .run(CHAIN, WALLET, LEND, COLL, now, now, now);
  h.db
    .prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal,
         collateral_amount, lending_asset, collateral_asset, duration_days, start_block, start_at,
         updated_at, init_lender, init_borrower, lender_current_owner, borrower_current_owner)
       VALUES (?, 1, 1, 'active', ?, ?, '1000', '2000', ?, ?, 30, 5, ?, ?, ?, ?, ?, ?)`,
    )
    .run(CHAIN, WALLET, WALLET, LEND, COLL, now, now, WALLET, WALLET, WALLET, WALLET);
  h.db
    .prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
       VALUES (?, 5, 0, ?, 'LenderIntentSet', ?, ?)`,
    )
    .run(
      CHAIN,
      HASH,
      JSON.stringify({ owner: WALLET, lendingAsset: LEND, collateralAsset: COLL, slot: 0, maxExposure: '1000',
        minRateBps: 500, maxInitLtvBps: 7000, maxDurationDays: 60, minFillAmount: '100', lendUntil: 0 }),
      now - 1, // the index vouches for what is before its own time
    );
  h.db
    .prepare(`INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, ?)`)
    .run(CHAIN, now, now);
  const held: Record<string, unknown> = { DB: h.d1, RPC_BASE_SEPOLIA: { get: async () => 'http://127.0.0.1:9' } };
  // Every rate limiter admits.
  const env = new Proxy(held, {
    get: (t, k) => (k in t ? t[k as string] : String(k).endsWith('RATELIMIT') ? OPEN : undefined),
  }) as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const out = new Map<string, { status: number; body: Record<string, unknown> }>();
  for (const path of READS) {
    const res = await worker.fetch!(new Request(`https://x${path}`) as never, env, ctx);
    out.set(path, { status: res.status, body: (await res.json()) as Record<string, unknown> });
  }
  return out;
}

describe('public reads on an earlier schema', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('loses only the reads that need what is missing, at every step', async () => {
    const today = await answersOn(FILES);
    // A 400 would mean the path here is wrong and the read was never made.
    for (const [path, a] of today) expect([200, 503], `${path} ${JSON.stringify(a.body)}`).toContain(a.status);
    for (let i = 0; i < ADDED.length; i++) {
      const step = await answersOn([...BEFORE, ...ADDED.slice(0, i)]);
      for (const path of READS) {
        const needs = NEEDS[path];
        const missing = needs !== undefined && ADDED.slice(i).some((f) => f.startsWith(needs));
        const a = step.get(path)!;
        const at = `${path} before ${ADDED[i]}: ${JSON.stringify(a.body).slice(0, 200)}`;
        if (missing) {
          expect(a.status, at).toBe(500);
          expect(Object.keys(a.body), at).toEqual(['error']);
        } else {
          expect(a.status, at).toBe(today.get(path)!.status);
        }
      }
    }
  }, 60_000);

  it("states the chain's replay state on every answer that reads one chain's records (#3733)", async () => {
    // These answer for no one chain, state the replay under their own key, or
    // (the config) serve one whole read of the chain rather than built-up rows.
    const OUTSIDE = ['/health/ingest', '/assets/rankings', '/config/'];
    const now = await answersOn(FILES);
    for (const [path, a] of now) {
      if (a.status !== 200) continue;
      if (OUTSIDE.some((p) => path.startsWith(p))) expect(a.body, path).not.toHaveProperty('ingest');
      // No deployment is recorded here, so the state is unknown, never "not replaying".
      else expect(a.body.ingest, path).toMatchObject({ chainId: CHAIN, replaying: null, lagBlocks: null });
    }
    // Before the columns exist the reads still answer, and say the same.
    const path = `/offers/active?chainId=${CHAIN}`;
    expect((await answersOn(BEFORE)).get(path)!.body.ingest).toMatchObject({ chainId: CHAIN, replaying: null });
  }, 60_000);

  it('serves a loan before the grace-sale tables, with the sale order not known', async () => {
    const path = `/loans/1?chainId=${CHAIN}`;
    const before = (await answersOn(BEFORE)).get(path)!;
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ loanId: 1 });
    expect(before.body).not.toHaveProperty('graceSale');
    // With the tables there and no order, it says so.
    expect((await answersOn(FILES)).get(path)!.body.graceSale).toBeNull();
  }, 60_000);
});
