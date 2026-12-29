/**
 * #3384 — the price checkpoint pass: the keeper's backing for the #3359
 * forced-sale floor's hourly checkpoints, run against a fake Diamond that
 * applies `checkpointHourlyPrices`' own rule (first caller per asset per
 * hour, an unreadable price skipped, filed under the including block's hour).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  ABI,
  ASSETS_PER_SEND,
  MAX_SENDS_PER_RUN,
  assetState,
  checkpointOnce,
  describeReport,
  isGuarded,
  openGuardCandidates,
  price1e18,
  recordedBy,
  runPriceCheckpoint,
  trackedPairAssets,
  type CheckpointDeps,
  type GuardCandidate,
} from '../src/priceCheckpoint';
import type { Env } from '../src/env';
import type { KeeperContext } from '../src/keeper';
import { createSharedD1 } from './helpers/schemas';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const HOUR = 491_000;
const NOW = BigInt(HOUR * 3600 + 660); // :11 into the hour

const asset = (n: number): Address => `0x${n.toString(16).padStart(40, '0')}` as Address;

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function checkpointLog(a: Address, hour: number, price: bigint): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === 'HourlyPriceCheckpointed') as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName: 'HourlyPriceCheckpointed', args: { asset: a, hourIndex: BigInt(hour) } } as never) as Hex[];
  // The checkpoint's price, then the guard and price version it was read at (#3437).
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'uint64' }, { type: 'uint64' }],
    [price, asset(0xa11), 1n, 1n],
  );
  return { address: DIAMOND, topics, data };
}

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  /** Seconds the next landed call's block is after `now` (a send mined later). */
  minedLaterSec = 0n;
  hasFloor = true;
  /** Whether the Diamond carries the #3358 price-move guard. */
  hasGuard = true;
  unlistedBalance = 50n;
  funded: Address[] = [];
  slots = new Map<Address, { slot: number; collateralAsset: Address; couldFill: bigint; minFillAmount?: bigint; livePrincipal?: bigint; maxExposure?: bigint; lendUntil?: bigint }[]>();
  off = new Set<number>();
  failedBalances = new Set<Address>();
  badRegistry = false;
  /** offerId → [maxMoveBps, status]; absent = no guard (Off). */
  guards = new Map<bigint, [number, number]>();
  /** Offers whose guard read fails (an RPC failure, not a refusal). */
  guardReadFails = new Set<bigint>();
  /** asset → [price, decimals]; absent = the oracle refuses it. */
  prices = new Map<Address, [bigint, number]>();
  /** `asset:hour` → stored 1e18 price. */
  book = new Map<string, bigint>();
  sent: Address[][] = [];
  lastLogs: ReturnType<typeof checkpointLog>[] = [];
  /** Run just before a send executes (another caller racing it). */
  beforeSend: (() => void) | null = null;

  readContract = async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    const a = args as readonly any[];
    switch (functionName) {
      case 'getLendingBalance': return this.unlistedBalance;
      case 'getFundedBalances':
        if (this.badRegistry) throw new Error('registry unavailable');
        return [this.funded.slice(Number(a[0]), Number(a[0] + a[1])).map((owner) => ({ owner, lendingAsset: asset(1) })), BigInt(this.funded.length)];
      case 'getOwnerAssetSlots':
        if (this.failedBalances.has(a[0])) throw new Error('slots unavailable');
        return (this.slots.get(a[0]) ?? []).map((s) => ({ ...s, owner: a[0], lendingAsset: a[1] }));
      case 'intentCalmStatus':
        return this.off.has(a[3]) ? 0 : 4;
      case 'getSaleFloorConfig':
        // The Diamond's fallback: FunctionDoesNotExist(), a selector no facet ABI names.
        if (!this.hasFloor) throw new ContractFunctionRevertedError({ abi: ABI, data: '0xa9ad62f8', functionName });
        return { tier1Bps: 450, tier2Bps: 350, tier3Bps: 250, calmMoveBps: 200, cushionBps: 11000 };
      case 'getOfferPriceGuard': {
        if (!this.hasGuard) throw new ContractFunctionRevertedError({ abi: ABI, data: '0xa9ad62f8', functionName });
        if (this.guardReadFails.has(a[0] as bigint)) throw new Error('rpc timeout');
        const [maxMoveBps, status] = this.guards.get(a[0] as bigint) ?? [0, 0];
        return { maxMoveBps, setAt: 1n, refCollateralPrice1e18: 1n, refPrincipalPrice1e18: 1n, status, moveBps: 0n, calmMoveBps: 200 };
      }
      case 'getHourlyPriceCheckpoint':
        return this.book.get(`${(a[0] as string).toLowerCase()}:${a[1]}`) ?? 0n;
      case 'getAssetPrice': {
        const p = this.prices.get((a[0] as string).toLowerCase() as Address);
        if (p === undefined) throw revert('NoPriceFeed');
        return p;
      }
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract(c) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  /** The contract's checkpoint rule, at `hour`. */
  private apply(assets: readonly Address[], hour: number): void {
    this.lastLogs = [];
    for (const raw of assets) {
      const a = raw.toLowerCase() as Address;
      if (this.book.has(`${a}:${hour}`)) continue;
      const p = this.prices.get(a);
      if (p === undefined) continue;
      const scaled = price1e18(p[0], p[1]);
      if (scaled === 0n) continue;
      this.book.set(`${a}:${hour}`, scaled);
      this.lastLogs.push(checkpointLog(a, hour, scaled));
    }
  }

  simulateContract = async ({ functionName }: { functionName: string }) => {
    if (functionName !== 'checkpointHourlyPrices') throw new Error(`unexpected call ${functionName}`);
    return { result: undefined };
  };

  getChainId = async () => this.chainServed;
  getBlock = async () => ({ number: 120n, timestamp: this.now });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: this.lastLogs, blockNumber: 121n });

  client(): PublicClient {
    return this as unknown as PublicClient;
  }

  ctx(): KeeperContext {
    return {
      client: this.client(),
      diamond: DIAMOND,
      chainId: CHAIN,
      notAfterMs: Number.POSITIVE_INFINITY,
      wallet: {
        account: { address: KEEPER },
        writeContract: async ({ args }: { args: readonly unknown[] }) => {
          this.beforeSend?.();
          const batch = args[0] as Address[];
          this.sent.push(batch);
          this.apply(batch, Number((this.now + this.minedLaterSec) / 3600n));
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

function deps(d: FakeDiamond, assets: readonly string[], over: Partial<CheckpointDeps> = {}): CheckpointDeps {
  return {
    client: d.client(),
    readClient: d.client(),
    context: () => d.ctx(),
    sendDeadline: Date.now() + 120_000,
    visit: 0,
    assets: async () => assets,
    offers: async () => [],
    ...over,
  };
}

const ok = (result: unknown) => ({ status: 'success' as const, result });
const fail = { status: 'failure' as const, error: new Error('x') };

afterEach(() => vi.restoreAllMocks());

describe('what is due', () => {
  it('scales the reading the way the contract does before storing it', () => {
    expect(price1e18(2_000_00000000n, 8)).toBe(2_000n * 10n ** 18n);
    expect(price1e18(5n * 10n ** 18n, 18)).toBe(5n * 10n ** 18n);
    expect(price1e18(10n ** 20n, 20)).toBe(10n ** 18n);
    expect(price1e18(99n, 20), 'scales to zero, which the contract treats as unreadable').toBe(0n);
    expect(price1e18(0n, 8)).toBe(0n);
  });

  it('an asset is due only with no checkpoint for the hour and a price that reads', () => {
    expect(assetState(ok(0n), ok([1n, 0]))).toBe('due');
    expect(assetState(ok(5n), ok([1n, 0]))).toBe('recorded');
    expect(assetState(ok(5n), fail), 'recorded wins whatever the price read').toBe('recorded');
    expect(assetState(ok(0n), fail), 'the contract would skip it too').toBe('unpriced');
    expect(assetState(ok(0n), ok([0n, 8]))).toBe('unpriced');
    expect(assetState(fail, ok([1n, 0])), 'an unread checkpoint is not "none"').toBeUndefined();
    expect(assetState(undefined, undefined)).toBeUndefined();
  });

  it('reads recorded assets and their hours from the Diamond\'s own events only', () => {
    const a = asset(1);
    const logs = [checkpointLog(a, HOUR, 1n), { ...checkpointLog(asset(2), HOUR, 1n), address: asset(99) }];
    expect(recordedBy(DIAMOND, logs as never)).toEqual([{ asset: a, hour: HOUR }]);
  });
});

describe('one chain\'s run', () => {
  it('checkpoints the due assets in one call, leaving recorded and unpriced ones alone', async () => {
    const d = new FakeDiamond();
    const [weth, usdc, gone, done] = [asset(1), asset(2), asset(3), asset(4)];
    d.prices.set(weth, [3_000_00000000n, 8]).set(usdc, [1_00000000n, 8]).set(done, [1n, 0]);
    d.book.set(`${done}:${HOUR}`, 1n);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [weth, usdc, gone, done]));
    expect(d.sent).toEqual([[weth, usdc]]);
    expect(r.hour).toBe(HOUR);
    expect(r).toMatchObject({ tracked: 4, alreadyRecorded: 1, due: 2, unpriced: [gone], deferred: 0, stopped: null });
    expect(r.recorded.sort()).toEqual([weth, usdc].sort());
    expect(d.book.get(`${weth}:${HOUR}`)).toBe(3_000n * 10n ** 18n);
    expect(describeReport(r)).toBe(
      `[keeper] priceCheckpoint chain=${CHAIN} hour=${HOUR} tracked=4 guarded-offers=0 already=1 due=2 recorded=2 no-price=${gone}`,
    );
  });

  it('the second run in the hour sends nothing once the first recorded everything', async () => {
    const d = new FakeDiamond();
    d.prices.set(asset(1), [1n, 0]).set(asset(2), [1n, 0]);
    await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1), asset(2)]));
    d.now += 1800n;
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1), asset(2)]));
    expect(d.sent).toHaveLength(1);
    expect(r).toMatchObject({ alreadyRecorded: 2, due: 0, recorded: [] });
  });

  it('a new hour is a new checkpoint', async () => {
    const d = new FakeDiamond();
    d.prices.set(asset(1), [1n, 0]);
    await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)]));
    d.now += 3600n;
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)]));
    expect(d.sent).toHaveLength(2);
    expect(r.hour).toBe(HOUR + 1);
    expect(d.book.has(`${asset(1)}:${HOUR + 1}`)).toBe(true);
  });

  it('batches the due assets and leaves past the send budget for the next run, from a moved start', async () => {
    const d = new FakeDiamond();
    const n = ASSETS_PER_SEND * MAX_SENDS_PER_RUN + 7;
    const all = Array.from({ length: n }, (_, i) => asset(i + 1));
    for (const a of all) d.prices.set(a, [1n, 0]);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, all));
    expect(d.sent).toHaveLength(MAX_SENDS_PER_RUN);
    expect(d.sent.every((b) => b.length === ASSETS_PER_SEND)).toBe(true);
    expect(r).toMatchObject({ due: n, deferred: 7 });
    expect(r.recorded).toHaveLength(ASSETS_PER_SEND * MAX_SENDS_PER_RUN);
    const r2 = await checkpointOnce(CHAIN, DIAMOND, deps(d, all, { visit: 1 }));
    expect(r2).toMatchObject({ due: 7, deferred: 0 });
    expect(r2.recorded).toHaveLength(7);
  });

  it('names an asset another caller wrote first, and one filed under the next hour', async () => {
    const d = new FakeDiamond();
    const [a, b] = [asset(1), asset(2)];
    d.prices.set(a, [1n, 0]).set(b, [1n, 0]);
    d.beforeSend = () => d.book.set(`${a}:${HOUR}`, 9n);
    const raced = await checkpointOnce(CHAIN, DIAMOND, deps(d, [a, b]));
    expect(raced.notRecorded).toEqual([a]);
    expect(raced.recorded).toEqual([b]);

    const late = new FakeDiamond();
    late.prices.set(a, [1n, 0]);
    late.minedLaterSec = 3600n;
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(late, [a]));
    expect(r.filedLater).toEqual([{ asset: a, hour: HOUR + 1 }]);
    expect(describeReport(r)).toContain(`filed-next-hour=${a}@${HOUR + 1}`);
  });

  it('sends nothing to a Diamond without the #3359 floor, and says so', async () => {
    const d = new FakeDiamond();
    d.hasFloor = false;
    d.prices.set(asset(1), [1n, 0]);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)]));
    expect(d.sent).toEqual([]);
    expect(r.skipped).toMatch(/does not carry the #3359 sale floor/);
  });

  it('works no chain whose RPC serves another chain, and no chain with nothing to checkpoint', async () => {
    const d = new FakeDiamond();
    d.chainServed = 1;
    expect((await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)]))).skipped).toBe(`the RPC configured for chain ${CHAIN} serves chain 1`);
    const e = new FakeDiamond();
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(e, ['0x', '0x0000000000000000000000000000000000000000']));
    expect(r.skipped).toBe('no funded guarded Auto-lend rule, active loan or open offer with two ERC-20 legs, so nothing reads a checkpoint');
    expect(e.sent).toEqual([]);
  });

  it('a failed indexer read with nothing else to work skips the chain rather than guessing', async () => {
    const d = new FakeDiamond();
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { assets: async () => Promise.reject(new Error('D1 down')) }));
    expect(r.skipped).toMatch(/^the active loans' assets could not be read from the indexer \(/);
    const o = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { offers: async () => Promise.reject(new Error('D1 down')) }));
    expect(o.skipped).toMatch(/^the open offers could not be read from the indexer \(/);
  });
});

describe('guarded offers (#3358)', () => {
  const offer = (id: number, lend: Address, col: Address): GuardCandidate => ({ offerId: BigInt(id), lendingAsset: lend, collateralAssets: [col] });

  it('reads a guard as set only with a limit and an offer still there', () => {
    expect(isGuarded(ok({ maxMoveBps: 300, status: 4 }))).toBe(true);
    expect(isGuarded(ok({ maxMoveBps: 0, status: 0 })), 'no guard').toBe(false);
    expect(isGuarded(ok({ maxMoveBps: 300, status: 1 })), 'a row left by a gone offer').toBe(false);
    expect(isGuarded(fail)).toBeUndefined();
  });

  it('checkpoints both assets of a guarded open offer in a pair no loan uses, and not an unguarded one', async () => {
    const d = new FakeDiamond();
    const [weth, usdc, dai, wbtc, link, uni] = [1, 2, 3, 4, 5, 6].map(asset);
    for (const a of [weth, usdc, dai, wbtc, link, uni]) d.prices.set(a, [1n, 0]);
    d.guards.set(7n, [300, 4]).set(9n, [300, 1]);
    const r = await checkpointOnce(
      CHAIN,
      DIAMOND,
      deps(d, [weth, usdc], { offers: async () => [offer(7, dai, wbtc), offer(8, link, uni), offer(9, link, uni)] }),
    );
    expect(d.sent.flat().sort()).toEqual([weth, usdc, dai, wbtc].sort());
    expect(r).toMatchObject({ tracked: 4, guardedOffers: 1, guardNote: null });
    expect(describeReport(r)).toContain('tracked=4 guarded-offers=1 ');
  });

  it('sends nothing when the open offers carry no guard and no loan reads the floor', async () => {
    const d = new FakeDiamond();
    d.prices.set(asset(3), [1n, 0]).set(asset(4), [1n, 0]);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { offers: async () => [offer(7, asset(3), asset(4))] }));
    expect(d.sent).toEqual([]);
    expect(r).toMatchObject({ guardedOffers: 0, skipped: 'no active ERC-20 loan, guarded offer or funded guarded Auto-lend rule' });
  });

  it('says a guard it could not read is unknown, not absent, and keeps the failure in a skipped line', async () => {
    const d = new FakeDiamond();
    d.guards.set(7n, [300, 2]);
    d.guardReadFails.add(7n);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { offers: async () => [offer(7, asset(3), asset(4)), offer(8, asset(5), asset(6))] }));
    expect(d.sent).toEqual([]);
    expect(r).toMatchObject({ guardedOffers: 0, guardsUnread: 1 });
    expect(r.skipped).toMatch(/the guards of 1 open offer\(s\) were not read, so whether any of them needs a checkpoint is unknown this run$/);
    expect(describeReport(r)).toMatch(/ unread=guards\(the guard of 1 open offer\(s\)\)$/);

    const e = new FakeDiamond();
    e.prices.set(asset(1), [1n, 0]);
    e.guardReadFails.add(7n);
    const worked = await checkpointOnce(CHAIN, DIAMOND, deps(e, [asset(1)], { offers: async () => [offer(7, asset(3), asset(4))] }));
    expect(describeReport(worked)).toContain('guarded-offers=0 (+1 unread)');
  });

  it('a source that stalls past its cutoff leaves the other source worked', async () => {
    const d = new FakeDiamond();
    d.prices.set(asset(1), [1n, 0]);
    // The sources' cutoff is three stage reserves before the run deadline
    // (send, probe, source); this leaves it 400 ms away.
    const sendDeadline = Date.now() + 10_000 + 5_000 + 5_000 + 400;
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)], { sendDeadline, offers: () => new Promise(() => {}) }));
    expect(r.skipped).toBeUndefined();
    expect(r.recorded).toEqual([asset(1)]);
    expect(r.guardNote).toBe('the open offers could not be read from the indexer (still in flight at its cutoff)');
  });

  it('works a chain whose only readers are guarded offers', async () => {
    const d = new FakeDiamond();
    d.prices.set(asset(3), [1n, 0]).set(asset(4), [1n, 0]);
    d.guards.set(7n, [500, 2]);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { offers: async () => [offer(7, asset(3), asset(4))] }));
    expect(r.skipped).toBeUndefined();
    expect(r.recorded.sort()).toEqual([asset(3), asset(4)].sort());
  });

  it('still writes the loans\' assets on a Diamond without the guard, and says so', async () => {
    const d = new FakeDiamond();
    d.hasGuard = false;
    d.prices.set(asset(1), [1n, 0]).set(asset(3), [1n, 0]);
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)], { offers: async () => [offer(7, asset(3), asset(4))] }));
    expect(d.sent).toEqual([[asset(1)]]);
    expect(r.guardedOffers).toBeNull();
    expect(r.guardNote).toMatch(/does not answer getOfferPriceGuard [\s\S]*carries no #3358 price-move guard$/);
    expect(describeReport(r)).toContain('guarded-offers=unread (this Diamond does not answer getOfferPriceGuard');
  });

  it('a failed read of one reader leaves the other\'s assets worked and names the failure', async () => {
    const d = new FakeDiamond();
    d.prices.set(asset(1), [1n, 0]).set(asset(3), [1n, 0]).set(asset(4), [1n, 0]);
    d.guards.set(7n, [300, 2]);
    const noOffers = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(1)], { offers: async () => Promise.reject(new Error('D1 down')) }));
    expect(noOffers.recorded).toEqual([asset(1)]);
    expect(noOffers.guardNote).toMatch(/^the open offers could not be read from the indexer \(/);

    const e = new FakeDiamond();
    e.prices.set(asset(3), [1n, 0]).set(asset(4), [1n, 0]);
    e.guards.set(7n, [300, 2]);
    const noLoans = await checkpointOnce(
      CHAIN,
      DIAMOND,
      deps(e, [], { assets: async () => Promise.reject(new Error('D1 down')), offers: async () => [offer(7, asset(3), asset(4))] }),
    );
    expect(noLoans.recorded.sort()).toEqual([asset(3), asset(4)].sort());
    expect(describeReport(noLoans)).toMatch(/unread=loan assets\(the active loans' assets could not be read from the indexer/);
  });
});

/** One leg of a basket loan or offer, as the indexer records it. */
const leg = (h: ReturnType<typeof createSharedD1>, kind: 'loan' | 'offer', id: number, i: number, a: string) =>
  h.db
    .prepare(
      `INSERT INTO collateral_legs (chain_id, holder_kind, holder_id, leg_index, asset, amount, opening_cap_bps, lender_cap_bps, read_block, updated_at)
       VALUES (?, ?, ?, ?, ?, '1', 1, 1, 1, 1)`,
    )
    .run(CHAIN, kind, id, i, a);

describe('the asset list', () => {
  it('takes both legs of active loans whose two legs are ERC-20, and nothing else', async () => {
    const h = createSharedD1();
    const insert = (id: number, status: string, at: number, ct: number, lend: string, col: string, chain = CHAIN) =>
      h.db
        .prepare(
          `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal, collateral_amount,
             asset_type, collateral_asset_type, lending_asset, collateral_asset, start_block, start_at, updated_at)
           VALUES (?, ?, ?, ?, '0xl', '0xb', '1', '1', ?, ?, ?, ?, 1, 1, 1)`,
        )
        .run(chain, id, id, status, at, ct, lend, col);
    insert(1, 'active', 0, 0, asset(1), asset(2));
    insert(2, 'active', 0, 0, asset(1).toUpperCase().replace('0X', '0x'), asset(3)); // same asset, other case
    insert(3, 'repaid', 0, 0, asset(4), asset(5)); // closed
    insert(4, 'active', 0, 1, asset(6), asset(7)); // NFT collateral
    insert(5, 'active', 1, 0, asset(8), asset(9)); // NFT rental
    insert(6, 'active', 0, 0, asset(10), asset(11), 1); // another chain
    insert(7, 'active', 0, 0, '0x', asset(12)); // stub placeholder
    // #4537: a basket loan's collateral is in its legs; a closed one's is not.
    insert(8, 'active', 0, 0, asset(1), asset(1));
    insert(9, 'repaid', 0, 0, asset(1), asset(1));
    leg(h, 'loan', 8, 0, asset(20));
    leg(h, 'loan', 8, 1, asset(21));
    leg(h, 'loan', 9, 0, asset(22));
    const got = await trackedPairAssets({ DB: h.d1 } as unknown as Env, CHAIN);
    expect([...got].sort()).toEqual([asset(1), asset(2), asset(3), asset(12), asset(20), asset(21)].sort());
  });
});

describe('the open offers a guard can be on', () => {
  it('takes open, unexpired, fetched offers whose two legs are ERC-20, on this chain only', async () => {
    const h = createSharedD1();
    const insert = (id: number, status: string, at: number, ct: number, expires: number, stub = 0, chain = CHAIN) =>
      h.db
        .prepare(
          `INSERT INTO offers (chain_id, offer_id, status, creator, offer_type, lending_asset, collateral_asset,
             asset_type, collateral_asset_type, expires_at, is_stub, amount, interest_rate_bps, collateral_amount,
             duration_days, first_seen_block, first_seen_at, updated_at)
           VALUES (?, ?, ?, '0xc', 0, ?, ?, ?, ?, ?, ?, '1', 500, '1', 30, 1, 1, 1)`,
        )
        .run(chain, id, status, asset(id * 2), asset(id * 2 + 1), at, ct, expires, stub);
    const now = 1_000_000;
    insert(1, 'active', 0, 0, 0);
    insert(2, 'active', 0, 0, now + 60);
    insert(3, 'active', 0, 0, now); // expired at this second
    insert(4, 'accepted', 0, 0, 0);
    insert(5, 'cancelled', 0, 0, 0);
    insert(6, 'active', 0, 1, 0); // NFT collateral
    insert(7, 'active', 1, 0, 0); // NFT rental
    insert(8, 'active', 0, 0, 0, 1); // stub, assets not fetched yet
    insert(9, 'active', 0, 0, 0, 0, 1); // another chain
    leg(h, 'offer', 2, 0, asset(30));
    leg(h, 'offer', 2, 1, asset(31));
    const got = await openGuardCandidates({ DB: h.d1 } as unknown as Env, CHAIN, now);
    expect(got.map((o) => o.offerId).sort()).toEqual([1n, 2n]);
    expect(got.find((o) => o.offerId === 2n)?.collateralAssets.sort()).toEqual([asset(30), asset(31)]);
    expect(got.find((o) => o.offerId === 1n)).toEqual({ offerId: 1n, lendingAsset: asset(2), collateralAssets: [asset(3)] });
  });
});

describe('arming', () => {
  it('skips the whole pass while PRICE_CHECKPOINT_ENABLED is unset, without touching a chain', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const env = {
      KEEPER_ENABLED: 'true',
      KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
      RPC_BASE_SEPOLIA: 'https://rpc.invalid',
    } as unknown as Env;
    await runPriceCheckpoint(env, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 });
    expect(lines).toEqual(['[keeper] priceCheckpoint skipped: PRICE_CHECKPOINT_ENABLED unset']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('skips while the keeper itself is disarmed, even with the pass flag on', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const env = { KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`, PRICE_CHECKPOINT_ENABLED: 'true' } as unknown as Env;
    await runPriceCheckpoint(env, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[keeper\] priceCheckpoint skipped: KEEPER_ENABLED/);
  });
});


describe('Auto-lend price history', () => {
  function market() {
    const d = new FakeDiamond();
    for (const n of [1, 2, 3, 4]) d.prices.set(asset(n), [1n, 0]);
    d.funded = Array.from({ length: 85 }, (_, i) => asset(i + 10));
    d.slots.set(d.funded[82]!, [
      { slot: 0, collateralAsset: asset(2), couldFill: 1n },
      { slot: 1, collateralAsset: asset(2), couldFill: 1n },
      { slot: 2, collateralAsset: asset(3), couldFill: 0n },
      { slot: 3, collateralAsset: asset(4), couldFill: 1n },
    ]);
    d.off.add(1);
    d.off.add(3);
    return d;
  }

  it('reaches later pages, tries another slot when the first guard is off and retries only missing hours', async () => {
    const d = market();
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { visit: 12 }));
    expect(r.intentAssets).toBe(2);
    expect(new Set(r.recorded)).toEqual(new Set([asset(1), asset(2)]));
    expect(describeReport(r)).toContain('auto-lend-assets=2');
    expect((await checkpointOnce(CHAIN, DIAMOND, deps(d, []))).alreadyRecorded).toBe(2);
    expect(d.sent).toHaveLength(1);
    d.now += 3600n;
    expect((await checkpointOnce(CHAIN, DIAMOND, deps(d, []))).recorded).toHaveLength(2);
  });

  it('keeps both hourly samples through a balance shortfall while the slot has room', async () => {
    const d = market();
    const slot = d.slots.get(d.funded[82]!)![2]!;
    Object.assign(slot, { minFillAmount: 100n, livePrincipal: 0n, maxExposure: 100n, lendUntil: 0n });
    const run = () => checkpointOnce(CHAIN, DIAMOND, deps(d, []));
    expect((await run()).recorded).toContain(asset(3));
    d.now += 3600n;
    expect((await run()).recorded).toContain(asset(3));
    d.now += 3600n;
    slot.livePrincipal = 1n;
    expect((await run()).recorded).not.toContain(asset(3));
    slot.livePrincipal = 0n;
    slot.lendUntil = d.now + 86399n;
    expect((await run()).recorded).not.toContain(asset(3));
  });

  it('verifies index nominations after the last minimum drops out of the funded registry', async () => {
    const d = market();
    const owner = d.funded.splice(82, 1)[0]!;
    const slot = d.slots.get(owner)![2]!;
    Object.assign(slot, { minFillAmount: 100n, livePrincipal: 0n, maxExposure: 100n, lendUntil: 0n });
    d.slots.set(owner, [slot]);
    const run = () => checkpointOnce(CHAIN, DIAMOND, deps(d, [], {
      indexedBalances: async () => [{ owner, lendingAsset: asset(1) }],
    }));
    expect((await run()).recorded).toContain(asset(3));
    d.now += 3600n;
    expect((await run()).recorded).toContain(asset(3));
    d.now += 3600n;
    d.unlistedBalance = 0n;
    expect((await run()).recorded).toHaveLength(0);
  });

  it('preserves funded pairs through indexer and isolated slot read failures', async () => {
    const d = market();
    d.failedBalances.add(d.funded[0]!);
    const fail = async () => { throw new Error('D1 down'); };
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [], { assets: fail, offers: fail }));
    expect(r.recorded).toHaveLength(2);
    expect(r.unread.has('auto-lend')).toBe(true);
    expect(r.guardNote).toContain('indexer');
  });

  it('still checkpoints active loans on deployments without the funded registry', async () => {
    const d = market();
    d.badRegistry = true;
    const r = await checkpointOnce(CHAIN, DIAMOND, deps(d, [asset(3)]));
    expect(r.recorded).toEqual([asset(3)]);
    expect(r.unread.has('auto-lend')).toBe(true);
  });
});
