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
 * `dueBy.ts` written in SQL (`offerTermSql.test.ts` holds the two
 * equal). Integer division in SQLite truncates toward zero, and the `MAX`
 * floors a passed date at 0, so the result is the lib's rounded-down count.
 *
 * Every argument is a trusted SQL fragment from this codebase (a column
 * prefix, a placeholder or a column), never caller input.
 *
 * Shared by every service that reads the books: the indexer, and the keeper's
 * count of a wallet's open commitments (#4944 r3).
 */
import { SIGNED_OFFER_ADDED_FIELDS } from './signedOfferWire.mjs';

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
 *  `cadenceTerm.mjs`). A dated order passes that point one second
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

/** The field that marks an order in the shape this release signs. */
const SHAPE_FIELD = SIGNED_OFFER_ADDED_FIELDS[SIGNED_OFFER_ADDED_FIELDS.length - 1];

/** Whether a `signed_offers` row is an order in the shape this release signs.
 *  `order_json` is the canonical text of the signed struct, so an order
 *  without the last field this release added was stored by an earlier one:
 *  its signature is over the older order, the contract can never accept it,
 *  and `parseStoredOrderJson` refuses it. The release being replaced can
 *  still write one between the migrations and the publish, after 0176 has
 *  cleared the rest. Part of the publication rule, so every read that applies that
 *  rule leaves such a row out. The archive restore recognises the same row
 *  from its order (`previousSignedOfferRowProblem`, `signedOfferWire.mjs`).
 *  `table` is a literal from the calling module. */
export function signedOfferCurrentSql(table: string): string {
  return `(instr(${table}.order_json, '"${SHAPE_FIELD}":') > 0)`;
}

/** Whether a `signed_offers` row is inside both of its limits at `at`: the
 *  offer's expiry and the signature's deadline, each 0 for none. The expiry
 *  ends the order at its second, the deadline after its second, as the
 *  contract reads them (`signedOfferEnd.ts`). `at` is read
 *  twice, so a placeholder there is bound twice. */
export function signedUnexpiredSql(p: string, at: string): string {
  return `((${p}expires_at = 0 OR ${p}expires_at > ${at}) AND (${p}deadline = 0 OR ${p}deadline >= ${at}))`;
}
