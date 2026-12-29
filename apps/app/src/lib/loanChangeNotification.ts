/**
 * #4192 — what an inbox row says about a loan's terms, from the chain event's
 * own figures: a change that was made (by both sides' agreement, or an
 * extension within the limits they had set), or one side's agreement to new
 * terms. A figure the row does not carry is left out, never worked out from
 * the loan as it is now.
 */
import type { IndexedNotification } from '../data/indexer';

export type LoanChangeStatement =
  | {
      kind: 'made';
      oldRateBps: number;
      newRateBps: number;
      /** Days added to the due date; null where the term started again. */
      addedDays: number | null;
      /** The term that started again, where one did. */
      newTerm: { days: number; from: number } | null;
    }
  | { kind: 'proposed'; rateBps: number; addedDays: number; countsFrom: number; until: number };

export const LOAN_CHANGE_KINDS: ReadonlySet<string> = new Set(['loan_extended', 'loan_terms_agreed', 'loan_change_proposed']);

const num = (v: unknown): number | null => {
  if (typeof v !== 'string' || !/^[0-9]+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
};

/** The statement, or null when the row carries none this build can read whole. */
export function loanChangeOf(row: Pick<IndexedNotification, 'kind' | 'data'>): LoanChangeStatement | null {
  const d = row.data;
  if (!LOAN_CHANGE_KINDS.has(row.kind) || !d || typeof d !== 'object') return null;
  if (row.kind === 'loan_change_proposed') {
    const [rateBps, addedDays, countsFrom, until] = [num(d.rateBps), num(d.addedDays), num(d.countsFrom), num(d.until)];
    if (rateBps === null || addedDays === null || countsFrom === null || until === null) return null;
    return { kind: 'proposed', rateBps, addedDays, countsFrom, until };
  }
  const [oldRateBps, newRateBps] = [num(d.oldRateBps), num(d.newRateBps)];
  const [oldDays, newDays] = [num(d.oldDurationDays), num(d.newDurationDays)];
  const [oldStart, newStart] = [num(d.oldStartTime), num(d.newStartTime)];
  if (oldRateBps === null || newRateBps === null || oldDays === null || newDays === null || oldStart === null || newStart === null) return null;
  // The start is the same: the term grew by whole days. Another start: the
  // term counts again from there, so the days are not a difference.
  const kept = oldStart === newStart && newDays >= oldDays;
  return {
    kind: 'made',
    oldRateBps,
    newRateBps,
    addedDays: kept ? newDays - oldDays : null,
    newTerm: kept ? null : { days: newDays, from: newStart },
  };
}
