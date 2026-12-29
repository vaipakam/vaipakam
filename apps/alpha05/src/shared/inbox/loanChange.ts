import type { CopyAccess } from '../copy/useCopy';
import { formatBps, formatUtc } from '../ui/format';

/**
 * #4192 — what an alert about a loan's terms states, from the event's own
 * figures: a change that was made, or one side's agreement to new terms. A
 * row that does not carry every figure states none, and nothing is worked out
 * from the loan as it is now: where it stands is the loan page's to say.
 */
export type LoanChangeFacts =
  | {
      kind: 'made';
      oldRateBps: bigint;
      newRateBps: bigint;
      /** Days added to the due date; null where the term started again. */
      addedDays: bigint | null;
      /** The term that started again, where one did. */
      newTerm: { days: bigint; from: bigint } | null;
    }
  | { kind: 'proposed'; rateBps: bigint; addedDays: bigint; countsFrom: bigint; until: bigint };

const MAX_DATE_SECONDS = 8_640_000_000_000n;

export function loanChangeFacts(kind: string | null, data: Record<string, unknown> | null): LoanChangeFacts | null {
  const n = (key: string): bigint | null => {
    const v = data?.[key];
    if (typeof v !== 'string' || !/^\d{1,20}$/.test(v)) return null;
    const b = BigInt(v);
    return b <= MAX_DATE_SECONDS ? b : null;
  };
  if (kind === 'loan_change_proposed') {
    const [rateBps, addedDays, countsFrom, until] = [n('rateBps'), n('addedDays'), n('countsFrom'), n('until')];
    return rateBps === null || addedDays === null || countsFrom === null || until === null ? null : { kind: 'proposed', rateBps, addedDays, countsFrom, until };
  }
  if (kind !== 'loan_extended' && kind !== 'loan_terms_agreed') return null;
  const [oldRateBps, newRateBps, oldDays, newDays, oldStart, newStart] = [
    n('oldRateBps'),
    n('newRateBps'),
    n('oldDurationDays'),
    n('newDurationDays'),
    n('oldStartTime'),
    n('newStartTime'),
  ];
  if (oldRateBps === null || newRateBps === null || oldDays === null || newDays === null || oldStart === null || newStart === null) return null;
  // The same start: the term grew by whole days. Another start: the term
  // counts again from there, so the two lengths are not a difference.
  const kept = oldStart === newStart && newDays >= oldDays;
  return { kind: 'made', oldRateBps, newRateBps, addedDays: kept ? newDays - oldDays : null, newTerm: kept ? null : { days: newDays, from: newStart } };
}

/** The same in words, one line per term. */
export function loanChangeLines(f: LoanChangeFacts, { text, format }: Pick<CopyAccess, 'text' | 'format'>): string[] {
  const days = (n: bigint) => (n === 0n ? text('inbox.changeDueKept') : format('inbox.changeDays', { days: n.toString() }));
  if (f.kind === 'proposed')
    return [
      format('inbox.changeRate', { rate: formatBps(f.rateBps) }),
      days(f.addedDays),
      format('inbox.changeStands', { from: formatUtc(f.countsFrom), until: formatUtc(f.until) }),
    ];
  return [
    f.oldRateBps === f.newRateBps
      ? format('inbox.changeRateKept', { rate: formatBps(f.newRateBps) })
      : format('inbox.changeRateMoved', { before: formatBps(f.oldRateBps), after: formatBps(f.newRateBps) }),
    ...(f.addedDays === null ? [] : [days(f.addedDays)]),
    ...(f.newTerm === null ? [] : [format('inbox.changeNewTerm', { days: f.newTerm.days.toString(), from: formatUtc(f.newTerm.from) })]),
  ];
}
