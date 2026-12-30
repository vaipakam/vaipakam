/**
 * An open loan's row says what the loan is worth now, whichever step changed
 * its size, and what was lent stays what was lent (liveLoanFigures.ts).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { processLoanLogs } from '../src/chainIndexer';
import type { Env } from '../src/env';
import {
  FIGURE_REREAD_BATCH,
  FIGURE_REREAD_DONE_KIND,
  FIGURE_REREAD_GIVE_UP_SEC,
  FIGURE_REREAD_KIND,
  FIGURE_REREAD_WAIT_SEC,
  LIVE_LOAN_FIGURE_EVENTS,
  rereadLoanFigures,
} from '../src/liveLoanFigures';
import { handleLoansStats, handleLoansTimeseries } from '../src/loanRoutes';
import { createBudget } from '../src/subrequestBudget';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000d1a90' as never;
const ASSET = '0x' + 'aa'.repeat(20);
const START = Math.floor(Date.now() / 1000) - 3 * 86_400;

const fresh = () => createSqliteD1(ALL_MIGRATIONS);

function seed(h: SqliteD1, loanId: number, over: Record<string, string | number | null> = {}) {
  const row = {
    chain_id: CHAIN, loan_id: loanId, offer_id: 1, status: 'active', lender: '0xlend', borrower: '0xborrow',
    principal: '1000', collateral_amount: '2000', asset_type: 0, collateral_asset_type: 0,
    lending_asset: ASSET, collateral_asset: '0xcoll', duration_days: 30, token_id: '0', collateral_token_id: '0',
    lender_token_id: '1', borrower_token_id: '2', lender_current_owner: '0xlend', borrower_current_owner: '0xborrow',
    interest_rate_bps: 500, start_time: START, start_block: 10, start_at: START, updated_at: 0,
    init_principal: '1000', init_principal_unbacked: 0, init_rate_bps: 500, init_terms_unbacked: 0,
    ...over,
  };
  const cols = Object.keys(row);
  h.db.prepare(`INSERT INTO loans (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...(Object.values(row) as never[]));
}

const figures = (h: SqliteD1, loanId: number) =>
  h.db
    .prepare('SELECT principal, collateral_amount, start_time, duration_days, last_event_block FROM loans WHERE loan_id = ?')
    .get(loanId);

const detail = (over: Record<string, unknown> = {}) => ({
  principal: 600n, collateralAmount: 1500n, startTime: 77n, durationDays: 20n, status: 0, lastPeriodicInterestSettledAt: 88n, ...over,
});

/** A client answering getLoanDetails from `answer`, keeping what it was asked. */
const chain = (answer: (loanId: number, block: bigint | undefined) => unknown) => {
  const reads: string[] = [];
  return {
    reads,
    client: {
      readContract: async (q: { functionName: string; args: [bigint]; blockNumber?: bigint }) => {
        reads.push(`${q.functionName}(${q.args[0]})@${q.blockNumber}`);
        return answer(Number(q.args[0]), q.blockNumber);
      },
    } as never,
  };
};

const scan = (h: SqliteD1, client: never, eventName: string, args: Record<string, unknown>, block = 150n) =>
  processLoanLogs(
    [{ eventName, args: { loanId: 7n, ...args }, blockNumber: block, transactionHash: '0x' + '1'.repeat(64), transactionIndex: 0, logIndex: 0 }] as never,
    { DB: h.d1 } as unknown as Env,
    CHAIN,
    new Map([[block, 500]]),
    client,
    DIAMOND,
  );

describe('the row of an open loan whose size changed', () => {
  it.each(LIVE_LOAN_FIGURE_EVENTS)('takes the loan’s own figures at the block of %s', async (name) => {
    const h = fresh();
    seed(h, 7);
    const { client, reads } = chain(() => detail());
    // Figures an event may carry are never what is written.
    const res = await scan(h, client, name, { isLenderSide: false, newPrincipal: 12n, newCollateralAmount: 13n, periodEndAt: 400n });
    expect(reads).toEqual(['getLoanDetails(7)@150']);
    expect(figures(h, 7)).toEqual({ principal: '600', collateral_amount: '1500', start_time: 77, duration_days: 20, last_event_block: 150 });
    expect(res.statusUpdates).toBe(0);
    expect(res.entitlementUpdates).toBeGreaterThan(0);
    expect(h.db.prepare('SELECT init_principal, status FROM loans WHERE loan_id = 7').get()).toEqual({ init_principal: '1000', status: 'active' });
  });

  it('keeps a rental’s daily rent when some of its days are paid', async () => {
    const h = fresh();
    seed(h, 7, { asset_type: 1, principal: '5', init_principal: '5' });
    const { client } = chain(() => detail({ principal: 5n, collateralAmount: 0n, durationDays: 18n }));
    // For a rental the event states the days left where a loan states its principal.
    await scan(h, client, 'PartialRepaid', { amountRepaid: 12n, newPrincipal: 18n });
    expect(figures(h, 7)).toMatchObject({ principal: '5', duration_days: 18 });
  });

  it('reads nothing when the lender’s own side moves between vaults', async () => {
    const h = fresh();
    seed(h, 7);
    const { client, reads } = chain(() => detail());
    await scan(h, client, 'CollateralConsolidated', { isLenderSide: true });
    expect(reads).toEqual([]);
    expect(figures(h, 7)).toMatchObject({ principal: '1000', collateral_amount: '2000' });
  });

  it('takes the newest record where the node keeps no state for the block, and names no block for it', async () => {
    const h = fresh();
    seed(h, 7, { last_event_block: 5 });
    const { client, reads } = chain((_id, block) => {
      if (block !== undefined) throw new Error('no history');
      return detail({ principal: 550n });
    });
    await scan(h, client, 'PartialRepaid', {});
    expect(reads).toEqual(['getLoanDetails(7)@150', 'getLoanDetails(7)@undefined']);
    expect(figures(h, 7)).toEqual({ principal: '550', collateral_amount: '1500', start_time: 77, duration_days: 20, last_event_block: null });
  });

  it('takes the end of the closed interest periods with the same read', async () => {
    const h = fresh();
    seed(h, 7);
    const settled = () => (h.db.prepare('SELECT last_period_settled_at AS v FROM loans WHERE loan_id = 7').get() as { v: number }).v;
    const { client, reads } = chain((_, block) => {
      if (block !== undefined) throw new Error('missing trie node');
      return detail({ lastPeriodicInterestSettledAt: 500n });
    });
    await scan(h, client, 'PeriodicInterestAutoLiquidated', { periodEndAt: 900n });
    expect(reads).toEqual(['getLoanDetails(7)@150', 'getLoanDetails(7)@undefined']);
    expect(settled()).toBe(500);
    // An older step read again does not take it back behind a newer row.
    h.db.prepare('UPDATE loans SET last_event_block = 200 WHERE loan_id = 7').run();
    await scan(h, chain(() => detail({ lastPeriodicInterestSettledAt: 400n })).client, 'PeriodicInterestAutoLiquidated', { periodEndAt: 900n });
    expect(settled()).toBe(500);
  });

  it('leaves the row to the closing event where the newest record is of a closed loan', async () => {
    const h = fresh();
    seed(h, 7);
    const { client } = chain((_id, block) => {
      if (block !== undefined) throw new Error('no history');
      return detail({ principal: 0n, collateralAmount: 0n, status: 1 });
    });
    await scan(h, client, 'PartialRepaid', {});
    expect(figures(h, 7)).toMatchObject({ principal: '1000', collateral_amount: '2000' });
  });

  it('stops the scan when the loan can’t be read at all, with the row as it was', async () => {
    const h = fresh();
    seed(h, 7);
    const { client } = chain(() => { throw new Error('rpc down'); });
    await expect(scan(h, client, 'PartialCollateralWithdrawn', { newCollateralAmount: 1n })).rejects.toThrow('rpc down');
    expect(figures(h, 7)).toMatchObject({ principal: '1000', collateral_amount: '2000' });
  });
});

describe('the one re-read of rows written before', () => {
  const HEAD = 900n;
  let nextLog = 0;
  const event = (h: SqliteD1, loanId: number, kind = 'PartialRepaid') =>
    h.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, args_json, block_at)
         VALUES (?, 100, ?, '0x1', ?, ?, '{}', 0)`,
      )
      .run(CHAIN, nextLog++, kind, loanId);
  const pass = (h: SqliteD1, client: never, now: number) =>
    rereadLoanFigures(client, DIAMOND, CHAIN, { DB: h.d1 }, createBudget(), HEAD, now);
  const mark = (h: SqliteD1, kind: string) =>
    (h.db.prepare('SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = ?').get(CHAIN, kind) as { last_block: number } | undefined)?.last_block;
  const T = 1_000_000;
  const LATER = T + FIGURE_REREAD_WAIT_SEC;

  it('leaves the first hour to other work, then reads a few loans a pass and ends for good', async () => {
    const h = fresh();
    for (let id = 1; id <= FIGURE_REREAD_BATCH + 1; id++) { seed(h, id); event(h, id); event(h, id, 'LoanPartiallyLiquidated'); }
    seed(h, 50); // never changed size
    event(h, 50, 'CollateralAdded');
    const { client, reads } = chain(() => detail());
    expect(await pass(h, client, T)).toBe(0);
    expect(await pass(h, client, LATER - 1)).toBe(0);
    expect(reads).toEqual([]);
    expect(await pass(h, client, LATER)).toBe(FIGURE_REREAD_BATCH);
    expect(reads.length).toBe(FIGURE_REREAD_BATCH);
    expect(await pass(h, client, LATER + 60)).toBe(1);
    expect(figures(h, 1)).toEqual({ principal: '600', collateral_amount: '1500', start_time: 77, duration_days: 20, last_event_block: null });
    expect(figures(h, 50)).toMatchObject({ principal: '1000' });
    expect(await pass(h, client, LATER + 120)).toBe(0);
    expect(mark(h, FIGURE_REREAD_DONE_KIND)).toBe(Number(HEAD));
    // Done is done: a later event of the kind is the scan's.
    seed(h, 60);
    event(h, 60);
    const before = reads.length;
    expect(await pass(h, client, LATER + 180)).toBe(0);
    expect(reads.length).toBe(before);
  });

  it('reads an open loan now and a closed one just before it closed, and never gives a row closed figures', async () => {
    const h = fresh();
    seed(h, 1);
    seed(h, 2, { status: 'repaid', terminal_block: 400 });
    seed(h, 3, { status: 'defaulted', terminal_block: 500 });
    for (const id of [1, 2, 3]) event(h, id);
    const { client, reads } = chain((id) => detail(id === 3 ? { principal: 0n, status: 2 } : {}));
    await pass(h, client, T);
    expect(await pass(h, client, LATER)).toBe(2);
    expect(reads).toEqual(['getLoanDetails(1)@900', 'getLoanDetails(2)@399', 'getLoanDetails(3)@499']);
    expect(figures(h, 2)).toMatchObject({ principal: '600' });
    expect(figures(h, 3)).toMatchObject({ principal: '1000' });
  });

  it('tries a loan it can’t read again for a day, then leaves it and goes on', async () => {
    const h = fresh();
    for (const id of [1, 2]) { seed(h, id); event(h, id); }
    const { client } = chain((id) => { if (id === 1) throw new Error('no state'); return detail(); });
    await pass(h, client, T);
    // However long the start waited, the first failure is not the last try.
    const first = T + 3 * FIGURE_REREAD_GIVE_UP_SEC;
    expect(await pass(h, client, first)).toBe(0);
    expect(mark(h, FIGURE_REREAD_KIND)).toBe(0);
    expect(await pass(h, client, first + 600)).toBe(0);
    expect(figures(h, 2)).toMatchObject({ principal: '1000' });
    expect(await pass(h, client, first + FIGURE_REREAD_GIVE_UP_SEC)).toBe(1);
    expect(figures(h, 1)).toMatchObject({ principal: '1000' });
    expect(figures(h, 2)).toMatchObject({ principal: '600' });
  });
});

describe('what was lent', () => {
  const env = (h: SqliteD1) => ({ DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' }) as unknown as Env;
  const seedThree = (h: SqliteD1) => {
    seed(h, 1, { principal: '400', interest_rate_bps: 900 }); // 600 repaid, new terms since
    seed(h, 2, { status: 'repaid', principal: '0', init_principal: '3000' });
    seed(h, 3, { init_principal: '9999', init_principal_unbacked: 1 });
    seed(h, 4, { is_sale_vehicle: 1, init_principal: '7777' });
  };

  it('is the volume, with a loan whose opening is not confirmed counted apart', async () => {
    const h = fresh();
    seedThree(h);
    const s = (await (await handleLoansStats(new Request(`https://x/loans/stats?chainId=${CHAIN}`), env(h))).json()) as Record<string, unknown>;
    expect(s.volumeByAsset).toEqual({ [ASSET]: '4000' });
    expect(s.loansByAsset).toEqual({ [ASSET]: 3 });
    expect(s.unrecordedPrincipalLoansByAsset).toEqual({ [ASSET]: 1 });
  });

  it('is what a time bucket adds up, at the rate each loan opened with', async () => {
    const h = fresh();
    seedThree(h);
    const s = (await (await handleLoansTimeseries(new Request(`https://x/loans/timeseries?chainId=${CHAIN}&range=30d`), env(h))).json()) as { buckets: unknown[] };
    expect(s.buckets).toEqual([
      { t: Math.floor(START / 86_400) * 86_400, principalByAsset: { [ASSET]: '4000' }, interestByAsset: { [ASSET]: '200' }, unrecordedTermsLoans: 1 },
    ]);
  });
});
