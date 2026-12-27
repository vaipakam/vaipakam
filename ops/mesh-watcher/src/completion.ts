/**
 * What makes a scheduled run a failure of the watcher itself.
 *
 * A broken ledger that was told is a success of the watcher, and a missing
 * reading is told as a coverage gap. A run fails when it could not do its
 * work: it did not complete, a message was refused, there is nowhere to send
 * one, or its own state could not be used.
 */

import type { JobWatchSummary } from './scheduledJobs';
import type { TickSummary } from './runner';

export function failuresOf(tick: TickSummary, jobs: JobWatchSummary | null): string[] {
  const failures: string[] = [];
  if (tick.error !== undefined) failures.push(`the tick did not complete: ${tick.error}`);
  if (!tick.deliveryConfigured) failures.push('no alert destination');
  const rejected = tick.deliveryFailures + (jobs?.delivery?.rejected ?? 0);
  if (rejected > 0) failures.push(`${rejected} message(s) rejected`);
  if (tick.stateDegraded || jobs?.delivery?.stateDegraded) failures.push('storage not usable');
  if (jobs?.error !== undefined) failures.push(`the job watch did not complete: ${jobs.error}`);
  return failures;
}

/** Whether the hourly job watch itself could not do its work. */
export function jobWatchFailed(jobs: JobWatchSummary): boolean {
  return (
    jobs.error !== undefined ||
    (jobs.delivery?.rejected ?? 0) > 0 ||
    jobs.delivery?.stateDegraded === true
  );
}
