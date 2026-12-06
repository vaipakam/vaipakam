/**
 * #4160 — a lender's turn among the Auto-lend slots at its rate on one pair.
 *
 *   GET /market/lender-turns?chainId=&lendingAsset=0x..&collateralAsset=0x..&owner=0x..
 *     → `LenderTurnsAnswer` (`@vaipakam/lib/lenderTurnsAnswer`)
 *   GET /market/offer-turns?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *     → `OfferTurnsAnswer`: each open lender offer's waiting-since time, for
 *       the instant-borrow chooser's turn order
 *
 * For each of `owner`'s active slots on the pair: its waiting-since time (the
 * later of the owner's lending balance's time and the slot's terms time, the
 * rule `LibLendingBalance.fillWaitingSince` states at a fill), and its place
 * among the open slots at the same rate. Other lenders are counted, never
 * named. A time the index does not hold is answered as unknown.
 *
 * Gated like the lend book (`lendBookRoute.ts`): until the chain's Auto-lend
 * book is seeded from history the answer is `lend-book-building` (503); while
 * a row it reads holds an event past the scan cursor it is
 * `lend-book-catching-up` (503), so every figure is stated as of one block.
 */
import { type Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import {
  LENDER_TURNS_RULE,
  offerWaitingSince,
  turnsFor,
  type LenderTurnsAnswer,
  type OfferTurnsAnswer,
  type TurnSlot,
} from '@vaipakam/lib/lenderTurnsAnswer';
import { chainNotServed, requestedChainId } from './servedChain';
import { CURSOR_KIND } from './chainIndexer';
import { BOOK_SEED_CURSOR_KIND } from './autoLendBook';
import { BOOK_READ_CAP, OFFER_READ_CAP, json, offerReadUnplaced } from './lendBookRoute';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

interface TurnDbRow {
  owner: string;
  slot: number;
  min_rate_bps: number;
  link_kind: number | null;
  link_margin_bps: number | null;
  lend_until: number | null;
  terms_set_at: number | null;
  balance: string | null;
  balance_waiting_since: number | null;
}

/**
 * The balance's waiting-since time as the index knows it. A balance the index
 * holds no waiting event for reads 0 when nothing is in it (never funded: the
 * contract's own value), and unknown when it holds money: that balance was
 * funded before the event existed, or by an event not yet recorded.
 */
export function balanceWaitingSinceOf(r: Pick<TurnDbRow, 'balance' | 'balance_waiting_since'>): number | null {
  if (r.balance_waiting_since !== null) return r.balance_waiting_since;
  if (r.balance === null || BigInt(r.balance) === 0n) return 0;
  return null;
}

export function turnSlotOf(r: TurnDbRow): TurnSlot {
  return {
    owner: r.owner,
    slot: r.slot,
    minRateBps: r.min_rate_bps,
    linkKind: r.link_kind,
    linkMarginBps: r.link_margin_bps,
    lendUntil: r.lend_until ?? 0,
    termsSetAt: r.terms_set_at,
    balanceWaitingSince: balanceWaitingSinceOf(r),
  };
}

export async function handleLenderTurns(req: Request, env: Env): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const lending = url.searchParams.get('lendingAsset');
  const collateral = url.searchParams.get('collateralAsset');
  const ownerParam = url.searchParams.get('owner');
  if (!lending || !ADDRESS_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  if (!collateral || !ADDRESS_RE.test(collateral)) return json({ error: 'bad-collateral-asset' }, 400);
  if (!ownerParam || !ADDRESS_RE.test(ownerParam)) return json({ error: 'bad-owner' }, 400);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const lendingAsset = lending.toLowerCase();
  const collateralAsset = collateral.toLowerCase();
  const owner = ownerParam.toLowerCase();
  try {
    // One batch, so the slots, balances and the block they are known through
    // are one consistent read.
    const [stateRes, slotRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT c.last_block AS last_block,
                (SELECT a.block_at FROM activity_events a
                  WHERE a.chain_id = c.chain_id AND a.block_number <= c.last_block AND a.block_at IS NOT NULL
                  ORDER BY a.block_number DESC LIMIT 1) AS chain_time,
                (SELECT 1 FROM indexer_cursor s WHERE s.chain_id = c.chain_id AND s.kind = ?1) AS seeded,
                MAX(
                  COALESCE((SELECT MAX(x.last_event_block) FROM auto_lend_slot x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?4 AND x.collateral_asset = ?5), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM lending_balance x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?4), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM lending_waiting_since x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?4), -1)
                ) AS written_through
           FROM indexer_cursor c
          WHERE c.chain_id = ?2 AND c.kind = ?3`,
      ).bind(BOOK_SEED_CURSOR_KIND, chainId, CURSOR_KIND, lendingAsset, collateralAsset),
      env.DB.prepare(
        `SELECT s.owner AS owner, s.slot AS slot, s.min_rate_bps AS min_rate_bps,
                s.link_kind AS link_kind, s.link_margin_bps AS link_margin_bps,
                s.lend_until AS lend_until, s.terms_set_at AS terms_set_at,
                b.balance AS balance, w.waiting_since AS balance_waiting_since
           FROM auto_lend_slot s
           LEFT JOIN lending_balance b
             ON b.chain_id = s.chain_id AND b.owner = s.owner AND b.lending_asset = s.lending_asset
           LEFT JOIN lending_waiting_since w
             ON w.chain_id = s.chain_id AND w.owner = s.owner AND w.lending_asset = s.lending_asset
          WHERE s.chain_id = ?1 AND s.lending_asset = ?2 AND s.collateral_asset = ?3 AND s.active = 1
          LIMIT ?4`,
      ).bind(chainId, lendingAsset, collateralAsset, BOOK_READ_CAP + 1),
    ]);
    const state = stateRes.results?.[0] as
      | { last_block: number; chain_time: number | null; seeded: number | null; written_through: number }
      | undefined;
    if (!state || state.seeded !== 1) {
      return json(
        {
          error: 'lend-book-building',
          reason: 'The Auto-lend book for this network is still being filled from the events already indexed, so a place now could leave slots out.',
        },
        503,
        'no-store',
      );
    }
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
    const rows = (slotRes.results ?? []) as TurnDbRow[];
    if (rows.length > BOOK_READ_CAP) {
      return json({ error: 'lender-turns-too-many', cap: BOOK_READ_CAP }, 503, 'no-store');
    }
    const judgedAt = Math.max(Math.floor(Date.now() / 1000), state.chain_time ?? 0);
    const own = rows.find((r) => r.owner === owner);
    const answer: LenderTurnsAnswer = {
      chainId,
      lendingAsset,
      collateralAsset,
      owner,
      rule: LENDER_TURNS_RULE,
      asOf: { block: state.last_block, chainTime: state.chain_time },
      judgedAt,
      balanceWaitingSince: own ? balanceWaitingSinceOf(own) : null,
      slots: turnsFor(owner, rows.map(turnSlotOf), judgedAt),
    };
    return json(answer);
  } catch (err) {
    console.error('[lenderTurns] read failed', redactedError(err));
    return json({ error: 'lender-turns-failed' }, 500, 'no-store');
  }
}

/**
 * Each open lender offer's waiting-since time on one pair. An on-book offer's
 * time is the later of its posting (the offer's own created time) and the
 * block time of its last `OfferModified`; a signed offer's is when it entered
 * the book. Read under the lend book's gates, so the times are stated as of
 * one scanned block.
 */
export async function handleOfferTurns(req: Request, env: Env): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const lending = url.searchParams.get('lendingAsset');
  const collateral = url.searchParams.get('collateralAsset');
  if (!lending || !ADDRESS_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  if (!collateral || !ADDRESS_RE.test(collateral)) return json({ error: 'bad-collateral-asset' }, 400);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const lendingAsset = lending.toLowerCase();
  const collateralAsset = collateral.toLowerCase();
  const judgedFloor = Math.floor(Date.now() / 1000);
  try {
    const [stateRes, offerRes, signedRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT c.last_block AS last_block,
                (SELECT a.block_at FROM activity_events a
                  WHERE a.chain_id = c.chain_id AND a.block_number <= c.last_block AND a.block_at IS NOT NULL
                  ORDER BY a.block_number DESC LIMIT 1) AS chain_time,
                MAX(
                  COALESCE((SELECT MAX(x.last_event_block) FROM offers x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?3 AND x.collateral_asset = ?4), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM signed_offers x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?3 AND x.collateral_asset = ?4), -1)
                ) AS written_through,
                (SELECT COUNT(*) FROM offers u
                  WHERE u.chain_id = c.chain_id AND u.lending_asset = ?3 AND u.collateral_asset = ?4
                    AND u.offer_type = 0 AND u.status = 'active' AND u.is_stub = 0
                    AND u.last_event_block IS NULL) AS unread_offers
           FROM indexer_cursor c
          WHERE c.chain_id = ?1 AND c.kind = ?2`,
      ).bind(chainId, CURSOR_KIND, lendingAsset, collateralAsset),
      env.DB.prepare(
        `SELECT o.offer_id AS offer_id, o.created_at AS created_at,
                (SELECT MAX(a.block_at) FROM activity_events a
                  WHERE a.chain_id = o.chain_id AND a.offer_id = o.offer_id AND a.kind = 'OfferModified') AS modified_at
           FROM offers o
          WHERE o.chain_id = ?1 AND o.lending_asset = ?2 AND o.collateral_asset = ?3
            AND o.offer_type = 0 AND o.status = 'active'
            AND o.asset_type = 0 AND o.collateral_asset_type = 0
            AND o.is_sale_vehicle = 0 AND o.is_offset_vehicle = 0 AND o.is_stub = 0
            AND (o.expires_at = 0 OR o.expires_at > ?4)
          ORDER BY o.offer_id
          LIMIT ?5`,
      ).bind(chainId, lendingAsset, collateralAsset, judgedFloor, OFFER_READ_CAP + 1),
      env.DB.prepare(
        `SELECT order_hash, created_at
           FROM signed_offers
          WHERE chain_id = ?1 AND lending_asset = ?2 AND collateral_asset = ?3
            AND offer_type = 0 AND status = 'active' AND replay_pending_through IS NULL
            AND asset_type = 0 AND collateral_asset_type = 0
            AND (expires_at = 0 OR expires_at > ?4)
            AND (deadline = 0 OR deadline > ?4)
          ORDER BY order_hash
          LIMIT ?5`,
      ).bind(chainId, lendingAsset, collateralAsset, judgedFloor, OFFER_READ_CAP + 1),
    ]);
    const state = stateRes.results?.[0] as
      | { last_block: number; chain_time: number | null; written_through: number; unread_offers: number }
      | undefined;
    if (!state) return json({ error: 'offer-turns-not-indexed' }, 503, 'no-store');
    if (state.written_through > state.last_block) {
      return json(
        {
          error: 'offer-turns-catching-up',
          reason: 'The index has recorded events past the block it has finished scanning, so the figures are held back until the scan reaches them.',
        },
        503,
        'no-store',
      );
    }
    if (state.unread_offers > 0) return offerReadUnplaced('offer-turns');
    const offers = (offerRes.results ?? []) as { offer_id: number; created_at: number | null; modified_at: number | null }[];
    const signed = (signedRes.results ?? []) as { order_hash: string; created_at: number }[];
    if (offers.length > OFFER_READ_CAP || signed.length > OFFER_READ_CAP) {
      return json({ error: 'offer-turns-too-many', cap: OFFER_READ_CAP }, 503, 'no-store');
    }
    const answer: OfferTurnsAnswer = {
      chainId,
      lendingAsset,
      collateralAsset,
      rule: LENDER_TURNS_RULE,
      asOf: { block: state.last_block, chainTime: state.chain_time },
      offers: offers.map((o) => ({ offerId: o.offer_id, waitingSince: offerWaitingSince(o.created_at, o.modified_at) })),
      signed: signed.map((o) => ({ orderHash: o.order_hash.toLowerCase(), waitingSince: o.created_at })),
    };
    return json(answer);
  } catch (err) {
    console.error('[offerTurns] read failed', redactedError(err));
    return json({ error: 'offer-turns-failed' }, 500, 'no-store');
  }
}
