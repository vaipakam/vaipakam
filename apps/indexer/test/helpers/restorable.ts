/**
 * #4944 r4 — what a writer stores is what the off-chain restore accepts.
 *
 * Give this the database a REAL writer just wrote to. It archives the table as
 * the nightly does (its columns and its rows) and runs the restore converter's
 * own per-table rules over it, so a rule narrower than its writer fails here,
 * in the writer's suite, and not on the day a backup is needed.
 */
import type { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JavaScript, run by operators under plain Node
import { tableToBatch } from '../../../../ops/offchain-data-warm/scripts/restore-from-archive.mjs';

/** Restore `table` as archived from `db`; throws when the restore refuses it. */
export function restoreOf(db: DatabaseSync, table: string): { imported: number; setAside: Record<string, number> } {
  const schema = db.prepare(`PRAGMA table_info(${table})`).all();
  const rows = db.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));
  return tableToBatch({ name: table, schema, rowCount: rows.length, rows });
}
