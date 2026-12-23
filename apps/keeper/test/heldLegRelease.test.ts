/**
 * #3396 — the held leg release pass: releasing each parked open-loan lender
 * payment (`releaseParkedHeldLeg`) once the payee can receive it, run against
 * a fake Diamond that applies the contract's own rules to each call.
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
  heldLegReleaseOnce,
  parkedRecords,
  parseRecordKey,
  recordKey,
  recordOpen,
  releasedEvent,
  type HeldLegQueue,
} from '../src/heldLegRelease';
import type { WorkItem } from '../src/db';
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

class MemoryQueue implements HeldLegQueue {
  cur = 0;
  items = new Map<string, number>();
  finished: string[] = [];
  private tick = 0;
  cursor = async () => this.cur;
  setCursor = async (n: number) => {
    this.cur = n;
  };
  enqueue = async (items: readonly WorkItem<Record<string, never>>[]) => {
    for (const i of items) if (!this.items.has(i.item)) this.items.set(i.item, this.tick++);
  };
  open = async (limit: number) => [...this.items].sort((a, b) => a[1] - b[1]).slice(0, limit).map(([k]) => k);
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
  logReads: [bigint, bigint][] = [];
  sent: string[] = [];
  lastLogs: ReturnType<typeof logOf>[] = [];
  dropLogs = false;

  private at(block?: bigint) {
    return block === FINAL && this.finalRecords ? this.finalRecords : this.records;
  }

  readContract = async ({ address, functionName, args = [], blockNumber }: { address: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> => {
    expect(address).toBe(DIAMOND);
    expect(functionName).toBe('getParkedHeldLeg');
    const k = recordKey(args[0] as bigint, args[1] as string);
    const amount = this.at(blockNumber).get(k);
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
    return this.parked.filter((r) => r.block >= fromBlock && r.block <= toBlock).map((r) => ({ args: { loanId: r.loanId, payer: r.payer }, blockNumber: r.block }));
  };

  private admit(functionName: string, args: readonly unknown[]): () => void {
    expect(functionName).toBe('releaseParkedHeldLeg');
    const [loanId, payer] = args as [bigint, Address];
    const k = recordKey(loanId, payer);
    if (this.paused) throw revert('EnforcedPause');
    if (this.raced.has(k)) this.records.delete(k);
    const amount = this.records.get(k);
    if (amount === undefined) throw revert('NoParkedHeldLeg', [loanId, payer]);
    if (this.refusing.has(k)) throw new ContractFunctionRevertedError({ abi: ABI, data: '0xdeadbeef', functionName });
    return () => {
      this.lastLogs = [logOf('HeldLegReleased', { loanId, payer, arrived: amount })];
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
          this.sent.push(recordKey(args[0] as bigint, args[1] as string));
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

describe('pure helpers', () => {
  it('keys a record by loan and lower-cased payer, and parses only a well-formed key', () => {
    const k = recordKey(7n, '0x00000000000000000000000000000000000000AA');
    expect(k).toBe('7:0x00000000000000000000000000000000000000aa');
    expect(parseRecordKey(k)).toEqual({ loanId: 7n, payer: '0x00000000000000000000000000000000000000aa' });
    expect(parseRecordKey('7:0xabc')).toBeNull();
    expect(parseRecordKey('x:0x00000000000000000000000000000000000000aa')).toBeNull();
  });

  it('a page of parked logs names each (loan, payer) once', () => {
    const out = parkedRecords([
      { args: { loanId: 1n, payer: '0x00000000000000000000000000000000000000AA' }, blockNumber: 5n },
      { args: { loanId: 1n, payer: '0x00000000000000000000000000000000000000aa' }, blockNumber: 6n },
      { args: { loanId: 2n, payer: P1 }, blockNumber: 7n },
      { args: { payer: P1 }, blockNumber: 8n },
    ]);
    expect(out).toEqual([
      { item: '1:0x00000000000000000000000000000000000000aa', block: 5, payload: {} },
      { item: recordKey(2n, P1), block: 7, payload: {} },
    ]);
  });

  it('reads an open record from a zero or non-zero payer, in object or tuple form', () => {
    expect(recordOpen([legOf(P1, 5n), 1n])).toBe(true);
    expect(recordOpen([legOf(ZERO), 0n])).toBe(false);
    expect(recordOpen([[P1, ASSET], 1n])).toBe(true);
    expect(recordOpen([[ZERO, ZERO], 0n])).toBe(false);
  });

  it("names what arrived from the receipt's own event, for this record only", () => {
    expect(releasedEvent(DIAMOND, 3n, P1, [logOf('HeldLegReleased', { loanId: 3n, payer: P1, arrived: 40n })])).toBe(`${recordKey(3n, P1)} arrived 40`);
    expect(releasedEvent(DIAMOND, 3n, P2, [logOf('HeldLegReleased', { loanId: 3n, payer: P1, arrived: 40n })]), 'another payer').toBeNull();
    expect(releasedEvent(DIAMOND, 4n, P1, [logOf('HeldLegReleased', { loanId: 3n, payer: P1, arrived: 40n })]), 'another loan').toBeNull();
    expect(releasedEvent(DIAMOND, 3n, P1, [logOf('HeldLegReleased', { loanId: 3n, payer: P1, arrived: 40n }, KEEPER)]), 'another contract').toBeNull();
  });
});

describe('heldLegReleaseOnce', () => {
  let d: FakeDiamond;
  let q: MemoryQueue;

  beforeEach(() => {
    d = new FakeDiamond();
    q = new MemoryQueue();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (opts: { floor?: number } = {}) =>
    heldLegReleaseOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Number.POSITIVE_INFINITY,
      visit: 0,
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
    expect(r.refused.has(`release:${recordKey(2n, P2)}`)).toBe(true);
    expect(q.items.has(recordKey(2n, P2)), 'still refused stays queued').toBe(true);
    expect(describeReport(r)).toContain('still-refused=');

    // Next run: the released record is gone at head and finalized, so it retires.
    d.refusing.clear();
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

