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
import { redactedError } from '@vaipakam/lib/errorDescription';

const ZERO = '0x0000000000000000000000000000000000000000';

interface FoldLog {
  eventName: string;
  args: unknown;
  blockNumber: bigint;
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
    if (log.eventName === 'OfferRefundHeld') {
      const asset = String(a.asset).toLowerCase();
      const tokenId = String(a.tokenId as bigint);
      const holder = String(a.holder).toLowerCase();
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO offer_refund_holds
               (chain_id, block_number, log_index, offer_id, position_token_id, asset, asset_kind,
                token_id, amount, held_at, holder, holder_block, holder_log_index)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, (${assetKindSql('?1', '?4', '?6', '?7')}), ?7, ?8, ?9, ?10, ?2, ?3)`,
          )
          .bind(
            chainId, block, index, Number(a.offerId as bigint), String(a.positionToken as bigint), asset,
            tokenId, String(a.amount as bigint), timeOf(blockTimestamps, log.blockNumber), holder,
          ),
      );
    } else if (log.eventName === 'OfferRefundCollected') {
      // A collection takes the whole of what is kept for the token in that
      // asset, so it closes every row kept before it.
      statements.push(
        db
          .prepare(
            `UPDATE offer_refund_holds SET collected_block = ?1, collected_at = ?2
              WHERE chain_id = ?3 AND position_token_id = ?4 AND asset = ?5 AND token_id = ?6
                AND collected_block IS NULL AND (block_number, log_index) < (?1, ?7)`,
          )
          .bind(
            block, timeOf(blockTimestamps, log.blockNumber), chainId, String(a.positionToken as bigint),
            String(a.asset).toLowerCase(), String(a.tokenId as bigint), index,
          ),
      );
    } else if (log.eventName === 'Transfer' && a.tokenId !== undefined && String(a.from).toLowerCase() !== ZERO) {
      // The PositionNFT's own Transfer (an ERC-20's names no token id). A
      // mint moves nothing that could already be kept.
      statements.push(
        db
          .prepare(
            `UPDATE offer_refund_holds SET holder = ?1, holder_block = ?2, holder_log_index = ?3
              WHERE chain_id = ?4 AND position_token_id = ?5 AND collected_block IS NULL
                AND (holder_block, holder_log_index) < (?2, ?3)`,
          )
          .bind(String(a.to).toLowerCase(), block, index, chainId, String(a.tokenId as bigint)),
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

/** The kind of `asset` on its offer (0 ERC-20, 1 ERC-721, 2 ERC-1155), as a
 *  scalar subquery. The event does not state it. Only an offer's own lent or
 *  offered NFT is not an ERC-20; NULL when the offer's row is not known. */
function assetKindSql(chain: string, offer: string, asset: string, tokenId: string): string {
  return `SELECT CASE
            WHEN o.asset_type <> 0 AND lower(o.lending_asset) = ${asset} AND o.token_id = ${tokenId} THEN o.asset_type
            WHEN o.collateral_asset_type <> 0 AND lower(o.collateral_asset) = ${asset}
                 AND o.collateral_token_id = ${tokenId} THEN o.collateral_asset_type
            ELSE 0 END
          FROM offers o WHERE o.chain_id = ${chain} AND o.offer_id = ${offer} AND o.is_stub = 0`;
}

/** The most kept amounts one answer reads. They are rare; a holder past this
 *  is told the list is cut short. */
export const KEPT_AMOUNTS_CAP = 500;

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

interface HoldRow {
  offer_id: number;
  position_token_id: string;
  asset: string;
  asset_kind: number | null;
  token_id: string;
  amount: string;
  held_at: number;
}

/** Rows in event order to one line per (token, asset, id). */
export function keptAmounts(rows: readonly HoldRow[]): KeptAmount[] {
  const out = new Map<string, KeptAmount>();
  for (const r of rows) {
    const key = `${r.position_token_id}|${r.asset}|${r.token_id}`;
    const line = out.get(key);
    if (line) {
      line.amount = (BigInt(line.amount) + BigInt(r.amount)).toString();
      line.assetKind ??= r.asset_kind as KeptAmount['assetKind'];
    } else {
      out.set(key, {
        positionTokenId: r.position_token_id,
        offerId: r.offer_id,
        assetKind: r.asset_kind as KeptAmount['assetKind'],
        asset: r.asset,
        tokenId: r.token_id,
        amount: r.amount,
        heldSince: r.held_at,
      });
    }
  }
  return [...out.values()];
}

/**
 * GET /offers/kept-amounts/{address}?chainId=84532
 *
 * → { chainId, address, kept: KeptAmount[], truncated }
 *
 * `address` is the token's HOLDER. The wallet that may collect is that
 * holder's manager (`protectionManagerOf`): the holder itself, or the wallet
 * an account was moved to, which asks for each account it manages.
 */
export async function handleOfferKeptAmounts(req: Request, env: Env, addrRaw: string): Promise<Response> {
  const chainId = requestedChainId(new URL(req.url));
  const address = addrRaw.toLowerCase();
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  try {
    const found = await env.DB.prepare(
      `SELECT h.offer_id, h.position_token_id, h.asset, h.token_id, h.amount, h.held_at,
              COALESCE(h.asset_kind, (${assetKindSql('h.chain_id', 'h.offer_id', 'h.asset', 'h.token_id')})) AS asset_kind
         FROM offer_refund_holds h
        WHERE h.chain_id = ? AND h.holder = ? AND h.collected_block IS NULL
        ORDER BY h.block_number, h.log_index
        LIMIT ?`,
    )
      .bind(chainId, address, KEPT_AMOUNTS_CAP + 1)
      .all<HoldRow>();
    const rows = found.results ?? [];
    return jsonResponse({
      chainId,
      address,
      kept: keptAmounts(rows.slice(0, KEPT_AMOUNTS_CAP)),
      truncated: rows.length > KEPT_AMOUNTS_CAP,
    });
  } catch (err) {
    console.error('[offerRefundHolds] read failed', redactedError(err));
    return jsonResponse({ error: 'kept-amounts-failed' }, 500);
  }
}
