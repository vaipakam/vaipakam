/**
 * Plain-language text for where the account's own withdrawal goes, shared by
 * every step that makes one (`data/ownWithdrawal.ts` holds the rule).
 */
import { copy } from '../content/copy';
import type { OwnWithdrawalPlan, WithdrawalOutcome } from '../data/ownWithdrawal';
import { formatDateTime, formatExactSpan, shortAddress } from './format';

/** Why this withdrawal can't be sent now; null while it can, or while the
 *  answer is still being read. */
export function withdrawalRefusalText(plan: OwnWithdrawalPlan): string | null {
  const w = copy.withdrawal;
  switch (plan.kind) {
    case 'unread':
      return { protection: w.protectionUnknown, escape: w.escapeUnknown, recovery: w.recoveryUnknown, limit: w.limitUnknown }[plan.what];
    case 'retired':
      return w.retired(shortAddress(plan.controller));
    case 'locked':
      return w.locked;
    case 'queueFull':
      return w.queueFull;
    case 'paused':
      return plan.exitOpensAt === null ? w.paused : `${w.paused} ${w.pausedExit(formatDateTime(plan.exitOpensAt))}`;
    default:
      return null;
  }
}

/** What the user is told before sending, beyond "paid to your wallet now". */
export function withdrawalNotes(plan: OwnWithdrawalPlan): string[] {
  const w = copy.withdrawal;
  switch (plan.kind) {
    case 'wallet':
      return plan.viaEscape ? [w.escape] : [];
    case 'recovery':
      // The whole address: it is where the money goes.
      return [w.recovery(plan.to)];
    case 'queued':
      if (plan.by === 'limit') return [w.limited(formatExactSpan(plan.delaySeconds))];
      return [
        w.queued(formatExactSpan(plan.delaySeconds)),
        ...(plan.limit === 'longer' ? [w.limitLonger] : []),
        ...(plan.cosign ? [w.cosign] : []),
        ...(plan.paused ? [w.queuedPaused] : []),
      ];
    default:
      return [];
  }
}

/** The review's "You receive" line for a withdrawal that can be sent. */
export function withdrawalReceives(plan: OwnWithdrawalPlan, amount: string): string {
  const w = copy.withdrawal;
  const lead = plan.kind === 'queued' ? w.toQueue(amount) : plan.kind === 'recovery' ? w.toRecovery(amount) : w.toWallet(amount);
  return [lead, ...withdrawalNotes(plan)].join(' ');
}

/** What a confirmed withdrawal did, from its receipt (`withdrawalOutcome`). */
export function withdrawalDoneText(outcome: WithdrawalOutcome | null): string {
  const w = copy.withdrawal;
  switch (outcome?.kind) {
    case 'queued':
      return w.doneQueued;
    case 'recovery':
      return w.doneRecovery(outcome.to);
    case 'wallet':
      return w.done;
    default:
      return w.doneUnread;
  }
}
