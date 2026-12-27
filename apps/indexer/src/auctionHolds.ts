/**
 * #4987 — which vault holds what for a rate auction (migration 0167).
 *
 * SOURCE. `AuctionFundsHeld(auctionId, bidId, owner, asset, ...)`, alone. The
 * contracts emit it at every place a hold opens or grows (the opening, added
 * collateral, a bid, a raised bid), and it names the owner and the asset, so
 * no other event is joined for either.
 *
 * WRITE RULE. One row per hold, and the first event is the record: a hold's
 * owner and asset never change, so a top-up or a replayed event changes
 * nothing. A release leaves the row in place.
 *
 * A row says where to look. It never says how much is held, or that anything
 * still is: whoever acts on it reads the hold from the chain.
 */

interface Statement {
  bind(...values: unknown[]): Statement;
}
export interface AuctionHoldDb {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}

/** The decoded log fields this module reads. */
export interface AuctionHoldLog {
  eventName: string;
  args: unknown;
  blockNumber: bigint | number;
  logIndex: number;
}

/** One hold: the auction's collateral (`bidId` 0) or one bid's money. */
export interface AuctionHoldRow {
  auctionId: number;
  bidId: number;
  account: string;
  asset: string;
  blockNumber: number;
  logIndex: number;
}

/** The `AuctionFundsHeld` logs among `logs`, as rows, in chain order. */
export function auctionHoldRows(logs: readonly AuctionHoldLog[]): AuctionHoldRow[] {
  return logs
    .filter((log) => log.eventName === 'AuctionFundsHeld')
    .map((log) => {
      const a = log.args as { auctionId: bigint; bidId: bigint; owner: string; asset: string };
      return {
        auctionId: Number(a.auctionId),
        bidId: Number(a.bidId),
        account: a.owner.toLowerCase(),
        asset: a.asset.toLowerCase(),
        blockNumber: Number(log.blockNumber),
        logIndex: log.logIndex,
      };
    })
    .sort((x, y) => x.blockNumber - y.blockNumber || x.logIndex - y.logIndex);
}

/** Every row in one statement: a bound JSON array read through `json_each`. */
const INSERT_HOLDS = `INSERT INTO auction_holds
    (chain_id, auction_id, bid_id, account, asset, block_number, log_index)
  SELECT ?, json_extract(value, '$.auctionId'), json_extract(value, '$.bidId'),
         json_extract(value, '$.account'), json_extract(value, '$.asset'),
         json_extract(value, '$.blockNumber'), json_extract(value, '$.logIndex')
    FROM json_each(?)
  WHERE true
  ON CONFLICT (chain_id, auction_id, bid_id) DO NOTHING`;

/** Record the holds a scan's events name. Returns the events read. */
export async function recordAuctionHolds(db: AuctionHoldDb, chainId: number, logs: readonly AuctionHoldLog[]): Promise<number> {
  const rows = auctionHoldRows(logs);
  if (rows.length === 0) return 0;
  await db.batch([db.prepare(INSERT_HOLDS).bind(chainId, JSON.stringify(rows))]);
  return rows.length;
}
