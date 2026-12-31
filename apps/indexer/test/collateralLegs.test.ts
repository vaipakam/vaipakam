/**
 * #4537 part E — the collateral legs of basket loans and offers (migration
 * 0152): which rows the lane reads, what a read records, and what the routes
 * serve before and after a read.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ContractFunctionExecutionError, ContractFunctionRevertedError, RpcRequestError, getContractError, type Address, type BaseError } from 'viem';
import { createSqliteD1 } from './helpers/sqliteD1';
import {
  collateralLegsJson,
  readCollateralLegs,
  refreshCollateralLegs,
  selectLegHolders,
} from '../src/collateralLegs';
import { createBudget } from '../src/subrequestBudget';
import { DIAMOND_BASKET_ABI } from '../src/diamondAbi';
import { handleLoanById } from '../src/loanRoutes';
import { handleOfferById } from '../src/offerRoutes';
import { processLoanLogs, processOfferLogs } from '../src/chainIndexer';
import type { Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const migrations = (before?: string) =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && (before === undefined || f < before))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const DIAMOND = ('0x' + 'dd'.repeat(20)) as Address;
const ZERO = '0x0000000000000000000000000000000000000000';
const USDC = '0x' + 'bb'.repeat(20);
const WETH = '0x' + 'cc'.repeat(20);
const WBTC = '0x' + 'ee'.repeat(20);

type H = ReturnType<typeof createSqliteD1>;

function seedLoan(h: H, loanId: number, l: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    chain_id: CHAIN,
    loan_id: loanId,
    offer_id: 900 + loanId,
    lender: '0x' + 'a1'.repeat(20),
    borrower: '0x' + 'a2'.repeat(20),
    principal: '1000',
    lending_asset: USDC,
    collateral_asset: ZERO,
    collateral_amount: '0',
    start_block: 1,
    start_at: 1,
    updated_at: 1,
    last_event_block: 100,
    ...l,
  };
  const cols = Object.keys(row);
  h.db.prepare(`INSERT INTO loans (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...(Object.values(row) as never[]));
}

function seedOffer(h: H, offerId: number, o: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    chain_id: CHAIN,
    offer_id: offerId,
    creator: '0x' + 'a1'.repeat(20),
    offer_type: 0,
    lending_asset: USDC,
    collateral_asset: ZERO,
    asset_type: 0,
    collateral_asset_type: 0,
    amount: '1',
    interest_rate_bps: 500,
    collateral_amount: '0',
    duration_days: 30,
    first_seen_block: 1,
    first_seen_at: 1,
    updated_at: 1,
    last_event_block: 100,
    ...o,
  };
  const cols = Object.keys(row);
  h.db.prepare(`INSERT INTO offers (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...(Object.values(row) as never[]));
}

const legsAnswer = (n = 2) =>
  [
    1,
    [
      { asset: WETH.toUpperCase().replace('0X', '0x'), amount: 5n * 10n ** 18n, openingCapBps: 6500, lenderCapBps: 0, minLineBps: 8000 },
      { asset: WBTC, amount: 2n * 10n ** 8n, openingCapBps: 6000, lenderCapBps: 6000, minLineBps: 0 },
      { asset: '0x' + 'ff'.repeat(20), amount: 7n, openingCapBps: 5000, lenderCapBps: 5500, minLineBps: 7500 },
    ].slice(0, n),
  ] as const;

/** The Diamond's own refusal of a view it does not route. */
function notRouted(): Error {
  const inner = new ContractFunctionRevertedError({ abi: DIAMOND_BASKET_ABI, functionName: 'getOfferCollateral', data: '0xa9ad62f8' });
  return new ContractFunctionExecutionError(inner, { abi: DIAMOND_BASKET_ABI, functionName: 'getOfferCollateral', args: [9n], contractAddress: DIAMOND });
}

/** A node's passing internal error, as viem itself reports it: a revert. */
function nodeFault(): Error {
  const rpc = new RpcRequestError({ body: {}, url: 'http://rpc.test', error: { code: -32603, message: 'internal error' } });
  return getContractError(rpc as BaseError, { abi: DIAMOND_BASKET_ABI, functionName: 'getOfferCollateral', args: [9n], address: DIAMOND });
}

const dueIds = async (db: D1Database, holder: 'loan' | 'offer', atBlock: bigint) =>
  (await selectLegHolders(db, CHAIN, atBlock)).filter((x) => x.holder === holder).map((x) => x.id);

/** A client whose answers are keyed by `${functionName}:${id}`. */
function stubClient(answers: Record<string, unknown | (() => never)>, calls: string[] = []) {
  return {
    calls,
    readContract: async (args: { functionName: string; args: readonly bigint[]; blockNumber?: bigint }) => {
      const key = `${args.functionName}:${args.args[0]}`;
      calls.push(`${key}@${args.blockNumber}`);
      const a = answers[key];
      if (typeof a === 'function') return (a as () => never)();
      if (a === undefined) throw new Error(`no stub for ${key}`);
      return a;
    },
  } as never;
}

function legRows(h: H) {
  return h.db
    .prepare('SELECT holder_kind, holder_id, leg_index, asset, amount, opening_cap_bps, lender_cap_bps, min_line_bps, read_block FROM collateral_legs ORDER BY holder_kind, holder_id, leg_index')
    .all();
}

describe('readCollateralLegs', () => {
  it('reads a basket as its legs, lower-cased, at the block it is given', async () => {
    const calls: string[] = [];
    const r = await readCollateralLegs(stubClient({ 'getLoanCollateral:7': legsAnswer(2) }, calls), DIAMOND, 'loan', 7, 120n);
    expect(calls).toEqual(['getLoanCollateral:7@120']);
    expect(r).toEqual({
      kind: 'basket',
      legs: [
        { asset: WETH, amount: 5n * 10n ** 18n, openingCapBps: 6500, lenderCapBps: 0, minLineBps: 8000 },
        { asset: WBTC, amount: 2n * 10n ** 8n, openingCapBps: 6000, lenderCapBps: 6000, minLineBps: 0 },
      ],
    });
  });

  it('reads Single as single and a view the Diamond does not route as refused; a transport failure throws', async () => {
    expect(await readCollateralLegs(stubClient({ 'getOfferCollateral:3': [0, []] }), DIAMOND, 'offer', 3, 1n)).toEqual({ kind: 'single' });
    expect(await readCollateralLegs(stubClient({ 'getOfferCollateral:3': () => { throw notRouted(); } }), DIAMOND, 'offer', 3, 1n)).toEqual({ kind: 'refused' });
    await expect(
      readCollateralLegs(stubClient({ 'getOfferCollateral:3': () => { throw new Error('fetch failed'); } }), DIAMOND, 'offer', 3, 1n),
    ).rejects.toThrow('fetch failed');
  });

  it("never reads a node's internal error (-32603) as the chain's answer, though viem reports it as a revert", async () => {
    const fault = nodeFault();
    expect((fault as BaseError).walk((e) => e instanceof ContractFunctionRevertedError)).not.toBeNull();
    await expect(
      readCollateralLegs(stubClient({ 'getOfferCollateral:9': () => { throw fault; } }), DIAMOND, 'offer', 9, 1n),
    ).rejects.toBe(fault);
  });
});

describe('the collateral legs lane', () => {
  it('selects only non-stub rows with empty single collateral whose last event the settled block has reached', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 1); // basket, due
    seedLoan(h, 2, { collateral_asset: WETH, collateral_amount: '5' }); // single
    seedLoan(h, 3, { is_stub: 1 }); // stub placeholder
    seedLoan(h, 4, { last_event_block: 500 }); // event beyond the settled block
    seedLoan(h, 5, { asset_type: 1 }); // rental: zero collateral, not a basket
    const ids = await dueIds(h.d1 as D1Database, 'loan', 200n);
    expect(ids).toEqual([1]);
  });

  it('records the legs and the read, and reads again only after a later event', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 1);
    seedOffer(h, 9);
    const calls: string[] = [];
    const client = stubClient({ 'getLoanCollateral:1': legsAnswer(3), 'getOfferCollateral:9': legsAnswer(2) }, calls);
    const n = await refreshCollateralLegs(client, DIAMOND, CHAIN, { DB: h.d1 as D1Database }, createBudget(), 200n, 1_000);
    expect(n).toEqual({ loans: 1, offers: 1 });
    expect(legRows(h)).toHaveLength(5);
    expect(legRows(h)[0]).toMatchObject({ holder_kind: 'loan', holder_id: 1, leg_index: 0, asset: WETH, amount: '5000000000000000000', opening_cap_bps: 6500, lender_cap_bps: 0, min_line_bps: 8000, read_block: 200 });

    // Nothing touched since: no read.
    calls.length = 0;
    expect(await refreshCollateralLegs(client, DIAMOND, CHAIN, { DB: h.d1 as D1Database }, createBudget(), 250n, 1_001)).toEqual({ loans: 0, offers: 0 });
    expect(calls).toEqual([]);

    // An event touches the loan (a leg withdrawn): the set is replaced, the
    // dropped leg removed.
    h.db.prepare('UPDATE loans SET last_event_block = 240 WHERE loan_id = 1').run();
    const client2 = stubClient({ 'getLoanCollateral:1': legsAnswer(2) });
    expect(await refreshCollateralLegs(client2, DIAMOND, CHAIN, { DB: h.d1 as D1Database }, createBudget(), 250n, 1_002)).toEqual({ loans: 1, offers: 0 });
    const loanLegs = legRows(h).filter((r) => (r as { holder_kind: string }).holder_kind === 'loan');
    expect(loanLegs).toHaveLength(2);
    expect(loanLegs.every((r) => (r as { read_block: number }).read_block === 250)).toBe(true);
  });

  it('records a refused read so the row leaves the queue, and stops on a transport failure', async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, 9);
    seedOffer(h, 10);
    const client = stubClient({ 'getOfferCollateral:9': () => { throw notRouted(); }, 'getOfferCollateral:10': () => { throw new Error('fetch failed'); } });
    expect(await refreshCollateralLegs(client, DIAMOND, CHAIN, { DB: h.d1 as D1Database }, createBudget(), 200n)).toEqual({ loans: 0, offers: 1 });
    expect(await dueIds(h.d1 as D1Database, 'offer', 200n)).toEqual([10]);
    const read = h.db.prepare('SELECT found, read_block FROM collateral_leg_reads WHERE holder_id = 9').get();
    expect(read).toEqual({ found: 'refused', read_block: 200 });
  });

  it('keeps a basket\'s legs through a node fault and a refusal, reads the others, and reads it again', async () => {
    const h = createSqliteD1(migrations());
    const env = { DB: h.d1 as D1Database };
    seedOffer(h, 9);
    seedOffer(h, 10);
    await refreshCollateralLegs(stubClient({ 'getOfferCollateral:9': legsAnswer(2), 'getOfferCollateral:10': legsAnswer(2) }), DIAMOND, CHAIN, env, createBudget(), 200n);
    const kept = legRows(h).filter((r) => (r as { holder_id: number }).holder_id === 9);
    h.db.prepare('UPDATE offers SET last_event_block = 240').run();
    const legsOf9 = () => legRows(h).filter((r) => (r as { holder_id: number }).holder_id === 9);

    // The fault holds back only its own holder.
    const faulty = stubClient({ 'getOfferCollateral:9': () => { throw nodeFault(); }, 'getOfferCollateral:10': legsAnswer(3) });
    expect(await refreshCollateralLegs(faulty, DIAMOND, CHAIN, env, createBudget(), 250n)).toEqual({ loans: 0, offers: 1 });
    expect(legsOf9()).toEqual(kept);
    expect(await dueIds(env.DB, 'offer', 250n)).toEqual([9]);

    // Nor does a refusal replace what a read found.
    await refreshCollateralLegs(stubClient({ 'getOfferCollateral:9': () => { throw notRouted(); } }), DIAMOND, CHAIN, env, createBudget(), 250n);
    expect(legsOf9()).toEqual(kept);
    const row = { id: 9, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 240 };
    expect((await collateralLegsJson(env.DB, CHAIN, 'offer', [row])).get(9)).toEqual({ state: 'not-read' });

    await refreshCollateralLegs(stubClient({ 'getOfferCollateral:9': legsAnswer(3) }), DIAMOND, CHAIN, env, createBudget(), 250n);
    expect(legsOf9()).toHaveLength(3);
    expect(await dueIds(env.DB, 'offer', 250n)).toEqual([]);
  });
});

describe('the lane takes turns: a holder that keeps failing never blocks the rest (#4944 r5)', () => {
  const lane = (h: H, answers: Record<string, unknown>, calls: string[] = []) =>
    refreshCollateralLegs(stubClient(answers, calls), DIAMOND, CHAIN, { DB: h.d1 as D1Database }, createBudget(), 200n);
  const failing = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, () => { throw nodeFault(); }]));

  it('reaches the eleventh loan, and an offer, behind ten loans that always fail', async () => {
    const h = createSqliteD1(migrations());
    for (let id = 1; id <= 11; id++) seedLoan(h, id);
    seedOffer(h, 40);
    const answers = {
      ...failing(...Array.from({ length: 10 }, (_, i) => `getLoanCollateral:${i + 1}`)),
      'getLoanCollateral:11': legsAnswer(2),
      'getOfferCollateral:40': legsAnswer(2),
    };
    const calls: string[] = [];
    for (let tick = 1; tick <= 4; tick++) {
      calls.length = 0;
      await lane(h, answers, calls);
      // A few failures end the lane for the tick, so the other lanes get theirs.
      expect(calls.filter((c) => c !== 'getLoanCollateral:11@200' && c !== 'getOfferCollateral:40@200').length).toBeLessThanOrEqual(3);
    }
    expect(await dueIds(h.d1 as D1Database, 'loan', 200n)).not.toContain(11);
    expect(await dueIds(h.d1 as D1Database, 'offer', 200n)).toEqual([]);
    // The failing ones are still owed a read, never recorded as read or empty,
    // and come round again.
    expect(await dueIds(h.d1 as D1Database, 'loan', 200n)).toHaveLength(10);
    expect(h.db.prepare(`SELECT COUNT(*) AS n FROM collateral_leg_reads WHERE holder_id <= 10`).get()).toEqual({ n: 0 });
    const healed: string[] = [];
    const all = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`getLoanCollateral:${i + 1}`, legsAnswer(2)]));
    await lane(h, all, healed);
    expect(healed).toHaveLength(10);
    expect(await dueIds(h.d1 as D1Database, 'loan', 200n)).toEqual([]);
  });

  it('gives a holder refused after a basket read its turn and no more', async () => {
    const h = createSqliteD1(migrations());
    for (let id = 1; id <= 22; id++) seedOffer(h, id);
    const key = (id: number) => `getOfferCollateral:${id}`;
    const all = Object.fromEntries(Array.from({ length: 22 }, (_, i) => [key(i + 1), legsAnswer(2)]));
    await lane(h, all);
    await lane(h, all);
    // Twenty stay owed a read however often they are asked; two are behind them.
    h.db.prepare('UPDATE offers SET last_event_block = 199').run();
    h.db.prepare('UPDATE collateral_leg_reads SET read_block = 150').run();
    h.db.prepare(`UPDATE indexer_cursor SET last_block = 0 WHERE kind = 'collateral_leg_rotation'`).run();
    const refused = { ...all, ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [key(i + 1), () => { throw notRouted(); }])) };
    await lane(h, refused);
    expect(await dueIds(h.d1 as D1Database, 'offer', 200n)).toHaveLength(20);
    await lane(h, refused);
    expect(await dueIds(h.d1 as D1Database, 'offer', 200n)).not.toContain(21);
    expect(await dueIds(h.d1 as D1Database, 'offer', 200n)).not.toContain(22);
  });
});

describe('what the routes serve', () => {
  it('null for single collateral, not-read before a read or after a later event, the legs after a read', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 1);
    const db = h.d1 as D1Database;
    const rows = [
      { id: 1, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 100 },
      { id: 2, collateralAsset: WETH, assetType: 0, collateralAssetType: 0, lastEventBlock: 100 },
    ];
    let out = await collateralLegsJson(db, CHAIN, 'loan', rows);
    expect(out.get(1)).toEqual({ state: 'not-read' });
    expect(out.get(2)).toBeNull();

    await refreshCollateralLegs(stubClient({ 'getLoanCollateral:1': legsAnswer(2) }), DIAMOND, CHAIN, { DB: db }, createBudget(), 200n);
    out = await collateralLegsJson(db, CHAIN, 'loan', rows);
    expect(out.get(1)).toEqual({
      state: 'read',
      found: 'basket',
      readBlock: 200,
      legs: [
        { asset: WETH, amount: '5000000000000000000', openingCapBps: 6500, lenderCapBps: 0, minLineBps: 8000, tierAtOpen: null, lineBpsAtOpen: null, readBlock: 200 },
        { asset: WBTC, amount: '200000000', openingCapBps: 6000, lenderCapBps: 6000, minLineBps: 0, tierAtOpen: null, lineBpsAtOpen: null, readBlock: 200 },
      ],
    });

    out = await collateralLegsJson(db, CHAIN, 'loan', [{ id: 1, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 300 }]);
    expect(out.get(1)).toEqual({ state: 'not-read' });
  });

  it('serves null for a rental, which also carries zero collateral', async () => {
    const h = createSqliteD1(migrations());
    const out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'loan', [
      { id: 5, collateralAsset: ZERO, assetType: 1, collateralAssetType: 0, lastEventBlock: 1 },
    ]);
    expect(out.get(5)).toBeNull();
  });

  it('never pairs a read record with legs from another read', async () => {
    const h = createSqliteD1(migrations());
    const db = h.d1 as D1Database;
    // A read record at block 100 beside leg rows written by a read at 200
    // (the state two separate queries could straddle): no leg is served
    // under the block-100 record.
    h.db.prepare(`INSERT INTO collateral_leg_reads VALUES (?, 'loan', 1, 100, 'basket', 1)`).run(CHAIN);
    h.db
      .prepare(
        `INSERT INTO collateral_legs (chain_id, holder_kind, holder_id, leg_index, asset, amount, opening_cap_bps, lender_cap_bps, read_block, updated_at)
         VALUES (?, 'loan', 1, 0, ?, '5', 6500, 0, 200, 1)`,
      )
      .run(CHAIN, WETH);
    const out = await collateralLegsJson(db, CHAIN, 'loan', [{ id: 1, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 50 }]);
    expect(out.get(1)).toEqual({ state: 'read', found: 'basket', readBlock: 100, legs: [] });
  });

  it('serves every bound and stamp as unknown on a database before 0156, never an error', async () => {
    const h = createSqliteD1(migrations('0156'));
    h.db.prepare(`INSERT INTO collateral_leg_reads VALUES (?, 'loan', 1, 100, 'basket', 1)`).run(CHAIN);
    h.db.prepare(`INSERT INTO collateral_legs VALUES (?, 'loan', 1, 0, ?, '5', 6500, 0, 100, 1)`).run(CHAIN, WETH);
    const out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'loan', [{ id: 1, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 50 }]);
    expect(out.get(1)).toEqual({
      state: 'read',
      found: 'basket',
      readBlock: 100,
      legs: [{ asset: WETH, amount: '5', openingCapBps: 6500, lenderCapBps: 0, minLineBps: null, tierAtOpen: null, lineBpsAtOpen: null, readBlock: 100 }],
    });
  });

  it('serves not-read on a database before 0152, never an error', async () => {
    const h = createSqliteD1(migrations('0152'));
    const out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'offer', [{ id: 9, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 1 }]);
    expect(out.get(9)).toEqual({ state: 'not-read' });
  });

  it('the loan route carries collateralLegs', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 1);
    seedLoan(h, 2, { collateral_asset: WETH, collateral_amount: '5' });
    const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const body1 = (await (await handleLoanById(new Request(`https://x/loans/1?chainId=${CHAIN}`), env, '1')).json()) as Record<string, unknown>;
    expect(body1.collateralLegs).toEqual({ state: 'not-read' });
    const body2 = (await (await handleLoanById(new Request(`https://x/loans/2?chainId=${CHAIN}`), env, '2')).json()) as Record<string, unknown>;
    expect(body2.collateralLegs).toBeNull();
  });
});

describe('a basket loan’s sale listing', () => {
  const ENV = (h: H) => ({ DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' }) as unknown as Env;
  const served = async (h: H, id: number) =>
    ((await (await handleOfferById(new Request(`https://x/offers/${id}?chainId=${CHAIN}`), ENV(h), String(id))).json()) as Record<string, unknown>).collateralLegs;

  it('is served with the loan’s legs, never its own zero amounts', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 1);
    seedLoan(h, 2, { collateral_asset: WETH, collateral_amount: '5' });
    seedOffer(h, 9, { offer_type: 1, is_sale_vehicle: 1, vehicle_loan_id: 1 });
    seedOffer(h, 10, { offer_type: 1, is_sale_vehicle: 1, vehicle_loan_id: null });
    seedOffer(h, 11, { offer_type: 1, is_sale_vehicle: 1, vehicle_loan_id: 2, collateral_asset: WETH });
    const [kind, legs] = legsAnswer();
    const none = legs.map((l) => ({ ...l, amount: 0n }));
    const client = (over = {}) => stubClient({ 'getLoanCollateral:1': [kind, legs], 'getOfferCollateral:9': [kind, none], 'getOfferCollateral:10': [kind, none], ...over });
    // Before the loan's legs are read they are unknown, whatever the listing says.
    expect(await served(h, 9)).toEqual({ state: 'not-read' });
    await refreshCollateralLegs(client(), DIAMOND, CHAIN, ENV(h), createBudget(), 200n);
    const amounts = ((await served(h, 9)) as { legs: { amount: string }[] }).legs.map((l) => l.amount);
    expect(amounts).toEqual(legs.map((l) => l.amount.toString()));
    // The loan is not known: unknown, not zero. Single collateral stays null.
    expect(await served(h, 10)).toEqual({ state: 'not-read' });
    expect(await served(h, 11)).toBeNull();
    // A later change to the loan makes the listing's figures unknown too.
    h.db.prepare('UPDATE loans SET last_event_block = 300 WHERE loan_id = 1').run();
    expect(await served(h, 9)).toEqual({ state: 'not-read' });
  });
});

describe('BasketLegsOffered', () => {
  const log = (offerId: number, block: bigint, assets: string[], amounts: bigint[], caps: number[], lines: number[] = caps.map(() => 0)) => ({
    eventName: 'BasketLegsOffered',
    args: { offerId: BigInt(offerId), assets, amounts, lenderCapsBps: caps, minLinesBps: lines },
    blockNumber: block,
    transactionHash: '0x' + '11'.repeat(32),
    logIndex: 1,
  });

  it('records the offer legs at the event block, so the lane makes no read', async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, 9, { last_event_block: 100 });
    const env = { DB: h.d1 as D1Database } as unknown as Env;
    const client = stubClient({});
    await processOfferLogs([log(9, 100n, [WETH.toUpperCase().replace('0X', '0x'), WBTC], [0n, 0n], [6000, 0])], env, CHAIN, new Map([[100n, 1_000]]), client, DIAMOND, 1_000n);
    expect(legRows(h)).toEqual([
      { holder_kind: 'offer', holder_id: 9, leg_index: 0, asset: WETH, amount: '0', opening_cap_bps: 0, lender_cap_bps: 6000, min_line_bps: 0, read_block: 100 },
      { holder_kind: 'offer', holder_id: 9, leg_index: 1, asset: WBTC, amount: '0', opening_cap_bps: 0, lender_cap_bps: 0, min_line_bps: 0, read_block: 100 },
    ]);
    expect(await dueIds(h.d1 as D1Database, 'offer', 200n)).toEqual([]);
  });

  it("records a borrower offer's line bound per leg", async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, 9, { offer_type: 1, last_event_block: 100 });
    const env = { DB: h.d1 as D1Database } as unknown as Env;
    await processOfferLogs([log(9, 100n, [WETH, WBTC], [5n, 7n], [0, 0], [8000, 0])], env, CHAIN, new Map([[100n, 1_000]]), stubClient({}), DIAMOND, 1_000n);
    expect((legRows(h) as { min_line_bps: number | null }[]).map((r) => r.min_line_bps)).toEqual([8000, 0]);
    const out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'offer', [{ id: 9, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 100 }]);
    expect(out.get(9)).toMatchObject({ state: 'read', legs: [{ minLineBps: 8000 }, { minLineBps: 0 }] });
  });

  it('a replay of an older range never overwrites a later read', async () => {
    const h = createSqliteD1(migrations());
    seedOffer(h, 9, { last_event_block: 100 });
    const env = { DB: h.d1 as D1Database } as unknown as Env;
    await refreshCollateralLegs(stubClient({ 'getOfferCollateral:9': legsAnswer(3) }), DIAMOND, CHAIN, env, createBudget(), 200n);
    await processOfferLogs([log(9, 100n, [WETH], [1n], [0])], env, CHAIN, new Map([[100n, 1_000]]), stubClient({}), DIAMOND, 1_000n);
    const rows = legRows(h) as { read_block: number }[];
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.read_block === 200)).toBe(true);
    const read = h.db.prepare('SELECT found, read_block FROM collateral_leg_reads WHERE holder_id = 9').get();
    expect(read).toEqual({ found: 'basket', read_block: 200 });
  });
});

describe('BasketLegsOpened', () => {
  const log = (loanId: number, block: bigint, assets: string[], amounts: bigint[], opening: number[], lender: number[]) => ({
    eventName: 'BasketLegsOpened',
    args: { loanId: BigInt(loanId), assets, amounts, openingCapsBps: opening, lenderCapsBps: lender },
    blockNumber: block,
    transactionHash: '0x' + '22'.repeat(32),
    logIndex: 3,
  });

  it('records the loan legs with their opening caps at the event block, the bound unknown until the lane reads it', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 4, { last_event_block: 100 });
    const env = { DB: h.d1 as D1Database } as unknown as Env;
    await processLoanLogs(
      [log(4, 100n, [WETH.toUpperCase().replace('0X', '0x'), WBTC], [5n, 7n], [6500, 5000], [7000, 0])] as never,
      env,
      CHAIN,
      new Map(),
      stubClient({}) as never,
      DIAMOND,
    );
    expect(legRows(h)).toEqual([
      { holder_kind: 'loan', holder_id: 4, leg_index: 0, asset: WETH, amount: '5', opening_cap_bps: 6500, lender_cap_bps: 7000, min_line_bps: null, read_block: 100 },
      { holder_kind: 'loan', holder_id: 4, leg_index: 1, asset: WBTC, amount: '7', opening_cap_bps: 5000, lender_cap_bps: 0, min_line_bps: null, read_block: 100 },
    ]);
    const row = [{ id: 4, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 100 }];
    let out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'loan', row);
    // The event carries no bound: served as unknown, never as 0.
    expect(out.get(4)).toMatchObject({ state: 'read', found: 'basket', readBlock: 100, legs: [{ minLineBps: null }, { minLineBps: null }] });

    // So the lane reads the loan's view once, which fills every bound, and
    // then leaves it alone.
    expect(await dueIds(h.d1 as D1Database, 'loan', 200n)).toEqual([4]);
    await refreshCollateralLegs(stubClient({ 'getLoanCollateral:4': legsAnswer(2) }), DIAMOND, CHAIN, env, createBudget(), 200n);
    out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'loan', row);
    expect(out.get(4)).toMatchObject({ state: 'read', readBlock: 200, legs: [{ minLineBps: 8000 }, { minLineBps: 0 }] });
    expect(await dueIds(h.d1 as D1Database, 'loan', 300n)).toEqual([]);
  });

  it('records the stamp of each leg at opening and serves it with the loan legs', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 4, { last_event_block: 100 });
    const env = { DB: h.d1 as D1Database } as unknown as Env;
    const stamped = {
      eventName: 'BasketLegsStamped',
      args: { loanId: 4n, tiers: [1, 2], linesBps: [8500, 8000] },
      blockNumber: 100n,
      transactionHash: '0x' + '22'.repeat(32),
      logIndex: 2,
    };
    // The stamp comes before the legs in the step; both are written after the
    // log loop, in either order.
    await processLoanLogs(
      [stamped, log(4, 100n, [WETH, WBTC], [5n, 7n], [6500, 5000], [7000, 0])] as never,
      env,
      CHAIN,
      new Map(),
      stubClient({}) as never,
      DIAMOND,
    );
    const out = await collateralLegsJson(h.d1 as D1Database, CHAIN, 'loan', [{ id: 4, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, lastEventBlock: 100 }]);
    expect(out.get(4)).toMatchObject({
      state: 'read',
      legs: [
        { asset: WETH, tierAtOpen: 1, lineBpsAtOpen: 8500 },
        { asset: WBTC, tierAtOpen: 2, lineBpsAtOpen: 8000 },
      ],
    });
    // A replay writes the same stamps.
    await processLoanLogs([stamped] as never, env, CHAIN, new Map(), stubClient({}) as never, DIAMOND);
    expect(h.db.prepare('SELECT leg_index, tier, line_bps, last_event_block, last_event_log_index FROM basket_leg_stamps ORDER BY leg_index').all()).toEqual([
      { leg_index: 0, tier: 1, line_bps: 8500, last_event_block: 100, last_event_log_index: 2 },
      { leg_index: 1, tier: 2, line_bps: 8000, last_event_block: 100, last_event_log_index: 2 },
    ]);
  });

  it('a replay of an older range never overwrites a later read', async () => {
    const h = createSqliteD1(migrations());
    seedLoan(h, 4, { last_event_block: 100 });
    const env = { DB: h.d1 as D1Database } as unknown as Env;
    await refreshCollateralLegs(stubClient({ 'getLoanCollateral:4': legsAnswer(3) }), DIAMOND, CHAIN, env, createBudget(), 200n);
    await processLoanLogs([log(4, 100n, [WETH], [1n], [6000], [0])] as never, env, CHAIN, new Map(), stubClient({}) as never, DIAMOND);
    const rows = legRows(h) as { read_block: number }[];
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.read_block === 200)).toBe(true);
  });
});
