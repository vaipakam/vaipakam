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

  it('refuses a character it does not know, wherever SQLite would place it', () => {
    for (const sql of [
      // A blank to SQLite at the start of a word.
      'DELETE \ufeffFROM loans', 'INSERT \ufeffINTO loans (id) VALUES (1)',
      // Letters whose capitals are plain ones.
      'SELECT * FROM loans \u017fET, offers', 'SELECT * FROM loans L\u0131MIT, offers',
      // Blanks that are part of a name to SQLite, and control characters.
      'SELECT * FROM x y\u00a0WHERE, a', 'SELECT * FROM x y\u2028WHERE, a', 'SELECT * FROM x\u000b', 'SELECT * FROM x\u007f', 'SELECT * FROM "x\ufeff"', 'SELECT * FROM "\u212aeeper"',
      // A zero character ends the statement for SQLite, also in a string or a comment.
      "SELECT '\0' FROM a", 'SELECT 1 /* \0 */ FROM a',
    ]) {
      expect(tables(sql), JSON.stringify(sql)).toHaveProperty('refused');
    }
    expect(tables("SELECT '\ufeff\u017f' FROM a -- \u00e9")).toEqual({ reads: ['a'], writes: [] });
  });

  it('refuses a word that starts straight after a number or a parameter', () => {
    for (const sql of ['SELECT ?1FROM offers', 'SELECT ?FROM offers', 'SELECT 1FROM offers', 'SELECT 1.FROM offers', 'SELECT .5FROM offers', 'SELECT 0x1 FROM offers', 'SELECT ?1$a FROM offers']) {
      expect(tables(sql), sql).toHaveProperty('refused');
    }
    expect(tables('SELECT ?1,1.5,? FROM offers')).toEqual({ reads: ['offers'], writes: [] });
  });

  it('misses no table SQLite itself opens, and calls no write a read', () => {
    // Statements built from pieces, joined with and without a blank. SQLite's
    // own program for each says which tables it opens, and which to write.
    const words = ['a', 'b', 'c', 'i', 'SELECT', '*', 'FROM', ',', 'JOIN', 'ON', '(', ')', 'WHERE', 'AS', 'UNION', 'IN', 'WITH', 'DO', 'UPDATE', 'SET', 'DELETE', 'INTO', 'INSERT', 'VALUES', 'LIMIT', 'ORDER BY', '1', '1.', '.5', '?1', '?', "''", '"b"', '"where"', '.', '=', 'RETURNING', 'REPLACE', 'LEFT', 'EXISTS', 'NOT', 'CASE', 'WHEN', 'THEN', 'END', 'CONFLICT', 'NOTHING', 'EXCEPT', 'RECURSIVE', 'MATERIALIZED', 'json_each(1)', '\ufeff', '\u00a0', '\u017f', '\u0131', '\u017fET', 'L\u0131MIT', '\u000b', '\f', '\n', '--x\n', '/**/', '-', '/', '->>', "x'00'", '0x1', '1e1'];
    // Whole statements to disturb: a run of random words alone is hardly ever valid.
    const whole = [
      'SELECT ?1 FROM a', 'SELECT 1 FROM a x , b', 'SELECT i FROM a JOIN b ON 1 WHERE 1', 'SELECT * FROM ( a , b ) LIMIT 1', 'SELECT i FROM a WHERE i IN ( SELECT i FROM b ) ORDER BY i',
      'DELETE FROM a WHERE i = ?1', 'INSERT INTO a ( i ) SELECT i FROM b', 'INSERT INTO a VALUES ( 1 ) ON CONFLICT DO UPDATE SET i = 1', 'REPLACE INTO a VALUES ( ?1 )',
      'UPDATE a SET i = 1 FROM b , c WHERE 1', 'WITH x AS ( SELECT * FROM b ) SELECT * FROM x , a', 'WITH a AS ( SELECT 1 AS i ) DELETE FROM b WHERE i IN ( SELECT i FROM a )',
    ].map((sql) => sql.split(' '));
    const joints = [' ', ' ', ' ', ' ', ' ', '', ' \ufeff', '\u00a0', '\f', '\n', '/**/', '--x\n'];
    let seed = 7;
    const next = (n: number) => {
      // mulberry32: whole 32-bit steps, so the run never falls into a short circle.
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) % n;
    };
    const db = new DatabaseSync(':memory:');
    for (const t of ['a', 'b', 'c']) db.exec(`CREATE TABLE ${t} (i INTEGER PRIMARY KEY)`);
    const rootOf = new Map((db.prepare('SELECT name, rootpage FROM sqlite_master').all() as { name: string; rootpage: number }[]).map((r) => [r.rootpage, r.name]));
    const opened = (sql: string) => {
      const steps = db.prepare(`EXPLAIN ${sql}`).all() as { opcode: string; p1: number; p2: number }[];
      const pages = (op: string, at: 'p1' | 'p2') => steps.filter((s) => s.opcode === op).flatMap((s) => rootOf.get(s[at]) ?? []);
      return { reads: pages('OpenRead', 'p2'), writes: [...pages('OpenWrite', 'p2'), ...pages('Clear', 'p1')] };
    };
    // The check itself sees what the reader once missed.
    expect(opened('DELETE \ufeffFROM a').writes).toEqual(['a']);
    expect(opened('SELECT ?1FROM a').reads).toEqual(['a']);
    let ran = 0;
    for (let n = 0; n < 100_000; n += 1) {
      const parts = [...whole[next(whole.length)]!];
      for (let k = next(4); k > 0; k -= 1) parts.splice(next(parts.length + 1), next(2), words[next(words.length)]!);
      const sql = parts.reduce((all, part) => all + joints[next(joints.length)] + part);
      let real: ReturnType<typeof opened>;
      try {
        real = opened(sql);
      } catch {
        continue;
      }
      const found = statementTables(sql);
      if ('refused' in found) continue;
      ran += 1;
      for (const t of real.writes) expect(found.writes, JSON.stringify(sql)).toContain(t);
      for (const t of real.reads) expect([...found.reads, ...found.writes], JSON.stringify(sql)).toContain(t);
    }
    expect(ran).toBeGreaterThan(3000);
  }, 60_000);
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
