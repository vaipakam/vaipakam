/**
 * market_summary maintenance (#1270) — the write-side half of the
 * bounded /offers/markets read.
 *
 * The summary table (migration 0037) holds one row per quotable
 * (chain, pair, tenor) market with the SAME numbers the route used to
 * aggregate globally per request. This module recomputes rows only
 * where writes happen:
 *
 *   - `refreshMarketSummaries(db, chainId, sinceSec, nowSec, chainSince,
 *     chainNow)` — the
 *     ingest scan tail: refreshes every market a window touched
 *     (offers / signed_offers rows stamped `updated_at >= sinceSec`,
 *     plus rows whose `expires_at`/`deadline` LAPSED inside
 *     (sinceSec, nowSec] — time-expiry mutates a market's active set
 *     with no write at all).
 *   - `refreshMarketPairSummaries(db, chainId, pair, nowSec)` — the
 *     signed-offer POST path and every off-chain step on one order
 *     (gasless posts never cross the chain scan, so the POST must
 *     maintain its own pair synchronously).
 *
 *  The unit of invalidation is the pair, every tenor of it (#4734, Codex
 *  #4884 r4): a due-by request moves between tenors as days pass, so no
 *  refresh can name the one tenor an earlier refresh counted it in.
 *
 * Both are SET-BASED and ATOMIC (Codex #1288 r1): each refresh is one
 * `db.batch([DELETE touched, INSERT..SELECT recompute])` — D1 runs a
 * batch as a single transaction, and the INSERT's SELECT reads the
 * source tables at execution time, so
 *   - there is no per-market loop, no sweep cap, and no skipped-market
 *     watermark hazard — the caller may safely advance its window
 *     cursor after ANY successful sweep (P1);
 *   - a concurrent POST refresh and scan sweep can interleave in any
 *     order and the LAST writer always writes CURRENT source data —
 *     no stale read-then-write snapshot can clobber a fresher row (P2);
 *   - a whole sweep costs a constant number of D1 subrequests
 *     (2 statements + the caller's cursor read/write), independent of
 *     how many markets the window touched (P3).
 *
 * The recompute is the same union aggregate the route ran globally
 * pre-#1270 (offers leg: active, ERC-20 both legs, healed,
 * non-vehicle, unexpired; signed leg: GET /signed-offers' freshness
 * predicate), scoped to the touched set. Markets that recompute to
 * zero simply stay deleted. Exactness never depends on incremental
 * counter arithmetic; a missed refresh is self-healing on the
 * market's next touch.
 *
 * Failure posture: callers treat refreshes as fail-open derived-data
 * maintenance (a summary hiccup must never fail a scan whose cursor
 * already advanced, nor a signed POST that already persisted) — the
 * caller's window cursor is only advanced after a successful sweep,
 * so a failed window is re-covered next scan.
 */

import { signedTakeableSql, signedTermAtSql, signedUnexpiredSql, storedTakeableSql, storedTermAtSql } from '@vaipakam/lib/offerTermSql';
import { pairCollateralSql } from './pairScope';
import { signedOfferPublicSql } from './signedOfferPublic';

export interface MarketPair {
  lendingAsset: string;
  collateralAsset: string;
}

/** #1270 — the sweep watermark's `indexer_cursor.kind`. Unix seconds
 *  stored in `last_block` (the column name is block-shaped but the
 *  monotonic-watermark semantics are identical).
 *
 *  The suffix is the REVISION of the counting rules below (which rows are
 *  counted, and under which term). A summary row counted under earlier rules
 *  is stale with no write to find it by, so a change to the rules bumps the
 *  suffix: the new release then finds no watermark, and its first sweep runs
 *  from 0 and recomputes every pair (`chainIndexer.sweepMarketSummaries`).
 *  A migration cannot do this, because the release being replaced keeps
 *  counting, and advancing its own watermark, until the new one is published.
 *  Only a finished sweep writes the watermark, so nothing can stand in for
 *  that first one.
 *  r2: orders in an earlier shape and orders nobody can take are not counted
 *  (#4734). */
export const MARKET_SWEEP_CURSOR_KIND = 'market_summary_sweep:r2';

/** The quotable-shape predicates of an `offers` row (a stub or vehicle
 *  never contributed a summary row). Alias `o.`. */
const OFFER_QUOTABLE = `o.asset_type = 0 AND o.collateral_asset_type = 0
       AND o.is_stub = 0 AND o.is_sale_vehicle = 0 AND o.is_offset_vehicle = 0 AND o.takeover_loan_id = 0`;

/** Every PAIR a window's writes OR time-expiries touched — the shared
 *  subqueries both batch statements scope on, joined in `TOUCHED_SCOPE`.
 *  They are two because D1 joins at most five SELECTs in one compound
 *  (`D1_MAX_COMPOUND_TERMS`); the test database refuses a sixth.
 *  Binds: ?1 chainId, ?2 sinceSec, ?3 nowSec, ?4 chainSince, ?5 chainNow. The `updated_at` legs ride
 *  idx_*_chain_updated (handlers stamp wall-clock scan time, so catch-up
 *  scans over old blocks are still caught); the expiry legs catch rows whose
 *  expires_at/deadline LAPSED in the window. The offers expiry leg keeps
 *  quotable-shape predicates (an expiring stub/vehicle never contributed a
 *  summary row).
 *
 *  #4734 (Codex #4884 r4) — the unit of invalidation is the PAIR, never a
 *  (pair, tenor). A due-by request's tenor is the whole days left to its due
 *  time, so the row it was counted in depends on WHEN the last refresh of
 *  that pair ran: a sweep, a signed POST or a withdrawal, each at its own
 *  time. Naming the tenors at two chosen times missed the tenor a POST
 *  between two late sweeps filled, and that row was never cleared. Deleting
 *  every row of a touched pair and recomputing the pair from the source
 *  tables needs no record of where an order was counted. The last two legs
 *  touch the pair of every due-by request whose term moved by a whole day in
 *  the window, with no write at all, as an expiry does. */
// signed-offer-read: which pairs to recompute, never served; the recompute
// applies signedOfferPublicSql.
// takeable-term: which pairs to recompute; the recompute applies the rule.
const TOUCHED_BY_WRITE_OR_END = `
    SELECT o.lending_asset AS lending_asset, o.collateral_asset AS collateral_asset
      FROM offers o WHERE o.chain_id = ?1 AND o.updated_at >= ?2
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset
      FROM signed_offers s WHERE s.chain_id = ?1 AND s.updated_at >= ?2
    UNION ALL
    SELECT o.lending_asset, o.collateral_asset
      FROM offers o
     WHERE o.chain_id = ?1 AND o.status = 'active'
       AND ${OFFER_QUOTABLE}
       AND o.expires_at > ?2 AND o.expires_at <= ?3
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset
      FROM signed_offers s
     WHERE s.chain_id = ?1 AND s.status = 'active'
       AND s.expires_at > ?2 AND s.expires_at <= ?3
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset
      FROM signed_offers s
     WHERE s.chain_id = ?1 AND s.status = 'active'
       -- The deadline's own second is still valid, so it ends one second later.
       AND s.deadline + 1 > ?2 AND s.deadline + 1 <= ?3`;

// signed-offer-read: which pairs to recompute, never served; the recompute
// applies signedOfferPublicSql.
// takeable-term: which pairs to recompute; the recompute applies the rule.
const TOUCHED_BY_OPENING_OR_TERM = `
    -- #4810 — an order held for a named wallet or a list that opened to
    -- anyone in the window joins its market's figures. The hold ends on the
    -- chain's indexed time, so this leg's window is in chain time:
    -- (?4, ?5], the indexed time the last sweep read and the one now.
    SELECT s.lending_asset, s.collateral_asset
      FROM signed_offers s
     WHERE s.chain_id = ?1 AND s.status = 'active'
       AND s.public_from > ?4 AND s.public_from <= ?5
    UNION ALL
    -- #4734 — a due-by request whose term moved by a whole day between the
    -- last sweep and now leaves its old tenor's row and joins the new one.
    SELECT o.lending_asset, o.collateral_asset
      FROM offers o
     WHERE o.chain_id = ?1 AND o.status = 'active'
       AND ${OFFER_QUOTABLE}
       AND COALESCE(o.due_by, 0) <> 0
       AND ${storedTermAtSql('o.', '?2')} <> ${storedTermAtSql('o.', '?3')}
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset
      FROM signed_offers s
     WHERE s.chain_id = ?1 AND s.status = 'active' AND s.duration_days = 0
       AND ${signedTermAtSql('s.', '?2')} <> ${signedTermAtSql('s.', '?3')}`;

// One membership test over one derived table: SQLite then finds a touched
// pair's summary rows by their key. Two tests joined by OR, or a bare
// UNION ALL here, make it read every summary row of the chain.
const TOUCHED_SCOPE = `(lending_asset, collateral_asset) IN (
  SELECT DISTINCT lending_asset, collateral_asset FROM (
    SELECT * FROM (${TOUCHED_BY_WRITE_OR_END})
    UNION ALL
    SELECT * FROM (${TOUCHED_BY_OPENING_OR_TERM})))`;

/** #4537 — an ERC-20 offer whose single collateral is the zero address is a
 *  basket (two or three collateral legs, `collateralLegs.ts`). A basket is
 *  not a pair (design: a pair slot never fills a basket), so it never counts
 *  toward a pair's depth or best rates here. A fixed literal, not input. */

/** The exact discovery aggregate over every market a trusted predicate on
 *  `(lending_asset, collateral_asset)` names (a SQL literal from this
 *  module, never caller input). Binds: ?1 chainId, ?3 nowSec. Each offer is
 *  grouped under its term NOW (#4734: a due-by request's whole days left at
 *  ?3). One whose term has reached 0, or no longer admits its interest
 *  schedule (`signedTakeableSql` / `storedTakeableSql`), is in no market:
 *  nobody can take it. That change falls on a whole-day step of the term, so
 *  the touched-pairs legs above already recompute its pair. */
function recomputeWhere(inScope: string): string {
  return `
  INSERT INTO market_summary (chain_id, lending_asset, collateral_asset,
    duration_days, lender_offers, borrower_offers, best_ask_bps,
    best_bid_bps, total, updated_at)
  SELECT ?1, lending_asset, collateral_asset, duration_days,
         SUM(lender_offers), SUM(borrower_offers),
         MIN(best_ask_bps), MAX(best_bid_bps),
         SUM(lender_offers) + SUM(borrower_offers), ?3
    FROM (
      SELECT lending_asset, collateral_asset, term AS duration_days,
             SUM(CASE WHEN offer_type = 0 THEN 1 ELSE 0 END) AS lender_offers,
             SUM(CASE WHEN offer_type = 1 THEN 1 ELSE 0 END) AS borrower_offers,
             MIN(CASE WHEN offer_type = 0 THEN interest_rate_bps END) AS best_ask_bps,
             MAX(CASE WHEN offer_type = 1 THEN interest_rate_bps_max END) AS best_bid_bps
        FROM (SELECT o.*, ${storedTermAtSql('o.', '?3')} AS term
                FROM offers o
               WHERE o.chain_id = ?1 AND o.status = 'active'
                 AND ${OFFER_QUOTABLE}
                 AND ${pairCollateralSql('o.collateral_asset')}
                 AND (o.expires_at = 0 OR o.expires_at > ?3)
                 AND ${storedTakeableSql('o.', '?3')})
       WHERE term >= 1
         AND ${inScope}
       GROUP BY lending_asset, collateral_asset, term
      UNION ALL
      SELECT lending_asset, collateral_asset, term,
             SUM(CASE WHEN offer_type = 0 THEN 1 ELSE 0 END),
             SUM(CASE WHEN offer_type = 1 THEN 1 ELSE 0 END),
             MIN(CASE WHEN offer_type = 0 THEN interest_rate_bps END),
             MAX(CASE WHEN offer_type = 1 THEN interest_rate_bps_max END)
        FROM (SELECT s.*, ${signedTermAtSql('s.', '?3')} AS term
                FROM signed_offers s
               WHERE s.chain_id = ?1 AND s.status = 'active'
                 AND s.replay_pending_through IS NULL
                 AND s.asset_type = 0 AND s.collateral_asset_type = 0
                 AND ${signedUnexpiredSql('s.', '?3')}
                 AND ${signedOfferPublicSql('s')}
                 AND ${signedTakeableSql('s.', '?3')}
                 AND ${pairCollateralSql('s.collateral_asset')})
       WHERE term >= 1
         AND ${inScope}
       GROUP BY lending_asset, collateral_asset, term
    )
   GROUP BY lending_asset, collateral_asset, duration_days
  HAVING SUM(lender_offers) + SUM(borrower_offers) > 0`;
}

function deleteWhere(inScope: string): string {
  return `
  DELETE FROM market_summary
   WHERE chain_id = ?1
     AND ${inScope}`;
}

/** #4810 — the chain-time half of the sweep's window: the chain's indexed
 *  time (`ingested-before-time`) the last sweep read, so a held order that
 *  opened between two sweeps is caught however far the server clock and the
 *  chain's indexed time sit apart. */
export const MARKET_SWEEP_CHAIN_TIME_KIND = 'market_summary_sweep_chain_time';

/** Sweep every pair touched in (sinceSec, nowSec] (server time), and every
 *  pair a held signed order joined in (chainSince, chainNow] (the chain's
 *  indexed time), and recompute the whole set atomically. Constant D1 cost
 *  regardless of touched-set size; safe to advance the caller's window
 *  cursors on success. */
export async function refreshMarketSummaries(
  db: D1Database,
  chainId: number,
  sinceSec: number,
  nowSec: number,
  chainSince: number,
  chainNow: number,
): Promise<void> {
  const binds = [chainId, sinceSec, nowSec, chainSince, chainNow] as const;
  await db.batch([
    db.prepare(deleteWhere(TOUCHED_SCOPE)).bind(...binds),
    db.prepare(recomputeWhere(TOUCHED_SCOPE)).bind(...binds),
  ]);
}

/** Every tenor of one pair. Binds: ?2 lending, ?4 collateral (?1/?3 stay
 *  chainId/now, as the shared SQL expects). */
const PAIR_SCOPE = `lending_asset = ?2 AND collateral_asset = ?4`;

/** #4734 (Codex #4884 r2, r4) — recompute EVERY tenor of one pair: the
 *  signed POST, a withdrawal, a publication change, every step that puts one
 *  order in or takes it out of the book. The row an order was counted in is
 *  the tenor its term had at the refresh that counted it, which for a due-by
 *  request is not its term now: refreshing only the term now left the old
 *  tenor's row counting a withdrawn order. Deleting the pair's rows and
 *  recomputing the pair from the source tables needs no record of where the
 *  order was counted. Atomic and set-based like the others. */
export async function refreshMarketPairSummaries(
  db: D1Database,
  chainId: number,
  pair: MarketPair,
  nowSec: number,
): Promise<void> {
  await db.batch(marketPairSummaryStatements(db, chainId, pair, nowSec));
}

/**
 * The pair refresh as statements, for a write that takes an order OUT of the
 * source tables to run in its own batch (Codex #4884 r6). The sweep finds a
 * pair only from the rows the source tables still hold, so a refresh that
 * failed after the pair's last order was deleted would leave its total
 * standing for good. Run in the same transaction as the delete, the removal
 * and its invalidation land together or not at all, and no marker is needed.
 */
export function marketPairSummaryStatements(
  db: D1Database,
  chainId: number,
  pair: MarketPair,
  nowSec: number,
): D1PreparedStatement[] {
  const binds = [chainId, pair.lendingAsset.toLowerCase(), nowSec, pair.collateralAsset.toLowerCase()] as const;
  return [db.prepare(deleteWhere(PAIR_SCOPE)).bind(...binds), db.prepare(recomputeWhere(PAIR_SCOPE)).bind(...binds)];
}
