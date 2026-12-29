/**
 * #3396 — the parked release pass: releasing each payment a token refused (a
 * held lender payment, a past lender's share, a treasury share) once the token
 * allows it, run against a fake Diamond that applies the contract's own rules.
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
import {
  ABI,
  LOG_RANGE,
  LOG_RANGES_PER_RUN,
  MAX_RELEASES_PER_RUN,
  describeReport,
  parkedReleaseOnce,
  parkedRecords,
  parseRecordKey,
  recordKey as keyOf,
  recordSubject,
  arrivedIn,
  retryWaitSec,
  PARKED_KINDS,
  type ParkedKindName,
  type ParkedQueue,
  type RetryState,
} from '../src/parkedRelease';
import type { WorkItem } from '../src/db';
import { withholdAddresses } from '../src/decisionRecord';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const P1: Address = '0x00000000000000000000000000000000000000a1';
const P2: Address = '0x00000000000000000000000000000000000000a2';
const ASSET: Address = '0x00000000000000000000000000000000000000d1';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const HEAD = 120n;
const FINAL = 100n;

const recordKey = (loanId: bigint, payer: string): string => keyOf('held', { loanId, payer })!;

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'releaseParkedHeldLeg' });
}

function logOf(eventName: string, args: Record<string, unknown>, address: Address = DIAMOND): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

function legOf(payer: Address, amount = 0n) {
  return { payer, asset: ASSET, assetType: 0, collateralLien: false, tokenId: 0n, amount, reserveAll: false, interestGross: 0n, interestNet: 0n };
}

class MemoryQueue implements ParkedQueue {
  cur = 0;
  items = new Map<string, number>();
  retry = new Map<string, RetryState>();
  finished: string[] = [];
  private tick = 0;
  cursor = async () => this.cur;
  setCursor = async (n: number) => {
    this.cur = n;
  };
  enqueue = async (items: readonly WorkItem<RetryState>[]) => {
    for (const i of items) if (!this.items.has(i.item)) this.items.set(i.item, this.tick++);
  };
  open = async (limit: number) => [...this.items].sort((a, b) => a[1] - b[1]).slice(0, limit).map(([k]) => ({ item: k, block: 0, payload: this.retry.get(k) ?? {} }));
  wait = async (i: WorkItem<RetryState>) => {
    this.retry.set(i.item, i.payload);
  };
  touch = async (items: readonly string[]) => {
    // One time for the whole call, as the queue's own mark is: ties keep their order.
    const at = this.tick++;
    for (const i of items) this.items.set(i, at);
  };
  finish = async (items: readonly string[]) => {
    for (const i of items) {
      this.items.delete(i);
      this.finished.push(i);
    }
  };
}

class FakeDiamond {
  chainServed = CHAIN;
  /** Open records at the head: key -> amount. */
  records = new Map<string, bigint>();
  /** What the finalized block shows, when it differs from the head. */
  finalRecords: Map<string, bigint> | null = null;
  /** Records whose payee still refuses the token. */
  refusing = new Set<string>();
  /** Records another caller releases between the read and the simulation. */
  raced = new Set<string>();
  paused = false;
  parked: { block: bigint; loanId: bigint; payer: Address }[] = [];
  otherLogs: { eventName: string; args: Record<string, unknown>; blockNumber: bigint }[] = [];
  logReads: [bigint, bigint][] = [];
  sent: string[] = [];
  lastLogs: ReturnType<typeof logOf>[] = [];
  dropLogs = false;

  private at(block?: bigint) {
    return block === FINAL && this.finalRecords ? this.finalRecords : this.records;
  }

  /** The kind whose read or release is `functionName`, and the key of the record `args` name. */
  private named(functionName: string, what: 'read' | 'release', args: readonly unknown[]): { kind: ParkedKindName; k: string } {
    const kind = (Object.keys(PARKED_KINDS) as ParkedKindName[]).find((n) => PARKED_KINDS[n][what] === functionName)!;
    return { kind, k: keyOf(kind, Object.fromEntries(PARKED_KINDS[kind].key.map((name, i) => [name, args[i]])))! };
  }

  readContract = async ({ address, functionName, args = [], blockNumber }: { address: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> => {
    expect(address).toBe(DIAMOND);
    const { kind, k } = this.named(functionName, 'read', args);
    const amount = this.at(blockNumber).get(k);
    if (kind === 'seller') return amount ?? 0n;
    if (kind === 'treasury') return [amount ?? 0n, 0n];
    return [amount === undefined ? legOf(ZERO) : legOf(args[1] as Address, amount), BigInt(this.at(blockNumber).size)];
  };

  multicall = async ({ contracts, blockNumber }: { contracts: { address: Address; functionName: string; args?: readonly unknown[] }[]; blockNumber?: bigint }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract({ ...c, blockNumber }) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  getLogs = async ({ address, fromBlock, toBlock }: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
    expect(address).toBe(DIAMOND);
    this.logReads.push([fromBlock, toBlock]);
    return [...this.parked.map((r) => ({ eventName: 'HeldLegParked', args: { loanId: r.loanId, payer: r.payer }, blockNumber: r.block })), ...this.otherLogs].filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
  };

  private admit(functionName: string, args: readonly unknown[]): () => void {
    const { kind, k } = this.named(functionName, 'release', args);
    if (this.paused) throw revert('EnforcedPause');
    if (this.raced.has(k)) this.records.delete(k);
    const amount = this.records.get(k);
    if (amount === undefined) throw revert({ held: 'NoParkedHeldLeg', seller: 'NoParkedSellerShare', treasury: 'NoParkedTreasuryShare' }[kind], args);
    if (this.refusing.has(k)) throw new ContractFunctionRevertedError({ abi: ABI, data: '0xdeadbeef', functionName });
    return () => {
      const { released, arrived, key } = PARKED_KINDS[kind];
      this.lastLogs = [logOf(released, { amount, ...Object.fromEntries(key.map((n, i) => [n, args[i]])), [arrived]: amount })];
      this.records.delete(k);
    };
  }

  simulateContract = async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
    expect(address).toBe(DIAMOND);
    this.admit(functionName, args);
    return { result: 0n };
  };

  getChainId = async () => this.chainServed;
  getBlockNumber = async () => HEAD;
  getBlock = async ({ blockTag }: { blockTag?: string } = {}) => (blockTag === 'finalized' ? { number: FINAL, timestamp: 1n } : { number: HEAD, timestamp: 2n });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: this.dropLogs ? [] : this.lastLogs, blockNumber: HEAD + 1n });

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
        writeContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
          expect(address).toBe(DIAMOND);
          this.admit(functionName, args)();
          this.sent.push(this.named(functionName, 'release', args).k);
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

describe('pure helpers', () => {
  it('keys a record by its kind and lower-cased parts, and parses only a well-formed key', () => {
    const k = recordKey(7n, '0x00000000000000000000000000000000000000AA');
    expect(k).toBe('held:7:0x00000000000000000000000000000000000000aa');
    expect(parseRecordKey(k)).toEqual({ kind: 'held', args: [7n, '0x00000000000000000000000000000000000000aa'] });
    expect(parseRecordKey(`seller:7:${P1}:${P2}:${ASSET}`)).toEqual({ kind: 'seller', args: [7n, P1, P2, ASSET] });
    expect(parseRecordKey(`treasury:${P1}:${ASSET}`)).toEqual({ kind: 'treasury', args: [P1, ASSET] });
    for (const bad of ['held:7:0xabc', `held:x:${P1}`, `held:7:${P1}:${P2}`, `toString:7:${P1}`, `seller:7:${P1}`]) expect(parseRecordKey(bad), bad).toBeNull();
    expect(keyOf('seller', { loanId: 7n, seller: P1 })).toBeNull();
  });

  it('takes the arguments of each read and release from the contract, in its order', () => {
    for (const kind of Object.values(PARKED_KINDS)) {
      for (const name of [kind.read, kind.release]) {
        const fn = ABI.find((x) => x.type === 'function' && x.name === name) as { inputs: { name: string }[] };
        expect(fn.inputs.map((i) => i.name), name).toEqual([...kind.key]);
      }
      const shape = (e: AbiEvent) => [e.name, ...e.inputs.map((i) => `${i.type}${i.indexed ? ' indexed' : ''} ${i.name}`)];
      expect(shape(kind.parked)).toEqual(shape(ABI.find((x) => x.type === 'event' && x.name === kind.parked.name) as AbiEvent));
      const out = ABI.find((x) => x.type === 'event' && x.name === kind.released) as AbiEvent;
      expect(out.inputs.map((i) => i.name)).toEqual(expect.arrayContaining([...kind.key, kind.arrived]));
    }
  });

  it('waits an hour after the first refusal, twice as long each time, at most a day', () => {
    expect([1, 2, 3, 4, 5, 6, 60].map((n) => retryWaitSec(n) / 3600)).toEqual([1, 2, 4, 8, 16, 24, 24]);
  });

  it('names two payers of one loan apart, with no wallet in the name', () => {
    const a = recordSubject(recordKey(7n, P1));
    const b = recordSubject(recordKey(7n, P2));
    expect(a).toMatch(/^7#[0-9a-f]{8}$/);
    expect(a).not.toBe(b);
    expect(withholdAddresses(a, new Set())).toBe(a);
    expect(recordSubject(recordKey(7n, P1))).toBe(a);
  });

  it('a page of parked logs names each record once', () => {
    const at = (eventName: string, args: Record<string, unknown>, blockNumber: bigint) => ({ eventName, args, blockNumber });
    const out = parkedRecords([
      at('HeldLegParked', { loanId: 1n, payer: '0x00000000000000000000000000000000000000AA' }, 5n),
      at('HeldLegParked', { loanId: 1n, payer: '0x00000000000000000000000000000000000000aa' }, 6n),
      at('SellerInterestParked', { loanId: 1n, seller: P1, owner: P2, asset: ASSET, amount: 3n }, 7n),
      at('TreasuryShareParked', { owner: P1, asset: ASSET, loanId: 1n, kind: 0, amount: 3n }, 8n),
      at('TreasuryShareParked', { owner: P1, asset: ASSET, loanId: 2n, kind: 0, amount: 3n }, 9n),
      at('HeldLegParked', { payer: P1 }, 9n),
      at('Other', { loanId: 1n, payer: P1 }, 9n),
    ]);
    expect(out).toEqual([
      { item: 'held:1:0x00000000000000000000000000000000000000aa', block: 5, payload: {} },
      { item: `seller:1:${P1}:${P2}:${ASSET}`, block: 7, payload: {} },
      { item: `treasury:${P1}:${ASSET}`, block: 8, payload: {} },
    ]);
  });

  it("names what arrived from the receipt's own event, for this record only", () => {
    const log = logOf('HeldLegReleased', { loanId: 3n, payer: P1, arrived: 40n });
    expect(arrivedIn(DIAMOND, recordKey(3n, P1), [log])).toBe(40n);
    expect(arrivedIn(DIAMOND, recordKey(3n, P2), [log]), 'another payer').toBeNull();
    expect(arrivedIn(DIAMOND, recordKey(4n, P1), [log]), 'another loan').toBeNull();
    expect(arrivedIn(KEEPER, recordKey(3n, P1), [log]), 'another contract').toBeNull();
  });
});

describe('parkedReleaseOnce', () => {
  let d: FakeDiamond;
  let q: MemoryQueue;
  let now: number;

  beforeEach(() => {
    d = new FakeDiamond();
    q = new MemoryQueue();
    now = 1_000_000;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (opts: { floor?: number } = {}) =>
    parkedReleaseOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Number.POSITIVE_INFINITY,
      visit: 0,
      nowSec: now,
      queue: q,
      floor: opts.floor ?? 0,
    });

  it('releases a record the payee can receive, and leaves one the token still refuses queued', async () => {
    d.parked = [
      { block: 10n, loanId: 1n, payer: P1 },
      { block: 20n, loanId: 2n, payer: P2 },
    ];
    d.records.set(recordKey(1n, P1), 50n);
    d.records.set(recordKey(2n, P2), 70n);
    d.refusing.add(recordKey(2n, P2));

    const r = await run();
    expect(d.sent).toEqual([recordKey(1n, P1)]);
    expect(r.released).toEqual([`${recordKey(1n, P1)} arrived 50`]);
    expect(r.open).toBe(2);
    expect(r.refused.has(`held:${recordSubject(recordKey(2n, P2))}`)).toBe(true);
    expect(q.items.has(recordKey(2n, P2)), 'still refused stays queued').toBe(true);
    expect(describeReport(r)).toContain('still-refused=');

    // Next run: the released record is gone at head and finalized, so it retires.
    d.refusing.clear();
    now += 3600;
    const r2 = await run();
    expect(r2.retired).toBe(1);
    expect(q.finished).toContain(recordKey(1n, P1));
    expect(d.sent).toEqual([recordKey(1n, P1), recordKey(2n, P2)]);
  });

  it('never retires a record the finalized block still shows open', async () => {
    d.parked = [{ block: 10n, loanId: 1n, payer: P1 }];
    d.finalRecords = new Map([[recordKey(1n, P1), 50n]]);
    const r = await run();
    expect(r.open).toBe(0);
    expect(r.retired).toBe(0);
    expect(q.items.has(recordKey(1n, P1))).toBe(true);
    expect(d.sent).toEqual([]);
  });

  it('reports a record another caller released first as a race, not a refusal', async () => {
    d.parked = [{ block: 10n, loanId: 1n, payer: P1 }];
    d.records.set(recordKey(1n, P1), 50n);
    d.raced.add(recordKey(1n, P1));
    const r = await run();
    expect(r.gone).toEqual([recordKey(1n, P1)]);
    expect(r.refused.size).toBe(0);
    expect(d.sent).toEqual([]);
  });

  it('stops on a paused protocol', async () => {
    d.parked = [
      { block: 10n, loanId: 1n, payer: P1 },
      { block: 11n, loanId: 2n, payer: P2 },
    ];
    d.records.set(recordKey(1n, P1), 50n);
    d.records.set(recordKey(2n, P2), 70n);
    d.paused = true;
    const r = await run();
    expect(r.stopped).not.toBeNull();
    expect(d.sent).toEqual([]);
  });

  it('caps releases per run and defers the rest', async () => {
    for (let i = 1; i <= MAX_RELEASES_PER_RUN + 3; i++) {
      d.parked.push({ block: BigInt(i), loanId: BigInt(i), payer: P1 });
      d.records.set(recordKey(BigInt(i), P1), 1n);
    }
    const r = await run();
    expect(d.sent.length).toBe(MAX_RELEASES_PER_RUN);
    expect(r.deferred).toBe(3);
  });

  it('releases the deferred records first next run, so refused ones never hold back another', async () => {
    for (let i = 1; i <= MAX_RELEASES_PER_RUN + 1; i++) {
      const k = recordKey(BigInt(i), P1);
      d.parked.push({ block: BigInt(i), loanId: BigInt(i), payer: P1 });
      d.records.set(k, 1n);
      if (i <= MAX_RELEASES_PER_RUN) d.refusing.add(k);
    }
    expect((await run()).deferred).toBe(1);
    expect(d.sent).toEqual([]);
    await run();
    expect(d.sent).toEqual([recordKey(BigInt(MAX_RELEASES_PER_RUN + 1), P1)]);
  });

  it('releases a past lender\'s share and a treasury share the same way', async () => {
    const seller = `seller:5:${P1}:${P2}:${ASSET}`;
    const treasury = `treasury:${P2}:${ASSET}`;
    d.otherLogs = [
      { eventName: 'SellerInterestParked', args: { loanId: 5n, seller: P1, owner: P2, asset: ASSET, amount: 9n }, blockNumber: 10n },
      { eventName: 'TreasuryShareParked', args: { owner: P2, asset: ASSET, loanId: 5n, kind: 0, amount: 4n }, blockNumber: 11n },
    ];
    d.records.set(seller, 9n);
    d.records.set(treasury, 4n);
    const r = await run();
    expect(d.sent).toEqual([seller, treasury]);
    expect(r.released).toEqual([`${seller} arrived 9`, `${treasury} arrived 4`]);
    expect((await run()).retired).toBe(2);
  });

  it('waits longer after each refusal, and neither reads nor tries a record before its time', async () => {
    const k = recordKey(1n, P1);
    d.parked = [{ block: 10n, loanId: 1n, payer: P1 }];
    d.records.set(k, 50n);
    d.refusing.add(k);
    await run();
    expect(q.retry.get(k)).toEqual({ tries: 1, notBefore: now + 3600 });
    d.refusing.clear();
    now += 3599;
    const early = await run();
    expect([early.waiting, early.checked, d.sent.length]).toEqual([1, 0, 0]);
    d.refusing.add(k);
    now += 1;
    await run();
    expect(q.retry.get(k)).toEqual({ tries: 2, notBefore: now + 7200 });
    d.refusing.clear();
    now += 7200;
    await run();
    expect(d.sent).toEqual([k]);
  });

  it('a paused protocol does not lengthen a wait', async () => {
    d.parked = [{ block: 10n, loanId: 1n, payer: P1 }];
    d.records.set(recordKey(1n, P1), 50n);
    d.paused = true;
    await run();
    expect(q.retry.size).toBe(0);
  });

  it('says a landed release whose event it cannot read is landed, unread', async () => {
    d.parked = [{ block: 10n, loanId: 1n, payer: P1 }];
    d.records.set(recordKey(1n, P1), 50n);
    d.dropLogs = true;
    const r = await run();
    expect(r.landedUnread).toEqual([recordKey(1n, P1)]);
    expect(r.released).toEqual([]);
  });

  it('reads discovery in bounded ranges from the deploy floor up to the finalized block, and resumes from the cursor', async () => {
    const r = await run({ floor: 50 });
    expect(d.logReads[0]).toEqual([50n, FINAL]);
    expect(r.discovery).toEqual({ from: 50, to: Number(FINAL), queued: 0, caughtUp: true });
    expect(q.cur).toBe(Number(FINAL) + 1);
    d.logReads = [];
    await run({ floor: 50 });
    expect(d.logReads).toEqual([]);
    expect(LOG_RANGE * BigInt(LOG_RANGES_PER_RUN)).toBeGreaterThan(0n);
  });

  it('works nothing when the RPC serves another chain', async () => {
    d.chainServed = 1;
    const r = await run();
    expect(r.skipped).toContain('serves chain 1');
    expect(d.sent).toEqual([]);
  });

  it('drops a malformed queue item', async () => {
    await q.enqueue([{ item: 'garbage', block: 1, payload: {} }]);
    await run();
    expect(q.finished).toContain('garbage');
  });
});
