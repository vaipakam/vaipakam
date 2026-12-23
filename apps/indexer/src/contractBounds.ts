/**
 * The contract's fixed offer bounds, in one place for the indexer's intake
 * checks (Codex #4884 r6).
 *
 * Every value here is a constant or an enum in the contracts, and every
 * intake check that mirrors one reads it from here instead of writing the
 * figure where it is used. `test/contractBounds.test.ts` reads each value
 * back from the Solidity source and fails when the two differ, so a contract
 * change that widens or narrows a bound (a new "either" mark, a new enum
 * member, a new ceiling) cannot leave the book refusing or admitting orders
 * the contract treats otherwise.
 *
 * Governance-tunable bounds (the live duration cap, fees, floors) are NOT
 * here: they move at run time and are checked on chain at fill.
 */

/** `LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL`: the longest term any offer
 *  may carry, a named term or a due-by date's whole days left alike
 *  (`OfferDurationExceedsCap`). */
export const MAX_OFFER_DURATION_DAYS_CEIL = 4385;

/** `LibDueBy.MIN_TERM_DAYS`: the fewest whole days a due-by request may
 *  have left when it enters the book or fills (`DueByTooClose`). */
export const DUE_BY_MIN_TERM_DAYS = 1;

/** `LibVaipakam.LIFECYCLE_FLEX_*`: a lender's "either" marks. */
export const LIFECYCLE_FLEX_PARTIAL_REPAY = 1;
export const LIFECYCLE_FLEX_PREPAY_LISTING = 2;
/** "This term or shorter" (#4733): only on a full-term-interest offer
 *  (`ShorterTermNeedsFullTermInterest`). */
export const LIFECYCLE_FLEX_SHORTER_TERM = 4;
/** `LibVaipakam.LIFECYCLE_FLEX_MASK`: every defined bit; any other is
 *  refused (`LifecycleFlexUnknownBits`). */
export const LIFECYCLE_FLEX_MASK = 7;

/** `LibVaipakam.MAX_INTEREST_BPS`: also the furthest a link's margin may sit
 *  from the linked rate, either way (`RateLinkInvalid`). */
export const MAX_INTEREST_BPS = 10_000;

/** The highest member of each uint8 enum an order carries, by the name the
 *  contract declares it under. */
export const ENUM_MAX = {
  OfferType: 1, // LibVaipakam.OfferType
  AssetType: 2, // LibVaipakam.AssetType
  FillMode: 2, // LibVaipakam.FillMode
  PeriodicInterestCadence: 4, // LibVaipakam.PeriodicInterestCadence
  LinkKind: 2, // IRateReference.LinkKind
} as const;

/**
 * The term an order is created with, by the contract's one rule
 * (`LibDueBy.createTerm`): its own term when it names no due-by date, the
 * whole days left from `nowSec` to the date otherwise. Every intake check
 * on a term reads this, so a named term and a dated one meet the same
 * ceiling.
 */
export function intakeTermDays(durationDays: number, dueBySec: bigint, nowSec: number): number {
  if (dueBySec === 0n) return durationDays;
  const now = BigInt(nowSec);
  return dueBySec > now ? Number((dueBySec - now) / 86_400n) : 0;
}
