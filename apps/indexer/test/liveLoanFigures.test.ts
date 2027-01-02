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
import { zeroAddress } from 'viem';
import { LOAN_FIGURE_COLUMNS } from '../src/loanFigures';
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
  lender: '0xLEND', principal: 600n, collateralAsset: '0xCOLL', collateralTokenId: 0n, collateralAmount: 1500n,
  interestRateBps: 500n, startTime: 77n, durationDays: 20n, lastPeriodicInterestSettledAt: 88n, status: 0, ...over,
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

const scan = (h: SqliteD1, client: never, eventName: string, args: Record<string, unknown>, block = 150n, settled = 180n) =>
  processLoanLogs(
    [{ eventName, args: { loanId: 7n, ...args }, blockNumber: block, transactionHash: '0x' + '1'.repeat(64), transactionIndex: 0, logIndex: 0 }] as never,
    { DB: h.d1 } as unknown as Env,
    CHAIN,
    new Map([[block, 500]]),
    client,
    DIAMOND,
    settled,
  );

/** The block the row's figures are of. */
const figuresBlock = (h: SqliteD1, loanId: number) =>
  (h.db.prepare('SELECT figures_block FROM loans WHERE loan_id = ?').get(loanId) as { figures_block: number | null }).figures_block;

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

  it('is read at the settled block where the node keeps no state for its own, and says so', async () => {
    const h = fresh();
    seed(h, 7, { last_event_block: 5 });
    const { client, reads } = chain((_id, block) => {
      if (block === 150n) throw new Error('no history');
      return detail({ principal: 550n });
    });
    await scan(h, client, 'PartialRepaid', {});
    expect(reads).toEqual(['getLoanDetails(7)@150', 'getLoanDetails(7)@180']);
    expect(figures(h, 7)).toEqual({ principal: '550', collateral_amount: '1500', start_time: 77, duration_days: 20, last_event_block: 150 });
    expect(figuresBlock(h, 7)).toBe(180);
  });

  it('takes the end of the closed interest periods with the same read', async () => {
    const h = fresh();
    seed(h, 7);
    const closed = () => (h.db.prepare('SELECT last_period_settled_at AS v FROM loans WHERE loan_id = 7').get() as { v: number }).v;
    const { client, reads } = chain((_, block) => {
      if (block === 150n) throw new Error('missing trie node');
      return detail({ lastPeriodicInterestSettledAt: 500n });
    });
    await scan(h, client, 'PeriodicInterestAutoLiquidated', { periodEndAt: 900n });
    expect(reads).toEqual(['getLoanDetails(7)@150', 'getLoanDetails(7)@180']);
    expect(closed()).toBe(500);
    // A step of an earlier block read after it does not take the row back.
    const earlier = chain(() => detail({ lastPeriodicInterestSettledAt: 400n })).client;
    await scan(h, earlier, 'PeriodicInterestAutoLiquidated', { periodEndAt: 900n });
    await scan(h, earlier, 'PeriodicInterestSettled', { periodEndAt: 900n }, 170n);
    expect(closed()).toBe(500);
    // A later last event that changed no figure does not hold back the next one.
    h.db.prepare('UPDATE loans SET last_event_block = 300 WHERE loan_id = 7').run();
    await scan(h, chain(() => detail({ lastPeriodicInterestSettledAt: 600n })).client, 'PeriodicInterestSettled', { periodEndAt: 900n }, 181n);
    expect(closed()).toBe(600);
  });

  it('never takes a figure from a block the network may still replace', async () => {
    const h = fresh();
    seed(h, 7);
    // Block 150 can't be read; the newest block (no number) says 400, and is replaced.
    const { client } = chain((_id, block) => {
      if (block !== undefined) throw new Error('not now');
      return detail({ principal: 400n });
    });
    await expect(scan(h, client, 'PartialRepaid', {})).rejects.toThrow('not now');
    expect(figures(h, 7)).toMatchObject({ principal: '1000', last_event_block: null });
    // The scan stopped, so the block comes again, and the row takes the settled figure.
    await scan(h, chain(() => detail()).client, 'PartialRepaid', {});
    expect(figures(h, 7)).toMatchObject({ principal: '600', last_event_block: 150 });
  });

  it('leaves the row to the closing event where the loan has closed by the settled block', async () => {
    const h = fresh();
    seed(h, 7);
    const { client } = chain((_id, block) => {
      if (block === 150n) throw new Error('no history');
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

describe('figures move only forwards', () => {
  const at = (h: SqliteD1) => h.db
    .prepare('SELECT principal, collateral_asset, collateral_amount, interest_rate_bps, figures_block, last_event_block FROM loans WHERE loan_id = 7')
    .get();
  /** Every step that writes a figure, with what it would write at an early block. */
  const OLD = { principal: 900n, collateralAmount: 1900n, borrower: '0xB0', lender: '0xLEND', borrowerTokenId: 5n, lenderTokenId: 1n };
  const WRITERS: [string, Record<string, unknown>][] = [
    ...LIVE_LOAN_FIGURE_EVENTS.map((n): [string, Record<string, unknown>] => [n, { periodEndAt: 1n }]),
    ['CollateralAdded', { newCollateralAmount: 1900n }],
    ['SharedTopUpMoved', { fromLoanId: 7n, fromCollateralAfter: 1900n, toLoanId: 8n, toCollateralAfter: 1n }],
    ['CollateralSwapped', { newAsset: '0xOLD', newAmount: 1900n }],
    ['LoanTermsChanged', { newRateBps: 900n, newStartTime: 5n, newDurationDays: 90n }],
    ['LoanObligationTransferred', { newBorrower: '0xB0', newBorrowerTokenId: 5n }],
    ['BasketReduced', {}],
    ['InternalMatchExecuted', { loanIdA: 7n, loanIdB: 0n, loanIdC: 0n }],
  ];

  it.each(WRITERS)('%s of an earlier block leaves later figures as they stand', async (name, args) => {
    const h = fresh();
    seed(h, 7);
    await scan(h, chain(() => detail()).client, 'PartialRepaid', {}, 170n);
    const before = at(h);
    expect(before).toMatchObject({ principal: '600', figures_block: 170, last_event_block: 170 });
    await scan(h, chain(() => detail(OLD)).client, name, args, 150n);
    expect(at(h)).toEqual(before);
    // Its own block again, and a later one, do write.
    await scan(h, chain(() => detail(OLD)).client, 'PartialRepaid', {}, 170n);
    expect(at(h)).toMatchObject({ principal: '900', figures_block: 170 });
  });

  it('a later event that changes no figure does not hold back the figures of an earlier block', async () => {
    const h = fresh();
    seed(h, 7, { last_event_block: 175 });
    await scan(h, chain(() => detail()).client, 'PartialRepaid', {}, 150n);
    expect(at(h)).toMatchObject({ principal: '600', figures_block: 150, last_event_block: 175 });
  });

  it('figures read ahead of the scan stand while it catches up, the collateral’s own asset among them', async () => {
    const h = fresh();
    seed(h, 7);
    const ahead = chain((_id, block) => {
      if (block === 150n) throw new Error('no history');
      return detail({ collateralAsset: '0xNEW', collateralAmount: 77n });
    });
    await scan(h, ahead.client, 'PartialRepaid', {});
    await scan(h, ahead.client, 'CollateralAdded', { newCollateralAmount: 1900n }, 160n);
    await scan(h, ahead.client, 'CollateralSwapped', { newAsset: '0xNEW', newAmount: 77n }, 170n);
    expect(at(h)).toMatchObject({ collateral_asset: '0xnew', collateral_amount: '77', figures_block: 180, last_event_block: 170 });
    await scan(h, ahead.client, 'CollateralAdded', { newCollateralAmount: 90n }, 190n, 200n);
    expect(at(h)).toMatchObject({ collateral_amount: '90', figures_block: 190 });
  });

  it('a row opened from the loan’s own record takes it at the settled block, and names it', async () => {
    const h = fresh();
    const record = { ...detail({ principal: 700n }), lender: '0xLEND', borrower: '0xBORR', assetType: 0, collateralAssetType: 0,
      principalAsset: '0xLENDING', tokenId: 0n, lenderTokenId: 1n, borrowerTokenId: 2n, allowsPartialRepay: true };
    const { client } = chain((_id, block) => (block === 180n ? record : { ...record, principal: 1n }));
    await scan(h, client, 'LoanInitiated', { offerId: 3n, lender: '0xLEND', borrower: '0xBORR', principal: 1000n, collateralAmount: 2000n });
    expect(at(h)).toMatchObject({ principal: '700', figures_block: 180, last_event_block: 180 });
  });

  it('no statement writes a figure of a loan’s row in another way', () => {
    const dir = new URL('../src/', import.meta.url);
    const found: string[] = [];
    let seen = 0;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = readFileSync(new URL(f, dir), 'utf8');
      for (const m of text.matchAll(/`UPDATE loans\b([^`]*)`/g)) {
        seen++;
        const set = m[1].split(/\bWHERE chain_id\b/)[0];
        for (const c of LOAN_FIGURE_COLUMNS) if (new RegExp(`(?<![\\w])${c}\\s*=`).test(set)) found.push(`${f}: ${c}`);
      }
    }
    expect(seen).toBeGreaterThan(15);
    expect(found).toEqual([]);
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

  it('records the block it read, so an older figure can’t come back, and never writes over a later one', async () => {
    const h = fresh();
    seed(h, 1, { principal: '600', collateral_amount: '1500', start_time: 77, duration_days: 20, last_period_settled_at: 88 }); // already right
    seed(h, 2, { figures_block: 950, principal: '300' }); // later figures than the read's
    seed(h, 3);
    for (const id of [1, 2, 3]) event(h, id);
    const { client } = chain(() => detail());
    await pass(h, client, T);
    expect(await pass(h, client, LATER)).toBe(1);
    expect([1, 2, 3].map((id) => figuresBlock(h, id))).toEqual([900, 950, 900]);
    expect(figures(h, 2)).toMatchObject({ principal: '300' });
    expect(figures(h, 3)).toMatchObject({ principal: '600', last_event_block: null });
  });

  it('leaves a loan opened and closed in one block as it stands: the block before has no such loan', async () => {
    const h = fresh();
    seed(h, 1, { status: 'repaid', terminal_block: 400 });
    event(h, 1);
    const { client, reads } = chain(() => detail({
      lender: zeroAddress, collateralAsset: zeroAddress, principal: 0n, collateralAmount: 0n, interestRateBps: 0n, startTime: 0n, durationDays: 0n,
    }));
    await pass(h, client, T);
    await pass(h, client, LATER);
    expect(reads).toEqual(['getLoanDetails(1)@399']);
    expect(figures(h, 1)).toMatchObject({ principal: '1000', collateral_amount: '2000' });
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
