/**
 * #4734 — a borrower request that names the date it must be repaid by
 * ("Due by") in place of a term.
 *
 * The protocol keeps in the offer's `durationDays` the term as of creation or
 * the latest fill, and binds a fill to the whole days left to the date at that
 * fill (`LibDueBy.term`, rounded down). So the term this app shows, prices and
 * signs for such a request is read here, from the date and the clock, never
 * from the stored figure. A signature made just before the next whole day
 * passes and filled after it is refused (`OfferTermsMismatch(9)`) and the
 * reader signs again.
 */

/** One day in seconds, as `LibDueBy` counts whole days. */
export const DAY_SECONDS = 86_400n;

/** Whole days from `now` to `dueBy` (unix seconds), rounded down; 0 once the
 *  date is less than one day away. */
export function dueByDaysLeft(dueBy: bigint, now: bigint): bigint {
  return dueBy > now ? (dueBy - now) / DAY_SECONDS : 0n;
}

/** The term a fill at `now` binds: the stored term, or on a dated request
 *  the whole days left to its date. */
export function termAtFill(durationDays: bigint, dueBy: bigint, now: bigint): bigint {
  return dueBy === 0n ? durationDays : dueByDaysLeft(dueBy, now);
}

/** The clock in unix seconds. */
export function nowSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

/** An indexed offer's term if it were taken now. An offer whose date the
 *  indexer has not read (`dueBy` null or absent) shows its stored term; the
 *  accept reads the offer on chain before anything is signed and refuses
 *  terms that differ from the review. */
export function offerTermNow(o: { durationDays: number; dueBy?: number | null }, now: bigint = nowSeconds()): number {
  const dueBy = o.dueBy ?? 0;
  return dueBy === 0 ? o.durationDays : Number(dueByDaysLeft(BigInt(dueBy), now));
}
