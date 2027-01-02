/**
 * Whether a chain's index is REPLAYING, and how far it is behind the chain's
 * safe head (#3733).
 *
 * WHY. Two events clear a chain's rows and replay them from the deploy
 * block: adopting a deployment (`deploymentEpoch.ts`, the first adoption
 * included) and the reorg guard's rebuild (`reorgGuard.ts`). Until the replay
 * reaches the safe head, every list and position status the indexer serves for
 * that chain is partial. A loan can be missing, an offer can show as open when
 * it was filled long ago, and a repaid loan can still show as active. The
 * cursor's AGE does not reveal this: a replay scans every few seconds, so its
 * age stays small, and a reader that judged freshness by age called a
 * half-built index fresh.
 *
 * WHERE IT IS SAID. `/health/ingest` states it per chain (`replay`), and every
 * chain-keyed read states it for its chain (`ingest`, replayEnvelope.ts). So
 * the index says it is replaying, says why, and states the gap in blocks.
 *
 * THE LATCH. `indexer_deployment.replay_reason` is set by the write that
 * starts the replay (the adoption, the Diamond-change claim, the rebuild
 * request), in the same statement, and is cleared only by
 * {@link chainHeadStatement}, which every settled pass runs: in its cursor
 * write's batch when it scanned, on its own when it was already caught up.
 * It clears once a settled pass finds the cursor
 * within {@link REPLAY_CAUGHT_UP_BLOCKS} of the safe head, with the head not
 * below the cursor (a lagging provider proves nothing), and never while
 * a reset is still pending. After that, ordinary lag (a slow provider, a
 * held tick) is reported as lag. It is not called a replay, because the rows
 * were complete up to the cursor all along.
 *
 * WHAT IS UNKNOWN IS SAID TO BE UNKNOWN.
 *  - No settled head read: the pass records the head as NULL, and the lag
 *    is null (unknown), never 0.
 *  - No cursor yet (a reset just cleared it): the lag is null.
 *  - No deployment record, or a database without migration 0170: `replaying`
 *    is null (unknown), not false.
 *  - A deployment record older than that migration: its `replay_reason` is the
 *    column's default, 'unrecorded', which is unknown too, until a settled
 *    pass finds the cursor caught up and clears it.
 *
 * The safe head lives on the deployment record, not in a chain-scoped table,
 * so it costs the pass one statement and survives the resets it is read
 * against.
 *
 * Read paths run on every request and must tolerate the previous schema
 * (CLAUDE.md, D1 schema discipline). So the read treats a missing 0170
 * column as "unknown", never as an error and never as "not
 * replaying".
 *
 * WHERE THE READ IS. In `@vaipakam/lib/indexReplay`, because the agent's
 * alert passes ask the same question of the same record. This module is the
 * write side.
 */
import { REPLAY_CAUGHT_UP_BLOCKS, REPLAY_WAIT_CARRIES_SECONDS, SCAN_CURSOR_KIND } from '@vaipakam/lib/indexReplay';
import { redactedError } from '@vaipakam/lib/errorDescription';

/**
 * The assignments a claim makes beside `replay_reason` (migration 0182): when
 * the replay began, since when the alerts wait, that it has not ended, and
 * that nobody was told of it. Binds {@link replayBeginsBinds}. A claim that
 * lands while a replay is under way changes none of them: to a reader the two
 * are one replay. A claim soon after one ended is a new replay, but alerts of
 * the first may still be waiting (they go out a few owners at a time), so the
 * wait goes on from where it began.
 */
const REPLAY_UNDER_WAY_SQL = 'replay_reason IS NOT NULL AND replay_started_at IS NOT NULL';
export const REPLAY_BEGINS_SQL = `replay_started_at = CASE WHEN ${REPLAY_UNDER_WAY_SQL} THEN replay_started_at ELSE ? END,
              replay_waits_since = CASE WHEN ${REPLAY_UNDER_WAY_SQL} OR replay_ended_at >= ? THEN COALESCE(replay_waits_since, ?) ELSE ? END,
              replay_ended_at = NULL,
              replay_notice = CASE WHEN ${REPLAY_UNDER_WAY_SQL} THEN replay_notice ELSE 0 END`;

/** What {@link REPLAY_BEGINS_SQL} binds, in its order. */
export function replayBeginsBinds(nowSec: number): number[] {
  return [nowSec, nowSec - REPLAY_WAIT_CARRIES_SECONDS, nowSec, nowSec];
}

/** The write side: one statement. */
export interface ReplayWriteDb {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      run(): Promise<unknown>;
    };
  };
}

/** The stored cursor has caught up: `?1` the head, `?3` the cursor kind, `?4` how close. */
const CAUGHT_UP_SQL = `(?1 IS NOT NULL AND reset_pending = 0
                 AND ?1 - (SELECT c.last_block FROM indexer_cursor c
                            WHERE c.chain_id = indexer_deployment.chain_id AND c.kind = ?3) BETWEEN 0 AND ?4)`;

/**
 * The statement that records the safe head a pass learned and ends a replay
 * the cursor has caught up with. `safeHead` is null when the pass could not
 * read a settled head (the hold of #2201): the head is then recorded as
 * unknown, and no replay ends on a guess.
 *
 * A head below the stored cursor never ends a replay: it says nothing about
 * how far the chain is ahead. The head is still recorded as read.
 *
 * It reads the scan cursor itself, so a replay ends only against the cursor
 * actually stored. The scanned path puts it in the same batch as its cursor
 * write (one transaction), where it sees the cursor that write just stored. It
 * never ends a replay while a reset is pending, so a claimed reset is never
 * announced as finished.
 */
export function chainHeadStatement<S>(
  db: { prepare(sql: string): { bind(...args: unknown[]): S } },
  args: { chainId: number; safeHead: bigint | null; nowSec?: number },
): S {
  const nowSec = args.nowSec ?? Math.floor(Date.now() / 1000);
  const head = args.safeHead === null ? null : Number(args.safeHead);
  return db
    .prepare(
      `UPDATE indexer_deployment
          SET safe_head = ?1, safe_head_at = ?2,
              replay_ended_at = CASE WHEN replay_reason IS NOT NULL AND ${CAUGHT_UP_SQL} THEN ?2 ELSE replay_ended_at END,
              replay_reason = CASE WHEN ${CAUGHT_UP_SQL} THEN NULL ELSE replay_reason END
        WHERE chain_id = ?5`,
    )
    .bind(head, nowSec, SCAN_CURSOR_KIND, REPLAY_CAUGHT_UP_BLOCKS, args.chainId);
}

/**
 * {@link chainHeadStatement}, run on its own: the paths that write no cursor
 * (a caught-up pass, a pass held on an unsettled head).
 *
 * Fail-open, logged: a failed write leaves the previous record. That record
 * can only overstate a replay (the latch stays set), never end one early, so
 * a write error must not fail the pass.
 */
export async function recordChainHead(
  db: ReplayWriteDb,
  args: { chainId: number; safeHead: bigint | null; nowSec?: number },
): Promise<void> {
  try {
    await chainHeadStatement(db, args).run();
  } catch (err) {
    console.error(`[replayState] chain ${args.chainId}: recording the safe head failed`, redactedError(err));
  }
}
