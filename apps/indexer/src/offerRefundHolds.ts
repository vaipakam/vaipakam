/**
 * #3744 — the offer amounts kept for an offer token's holder.
 *
 * An open offer's money or collateral belongs to the holder of the offer's
 * position token. When a step someone else triggered (a match, a fill, the
 * clean-up of an expired offer) returns part of it and that holder cannot be
 * paid right then, the contract keeps the amount for the token
 * (`OfferRefundHeld`). It stays in the vault of the offer's creator, apart
 * from the creator's own balance, until the token's holder collects it into
 * their own vault (`collectOfferRefund`, `OfferRefundCollected`).
 *
 * {@link recordOfferRefundHolds} folds those two events and the position
 * token's `Transfer` into `offer_refund_holds`, one row per kept amount.
 * The holder follows the token, retired or not: `collectOfferRefund` asks the
 * PositionNFT's `holderOf`, which answers for a retired token too. So this is
 * NOT `offers.creator_current_owner`, which a retirement clears.
 *
 * `GET /offers/kept-amounts/{address}` lists what is still kept for one
 * holder. The contract's `getOfferRefundHeld` is the amount: a client reads
 * it, and the token's holder, again before it offers the collect step.
 */
import type { Env } from './env';
import { jsonResponse } from './offerRoutes';
import { chainNotServed, requestedChainId } from './servedChain';
import { LAST_EVENT_SET, eventPosition, lastEventBinds } from './lastEvent';
import { redactedError } from '@vaipakam/lib/errorDescription';

const ZERO = '0x0000000000000000000000000000000000000000';

interface FoldLog {
  eventName: string;
  args: unknown;
  blockNumber: bigint;
  transactionIndex?: number | null;
  logIndex: number;
}

/** Record this block's kept amounts, their collections and the transfers of
 *  the tokens they are kept for, in log order. Idempotent: a row is keyed by
 *  the event that kept it, and an older event never replaces a later one. */
export async function recordOfferRefundHolds(
  db: D1Database,
  chainId: number,
  logs: readonly FoldLog[],
  blockTimestamps: ReadonlyMap<bigint, number>,
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (const log of logs) {
    const a = log.args as Record<string, unknown>;
    const block = Number(log.blockNumber);
    const index = Number(log.logIndex);
    const position = lastEventBinds(eventPosition(log));
    if (log.eventName === 'OfferRefundHeld') {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO offer_refund_holds
               (chain_id, block_number, log_index, offer_id, position_token_id, asset, token_id, amount,
                held_at, holder, last_event_block, last_event_tx_index, last_event_log_index)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            chainId, block, index, Number(a.offerId as bigint), String(a.positionToken as bigint),
            String(a.asset).toLowerCase(), String(a.tokenId as bigint), String(a.amount as bigint),
            timeOf(blockTimestamps, log.blockNumber), String(a.holder).toLowerCase(), ...position,
          ),
      );
    } else if (log.eventName === 'OfferRefundCollected') {
      // A collection takes the whole of what is kept for the token in that
      // asset, so it closes every row kept before it.
      statements.push(
        db
          .prepare(
            `UPDATE offer_refund_holds SET collected_block = ?, collected_at = ?, ${LAST_EVENT_SET}
              WHERE chain_id = ? AND position_token_id = ? AND asset = ? AND token_id = ?
                AND collected_block IS NULL AND (block_number, log_index) < (?, ?)`,
          )
          .bind(
            block, timeOf(blockTimestamps, log.blockNumber), ...position, chainId,
            String(a.positionToken as bigint), String(a.asset).toLowerCase(), String(a.tokenId as bigint),
            block, index,
          ),
      );
    } else if (log.eventName === 'Transfer' && a.tokenId !== undefined && String(a.from).toLowerCase() !== ZERO) {
      // The PositionNFT's own Transfer (an ERC-20's names no token id). A
      // mint moves nothing that could already be kept.
      statements.push(
        db
          .prepare(
            `UPDATE offer_refund_holds SET holder = ?, ${LAST_EVENT_SET}
              WHERE chain_id = ? AND position_token_id = ? AND collected_block IS NULL
                AND (last_event_block, last_event_log_index) < (?, ?)`,
          )
          .bind(String(a.to).toLowerCase(), ...position, chainId, String(a.tokenId as bigint), block, index),
      );
    }
  }
  if (statements.length > 0) await db.batch(statements);
}

/** The block's own time, which the scan reads before it handles a block. */
function timeOf(times: ReadonlyMap<bigint, number>, block: bigint): number {
  const t = times.get(block);
  if (t === undefined) throw new Error(`no time for block ${block}`);
  return t;
}

/** The most lines one page holds. */
export const KEPT_AMOUNTS_PAGE = 200;

/** One amount still kept for a position token's holder: what one
 *  `collectOfferRefund` call would collect. */
export interface KeptAmount {
  positionTokenId: string;
  offerId: number;
  /** 0 ERC-20, 1 ERC-721, 2 ERC-1155 (the call's `kind`); null = not known. */
  assetKind: 0 | 1 | 2 | null;
  asset: string;
  tokenId: string;
  /** Everything kept for this token in this asset, in base units. */
  amount: string;
  /** When the first of it was kept, unix seconds. */
  heldSince: number;
}

interface LineRow {
  block_number: number;
  log_index: number;
  offer_id: number;
  position_token_id: string;
  asset: string;
  asset_kind: number | null;
  token_id: string;
  /** Every amount kept for the line, comma-separated. */
  amounts: string;
  held_since: number;
}

const toLine = (r: LineRow): KeptAmount => ({
  positionTokenId: r.position_token_id,
  offerId: r.offer_id,
  assetKind: r.asset_kind as KeptAmount['assetKind'],
  asset: r.asset,
  tokenId: r.token_id,
  amount: r.amounts.split(',').reduce((sum, a) => sum + BigInt(a), 0n).toString(),
  heldSince: r.held_since,
});

/**
 * GET /offers/kept-amounts/{address}?chainId=84532[&before=<block>:<logIndex>]
 *
 * → { chainId, address, kept: KeptAmount[], nextBefore, truncated }
 *
 * One line per (position token, asset, token id), newest first by the last
 * amount kept for it, at most {@link KEPT_AMOUNTS_PAGE} a page. `nextBefore`
 * is sent back as `before` for the next page and is null on the last one;
 * `truncated` says the same as a yes or no.
 *
 * `address` is the token's HOLDER. The wallet that may collect is that
 * holder's manager (`protectionManagerOf`): the holder itself, or the wallet
 * an account was moved to, which asks for each account it manages.
 */
export async function handleOfferKeptAmounts(req: Request, env: Env, addrRaw: string): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const address = addrRaw.toLowerCase();
  const beforeRaw = url.searchParams.get('before');
  const m = beforeRaw === null ? null : /^(\d{1,15}):(\d{1,15})$/.exec(beforeRaw);
  if (beforeRaw !== null && !m) return jsonResponse({ error: 'bad-before' }, 400);
  // The first page starts above every block there is.
  const before = m ? [Number(m[1]), Number(m[2])] : [Number.MAX_SAFE_INTEGER, 0];
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    // A line stands at its newest amount: the row with no later one for the
    // same token, asset and id. So a page holds whole lines, never part of one.
    //
    // The event does not state the asset's kind. Only the offer's own lent or
    // pledged NFT is not an ERC-20; not known while the offer's row is missing.
    const found = await env.DB.prepare(
      `SELECT h.block_number, h.log_index, h.offer_id, h.position_token_id, h.asset, h.token_id,
              (SELECT group_concat(s.amount) FROM offer_refund_holds s
                WHERE s.chain_id = h.chain_id AND s.position_token_id = h.position_token_id
                  AND s.asset = h.asset AND s.token_id = h.token_id AND s.collected_block IS NULL) AS amounts,
              (SELECT MIN(s.held_at) FROM offer_refund_holds s
                WHERE s.chain_id = h.chain_id AND s.position_token_id = h.position_token_id
                  AND s.asset = h.asset AND s.token_id = h.token_id AND s.collected_block IS NULL) AS held_since,
              CASE
                WHEN o.offer_id IS NULL THEN NULL
                WHEN o.asset_type <> 0 AND lower(o.lending_asset) = h.asset AND o.token_id = h.token_id
                  THEN o.asset_type
                WHEN o.collateral_asset_type <> 0 AND lower(o.collateral_asset) = h.asset
                     AND o.collateral_token_id = h.token_id THEN o.collateral_asset_type
                ELSE 0
              END AS asset_kind
         FROM offer_refund_holds h
         LEFT JOIN offers o ON o.chain_id = h.chain_id AND o.offer_id = h.offer_id AND o.is_stub = 0
        WHERE h.chain_id = ? AND h.holder = ? AND h.collected_block IS NULL
          AND (h.block_number, h.log_index) < (?, ?)
          AND NOT EXISTS (
            SELECT 1 FROM offer_refund_holds l
             WHERE l.chain_id = h.chain_id AND l.position_token_id = h.position_token_id
               AND l.asset = h.asset AND l.token_id = h.token_id AND l.collected_block IS NULL
               AND (l.block_number, l.log_index) > (h.block_number, h.log_index))
        ORDER BY h.block_number DESC, h.log_index DESC
        LIMIT ?`,
    )
      .bind(chainId, address, before[0], before[1], KEPT_AMOUNTS_PAGE + 1)
      .all<LineRow>();
    const rows = found.results ?? [];
    const page = rows.slice(0, KEPT_AMOUNTS_PAGE);
    const more = rows.length > page.length;
    const last = page[page.length - 1];
    return jsonResponse({
      chainId,
      address,
      kept: page.map(toLine),
      nextBefore: more && last ? `${last.block_number}:${last.log_index}` : null,
      truncated: more,
    });
  } catch (err) {
    console.error('[offerRefundHolds] read failed', redactedError(err));
    return jsonResponse({ error: 'kept-amounts-failed' }, 500);
  }
}
