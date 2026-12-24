/**
 * #4944 r5 — every lane that takes a few rows a tick takes turns, so rows that
 * keep failing never hold the others back: the offer and loan detail heals,
 * the listing sweep, and one lane's failures against the next lane's budget.
 * The collateral-leg lane's own cases are in `collateralLegs.test.ts`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import { runHealLanes, sweepUnpublishedListings } from '../src/chainIndexer';
import { createBudget, meterEnv, spendExternal } from '../src/subrequestBudget';
import type { Env } from '../src/env';

const publish = vi.hoisted(() => vi.fn());
vi.mock('../src/openseaPublish', async (original) => ({ ...(await original<object>()), indexerPublishPrepayListing: publish }));

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const CHAIN = 84532;
const A = (b: string) => `0x${b.repeat(20)}`;

type H = ReturnType<typeof createSqliteD1>;
const insert = (h: H, table: string, row: Record<string, unknown>) =>
  h.db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...(Object.values(row) as never[]));
const stubOffer = (h: H, id: number) =>
  insert(h, 'offers', {
    chain_id: CHAIN, offer_id: id, creator: A('a1'), offer_type: 0, lending_asset: A('00'), collateral_asset: A('00'), asset_type: 0,
    collateral_asset_type: 0, amount: '0', interest_rate_bps: 0, collateral_amount: '0', duration_days: 0, first_seen_block: 1,
    first_seen_at: 1, updated_at: 1, is_stub: 1,
  });
const stubLoan = (h: H, id: number) =>
  insert(h, 'loans', {
    chain_id: CHAIN, loan_id: id, offer_id: 900 + id, lender: A('a1'), borrower: A('a2'), principal: '0', lending_asset: A('00'),
    collateral_asset: A('00'), collateral_amount: '0', start_block: 1, start_at: 1, updated_at: 1, is_stub: 1,
  });

/** One tick of the heal lanes on a real budget, where every read of an id in
 *  `bad` fails after the client's own retries. Returns the ids each view was
 *  asked for. */
async function tick(h: H, bad: ReadonlySet<string>): Promise<Record<string, number[]>> {
  const budget = createBudget('test');
  const asked: Record<string, number[]> = {};
  const client = {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly bigint[] }) => {
      const id = Number(args[0]);
      (asked[functionName] ??= []).push(id);
      const fails = bad.has(`${functionName}:${id}`);
      spendExternal(budget, fails ? 4 : 1);
      if (fails) throw new Error('node fault');
      // A zero offer struct is a deleted offer, which the lane settles in one read.
      if (functionName === 'getOfferDetails') return { creator: A('00') };
      return {
        id: args[0], assetType: 0, collateralAssetType: 0, principalAsset: A('bb'), collateralAsset: A('cc'), durationDays: 30n, tokenId: 0n,
        collateralTokenId: 0n, lenderTokenId: 1n, borrowerTokenId: 2n, principal: 5n, collateralAmount: 7n, interestRateBps: 500n, startTime: 1n,
        allowsPartialRepay: false, periodicInterestCadence: 0, lastPeriodicInterestSettledAt: 0n, status: 0,
      };
    },
  } as never;
  const env = meterEnv({ DB: h.d1 } as unknown as Env, budget);
  await runHealLanes(client, A('dd') as never, CHAIN, env, budget, 777n, true, client);
  return asked;
}
const stubs = (h: H, table: 'offers' | 'loans') => (h.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE is_stub = 1`).get() as { n: number }).n;

describe('the detail heals take turns', () => {
  it('reaches the offers and the loans behind more failing rows than one tick can read', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const bad = new Set<string>();
    for (let id = 1; id <= 60; id++) {
      stubOffer(h, id);
      stubLoan(h, id);
      // Both ends of the queue, whichever way a lane walks it.
      if (id !== 30) {
        bad.add(`getOfferDetails:${id}`);
        bad.add(`getLoanDetails:${id}`);
      }
    }
    const silence = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')].map((x) => x.mockImplementation(() => {}));
    try {
      const first = await tick(h, bad);
      // Failing offers leave the loans their share of the same tick.
      expect(first.getOfferDetails).toEqual([1, 2, 3]);
      expect(first.getLoanDetails).toEqual([1, 2, 3]);
      for (let i = 0; i < 9; i++) await tick(h, bad);
      expect(stubs(h, 'offers')).toBe(59);
      expect(stubs(h, 'loans')).toBe(59);
      // Still owed, and healed once the node answers.
      for (let i = 0; i < 8; i++) await tick(h, new Set());
      expect(stubs(h, 'offers')).toBe(0);
      expect(stubs(h, 'loans')).toBe(0);
    } finally {
      silence.forEach((x) => x.mockRestore());
    }
  });
});

describe('the listing sweep takes turns', () => {
  const listing = (h: H, id: number, over: Record<string, unknown> = {}) =>
    insert(h, 'prepay_listings', {
      chain_id: CHAIN, loan_id: id, order_hash: `0xorder${id}`, ask_price: '100', conduit: '0xc0', lister: '0xl1', posted_at: id, updated_at: 1,
      grace_period_end: 9_999_999_999, block_number: 10, tx_hash: `0x${id}`, log_index: 0, conduit_key: '0xk', salt: '1', executor: '0xe', ...over,
    });

  it('publishes a listing behind ones it cannot try and ones that keep failing', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    for (let id = 1; id <= 6; id++) listing(h, id, { conduit_key: null });
    for (let id = 7; id <= 12; id++) listing(h, id, { chain_id: 999_999 });
    for (let id = 13; id <= 18; id++) listing(h, id);
    listing(h, 19);
    const tried: number[] = [];
    publish.mockImplementation(async ({ loanId }: { loanId: bigint }) => {
      tried.push(Number(loanId));
      if (loanId === 14n) throw new Error('unreadable row');
      return loanId === 19n ? { published: true } : { published: false, error: 'upstream' };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'https://rpc.invalid', OPENSEA_API_KEY: 'k' } as unknown as Env;
    try {
      for (let i = 0; i < 3; i++) await sweepUnpublishedListings(env, createBudget('test')).catch(() => {});
    } finally {
      warn.mockRestore();
    }
    expect(tried).toContain(19);
    expect(Math.min(...tried)).toBe(13);
    expect((h.db.prepare('SELECT opensea_published_at AS p FROM prepay_listings WHERE loan_id = 19').get() as { p: number | null }).p).toBeGreaterThan(0);
    // The failing ones are left unpublished, and come round again.
    tried.length = 0;
    await sweepUnpublishedListings(env, createBudget('test')).catch(() => {});
    expect(tried.length).toBeGreaterThan(0);
  });
});
