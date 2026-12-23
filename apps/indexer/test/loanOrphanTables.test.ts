/**
 * #4944 r6 — withdrawing a loan the chain never had must leave nothing that a
 * real loan later issued the same id would be shown with. The tables are read
 * from the migrated schema, so one added later cannot be forgotten.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOAN_TABLES, ORPHAN_MOVE_COST, withdrawOrphanLoan } from '../src/loanOrphans';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000d1a90';

interface Column {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}
const columnsOf = (h: SqliteD1, table: string) =>
  h.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Column[];

/** Every table with a row for a loan: by `loan_id`, or by the holder. */
function loanTables(h: SqliteD1): { table: string; key: 'loan_id' | 'holder_id' }[] {
  const names = h.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[];
  return names.flatMap(({ name }) => {
    const cols = columnsOf(h, name).map((c) => c.name);
    if (cols.includes('loan_id')) return [{ table: name, key: 'loan_id' as const }];
    if (cols.includes('holder_id')) return [{ table: name, key: 'holder_id' as const }];
    return [];
  });
}

const FILLED: Record<string, string> = { match_mode: 'atomic', holder_kind: 'loan', found: 'single', side: 'lender', role: 'lender', status: 'active' };

/** One row for `loanId` in `table`, its required columns filled by type. */
function seed(h: SqliteD1, table: string, loanId: number) {
  const cols = columnsOf(h, table).filter((c) => c.notnull || c.pk || ['chain_id', 'loan_id', 'holder_id'].includes(c.name));
  const values = cols.map((c) => {
    if (c.name === 'chain_id') return CHAIN;
    if (c.name === 'loan_id' || c.name === 'holder_id') return loanId;
    if (FILLED[c.name] !== undefined) return FILLED[c.name]!;
    return /INT|REAL|NUM/i.test(c.type) ? loanId : `${table}-${c.name}-${loanId}`;
  });
  h.db
    .prepare(`INSERT INTO ${table} (${cols.map((c) => c.name).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...values);
}
const count = (h: SqliteD1, { table, key }: { table: string; key: string }, loanId: number) =>
  (h.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE chain_id = ? AND ${key} = ?`).get(CHAIN, loanId) as { n: number }).n;

/** The database, counting every statement that reaches it (each one in a
 *  batch is a D1 query), and running `between` before the move's own batch. */
function watched(h: SqliteD1, between: () => void = () => undefined) {
  const seen = { statements: 0, batches: 0 };
  const d1 = new Proxy(h.d1 as object, {
    get(target, prop, recv) {
      if (prop === 'batch') {
        return async (stmts: unknown[]) => {
          if (seen.batches++ === 1) between();
          seen.statements += stmts.length;
          return (target as { batch: (s: unknown[]) => Promise<unknown> }).batch(stmts);
        };
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { d1: d1 as D1Database, seen };
}

describe('withdrawing an orphan and the tables that name a loan (#4944 r6)', () => {
  it('has a verdict for every table that names a loan, and for no other', () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    expect(loanTables(h).map((t) => t.table).sort()).toEqual(Object.keys(LOAN_TABLES).sort());
  });

  it('leaves no row a loan issued the same id later would be shown with, and does not touch another loan’s', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const tables = loanTables(h);
    h.db.exec('PRAGMA foreign_keys = OFF'); // the alert rows name a wallet's thresholds
    for (const { table } of tables) {
      seed(h, table, 7);
      seed(h, table, 8);
    }
    const { d1 } = watched(h);
    expect(await withdrawOrphanLoan(d1, CHAIN, DIAMOND, 7, 'active', 100n, 1)).toBe(true);
    for (const t of tables) {
      const verdict = LOAN_TABLES[t.table as keyof typeof LOAN_TABLES].verdict;
      const kept = t.table === 'loan_orphans' ? 2 : 1;
      expect([t.table, count(h, t, 7)]).toEqual([t.table, verdict === 'kept' ? kept : 0]);
      expect([t.table, count(h, t, 8)]).toEqual([t.table, 1]);
    }
    // The same id, issued to a real loan: the loan page's own query for its
    // grace sale order finds none.
    seed(h, 'loans', 7);
    expect(h.db.prepare(`SELECT order_hash FROM grace_sale_orders WHERE chain_id = ? AND loan_id = 7 AND ended_at IS NULL`).get(CHAIN)).toBeUndefined();
  });

  it('takes nothing when the loan changes, or a cleared table gains a row, before the move', async () => {
    for (const change of [
      (h: SqliteD1) => h.db.prepare(`UPDATE loans SET principal = 'other' WHERE loan_id = 7`).run(),
      (h: SqliteD1) => seed(h, 'grace_sale_orders', 7),
      (h: SqliteD1) => seed(h, 'collateral_legs', 7),
    ]) {
      const h = createSqliteD1(ALL_MIGRATIONS);
      for (const t of ['loans', 'activity_events', 'loan_lifecycle_state']) seed(h, t, 7);
      const { d1 } = watched(h, () => change(h));
      expect(await withdrawOrphanLoan(d1, CHAIN, DIAMOND, 7, 'active', 100n, 1)).toBe(false);
      for (const table of ['loans', 'activity_events', 'loan_lifecycle_state']) {
        expect(count(h, { table, key: 'loan_id' }, 7)).toBe(1);
      }
      expect(count(h, { table: 'loan_orphans', key: 'loan_id' }, 7)).toBe(0);
      // The next lap reads the change and takes it along.
      expect(await withdrawOrphanLoan(h.d1 as D1Database, CHAIN, DIAMOND, 7, 'active', 100n, 2)).toBe(true);
    }
  });

  it('spends no more than it asked for, and writes nothing when that does not fit', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    // What an ordinary loan has.
    for (const t of ['loans', 'activity_events', 'loan_participants', 'notifications', 'loan_lifecycle_state', 'collateral_leg_reads', 'grace_sale_orders', 'grace_sale_relay']) seed(h, t, 7);
    const { d1, seen } = watched(h);
    const asked: number[] = [];
    expect(await withdrawOrphanLoan(d1, CHAIN, DIAMOND, 7, 'active', 100n, 1, (c) => { asked.push(c.d1Queries); return false; })).toBe(false);
    expect(seen.statements).toBe(5);
    expect(count(h, { table: 'loans', key: 'loan_id' }, 7)).toBe(1);
    expect(await withdrawOrphanLoan(d1, CHAIN, DIAMOND, 7, 'active', 100n, 1, (c) => { asked.push(c.d1Queries); return true; })).toBe(true);
    expect(seen.statements).toBe(5 + 5 + asked[1]!);
    expect(5 + asked[1]!).toBeLessThanOrEqual(ORPHAN_MOVE_COST.d1Queries);
  });
});
