/**
 * #4147 — the lend book read for the Rate Desk market view.
 *
 *   GET /market/lend-book?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *     → `LendBookAnswer` (`@vaipakam/lib/lendBookAnswer`)
 *
 * With termDays=1..365, return only the Auto-lend allocation for that exact
 * duration, using the same caps, freshness checks and privacy boundaries.
 *
 * One pair's lending sources as the index last recorded them, each turned
 * into ladder levels per term range by the rules in the shared answer
 * module, and each stated on its own:
 *   - Auto-lend: the pair's active slots and their owners' lending balances
 *     (`autoLendBook.ts`). Owners are read to count each balance once and
 *     never leave this function.
 *   - On-book lender offers: open, unexpired, ERC-20 on both legs, not a sale
 *     or offset vehicle, expiry known; the unfilled amount.
 *   - Signed lender offers: open, unexpired, past any reorg re-read; the
 *     unfilled amount.
 *
 * Until the chain's Auto-lend book is seeded from history the answer is
 * `lend-book-building` (503), never a thin book. While any row it reads
 * holds an event past the scan cursor (a pass in progress, or one stopped
 * part-way), the answer is `lend-book-catching-up` (503): every figure is
 * stated as of the cursor, so none may come from a later block. A source with more rows
 * than its cap is answered `too-many` rather than from part of it.
 *
 * Windows, expiries and terms are judged at the later of the server clock and
 * the chain time the index holds, so a server clock behind the chain cannot
 * show what the chain already treats as closed. `indexBehind` states when the
 * index's caught-up time is old, so the app can say the figures may miss
 * later events.
 */
import { signedUnexpiredSql } from '@vaipakam/lib/offerTermSql';
import { signedOfferUnexpired } from '@vaipakam/lib/signedOfferEnd';
import { signedOfferPublicSql } from './signedOfferPublic';
import { type Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import {
  AUTO_LEND_BOOK_ALLOCATION,
  AUTO_LEND_BOOK_NOTICE,
  LEND_BOOK_SOURCE,
  autoLendRanges,
  slotLongestAt,
  offerRanges,
  type BookSlot,
  type LendBookAnswer,
  type OfferPart,
  type OfferRow,
} from '@vaipakam/lib/lendBookAnswer';
import { chainNotServed, requestedChainId } from './servedChain';
import { CURSOR_KIND } from './chainIndexer';
import { isBasketCollateral } from './pairScope';
import { BOOK_SEED_CURSOR_KIND, instantConsentLive } from './autoLendBook';
import { INGESTED_BEFORE_TIME_KIND } from './rewardLoopLedger';
import { INDEX_STALE_AFTER_SEC } from './lenderWaitRoutes';

/** The most active slots one pair is answered from. The contracts allow 16
 *  active slots per owner and lending asset, so this is hundreds of lenders. */
export const BOOK_READ_CAP = 5_000;
/** The most open lender offers, of each book, one pair is answered from. */
export const OFFER_READ_CAP = 5_000;

const ASSET_RE = /^0x[0-9a-fA-F]{40}$/;

export function json(body: unknown, status = 200, cache = 'public, max-age=30'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache,
    },
  });
}

export function handleLendBookPreflight(): Response {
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

/**
 * The answer held back while an open lender offer's figures have no known
 * block (`last_event_block` NULL, counted as `unread_offers` by each route's
 * state read). Such a row was written from an unpinned read, which may already
 * hold an edit or a fill past the scan cursor, and no event or pinned read has
 * written it since. MAX() over `last_event_block` skips a NULL, so the routes
 * count these rows apart. Stub rows are left out of every read and so of the
 * count.
 */
export function offerReadUnplaced(route: 'lend-book' | 'asset-depth'): Response {
  return json(
    {
      error: `${route}-offer-unplaced`,
      reason:
        'An open offer was recorded from a read whose block is not known, so its figures may be later than the block the index has scanned. The figures are held back until the index reads that offer again at a scanned block.',
    },
    503,
    'no-store',
  );
}

interface SlotDbRow {
  owner: string;
  slot: number;
  min_rate_bps: number;
  link_kind: number | null;
  max_exposure: string;
  live: string | null;
  min_fill: string;
  max_duration_days: number;
  lend_until: number | null;
  instant_fills: number | null;
  instant_block: number | null;
  instant_log: number | null;
  terms_block: number | null;
  terms_log: number | null;
}

interface BookOfferDbRow {
  interest_rate_bps: number;
  /** The offer's market link (0 = fixed); null = not recorded. */
  link_kind: number | string | null;
  duration_days: number;
  amount_max: string;
  amount_filled: string;
  expires_at: number;
}
interface SignedOfferDbRow {
  interest_rate_bps: number;
  /** The order's market link, from its signed JSON (0 = fixed); null = absent. */
  link_kind: number | string | null;
  duration_days: number;
  amount: string;
  amount_max: string;
  filled_amount: string;
  expires_at: number;
  deadline: number;
}

/**
 * Whether an offer's rate is only a floor: linked to a market rate, or its link
 * not recorded. Only a recorded 0 is a fixed rate the running totals may add.
 */
export function offerLinked(v: number | string | null): boolean {
  if (v === null) return true;
  const n = Number(v);
  return !Number.isInteger(n) || n !== 0;
}

/** One offer book as levels, or `too-many` when the read reached its cap. */
function offerPart(read: number, rows: OfferRow[]): OfferPart {
  if (read > OFFER_READ_CAP) return { state: 'too-many', cap: OFFER_READ_CAP };
  const ranges = offerRanges(rows);
  return { state: 'shown', count: ranges.reduce((t, r) => t + r.count, 0), ranges };
}

export function bookSlotOf(r: SlotDbRow): BookSlot {
  return {
    owner: r.owner,
    slot: r.slot,
    minRateBps: r.min_rate_bps,
    linked: (r.link_kind ?? 0) !== 0,
    maxExposure: BigInt(r.max_exposure),
    live: BigInt(r.live ?? '0'),
    minFill: BigInt(r.min_fill),
    maxDurationDays: r.max_duration_days,
    lendUntil: r.lend_until ?? 0,
    instant: instantConsentLive(r),
  };
}

export async function handleLendBook(req: Request, env: Env): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const days = url.searchParams.get('termDays');
  if (days !== null && (!/^[1-9]\d{0,2}$/.test(days) || Number(days) > 365 || url.searchParams.getAll('termDays').length !== 1))
    return json({ error: 'bad-term-days' }, 400);
  const lending = url.searchParams.get('lendingAsset');
  const collateral = url.searchParams.get('collateralAsset');
  if (!lending || !ASSET_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  if (!collateral || !ASSET_RE.test(collateral)) return json({ error: 'bad-collateral-asset' }, 400);
  // #4537 — the zero address is no collateral asset: the book's rows under it
  // are the owners' basket slots on the lending asset, which accept two or
  // three assets each. Read as a pair, they would show as lending against an
  // asset at address zero, so the pair read refuses it by name.
  if (isBasketCollateral(collateral)) {
    return json(
      {
        error: 'basket-slots-not-a-pair',
        reason: 'The zero address keys basket slots, which accept two or three collateral assets each; they are not a lending pair.',
      },
      400,
    );
  }
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const lendingAsset = lending.toLowerCase();
  const collateralAsset = collateral.toLowerCase();
  try {
    // One batch, so the slots, balances and the block they are known through
    // are one consistent read.
    // The server clock is the floor for expiry in the reads; the chain time,
    // read in the same batch, can only move the judged time later, so the
    // offers are filtered again below at the judged time.
    const judgedFloor = Math.floor(Date.now() / 1000);
    const [stateRes, slotRes, balanceRes, offerRes, signedRes] = await env.DB.batch([
      // takeable-term: lender orders only (offer_type 0), which are never dated.
      env.DB.prepare(
        `SELECT c.last_block AS last_block,
                (SELECT a.block_at FROM activity_events a
                  WHERE a.chain_id = c.chain_id AND a.block_number <= c.last_block AND a.block_at IS NOT NULL
                  ORDER BY a.block_number DESC LIMIT 1) AS chain_time,
                (SELECT 1 FROM indexer_cursor s WHERE s.chain_id = c.chain_id AND s.kind = ?1) AS seeded,
                (SELECT w.last_block FROM indexer_cursor w WHERE w.chain_id = c.chain_id AND w.kind = ?2) AS ingested_before,
                MAX(
                  COALESCE((SELECT MAX(x.last_event_block) FROM auto_lend_slot x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?5 AND x.collateral_asset = ?6), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM lending_balance x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?5), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM offers x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?5 AND x.collateral_asset = ?6), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM signed_offers x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?5 AND x.collateral_asset = ?6
                               AND ${signedOfferPublicSql('x')}), -1)
                ) AS written_through,
                (SELECT COUNT(*) FROM offers u
                  WHERE u.chain_id = c.chain_id AND u.lending_asset = ?5 AND u.collateral_asset = ?6
                    AND u.offer_type = 0 AND u.status = 'active' AND u.is_stub = 0
                    AND u.last_event_block IS NULL) AS unread_offers,
                (SELECT COUNT(*) FROM signed_offers r
                  WHERE r.chain_id = c.chain_id AND r.lending_asset = ?5 AND r.collateral_asset = ?6
                    AND r.offer_type = 0 AND r.status = 'active' AND r.replay_pending_through IS NOT NULL
                    AND r.asset_type = 0 AND r.collateral_asset_type = 0
                    AND ${signedUnexpiredSql('r.', '?7')}
                    AND ${signedOfferPublicSql('r')}) AS signed_replay_pending
           FROM indexer_cursor c
          WHERE c.chain_id = ?3 AND c.kind = ?4`,
      ).bind(BOOK_SEED_CURSOR_KIND, INGESTED_BEFORE_TIME_KIND, chainId, CURSOR_KIND, lendingAsset, collateralAsset, judgedFloor),
      env.DB.prepare(
        `SELECT owner, slot, min_rate_bps, link_kind, max_exposure, live, min_fill, max_duration_days,
                lend_until, instant_fills, instant_block, instant_log, terms_block, terms_log
           FROM auto_lend_slot
          WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3 AND active = 1
          LIMIT ?4`,
      ).bind(chainId, lendingAsset, collateralAsset, BOOK_READ_CAP + 1),
      env.DB.prepare(
        `SELECT b.owner AS owner, b.balance AS balance
           FROM lending_balance b
          WHERE b.chain_id = ?1 AND b.lending_asset = ?2
            AND b.owner IN (SELECT s.owner FROM auto_lend_slot s
                             WHERE s.chain_id = ?1 AND s.lending_asset = ?2 AND s.collateral_asset = ?3 AND s.active = 1)`,
      ).bind(chainId, lendingAsset, collateralAsset),
      env.DB.prepare(
        // stored-term: lender offers only (offer_type 0), which are never dated.
        `SELECT interest_rate_bps, link_kind, duration_days, amount_max, amount_filled, expires_at
           FROM offers
          WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3
            AND offer_type = 0 AND status = 'active'
            AND asset_type = 0 AND collateral_asset_type = 0
            AND is_sale_vehicle = 0 AND is_offset_vehicle = 0 AND is_stub = 0
            AND (expires_at = 0 OR expires_at > ?4)
          LIMIT ?5`,
      ).bind(chainId, lendingAsset, collateralAsset, judgedFloor, OFFER_READ_CAP + 1),
      env.DB.prepare(
        // stored-term: lender orders only (offer_type 0), which are never dated.
        // takeable-term: the same.
        `SELECT interest_rate_bps, json_extract(order_json, '$.linkKind') AS link_kind,
                duration_days, amount, amount_max, filled_amount, expires_at, deadline
           FROM signed_offers
          WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3
            AND offer_type = 0 AND status = 'active' AND replay_pending_through IS NULL
            AND asset_type = 0 AND collateral_asset_type = 0
            AND ${signedUnexpiredSql('', '?4')}
            AND ${signedOfferPublicSql('')}
          LIMIT ?5`,
      ).bind(chainId, lendingAsset, collateralAsset, judgedFloor, OFFER_READ_CAP + 1),
    ]);
    const state = stateRes.results?.[0] as
      | {
          last_block: number;
          chain_time: number | null;
          seeded: number | null;
          ingested_before: number | null;
          written_through: number;
          unread_offers: number;
          signed_replay_pending: number;
        }
      | undefined;
    if (!state || state.seeded !== 1) {
      return json(
        {
          error: 'lend-book-building',
          reason: 'The Auto-lend book for this network is still being filled from the events already indexed, so a ladder now could leave slots out.',
        },
        503,
        'no-store',
      );
    }
    // The scan writes these rows block by block and moves its cursor only
    // when its window is done, so mid-pass (or after a pass that stopped
    // part-way) a row can hold an event later than the cursor. The answer is
    // stated as of the cursor, so it is withheld until the cursor reaches
    // every event the rows hold, never shown as facts at a block they are not.
    if (state.written_through > state.last_block) {
      return json(
        {
          error: 'lend-book-catching-up',
          reason: 'The index has recorded events past the block it has finished scanning, so the figures are held back until the scan reaches them.',
        },
        503,
        'no-store',
      );
    }
    if (state.unread_offers > 0) return offerReadUnplaced('lend-book');
    const now = Math.floor(Date.now() / 1000);
    const judgedAt = Math.max(now, judgedFloor, state.chain_time ?? 0);
    const slots = (slotRes.results ?? []) as SlotDbRow[];
    const offerRows = (offerRes.results ?? []) as BookOfferDbRow[];
    const signedRows = (signedRes.results ?? []) as SignedOfferDbRow[];
    const balances = new Map<string, bigint>();
    for (const b of (balanceRes.results ?? []) as { owner: string; balance: string }[]) balances.set(b.owner, BigInt(b.balance));
    // Optional exact-term view. Filter BEFORE allocating each shared balance.
    // Filtering a precomputed range would strand money on shorter slots.
    if (days !== null) {
      if (slots.length > BOOK_READ_CAP) return json({ error: 'too-many' }, 503, 'no-store');
      const termDays = Number(days);
      const serving = slots.map(bookSlotOf).filter((s) => slotLongestAt(s, judgedAt) >= termDays);
      // Every eligible slot serves the first range. Use its allocation once.
      const { levels, total, lenders } = autoLendRanges(serving, balances, judgedAt)[0]!;
      return json({
        chainId, lendingAsset, collateralAsset, termDays, judgedAt,
        asOf: { block: state.last_block, chainTime: state.chain_time },
        indexBehind: state.ingested_before === null || now - state.ingested_before > INDEX_STALE_AFTER_SEC,
        allocation: AUTO_LEND_BOOK_ALLOCATION, levels, total, lenders,
      });
    }
    const answer: LendBookAnswer = {
      chainId,
      lendingAsset,
      collateralAsset,
      notice: AUTO_LEND_BOOK_NOTICE,
      source: LEND_BOOK_SOURCE,
      allocation: AUTO_LEND_BOOK_ALLOCATION,
      asOf: { block: state.last_block, chainTime: state.chain_time },
      judgedAt,
      indexBehind: state.ingested_before === null || now - state.ingested_before > INDEX_STALE_AFTER_SEC,
      autoLend:
        slots.length > BOOK_READ_CAP
          ? { state: 'too-many', cap: BOOK_READ_CAP }
          : { state: 'shown', activeSlots: slots.length, ranges: autoLendRanges(slots.map(bookSlotOf), balances, judgedAt) },
      offers: offerPart(
        offerRows.length,
        offerRows
          .filter((r) => r.expires_at === 0 || r.expires_at > judgedAt)
          .map((r) => ({
            rateBps: r.interest_rate_bps,
            termDays: r.duration_days,
            remaining: BigInt(r.amount_max) - BigInt(r.amount_filled),
            linked: offerLinked(r.link_kind),
          })),
      ),
      // Orders a reorg rebuild kept, whose fills and cancellations the
      // replay has not re-read: the signed book leaves them out, so the
      // source is stated as not shown rather than summed without them (the
      // signed-offer book counts them the same way, #3411).
      signed:
        state.signed_replay_pending > 0
          ? { state: 'replay-pending', count: state.signed_replay_pending }
          : offerPart(
              signedRows.length,
              signedRows
                .filter((r) => signedOfferUnexpired(r.expires_at, r.deadline, judgedAt))
                .map((r) => ({
                  rateBps: r.interest_rate_bps,
                  termDays: r.duration_days,
                  // A zero range ceiling is a single-value order: its amount.
                  remaining: BigInt(r.amount_max === '0' ? r.amount : r.amount_max) - BigInt(r.filled_amount),
                  linked: offerLinked(r.link_kind),
                })),
            ),
    };
    return json(answer);
  } catch (err) {
    console.error('[lendBook] read failed', redactedError(err));
    return json({ error: 'lend-book-failed' }, 500, 'no-store');
  }
}
