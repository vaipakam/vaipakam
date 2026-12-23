// apps/keeper/src/passPosture.ts
//
// The keeper's pass posture, written where the app can read it (#4584).
//
// The run record (`decisionRecord.ts`) says, in the keeper's PRIVATE database,
// whether each run's switch was on. Nothing outside the keeper may read that
// database, so the app could only say "not known" for whether a runner is on.
// This module copies the one fact the app needs, the switch decision, into
// the SHARED table `keeper_pass_posture` (indexer migration 0154): one row per
// runner per network the tick serves, replaced each time the runner judges its
// own switch. Rows go by the runner's name, not the schedule slot's: three
// runners share one slot (`positionUpkeep`, `fallbackEnd` and
// `heldLegRelease`), each with its own flag. The indexer serves it on
// `/health/keeper`, where a row older than max(15 minutes, 3 × its interval)
// reads as unknown.
//
// What is written: the pass name, on or off, how often the pass runs, when,
// and which build. Never a flag's value, never a figure, never a wallet. A
// pass that judged no switch in a run (`none`) writes nothing, so the row
// ages out to unknown rather than claiming a posture nobody decided.
//
// The rows are chain-scoped and the indexer clears them on a Diamond change,
// so each write carries the epoch fence in its own statement
// (`epochWriteGuard`): a report from a process still serving the old Diamond
// is refused rather than written into the new epoch. A write that fails, or
// is refused, is logged and dropped; it never reaches the pass.

import { redactedError } from '@vaipakam/lib/errorDescription';
import { epochWriteGuard } from './epochFence';

interface ArmedPosture {
  db: D1Database;
  chainIds: readonly number[];
  build: () => string;
  nowSec: () => number;
}

let armed: ArmedPosture | null = null;

/** Arm the posture report for this tick: where to write and which networks
 *  the tick serves. Called once per tick, after the epoch fence is armed. */
export function armPassPosture(
  db: D1Database,
  chainIds: readonly number[],
  build: () => string,
  nowSec: () => number = () => Math.floor(Date.now() / 1000),
): void {
  armed = { db, chainIds: [...chainIds], build, nowSec };
}

/** Report nothing until the next tick arms it: the chain-only tick runs without
 *  the shared database, so it never writes a posture through a target a normal
 *  tick left behind. */
export function disarmPassPosture(): void {
  armed = null;
}

/**
 * Report one pass's switch decision on every network the tick serves.
 * `intervalSec` is how often the pass runs. Never throws: a failed or
 * refused write is logged and the pass's own outcome is unchanged.
 */
export async function reportPassPosture(pass: string, on: boolean, intervalSec: number): Promise<void> {
  const a = armed;
  if (a === null || a.chainIds.length === 0) return;
  const at = a.nowSec();
  const build = a.build().slice(0, 80);
  const interval = Math.max(1, Math.round(intervalSec));
  try {
    const statements = a.chainIds.map((chainId) => {
      const guard = epochWriteGuard(chainId);
      return a.db
        .prepare(
          `INSERT INTO keeper_pass_posture (chain_id, pass, armed, interval_sec, reported_at, build)
           SELECT ?, ?, ?, ?, ?, ? WHERE ${guard.where}
           ON CONFLICT (chain_id, pass) DO UPDATE SET
             armed = excluded.armed,
             interval_sec = excluded.interval_sec,
             reported_at = excluded.reported_at,
             build = excluded.build`,
        )
        .bind(chainId, pass, on ? 1 : 0, interval, at, build, ...guard.binds);
    });
    const results = await a.db.batch(statements);
    const refused = a.chainIds.filter((_, i) => Number((results[i] as { meta?: { changes?: number } })?.meta?.changes ?? 0) === 0);
    if (refused.length > 0) {
      // eslint-disable-next-line no-console
      console.warn(`[keeper] ${pass} posture not written on ${refused.join(', ')}: the indexer's epoch moved since this tick launched`);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[keeper] ${pass} posture not written (${redactedError(err, { stack: false })})`);
  }
}
