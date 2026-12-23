// #4734 — a borrower request's due-by date, read the way the contract reads
// it (`LibDueBy`): a request may name a date its loans must be due by instead
// of a term, and each fill takes as its term the whole days left from the
// fill to that date, rounded down, refused below one day. The stored
// `durationDays` of such a request is only the term as of its creation.
//
// The keeper uses this ONLY to pre-filter pairs before a preview is spent:
// the preview and the fill read the chain's own clock and stay the authority.
// Because the keeper's clock and the block that runs the fill differ, the
// term is given as a window over a slack on both sides, and a pre-filter
// keeps a pair whenever some term in that window would fit. Pure.

/** Seconds in one day (`LibVaipakam.ONE_DAY`). */
const ONE_DAY = 86_400n;

/** `LibDueBy.MIN_TERM_DAYS`: a fill takes at least one whole day. */
export const DUE_BY_MIN_TERM_DAYS = 1n;

/** How far the keeper's clock may sit from the block that runs the preview
 *  or the fill, either way. A pair is kept if any moment in this range would
 *  give a fitting term. */
export const DUE_BY_CLOCK_SLACK_SEC = 300n;

/** The whole days left from `at` to `dueBy`, rounded down; zero when the date
 *  is not after `at` (`LibDueBy.daysLeft`). */
export function dueByDaysLeft(dueBy: bigint, at: bigint): bigint {
  return dueBy > at ? (dueBy - at) / ONE_DAY : 0n;
}

/** The terms a fill of an offer could take around `nowSec`, as an inclusive
 *  window. An offer without a due-by date (`dueBy` 0) has its own term at
 *  both ends. For a due-by request the low end is the term a block
 *  `slackSec` later would give and the high end the term a block `slackSec`
 *  earlier would give; `hi` below {@link DUE_BY_MIN_TERM_DAYS} means no fill
 *  in the window can be taken (`DueByTooClose`). */
export function termWindow(
  o: { durationDays: bigint; dueBy?: bigint },
  nowSec: bigint,
  slackSec: bigint = DUE_BY_CLOCK_SLACK_SEC,
): { lo: bigint; hi: bigint } {
  const dueBy = o.dueBy ?? 0n;
  if (dueBy === 0n) return { lo: o.durationDays, hi: o.durationDays };
  const later = nowSec + slackSec;
  const earlier = nowSec > slackSec ? nowSec - slackSec : 0n;
  return { lo: dueByDaysLeft(dueBy, later), hi: dueByDaysLeft(dueBy, earlier) };
}
