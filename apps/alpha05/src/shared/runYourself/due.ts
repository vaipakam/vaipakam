/**
 * #4428 — which step, if any, a party may run themselves on a loan now.
 *
 * The protocol's own verdicts decide that a step is due: `defaultable`
 * (every gate `triggerDefault` applies that a read can answer) and the
 * period preview's `canSettleNow`, beside the settlement switch and the
 * pause. The step is offered only once it is OVERDUE on the chain's clock:
 * due for longer than its pass's interval plus the margin. Anything unread
 * offers nothing; the page never claims the runner missed a turn it cannot
 * place.
 */
import type { LoanView } from '../positions/loanView';
import type { SaleStep } from './review';
import { isOverdue } from './steps';

export interface DueRun {
  step: SaleStep;
  /** When it became due (unix seconds, chain time). */
  dueAt: bigint;
}

type DueInputs = Pick<LoanView, 'defaultable' | 'deadlines' | 'schedule' | 'periodicOn' | 'paused' | 'chainNow'>;

export function dueRunStep(v: DueInputs): DueRun | null {
  // A default ends the loan, so it outranks the period: a loan that may
  // be defaulted is not offered a settlement of one of its periods.
  if (v.defaultable === true) {
    const graceEnd = v.deadlines?.graceEnd ?? null;
    return isOverdue('default', graceEnd, v.chainNow) && graceEnd !== null ? { step: 'default', dueAt: graceEnd } : null;
  }
  if (v.defaultable === null) return null;
  const s = v.schedule;
  if (s === null || s.canSettleNow !== true || v.periodicOn !== true || v.paused !== false) return null;
  return isOverdue('settle', s.graceEndsAt, v.chainNow) ? { step: 'settle', dueAt: s.graceEndsAt } : null;
}
