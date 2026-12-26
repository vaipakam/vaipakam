import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';

// The setup file in vitest.config.ts puts the hosted database's limit on
// every test database, however the test builds it.
it('test databases refuse a compound SELECT the hosted database refuses', () => {
  const db = new DatabaseSync(':memory:');
  const union = (n: number) => Array.from({ length: n }, (_, i) => `SELECT ${i}`).join(' UNION ALL ');
  expect(db.prepare(union(5)).all()).toHaveLength(5);
  expect(() => db.prepare(union(6))).toThrow('too many terms in compound SELECT');
});
