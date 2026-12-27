/**
 * The ranges whose vault events a provider refused to read, and reading them
 * later (`vault_event_gap`, migration 0173).
 *
 * The vault-emitted events are read by topic alone (`vaultEventScan.ts`), a
 * second log read beside the platform's. When a provider refuses it, the scan
 * records the platform's events and moves on: stopping there would hold every
 * position's record for the sake of these events. So the refused range is
 * written down in the SAME batch as the cursor that passes it
 * ({@link openGapStatements}), and each later pass reads some of it again
 * ({@link healVaultEventGap}), until all of it has been read.
 *
 *  - A piece read is recorded whole or not at all: its events, the row that
 *    says the piece was read, and the shorter range still open land in one
 *    batch. A pass that ends anywhere before that leaves the range open.
 *  - A late event passes the check every vault event passes: its emitter is
 *    the vault the factory recorded for its account, created before it. The
 *    record holds every vault at or below the cursor, and a range is only ever
 *    below it, so the check needs no order between blocks here.
 *  - The inbox rows go first. They are keyed, so a piece read twice writes
 *    them once, and a failed insert leaves the piece to be read again.
 *  - Bounded: a few pieces a pass, each only while the caller can afford it.
 *  - The size follows what the provider answers: a refused piece is asked for
 *    again in half, down to one block, after a wait; a piece that was read
 *    doubles the next one. So a provider with a small limit is read at about
 *    that limit, and one that was only down for a while soon at full size.
 */
import { checkVaultEmitters, readUserVaults } from './userVaults';
import type { VaultEventLog, VaultScanResult } from './vaultEventScan';

/** Blocks of one piece at most: what the scan asks of one log read. */
export const GAP_PIECE_BLOCKS = 5_000;
/** Pieces read in one pass at most. */
export const GAP_PIECES_PER_PASS = 4;
/** Blocks whose time is read for one piece at most. A piece holding events in
 *  more blocks ends at the last of these, and the rest stays open. */
export const GAP_BLOCK_TIMES_PER_PIECE = 10;
/** A read range is forgotten this long after it was read. */
export const GAP_KEEP_HEALED_SEC = 30 * 24 * 60 * 60;

export interface BlockRange {
  from: bigint;
  to: bigint;
}

/** The refused ranges at or below `through`, adjacent ones joined, in order. */
export function joinRanges(ranges: readonly BlockRange[], through: bigint): BlockRange[] {
  const out: BlockRange[] = [];
  for (const r of [...ranges].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    if (r.from > through) continue;
    const to = r.to > through ? through : r.to;
    const last = out[out.length - 1];
    if (last !== undefined && r.from <= last.to + 1n) last.to = to > last.to ? to : last.to;
    else out.push({ from: r.from, to });
  }
  return out;
}

/**
 * The statements that open `refused` (the parts at or below `through`), for
 * the batch that moves the scan cursor. They go BEFORE the cursor write: a
 * range is opened only when the cursor still stands below it, so a stale pass,
 * whose cursor write changes nothing, opens nothing either. A range that
 * touches an open one makes that one longer. The refusal that opens a range
 * counts as its first try, so the pass that opened it does not ask again.
 */
export function openGapStatements(
  db: D1Database,
  i: { chainId: number; cursorKind: string; refused: readonly BlockRange[]; through: bigint; nowSec: number },
): D1PreparedStatement[] {
  return joinRanges(i.refused, i.through).flatMap(({ from, to }) => [
    db
      .prepare(
        `UPDATE vault_event_gap SET to_block = ?1
          WHERE id = (SELECT id FROM vault_event_gap
                       WHERE chain_id = ?2 AND healed_at IS NULL AND from_block <= ?3 AND to_block >= ?3 - 1 AND to_block < ?1
                       ORDER BY to_block DESC LIMIT 1)
            AND COALESCE((SELECT last_block FROM indexer_cursor WHERE chain_id = ?2 AND kind = ?4), -1) < ?3`,
      )
      .bind(Number(to), i.chainId, Number(from), i.cursorKind),
    db
      .prepare(
        `INSERT INTO vault_event_gap (chain_id, from_block, to_block, since, last_try)
         SELECT ?1, ?2, ?3, ?4, ?4
          WHERE COALESCE((SELECT last_block FROM indexer_cursor WHERE chain_id = ?1 AND kind = ?5), -1) < ?2
            AND NOT EXISTS (SELECT 1 FROM vault_event_gap
                             WHERE chain_id = ?1 AND healed_at IS NULL AND from_block <= ?2 AND to_block >= ?3)`,
      )
      .bind(i.chainId, Number(from), Number(to), i.nowSec, i.cursorKind),
  ]);
}

export interface GapHealDeps {
  db: D1Database;
  chainId: number;
  nowSec: number;
  /** Whether another piece still fits what this pass may spend. */
  canRead: () => boolean;
  /** The factory's record of vaults is complete below the cursor; a call may
   *  move it on, and `false` leaves the range for a later pass. */
  recordComplete: () => Promise<boolean>;
  readLogs: (range: BlockRange) => Promise<VaultScanResult>;
  blockTime: (blockNumber: bigint) => Promise<number>;
  /** Write the inbox rows of the kept events. Returns how many are new. */
  notify: (logs: readonly VaultEventLog[], blockTimes: Map<bigint, number>) => Promise<number>;
  /** The statements that record the kept events. */
  recordStatements: (logs: readonly VaultEventLog[], blockTimes: Map<bigint, number>) => Promise<D1PreparedStatement[]>;
}

/** What one pass read late. */
export interface GapHealReport {
  events: number;
  notifications: number;
}

interface OpenGap {
  id: number;
  from_block: number;
  to_block: number;
  since: number;
  attempts: number;
  piece: number;
}

/**
 * Read some of the chain's open ranges again. The range tried longest ago goes
 * first, so one that keeps being refused never holds back another; a range
 * refused several times in a row waits longer each time, up to an hour.
 */
export async function healVaultEventGap(d: GapHealDeps): Promise<GapHealReport> {
  const report: GapHealReport = { events: 0, notifications: 0 };
  for (let piece = 0; piece < GAP_PIECES_PER_PASS && d.canRead(); piece++) {
    const gap = await d.db
      .prepare(
        `SELECT id, from_block, to_block, since, attempts, piece FROM vault_event_gap
          WHERE chain_id = ? AND healed_at IS NULL
            AND (last_try IS NULL OR last_try + MIN(3600, 60 << MIN(attempts, 6)) <= ?)
          ORDER BY COALESCE(last_try, 0), from_block LIMIT 1`,
      )
      .bind(d.chainId, d.nowSec)
      .first<OpenGap>();
    if (!gap || !(await d.recordComplete())) break;
    const from = BigInt(gap.from_block);
    let to = from + BigInt(gap.piece) - 1n;
    if (to > BigInt(gap.to_block)) to = BigInt(gap.to_block);

    // Half of what was asked, which at the end of a range is less than `piece`.
    const half = Math.max(1, Math.floor((Number(to - from) + 1) / 2));
    const failed = (nextPiece: number) =>
      d.db
        .prepare('UPDATE vault_event_gap SET attempts = attempts + 1, last_try = ?, piece = ? WHERE id = ?')
        .bind(d.nowSec, nextPiece, gap.id)
        .run();
    const read = await d.readLogs({ from, to });
    if (read.refused) {
      await failed(half);
      break;
    }
    const record = await readUserVaults(d.db, d.chainId, read.logs.map((l) => l.account));
    const checked = checkVaultEmitters(read.logs, record);
    if (checked.rejected > 0) {
      console.warn(
        `[vaultEventGaps] chain ${d.chainId}: ${checked.rejected} vault-event log(s) in ${from}-${to} rejected ` +
          `(emitter not the account's recorded vault); none written`,
      );
    }
    let kept = [...checked.kept].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    const blocks = [...new Set(kept.map((l) => l.blockNumber))];
    if (blocks.length > GAP_BLOCK_TIMES_PER_PIECE) {
      to = blocks[GAP_BLOCK_TIMES_PER_PIECE] - 1n;
      blocks.length = GAP_BLOCK_TIMES_PER_PIECE;
      kept = kept.filter((l) => l.blockNumber <= to);
    }
    const times = new Map<bigint, number>();
    try {
      for (const b of blocks) times.set(b, await d.blockTime(b));
    } catch (err) {
      await failed(gap.piece); // the events were read: the size was fine
      throw err;
    }
    const told = kept.length === 0 ? 0 : await d.notify(kept, times);
    await d.db.batch([
      ...(kept.length === 0 ? [] : await d.recordStatements(kept, times)),
      d.db
        .prepare(
          `INSERT INTO vault_event_gap (chain_id, from_block, to_block, since, healed_at, rows_added)
           SELECT chain_id, from_block, ?, since, ?, ? FROM vault_event_gap WHERE id = ? AND from_block = ? AND healed_at IS NULL`,
        )
        .bind(Number(to), d.nowSec, kept.length, gap.id, gap.from_block),
      d.db.prepare('DELETE FROM vault_event_gap WHERE id = ? AND healed_at IS NULL AND to_block <= ?').bind(gap.id, Number(to)),
      d.db
        .prepare(
          'UPDATE vault_event_gap SET from_block = ?, attempts = 0, last_try = NULL, piece = ? WHERE id = ? AND from_block = ? AND healed_at IS NULL',
        )
        .bind(Number(to) + 1, Math.min(GAP_PIECE_BLOCKS, gap.piece * 2), gap.id, gap.from_block),
      d.db.prepare('DELETE FROM vault_event_gap WHERE chain_id = ? AND healed_at < ?').bind(d.chainId, d.nowSec - GAP_KEEP_HEALED_SEC),
    ]);
    report.events += kept.length;
    report.notifications += told;
  }
  return report;
}
