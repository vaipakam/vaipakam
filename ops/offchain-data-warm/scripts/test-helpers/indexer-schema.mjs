/**
 * The indexer's own database, for tests: its migrations applied to an
 * in-memory SQLite, recorded as wrangler records them, and seen through as
 * much of D1's interface as the nightly uses.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS_DIR = new URL('../../../../apps/indexer/migrations/', import.meta.url);
export const MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

/** Apply one migration and record it. */
export function migrate(db, m) {
  db.exec(readFileSync(new URL(m, MIGRATIONS_DIR), 'utf8'));
  db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(m);
}

/** A database with `migrations` applied. */
export function migrated(migrations = MIGRATIONS) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
  for (const m of migrations) migrate(db, m);
  return db;
}

const read = (db, sql) => ({ results: db.prepare(sql).all().map((r) => ({ ...r })) });
export const asD1 = (db) => ({
  prepare: (sql) => ({ sql, all: async () => read(db, sql) }),
  batch: async (st) => st.map((s) => read(db, s.sql)),
});

/** Insert `row` into `table`. */
export const insert = (db, table, row) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
