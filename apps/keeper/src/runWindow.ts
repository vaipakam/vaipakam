/**
 * How a pass spends one run's window (#2572 r5).
 *
 * A run's deadline ({@link PassTick.deadlineMs}) bounds every send, so whatever
 * a run has not reached by then waits for the next run. Three rules keep that
 * from starving any work, and every pass that loops under the deadline follows
 * them:
 *
 *   1. Chains run side by side. One deadline covers the whole pass, so chains
 *      run in series would let a slow early chain spend the window of every
 *      chain after it, run after run.
 *   2. A list walked in a fixed order starts at a point that moves each run
 *      (`rotate.ts`: `rotate` for a list held whole, `pagedWalk` for one read
 *      in pages, whose start moves by item, not by page). Otherwise the
 *      deadline cuts the same tail off every run, and that tail is never
 *      reached.
 *   3. A pass that reads before it sends stops reading early enough to leave
 *      its sends time ({@link readCutoffMs}). Otherwise a slow read phase uses
 *      the whole window, every send is refused, and the next run repeats it.
 *      Refusing new reads at the cutoff is not enough on its own: a read
 *      already in flight can outlast it, so a read phase whose callers must
 *      not wait past the cutoff reads through `settledRead` (`batchRead.ts`),
 *      which abandons such a read at the cutoff (`settleBy` for a single
 *      read, such as a fee quote ahead of a send). A read stage that feeds a
 *      LATER read stage leaves that stage a reserve the same way
 *      ({@link priorStageCutoffMs}), so a stage that runs to its cutoff never
 *      leaves the one after it no time at all; and a stage run ahead of
 *      others takes only a share of the window ({@link leadStageCutoffMs}).
 *      Runners that send, one after another in one window, share it the same
 *      way ({@link runInTurn}).
 *
 * Leaf module: no keeper imports, so any pass (and the schedule) can use it.
 */
import type { PassTick } from './passSchedule';

/** What a run leaves for its own wrap-up (logging, alert de-dup writes). */
export const RUN_DEADLINE_MARGIN_MS = 30_000;

/** How much of a run's window a read phase leaves for the sends it feeds. */
export const SEND_RESERVE_MS = 10_000;

/** When a read phase that feeds sends must stop: the run's deadline less the
 *  send reserve. Pure. */
export function readCutoffMs(deadlineMs: number): number {
  return deadlineMs - SEND_RESERVE_MS;
}

/**
 * When the reads that feed a walk must stop: `walkReserveMs` is the time the
 * walk itself keeps in hand before `walkEndMs` (a bundled send needs its send
 * and receipt wait), so the walk stops starting work that much earlier, and
 * the reads must stop earlier still to leave it {@link SEND_RESERVE_MS} of
 * work. Pure.
 */
export function walkReadCutoffMs(walkEndMs: number, walkReserveMs: number): number {
  return readCutoffMs(walkEndMs - walkReserveMs);
}

/** How much time a read stage leaves for the read stage it feeds. */
export const STAGE_RESERVE_MS = 5_000;

/** When a read stage that feeds a later read stage, which must finish by
 *  `nextStageCutoffMs`, must stop. Pure. */
export function priorStageCutoffMs(nextStageCutoffMs: number): number {
  return nextStageCutoffMs - STAGE_RESERVE_MS;
}

/**
 * When a stage that runs AHEAD of others in the same read window must stop:
 * at most `share` of the time left before `cutoffMs`, measured from `nowMs`.
 * A stage that goes first so nothing can hold it back (a pass's owner
 * alerts) must not in turn use the window the stages after it need, so it
 * takes a share of it and leaves the rest. Pure.
 */
export function leadStageCutoffMs(nowMs: number, cutoffMs: number, share: number): number {
  return nowMs + Math.max(0, Math.floor((cutoffMs - nowMs) * share));
}

/** One of several runners that share a schedule slot, or one chain's turn in it. */
export interface TurnRunner {
  /** Whether it will work this run. One that is switched off is still called
   *  (it says so itself) but no time is set aside for it. */
  readonly works: boolean;
  readonly run: (tick: PassTick) => Promise<void>;
}

/**
 * Run `runners` one after another inside ONE window, so that none can use the
 * time of those after it: each is given a deadline at an equal share of what is
 * left among the runners still to work, itself included. The last gets all that
 * is left, and time an earlier one did not use goes to the later ones. A runner
 * bounds its reads and sends by the tick it is handed, as it would alone.
 */
export async function runInTurn(tick: PassTick, runners: readonly TurnRunner[], nowMs: () => number = Date.now): Promise<void> {
  let left = runners.filter((r) => r.works).length;
  for (const r of runners) {
    const deadlineMs = r.works ? leadStageCutoffMs(nowMs(), tick.deadlineMs, 1 / left) : tick.deadlineMs;
    if (r.works) left -= 1;
    // eslint-disable-next-line no-await-in-loop
    await r.run({ ...tick, deadlineMs });
  }
}

/** Which run of a pass this is, counting `stepMs` steps from the tick's
 *  SCHEDULED time, so a late delivery does not repeat the previous run's
 *  starting point. Only an invocation that is not a cron tick reads the clock.
 *  `stepMs` is the pass's cadence. */
export function runIndex(tick: PassTick, stepMs: number, nowMs: number = Date.now()): number {
  return Math.floor((tick.scheduledTimeMs ?? nowMs) / stepMs);
}
