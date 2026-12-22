/**
 * The tables whose rows go with a loan withdrawn from publication (#2197).
 * `loan_orphans.related_json` holds one array for each. The indexer's move
 * (`apps/indexer/src/loanOrphans.ts`) writes exactly these, and the off-chain
 * restore converter accepts exactly these, so a table added to the move is one
 * the restore knows (#4944 r4: `rental_rights` was not).
 *
 * Plain JavaScript with no import, for the converter's plain Node.
 */
export const LOAN_ORPHAN_RELATED_TABLES = Object.freeze([
  'activity_events',
  'loan_participants',
  'notifications',
  'rental_rights',
]);

/** Those added after the first release of the move (#3882). An entry written
 *  before then lacks them, and stays a valid record. */
export const LOAN_ORPHAN_RELATED_LATER = Object.freeze(['rental_rights']);

/** Why `keys` is not the related tables of a move of any release, or null. */
export function loanOrphanRelatedKeysProblem(keys) {
  const unknown = keys.filter((k) => !LOAN_ORPHAN_RELATED_TABLES.includes(k));
  const missing = LOAN_ORPHAN_RELATED_TABLES.filter((t) => !keys.includes(t) && !LOAN_ORPHAN_RELATED_LATER.includes(t));
  return unknown.length === 0 && missing.length === 0
    ? null
    : `related_json must hold exactly ${LOAN_ORPHAN_RELATED_TABLES.join(', ')}`;
}
