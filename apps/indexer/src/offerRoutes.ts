/**
 * T-041 Phase 1+2 — REST handlers for the offer-book indexer.
 *
 * The offer book is genuinely public data — every row is rederivable
 * by re-scanning Diamond logs from any node — so these endpoints use
 * an open CORS policy (`Access-Control-Allow-Origin: *`) rather than
 * the frontend-origin-locked policy used for `/thresholds` etc. The
 * frontend treats this worker as a CACHE: on a 5xx / network error,
 * the browser falls back to its own `lib/logIndex.ts` scan. Every
 * offer row carries a "verify on-chain" affordance that reads
 * `getOfferDetails` directly so a stale or compromised cache can't
 * mislead a user into accepting an offer that no longer matches the
 * on-chain state.
 *
 * Routes:
 *   GET /offers/stats               — aggregate counts (active +
 *                                      lifetime); homepage hero card.
 *   GET /offers/active?...          — paginated active offer list.
 *   GET /offers/:id                 — single offer by id.
 *   GET /intents/nearest            — #3660: the open borrow requests
 *                                     closest to an Auto-lend slot's terms.
 *   GET /offers/:id/nearest         — #3623: the other side's open
 *                                      offers closest to an open offer.
 *   GET /offers/by-creator/:addr    — wallet's offers regardless of
 *                                      status; "my offers" view.
 *
 * Pagination: cursor-based on `(offer_id DESC)` so the newest offers
 * surface first. `?limit=50&before=<offer_id>` returns the next page.
 * The offer book is small enough (a few hundred to a few thousand
 * rows) that a simple LIMIT/OFFSET would also work, but cursor pages
 * gracefully handle the case where rows are inserted between requests.
 */

import { storedTakeableSql, storedTermAtSql } from '@vaipakam/lib/offerTermSql';
import { BASKET_NOT_A_PAIR, isBasketCollateral } from './pairScope';
import { MAX_OFFER_DURATION_DAYS_CEIL } from './contractBounds';
import { collateralLegsJson, type CollateralLegsJson } from './collateralLegs';
import { type Env } from './env';
import { chainNotServed, requestedChainId } from './servedChain';
import { scanCadenceSec } from './cronRouting';
import { offerTermNow } from '@vaipakam/lib/dueBy';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { offerPositionFlows, type PositionFlowJson } from './positionFlowMoves';
import { nearestOpposite } from './nearestOpposite';
import { makerStandings, type MakerTermsJson } from './termsStanding';

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
/** #1247 PAG-010 — /offers/markets serves at most this many DISTINCT
 *  markets, deepest first (`truncated` past it): the pair/tenor space
 *  is maker-spammable, so "one row per market" is not a bound. */
const MARKETS_CAP = 200;

/** Open CORS for offer reads — see module-level comment. */
function corsHeaders(): HeadersInit {
  return {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=10',
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(),
    },
  });
}

/**
 * Map a raw D1 row to the JSON shape the frontend consumes. Mirrors
 * `LibVaipakam.Offer` field names so a viem-decoded on-chain offer
 * and a worker-cached offer interchange transparently in the
 * frontend's offer-card rendering.
 */
export interface OfferRow {
  /** #3921 B2 — the block of the event that last changed the row (#4537
   *  reads it to tell a current legs read from an older one). */
  last_event_block?: number | null;
  chain_id: number;
  offer_id: number;
  status: string;
  creator: string;
  offer_type: number;
  lending_asset: string;
  collateral_asset: string;
  asset_type: number;
  collateral_asset_type: number;
  principal_liquidity: number;
  collateral_liquidity: number;
  token_id: string;
  collateral_token_id: string;
  quantity: string;
  collateral_quantity: string;
  amount: string;
  amount_max: string;
  amount_filled: string;
  interest_rate_bps: number;
  interest_rate_bps_max: number;
  collateral_amount: string;
  // 0054 (#2382) — the effective collateral ceiling and the portion partial
  // matches consumed. NULL = not yet read from chain; `undefined` = the
  // column does not exist yet (this build reading a database before 0054 —
  // `SELECT *` keeps that working). Both serve as null: unknown.
  collateral_amount_max?: string | null;
  collateral_amount_filled?: string | null;
  duration_days: number;
  position_token_id: string;
  prepay_asset: string;
  use_full_term_interest: number;
  creator_fallback_consent: number;
  allows_partial_repay: number;
  // 0014 — surfaced from on-chain Offer for the MyOffers cooldown +
  // GTT chip (#241), Range-Orders fill-mode badge (#125), and the
  // expiry indicator (#195). Defaults: 0 / 0 / 0 — pre-#164 / GTC
  // / Partial. `created_at` is the on-chain stamp from
  // Offer.createdAt, NOT first_seen_at: the latter is the indexer's
  // ingestion clock, which drifts on restart / backfill / cron lag
  // and would push the UI's cancel-cooldown gate past the
  // contract-side window. See #246 round-2.
  created_at: number;
  expires_at: number;
  fill_mode: number;
  // 0029 — lender-sale vehicle marker (borrower-style offer linked to
  // an existing loan). Exposed so book consumers can drop these rows:
  // they are bookkeeping, never quotable market liquidity.
  is_sale_vehicle: number;
  // 0031 — Preclose Option-3 offset-vehicle marker (lender-style offer
  // pinned to an existing loan via offsetOfferToLoanId). Same
  // bookkeeping-not-liquidity rationale as is_sale_vehicle, on the
  // other side of the book (Codex #1134 round-5 P2).
  is_offset_vehicle: number;
  // 0068 (#2528) — the loan a refinance request is for; 0 = not a refinance
  // request. NULL = not read from chain (a stub, or a row the migration's
  // backfill could not reach); `undefined` = this build reading a database
  // before 0068 (`SELECT *` keeps that working). Both serve as null: unknown.
  refinance_target_loan_id?: number | null;
  // 0163 (#4734) — a borrower request's due date (unix seconds); 0 = the
  // offer names a term. NULL = not read yet; `undefined` = a database before
  // 0163. Both serve as null: unknown.
  due_by?: number | null;
  // 0085 (#3205) — the loan a sale or offset vehicle is bound to, and the log
  // index of the offer's OfferCreated (its block is `first_seen_block`).
  // NULL = not known; `undefined` = a database before 0085.
  vehicle_loan_id?: number | null;
  created_log_index?: number | null;
  // 0117 (#3845) — the loan a takeover offer names; 0 = an ordinary offer.
  // `undefined` = a database before 0117 (read as 0: no takeover offer can
  // exist on a chain the old build indexed).
  takeover_loan_id?: number;
  first_seen_block: number;
  first_seen_at: number;
  updated_at: number;
}

/** Statuses under which an offer is still on the book (fillable in principle). */
const OPEN_OFFER_STATUSES = new Set(['active', 'active_unknown_expiry']);

/**
 * #3734 — the maker's Terms standing an open offer carries. A lender's sale
 * listing of its own loan is `exempt`: it only ends the lister's position,
 * so its maker's standing never marks it (design section 3.2). Every other
 * open offer gives its maker a new position (a lending, borrowing or rental
 * offer, an offer to buy a loan, an offset offer) and carries the maker's
 * standing. `null` = not an open offer, so there is nothing to fill.
 */
async function offerMakerTerms(
  env: Env,
  chainId: number,
  rows: readonly OfferRow[],
): Promise<Map<number, MakerTermsJson | null>> {
  const out = new Map<number, MakerTermsJson | null>();
  const marked: OfferRow[] = [];
  for (const r of rows) {
    if (!OPEN_OFFER_STATUSES.has(r.status)) out.set(r.offer_id, null);
    else if (r.is_sale_vehicle === 1) out.set(r.offer_id, { state: 'exempt' });
    else marked.push(r);
  }
  if (marked.length === 0) return out;
  const standings = await makerStandings(
    env,
    chainId,
    marked.map((r) => r.creator),
  );
  for (const r of marked) {
    out.set(r.offer_id, standings.get(r.creator.toLowerCase()) ?? { state: 'unknown' });
  }
  return out;
}

/** Map rows with their #3205 `positionFlow` verdicts and #3734 maker
 *  standings (one batched read each). */
async function toJsonRows(
  env: Env,
  chainId: number,
  rows: readonly OfferRow[],
): Promise<Record<string, unknown>[]> {
  const [flows, terms, legs, saleLegs] = await Promise.all([
    offerPositionFlows(env, chainId, rows),
    offerMakerTerms(env, chainId, rows),
    collateralLegsJson(
      env.DB,
      chainId,
      'offer',
      rows.map((r) => ({
        id: r.offer_id,
        collateralAsset: r.collateral_asset,
        assetType: r.asset_type,
        collateralAssetType: r.collateral_asset_type,
        lastEventBlock: r.last_event_block ?? null,
      })),
    ),
    saleListingLegs(env, chainId, rows),
  ]);
  return rows.map((r) => {
    const own = legs.get(r.offer_id) ?? null;
    // Single collateral stays null; only a basket listing takes the loan's legs.
    const shown = own !== null && r.is_sale_vehicle === 1 ? saleLegs.get(r.offer_id) ?? { state: 'not-read' as const } : own;
    return toJson(r, flows.get(r.offer_id) ?? null, terms.get(r.offer_id) ?? null, shown);
  });
}

/**
 * #4537 — the collateral a basket loan's sale listing is about. The listing
 * is a basket offer naming the loan's assets with no amount on any leg: the
 * loan holds them, and the buyer takes the loan with them. Serving the
 * listing's own legs would state a collateral of zero, so these are the
 * LOAN's legs as last read, by offer id. An offer whose loan is not known
 * has no entry, which the caller serves as not read.
 */
async function saleListingLegs(
  env: Env,
  chainId: number,
  rows: readonly OfferRow[],
): Promise<Map<number, CollateralLegsJson>> {
  const loanOf = new Map<number, number>();
  for (const r of rows) {
    if (r.is_sale_vehicle === 1 && r.vehicle_loan_id) loanOf.set(r.offer_id, r.vehicle_loan_id);
  }
  const out = new Map<number, CollateralLegsJson>();
  if (loanOf.size === 0) return out;
  const loans = await env.DB.prepare(
    `SELECT loan_id, collateral_asset, asset_type, collateral_asset_type, last_event_block
       FROM loans
      WHERE chain_id = ? AND loan_id IN (SELECT value FROM json_each(?))`,
  )
    .bind(chainId, JSON.stringify([...new Set(loanOf.values())]))
    .all<{
      loan_id: number;
      collateral_asset: string | null;
      asset_type: number;
      collateral_asset_type: number;
      last_event_block: number | null;
    }>();
  const legs = await collateralLegsJson(
    env.DB,
    chainId,
    'loan',
    (loans.results ?? []).map((l) => ({
      id: l.loan_id,
      collateralAsset: l.collateral_asset,
      assetType: l.asset_type,
      collateralAssetType: l.collateral_asset_type,
      lastEventBlock: l.last_event_block,
    })),
  );
  for (const [offerId, loanId] of loanOf) {
    const answer = legs.get(loanId);
    if (answer) out.set(offerId, answer);
  }
  return out;
}

function toJson(
  row: OfferRow,
  positionFlow: PositionFlowJson | null,
  makerTerms: MakerTermsJson | null,
  collateralLegs: CollateralLegsJson,
): Record<string, unknown> {
  return {
    chainId: row.chain_id,
    offerId: row.offer_id,
    status: row.status,
    creator: row.creator,
    offerType: row.offer_type,
    lendingAsset: row.lending_asset,
    collateralAsset: row.collateral_asset,
    assetType: row.asset_type,
    collateralAssetType: row.collateral_asset_type,
    principalLiquidity: row.principal_liquidity,
    collateralLiquidity: row.collateral_liquidity,
    tokenId: row.token_id,
    collateralTokenId: row.collateral_token_id,
    quantity: row.quantity,
    collateralQuantity: row.collateral_quantity,
    amount: row.amount,
    amountMax: row.amount_max,
    amountFilled: row.amount_filled,
    interestRateBps: row.interest_rate_bps,
    interestRateBpsMax: row.interest_rate_bps_max,
    collateralAmount: row.collateral_amount,
    // #4537 — a basket offer's collateral legs (2-3 ERC-20s). `null` = single
    // collateral, stated by the columns above. For a basket those columns are
    // empty (zero address, zero amount) and this is the whole collateral:
    // `state: 'not-read'` = the legs are UNKNOWN until the indexer reads them,
    // never "no collateral". See collateralLegs.ts. On a basket loan's sale
    // listing these are the loan's legs (`saleListingLegs`).
    collateralLegs,
    // #2382 — null means UNKNOWN (not read yet), never "same as the floor".
    collateralAmountMax: row.collateral_amount_max ?? null,
    collateralAmountFilled: row.collateral_amount_filled ?? null,
    durationDays: row.duration_days,
    positionTokenId: row.position_token_id,
    prepayAsset: row.prepay_asset,
    useFullTermInterest: row.use_full_term_interest === 1,
    creatorRiskAndTermsConsent: row.creator_fallback_consent === 1,
    allowsPartialRepay: row.allows_partial_repay === 1,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    fillMode: row.fill_mode,
    isSaleVehicle: row.is_sale_vehicle === 1,
    isOffsetVehicle: row.is_offset_vehicle === 1,
    // #2528 — null means UNKNOWN (not read yet), never "not a refinance".
    refinanceTargetLoanId: row.refinance_target_loan_id ?? null,
    // #4734 — the date a borrower request must be repaid by, or 0 when it
    // names a term (`durationDays`). null = UNKNOWN (not read yet). On a
    // dated request `durationDays` is the term as of creation or the latest
    // fill; a fill binds the whole days left to `dueBy` at that fill.
    dueBy: row.due_by ?? null,
    // #3845 — the loan this offer was posted to take over, or null for an
    // ordinary offer. Only that loan's obligation handover can consume it.
    takeoverLoanId: row.takeover_loan_id ? row.takeover_loan_id : null,
    // #3205 — for an offer bound to a loan position (a lender-sale vehicle,
    // an offset vehicle, a refinance request): its kind, side, loan and
    // whether that side's position NFT moved since the offer opened. A moved
    // flow can never complete. `movedSinceOpened: null` = the indexer cannot
    // tell. `positionFlow: null` = bound to no position (or a refinance
    // target not read yet, which `refinanceTargetLoanId: null` states).
    positionFlow,
    // #3734 — whether the maker is current on the Terms, as the indexer reads
    // the on-chain record. `state: 'not-current'` = not fillable now, with
    // the reason; `unknown` = the record cannot be read (treat as not
    // fillable); `exempt` = a sale listing, never marked; `null` = not open.
    // A hint for lists: the contract preview decides at fill time.
    makerTerms,
    firstSeenBlock: row.first_seen_block,
    firstSeenAt: row.first_seen_at,
    updatedAt: row.updated_at,
  };
}

/**
 * GET /offers/stats?chainId=8453 (default 8453)
 * Returns counts per status + indexer cursor info.
 * Used by the homepage hero card and by the offer-book preloader to
 * decide whether to pull a fresh page or trust the cached payload.
 */
/** Statuses this endpoint publishes under their own name. Anything else
 *  a future indexer persists lands in `other`, so the published buckets
 *  always sum to the published `total`. */
const KNOWN_OFFER_STATUSES = new Set([
  'active',
  'accepted',
  'cancelled',
  'expired',
  'consumed_by_sale',
  'fullyFilled',
  'active_unknown_expiry',
]);

export async function handleOffersStats(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    // ONE SNAPSHOT (#2080): the counts and the ingest cursor they cite
    // come from one D1 batch, which D1 runs as a single transaction, so an
    // ingest committing between two separate reads can no longer pair
    // pre-ingest counts with a post-ingest cursor. See `/loans/stats`.
    const [counts, cursorRows] = await env.DB.batch([
      env.DB.prepare(
        // BOOKKEEPING ROWS ARE NOT OFFERS (#2069 review round 8).
        // Lender-sale and preclose-offset vehicles mint a temporary offer
        // row to carry the mechanics; migrations 0029 and 0031 flag them
        // precisely so they are excluded from anything a person reads, and
        // every other query in this file that faces a user already filters
        // them. This one did not — tolerable while it was an internal
        // aggregate, and not once the public transparency dashboard
        // renders it as the deployment's offer count, where a vehicle
        // inflates `total` and an open one inflates `active` too.
        // EXPIRY IS LAZY ON-CHAIN, so a lapsed GTT offer's row still reads
        // `status='active'` until some later event touches it — this file
        // documents that at the `/offers/active` handler, and that handler
        // offers `excludeExpired` precisely because of it. Grouping on the
        // raw status published a public "Active" count full of offers
        // nobody can fill, next to an "Expired" count that read ~0.
        //
        // Reclassified rather than dropped: the row is still a real offer
        // that really existed, so the lifetime `total` must not move. Only
        // which bucket it lands in changes. `expires_at = 0` is GTC — never
        // expires — and must not be swept in by a `<=` against now.
        //
        // A STUB'S ZERO IS NOT GTC (review round 20 P2). When the inline
        // `getOfferDetails` read fails, the ingest inserts the row without
        // an `expires_at` at all, so it takes the column DEFAULT — which
        // is 0, the same value that means "never expires". If healing keeps
        // failing past the offer's real deadline, an unfillable offer is
        // published as active for as long as that lasts, and the ingest
        // cursor advances regardless, so the wrong count sits beside
        // apparently fresh provenance. `is_stub = 1` is exactly "expiry
        // unknown" — healing flips it to 0 as it writes the real value —
        // so those rows get their own bucket instead of borrowing the GTC
        // meaning of a placeholder.
        `SELECT
           CASE
             WHEN status = 'active' AND is_stub = 1
               THEN 'active_unknown_expiry'
             WHEN status = 'active' AND expires_at != 0 AND expires_at <= ?
               THEN 'expired'
             ELSE status
           END AS status,
           COUNT(*) as n
         FROM offers
          WHERE chain_id = ? AND is_sale_vehicle = 0 AND is_offset_vehicle = 0
            AND takeover_loan_id = 0
          GROUP BY 1`,
      )
        // Bind order follows the SQL text, not the clause order you'd say
        // aloud: the `?` inside the CASE appears before the one in WHERE.
        .bind(Math.floor(Date.now() / 1000), chainId),
      // Note: chainIndexer.ts writes the cursor with `kind = 'diamond'`
      // (it scans the diamond's full event surface — offers + loans).
      // The earlier 'offers' literal was a stale split that never
      // matched, so this lookup returned null and the frontend showed
      // a permanent amber "indexer disconnected" badge.
      env.DB.prepare(
        `SELECT last_block, updated_at FROM indexer_cursor
         WHERE chain_id = ? AND kind = 'diamond'`,
      ).bind(chainId),
    ]);
    const cursor = (cursorRows.results?.[0] ?? null) as {
      last_block: number;
      updated_at: number;
    } | null;
    const tally: Record<string, number> = {
      active: 0,
      accepted: 0,
      cancelled: 0,
      expired: 0,
      // A normal terminal state for a range offer (filled, or dust
      // remainder). Seeded so it is always present in the response
      // rather than appearing only once one exists.
      fullyFilled: 0,
      // T-086 Round-8 §19.7e + Codex round-20 P2 — Scenario A
      // parallel-sale terminal. Without this bucket the public
      // `total` (used by dashboard / lifetime-metrics widgets) would
      // silently undercount every sold-before-acceptance offer.
      consumed_by_sale: 0,
      // Active on chain, but its expiry metadata never healed — so
      // whether it is still fillable is unknown. Named rather than
      // folded into `active`, which would assert a fillability nothing
      // has established (review round 20 P2).
      active_unknown_expiry: 0,
    };
    for (const row of (counts.results ?? []) as { status: string; n: number }[]) {
      tally[row.status] = row.n;
    }
    return jsonResponse({
      chainId,
      active: tally.active,
      accepted: tally.accepted,
      cancelled: tally.cancelled,
      expired: tally.expired,
      consumedBySale: tally.consumed_by_sale,
      // NAMED so `total` can be reconciled. `fullyFilled` is a normal
      // terminal state for a range offer, and `other` catches any status
      // this endpoint has not been taught yet — without them a reader
      // adding up the published buckets got less than the published
      // Total and had no way to find the difference, on a page whose
      // whole claim is that its figures can be checked.
      fullyFilled: tally.fullyFilled ?? 0,
      // Active on chain, expiry metadata never healed — so nothing has
      // established whether it is still fillable. Published under its
      // own name rather than counted as active (review round 20 P2).
      activeUnknownExpiry: tally.active_unknown_expiry ?? 0,
      other: Object.entries(tally)
        .filter(([k]) => !KNOWN_OFFER_STATUSES.has(k))
        .reduce((a, [, n]) => a + n, 0),
      // EVERY PERSISTED STATUS, for the same reason `/loans/stats`
      // sums every tally: a range offer that closes as fully filled (or
      // as dust) is persisted with status `fullyFilled`, and adding only
      // the five named statuses undercounted the book whenever any range
      // offer had completed. A category silently missing from a figure
      // labelled "Total" is exactly what the public dashboard exists to
      // prevent.
      //
      // NOT A LIFETIME TOTAL, and nothing here should be written as if
      // it were (review round 16 P2). `pruneOldCancelledOffers` deletes
      // cancelled rows past `CANCELLED_OFFER_RETENTION_DAYS` (30 by
      // default), so this figure and `cancelled` beside it both FALL as
      // old cancellations age out. That is deliberate — cancelled rows
      // exist so the dashboard's filter can render without a per-row RPC,
      // and they stop earning their storage once nobody is looking them
      // up — but it makes this a count of the records currently held,
      // not of every offer ever made. The dashboard states that next to
      // the figure; a durable lifetime counter would need its own
      // event-sourced aggregate and is not what this row set is.
      total: Object.values(tally).reduce((a, b) => a + b, 0),
      // Deploy provenance (version-metadata binding): every deploy —
      // Workers Builds auto-deploys and manual wrangler alike — mints a
      // new version id, so "is the merged code live?" is answerable
      // from this route alone. null in local dev (binding absent).
      // `versionCreatedAt` is when the VERSION was created (Cloudflare's
      // documented semantics) — a rollback re-points to an existing
      // version, so this is NOT necessarily when it reached production
      // (Codex #1252 r1).
      deploy: env.CF_VERSION_METADATA
        ? {
            versionId: env.CF_VERSION_METADATA.id,
            versionTag: env.CF_VERSION_METADATA.tag ?? null,
            versionCreatedAt: env.CF_VERSION_METADATA.timestamp ?? null,
          }
        : null,
      indexer: cursor
        ? {
            lastBlock: cursor.last_block,
            updatedAt: cursor.updated_at,
            // RPC read-diet PR 0 — the ingest mode's expected per-chain scan
            // cadence, so the no-WS fallback probe can size its rail-health
            // staleness window (design §4.1.1) instead of hard-coding one.
            // null = legacy inline scan / unknown → clients keep the polling
            // posture (fail-safe).
            scanCadenceSec: env.doIngestEnabled ? scanCadenceSec(chainId) : null,
          }
        : null,
    });
  } catch (err) {
    console.error('[offerRoutes] stats failed', redactedError(err));
    return jsonResponse({ error: 'stats-failed' }, 500);
  }
}


/**
 * GET /offers/markets?chainId=8453
 *
 * Rate Desk (#1129) — market discovery. Returns every DISTINCT
 * (lendingAsset, collateralAsset, durationDays) triple that has live
 * ERC-20/ERC-20 offers, with per-side live counts and best headline rates.
 * The desk's pair chips + tenor emphasis derive from THIS endpoint — never
 * from walking the paginated /offers/active feed, whose page cap would
 * silently drop markets (ProRateTerminalDesign.md §8, Codex #1128 round-4).
 *
 * Since Rate Desk phase 3 (#1131) the discovery set UNIONs the GASLESS
 * signed-offer book (Codex #1145 round-4 P2): a maker posting the FIRST
 * liquidity for a market as a signed order would otherwise never surface
 * in the desk's market picker — the signed book is only fetched AFTER a
 * market is selected, so signed-only depth in a market absent from this
 * list is undiscoverable. Active signed_offers rows (same freshness
 * predicate GET /signed-offers applies: status='active', GTC or unexpired
 * expires_at, plus an unlapsed signature deadline) group into the same
 * market triples; a market present in BOTH sources merges — counts sum
 * and best rates MIN/MAX across both — so activity ordering reflects the
 * whole book. Response shape is unchanged.
 *
 * Expired GTT rows are excluded (expiry is lazily enforced on-chain, so a
 * lapsed offer's row can still read status='active' — advertising a market
 * whose only rows are expired would point the desk at liquidity that cannot
 * be accepted and then render an empty book).
 *
 * ERC-20-only by construction (asset_type = 0 AND collateral_asset_type = 0):
 * NFT/1155 legs carry token identity and must not merge into a fungible
 * market row. Unhealed STUB rows are excluded too (is_stub = 0, Codex #1134
 * round-6 P2): when the inline getOfferDetails read fails, processOfferLogs
 * inserts a placeholder row with '0x' assets, asset_type 0 and
 * duration_days 0 — which wears the ERC-20 shape and would otherwise
 * aggregate into a fake ('0x','0x',0) market that the desk could advertise
 * and auto-select. (/offers/active market-scoped reads don't need the
 * predicate: any valid market filter — a 40-hex address or a 1..4385
 * durationDays — can never match a stub's placeholder values.)
 * Sale-vehicle offers are excluded — they are bookkeeping, not
 * quotable markets — and so are Preclose Option-3 OFFSET vehicles
 * (lender-style rows pinned to an existing loan; Codex #1134 round-5 P2 —
 * a market whose only row is an offset vehicle would get advertised and
 * auto-selected, then render an empty book). Rates are small integers
 * (bps), safe to aggregate in SQL.
 *
 * bestAskBps = MIN(lender interest_rate_bps)      — lender floor (offer_type 0)
 * bestBidBps = MAX(borrower interest_rate_bps_max) — borrower ceiling (offer_type 1)
 */
export async function handleOffersMarkets(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    // #1270 — a pure indexed read over the ingest-maintained
    // market_summary table (migration 0037): the union aggregate that
    // used to run here globally per request now runs only where
    // writes happen (the scan tail's touched-market sweep + the
    // signed-POST path — see marketSummary.ts), so per-request work
    // is O(top-N), not O(every distinct market a spammer fabricates).
    // Numbers are exact for every write-driven change; pure time
    // expiry (a GTT signed order lapsing with no other event) lags at
    // most one ingest-scan cadence — the same order of staleness the
    // desk's polling already tolerates.
    //
    // #1247 PAG-010 — discovery is still capped at the MARKETS_CAP
    // deepest markets with a `truncated` flag; real markets stay
    // reachable, spam falls off the tail. Deterministic tiebreak on
    // the market triple so equal-depth markets don't shuffle between
    // polls.
    const rows = await env.DB.prepare(
      `SELECT lending_asset, collateral_asset, duration_days,
              lender_offers, borrower_offers, best_ask_bps, best_bid_bps
         FROM market_summary
        WHERE chain_id = ?
        ORDER BY total DESC, lending_asset, collateral_asset, duration_days
        LIMIT ?`,
    )
      .bind(chainId, MARKETS_CAP + 1)
      .all<{
        lending_asset: string;
        collateral_asset: string;
        duration_days: number;
        lender_offers: number;
        borrower_offers: number;
        best_ask_bps: number | null;
        best_bid_bps: number | null;
      }>();
    const allRows = rows.results ?? [];
    const truncated = allRows.length > MARKETS_CAP;
    const kept = truncated ? allRows.slice(0, MARKETS_CAP) : allRows;
    const markets = kept.map((r) => ({
      lendingAsset: r.lending_asset,
      collateralAsset: r.collateral_asset,
      durationDays: r.duration_days,
      lenderOffers: r.lender_offers,
      borrowerOffers: r.borrower_offers,
      bestAskBps: r.best_ask_bps,
      bestBidBps: r.best_bid_bps,
    }));
    return jsonResponse({ chainId, markets, truncated });
  } catch (err) {
    console.error('[offerRoutes] markets failed', redactedError(err));
    return jsonResponse({ error: 'markets-failed' }, 500);
  }
}

/**
 * GET /offers/active?chainId=8453&limit=50&before=<offer_id>
 *     [&lendingAsset=0x..&collateralAsset=0x..&durationDays=30]
 *     [&excludeExpired=1&excludeSaleVehicles=1&excludeOffsetVehicles=1&excludeUnknownExpiry=1
 *      &excludeTakeoverOffers=1]
 * Returns the page of active offers. Newest-first.
 *
 * Rate Desk (#1129) — the optional market params scope the page to one
 * (pair, tenor) market server-side (riding `idx_offers_market`, migration
 * 0029). Without them this is a GLOBAL newest-first page capped at 200 rows,
 * which cannot honestly serve a per-market book fallback — a market whose
 * offers are older than the first page would render as missing liquidity.
 *
 * `excludeExpired=1` drops lazily-expired GTT rows (expiry is enforced
 * lazily on-chain, so a lapsed offer's row can still read status='active'),
 * and a request due by a date that is now too close for its interest
 * schedule;
 * `excludeSaleVehicles=1` drops lender-sale bookkeeping offers;
 * `excludeOffsetVehicles=1` drops Preclose Option-3 offset bookkeeping
 * offers (Codex #1134 round-5 P2); `excludeTakeoverOffers=1` drops offers
 * posted for one named loan's handover (#3845) — all opt-in flags (round-3 convention),
 * mirroring /loans/recent's excludeSaleVehicles, so existing consumers of
 * the unfiltered feed keep byte-identical behaviour. The desk's fallback
 * book passes all of them so non-book rows can't eat its bounded page-walk
 * budget.
 */
export async function handleOffersActive(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const limit = parseLimit(url.searchParams.get('limit'));
  const before = parseBefore(url.searchParams.get('before'));
  const market = parseMarketFilter(url);
  if (market === 'bad') {
    return jsonResponse({ error: 'bad-market-filter' }, 400);
  }
  const excludeExpired = url.searchParams.get('excludeExpired') === '1';
  const excludeSaleVehicles = url.searchParams.get('excludeSaleVehicles') === '1';
  const excludeOffsetVehicles =
    url.searchParams.get('excludeOffsetVehicles') === '1';
  // #3888 — a stub (`is_stub = 1`) is an offer whose expiry has not been
  // read yet: its `expires_at` is the column default 0, which would read
  // as "never expires". `/offers/stats` counts these as
  // `activeUnknownExpiry`; a caller who asks for a book of offers known to
  // be fillable leaves them out with this flag.
  const excludeUnknownExpiry = url.searchParams.get('excludeUnknownExpiry') === '1';
  const excludeTakeoverOffers =
    url.searchParams.get('excludeTakeoverOffers') === '1';
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const conds: string[] = [`chain_id = ?`, `status = 'active'`];
    const binds: (number | string)[] = [chainId];
    if (before) {
      conds.push('offer_id < ?');
      binds.push(before);
    }
    if (market.lendingAsset) {
      conds.push('lending_asset = ?');
      binds.push(market.lendingAsset);
    }
    if (market.collateralAsset) {
      conds.push('collateral_asset = ?');
      binds.push(market.collateralAsset);
    }
    if (market.durationDays !== null) {
      // #4734 — an offer is in the tenor of its term now: a due-by request
      // the indexer has read the date of, the whole days left to it.
      conds.push(`${storedTermAtSql('', '?')} = ?`);
      binds.push(Math.floor(Date.now() / 1000), market.durationDays);
    }
    if (excludeExpired) {
      // Same predicate /offers/markets applies: 0 = GTC (never expires).
      conds.push('(expires_at = 0 OR expires_at > ?)');
      binds.push(Math.floor(Date.now() / 1000));
      // A dated request whose term no longer admits its interest schedule is
      // past taking in the same way: time alone ended it.
      conds.push(storedTakeableSql('', '?'));
      binds.push(Math.floor(Date.now() / 1000));
    }
    if (excludeSaleVehicles) {
      conds.push('is_sale_vehicle = 0');
    }
    if (excludeOffsetVehicles) {
      conds.push('is_offset_vehicle = 0');
    }
    if (excludeUnknownExpiry) {
      conds.push('is_stub = 0');
    }
    if (excludeTakeoverOffers) {
      // #3845 — an offer posted for one named loan's handover; never
      // fillable from the book.
      conds.push('takeover_loan_id = 0');
    }
    const stmt = env.DB.prepare(
      `SELECT * FROM offers
       WHERE ${conds.join(' AND ')}
       ORDER BY offer_id DESC LIMIT ?`,
    ).bind(...binds, limit);
    const rows = await stmt.all<OfferRow>();
    const offers = await toJsonRows(env, chainId, rows.results ?? []);
    const next =
      offers.length === limit && offers.length > 0
        ? (offers[offers.length - 1] as { offerId: number }).offerId
        : null;
    return jsonResponse({ chainId, offers, nextBefore: next });
  } catch (err) {
    console.error('[offerRoutes] active failed', redactedError(err));
    return jsonResponse({ error: 'active-failed' }, 500);
  }
}

/**
 * GET /offers/:id?chainId=8453
 * Returns a single offer regardless of status. 404 when unknown.
 */
export async function handleOfferById(
  req: Request,
  env: Env,
  offerIdRaw: string,
): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const offerId = Number.parseInt(offerIdRaw, 10);
  if (!Number.isFinite(offerId) || offerId < 0) {
    return jsonResponse({ error: 'bad-offer-id' }, 400);
  }
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const row = await env.DB.prepare(
      `SELECT * FROM offers WHERE chain_id = ? AND offer_id = ?`,
    )
      .bind(chainId, offerId)
      .first<OfferRow>();
    if (!row) return jsonResponse({ error: 'not-found' }, 404);
    return jsonResponse((await toJsonRows(env, chainId, [row]))[0]);
  } catch (err) {
    console.error('[offerRoutes] byId failed', redactedError(err));
    return jsonResponse({ error: 'byId-failed' }, 500);
  }
}

/** #3623 — how many nearest counterparties `/offers/:id/nearest` serves by
 *  default, and at most. */
const NEAREST_DEFAULT = 5;
const NEAREST_MAX = 10;

/**
 * GET /offers/:id/nearest?chainId=8453&limit=5
 *
 * #3623 — for an open offer, the open offers on the other side of its pair
 * that sit closest to it, so a maker whose offer is not matching can be told
 * what keeps it apart. Only an open token-for-token offer that is not bound
 * to a loan (a sale or offset vehicle) is served; any other offer answers
 * `eligible: false` with the reason, never an empty list that would read as
 * "nothing on the other side".
 * A basket offer (#4537, collateral legs in place of one collateral asset)
 * has no pair, so it answers `reason: 'basket'`.
 *
 * Candidates are the open, unexpired, token-for-token offers of the other
 * side on the same two assets, not bound to a loan and not from the same
 * wallet (the protocol never matches a wallet with itself). They are ranked
 * by how far their rate range sits from this offer's (0 where the two
 * ranges meet), then by how far their term is from this offer's, newest
 * first on a tie. `oppositeOpen` counts every such candidate, so the reader
 * can say how many stand behind the ones served.
 *
 * This is a CACHE ranking, never a verdict: it holds no interest cadence,
 * prepay-listing or price-guard terms, and no risk read. The app reads each
 * candidate from the chain and asks the protocol's own match preview before
 * it names the gap.
 */
export async function handleOfferNearest(req: Request, env: Env, offerIdRaw: string): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const offerId = Number.parseInt(offerIdRaw, 10);
  if (!Number.isFinite(offerId) || offerId <= 0) {
    return jsonResponse({ error: 'bad-offer-id' }, 400);
  }
  const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, NEAREST_MAX) : NEAREST_DEFAULT;
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const me = await env.DB.prepare(`SELECT * FROM offers WHERE chain_id = ? AND offer_id = ?`).bind(chainId, offerId).first<OfferRow>();
    if (!me) return jsonResponse({ error: 'not-found' }, 404);
    const now = Math.floor(Date.now() / 1000);
    const ineligible =
      me.status !== 'active'
        ? 'not-open'
        : me.expires_at !== 0 && me.expires_at <= now
          ? 'expired'
          : me.asset_type !== 0 || me.collateral_asset_type !== 0
            ? 'not-erc20'
            : isBasketCollateral(me.collateral_asset)
              ? 'basket'
            : me.is_sale_vehicle === 1 || me.is_offset_vehicle === 1
              ? 'loan-bound'
              : null;
    if (ineligible !== null) {
      return jsonResponse({ chainId, offerId, eligible: false, reason: ineligible });
    }
    const { rows: found, count } = await nearestOpposite(env, {
      chainId,
      side: me.offer_type === 0 ? 1 : 0,
      lendingAsset: me.lending_asset,
      collateralAsset: me.collateral_asset,
      exclude: me.creator,
      rateMin: me.interest_rate_bps,
      rateMax: Math.max(me.interest_rate_bps, me.interest_rate_bps_max),
      // #4734 — a dated request is placed by its term now.
      durationDays: offerTermNow({ durationDays: me.duration_days, dueBy: me.due_by }, now),
      term: 'distance',
      now,
      limit,
    });
    const json = await toJsonRows(env, chainId, found);
    const candidates = json.map((o, i) => ({ ...o, rateGapBps: found[i].rate_gap }));
    return jsonResponse({ chainId, offerId, eligible: true, candidates, oppositeOpen: count });
  } catch (err) {
    console.error('[offerRoutes] nearest failed', redactedError(err));
    return jsonResponse({ error: 'nearest-failed' }, 500);
  }
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** The rate ceiling an Auto-lend slot states: it takes any rate at or above
 *  its lowest, so the range it meets runs this high. */
const RATE_UNBOUNDED = 1_000_000_000;

/**
 * GET /intents/nearest?chainId=8453&owner=0x..&lending=0x..&collateral=0x..&minRateBps=500&maxDurationDays=30&limit=5
 *
 * #3660 — for an Auto-lend slot (a standing lend intent), the open borrow
 * requests on its pair that sit closest to its terms, so its owner can be
 * told what keeps it from lending. The slot's terms come from the chain
 * through the caller; this index holds no intents. Ranked by the same rule
 * as `/offers/:id/nearest` ({@link nearestOpposite}): the rate gap below the
 * slot's lowest rate, then how far a request's term runs past the slot's
 * longest. `oppositeOpen` counts every open request on the pair. A CACHE
 * ranking, never a verdict: the app asks the protocol's own intent preview
 * for each request before it names a gap.
 */
export async function handleIntentNearest(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const p = url.searchParams;
  const owner = p.get('owner') ?? '';
  const lending = p.get('lending') ?? '';
  const collateral = p.get('collateral') ?? '';
  if (!ADDRESS.test(owner) || !ADDRESS.test(lending) || !ADDRESS.test(collateral)) return jsonResponse({ error: 'bad-address' }, 400);
  // A pair slot never fills a basket request, and a basket slot is matched by
  // the assets it accepts and their caps, which this read does not take.
  if (isBasketCollateral(collateral)) return jsonResponse(BASKET_NOT_A_PAIR, 400);
  const minRate = Number(p.get('minRateBps'));
  const maxDays = Number(p.get('maxDurationDays'));
  if (!Number.isSafeInteger(minRate) || minRate < 0 || !Number.isSafeInteger(maxDays) || maxDays < 0) return jsonResponse({ error: 'bad-terms' }, 400);
  const rawLimit = Number.parseInt(p.get('limit') ?? '', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, NEAREST_MAX) : NEAREST_DEFAULT;
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const { rows: found, count } = await nearestOpposite(env, {
      chainId,
      side: 1,
      lendingAsset: lending,
      collateralAsset: collateral,
      exclude: owner,
      rateMin: minRate,
      rateMax: RATE_UNBOUNDED,
      durationDays: maxDays,
      term: 'over',
      now: Math.floor(Date.now() / 1000),
      limit,
    });
    const json = await toJsonRows(env, chainId, found);
    const candidates = json.map((o, i) => ({ ...o, rateGapBps: found[i].rate_gap }));
    return jsonResponse({ chainId, candidates, oppositeOpen: count });
  } catch (err) {
    console.error('[offerRoutes] intent nearest failed', redactedError(err));
    return jsonResponse({ error: 'nearest-failed' }, 500);
  }
}

/**
 * GET /offers/by-creator/:addr?chainId=8453&limit=50&before=<offer_id>
 * Returns every offer the wallet created, regardless of status.
 * Powers the wallet-menu "My Offers" view.
 */
export async function handleOffersByCreator(
  req: Request,
  env: Env,
  addrRaw: string,
): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const limit = parseLimit(url.searchParams.get('limit'));
  const before = parseBefore(url.searchParams.get('before'));
  const addr = addrRaw.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) {
    return jsonResponse({ error: 'bad-address' }, 400);
  }
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const stmt = before
      ? env.DB.prepare(
          `SELECT * FROM offers
           WHERE chain_id = ? AND creator = ? AND offer_id < ?
           ORDER BY offer_id DESC LIMIT ?`,
        ).bind(chainId, addr, before, limit)
      : env.DB.prepare(
          `SELECT * FROM offers
           WHERE chain_id = ? AND creator = ?
           ORDER BY offer_id DESC LIMIT ?`,
        ).bind(chainId, addr, limit);
    const rows = await stmt.all<OfferRow>();
    const offers = await toJsonRows(env, chainId, rows.results ?? []);
    const next =
      offers.length === limit && offers.length > 0
        ? (offers[offers.length - 1] as { offerId: number }).offerId
        : null;
    return jsonResponse({ chainId, creator: addr, offers, nextBefore: next });
  } catch (err) {
    console.error('[offerRoutes] byCreator failed', redactedError(err));
    return jsonResponse({ error: 'byCreator-failed' }, 500);
  }
}

/**
 * GET /offers/by-current-holder/:addr?chainId=8453&limit=50&before=<offer_id>
 *
 * Returns the OPEN offers (status `active`, expired or not) whose
 * creator-position NFT `addr` CURRENTLY holds. Pure D1 lookup on the
 * `creator_current_owner` column maintained by chainIndexer.ts's ERC721
 * Transfer handler. Covers secondary-market recipients whose `creator`
 * wouldn't match the connected wallet — unlike `/offers/by-creator/:addr`
 * which filters on the immutable `creator` column.
 *
 * The same set as the on-chain `MetricsFacet.getUserPositionOffers(user)`,
 * which this pairs with for the rare case where the indexer's cursor hasn't
 * caught up to the latest Transfer: the contract drops an offer from that
 * view when it stops being an offer (accepted, cancelled, filled into a
 * sale), so this route does too (#2757). Until #2757 it returned every
 * status, including an accepted offer whose position token now belongs to a
 * loan, and relied on each caller to filter.
 */
export async function handleOffersByCurrentHolder(
  req: Request,
  env: Env,
  addrRaw: string,
): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const limit = parseLimit(url.searchParams.get('limit'));
  const before = parseBefore(url.searchParams.get('before'));
  const addr = addrRaw.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) {
    return jsonResponse({ error: 'bad-address' }, 400);
  }
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const stmt = before
      ? env.DB.prepare(
          `SELECT * FROM offers
           WHERE chain_id = ? AND creator_current_owner = ? AND status = 'active' AND offer_id < ?
           ORDER BY offer_id DESC LIMIT ?`,
        ).bind(chainId, addr, before, limit)
      : env.DB.prepare(
          `SELECT * FROM offers
           WHERE chain_id = ? AND creator_current_owner = ? AND status = 'active'
           ORDER BY offer_id DESC LIMIT ?`,
        ).bind(chainId, addr, limit);
    const rows = await stmt.all<OfferRow>();
    const offers = await toJsonRows(env, chainId, rows.results ?? []);
    const next =
      offers.length === limit && offers.length > 0
        ? (offers[offers.length - 1] as { offerId: number }).offerId
        : null;
    return jsonResponse({ chainId, address: addr, offers, nextBefore: next });
  } catch (err) {
    console.error('[offerRoutes] byCurrentHolder failed', redactedError(err));
    return jsonResponse({ error: 'byCurrentHolder-failed' }, 500);
  }
}

/**
 * GET /offers/recent?chainId=8453&limit=50&before=<offer_id>
 *
 * Cross-status recent feed: returns the most recent N offers
 * regardless of state (active / accepted / cancelled / expired) so
 * the Analytics page can render a "Recent offer activity" list
 * without falling back to a chain log scan + multicall storm. Newest
 * first by offer_id (the on-chain create-counter, monotonic).
 *
 * The legacy frontend path (`useRecentOffers` via `useLogIndex` →
 * `getOffer` multicall) stays available as the no-indexer fallback;
 * this endpoint is the indexer-first happy path.
 */
export async function handleOffersRecent(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const limit = parseLimit(url.searchParams.get('limit'));
  const before = parseBefore(url.searchParams.get('before'));
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const stmt = before
      ? env.DB.prepare(
          `SELECT * FROM offers
           WHERE chain_id = ? AND offer_id < ?
           ORDER BY offer_id DESC LIMIT ?`,
        ).bind(chainId, before, limit)
      : env.DB.prepare(
          `SELECT * FROM offers
           WHERE chain_id = ?
           ORDER BY offer_id DESC LIMIT ?`,
        ).bind(chainId, limit);
    const rows = await stmt.all<OfferRow>();
    const offers = await toJsonRows(env, chainId, rows.results ?? []);
    const next =
      offers.length === limit && offers.length > 0
        ? (offers[offers.length - 1] as { offerId: number }).offerId
        : null;
    return jsonResponse({ chainId, offers, nextBefore: next });
  } catch (err) {
    console.error('[offerRoutes] recent failed', redactedError(err));
    return jsonResponse({ error: 'recent-failed' }, 500);
  }
}

/**
 * Preflight echo for /offers/* — returns the open CORS shape so the
 * browser doesn't get rejected when posting from a non-allow-list
 * origin. Offer reads have no auth, so blanket allow is safe.
 */
export function handleOffersPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

/** Rate Desk (#1129) — optional (pair, tenor) market scoping. Addresses are
 *  stored lowercase at ingest; malformed values are a 400, never a silent
 *  unfiltered fallback. Mirrors loanRoutes' helper (file-local per the
 *  existing parser convention in these route files). */
type MarketFilter = {
  lendingAsset: string | null;
  collateralAsset: string | null;
  durationDays: number | null;
};
function parseMarketFilter(url: URL): MarketFilter | 'bad' {
  const out: MarketFilter = { lendingAsset: null, collateralAsset: null, durationDays: null };
  for (const key of ['lendingAsset', 'collateralAsset'] as const) {
    const raw = url.searchParams.get(key);
    if (raw === null) continue;
    const addr = raw.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(addr)) return 'bad';
    out[key] = addr;
  }
  const rawDays = url.searchParams.get('durationDays');
  if (rawDays !== null) {
    const n = Number(rawDays);
    // Upper bound is the contracts' hard governance ceiling:
    // `LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL` (contractBounds)
    // — `ConfigFacet.setMaxOfferDurationDays` range-bounds every value to it,
    // so no offer/loan can ever carry a longer tenor. Anything above is
    // clearly malformed input, never a tenor the contracts could allow
    // (Codex #1134 round-5 P2 — the earlier 3650 under-shot the ceiling).
    if (!Number.isInteger(n) || n < 1 || n > MAX_OFFER_DURATION_DAYS_CEIL) return 'bad';
    out.durationDays = n;
  }
  return out;
}

function parseLimit(raw: string | null): number {
  if (!raw) return DEFAULT_PAGE_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PAGE_LIMIT;
  return Math.min(n, MAX_PAGE_LIMIT);
}

function parseBefore(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}
