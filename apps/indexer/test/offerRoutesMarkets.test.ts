/**
 * GET /offers/markets — signed-book union (Codex #1145 round-4 P2).
 *
 * Market discovery must include markets whose ONLY liquidity is gasless
 * signed orders: the desk fetches the signed book only AFTER a market is
 * selected, so a market absent from /offers/markets is unreachable and
 * its signed depth undiscoverable. The handler UNIONs active, unexpired
 * `signed_offers` rows (the same freshness predicate GET /signed-offers
 * applies) into the on-chain `offers` aggregate; a market present in
 * both sources merges — counts sum, best rates MIN/MAX across both.
 *
 * The behaviour under test IS the SQL (UNION ALL + re-aggregate), so
 * these run against a real in-memory SQLite database: the REAL migration
 * 0033 DDL for `signed_offers`, plus a minimal projection of the
 * `offers` columns the markets query touches (the full table accretes
 * across many migrations; only the queried columns matter here).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handleOffersMarkets } from '../src/offerRoutes';
import {
  refreshMarketSummaries,
  refreshMarketPairSummaries,
  seedMarketSweepCursorIfAbsent,
  MARKET_SWEEP_CURSOR_KIND,
} from '../src/marketSummary';
import type { Env } from '../src/env';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

// With 0089's reorg-rebuild column, which the book's readers filter on (#3411).
const MIGRATION_0033 =
  readFileSync(new URL('../migrations/0033_signed_offer_book.sql', import.meta.url), 'utf8') +
  '\n' +
  readFileSync(new URL('../migrations/0089_signed_offer_replay_pending.sql', import.meta.url), 'utf8') +
  '\n' +
  // #4810: when each order joins the public book (needs 0033's order_json).
  readFileSync(new URL('../migrations/0161_signed_offer_public_from.sql', import.meta.url), 'utf8') +
  '\n' +
  readFileSync(new URL('../migrations/0165_offer_min_term.sql', import.meta.url), 'utf8');
// #1270 — the market_summary table + backfill the route now reads.
const MIGRATION_0037 = readFileSync(
  new URL('../migrations/0037_market_summary.sql', import.meta.url),
  'utf8',
);

/** Minimal `offers` projection — exactly the columns the market
 *  aggregate reads (scoping predicates + per-side count/rate
 *  aggregates), plus `updated_at` for the #1270 touched-set sweep. */
const OFFERS_DDL = `
CREATE TABLE offers (
  chain_id              INTEGER NOT NULL,
  offer_id              INTEGER NOT NULL,
  status                TEXT    NOT NULL,
  offer_type            INTEGER NOT NULL,
  lending_asset         TEXT    NOT NULL,
  collateral_asset      TEXT    NOT NULL,
  duration_days         INTEGER NOT NULL,
  asset_type            INTEGER NOT NULL DEFAULT 0,
  collateral_asset_type INTEGER NOT NULL DEFAULT 0,
  interest_rate_bps     INTEGER NOT NULL,
  interest_rate_bps_max INTEGER NOT NULL,
  expires_at            INTEGER NOT NULL DEFAULT 0,
  is_stub               INTEGER NOT NULL DEFAULT 0,
  is_sale_vehicle       INTEGER NOT NULL DEFAULT 0,
  is_offset_vehicle     INTEGER NOT NULL DEFAULT 0,
  takeover_loan_id      INTEGER NOT NULL DEFAULT 0,
  updated_at            INTEGER NOT NULL DEFAULT 0,
  due_by                INTEGER,
  PRIMARY KEY (chain_id, offer_id)
);`;

/** Minimal `indexer_cursor` (migration 0004) — 0037's watermark-seed
 *  INSERT references it; the markets tests never seed a diamond
 *  cursor, so the seed's UNION leg over it is simply empty here. */
const INDEXER_CURSOR_DDL = `
CREATE TABLE indexer_cursor (
  chain_id   INTEGER NOT NULL,
  kind       TEXT    NOT NULL,
  last_block INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, kind)
);`;

const CHAIN_ID = 84532;
const L1 = '0x1111111111111111111111111111111111111111';
const L2 = '0x2222222222222222222222222222222222222222';
const C1 = '0xcccccccccccccccccccccccccccccccccccccccc';

let nextOfferId = 1;

function insertOffer(
  h: SqliteD1,
  o: {
    offerType: 0 | 1;
    lendingAsset: string;
    durationDays: number;
    rateBps: number;
    rateBpsMax?: number;
    collateralAsset?: string;
  },
): void {
  h.db
    .prepare(
      `INSERT INTO offers
         (chain_id, offer_id, status, offer_type, lending_asset,
          collateral_asset, duration_days, interest_rate_bps,
          interest_rate_bps_max)
       VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      CHAIN_ID,
      nextOfferId++,
      o.offerType,
      o.lendingAsset,
      o.collateralAsset ?? C1,
      o.durationDays,
      o.rateBps,
      o.rateBpsMax ?? o.rateBps,
    );
}

function insertSigned(
  h: SqliteD1,
  s: {
    orderHash: string;
    offerType: 0 | 1;
    lendingAsset: string;
    durationDays: number;
    rateBps: number;
    rateBpsMax?: number;
    chainId?: number;
    status?: string;
    expiresAt?: number;
    deadline?: number;
  },
): void {
  h.db
    .prepare(
      `INSERT INTO signed_offers
         (chain_id, order_hash, signer, order_json, signature,
          offer_type, lending_asset, collateral_asset, duration_days,
          asset_type, collateral_asset_type,
          interest_rate_bps, interest_rate_bps_max,
          amount, amount_max, collateral_amount, collateral_amount_max,
          fill_mode, expires_at, deadline, nonce,
          status, filled_amount, created_at, updated_at, min_term_days)
       VALUES (?, ?, '0xsigner', ?, '0xsig', ?, ?, ?, ?, 0, 0, ?, ?,
               '100', '100', '10', '10', 0, ?, ?, '1', ?, '0', 1000, 1000, 1)`,
    )
    .run(
      s.chainId ?? CHAIN_ID,
      s.orderHash,
      '{"creatorFull":false}',
      s.offerType,
      s.lendingAsset,
      C1,
      s.durationDays,
      s.rateBps,
      s.rateBpsMax ?? s.rateBps,
      s.expiresAt ?? 0,
      s.deadline ?? 0,
      s.status ?? 'active',
    );
}

interface MarketJson {
  lendingAsset: string;
  collateralAsset: string;
  durationDays: number;
  lenderOffers: number;
  borrowerOffers: number;
  bestAskBps: number | null;
  bestBidBps: number | null;
}

async function getMarketsBody(
  h: SqliteD1,
): Promise<{ markets: MarketJson[]; truncated: boolean }> {
  // #1270 — the route reads market_summary; run the scan-tail sweep
  // over everything seeded so far (since=0 catches every write) so
  // each test exercises the REAL maintenance path, not a hand-built
  // summary row.
  await refreshMarketSummaries(
    h.d1 as D1Database,
    CHAIN_ID,
    0,
    Math.floor(Date.now() / 1000),
    0,
    0,
  );
  const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  const res = await handleOffersMarkets(
    new Request(`http://indexer.test/offers/markets?chainId=${CHAIN_ID}`),
    env,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { markets: MarketJson[]; truncated: boolean };
}

async function getMarkets(h: SqliteD1): Promise<MarketJson[]> {
  return (await getMarketsBody(h)).markets;
}

function freshDb(): SqliteD1 {
  return createSqliteD1([
    OFFERS_DDL,
    INDEXER_CURSOR_DDL,
    MIGRATION_0033,
    MIGRATION_0037,
  ]);
}

describe('GET /offers/markets — signed-book union (Codex #1145 r4)', () => {
  it('a signed-only market appears in discovery (same response shape)', async () => {
    const h = freshDb();
    insertSigned(h, {
      orderHash: 'signed-1',
      offerType: 0,
      lendingAsset: L1,
      durationDays: 7,
      rateBps: 450,
    });
    // Same market on ANOTHER chain must not leak into this chain's list.
    insertSigned(h, {
      orderHash: 'signed-other-chain',
      offerType: 1,
      lendingAsset: L1,
      durationDays: 7,
      rateBps: 0,
      rateBpsMax: 999,
      chainId: 1,
    });
    const markets = await getMarkets(h);
    expect(markets).toEqual([
      {
        lendingAsset: L1,
        collateralAsset: C1,
        durationDays: 7,
        lenderOffers: 1,
        borrowerOffers: 0,
        bestAskBps: 450,
        bestBidBps: null,
      },
    ]);
  });

  it('a market present in both sources merges counts and best rates', async () => {
    const h = freshDb();
    // On-chain: 2 lender asks (500, 600) + 1 borrower bid (max 300).
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 600 });
    insertOffer(h, { offerType: 1, lendingAsset: L1, durationDays: 30, rateBps: 0, rateBpsMax: 300 });
    // Signed: 1 lender ask (450 — beats on-chain) + 2 borrower bids
    // (max 700 — beats on-chain — and 350).
    insertSigned(h, { orderHash: 's-ask', offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 450 });
    insertSigned(h, { orderHash: 's-bid-1', offerType: 1, lendingAsset: L1, durationDays: 30, rateBps: 0, rateBpsMax: 700 });
    insertSigned(h, { orderHash: 's-bid-2', offerType: 1, lendingAsset: L1, durationDays: 30, rateBps: 0, rateBpsMax: 350 });
    const markets = await getMarkets(h);
    expect(markets).toEqual([
      {
        lendingAsset: L1,
        collateralAsset: C1,
        durationDays: 30,
        lenderOffers: 3,
        borrowerOffers: 3,
        bestAskBps: 450,
        bestBidBps: 700,
      },
    ]);
  });

  it('unservable signed rows create no market (terminal / expired / lapsed deadline)', async () => {
    const h = freshDb();
    const now = Math.floor(Date.now() / 1000);
    insertSigned(h, { orderHash: 's-filled', offerType: 0, lendingAsset: L1, durationDays: 7, rateBps: 100, status: 'filled' });
    insertSigned(h, { orderHash: 's-expired', offerType: 0, lendingAsset: L1, durationDays: 7, rateBps: 100, expiresAt: now - 60 });
    insertSigned(h, { orderHash: 's-deadline', offerType: 0, lendingAsset: L1, durationDays: 7, rateBps: 100, deadline: now - 60 });
    expect(await getMarkets(h)).toEqual([]);
  });

  it('activity ordering reflects the merged totals across both sources', async () => {
    const h = freshDb();
    // Market A (L1, 30d): 1 on-chain offer only.
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    // Market B (L2, 7d): 3 signed rows — more total activity than A.
    insertSigned(h, { orderHash: 'b-1', offerType: 0, lendingAsset: L2, durationDays: 7, rateBps: 400 });
    insertSigned(h, { orderHash: 'b-2', offerType: 0, lendingAsset: L2, durationDays: 7, rateBps: 410 });
    insertSigned(h, { orderHash: 'b-3', offerType: 1, lendingAsset: L2, durationDays: 7, rateBps: 0, rateBpsMax: 350 });
    const markets = await getMarkets(h);
    expect(markets.map((m) => m.lendingAsset)).toEqual([L2, L1]);
    expect(markets[0]).toMatchObject({ lenderOffers: 2, borrowerOffers: 1 });
  });

  // #1247 PAG-010 — the distinct-market space is maker-spammable, so
  // discovery serves at most MARKETS_CAP (200) markets, DEEPEST first,
  // with `truncated` saying the tail was dropped.
  it('caps discovery at the 200 deepest markets and flags truncation', async () => {
    const h = freshDb();
    // 201 one-offer markets (distinct tenors) + one two-offer market
    // that MUST survive the cut regardless of how ties fall.
    for (let d = 1; d <= 201; d++) {
      insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: d, rateBps: 500 });
    }
    insertOffer(h, { offerType: 0, lendingAsset: L2, durationDays: 7, rateBps: 400 });
    insertOffer(h, { offerType: 1, lendingAsset: L2, durationDays: 7, rateBps: 0, rateBpsMax: 300 });
    const body = await getMarketsBody(h);
    expect(body.truncated).toBe(true);
    expect(body.markets).toHaveLength(200);
    // Deepest-first: the two-offer market heads the list.
    expect(body.markets[0]).toMatchObject({
      lendingAsset: L2,
      durationDays: 7,
      lenderOffers: 1,
      borrowerOffers: 1,
    });
  });

  it('reports truncated: false when discovery fits the cap', async () => {
    const h = freshDb();
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    const body = await getMarketsBody(h);
    expect(body.truncated).toBe(false);
    expect(body.markets).toHaveLength(1);
  });

  it('a basket offer (zero single collateral, #4537) is no pair and makes no market', async () => {
    const h = freshDb();
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    insertOffer(h, {
      offerType: 0,
      lendingAsset: L1,
      durationDays: 30,
      rateBps: 100,
      collateralAsset: '0x0000000000000000000000000000000000000000',
    });
    const markets = await getMarkets(h);
    expect(markets).toEqual([
      expect.objectContaining({ lendingAsset: L1, collateralAsset: C1, lenderOffers: 1, bestAskBps: 500 }),
    ]);
  });

  it('an on-chain-only market is untouched by the union (pre-#1145 shape preserved)', async () => {
    const h = freshDb();
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    insertOffer(h, { offerType: 1, lendingAsset: L1, durationDays: 30, rateBps: 0, rateBpsMax: 320 });
    const markets = await getMarkets(h);
    expect(markets).toEqual([
      {
        lendingAsset: L1,
        collateralAsset: C1,
        durationDays: 30,
        lenderOffers: 1,
        borrowerOffers: 1,
        bestAskBps: 500,
        bestBidBps: 320,
      },
    ]);
  });
});

// ── market_summary sweep semantics (#1270) ──
//
// The route above is a pure summary read; these pin the WRITE side:
// windowed touched-set detection (updated_at legs + the no-event
// time-expiry legs) and the emptied-market delete.

describe('refreshMarketSummaries — windowed sweep (#1270)', () => {
  const summaryRows = (h: SqliteD1) =>
    h.db
      .prepare(
        `SELECT lending_asset, total FROM market_summary
         WHERE chain_id = ${CHAIN_ID} ORDER BY lending_asset`,
      )
      .all() as Array<{ lending_asset: string; total: number }>;

  it('a market whose rows all cancelled is DELETED on its next touch', async () => {
    const h = freshDb();
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 0, 1_000, 0, 0);
    expect(summaryRows(h)).toEqual([{ lending_asset: L1, total: 1 }]);
    // Cancel stamps updated_at inside the NEXT sweep window; the
    // sweep must see the touch and remove the emptied row.
    h.db
      .prepare(`UPDATE offers SET status = 'cancelled', updated_at = 2000`)
      .run();
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 1_500, 2_500, 0, 0);
    expect(summaryRows(h)).toEqual([]);
  });

  it('a pure TIME expiry (no write at all) is caught by the expiry-window leg', async () => {
    const h = freshDb();
    // Signed row created at 1_000, expiring at 2_000 — never written
    // again. The first sweep (pre-expiry) creates the market; the
    // second sweep's window starts AFTER the row's updated_at, so
    // only the expiry leg can catch it.
    insertSigned(h, {
      orderHash: 'gtt-1',
      offerType: 0,
      lendingAsset: L1,
      durationDays: 7,
      rateBps: 450,
      expiresAt: 2_000,
    });
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 0, 1_500, 0, 0);
    expect(summaryRows(h)).toEqual([{ lending_asset: L1, total: 1 }]);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 1_500, 2_500, 0, 0);
    expect(summaryRows(h)).toEqual([]);
  });

  it('an order held for a named wallet or list joins its market only when the chain reaches its open time (#4810)', async () => {
    const h = freshDb();
    insertSigned(h, { orderHash: 'held', offerType: 0, lendingAsset: L1, durationDays: 7, rateBps: 450 });
    insertSigned(h, { orderHash: 'never', offerType: 0, lendingAsset: L2, durationDays: 7, rateBps: 450 });
    h.db.prepare(`UPDATE signed_offers SET public_from = 2000 WHERE order_hash = 'held'`).run();
    h.db.prepare(`UPDATE signed_offers SET public_from = NULL WHERE order_hash = 'never'`).run();
    const chainAt = (t: number) =>
      h.db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'ingested-before-time', ?, 0)
           ON CONFLICT (chain_id, kind) DO UPDATE SET last_block = excluded.last_block`,
        )
        .run(CHAIN_ID, t);
    chainAt(1_500);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 0, 1_500, 0, 1_500);
    expect(summaryRows(h)).toEqual([]);
    // The server's clock passes the open time, the chain's indexed time does
    // not: still held.
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 1_500, 2_500, 1_500, 1_500);
    expect(summaryRows(h)).toEqual([]);
    // The chain reaches it. No write after 1_000: only the opening leg can
    // catch the change.
    chainAt(2_000);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 2_500, 2_600, 1_500, 2_000);
    expect(summaryRows(h)).toEqual([{ lending_asset: L1, total: 1 }]);
  });

  it('refreshMarketPairSummaries (the signed-POST path) maintains exactly its own pair', async () => {
    const h = freshDb();
    insertSigned(h, { orderHash: 's-1', offerType: 0, lendingAsset: L1, durationDays: 7, rateBps: 450 });
    insertOffer(h, { offerType: 0, lendingAsset: L2, durationDays: 30, rateBps: 500 });
    // Only L1's pair is refreshed — L2 stays absent until ITS touch.
    await refreshMarketPairSummaries(h.d1 as D1Database, CHAIN_ID, { lendingAsset: L1, collateralAsset: C1 }, 2_000);
    expect(summaryRows(h)).toEqual([{ lending_asset: L1, total: 1 }]);
    // Re-running after the row is gone deletes the summary row too.
    h.db.prepare(`UPDATE signed_offers SET status = 'cancelled'`).run();
    await refreshMarketPairSummaries(h.d1 as D1Database, CHAIN_ID, { lendingAsset: L1, collateralAsset: C1 }, 3_000);
    expect(summaryRows(h)).toEqual([]);
  });

  it('a due-by request is in the market of its term NOW, and moves a tenor down as each whole day passes, with no write (#4734)', async () => {
    const h = freshDb();
    const DAY = 86_400;
    const T0 = 1_000_000;
    // A signed dated order (term 0 stored, the date in the canonical order)
    // and a stored on-chain request whose read date leaves 10 days.
    insertSigned(h, { orderHash: 'dated', offerType: 1, lendingAsset: L1, durationDays: 0, rateBps: 450 });
    h.db.prepare(`UPDATE signed_offers SET order_json = ?, updated_at = ? WHERE order_hash = 'dated'`).run(
      JSON.stringify({ dueBy: String(T0 + 10 * DAY + 100) }),
      T0,
    );
    insertOffer(h, { offerType: 1, lendingAsset: L2, durationDays: 30, rateBps: 500 });
    h.db.prepare(`UPDATE offers SET due_by = ?, updated_at = ? WHERE lending_asset = ?`).run(T0 + 10 * DAY + 100, T0, L2);
    const tenors = () =>
      h.db
        .prepare(`SELECT lending_asset, duration_days, total FROM market_summary WHERE chain_id = ${CHAIN_ID} ORDER BY lending_asset`)
        .all() as Array<{ lending_asset: string; duration_days: number; total: number }>;
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0 - 10, T0, 0, 0);
    expect(tenors()).toEqual([
      { lending_asset: L1, duration_days: 10, total: 1 },
      { lending_asset: L2, duration_days: 10, total: 1 },
    ]);
    // A sweep inside the same day moves nothing.
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0, T0 + 50, 0, 0);
    expect(tenors().map((r) => r.duration_days)).toEqual([10, 10]);
    // The next whole day passes with no write: both leave 10 and join 9.
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0 + 50, T0 + DAY + 50, 0, 0);
    expect(tenors()).toEqual([
      { lending_asset: L1, duration_days: 9, total: 1 },
      { lending_asset: L2, duration_days: 9, total: 1 },
    ]);
    // The pair refresh regroups the signed order at its term now, and clears
    // the tenor it was counted in.
    await refreshMarketPairSummaries(h.d1 as D1Database, CHAIN_ID, { lendingAsset: L1, collateralAsset: C1 }, T0 + 2 * DAY + 50);
    expect(tenors().filter((r) => r.lending_asset === L1).map((r) => r.duration_days)).toEqual([8]);
  });

  it('a late sweep across several days clears a tenor a POST refresh filled between sweeps (Codex #4884 r4)', async () => {
    const h = freshDb();
    const DAY = 86_400;
    const T0 = 1_000_000;
    insertSigned(h, { orderHash: 'dated', offerType: 1, lendingAsset: L1, durationDays: 0, rateBps: 450 });
    h.db.prepare(`UPDATE signed_offers SET order_json = ?, updated_at = ? WHERE order_hash = 'dated'`).run(
      JSON.stringify({ dueBy: String(T0 + 10 * DAY + 100) }),
      T0,
    );
    const tenors = () =>
      h.db
        .prepare(`SELECT duration_days FROM market_summary WHERE chain_id = ${CHAIN_ID} ORDER BY duration_days`)
        .all()
        .map((r) => (r as { duration_days: number }).duration_days);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0 - 10, T0, 0, 0);
    expect(tenors()).toEqual([10]);
    // Two days on, a POST on the pair (before any sweep) counts the order
    // under 8: a tenor neither the last sweep's time nor the next one names.
    await refreshMarketPairSummaries(h.d1 as D1Database, CHAIN_ID, { lendingAsset: L1, collateralAsset: C1 }, T0 + 2 * DAY + 50);
    expect(tenors()).toEqual([8]);
    // The next sweep runs five days after the last one. It still clears 8.
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0, T0 + 5 * DAY + 50, 0, 0);
    expect(tenors()).toEqual([5]);
    // And once the order is withdrawn, the same late sweep shape leaves no row.
    h.db.prepare(`UPDATE signed_offers SET status = 'cancelled', updated_at = ?`).run(T0 + 6 * DAY);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0 + 5 * DAY + 50, T0 + 7 * DAY, 0, 0);
    expect(tenors()).toEqual([]);
  });

  it('the pair refresh drops a withdrawn dated order from the tenor it was counted in, not only its term now (Codex #4884 r2)', async () => {
    const h = freshDb();
    const DAY = 86_400;
    const T0 = 1_000_000;
    insertSigned(h, { orderHash: 'dated', offerType: 1, lendingAsset: L1, durationDays: 0, rateBps: 450 });
    h.db.prepare(`UPDATE signed_offers SET order_json = ?, updated_at = ? WHERE order_hash = 'dated'`).run(
      JSON.stringify({ dueBy: String(T0 + 10 * DAY + 100) }),
      T0,
    );
    // Another tenor of the same pair, and another pair, both untouched.
    insertSigned(h, { orderHash: 'plain', offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 400 });
    insertOffer(h, { offerType: 0, lendingAsset: L2, durationDays: 30, rateBps: 500 });
    h.db.prepare(`UPDATE signed_offers SET updated_at = ?`).run(T0);
    h.db.prepare(`UPDATE offers SET updated_at = ?`).run(T0);
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, T0 - 10, T0, 0, 0);
    const tenors = () =>
      h.db
        .prepare(`SELECT lending_asset, duration_days, total FROM market_summary WHERE chain_id = ${CHAIN_ID} ORDER BY lending_asset, duration_days`)
        .all() as Array<{ lending_asset: string; duration_days: number; total: number }>;
    expect(tenors()).toEqual([
      { lending_asset: L1, duration_days: 10, total: 1 },
      { lending_asset: L1, duration_days: 30, total: 1 },
      { lending_asset: L2, duration_days: 30, total: 1 },
    ]);
    // Two days later, before any sweep, the order is withdrawn: its term now
    // is 8, but it is counted under 10.
    h.db.prepare(`DELETE FROM signed_offers WHERE order_hash = 'dated'`).run();
    await refreshMarketPairSummaries(h.d1 as D1Database, CHAIN_ID, { lendingAsset: L1, collateralAsset: C1 }, T0 + 2 * DAY + 50);
    expect(tenors()).toEqual([
      { lending_asset: L1, duration_days: 30, total: 1 },
      { lending_asset: L2, duration_days: 30, total: 1 },
    ]);
  });

  it('migration 0037 seeds the sweep watermark for chains with existing rows (Codex #1288 r3)', () => {
    // Apply the pre-0037 schema, seed a live offer + a diamond cursor
    // as an over-live-data deploy would have, THEN run 0037 — its
    // backfill + watermark seed must fire for that chain.
    const h = createSqliteD1([OFFERS_DDL, INDEXER_CURSOR_DDL, MIGRATION_0033]);
    h.db
      .prepare(
        `INSERT INTO offers (chain_id, offer_id, status, offer_type,
           lending_asset, collateral_asset, duration_days, interest_rate_bps,
           interest_rate_bps_max, updated_at)
         VALUES (?, 1, 'active', 0, ?, ?, 30, 500, 500, 111)`,
      )
      .run(CHAIN_ID, L1, C1);
    h.db
      .prepare(
        `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at)
         VALUES (?, 'diamond', 9, 100)`,
      )
      .run(CHAIN_ID);
    h.db.exec(MIGRATION_0037);
    const seeded = h.db
      .prepare(
        `SELECT chain_id, last_block FROM indexer_cursor
         WHERE kind = 'market_summary_sweep'`,
      )
      .all() as Array<{ chain_id: number; last_block: number }>;
    expect(seeded).toHaveLength(1);
    expect(seeded[0].chain_id).toBe(CHAIN_ID);
    expect(seeded[0].last_block).toBeGreaterThan(0); // a real unixepoch()
    // And the backfill populated the market from the existing offer.
    const summary = h.db
      .prepare(`SELECT lending_asset, total FROM market_summary`)
      .all();
    expect(summary).toEqual([{ lending_asset: L1, total: 1 }]);
  });

  it('a pure-clock expiry is swept even with NO source-row write in the window (Codex #1288 r4)', async () => {
    // The caught-up-chain case: a signed order expires by time with no
    // event, no updated_at bump. A window whose ONLY touch is the
    // expiry leg must still delete the emptied market — the reason the
    // sweep runs on the no-new-blocks path too.
    const h = freshDb();
    insertSigned(h, {
      orderHash: 'gtt-x',
      offerType: 0,
      lendingAsset: L1,
      durationDays: 7,
      rateBps: 450,
      expiresAt: 2_000,
      // created_at/updated_at default to insertSigned's fixed seed
      // (1000), well before the post-expiry window below.
    });
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 0, 1_500, 0, 0);
    expect(summaryRows(h)).toEqual([{ lending_asset: L1, total: 1 }]);
    // Window (1_990, 2_010] — no updated_at touch (row's is 1000), only
    // the expiry falls inside it.
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 1_990, 2_010, 0, 0);
    expect(summaryRows(h)).toEqual([]);
  });

  it('seedMarketSweepCursorIfAbsent persists the FIRST write time and never advances (Codex #1288 r5)', async () => {
    // A chain empty at migration has no sweep cursor; the first
    // signed-POST must seed a persisted lower bound so a delayed first
    // sweep still reaches back to this row.
    const h = freshDb();
    const cursorAt = () =>
      (
        h.db
          .prepare(
            `SELECT last_block FROM indexer_cursor WHERE kind = ?`,
          )
          .get(MARKET_SWEEP_CURSOR_KIND) as { last_block: number } | undefined
      )?.last_block;
    expect(cursorAt()).toBeUndefined();
    await seedMarketSweepCursorIfAbsent(h.d1 as D1Database, CHAIN_ID, 1_000);
    expect(cursorAt()).toBe(1_000);
    // A later POST must NOT push the bound forward (that would shrink
    // the covering window and could skip the earlier row's expiry).
    await seedMarketSweepCursorIfAbsent(h.d1 as D1Database, CHAIN_ID, 5_000);
    expect(cursorAt()).toBe(1_000);
  });

  it('a window that touches nothing leaves other markets untouched (no global recompute)', async () => {
    const h = freshDb();
    insertOffer(h, { offerType: 0, lendingAsset: L1, durationDays: 30, rateBps: 500 });
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 0, 1_000, 0, 0);
    // Corrupt the summary row deliberately: an untouched-window sweep
    // must NOT repair it — proving the sweep recomputes only touched
    // markets, which is the whole point of the bounded design.
    h.db.prepare(`UPDATE market_summary SET total = 99`).run();
    await refreshMarketSummaries(h.d1 as D1Database, CHAIN_ID, 5_000, 6_000, 0, 0);
    expect(summaryRows(h)).toEqual([{ lending_asset: L1, total: 99 }]);
  });
});
