/**
 * #4147 — the per-asset lending depth read: the open lender offers in one
 * asset on one network, across every collateral asset.
 *
 *   GET /market/asset-depth?chainId=&lendingAsset=0x..
 *     → `AssetDepthAnswer` (`@vaipakam/lib/assetDepthAnswer`)
 *
 * On-book and signed lender offers are summed apart, with the same filters
 * as the lend book (`lendBookRoute.ts`): open, unexpired, ERC-20 on both
 * legs, not a sale or offset vehicle, signed orders past any reorg re-read.
 * The Auto-lend and already-lent figures are the contracts' own market
 * ledger, which the app reads from the chain; this read never restates them.
 *
 * The figures are stated as of the scan cursor, so while any offer row of
 * the asset holds an event past it (a pass in progress, or one stopped
 * part-way) the answer is `asset-depth-catching-up` (503), and while an open
 * lender offer of the asset has no known block (written from the unpinned
 * creation read, not yet placed by an event or the pinned heal) it is
 * `asset-depth-offer-unplaced` (503). A source with more
 * open offers than the read takes is answered `too-many`, never summed from
 * part of it, and the signed source is `replay-pending` while a reorg
 * rebuild's re-read of its orders' fills and cancellations is outstanding. Expiries are judged at the later of the server clock and the
 * chain time the index holds.
 */
import { signedUnexpiredSql } from '@vaipakam/lib/offerTermSql';
import { signedOfferUnexpired } from '@vaipakam/lib/signedOfferEnd';
import { signedOfferPublicSql } from './signedOfferPublic';
import { type Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { slotRefusalStatus, takeCallerSlot } from '@vaipakam/lib/rateLimit';
import { AUTO_LEND_BOOK_NOTICE, LEND_BOOK_SOURCE } from '@vaipakam/lib/lendBookAnswer';
import { offerTotal, type AssetDepthAnswer } from '@vaipakam/lib/assetDepthAnswer';
import { chainNotServed, requestedChainId } from './servedChain';
import { CURSOR_KIND } from './chainIndexer';
import { INGESTED_BEFORE_TIME_KIND } from './rewardLoopLedger';
import { INDEX_STALE_AFTER_SEC } from './lenderWaitRoutes';
import { OFFER_READ_CAP, json, offerReadUnplaced } from './lendBookRoute';

const ASSET_RE = /^0x[0-9a-fA-F]{40}$/;

export async function handleAssetDepth(req: Request, env: Env): Promise<Response> {
  const refusal = slotRefusalStatus(await takeCallerSlot(req, env.LENDER_WAIT_RATELIMIT));
  if (refusal) return json({ error: refusal.error }, refusal.status, 'no-store');
  const url = new URL(req.url);
  const lending = url.searchParams.get('lendingAsset');
  if (!lending || !ASSET_RE.test(lending)) return json({ error: 'bad-lending-asset' }, 400);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const lendingAsset = lending.toLowerCase();
  try {
    const judgedFloor = Math.floor(Date.now() / 1000);
    // One batch: the cursor, the latest event any offer row of the asset
    // holds, and both books, as one consistent read.
    const [stateRes, offerRes, signedRes] = await env.DB.batch([
      // takeable-term: lender orders only (offer_type 0), which are never dated.
      env.DB.prepare(
        `SELECT c.last_block AS last_block,
                (SELECT a.block_at FROM activity_events a
                  WHERE a.chain_id = c.chain_id AND a.block_number <= c.last_block AND a.block_at IS NOT NULL
                  ORDER BY a.block_number DESC LIMIT 1) AS chain_time,
                (SELECT w.last_block FROM indexer_cursor w WHERE w.chain_id = c.chain_id AND w.kind = ?1) AS ingested_before,
                MAX(
                  COALESCE((SELECT MAX(x.last_event_block) FROM offers x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?4), -1),
                  COALESCE((SELECT MAX(x.last_event_block) FROM signed_offers x
                             WHERE x.chain_id = c.chain_id AND x.lending_asset = ?4
                               AND ${signedOfferPublicSql('x')}), -1)
                ) AS written_through,
                (SELECT COUNT(*) FROM offers u
                  WHERE u.chain_id = c.chain_id AND u.lending_asset = ?4
                    AND u.offer_type = 0 AND u.status = 'active' AND u.is_stub = 0
                    AND u.last_event_block IS NULL) AS unread_offers,
                (SELECT COUNT(*) FROM signed_offers r
                  WHERE r.chain_id = c.chain_id AND r.lending_asset = ?4
                    AND r.offer_type = 0 AND r.status = 'active' AND r.replay_pending_through IS NOT NULL
                    AND r.asset_type = 0 AND r.collateral_asset_type = 0
                    AND ${signedUnexpiredSql('r.', '?5')}
                    AND ${signedOfferPublicSql('r')}) AS signed_replay_pending
           FROM indexer_cursor c
          WHERE c.chain_id = ?2 AND c.kind = ?3`,
      ).bind(INGESTED_BEFORE_TIME_KIND, chainId, CURSOR_KIND, lendingAsset, judgedFloor),
      env.DB.prepare(
        `SELECT amount_max, amount_filled, expires_at
           FROM offers
          WHERE chain_id = ?1 AND lending_asset = ?2
            AND offer_type = 0 AND status = 'active'
            AND asset_type = 0 AND collateral_asset_type = 0
            AND is_sale_vehicle = 0 AND is_offset_vehicle = 0 AND is_stub = 0
            AND (expires_at = 0 OR expires_at > ?3)
          LIMIT ?4`,
      ).bind(chainId, lendingAsset, judgedFloor, OFFER_READ_CAP + 1),
      // takeable-term: lender orders only (offer_type 0), which are never dated.
      env.DB.prepare(
        `SELECT amount, amount_max, filled_amount, expires_at, deadline
           FROM signed_offers
          WHERE chain_id = ?1 AND lending_asset = ?2
            AND offer_type = 0 AND status = 'active' AND replay_pending_through IS NULL
            AND asset_type = 0 AND collateral_asset_type = 0
            AND ${signedUnexpiredSql('', '?3')}
            AND ${signedOfferPublicSql('')}
          LIMIT ?4`,
      ).bind(chainId, lendingAsset, judgedFloor, OFFER_READ_CAP + 1),
    ]);
    const state = stateRes.results?.[0] as
      | {
          last_block: number;
          chain_time: number | null;
          ingested_before: number | null;
          written_through: number;
          unread_offers: number;
          signed_replay_pending: number;
        }
      | undefined;
    if (!state) return json({ error: 'asset-depth-not-indexed' }, 503, 'no-store');
    if (state.written_through > state.last_block) {
      return json(
        {
          error: 'asset-depth-catching-up',
          reason: 'The index has recorded events past the block it has finished scanning, so the figures are held back until the scan reaches them.',
        },
        503,
        'no-store',
      );
    }
    if (state.unread_offers > 0) return offerReadUnplaced('asset-depth');
    const now = Math.floor(Date.now() / 1000);
    const judgedAt = Math.max(now, judgedFloor, state.chain_time ?? 0);
    const offerRows = (offerRes.results ?? []) as { amount_max: string; amount_filled: string; expires_at: number }[];
    const signedRows = (signedRes.results ?? []) as {
      amount: string;
      amount_max: string;
      filled_amount: string;
      expires_at: number;
      deadline: number;
    }[];
    const answer: AssetDepthAnswer = {
      chainId,
      lendingAsset,
      notice: AUTO_LEND_BOOK_NOTICE,
      source: LEND_BOOK_SOURCE,
      asOf: { block: state.last_block, chainTime: state.chain_time },
      judgedAt,
      indexBehind: state.ingested_before === null || now - state.ingested_before > INDEX_STALE_AFTER_SEC,
      offers: offerTotal(
        offerRows.length,
        offerRows
          .filter((r) => r.expires_at === 0 || r.expires_at > judgedAt)
          .map((r) => BigInt(r.amount_max) - BigInt(r.amount_filled)),
        OFFER_READ_CAP,
      ),
      // Orders a reorg rebuild kept, whose fills and cancellations the
      // replay has not re-read: stated as not shown, never summed without
      // them (as the lend book does).
      signed:
        state.signed_replay_pending > 0
          ? { state: 'replay-pending', count: state.signed_replay_pending }
          : offerTotal(
              signedRows.length,
              signedRows
                .filter((r) => signedOfferUnexpired(r.expires_at, r.deadline, judgedAt))
                // A zero range ceiling is a single-value order: its amount.
                .map((r) => BigInt(r.amount_max === '0' ? r.amount : r.amount_max) - BigInt(r.filled_amount)),
              OFFER_READ_CAP,
            ),
    };
    return json(answer);
  } catch (err) {
    console.error('[assetDepth] read failed', redactedError(err));
    return json({ error: 'asset-depth-failed' }, 500, 'no-store');
  }
}
