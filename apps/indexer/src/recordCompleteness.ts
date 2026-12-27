/**
 * Whether a derived record may be stated yet. One rule for every read route
 * whose figures come from a one-time replay of older events plus the live
 * ingest, so no route decides it for itself.
 */

/** A ledger or series row carrying the one-time replay's completion mark. */
export type ReplayMarkRow = { backfill_done?: number | null } | null | undefined;

/** `'replaying'` until the chain's one-time replay has recorded it finished. */
export function replayPending(state: ReplayMarkRow): 'replaying' | null {
  return state?.backfill_done ? null : 'replaying';
}

/**
 * The same, for a record that is also stated only up to a recorded moment.
 *
 * @param watermark the ingest's time watermark row, if any
 * @param ledger    the ledger row carrying `backfill_done`
 * @returns `recordedBefore` in unix seconds (`null` when nothing is recorded)
 *          and why the figures are withheld, or `pending: null`.
 */
export function recordState(
  watermark: { last_block?: number | null } | null | undefined,
  ledger: ReplayMarkRow,
): { recordedBefore: number | null; pending: 'unrecorded' | 'replaying' | null } {
  const moment = Number(watermark?.last_block);
  const recordedBefore = Number.isFinite(moment) && moment > 0 ? moment : null;
  const pending = recordedBefore === null ? 'unrecorded' : replayPending(ledger);
  return { recordedBefore, pending };
}
