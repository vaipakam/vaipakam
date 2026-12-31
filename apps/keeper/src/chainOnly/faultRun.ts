/**
 * Chain-only mode (#4850): how a database failure is classified, and the run
 * of consecutive transport faults that may let the keeper enter case B.
 *
 * Only a failure that leaves the database's state unknown to us counts as a
 * fault: no answer (the request failed or timed out), a 5xx from the API, or a
 * 429 from the SHARED database, which cannot take more work now.
 * Any answer the database or the API GAVE (a 4xx, an authentication refusal,
 * a statement error, a lease row naming another holder) is a decision made
 * somewhere else, and the keeper STOPS on it (Security condition 1): revoking
 * the API token is how an owner stops the keeper, so a refusal must never read
 * as an outage.
 *
 * The run is measured on the host's monotonic clock and must be unbroken: a
 * tick that answered, a refusal, or a gap between observations longer than
 * {@link MAX_OBSERVATION_GAP_MS} (a suspended machine, a stalled process)
 * starts it again.
 */

import type { KeeperDbName } from '@vaipakam/lib/keeperDbPolicy';

/** What one failed database call says about the database. */
export type DbFailureKind =
  /** No answer, a timeout, a 5xx, or a 429 from the shared database: its state is unknown. */
  | 'transport'
  /** An answer that refused or failed the request: never an outage. */
  | 'refused';

/**
 * Classify a failed call to database `db`. Reads the shape `host/d1Http.ts` throws
 * (`noAnswer`, `status`) and nothing else, so an error of any other shape is
 * `refused`: the keeper only enters the mode on a failure it can name as a
 * transport fault.
 */
export function classifyDbFailure(err: unknown, db: KeeperDbName): DbFailureKind {
  const seen = new Set<unknown>();
  for (let e: unknown = err; e && typeof e === 'object' && !seen.has(e); e = (e as { cause?: unknown }).cause) {
    seen.add(e);
    const x = e as { noAnswer?: unknown; status?: unknown };
    const status = typeof x.status === 'number' ? x.status : undefined;
    // The shared database says it has more work than it can take: it is not
    // answering, whoever caused it. The keeper's own database saying so stays
    // a refusal, because the lease and the journal live there.
    if (status === 429 && db === 'shared') return 'transport';
    // Any other 4xx is a refusal even when its body was then lost: the headers already
    // said no (a revoked token is a 401 or 403), and a refusal means stop.
    if (status !== undefined && status >= 400 && status <= 499) return 'refused';
    // Then no answer: a body that never arrived after 2xx or 5xx headers
    // carries their status too, and the database's state is still unknown.
    if (x.noAnswer === true) return 'transport';
    if (status !== undefined) return status >= 500 && status <= 599 ? 'transport' : 'refused';
  }
  return 'refused';
}

/** The longest gap between two observations that still continues a run.
 *  The machine ticks every minute; three minutes allows one slow tick. */
export const MAX_OBSERVATION_GAP_MS = 3 * 60_000;

/** One tick's view of a database. */
export type DbObservation = { kind: 'answered' } | { kind: DbFailureKind };

/** An unbroken run of transport faults, on the monotonic clock. */
export interface FaultRun {
  /** Monotonic time of the first fault in the run. */
  startedMono: number;
  /** Wall-clock time of the first fault, for the record and alerts only. */
  startedWall: number;
  /** Monotonic time of the latest fault in the run. */
  lastMono: number;
}

/**
 * The run after one more observation. Pure.
 * - an answer or a refusal ends the run (null);
 * - a fault continues the run when the last one was at most
 *   {@link MAX_OBSERVATION_GAP_MS} ago (and not in the future), else starts
 *   a new one at this observation.
 */
export function nextFaultRun(run: FaultRun | null, obs: DbObservation, nowMono: number, nowWall: number): FaultRun | null {
  if (obs.kind !== 'transport') return null;
  if (run !== null) {
    const gap = nowMono - run.lastMono;
    if (gap >= 0 && gap <= MAX_OBSERVATION_GAP_MS) return { ...run, lastMono: nowMono };
  }
  return { startedMono: nowMono, startedWall: nowWall, lastMono: nowMono };
}

/** How long the run has lasted, on the monotonic clock. */
export function faultRunLength(run: FaultRun | null): number {
  return run === null ? 0 : Math.max(0, run.lastMono - run.startedMono);
}
