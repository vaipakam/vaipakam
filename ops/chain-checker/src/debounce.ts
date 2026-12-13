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
}

export function track(previous: readonly TrackedFinding[], current: readonly Finding[], at: string): TrackedFinding[] {
  const before = new Map(previous.map((f) => [f.key, f]));
  return current.map((f) => {
    const p = before.get(f.key);
    return { ...f, since: p ? p.since : at, runs: p ? p.runs + 1 : 1 };
  });
}

export const confirmed = (tracked: readonly TrackedFinding[]): TrackedFinding[] => tracked.filter((f) => f.runs >= 2);
