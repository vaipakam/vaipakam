/**
 * The numbered grace schedules: each `GraceScheduleSet` is kept as a row of
 * its own, so a loan opened under an earlier one keeps its rows whatever is
 * in force now. Number 0 is built into the contracts and is never stored.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loanGraceSeconds } from '@vaipakam/lib/loanClock';
import { readGraceSchedules } from '@vaipakam/lib/loanClockSnapshot';
import type { Env } from '../src/env';
import { processLoanLogs } from '../src/chainIndexer';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const CHAIN = 84532;

const set = (number: bigint, rows: readonly { maxDurationDays: bigint; graceSeconds: bigint }[], logIndex: number) => ({
  eventName: 'GraceScheduleSet',
  args: { number, rows },
  blockNumber: 120n,
  logIndex,
  transactionHash: `0x${'cd'.repeat(32)}`,
});
const all = (graceSeconds: bigint) => [{ maxDurationDays: 0n, graceSeconds }];

describe('GraceScheduleSet', () => {
  it('keeps every numbered schedule beside the others, per chain', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const process = (logs: unknown[]) =>
      processLoanLogs(logs as never, { DB: h.d1 } as unknown as Env, CHAIN, new Map([[120n, 9]]), {} as never, '0xd' as never);
    await process([set(1n, all(100n), 0), set(2n, all(200n), 1), set(0n, [], 2)]);
    // A replayed scan writes the same rows again.
    await process([set(1n, all(100n), 0)]);
    const stored = await readGraceSchedules(h.d1 as never, CHAIN);
    expect([...stored.keys()].sort()).toEqual([1, 2]);
    expect(loanGraceSeconds(stored, 1, 30n)).toBe(100n);
    expect(loanGraceSeconds(stored, 2, 30n)).toBe(200n);
    expect(loanGraceSeconds(stored, 0, 30n)).toBe(3n * 86_400n);
    expect((await readGraceSchedules(h.d1 as never, CHAIN + 1)).size).toBe(0);
  });

  it('leaves out a stored row that does not parse, and answers on a database without the table', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    h.db.prepare(`INSERT INTO grace_schedules (chain_id, number, rows_json) VALUES (?, 1, '[{"x":1}]')`).run(CHAIN);
    expect((await readGraceSchedules(h.d1 as never, CHAIN)).size).toBe(0);
    h.db.exec('DROP TABLE grace_schedules');
    expect((await readGraceSchedules(h.d1 as never, CHAIN)).size).toBe(0);
  });
});
