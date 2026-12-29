import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { KEEPER_DB_CALLERS, KEEPER_DB_POLICY, refusalFor, statementTables } from './keeperDbPolicy';

const tables = (sql: string) => {
  const t = statementTables(sql);
  return 'refused' in t ? t : { reads: [...t.reads].sort(), writes: [...t.writes].sort() };
};

describe('statementTables', () => {
  it('finds every table a statement reads and writes', () => {
    expect(tables('SELECT 1')).toEqual({ reads: [], writes: [] });
    expect(tables('SELECT * FROM a x LEFT JOIN b ON x.i = b.i, c WHERE x.i IN (SELECT i FROM d)')).toEqual({ reads: ['a', 'b', 'c', 'd'], writes: [] });
    expect(tables('SELECT * FROM (a JOIN (b, c))')).toEqual({ reads: ['a', 'b', 'c'], writes: [] });
    expect(tables('SELECT (SELECT max(i) FROM b), i FROM a ORDER BY i, j;')).toEqual({ reads: ['a', 'b'], writes: [] });
    expect(tables('INSERT INTO a (i) SELECT i FROM b ON CONFLICT (i) DO UPDATE SET i = 1')).toEqual({ reads: ['b'], writes: ['a'] });
    expect(tables('INSERT OR REPLACE INTO a VALUES (?1)')).toEqual({ reads: [], writes: ['a'] });
    expect(tables('REPLACE INTO a VALUES (?1)')).toEqual({ reads: [], writes: ['a'] });
    expect(tables('UPDATE OR IGNORE a SET i = 1 FROM b, c WHERE a.i = b.i')).toEqual({ reads: ['b', 'c'], writes: ['a'] });
    expect(tables('DELETE FROM "a" WHERE i NOT IN (SELECT value FROM json_each(?1))')).toEqual({ reads: [], writes: ['a'] });
    expect(tables('WITH x AS (SELECT * FROM a), y (i) AS MATERIALIZED (SELECT 1 FROM x) DELETE FROM b WHERE i IN (SELECT i FROM y)')).toEqual({ reads: ['a'], writes: ['b'] });
  });

  it('counts a write to a table that carries the name of a WITH query', () => {
    expect(tables('WITH a AS (SELECT 1) UPDATE a SET i = 1')).toEqual({ reads: [], writes: ['a'] });
  });

  it('refuses what it cannot read', () => {
    for (const sql of [
      '', ';', '-- nothing',
      'SELECT 1; SELECT 2',
      'PRAGMA table_info(a)', 'DROP TABLE a', 'CREATE TABLE a (i)', 'ALTER TABLE a RENAME TO b', 'ATTACH ?1 AS x', 'VACUUM', 'BEGIN', 'EXPLAIN SELECT 1',
      'SELECT * FROM main.a', 'SELECT * FROM "main"."a"', 'DELETE FROM main.a',
      "SELECT * FROM 'a'", 'SELECT * FROM `a`', 'SELECT * FROM [a]', 'SELECT * FROM "a""b"',
      "SELECT * FROM pragma_table_info('a')",
      'SELECT 1 FROM x WHERE 1 IN a',
      'SELECT 1 FROM x WHERE EXISTS (WITH a AS (SELECT 1) SELECT 1 FROM a)',
      'SELECT 1 FROM x WINDOW, a',
      'SELECT (1', 'SELECT 1)', "SELECT 'a", 'SELECT "a', 'SELECT 1 /* a',
      'SELECT * FROM x LEFT JOIN y ON :WHERE, a', 'SELECT * FROM x LEFT JOIN y ON @WHERE, a', 'SELECT * FROM x LEFT JOIN y ON $WHERE, a',
    ]) {
      expect(tables(sql), sql).toHaveProperty('refused');
    }
  });

  it('takes a blank that SQLite does not know for part of a name, as SQLite does', () => {
    // SQLite reads `y\u00a0WHERE` as one alias, so the comma names a table.
    for (const blank of ['\u00a0', '\u2028', '\ufeff', '\u3000']) {
      expect(tables(`SELECT * FROM x y${blank}WHERE, a`), JSON.stringify(blank)).toEqual({ reads: ['a', 'x'], writes: [] });
    }
  });

  it('misses no table SQLite itself would open', () => {
    // Statements built from pieces, run against a database that holds only
    // the tables this check found. If SQLite needs another one, it says so.
    const words = ['a', 'b', 'c', 'SELECT', '*', 'FROM', ',', 'JOIN', 'ON', '(', ')', 'WHERE', 'AS', 'UNION', 'IN', 'WITH', 'DO', 'UPDATE', 'SET', 'DELETE', 'INTO', 'INSERT', 'VALUES', 'LIMIT', 'ORDER BY', '1', '?1', "''", '"b"', '"where"', '.', '=', '\u00a0', 'RETURNING', 'REPLACE', 'LEFT', 'EXISTS', 'NOT', 'CASE', 'WHEN', 'THEN', 'END'];
    const starts = ['SELECT * FROM a', 'SELECT 1 FROM a JOIN b ON', 'DELETE FROM a WHERE', 'UPDATE a SET i = (', 'INSERT INTO a SELECT', 'WITH a AS (SELECT * FROM b) SELECT * FROM', 'SELECT * FROM a x', 'SELECT * FROM (a'];
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const all = new DatabaseSync(':memory:');
    for (const t of ['a', 'b', 'c']) all.exec(`CREATE TABLE ${t} (i INTEGER PRIMARY KEY)`);
    let ran = 0;
    for (let n = 0; n < 60_000; n += 1) {
      const sql = [starts[next(starts.length)], ...Array.from({ length: 1 + next(7) }, () => words[next(words.length)])].join(' ');
      try {
        all.prepare(sql);
      } catch {
        continue;
      }
      const found = statementTables(sql);
      if ('refused' in found) continue;
      ran += 1;
      const some = new DatabaseSync(':memory:');
      for (const t of new Set([...found.reads, ...found.writes])) some.exec(`CREATE TABLE ${t} (i INTEGER PRIMARY KEY)`);
      expect(() => some.prepare(sql), sql).not.toThrow();
      some.close();
    }
    expect(ran).toBeGreaterThan(300);
  });
});

describe('refusalFor', () => {
  it('lets each program do its own work', () => {
    expect(refusalFor('keeper', 'shared', 'SELECT * FROM loans')).toBeNull();
    expect(refusalFor('keeper', 'keeper', 'DELETE FROM keeper_ops_alert WHERE alert_key = ?1')).toBeNull();
    expect(refusalFor('auto-pause', 'shared', 'SELECT * FROM loans')).toBeNull();
    expect(refusalFor('safety-relayer', 'shared', 'UPDATE safety_step_queue SET status = ?1')).toBeNull();
  });

  it('refuses each program what is not its own', () => {
    expect(refusalFor('keeper', 'shared', 'UPDATE loans SET status = 1')).toBe('a write to loans');
    expect(refusalFor('keeper', 'keeper', 'DELETE FROM sqlite_master')).toBe('a write to sqlite_master');
    expect(refusalFor('keeper', 'keeper', 'DELETE FROM d1_migrations')).toBe('a write to d1_migrations');
    expect(refusalFor('auto-pause', 'keeper', 'SELECT * FROM safety_relayer_limits')).toBe('a read of safety_relayer_limits');
    expect(refusalFor('safety-relayer', 'keeper', 'UPDATE safety_relayer_limits SET max_sends_per_signer = 9')).toBe('a write to safety_relayer_limits');
    expect(refusalFor('safety-relayer', 'shared', 'SELECT * FROM loans')).toBe('a read of loans');
  });

  it('gives no program a write to a table the indexer owns, nor a wildcard on the shared database', () => {
    for (const caller of KEEPER_DB_CALLERS) {
      const { read, write } = KEEPER_DB_POLICY[caller].shared;
      expect([...read, ...write]).not.toContain('*');
      for (const t of ['loans', 'offers', 'activity_events', 'indexer_deployment', 'indexer_cursor', 'd1_migrations']) expect(write).not.toContain(t);
    }
  });
});
