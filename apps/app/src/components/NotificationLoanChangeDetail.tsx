/**
 * #4192 — the terms under an inbox row about a change of a loan's terms
 * (`lib/loanChangeNotification`). They are the event's own; where the loan
 * and an agreement stand now is the loan page's to say.
 */
import { copy } from '../content/copy';
import { formatDateTime } from '../lib/format';
import { loanChangeOf, type LoanChangeStatement } from '../lib/loanChangeNotification';
import { pctOfBps } from '../lib/termsNotification';
import type { IndexedNotification } from '../data/indexer';

export function loanChangeLines(s: LoanChangeStatement): string[] {
  const c = copy.notifications.loanChange;
  const days = (n: number) => (n === 0 ? c.dueKept : c.daysAdded(n));
  if (s.kind === 'proposed') {
    return [copy.notifications.terms.rate(pctOfBps(s.rateBps)), days(s.addedDays), c.countsFrom(formatDateTime(s.countsFrom)), c.standsUntil(formatDateTime(s.until))];
  }
  return [
    s.oldRateBps === s.newRateBps ? c.rateKept(pctOfBps(s.newRateBps)) : c.rateMoved(pctOfBps(s.oldRateBps), pctOfBps(s.newRateBps)),
    ...(s.addedDays !== null ? [days(s.addedDays)] : []),
    ...(s.newTerm !== null ? [c.newTerm(s.newTerm.days, formatDateTime(s.newTerm.from))] : []),
  ];
}

export function NotificationLoanChangeDetail({ row }: { row: IndexedNotification }) {
  const s = loanChangeOf(row);
  if (s === null) return null;
  return (
    <ul className="notif-row-terms" data-testid="notif-loan-change">
      {loanChangeLines(s).map((l, i) => (
        <li key={i} className="notif-row-sub">
          {l}
        </li>
      ))}
    </ul>
  );
}
