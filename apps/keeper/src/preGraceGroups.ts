/**
 * apps/keeper — one pre-grace reminder per borrowing (Raaj 2026-12-20).
 *
 * A borrowing (`BorrowingFacet`, #3681) gathers up to 16 of one holder's loans
 * of one pair. Each part keeps its own due date (parts opened on different
 * days stay apart by whole days), so the pre-grace watcher used to send one
 * warning per part. This module decides, from what the watcher already read,
 * which reminders go out: one per borrowing when its earliest part nears its
 * due date, listing every part set to auto-refinance with the hours left to
 * its own due date, and counting apart the parts already past their due date
 * and the parts not listed; one per loan for a loan in no borrowing.
 *
 * Pure: no chain or D1 reads, so the rule is tested on its own. A read that
 * failed never silences a warning: a loan whose borrowing could not be read,
 * or whose borrowing's part list could not be read, is warned on its own, as
 * it was before borrowings were grouped.
 */

import type { Address } from 'viem';

/** Most parts a borrowing can hold (`BORROWING_MAX_LOANS_MAX`). A list longer
 *  than this is not a borrowing the contracts could have written, so its
 *  loans are warned one by one. */
export const BORROWING_PARTS_MAX = 16;

/** A loan inside the warning window, with its live borrower-position holder. */
export interface DueLoan {
  loanId: bigint;
  holder: Address;
  /** The effective due date on the loan clock, in seconds. */
  endTime: number;
}

/** One part a borrowing reminder lists. */
export interface NoticePart {
  loanId: bigint;
  endTime: number;
}

export type PreGraceNotice =
  | { kind: 'loan'; holder: Address; loanId: bigint; endTime: number }
  | {
      kind: 'borrowing';
      holder: Address;
      borrowingId: bigint;
      /** Every part set to auto-refinance and still before its due date,
       *  earliest first. */
      parts: NoticePart[];
      /** Parts of the borrowing already past their due date. */
      pastDue: number;
      /** Other parts of the borrowing not listed: not set to auto-refinance,
       *  or not read. */
      more: number;
      /** The parts inside the warning window now. The reminder goes when one
       *  of them is past its throttle, and stamps all of them, so a later part
       *  gets its own reminder when its own window opens. */
      due: bigint[];
    };

/** What the watcher read, for {@link planPreGraceNotices}. */
export interface PreGraceReads {
  /** Loans inside the warning window, each with its holder. */
  due: readonly DueLoan[];
  /** `borrowingOf(loanId)` per due loan: 0n = in no borrowing; absent = the
   *  read failed. */
  borrowingOf: ReadonlyMap<bigint, bigint>;
  /** `getBorrowingLoans(borrowingId)` per borrowing a due loan counts in;
   *  absent = the read failed. */
  borrowingLoans: ReadonlyMap<bigint, readonly bigint[]>;
  /** The due date of every loan set to auto-refinance, active and still
   *  before its due date, whether or not inside the window. */
  endTimeOf: ReadonlyMap<bigint, number>;
  /** Active loans read as already past their due date. */
  pastDue: ReadonlySet<bigint>;
}

/**
 * Turn one chain's reads into the reminders to send. A borrowing reminder
 * that would list a single part and nothing more is sent as the single-loan
 * warning, which says the same thing.
 */
export function planPreGraceNotices(reads: PreGraceReads): PreGraceNotice[] {
  const out: PreGraceNotice[] = [];
  const groups = new Map<string, { borrowingId: bigint; holder: Address; due: DueLoan[] }>();
  for (const d of reads.due) {
    const borrowingId = reads.borrowingOf.get(d.loanId);
    if (borrowingId === undefined || borrowingId === 0n) {
      out.push({ kind: 'loan', holder: d.holder, loanId: d.loanId, endTime: d.endTime });
      continue;
    }
    // A loan counts in a borrowing only while its token is with the
    // borrowing's owner, so the parts share a holder; keying on it as well
    // keeps a reminder from ever reaching a wallet for a part it does not hold.
    const key = `${borrowingId}:${d.holder.toLowerCase()}`;
    const g = groups.get(key) ?? { borrowingId, holder: d.holder, due: [] };
    g.due.push(d);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const loans = reads.borrowingLoans.get(g.borrowingId);
    const dueIds = new Set(g.due.map((d) => d.loanId));
    if (loans === undefined || loans.length > BORROWING_PARTS_MAX || !g.due.every((d) => loans.includes(d.loanId))) {
      // Unread, impossible, or out of step with `borrowingOf` (the two reads
      // straddled a change): warn each due loan on its own.
      for (const d of g.due) out.push({ kind: 'loan', holder: d.holder, loanId: d.loanId, endTime: d.endTime });
      continue;
    }
    const unique = [...new Set(loans)];
    const parts: NoticePart[] = [];
    for (const loanId of unique) {
      const endTime = reads.endTimeOf.get(loanId);
      if (endTime !== undefined) parts.push({ loanId, endTime });
    }
    parts.sort((x, y) => x.endTime - y.endTime || (x.loanId < y.loanId ? -1 : x.loanId > y.loanId ? 1 : 0));
    const pastDue = unique.filter((id) => !reads.endTimeOf.has(id) && reads.pastDue.has(id)).length;
    const more = unique.length - parts.length - pastDue;
    const due = [...dueIds].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    if (parts.length === 1 && pastDue === 0 && more === 0) {
      const d = g.due[0];
      out.push({ kind: 'loan', holder: d.holder, loanId: d.loanId, endTime: d.endTime });
      continue;
    }
    out.push({ kind: 'borrowing', holder: g.holder, borrowingId: g.borrowingId, parts, pastDue, more, due });
  }
  return out;
}
