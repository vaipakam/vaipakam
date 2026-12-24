/**
 * #4531 — "you repay X by date Y", as one statement on a review that opens
 * a loan for the borrower: the whole amount, the due date and the end of the
 * grace period in the reader's own time zone, and the first interest payment
 * where the loan has a schedule. The dates are worked out from the moment
 * the review was read, and a pause or an outage can move them later, which
 * the review's own rows say.
 */
import type { CopyAccess } from '../copy/useCopy';
import { INTERVAL_DAYS, isCadence } from '../offers/cadence';
import { figured, type ReceiptSection, type ReceiptText } from '../receipt/types';
import { formatLocal } from '../ui/format';

const DAY = 86_400;

export interface DueFacts {
  /** Principal and interest to the due date. No late fee is due by then. */
  total: bigint;
  termDays: number | bigint;
  /** The grace period for this term now; null when unread. */
  graceSeconds: bigint | null;
  /** The interest schedule, by enum position; 0 is none. */
  cadence: number;
  /** When the loan opens, in Unix seconds; null when that waits for a lender,
   *  who may lend less or at a lower rate: `total` is then the most it can be. */
  opensAt: number | null;
}

/** `amount` words a figure of the lent asset, exactly when asked. */
export function dueSection(f: DueFacts, amount: (v: bigint, exact: boolean) => string, copy: Pick<CopyAccess, 'text' | 'format'>): ReceiptSection {
  const { text, format } = copy;
  const term = Number(f.termDays);
  const interval = isCadence(f.cadence) ? INTERVAL_DAYS[f.cadence] : 0;
  const lines: ReceiptText[] = [];
  if (f.opensAt === null) {
    lines.push(figured((x) => format('dueLine.later', { total: amount(f.total, x), days: String(term) })));
    if (interval > 0) lines.push(format('dueLine.firstLater', { days: String(interval) }));
  } else {
    const due = f.opensAt + term * DAY;
    lines.push(figured((x) => format('dueLine.now', { total: amount(f.total, x), date: formatLocal(due) })));
    lines.push(f.graceSeconds === null ? text('shortTerm.graceUnread') : format('dueLine.grace', { date: formatLocal(due + Number(f.graceSeconds)) }));
    if (interval > 0) lines.push(format('dueLine.first', { date: formatLocal(f.opensAt + interval * DAY) }));
  }
  return { title: text('dueLine.title'), body: lines };
}
