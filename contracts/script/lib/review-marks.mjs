/**
 * The five marks a declaration needs to be covered (ReviewCoveragePassDesign
 * §2.1): the first security read, the second security read, the outside
 * reviewer's converged normal pass, the specification mark (§3.5) and the
 * cross review (§3.6).
 *
 * The one list. `review-coverage.mjs` counts by it and names it in its
 * report; the launch check (`.github/scripts/review-findings-check.mjs`)
 * refuses a report that did not require every one. No imports, so the launch
 * check stays free of the coverage tool's compiler reads.
 */
export const MARKS = ['firstRead', 'secondRead', 'reviewer', 'specification', 'crossReview'];

/**
 * The ledger fields that name a thread which took part in a declaration's
 * review: who read it, who wrote its fix, who cross-reviewed it. The one list;
 * the ledger check allows these and the second round refuses a run by any of
 * them, so a renamed field cannot leave one of the two behind.
 */
export const THREAD_FIELDS = ['firstReaderThread', 'secondReaderThread', 'fixThread', 'crossReviewThread'];
