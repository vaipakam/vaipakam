/**
 * `loans.last_period_settled_at` is the contract's own stored figure.
 *
 * The events that close an interest period announce the period's end with
 * paused time counted in; the contract stores the end without it, and every
 * reader of the column adds the paused time itself. So the row takes the
 * figure from the loan at the event's block, never from the event.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { periodicInterestEligibility } from '@vaipakam/lib/periodicEligibility';
import type { Env } from '../src/env';
import { processLoanLogs } from '../src/chainIndexer';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000d1a90' as never;
const DAY = 86_400;
const MONTHLY = 1;
/** The contract's figure after the first period closed. */
const STORED = 1_000 + 30 * DAY;
const PAUSED = 3 * DAY;

function withLoan(loanId: number): SqliteD1 {
  const h = createSqliteD1(ALL_MIGRATIONS);
  h.db
    .prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
         principal, collateral_amount, asset_type, collateral_asset_type,
         lending_asset, collateral_asset, duration_days, token_id,
         collateral_token_id, lender_token_id, borrower_token_id,
         lender_current_owner, borrower_current_owner, interest_rate_bps,
         start_time, start_block, start_at, updated_at,
         periodic_interest_cadence, last_period_settled_at)
       VALUES (?, ?, 1, 'active', '0xlend', '0xborrow', '100', '200', 0, 0,
         '0xasset', '0xcoll', 120, '0', '0', '1', '2', '0xlend', '0xborrow',
         500, 1000, 0, 1000, 0, ?, 1000)`,
    )
    .run(CHAIN, loanId, MONTHLY);
  return h;
}

const closes = (eventName: string, block: bigint, periodEndAt: number) => ({
  eventName,
  args: { loanId: 4n, periodEndAt: BigInt(periodEndAt) },
  blockNumber: block,
  transactionHash: `0x${'cd'.repeat(32)}`,
  logIndex: 0,
});

/** Scan `logs` with a chain that answers `figure` for the loan's stored one. */
function scan(h: SqliteD1, logs: unknown[], figure: (block: bigint) => number, settled?: bigint) {
  const client = {
    readContract: async (req: { functionName: string; blockNumber: bigint }) => {
      if (req.functionName !== 'getLoanDetails') throw new Error(`unexpected ${req.functionName}`);
      return {
        status: 0, principal: 100n, collateralAmount: 200n, startTime: 1_000n, durationDays: 120n,
        collateralAsset: '0xb', collateralTokenId: 0n, interestRateBps: 5n,
        lastPeriodicInterestSettledAt: BigInt(figure(req.blockNumber)),
      };
    },
  } as never;
  const times = new Map((logs as { blockNumber: bigint }[]).map((l) => [l.blockNumber, 99_999]));
  return processLoanLogs(logs as never, { DB: h.d1 } as unknown as Env, CHAIN, times, client, DIAMOND, settled);
}

const rowOf = (h: SqliteD1) =>
  Number((h.db.prepare(`SELECT last_period_settled_at AS v FROM loans WHERE loan_id = 4`).get() as { v: number }).v);

/** The reminder's own comparison of the row with the chain. */
const reminder = (h: SqliteD1, onChain: number) =>
  periodicInterestEligibility(
    { id: 4n, status: 0, periodicInterestCadence: MONTHLY, lastPeriodicInterestSettledAt: BigInt(onChain) },
    rowOf(h) + 30 * DAY,
    MONTHLY,
  );

describe('the end of a closed interest period', () => {
  it.each(['PeriodicInterestSettled', 'PeriodicInterestAutoLiquidated', 'RepayPartialPeriodAdvanced', 'BasketPeriodicInterestSettled'])(
    '%s after a pause leaves the contract\'s figure, and the next reminder goes out',
    async (name) => {
      const h = withLoan(4);
      await scan(h, [closes(name, 120n, STORED + PAUSED)], () => STORED);
      expect(rowOf(h)).toBe(STORED);
      expect(reminder(h, STORED)).toBe('ok');
    },
  );

  it('is the same figure when there was no pause', async () => {
    const h = withLoan(4);
    await scan(h, [closes('PeriodicInterestSettled', 120n, STORED)], () => STORED);
    expect(rowOf(h)).toBe(STORED);
  });

  it('stops the scan when the loan cannot be read, and the next scan writes it', async () => {
    const h = withLoan(4);
    const log = closes('PeriodicInterestSettled', 120n, STORED + PAUSED);
    await expect(
      scan(h, [log], () => {
        throw new Error('node down');
      }),
    ).rejects.toThrow('node down');
    expect(rowOf(h)).toBe(1_000);
    await scan(h, [log], () => STORED);
    expect(rowOf(h)).toBe(STORED);
  });

  it.each(['PeriodicInterestSettled', 'RepayPartialPeriodAdvanced', 'BasketPeriodicInterestSettled'])(
    '%s is read at the settled block where the node keeps no state for its own',
    async (name) => {
      const h = withLoan(4);
      const asked: bigint[] = [];
      await scan(h, [closes(name, 120n, STORED + PAUSED)], (block) => {
        asked.push(block);
        if (block === 120n) throw new Error('missing trie node');
        return STORED;
      }, 180n);
      expect(asked).toEqual([120n, 180n]);
      expect(rowOf(h)).toBe(STORED);
      expect(h.db.prepare('SELECT figures_block, last_event_block FROM loans WHERE loan_id = 4').get()).toEqual({ figures_block: 180, last_event_block: 120 });
    },
  );

  it('never goes back when an older event is read again', async () => {
    const h = withLoan(4);
    const older = closes('PeriodicInterestSettled', 120n, STORED);
    const newer = closes('PeriodicInterestSettled', 150n, STORED + 30 * DAY);
    const figure = (block: bigint) => (block === 120n ? STORED : STORED + 30 * DAY);
    await scan(h, [older, newer], figure);
    await scan(h, [older], figure);
    expect(rowOf(h)).toBe(STORED + 30 * DAY);
  });
});
