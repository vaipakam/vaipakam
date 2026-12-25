/**
 * How often the agent's scheduled tick does work (#2236).
 *
 * Its own module rather than an export of the Worker entry: a named export of
 * the main module is read by the runtime as a candidate entrypoint, so plain
 * values stay out of it.
 */

/** Minutes between the ticks that do work. See the note at the top of
 *  `scheduled()` in `index.ts` for why five. */
export const AGENT_TICK_CADENCE_MINUTES = 5;

/**
 * #3434 — the owner alert passes run in invocations of their own, on minutes
 * the main tick leaves idle, so each has a whole invocation's subrequest and
 * query allowance (`ownerAlertBudget.ts`) instead of sharing the main tick's,
 * which the reminder pass already spends (`MAX_SUBREQUESTS_PER_INVOCATION`).
 * The vault outflow pass runs two minutes after each main tick and the
 * delegation watch three. The fourth minute is shared: the vault code change
 * alerts (#3422) take it after every other main tick, the watched-loan alerts
 * (#3769) after the ones between, so each of those two runs every ten minutes.
 */
export const OUTFLOW_TICK_OFFSET_MINUTES = 2;
export const DELEGATION_TICK_OFFSET_MINUTES = 3;
export const SHARED_TICK_OFFSET_MINUTES = 4;

/** The owner alert passes, by the minute they run in. */
export type OwnerAlertPass = 'outflow' | 'delegation' | 'vaultCode' | 'watchedLoans';

/** Minutes between two runs of each pass. */
export const OWNER_PASS_CADENCE_MINUTES: Record<OwnerAlertPass, number> = {
  outflow: AGENT_TICK_CADENCE_MINUTES,
  delegation: AGENT_TICK_CADENCE_MINUTES,
  vaultCode: 2 * AGENT_TICK_CADENCE_MINUTES,
  watchedLoans: 2 * AGENT_TICK_CADENCE_MINUTES,
};

/** Which owner alert pass this minute belongs to, or null. A missing or
 *  unreadable schedule time is null: the main tick fails open on it
 *  (`isTickDue`), and an owner alert pass must not take that tick's place. */
export function ownerAlertPassAt(scheduledTimeMs: number | undefined): OwnerAlertPass | null {
  if (typeof scheduledTimeMs !== 'number' || !Number.isFinite(scheduledTimeMs)) return null;
  const ofHour = new Date(scheduledTimeMs).getUTCMinutes();
  const minute = ofHour % AGENT_TICK_CADENCE_MINUTES;
  if (minute === OUTFLOW_TICK_OFFSET_MINUTES) return 'outflow';
  if (minute === DELEGATION_TICK_OFFSET_MINUTES) return 'delegation';
  if (minute === SHARED_TICK_OFFSET_MINUTES) {
    return ofHour % OWNER_PASS_CADENCE_MINUTES.vaultCode === SHARED_TICK_OFFSET_MINUTES ? 'vaultCode' : 'watchedLoans';
  }
  return null;
}

/**
 * #3334 — the grace-period sale relay pass runs in an invocation of its own,
 * one minute after each main tick, so its database queries (two per pass and
 * four per order, at most eight orders) never share the main tick's
 * allowance, which the reminder pass already spends.
 */
export const GRACE_RELAY_TICK_OFFSET_MINUTES = 1;

/** Whether this minute is the grace relay pass's. A missing or unreadable
 *  schedule time is not: the main tick fails open on it. */
export function graceRelayPassAt(scheduledTimeMs: number | undefined): boolean {
  if (typeof scheduledTimeMs !== 'number' || !Number.isFinite(scheduledTimeMs)) return false;
  return new Date(scheduledTimeMs).getUTCMinutes() % AGENT_TICK_CADENCE_MINUTES === GRACE_RELAY_TICK_OFFSET_MINUTES;
}
