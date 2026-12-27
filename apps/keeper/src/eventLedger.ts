// apps/keeper/src/eventLedger.ts
//
// The shared indexer's event ledger (`activity_events`), as the passes that
// are nominated by events read it (#2984): the return transport's
// quarantines, repatriations and send notices, the close-out's removed
// destinations. Every
// read is from the active Diamond's deploy block on (`deploymentFloor`), and
// a read that fails returns null, which a pass treats as "not read this run".
// A row only NOMINATES work: every decision is still an on-chain read.

import { chunkD1InList } from '@vaipakam/lib/d1Binds';
import { deploymentFloor } from './db';

/** One decoded event the indexer recorded. */
export interface LedgerRow {
  kind: string;
  args: Record<string, unknown>;
  /** Unix seconds of its block. */
  blockAt: number;
  block: number;
  log: number;
  /** Its transaction hash. */
  tx: string;
  /** Emitted by an account's own vault rather than by the platform: such a
   *  row can arrive after the rows around it ({@link LateLedger}). */
  fromVault?: boolean;
  /** One of those that did arrive after them: its block is in a
   *  {@link LateRange} and its emitter a vault. Read in one statement with the
   *  row itself, so a row is never seen without it. */
  arrivedLate?: boolean;
}

/** A block range whose vault-emitted rows arrived after its other rows. The
 *  indexer reads the vaults' events apart from the platform's, and a refused
 *  read of them is made again later (its `vault_event_gap` table). */
export interface LateRange {
  /** Grows in the order the ranges arrived, so a reader that keeps the last
   *  id it finished misses none. */
  id: number;
  from: number;
  to: number;
  /** Unix seconds: when the range was first refused, and when it arrived. */
  since: number;
  arrivedAt: number;
}

/** A position in a chain's ledger: a row's block and log index. */
export interface LedgerPos {
  block: number;
  log: number;
}

/** Every read is from the active Diamond's deploy block on, and null when the
 *  ledger cannot be read. Neither read is bounded by the ledger's length: one
 *  is keyed by the ids a run already holds, the other is a page from a cursor. */
export interface EventLedger {
  /** The rows of `kinds` on `chainId` whose `arg` is one of `values`, oldest first. */
  matching(chainId: number, kinds: readonly string[], arg: string, values: readonly string[]): Promise<LedgerRow[] | null>;
  /** At most `limit` rows of `kinds` on `chainId` after `after` (from the
   *  start when null), oldest first; `more` when rows remain past them. */
  page(chainId: number, kinds: readonly string[], after: LedgerPos | null, limit: number): Promise<{ rows: LedgerRow[]; more: boolean } | null>;
}

/** What a pass that follows vault-emitted events reads besides the ledger. A
 *  cursor over the ledger may already stand past a row that arrives late, so
 *  such a pass also follows the ranges that arrived late. */
export interface LateLedger {
  /** At most `limit` late ranges that hold rows, after `afterId`, in the order
   *  they arrived; null when they cannot be read. */
  lateRanges(chainId: number, afterId: number, limit: number): Promise<LateRange[] | null>;
}

/** A log index past every real one, for a place at a block's end. */
export const LOG_END = 2 ** 32 - 1;
export const encodePos = (p: LedgerPos) => `${p.block}:${p.log}`;
export function decodePos(raw: string | undefined): LedgerPos | null {
  const m = raw === undefined ? null : /^(\d+):(\d+)$/.exec(raw);
  return m === null ? null : { block: Number(m[1]), log: Number(m[2]) };
}
export const posAfter = (a: LedgerPos, b: LedgerPos) => a.block > b.block || (a.block === b.block && a.log > b.log);

/** Whether a row's event is in the given (finalized) block or below it. A
 *  floor over ledger rows moves past a row only when this holds: a chain read
 *  at a block below the event shows the state before it, which can read as
 *  "nothing to do" and would put the row below the floor for good. */
export const rowFinalized = (row: LedgerPos, block: { number: bigint }) => BigInt(row.block) <= block.number;


/** The shared indexer's event ledger (`activity_events`). */
export function d1EventLedger(db: D1Database): EventLedger & LateLedger {
  type Row = { kind: string; args_json: string; block_at: number; block_number: number; log_index: number; tx_hash: string; vault_emitter: string | null; arrived_late?: number };
  const decode = (all: readonly Row[]): LedgerRow[] =>
    all.map((r) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(r.args_json) as Record<string, unknown>;
      } catch {
        // An unreadable row nominates nothing, and still holds its place, so
        // a page past it does not stop at it.
      }
      return { kind: r.kind, args, blockAt: Number(r.block_at), block: Number(r.block_number), log: Number(r.log_index), tx: String(r.tx_hash), ...(r.vault_emitter ? { fromVault: true } : {}), ...(r.arrived_late ? { arrivedLate: true } : {}) };
    });
  return {
    async matching(chainId, kinds, arg, values) {
      if (values.length === 0) return [];
      try {
        // The values go in chunks under D1's bound-parameter cap: a caller's
        // list (every wallet of a batch, in two spellings) is not bounded by
        // it. A row carries one value of `arg`, so the chunks' rows are
        // disjoint, and the merge is ordered as one statement would be.
        const field = arg.replace(/[^A-Za-z0-9_]/g, '');
        const k = kinds.map(() => '?').join(', ');
        const all: Row[] = [];
        for (const c of chunkD1InList(values, { before: [chainId, deploymentFloor(chainId), ...kinds] })) {
          // eslint-disable-next-line no-await-in-loop
          const rows = await db
            .prepare(
              `SELECT kind, args_json, block_at, block_number, log_index, tx_hash, vault_emitter FROM activity_events
                WHERE chain_id = ? AND block_number >= ? AND kind IN (${k})
                  AND CAST(json_extract(args_json, '$.${field}') AS TEXT) IN (${c.placeholders})
                ORDER BY block_number ASC, log_index ASC`,
            )
            .bind(...c.binds)
            .all<Row>();
          all.push(...(rows.results ?? []));
        }
        all.sort((x, y) => Number(x.block_number) - Number(y.block_number) || Number(x.log_index) - Number(y.log_index));
        return decode(all);
      } catch {
        return null;
      }
    },
    async page(chainId, kinds, after, limit) {
      try {
        const k = kinds.map((_, i) => `?${i + 5}`).join(', ');
        const rows = await db
          .prepare(
            `SELECT kind, args_json, block_at, block_number, log_index, tx_hash, vault_emitter,
                    vault_emitter IS NOT NULL AND EXISTS (
                      SELECT 1 FROM vault_event_gap g
                       WHERE g.chain_id = ?1 AND g.healed_at IS NOT NULL AND g.rows_added > 0
                         AND block_number BETWEEN g.from_block AND g.to_block) AS arrived_late
               FROM activity_events
              WHERE chain_id = ?1 AND block_number >= ?2 AND kind IN (${k})
                AND (block_number > ?3 OR (block_number = ?3 AND log_index > ?4))
              ORDER BY block_number ASC, log_index ASC
              LIMIT ${limit + 1}`,
          )
          .bind(chainId, deploymentFloor(chainId), after?.block ?? -1, after?.log ?? -1, ...kinds)
          .all<Row>();
        const all = rows.results ?? [];
        return { rows: decode(all.slice(0, limit)), more: all.length > limit };
      } catch {
        return null;
      }
    },
    async lateRanges(chainId, afterId, limit) {
      type Range = { id: number; from_block: number; to_block: number; since: number; healed_at: number };
      try {
        const rows = await db
          .prepare(
            `SELECT id, from_block, to_block, since, healed_at FROM vault_event_gap
              WHERE chain_id = ?1 AND id > ?2 AND healed_at IS NOT NULL AND rows_added > 0
                AND to_block >= ?3
              ORDER BY id ASC
              LIMIT ?4`,
          )
          .bind(chainId, afterId, deploymentFloor(chainId), limit)
          .all<Range>();
        return (rows.results ?? []).map((r) => ({
          id: Number(r.id),
          from: Number(r.from_block),
          to: Number(r.to_block),
          since: Number(r.since),
          arrivedAt: Number(r.healed_at),
        }));
      } catch {
        return null;
      }
    },
  };
}
