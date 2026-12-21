/**
 * #4734 — the SQL term rule and the lib's `termAtFill` are one rule: every
 * case below is run through real SQLite and compared with the lib.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { termAtFill } from '@vaipakam/lib/dueBy';
import { signedTermAtSql, storedTermAtSql } from '../src/offerTermSql';

const DAY = 86_400;
const NOW = 1_800_000_000;
const CASES: Array<{ durationDays: number; dueBy: number }> = [
  { durationDays: 30, dueBy: 0 },
  { durationDays: 0, dueBy: NOW + 7 * DAY },
  { durationDays: 0, dueBy: NOW + 7 * DAY - 1 },
  { durationDays: 0, dueBy: NOW + DAY - 1 },
  { durationDays: 0, dueBy: NOW - 5 },
  { durationDays: 12, dueBy: NOW + 3 * DAY + 17 },
];

describe('offerTermSql (#4734)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE signed_offers (duration_days INTEGER, order_json TEXT);
           CREATE TABLE offers (duration_days INTEGER, due_by INTEGER);`);

  it('reads a signed order’s term as the lib does, at a REAL-bound time too', () => {
    for (const c of CASES) {
      if (c.durationDays !== 0 && c.dueBy !== 0) continue; // a signed order is either dated or termed
      db.exec('DELETE FROM signed_offers');
      db.prepare('INSERT INTO signed_offers VALUES (?, ?)').run(c.durationDays, JSON.stringify({ dueBy: String(c.dueBy) }));
      const row = db.prepare(`SELECT ${signedTermAtSql('', '?')} AS t FROM signed_offers`).get(NOW + 0.5) as { t: number };
      expect(row.t).toBe(Number(termAtFill(BigInt(c.durationDays), BigInt(c.dueBy), BigInt(NOW))));
    }
  });

  it('reads a stored offer’s term as the lib does; an unread date keeps the stored term', () => {
    for (const c of CASES) {
      db.exec('DELETE FROM offers');
      db.prepare('INSERT INTO offers VALUES (?, ?)').run(c.durationDays, c.dueBy);
      const row = db.prepare(`SELECT ${storedTermAtSql('', '?')} AS t FROM offers`).get(NOW) as { t: number };
      expect(row.t).toBe(Number(termAtFill(BigInt(c.durationDays), BigInt(c.dueBy), BigInt(NOW))));
    }
    db.exec('DELETE FROM offers');
    db.prepare('INSERT INTO offers VALUES (?, NULL)').run(30);
    expect((db.prepare(`SELECT ${storedTermAtSql('', '?')} AS t FROM offers`).get(NOW) as { t: number }).t).toBe(30);
  });
});
