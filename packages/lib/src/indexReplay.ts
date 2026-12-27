/**
 * Whether a network's index is REPLAYING its rows from the deploy block: the
 * one answer, for every reader of the shared database.
 *
 * The indexer keeps the record (`apps/indexer/src/replayState.ts`, which says
 * when a replay starts and ends and how the latch works) and states the answer
 * on its routes. A pass in another Worker that acts on the indexed rows asks
 * the same question here before it acts: during a replay the rows are partial
 * and the scan's position is low, so "nothing stored" and "already past" mean
 * nothing. Such a pass waits unless {@link ReplayState.replaying} is exactly
 * `false`; `null` means the indexer cannot say.
 */

/**
 * `replay_reason` values (migration 0170): why the chain's rows are being
 * replayed from the deploy block. Set together with the reset that starts the
 * replay, and cleared by the scan once its cursor first comes within
 * one scan pass of the safe head (the indexer's `replayState.ts`).
 * `deployment`: a deployment was adopted, the first adoption included.
 * `rebuild`: the reorg guard found an indexed block replaced (#3411).
 */
export const REPLAY_DEPLOYMENT = 'deployment';
export const REPLAY_REBUILD = 'rebuild';
export type ReplayReason = typeof REPLAY_DEPLOYMENT | typeof REPLAY_REBUILD;

/** `reset_pending` values: which reset a set flag asks for. */
export const RESET_DIAMOND_CHANGE = 1;
export const RESET_REBUILD = 2;
/**
 * How close to the safe head the cursor must come for a replay to count as
 * caught up: one scan pass's window, so the NEXT pass reaches the head. It is
 * the same cut the ingest alarm uses to call a pass a backlog pass
 * (`chainIngestDO.shouldRearmForBacklog`). It is pinned equal to
 * `SCAN_PASS_MAX_BLOCKS` by test. It is not imported from there: this
 * package is below the indexer.
 */
export const REPLAY_CAUGHT_UP_BLOCKS = 2000;

/** The cursor kind of the diamond scan (`chainIndexer.CURSOR_KIND`, pinned by test). */
export const SCAN_CURSOR_KIND = 'diamond';

/** The read side alone: `/health/ingest` reads with a narrower handle. */
export interface ReplayReadDb {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      all<T = unknown>(): Promise<{ results?: T[] }>;
    };
  };
}

/** One chain's replay state, as `/health/ingest` and the read envelopes state it. */
export interface ReplayState {
  /** True while the chain's rows are being replayed; null when the indexer cannot say. */
  replaying: boolean | null;
  /** Why it is replaying: a deployment was adopted, or a reorganised block forced a rebuild. Null when not replaying or unknown. */
  reason: ReplayReason | null;
  /** The last block the scan completed through; null when there is no cursor. */
  cursorBlock: number | null;
  /** The chain's safe head as the last pass read it; null when that pass could not read one, or none has been recorded. */
  safeHead: number | null;
  /** When that head was read (unix seconds); null when none is recorded. */
  safeHeadObservedAt: number | null;
  /**
   * `safeHead - cursorBlock`, or null (unknown) when either is unknown.
   * Negative when the latest head read sits below the cursor (a lagging
   * provider). Kept as it is, not clamped to 0.
   */
  lagBlocks: number | null;
  /** The replay counts as caught up once `lagBlocks` is at most this. */
  caughtUpWithinBlocks: number;
}

/** The state when nothing is known. */
export function unknownReplayState(): ReplayState {
  return {
    replaying: null,
    reason: null,
    cursorBlock: null,
    safeHead: null,
    safeHeadObservedAt: null,
    lagBlocks: null,
    caughtUpWithinBlocks: REPLAY_CAUGHT_UP_BLOCKS,
  };
}

interface Row {
  chain_id: number;
  reset_pending: number | null;
  replay_reason: string | null;
  last_block: number | null;
  safe_head: number | null;
  safe_head_at: number | null;
}

function toReason(raw: string | null): ReplayReason | null {
  return raw === REPLAY_DEPLOYMENT || raw === REPLAY_REBUILD ? raw : null;
}

function fromRow(r: Row): ReplayState {
  const cursorBlock = r.last_block;
  const safeHead = r.safe_head;
  const lagBlocks = cursorBlock === null || safeHead === null ? null : safeHead - cursorBlock;
  let replaying: boolean | null;
  let reason: ReplayReason | null;
  if ((r.reset_pending ?? 0) !== 0) {
    // A reset claimed and not yet landed: the rows are about to be cleared.
    replaying = true;
    reason = r.reset_pending === RESET_REBUILD ? REPLAY_REBUILD : REPLAY_DEPLOYMENT;
  } else {
    reason = toReason(r.replay_reason);
    // Only an empty latch says it is not replaying. A value that names no
    // reason ('unrecorded') says nobody noted it.
    replaying = r.replay_reason === null ? false : reason === null ? null : true;
  }
  return {
    replaying,
    reason,
    cursorBlock,
    safeHead,
    safeHeadObservedAt: r.safe_head_at,
    lagBlocks,
    caughtUpWithinBlocks: REPLAY_CAUGHT_UP_BLOCKS,
  };
}

/** True for the errors a database without migration 0170 (or 0063) raises. */
function isPreMigration(err: unknown): boolean {
  return /no such (table|column)/i.test((err as Error)?.message ?? '');
}

/**
 * Read the replay state of every chain with a deployment record, or of one
 * chain. A chain without a record is absent from the map. Callers state it
 * as {@link unknownReplayState}. On a database that predates migration 0170
 * the map is empty. Any other failure propagates, so a broken read is never
 * reported as "not replaying".
 */
export async function readReplayStates(db: ReplayReadDb, chainId?: number): Promise<Map<number, ReplayState>> {
  // One fixed statement for both uses: a null chain id reads every chain.
  const sql = `SELECT d.chain_id, d.reset_pending, d.replay_reason, c.last_block, d.safe_head, d.safe_head_at
                 FROM indexer_deployment d
                 LEFT JOIN indexer_cursor c ON c.chain_id = d.chain_id AND c.kind = ?
                WHERE ? IS NULL OR d.chain_id = ?`;
  const one = chainId ?? null;
  const args: unknown[] = [SCAN_CURSOR_KIND, one, one];
  let rows: Row[];
  try {
    rows =
      (
        await db
          .prepare(sql)
          .bind(...args)
          .all<Row>()
      ).results ?? [];
  } catch (err) {
    if (isPreMigration(err)) return new Map();
    throw err;
  }
  return new Map(rows.map((r) => [r.chain_id, fromRow(r)]));
}

/** One chain's replay state, or {@link unknownReplayState} when it has no record. */
export async function readReplayState(db: ReplayReadDb, chainId: number): Promise<ReplayState> {
  return (await readReplayStates(db, chainId)).get(chainId) ?? unknownReplayState();
}

/**
 * The same question inside a write: true only while the network's index is not
 * replaying and no reset is claimed. Takes one bound value, the chain id. For
 * a pass that read the state first and writes its own position later: a reset
 * landing between the two must not have its mark overwritten with a position
 * read before it.
 */
export const INDEX_SETTLED_SQL = `EXISTS (SELECT 1 FROM indexer_deployment d
  WHERE d.chain_id = ? AND d.reset_pending = 0 AND d.replay_reason IS NULL)`;

/** A pass that waits through replays acts on nothing older than this (six
 *  hours), the wait not counted. */
export const WAITING_ALERT_MAX_AGE_SECONDS = 6 * 60 * 60;
/** A replay claimed this soon after the last one ended carries on its wait:
 *  for as long as {@link freshSince} still allows for that one, some of what
 *  waited may not have gone out. */
export const REPLAY_WAIT_CARRIES_SECONDS = WAITING_ALERT_MAX_AGE_SECONDS;

/** Since when alerts waited for a network's latest replay, and when it ended (unix seconds, migration
 *  0175). `endedAt` is null while it is under way. */
export interface ReplayTimes {
  waitsSince: number;
  endedAt: number | null;
}

/** One network's {@link ReplayTimes}, or null when no replay was timed. */
export async function readReplayTimes(db: ReplayReadDb, chainId: number): Promise<ReplayTimes | null> {
  const { results } = await db
    .prepare('SELECT replay_waits_since AS waitsSince, replay_ended_at AS endedAt FROM indexer_deployment WHERE chain_id = ?')
    .bind(chainId)
    .all<{ waitsSince: number | null; endedAt: number | null }>();
  const r = results?.[0];
  return r && r.waitsSince !== null ? { waitsSince: r.waitsSince, endedAt: r.endedAt } : null;
}

/**
 * The oldest block time a pass that waits through replays still acts on, when
 * it acts on nothing older than `maxAge` seconds. The time a replay took is not
 * counted as age: for `maxAge` after one ends, the bound reaches back by as
 * much as the replay lasted, so what happened just before or during it is
 * treated as it would have been without the wait. `ceiling` bounds the whole,
 * so a very long replay never brings back old news.
 */
export function freshSince(now: number, maxAge: number, ceiling: number, replay: ReplayTimes | null): number {
  const bound = now - maxAge;
  if (replay === null || replay.endedAt === null) return bound;
  if (now - replay.endedAt > maxAge) return bound;
  return Math.max(now - ceiling, bound - Math.max(0, replay.endedAt - replay.waitsSince));
}
