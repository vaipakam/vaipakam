/**
 * #4734 — the ONE SQL reading of an offer's term at a time, for both books.
 *
 * A borrower request that names the date it must be repaid by ("Due by")
 * has no fixed term: a fill binds the whole days left to the date at that
 * fill (`LibDueBy.term`, rounded down). The stored figure is not that term:
 * a signed dated order carries `duration_days` 0, and a stored on-chain
 * request keeps the term as of its creation or latest fill. So every read
 * that matches, groups or counts offers by tenor reads it through these
 * expressions, which are `dueByDaysLeft` / `termAtFill` of
 * `@vaipakam/lib/dueBy` written in SQL (`offerTermSql.test.ts` holds the two
 * equal). Integer division in SQLite truncates toward zero, and the `MAX`
 * floors a passed date at 0, so the result is the lib's rounded-down count.
 *
 * Every argument is a trusted SQL fragment from this codebase (a column
 * prefix, a placeholder or a column), never caller input.
 */

/** Seconds in one whole day, as `LibDueBy` counts. */
export const DAY_SECONDS_SQL = 86400;

/** Whole days from `at` to `dueBy`, rounded down, 0 once under a day. */
function daysLeftSql(dueBy: string, at: string): string {
  // Both sides are cast to INTEGER: D1 binds a JavaScript number as a REAL,
  // and a REAL division would not round down.
  return `MAX(0, (CAST(${dueBy} AS INTEGER) - CAST(${at} AS INTEGER)) / ${DAY_SECONDS_SQL})`;
}

/** A `signed_offers` row's term at `at`: a dated order (`duration_days` 0,
 *  which intake admits only with a due date) reads its `dueBy` from the
 *  stored canonical order. `p` is the table alias with its dot, or ''. */
export function signedTermAtSql(p: string, at: string): string {
  const dueBy = `CAST(COALESCE(json_extract(${p}order_json, '$.dueBy'), '0') AS INTEGER)`;
  return `(CASE WHEN ${p}duration_days = 0 THEN ${daysLeftSql(dueBy, at)} ELSE ${p}duration_days END)`;
}

/** An `offers` row's term at `at`: a request whose due date the indexer
 *  has read (`due_by` non-zero) reads the days left to it; an undated offer,
 *  or one whose date is not read yet (NULL), its stored term. */
export function storedTermAtSql(p: string, at: string): string {
  return `(CASE WHEN COALESCE(${p}due_by, 0) = 0 THEN ${p}duration_days ELSE ${daysLeftSql(`${p}due_by`, at)} END)`;
}

/** Whether a `signed_offers` row can still be taken at `at`: its term then is
 *  at least the shortest its interest schedule admits (`min_term_days`,
 *  `@vaipakam/lib/cadenceTerm`). A dated order passes that point one second
 *  after a whole day ends, with no event, and the contract refuses every fill
 *  from then on. Used by every read that ranks or counts orders; a maker's own
 *  list leaves it out, so the maker can still see and cancel the order. */
export function signedTakeableSql(p: string, at: string): string {
  return `(${signedTermAtSql(p, at)} >= ${p}min_term_days)`;
}

/** The same for an `offers` row. Only a dated request's term moves: any other
 *  was admitted with its schedule when it was posted (and a loan-sale vehicle
 *  is exempt). A figure not read yet (NULL) holds nothing back. */
export function storedTakeableSql(p: string, at: string): string {
  return `(COALESCE(${p}due_by, 0) = 0 OR ${storedTermAtSql(p, at)} >= COALESCE(${p}min_term_days, 0))`;
}
