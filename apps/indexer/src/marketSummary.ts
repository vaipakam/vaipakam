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
 *   - `refreshOneMarketSummary(db, chainId, market, nowSec)` — the
 *     signed-offer POST path (gasless posts never cross the chain
 *     scan, so the POST must maintain its own market synchronously).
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

import { signedTermAtSql, storedTermAtSql } from './offerTermSql';
import { signedOfferPublicSql } from './signedOfferPublic';

export interface MarketTriple {
  lendingAsset: string;
  collateralAsset: string;
  durationDays: number;
}

/** #1270 — the sweep watermark's `indexer_cursor.kind`. Unix seconds
 *  stored in `last_block` (the column name is block-shaped but the
 *  monotonic-watermark semantics are identical). Owned here so both
 *  the scan-tail sweep and the signed-POST seed reference one name. */
export const MARKET_SWEEP_CURSOR_KIND = 'market_summary_sweep';

/** Seed the sweep watermark at `nowSec` iff it is ABSENT (Codex #1288
 *  r5). A chain empty at migration 0037 gets no seed there; if a
 *  `POST /signed-offers` then creates the chain's first market before
 *  any ingest sweep, the absent-cursor `now - 1h` fallback could start
 *  AFTER this row (and after an already-passed expiry) if the first
 *  sweep is delayed. Seeding here persists a lower bound from the
 *  first write, so the first sweep's window reaches back to it. `OR
 *  IGNORE` keeps the EARLIEST seed — a later POST must not advance the
 *  bound forward and shrink the covering window. */
export async function seedMarketSweepCursorIfAbsent(
  db: D1Database,
  chainId: number,
  nowSec: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO indexer_cursor (chain_id, kind, last_block, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(chainId, MARKET_SWEEP_CURSOR_KIND, nowSec, nowSec)
    .run();
}

/** #4734 — the two times a touched market is named at: the previous
 *  sweep's (?2, sinceSec, whose recompute grouped a due-by request under
 *  its term then) and now (?3). A due-by request's term shrinks by a day as
 *  each whole day passes, so a touch must clear the row it was counted in
 *  and recompute the row it counts in now. For every other offer the two
 *  terms are the same and the DISTINCT below folds them. */
const BOTH_TIMES = `(SELECT ?2 AS t UNION ALL SELECT ?3 AS t)`;

const OFFER_TERM = storedTermAtSql('o.', 'w.t');
const SIGNED_TERM = signedTermAtSql('s.', 'w.t');

/** The quotable-shape predicates of an `offers` row (a stub or vehicle
 *  never contributed a summary row). Alias `o.`. */
const OFFER_QUOTABLE = `o.asset_type = 0 AND o.collateral_asset_type = 0
       AND o.is_stub = 0 AND o.is_sale_vehicle = 0 AND o.is_offset_vehicle = 0 AND o.takeover_loan_id = 0`;

/** Every market a window's writes OR time-expiries touched — the
 *  shared subquery both batch statements scope on. Binds: ?1 chainId,
 *  ?2 sinceSec, ?3 nowSec, ?4 chainSince, ?5 chainNow. The `updated_at`
 *  legs ride idx_*_chain_updated (handlers stamp wall-clock scan time, so
 *  catch-up scans over old blocks are still caught); the expiry legs
 *  catch rows whose expires_at/deadline LAPSED in the window. The
 *  offers expiry leg keeps quotable-shape predicates (an expiring
 *  stub/vehicle never contributed a summary row). Every leg names its
 *  market at both times (`BOTH_TIMES`, #4734), and the last two legs touch
 *  the markets of every due-by request whose term moved by a whole day in
 *  the window, with no write at all, as an expiry does. */
const TOUCHED_MARKETS = `
  SELECT DISTINCT lending_asset, collateral_asset, duration_days FROM (
    SELECT o.lending_asset AS lending_asset, o.collateral_asset AS collateral_asset, ${OFFER_TERM} AS duration_days
      FROM offers o, ${BOTH_TIMES} w WHERE o.chain_id = ?1 AND o.updated_at >= ?2
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset, ${SIGNED_TERM}
      FROM signed_offers s, ${BOTH_TIMES} w WHERE s.chain_id = ?1 AND s.updated_at >= ?2
    UNION ALL
    SELECT o.lending_asset, o.collateral_asset, ${OFFER_TERM}
      FROM offers o, ${BOTH_TIMES} w
     WHERE o.chain_id = ?1 AND o.status = 'active'
       AND ${OFFER_QUOTABLE}
       AND o.expires_at > ?2 AND o.expires_at <= ?3
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset, ${SIGNED_TERM}
      FROM signed_offers s, ${BOTH_TIMES} w
     WHERE s.chain_id = ?1 AND s.status = 'active'
       AND s.expires_at > ?2 AND s.expires_at <= ?3
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset, ${SIGNED_TERM}
      FROM signed_offers s, ${BOTH_TIMES} w
     WHERE s.chain_id = ?1 AND s.status = 'active'
       AND s.deadline > ?2 AND s.deadline <= ?3
    UNION ALL
    -- #4810 — an order held for a named wallet or a list that opened to
    -- anyone in the window joins its market's figures. The hold ends on the
    -- chain's indexed time, so this leg's window is in chain time:
    -- (?4, ?5], the indexed time the last sweep read and the one now.
    SELECT s.lending_asset, s.collateral_asset, ${SIGNED_TERM}
      FROM signed_offers s, ${BOTH_TIMES} w
     WHERE s.chain_id = ?1 AND s.status = 'active'
       AND s.public_from > ?4 AND s.public_from <= ?5
    UNION ALL
    -- #4734 — a due-by request whose term moved by a whole day between the
    -- last sweep and now leaves its old tenor's row and joins the new one.
    SELECT o.lending_asset, o.collateral_asset, ${OFFER_TERM}
      FROM offers o, ${BOTH_TIMES} w
     WHERE o.chain_id = ?1 AND o.status = 'active'
       AND ${OFFER_QUOTABLE}
       AND COALESCE(o.due_by, 0) <> 0
       AND ${storedTermAtSql('o.', '?2')} <> ${storedTermAtSql('o.', '?3')}
    UNION ALL
    SELECT s.lending_asset, s.collateral_asset, ${SIGNED_TERM}
      FROM signed_offers s, ${BOTH_TIMES} w
     WHERE s.chain_id = ?1 AND s.status = 'active' AND s.duration_days = 0
       AND ${signedTermAtSql('s.', '?2')} <> ${signedTermAtSql('s.', '?3')}
  )`;

/** #4537 — an ERC-20 offer whose single collateral is the zero address is a
 *  basket (two or three collateral legs, `collateralLegs.ts`). A basket is
 *  not a pair (design: a pair slot never fills a basket), so it never counts
 *  toward a pair's depth or best rates here. A fixed literal, not input. */
const ZERO_COLLATERAL = '0x0000000000000000000000000000000000000000';

/** The exact discovery aggregate over a scoped market set. `SCOPE` is
 *  interpolated as a row-value IN predicate body (a trusted SQL
 *  literal from this module, never caller input). Binds: ?1 chainId,
 *  ?3 nowSec (?2 stays sinceSec for the sweep's scope; the one-market
 *  variant re-purposes ?2/?4/?5 for the triple). Each offer is grouped
 *  under its term NOW (#4734: a due-by request's whole days left at ?3),
 *  and one whose term has reached 0 is in no market. */
function recomputeSql(scope: string): string {
  return recomputeWhere(`(lending_asset, collateral_asset, term) IN (${scope})`);
}

/** The recompute over any market set a trusted predicate on
 *  `(lending_asset, collateral_asset, term)` names. */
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
                 AND o.collateral_asset <> '${ZERO_COLLATERAL}'
                 AND (o.expires_at = 0 OR o.expires_at > ?3))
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
                 AND (s.expires_at = 0 OR s.expires_at > ?3)
                 AND (s.deadline = 0 OR s.deadline > ?3)
                 AND ${signedOfferPublicSql('s')}
                 AND s.collateral_asset <> '${ZERO_COLLATERAL}')
       WHERE term >= 1
         AND ${inScope}
       GROUP BY lending_asset, collateral_asset, term
    )
   GROUP BY lending_asset, collateral_asset, duration_days
  HAVING SUM(lender_offers) + SUM(borrower_offers) > 0`;
}

function deleteSql(scope: string): string {
  return deleteWhere(`(lending_asset, collateral_asset, duration_days) IN (${scope})`);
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

/** Sweep every market touched in (sinceSec, nowSec] (server time), and every
 *  market a held signed order joined in (chainSince, chainNow] (the chain's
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
    db.prepare(deleteSql(TOUCHED_MARKETS)).bind(...binds),
    db.prepare(recomputeSql(TOUCHED_MARKETS)).bind(...binds),
  ]);
}

/** Single-market scope for the signed-POST path. Binds: ?2 lending,
 *  ?4 collateral, ?5 durationDays — the market's term NOW (#4734: for a
 *  due-by request, `termAtFill` at the refresh's `nowSec`) (?1/?3 stay chainId/now to match
 *  the shared recompute SQL's placeholders). */
const ONE_MARKET = `SELECT ?2, ?4, ?5`;

/** Recompute ONE market's summary row exactly (atomic, set-based —
 *  same properties as the sweep). */
export async function refreshOneMarketSummary(
  db: D1Database,
  chainId: number,
  market: MarketTriple,
  nowSec: number,
): Promise<void> {
  const binds = [
    chainId,
    market.lendingAsset.toLowerCase(),
    nowSec,
    market.collateralAsset.toLowerCase(),
    market.durationDays,
  ] as const;
  await db.batch([
    db.prepare(deleteSql(ONE_MARKET)).bind(...binds),
    db.prepare(recomputeSql(ONE_MARKET)).bind(...binds),
  ]);
}

/** Every tenor of one pair. Binds: ?2 lending, ?4 collateral (?1/?3 stay
 *  chainId/now, as the shared SQL expects). */
const PAIR_SCOPE = `lending_asset = ?2 AND collateral_asset = ?4`;

/** #4734 (Codex #4884 r2) — recompute EVERY tenor of one pair, for a step
 *  that takes one order out of the book. The row an order was counted in is
 *  the tenor its term had at the refresh that counted it, which for a due-by
 *  request is not its term now: refreshing only the term now left the old
 *  tenor's row counting a withdrawn order. Deleting the pair's rows and
 *  recomputing the pair from the source tables needs no record of where the
 *  order was counted. Atomic and set-based like the others. */
export async function refreshMarketPairSummaries(
  db: D1Database,
  chainId: number,
  pair: { lendingAsset: string; collateralAsset: string },
  nowSec: number,
): Promise<void> {
  const binds = [chainId, pair.lendingAsset.toLowerCase(), nowSec, pair.collateralAsset.toLowerCase()] as const;
  await db.batch([
    db.prepare(deleteWhere(PAIR_SCOPE)).bind(...binds),
    db.prepare(recomputeWhere(PAIR_SCOPE)).bind(...binds),
  ]);
}
