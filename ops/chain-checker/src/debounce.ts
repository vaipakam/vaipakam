/**
 * Twice running (#4430). A run reads the chain and the index a few seconds
 * apart and the index moves every minute, so one sighting of a difference may
 * be an event that landed between two reads. A difference is CONFIRMED only
 * when the run before saw the same key too; only confirmed differences reach
 * the ops chat. The run before is the status this job last published.
 */
import type { Finding } from './types';

export interface TrackedFinding extends Finding {
  /** When this difference was first seen in an unbroken series of runs. */
  since: string;
  /** How many runs in a row have seen it. */
  runs: number;
  /**
   * Set when this run could not compare the part the difference belongs to:
   * the difference is carried as it stood, neither seen again nor cleared.
   */
  carried?: true;
}

/**
 * This run's findings against the last run's. A difference from the last run
 * whose part this run did not compare (`notCompared(key)`) is CARRIED as it
 * stood: an unknown answer is not a recovery, so it neither clears (which
 * would close its alert) nor counts as one more sighting. A part not checked
 * is itself never carried: it is reported afresh each run.
 */
export function track(
  previous: readonly TrackedFinding[],
  current: readonly Finding[],
  at: string,
  notCompared: (key: string) => boolean = () => false,
): TrackedFinding[] {
  const before = new Map(previous.map((f) => [f.key, f]));
  const seen = current.map((f): TrackedFinding => {
    const p = before.get(f.key);
    return { ...f, since: p ? p.since : at, runs: p ? p.runs + 1 : 1 };
  });
  const now = new Set(current.map((f) => f.key));
  const carried = previous
    .filter((p) => p.kind !== 'unchecked' && !now.has(p.key) && notCompared(p.key))
    .map((p): TrackedFinding => ({ ...p, carried: true }));
  return [...seen, ...carried];
}

export const confirmed = (tracked: readonly TrackedFinding[]): TrackedFinding[] => tracked.filter((f) => f.runs >= 2);
