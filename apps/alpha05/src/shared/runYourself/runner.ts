/**
 * #4582 — whether the platform's automatic runner for a loan's standing
 * steps is switched on here, as the capability service reports it.
 *
 * The answer is the keeper's own report of its pass (`caps.keeper`), the
 * same source every other pass's posture on this app reads. Nothing here
 * guesses: a pass the service has not reported, or a report it could not
 * read, is `unknown`, and the surface says so. Even a pass that is on acts
 * on its own schedule and can be late, so the page never promises it acts;
 * every step it runs is open to anyone, and the page offers it once due.
 */
import type { KeeperPassPosture, Posture } from '../capability/types';
import type { CopyKey } from '../copy/useCopy';

/** The keeper passes behind the loan page's standing steps (their names in
 *  the permissionless-steps ledger). */
export type RunnerPass = 'standingInstructions' | 'exitRunner';

export interface RunnerPosture {
  armed: Posture;
  /** When the keeper last reported, in unix seconds; null when never or
   *  unknown. */
  reportedAt: number | null;
}

/** The pass's posture, `unknown` when the service has no row for it. */
export function runnerPosture(keeper: readonly KeeperPassPosture[] | null | undefined, pass: RunnerPass): RunnerPosture {
  const row = keeper?.find((k) => k.pass === pass);
  return row ? { armed: row.armed, reportedAt: row.reportedAt } : { armed: 'unknown', reportedAt: null };
}

const LINE: Readonly<Record<RunnerPass, Readonly<Record<Posture, CopyKey>>>> = {
  standingInstructions: {
    present: 'runYourself.runnerStandingOn',
    absent: 'runYourself.runnerStandingOff',
    unknown: 'runYourself.runnerStandingUnknown',
  },
  exitRunner: {
    present: 'runYourself.runnerExitOn',
    absent: 'runYourself.runnerExitOff',
    unknown: 'runYourself.runnerExitUnknown',
  },
};

/** The sentence that states the pass's posture. */
export function runnerLineKey(pass: RunnerPass, armed: Posture): CopyKey {
  return LINE[pass][armed];
}
