/**
 * #4147 — the Auto-lend book read for the Rate Desk ladder.
 *
 *   GET /market/auto-lend-book?chainId=&lendingAsset=0x..&collateralAsset=0x..
 *     → `AutoLendBookAnswer` (`@vaipakam/lib/autoLendBookAnswer`)
 *
 * One pair's active slots and their owners' lending balances, as the market
 * ledger events last stated them (`autoLendBook.ts`), turned into ladder
 * levels per term range by the one rule in the shared answer module. The
 * answer names no lender: owners are read to count each balance once and
 * never leave this function.
 *
 * Until the chain's book is seeded from history the answer is
 * `auto-lend-book-building` (503), never a thin book. A pair with more active
 * slots than {@link BOOK_READ_CAP} is refused (`too-many-slots`) rather than
 * answered from part of the book.
 *
 * Windows and terms are judged at the later of the server clock and the chain
 * time the index holds, so a server clock behind the chain cannot show a slot
 * the chain already treats as closed. `indexBehind` states when the index's
 * caught-up time is old, so the app can say the figures may miss later events.
 */
import { type Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import {
  AUTO_LEND_BOOK_ALLOCATION,
  AUTO_LEND_BOOK_NOTICE,
  AUTO_LEND_BOOK_SOURCE,
  autoLendRanges,
  type AutoLendBookAnswer,
  type BookSlot,
} from '@vaipakam/lib/autoLendBookAnswer';
import { chainNotServed, requestedChainId } from './servedChain';
import { CURSOR_KIND } from './chainIndexer';
import { BOOK_SEED_CURSOR_KIND, instantConsentLive } from './autoLendBook';
import { INGESTED_BEFORE_TIME_KIND } from './rewardLoopLedger';
import { INDEX_STALE_AFTER_SEC } from './lenderWaitRoutes';

/** The most active slots one pair is answered from. The contracts allow 16
 *  active slots per owner and lending asset, so this is hundreds of lenders. */
export const BOOK_READ_CAP = 5_000;

const ASSET_RE = /^0x[0-9a-fA-F]{40}$/;

function json(body: unknown, status = 200, cache = 'public, max-age=30'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache,
    },
  });
}

export function handleAutoLendBookPreflight(): Response {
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

export async function handleAutoLendBook(req: Request, env: Env): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const lending = url.searchParams.get('lendingAsset');
  const collateral = url.searchParams.get('collateralAsset');
  if (!lending || !ASSET_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  if (!collateral || !ASSET_RE.test(collateral)) return json({ error: 'bad-collateral-asset' }, 400);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const lendingAsset = lending.toLowerCase();
  const collateralAsset = collateral.toLowerCase();
  try {
    // One batch, so the slots, balances and the block they are known through
    // are one consistent read.
    const [stateRes, slotRes, balanceRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT c.last_block AS last_block,
                (SELECT a.block_at FROM activity_events a
                  WHERE a.chain_id = c.chain_id AND a.block_number <= c.last_block AND a.block_at IS NOT NULL
                  ORDER BY a.block_number DESC LIMIT 1) AS chain_time,
                (SELECT 1 FROM indexer_cursor s WHERE s.chain_id = c.chain_id AND s.kind = ?1) AS seeded,
                (SELECT w.last_block FROM indexer_cursor w WHERE w.chain_id = c.chain_id AND w.kind = ?2) AS ingested_before
           FROM indexer_cursor c
          WHERE c.chain_id = ?3 AND c.kind = ?4`,
      ).bind(BOOK_SEED_CURSOR_KIND, INGESTED_BEFORE_TIME_KIND, chainId, CURSOR_KIND),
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
    ]);
    const state = stateRes.results?.[0] as
      | { last_block: number; chain_time: number | null; seeded: number | null; ingested_before: number | null }
      | undefined;
    if (!state || state.seeded !== 1) {
      return json(
        {
          error: 'auto-lend-book-building',
          reason: 'The Auto-lend book for this network is still being filled from the events already indexed, so a ladder now could leave slots out.',
        },
        503,
        'no-store',
      );
    }
    const rows = (slotRes.results ?? []) as SlotDbRow[];
    if (rows.length > BOOK_READ_CAP) return json({ error: 'too-many-slots', cap: BOOK_READ_CAP }, 503, 'no-store');
    const balances = new Map<string, bigint>();
    for (const b of (balanceRes.results ?? []) as { owner: string; balance: string }[]) balances.set(b.owner, BigInt(b.balance));
    const now = Math.floor(Date.now() / 1000);
    const judgedAt = Math.max(now, state.chain_time ?? 0);
    const answer: AutoLendBookAnswer = {
      chainId,
      lendingAsset,
      collateralAsset,
      notice: AUTO_LEND_BOOK_NOTICE,
      source: AUTO_LEND_BOOK_SOURCE,
      allocation: AUTO_LEND_BOOK_ALLOCATION,
      asOf: { block: state.last_block, chainTime: state.chain_time },
      judgedAt,
      indexBehind: state.ingested_before === null || now - state.ingested_before > INDEX_STALE_AFTER_SEC,
      activeSlots: rows.length,
      ranges: autoLendRanges(rows.map(bookSlotOf), balances, judgedAt),
    };
    return json(answer);
  } catch (err) {
    console.error('[autoLendBook] read failed', redactedError(err));
    return json({ error: 'auto-lend-book-failed' }, 500, 'no-store');
  }
}
