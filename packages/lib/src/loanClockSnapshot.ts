/**
 * The loan-clock inputs the indexer snapshots in the shared D1 (#2808): the
 * chain's numbered grace schedules (`grace_schedules`, migration 0177, written
 * from the `GraceScheduleSet` event) and the pause-interval log
 * (`protocol_config.pause_intervals_json`, migration 0072), read by the
 * indexer's config refresh. ONE reader for every Worker that
 * computes a loan deadline from D1 (the indexer's loan routes, the agent's
 * periodic-interest reminders), so none of them parses the row its own way.
 *
 * A pause log that is not well formed is UNKNOWN, and is reported as such
 * rather than defaulted: no row, a column never populated, a column the
 * refresh cleared after a pause event it could not re-read, a value that does
 * not parse, or a database whose schema predates the column (HTTP handlers
 * run ahead of the schema gate). An empty log is not unknown: it is the
 * chain's definitive "never paused" (or a Diamond without the loan clock).
 *
 * A grace schedule is unknown one number at a time: a loan names the schedule
 * it opened with, and one whose rows are not here has no known grace end
 * (`loanGraceSeconds` answers null), whatever is known of the others.
 */
import {
  outageWindowFromJson,
  pauseLogFromJson,
  type GraceBucket,
  type GraceSchedules,
  type OutageWindow,
  type PauseLog,
} from './loanClock';

/** The narrow D1 surface the reader needs. */
export interface D1FirstLike {
  prepare(sql: string): {
    bind(...values: unknown[]): { first<T = unknown>(): Promise<T | null> };
  };
}

export interface LoanClockSnapshot {
  /** Every grace schedule of the chain this database holds, by number. */
  graceSchedules: GraceSchedules;
  pauseLog: PauseLog;
  /** The block the pause log was read at. */
  sourceBlock: number;
  /**
   * #3525 — the network's latest sequencer outage window
   * (`LoanClockFacet.getSequencerOutageWindow`), which the indexer re-reads
   * on every chain pass (`protocol_config.outage_window_json`, migration
   * 0151): no event announces an outage, so the config refresh's event gate
   * cannot keep it. `null` when it is not known here (never read, the last
   * read failed, the value does not parse, or the database predates the
   * column); a grace end computed then is the unmoved one and must be served
   * as one that can still move (`LoanDeadlines.graceEndMayMove`). Unknown
   * outage never makes the snapshot itself unknown: the due date does not
   * depend on it.
   */
  outage: OutageWindow | null;
  /** The block the outage window was read at, when it is known. */
  outageBlock: number | null;
}

export type LoanClockSnapshotRead =
  | { known: true; snapshot: LoanClockSnapshot }
  | {
      known: false;
      /** Why, for a log line or a served reason: `no-row` (the chain has no
       *  snapshot yet), `pause-log-unread` (that column is NULL),
       *  `damaged` (it does not parse), `pre-migration` (this database has no
       *  pause-log column yet). */
      reason: 'no-row' | 'pause-log-unread' | 'damaged' | 'pre-migration';
    };

/** Parse one stored grace schedule — decimal strings, as the indexer writes
 *  them. Null when it is not an array of two non-negative integers each. */
export function graceBucketsFromJson(json: unknown): GraceBucket[] | null {
  if (!Array.isArray(json)) return null;
  const out: GraceBucket[] = [];
  for (const e of json) {
    if (typeof e !== 'object' || e === null) return null;
    const { maxDurationDays, graceSeconds } = e as Record<string, unknown>;
    if (![maxDurationDays, graceSeconds].every((v) => typeof v === 'string' && /^\d+$/.test(v))) {
      return null;
    }
    out.push({
      maxDurationDays: BigInt(maxDurationDays as string),
      graceSeconds: BigInt(graceSeconds as string),
    });
  }
  return out;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export async function readLoanClockSnapshot(
  db: D1FirstLike,
  chainId: number,
): Promise<LoanClockSnapshotRead> {
  let row: {
    pause_intervals_json: string | null;
    source_block: number;
  } | null;
  try {
    row = await db
      .prepare(
        `SELECT pause_intervals_json, source_block
         FROM protocol_config WHERE chain_id = ?`,
      )
      .bind(chainId)
      .first();
  } catch (err) {
    if (/no such column/i.test(String(err))) return { known: false, reason: 'pre-migration' };
    throw err;
  }
  if (!row) return { known: false, reason: 'no-row' };
  if (row.pause_intervals_json === null) return { known: false, reason: 'pause-log-unread' };
  const pauseLog = pauseLogFromJson(parse(row.pause_intervals_json));
  if (pauseLog === null) return { known: false, reason: 'damaged' };
  const [graceSchedules, outage] = await Promise.all([
    readGraceSchedules(db, chainId),
    readOutageWindowSnapshot(db, chainId),
  ]);
  return {
    known: true,
    snapshot: {
      graceSchedules,
      pauseLog,
      sourceBlock: row.source_block,
      outage: outage?.window ?? null,
      outageBlock: outage?.block ?? null,
    },
  };
}

/**
 * The grace schedules stored for a chain. A row that does not parse is left
 * out, so the loans that name it have no known grace end. A database without
 * the table (HTTP handlers run ahead of the schema gate) holds none; its
 * loans carry no schedule number either.
 */
export async function readGraceSchedules(db: D1FirstLike, chainId: number): Promise<GraceSchedules> {
  let row: { all: string | null } | null;
  try {
    row = await db
      .prepare(
        `SELECT json_group_array(json_object('number', number, 'rows', rows_json)) AS "all"
         FROM grace_schedules WHERE chain_id = ?`,
      )
      .bind(chainId)
      .first();
  } catch (err) {
    if (/no such table/i.test(String(err))) return new Map();
    throw err;
  }
  const stored = parse(row?.all ?? '[]');
  const out = new Map<number, readonly GraceBucket[]>();
  for (const e of Array.isArray(stored) ? (stored as { number: number; rows: string }[]) : []) {
    const rows = graceBucketsFromJson(parse(e.rows));
    if (rows !== null && rows.length > 0) out.set(e.number, rows);
  }
  return out;
}

/** A schedule's rows as `grace_schedules.rows_json` holds them. */
export function graceBucketsToJson(rows: readonly GraceBucket[]): string {
  return JSON.stringify(
    rows.map((r) => ({
      maxDurationDays: BigInt(r.maxDurationDays).toString(),
      graceSeconds: BigInt(r.graceSeconds).toString(),
    })),
  );
}

/**
 * #3525 — the stored outage window and the block it was read at, or `null`
 * when it is not known (see {@link LoanClockSnapshot.outage}). A separate
 * query so a database without the column (HTTP handlers run ahead of the
 * schema gate) still serves the pause log.
 */
export async function readOutageWindowSnapshot(
  db: D1FirstLike,
  chainId: number,
): Promise<{ window: OutageWindow; block: number } | null> {
  let row: { outage_window_json: string | null; outage_window_block: number | null } | null;
  try {
    row = await db
      .prepare(
        `SELECT outage_window_json, outage_window_block
         FROM protocol_config WHERE chain_id = ?`,
      )
      .bind(chainId)
      .first();
  } catch (err) {
    if (/no such column/i.test(String(err))) return null;
    throw err;
  }
  if (!row || row.outage_window_json === null || row.outage_window_block === null) return null;
  const window = outageWindowFromJson(parse(row.outage_window_json));
  return window === null ? null : { window, block: row.outage_window_block };
}
