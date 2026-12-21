/**
 * #4734 — the term of a dated borrower request ("Due by"). The rule lives
 * once in `@vaipakam/lib/dueBy`, shared with alpha05 and the indexer; this
 * module re-exports it so the app's imports stay where they are.
 */
export {
  DAY_SECONDS,
  dueByDaysLeft,
  nowSeconds,
  offerTermNow,
  offerTermView,
  termAtFill,
  termChangesAt,
  type OfferTermView,
} from '@vaipakam/lib/dueBy';
