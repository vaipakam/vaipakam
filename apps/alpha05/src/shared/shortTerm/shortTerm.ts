/**
 * #4546 — what a short term changes for the borrower, as facts on the review:
 * the grace period and the late fee do not shrink with the term, and a longer
 * term with interest by time can be repaid on the same day anyway. Nothing
 * here recommends a term; every figure is the protocol's own setting read for
 * this review, and one that could not be read is said to be unread.
 */
import type { CopyAccess } from '../copy/useCopy';
import { figured, type ReceiptSection, type ReceiptText } from '../receipt/types';
import { formatBps, formatSpan } from '../ui/format';
import type { LateFeeSchedule } from '../whatIf/whatIf';

/** The first term these facts are not stated for, in days. */
export const SHORT_TERM_BELOW_DAYS = 7;

export function isShortTerm(termDays: number | bigint): boolean {
  return BigInt(termDays) < BigInt(SHORT_TERM_BELOW_DAYS);
}

export interface ShortTermFacts {
  termDays: number | bigint;
  /** The grace period for this term now; null when unread. */
  graceSeconds: bigint | null;
  /** The late-fee schedule; null when unread. */
  lateFee: LateFeeSchedule | null;
  /** The principal the late fee is a share of. */
  principal: bigint;
  /** Interest by time, rather than the whole term's interest. */
  proRata: boolean;
}

const BPS = 10_000n;

/** The section a borrower's review adds for a short term; none for a longer
 *  one. `amount` words a figure of the lent asset, exactly when asked. */
export function shortTermSections(f: ShortTermFacts, amount: (v: bigint, exact: boolean) => string, copy: Pick<CopyAccess, 'text' | 'format'>): ReceiptSection[] {
  if (!isShortTerm(f.termDays)) return [];
  const { text, format } = copy;
  const fee = f.lateFee;
  const lines: ReceiptText[] = [
    f.graceSeconds === null ? text('shortTerm.graceUnread') : format('shortTerm.grace', { span: formatSpan(Number(f.graceSeconds)) }),
    fee === null
      ? text('shortTerm.lateUnread')
      : figured((exact) =>
          format('shortTerm.late', {
            principal: amount(f.principal, exact),
            firstFee: amount((f.principal * fee.firstDayBps) / BPS, exact),
            first: formatBps(fee.firstDayBps),
            perDay: formatBps(fee.perDayBps),
            capFee: amount((f.principal * fee.capBps) / BPS, exact),
            cap: formatBps(fee.capBps),
          }),
        ),
    text(f.proRata ? 'shortTerm.longer' : 'shortTerm.longerFullTerm'),
  ];
  return [{ title: text('shortTerm.title'), body: lines }];
}
