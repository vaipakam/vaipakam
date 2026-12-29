/**
 * An offer nobody can take is in no book and sets no best rate.
 *
 * The contract refuses a loan whose interest schedule's interval is not
 * shorter than its term, at every fill (`LibCadenceAdmission`). A request due
 * by a date loses a day of term each day, so a monthly one stops being
 * takeable one second after 31 whole days are left, with no event. These
 * cases run the real reads on the real migrated schema at that second.
 *
 * They also cover the two upgrade gaps around the signed book: a malformed
 * row must not stop the upgrade, and an order the release being replaced
 * writes after the migrations is read by nothing.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CADENCE_INTERVAL_DAYS, cadenceMinTermDays } from '@vaipakam/lib/cadenceTerm';
import { minTermFromDetail, sweepMarketSummaries } from '../src/chainIndexer';
import type { Env } from '../src/env';
import { refreshMarketPairSummaries, refreshMarketSummaries } from '../src/marketSummary';
import { nearestOpposite } from '../src/nearestOpposite';
import { handleOffersActive } from '../src/offerRoutes';
import { handleSignedOffersGet } from '../src/signedOfferRoutes';
import { createSqliteD1 } from './helpers/sqliteD1';

const DIR = new URL('../migrations/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const sql = (f: string) => readFileSync(new URL(f, DIR), 'utf8');
const CHAIN = 84532;
const LEND = '0x' + 'aa'.repeat(20);
const COLL = '0x' + 'bb'.repeat(20);
const MAKER = '0x' + '11'.repeat(20);
const DAY = 86_400;
/** The last second at which 31 whole days are left. */
const EDGE = 1_800_000_000;
const DUE = EDGE + 31 * DAY;

type H = ReturnType<typeof createSqliteD1>;
const fresh = () => createSqliteD1(files.map(sql));
const env = (h: H) => ({ DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' }) as unknown as Env;

/** `minTerm` undefined writes the row as the release being replaced does,
 *  which does not name the column. */
function signed(h: H, hash: string, o: { rate?: number; dueBy?: number; minTerm?: number; json?: string } = {}) {
  const row: Record<string, string | number> = {
    chain_id: CHAIN, order_hash: hash, signer: MAKER, signature: '0x',
    order_json: o.json ?? JSON.stringify({ collateralAssetIlliquid: false, dueBy: String(o.dueBy ?? DUE), periodicInterestCadence: '1' }),
    offer_type: 1, lending_asset: LEND, collateral_asset: COLL, duration_days: 0,
    asset_type: 0, collateral_asset_type: 0, interest_rate_bps: 0, interest_rate_bps_max: o.rate ?? 500,
    amount: '1', amount_max: '1', collateral_amount: '1', collateral_amount_max: '1',
    fill_mode: 0, expires_at: 0, deadline: 0, nonce: hash, status: 'active', filled_amount: '0',
    created_at: 1, updated_at: 1,
    ...(o.minTerm === undefined ? {} : { min_term_days: o.minTerm }),
  };
  insert(h, 'signed_offers', row);
}
function posted(h: H, id: number, o: Record<string, string | number | null> = {}) {
  insert(h, 'offers', {
    chain_id: CHAIN, offer_id: id, status: 'active', creator: MAKER, offer_type: 1,
    asset_type: 0, collateral_asset_type: 0, lending_asset: LEND, collateral_asset: COLL,
    amount: '1', interest_rate_bps: 0, interest_rate_bps_max: 600, collateral_amount: '1',
    duration_days: 60, first_seen_block: 1, first_seen_at: 1, updated_at: 1, due_by: DUE, min_term_days: 31,
    ...o,
  });
}
function insert(h: H, table: string, row: Record<string, string | number | null>) {
  const cols = Object.keys(row);
  h.db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]!));
}

const at = (sec: number) => vi.spyOn(Date, 'now').mockReturnValue(sec * 1000);
async function book(h: H, days: number, extra = ''): Promise<string[]> {
  const res = await handleSignedOffersGet(
    new Request(`http://x/signed-offers?chainId=${CHAIN}&lendingAsset=${LEND}&collateralAsset=${COLL}&durationDays=${days}${extra}`),
    env(h),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { offers: { orderHash: string }[] }).offers.map((o) => o.orderHash);
}
const summary = (h: H) =>
  h.db.prepare('SELECT duration_days AS days, best_bid_bps AS bid, total FROM market_summary ORDER BY duration_days').all();

afterEach(() => vi.restoreAllMocks());

describe('the shortest term an interest schedule admits', () => {
  it('is one day past the contract’s own interval', () => {
    const src = readFileSync(new URL('../../../contracts/src/libraries/LibVaipakam.sol', import.meta.url), 'utf8');
    const onChain = ['MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL'].map((n) =>
      Number(new RegExp(`PERIODIC_INTERVAL_${n}_DAYS = (\\d+);`).exec(src)![1]),
    );
    expect(CADENCE_INTERVAL_DAYS).toEqual([0, ...onChain]);
    expect([0, 1, 2, 3, 4].map(cadenceMinTermDays)).toEqual([1, ...onChain.map((d) => d + 1)]);
  });

  it('is unknown, never a figure, for a schedule this build does not know or did not read', () => {
    expect(cadenceMinTermDays(9)).toBeNull();
    expect(minTermFromDetail(undefined)).toBeNull();
    expect(minTermFromDetail(0)).toBe(1);
  });
});

describe('a dated order past its interest schedule', () => {
  it('leaves the shared book at the second it stops being takeable; its maker still sees it', async () => {
    const h = fresh();
    signed(h, 'monthly', { minTerm: 31 });
    signed(h, 'no-schedule', { minTerm: 1, rate: 400 });
    at(EDGE);
    expect(await book(h, 31)).toEqual(['monthly', 'no-schedule']);
    at(EDGE + 1);
    expect(await book(h, 31)).toEqual([]);
    expect(await book(h, 30)).toEqual(['no-schedule']);
    expect(await book(h, 30, `&signer=${MAKER}`)).toEqual(['monthly', 'no-schedule']);
  });

  it('sets no best bid from that second, by the sweep alone and by a pair refresh', async () => {
    const h = fresh();
    signed(h, 'monthly', { minTerm: 31 });
    signed(h, 'no-schedule', { minTerm: 1, rate: 400 });
    const db = h.d1 as D1Database;
    await refreshMarketSummaries(db, CHAIN, 0, EDGE, 0, 0);
    expect(summary(h)).toEqual([{ days: 31, bid: 500, total: 2 }]);
    // Nothing is written: the clock alone moves one second.
    await refreshMarketSummaries(db, CHAIN, EDGE, EDGE + 1, 0, 0);
    expect(summary(h)).toEqual([{ days: 30, bid: 400, total: 1 }]);
    await refreshMarketPairSummaries(db, CHAIN, { lendingAsset: LEND, collateralAsset: COLL }, EDGE + 1);
    expect(summary(h)).toEqual([{ days: 30, bid: 400, total: 1 }]);
  });

  it('holds for a request posted on chain too, in the summary, the open list and the nearest offers', async () => {
    const h = fresh();
    posted(h, 1);
    // Not read yet: only the term rule applies, as before.
    posted(h, 2, { min_term_days: null, interest_rate_bps_max: 300 });
    // Names a term, so it was admitted with its schedule when posted.
    posted(h, 3, { due_by: 0, duration_days: 30, interest_rate_bps_max: 200 });
    const active = async (q: string) => {
      const res = await handleOffersActive(new Request(`http://x/offers/active?chainId=${CHAIN}${q}`), env(h));
      return ((await res.json()) as { offers: { offerId: number }[] }).offers.map((o) => o.offerId);
    };
    const near = async () => {
      const r = await nearestOpposite(env(h), {
        chainId: CHAIN, side: 1, lendingAsset: LEND, collateralAsset: COLL, exclude: '0x0',
        rateMin: 100, rateMax: 100, durationDays: 30, term: 'distance', now: Math.floor(Date.now() / 1000), limit: 9,
      });
      return [r.rows.map((x) => x.offer_id).sort(), r.count];
    };
    at(EDGE);
    expect(await active('&excludeExpired=1')).toEqual([3, 2, 1]);
    expect(await near()).toEqual([[1, 2, 3], 3]);
    at(EDGE + 1);
    expect(await active('&excludeExpired=1')).toEqual([3, 2]);
    expect(await active('')).toEqual([3, 2, 1]);
    expect(await near()).toEqual([[2, 3], 2]);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN, 0, EDGE + 1, 0, 0);
    expect(summary(h)).toEqual([{ days: 30, bid: 300, total: 2 }]);
  });
});

describe('upgrading a database that holds signed orders', () => {
  const CURRENT = {
    dueBy: '0', takerRoot: '0x' + '00'.repeat(32), listOpenAt: '0', openToAllAt: '0',
    minLiquidationLtvBps: 0, maxLiqDiscountBps: 0, periodicInterestCadence: '2',
    settingsVersion: '0', collateralAssetIlliquid: false,
  };

  it('runs from 0160 to the end past a malformed row, and gives each kept order its figure', () => {
    const h = createSqliteD1(files.filter((f) => f <= '0160_keeper_step_reason.sql').map(sql));
    signed(h, 'not-json', { json: 'not-json' });
    signed(h, 'old', { json: '{"coSigner":"0x0"}' });
    signed(h, 'current', { json: JSON.stringify(CURRENT) });
    signed(h, 'named', { json: JSON.stringify({ ...CURRENT, allowedTaker: MAKER }) });
    for (const f of files.filter((x) => x > '0160_keeper_step_reason.sql')) h.db.exec(sql(f));
    expect(h.db.prepare('SELECT order_hash, public_from, min_term_days FROM signed_offers ORDER BY order_hash').all()).toEqual([
      { order_hash: 'current', public_from: 0, min_term_days: 91 },
      { order_hash: 'named', public_from: null, min_term_days: 91 },
    ]);
  });

  it('reads nothing the release being replaced writes after the migrations', async () => {
    const h = fresh();
    signed(h, 'old-writer', { json: '{"coSigner":"0x0"}' });
    h.db.prepare('UPDATE signed_offers SET duration_days = 30').run();
    at(EDGE);
    expect(await book(h, 30)).toEqual([]);
    expect(await book(h, 30, `&signer=${MAKER}`)).toEqual([]);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN, 0, EDGE, 0, 0);
    expect(summary(h)).toEqual([]);
  });

  it('recounts every pair on its first sweep, so a figure the replaced release counted does not stand', async () => {
    const h = fresh();
    signed(h, 'old-writer', { json: '{"coSigner":"0x0"}' });
    h.db.prepare('UPDATE signed_offers SET duration_days = 30').run();
    // What the replaced release left: its own count, and a watermark far past
    // the order. The order has no expiry, so no window would name its pair.
    insert(h, 'market_summary', {
      chain_id: CHAIN, lending_asset: LEND, collateral_asset: COLL, duration_days: 30,
      lender_offers: 0, borrower_offers: 1, best_bid_bps: 500, total: 1, updated_at: 5000,
    });
    insert(h, 'indexer_cursor', { chain_id: CHAIN, kind: 'market_summary_sweep', last_block: 5000, updated_at: 5000 });
    expect(summary(h)).toHaveLength(1);
    await sweepMarketSummaries(env(h), CHAIN, 6000);
    expect(summary(h)).toEqual([]);
  });
});
