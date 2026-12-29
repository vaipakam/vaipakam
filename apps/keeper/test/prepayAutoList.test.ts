/**
 * #2984 — the grace NFT sale pass: `autoListAtFloorOnGrace` for NFT-collateral
 * loans in their grace window (#3334), run against a fake Diamond that applies the
 * contract's own admission rules to each call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { SEND_RESERVE_MS, STAGE_RESERVE_MS } from '../src/runWindow';
import { ABI, LOANS_PER_RUN, MAX_ATTEMPTS_PER_RUN, autoListOnce, describeReport, notApplicable, saleEvents } from '../src/prepayAutoList';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const NOW = 1_000_000n;
const ZERO_HASH = `0x${'0'.repeat(64)}` as Hex;

/** The arguments of the refusals the fake raises by name. */
const ARGS: Record<string, readonly unknown[]> = {
  NftSaleOrderCurrent: [1n],
  RouteConflict: [1n, 1, 2],
  SiblingParallelSaleListingLive: [1n, 1n],
};

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

const common = { lister: KEEPER, conduit: DIAMOND, executor: DIAMOND, mode: 0, feeLegs: [] };
const posted = (loanId: bigint, askPrice: bigint) =>
  logOf('PrepayListingPosted', { ...common, loanId, orderHash: ZERO_HASH, askPrice, conduitKey: ZERO_HASH, salt: 0n, endAskPrice: askPrice, auctionEndTime: 0n });
const updated = (loanId: bigint, newAskPrice: bigint) =>
  logOf('PrepayListingUpdated', {
    ...common,
    loanId,
    oldOrderHash: ZERO_HASH,
    newOrderHash: ZERO_HASH,
    newAskPrice,
    newConduitKey: ZERO_HASH,
    newSalt: 0n,
    newEndAskPrice: newAskPrice,
    newAuctionEndTime: 0n,
  });

const started = (loanId: bigint, startPrice: bigint, endPrice: bigint) =>
  logOf('NftSaleStarted', { loanId, by: KEEPER, payAsset: DIAMOND, startPrice, endPrice, slowFrom: endPrice, saleFor: 3000, halvings: 10 });
const notPosted = (loanId: bigint, errorName: string) =>
  logOf('NftSaleOrderNotPosted', { loanId, reason: encodeErrorResult({ abi: ABI, errorName, args: ARGS[errorName] ?? [] } as never).slice(0, 10) });

interface Loan {
  status: number;
  assetType: number;
  collateralAssetType: number;
  allowsPrepayListing: boolean;
  maturity: bigint;
  graceEnd: bigint;
  optedOut: boolean;
  /** Whether its sale runs, what the NFT costs now, and where that ends. */
  started: boolean;
  price: bigint;
  end: bigint;
  /** What the listed order asks, or null with none up. */
  ask: bigint | null;
  /** Another sale of the same collateral is live. */
  busy: boolean;
}

const inGraceLoan = (over: Partial<Loan> = {}): Loan => ({
  status: 0,
  assetType: 0,
  collateralAssetType: 1,
  allowsPrepayListing: true,
  maturity: NOW - 60n,
  graceEnd: NOW + 3600n,
  optedOut: false,
  started: false,
  price: 9000n,
  end: 1000n,
  ask: null,
  busy: false,
  ...over,
});

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  paused = false;
  saleOn = true;
  enabled = true;
  bufferBps = 500n;
  loans = new Map<bigint, Loan>();
  sent: bigint[] = [];
  lastLogs: ReturnType<typeof logOf>[] = [];
  /** A read that fails, by function name. */
  failing = new Set<string>();

  readContract = async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    if (this.failing.has(functionName)) throw new Error(`${functionName} unavailable`);
    const a = args as readonly any[];
    switch (functionName) {
      case 'nftSaleEnabled':
        return this.saleOn;
      case 'nftSale':
        return { started: this.loans.get(a[0])!.started };
      case 'getPrepayListingEnabled':
        return this.enabled;
      case 'getPrepayListingBufferBps':
        return this.bufferBps;
      case 'getActiveLoansCount':
        return BigInt([...this.loans.values()].filter((l) => l.status === 0).length);
      case 'getActiveLoansPaginated': {
        const ids = [...this.loans].filter(([, l]) => l.status === 0).map(([id]) => id);
        return ids.slice(Number(a[0]), Number(a[0]) + Number(a[1]));
      }
      case 'getLoanDeadlines': {
        const l = this.loans.get(a[0])!;
        return [l.maturity, 0n, l.maturity, l.graceEnd];
      }
      case 'getLoanDetails': {
        const l = this.loans.get(a[0])!;
        return { status: l.status, assetType: l.assetType, collateralAssetType: l.collateralAssetType, allowsPrepayListing: l.allowsPrepayListing };
      }
      case 'getPrepayListingAutoListOptedOut':
        return this.loans.get(a[0])!.optedOut;
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  /** How many more aggregate reads of a function come back this run, as a
   *  cutoff that ends a stage partway would leave it; unlimited when absent. */
  aggregateBudget = new Map<string, number>();

  multicall = async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) => {
    const fn = contracts[0]?.functionName ?? '';
    const left = this.aggregateBudget.get(fn);
    if (left !== undefined) {
      if (left <= 0) return contracts.map(() => ({ status: 'failure' as const, error: new Error('cut') }));
      this.aggregateBudget.set(fn, left - 1);
    }
    return this.aggregate(contracts);
  };

  private aggregate = async (contracts: { functionName: string; args?: readonly unknown[] }[]) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract(c) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  /** The contract's order of checks, in the parts the pass can meet. */
  private admit(loanId: bigint): () => void {
    if (this.paused) throw revert('EnforcedPause');
    const l = this.loans.get(loanId)!;
    if (!this.saleOn) throw revert('NftSaleOff');
    if (l.status !== 0) throw revert('PrepayLoanNotActive', [loanId, l.status]);
    if (l.optedOut) throw revert('AutoListBorrowerOptedOut', [loanId]);
    if (this.now < l.maturity) throw revert('GraceNotStarted', [loanId, this.now, l.maturity]);
    if (this.now >= l.graceEnd) throw revert('GraceExpired', [loanId, this.now, l.graceEnd]);
    const why = !this.enabled ? 'PrepayListingDisabled' : l.busy ? 'RouteConflict' : l.ask === l.price ? 'NftSaleOrderCurrent' : null;
    // Only a start goes on without its order.
    if (l.started && why !== null) throw revert(why, ARGS[why] ?? []);
    return () => {
      const order = why !== null ? notPosted(loanId, why) : l.ask === null ? posted(loanId, l.price) : updated(loanId, l.price);
      this.lastLogs = [...(l.started ? [] : [started(loanId, l.price, l.end)]), order];
      l.started = true;
      if (why === null) l.ask = l.price;
    };
  }

  simulateContract = async ({ args }: { args: readonly unknown[] }) => {
    this.admit(args[0] as bigint);
    return { result: undefined };
  };

  getChainId = async () => this.chainServed;
  getBlockNumber = async () => 120n;
  getBlock = async () => ({ number: 120n, timestamp: this.now });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: this.lastLogs, blockNumber: 121n });

  client(): PublicClient {
    return this as unknown as PublicClient;
  }

  ctx(keeper: Address = KEEPER): KeeperContext {
    return {
      client: this.client(),
      diamond: DIAMOND,
      chainId: CHAIN,
      notAfterMs: Number.POSITIVE_INFINITY,
      wallet: {
        account: { address: keeper },
        writeContract: async ({ args }: { args: readonly unknown[] }) => {
          this.admit(args[0] as bigint)();
          this.sent.push(args[0] as bigint);
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

describe('notApplicable', () => {
  it('rules out what the contract refuses for the whole grace window, and nothing else', () => {
    const base = { status: 0, assetType: 0, collateralAssetType: 1, allowsPrepayListing: true };
    expect(notApplicable(base, false)).toBeNull();
    expect(notApplicable({ ...base, collateralAssetType: 2 }, false), 'an ERC-1155 is an NFT').toBeNull();
    expect(notApplicable({ ...base, status: 1 }, false)).toBe('no longer active');
    expect(notApplicable({ ...base, allowsPrepayListing: false }, false)).toBe('its terms do not allow a prepay listing');
    expect(notApplicable({ ...base, collateralAssetType: 0 }, false)).toBe('its collateral is not an NFT');
    expect(notApplicable({ ...base, assetType: 1 }, false)).toBe('its principal is not an ERC-20');
    expect(notApplicable(base, true)).toBe('the borrower opted out of the sale');
  });
});

describe('saleEvents', () => {
  const none = { started: null, order: null, noOrder: null };
  it('reads what a call did from the Diamond\'s own events for this loan only', () => {
    expect(saleEvents(DIAMOND, 1n, [started(1n, 900n, 100n), posted(1n, 900n)])).toEqual({ started: { from: 900n, to: 100n }, order: { kind: 'posted', ask: 900n }, noOrder: null });
    expect(saleEvents(DIAMOND, 1n, [updated(1n, 800n)])).toEqual({ ...none, order: { kind: 'renewed', ask: 800n } });
    expect(saleEvents(DIAMOND, 1n, [started(1n, 900n, 100n), notPosted(1n, 'ExecutorNotSet')])).toEqual({ ...none, started: { from: 900n, to: 100n }, noOrder: 'ExecutorNotSet' });
    expect(saleEvents(DIAMOND, 1n, [posted(2n, 900n)]), 'another loan').toEqual(none);
    expect(saleEvents(DIAMOND, 1n, [{ ...posted(1n, 900n), address: KEEPER }]), 'another contract').toEqual(none);
  });
});

describe('a run', () => {
  let d: FakeDiamond;

  beforeEach(() => {
    d = new FakeDiamond();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (opts: { keeper?: Address; visit?: number; sendDeadline?: number } = {}) =>
    autoListOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(opts.keeper),
      sendDeadline: opts.sendDeadline ?? Number.POSITIVE_INFINITY,
      visit: opts.visit ?? 0,
    });

  it('starts the sale of an in-grace NFT, renews the order of a running one, and leaves a current one alone', async () => {
    d.loans.set(1n, inGraceLoan());
    d.loans.set(2n, inGraceLoan({ started: true, price: 1200n, ask: 5000n }));
    d.loans.set(3n, inGraceLoan({ started: true, price: 1200n, ask: 1200n }));
    const r = await run();
    expect(d.sent).toEqual([1n, 2n]);
    expect(r.started).toEqual([{ loanId: 1n, from: 9000n, to: 1000n }]);
    expect(r.posted).toEqual([{ loanId: 1n, ask: 9000n }]);
    expect(r.renewed).toEqual([{ loanId: 2n, ask: 1200n }]);
    expect(r.current, 'nothing to renew is no refusal').toEqual([3n]);
    expect(r.declined).toEqual([]);
    expect(r.refused.size).toBe(0);
    expect(r.inGrace).toBe(3);
    expect(describeReport(r)).toContain('started=1@9000->1000 orders-posted=1@9000 orders-renewed=2@1200 current=3');
  });

  it('says why a started sale has no marketplace order, and asks for the order again', async () => {
    d.loans.set(1n, inGraceLoan({ busy: true }));
    const r = await run();
    expect(r.started).toHaveLength(1);
    expect(r.withoutOrder).toEqual(['loan 1: RouteConflict']);
    expect((await run()).declined).toEqual(['loan 1: another sale of the same collateral is already live']);
    d.loans.get(1n)!.busy = false;
    expect((await run()).posted).toEqual([{ loanId: 1n, ask: 9000n }]);
  });

  it('starts sales where marketplace listings are off, and leaves a running one alone', async () => {
    d.enabled = false;
    d.loans.set(1n, inGraceLoan());
    d.loans.set(2n, inGraceLoan({ started: true }));
    const r = await run();
    expect(d.sent).toEqual([1n]);
    expect(r.withoutOrder).toEqual(['loan 1: PrepayListingDisabled']);
    expect(r.current).toEqual([2n]);
    const again = await run();
    expect(d.sent).toEqual([1n]);
    expect(again.refused.size).toBe(0);
  });

  it('leaves loans before maturity and past grace alone, without a simulation', async () => {
    d.loans.set(1n, inGraceLoan({ maturity: NOW + 10n, graceEnd: NOW + 3610n }));
    d.loans.set(2n, inGraceLoan({ maturity: NOW - 3700n, graceEnd: NOW - 100n }));
    d.loans.set(3n, inGraceLoan({ maturity: NOW, graceEnd: NOW + 3600n }));
    const simulate = vi.spyOn(d, 'simulateContract');
    const r = await run();
    expect(r.inGrace, 'maturity is the first second of grace').toBe(1);
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(d.sent).toEqual([3n]);
  });

  it('names in-grace loans the call cannot apply to, and sends nothing for them', async () => {
    d.loans.set(1n, inGraceLoan({ collateralAssetType: 0 }));
    d.loans.set(2n, inGraceLoan({ optedOut: true }));
    d.loans.set(3n, inGraceLoan({ allowsPrepayListing: false }));
    const r = await run();
    expect(d.sent).toEqual([]);
    expect(r.notApplicable).toEqual([
      'loan 1: its collateral is not an NFT',
      'loan 2: the borrower opted out of the sale',
      'loan 3: its terms do not allow a prepay listing',
    ]);
  });

  it('names the contract\'s loan refusals and keeps going; they are not the run\'s refusals', async () => {
    d.loans.set(1n, inGraceLoan({ started: true, busy: true }));
    d.loans.set(2n, inGraceLoan());
    d.loans.set(3n, inGraceLoan({ started: true, ask: 9000n }));
    vi.spyOn(d, 'simulateContract').mockRejectedValueOnce(revert('SiblingParallelSaleListingLive', ARGS.SiblingParallelSaleListingLive));
    const r = await run();
    expect(d.sent).toEqual([2n]);
    expect(r.declined).toEqual(['loan 1: another sale of the same collateral is already live']);
    expect(r.current).toEqual([3n]);
    expect(r.refused.size).toBe(0);
    expect(r.stopped).toBeNull();
  });

  it('records a deployment refusal as the run\'s, for an operator', async () => {
    d.loans.set(1n, inGraceLoan());
    vi.spyOn(d, 'simulateContract').mockRejectedValue(revert('ExecutorNotSet'));
    const r = await run();
    expect(d.sent).toEqual([]);
    expect(r.declined).toEqual([]);
    expect(r.refused.size).toBe(1);
    expect(describeReport(r)).toContain('ExecutorNotSet');
  });

  it('stops the chain\'s run on a pause', async () => {
    d.loans.set(1n, inGraceLoan());
    d.loans.set(2n, inGraceLoan());
    d.paused = true;
    const simulate = vi.spyOn(d, 'simulateContract');
    const r = await run();
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(r.stopped).not.toBeNull();
  });

  it('takes at most MAX_ATTEMPTS_PER_RUN loans a run, and successive runs take the rest', async () => {
    const n = MAX_ATTEMPTS_PER_RUN + 3;
    for (let i = 1; i <= n; i += 1) d.loans.set(BigInt(i), inGraceLoan());
    const first = await run({ visit: 0 });
    expect(d.sent).toHaveLength(MAX_ATTEMPTS_PER_RUN);
    expect(first.deferred).toBe(3);
    await run({ visit: 1 });
    expect(new Set(d.sent).size, 'every loan listed across the two runs').toBe(n);
  });

  it('rotates a window\'s candidates by visits to that window, so a multi-window book reaches every one', async () => {
    // Two windows. Window 0 holds 2 × MAX_ATTEMPTS_PER_RUN loans in grace;
    // window 1 holds only loans before maturity. Window 0 is visited on
    // visits 0 and 2. Rotating by the global visit would take the same batch
    // on both (offset 0 and 2 × width ≡ 0), and the second half never.
    const n = MAX_ATTEMPTS_PER_RUN * 2;
    for (let i = 1; i <= LOANS_PER_RUN * 2; i += 1) {
      d.loans.set(BigInt(i), i <= n ? inGraceLoan() : inGraceLoan({ maturity: NOW + 60n }));
    }
    const first = await run({ visit: 0 });
    expect(first.window).toEqual({ index: 0, count: 2, total: LOANS_PER_RUN * 2, round: 0 });
    expect(d.sent).toHaveLength(MAX_ATTEMPTS_PER_RUN);
    const other = await run({ visit: 1 });
    expect(other.window?.index).toBe(1);
    expect(other.inGrace).toBe(0);
    const again = await run({ visit: 2 });
    expect(again.window).toEqual({ index: 0, count: 2, total: LOANS_PER_RUN * 2, round: 1 });
    expect(new Set(d.sent).size, 'every in-grace loan of window 0 across its two visits').toBe(n);
  });

  it('starts each visit\'s reads at a moving point, so a stage cut short never starves the same tail', async () => {
    // 101 loans; only the last is in grace. Each visit reads one chunk of
    // deadlines before its cutoff. A fixed order would read loans 1–100 on
    // every visit and never see loan 101.
    for (let i = 1; i <= 101; i += 1) d.loans.set(BigInt(i), i === 101 ? inGraceLoan() : inGraceLoan({ maturity: NOW + 60n }));
    for (let visit = 0; visit < 6 && d.sent.length === 0; visit += 1) {
      d.aggregateBudget.set('getLoanDeadlines', 1);
      // eslint-disable-next-line no-await-in-loop
      await run({ visit });
    }
    expect(d.sent).toEqual([101n]);
  });

  it('stops its reads early enough to leave the sends their reserve', async () => {
    d.loans.set(1n, inGraceLoan());
    // Inside the send reserve plus the two stage reserves: the scan must not
    // start, so no read eats the time the send needs.
    const r = await run({ sendDeadline: Date.now() + SEND_RESERVE_MS + 2 * STAGE_RESERVE_MS - 1_000 });
    expect(d.sent).toEqual([]);
    expect(r.unread.get('run')).toContain('run deadline');
    // With the reserves clear, the same loan is listed.
    await run({ sendDeadline: Date.now() + SEND_RESERVE_MS + 2 * STAGE_RESERVE_MS + 60_000 });
    expect(d.sent).toEqual([1n]);
  });

  it('says why no sale can start when the sale is off or no buffer is set', async () => {
    d.loans.set(1n, inGraceLoan());
    d.saleOn = false;
    expect((await run()).skipped).toContain('switched off');
    d.saleOn = true;
    d.bufferBps = 0n;
    expect((await run()).skipped).toContain('buffer is not configured');
    expect(d.sent).toEqual([]);
  });

  it('works a chain only when the RPC answers for it', async () => {
    d.loans.set(1n, inGraceLoan());
    d.chainServed = 1;
    const r = await run();
    expect(r.skipped).toContain('serves chain 1');
    expect(d.sent).toEqual([]);
  });

  it('states a loan whose record it could not read, and still lists the rest', async () => {
    d.loans.set(1n, inGraceLoan());
    d.failing.add('getPrepayListingAutoListOptedOut');
    const r = await run();
    expect(d.sent).toEqual([]);
    expect(describeReport(r)).toContain('unread=autoList:1(its loan record or opt-out flag)');
  });
});
