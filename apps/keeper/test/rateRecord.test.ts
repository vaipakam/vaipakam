/**
 * #3683 / #3437 — the rate record step of the price checkpoint, run against a
 * fake Diamond and price guard: discovery from the guard's own binding logs,
 * the due rule, the send, and the outcome read from the receipt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, type Address, type Hex, type PublicClient } from 'viem';
import {
  alertDistrusted,
  cursorItem,
  describeReport,
  distrustEntries,
  GUARD_ABI,
  MAX_SENDS_PER_RUN,
  parseItem,
  recordOutcome,
  recordRatesOnce,
  RECORD_AFTER_SEC,
  registeredBindings,
  type BindingQueue,
} from '../src/rateRecord';
import { memoryScanCursors } from '../src/scanCursors';
import type { KeeperContext } from '../src/keeper';
import type { WorkItem } from '../src/db';
import type { Env } from '../src/env';
import { createKeeperD1 } from './helpers/schemas';
import { armHeldFence } from './helpers/epochFence';
import { disarmEpochFence } from '../src/epochFence';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000d1';
const GUARD: Address = '0x00000000000000000000000000000000000000a9';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const TOKEN_A: Address = '0x000000000000000000000000000000000000000a';
const TOKEN_B: Address = '0x000000000000000000000000000000000000000b';
const HASH_1: Hex = `0x${'11'.repeat(32)}`;
const HASH_2: Hex = `0x${'22'.repeat(32)}`;
const NOW = 10_000_000;
/** Hashes that differ at their start, which is what a label shows. */
const hashOf = (i: number): Hex => `0x${(i + 1).toString(16).padStart(8, '0')}${'0'.repeat(56)}`;

function eventLog(name: 'RateRecorded' | 'RateDistrusted' | 'RateObserved', token: Address, hash: Hex, observedSince = 1) {
  const topics = encodeEventTopics({ abi: GUARD_ABI, eventName: name, args: { token, hash } as never }) as Hex[];
  const n = name === 'RateObserved' ? 3 : 2;
  const data = encodeAbiParameters(Array.from({ length: n }, () => ({ type: 'uint256' })), Array.from({ length: n }, (_, i) => (i === 2 ? BigInt(observedSince) : 1n)));
  return { address: GUARD, data, topics };
}

class Fake {
  guard: Address = GUARD;
  finalized = 120n;
  /** RateBindingRegistered logs, by block. */
  registered: { block: bigint; token: Address; hash: Hex }[] = [];
  /** `<token>:<hash>` → last record time (0 = never). */
  at = new Map<string, number>();
  /** `<token>:<hash>` → when its observation began. */
  observedSince = new Map<string, number>();
  /** Bindings whose record the guard refuses. */
  refuses = new Set<string>();
  /** What each recordRate emits. */
  outcome: 'RateRecorded' | 'RateDistrusted' | 'RateObserved' = 'RateRecorded';
  /** The observation start a landed `RateObserved` carries, when the call restarted it. */
  restartedAt: number | null = null;
  /** The time of the block a record lands in, or null when it can't be read. */
  landedAt: number | null = NOW + 40;
  sent: { token: Address; hash: Hex }[] = [];
  getLogsCalls: { from: bigint; to: bigint }[] = [];
  last: { token: Address; hash: Hex } | null = null;

  readContract = async ({ functionName }: { functionName: string }) => {
    if (functionName === 'getPriceGuard') return this.guard;
    if (functionName === 'rateObservation') return 86_400n;
    throw new Error(`unexpected read ${functionName}`);
  };
  getBlock = async (a?: { blockTag?: string; blockNumber?: bigint }) => {
    if (a?.blockNumber !== undefined) {
      expect(a.blockNumber).toBe(131n);
      if (this.landedAt === null) throw new Error('no answer');
      return { number: 131n, timestamp: BigInt(this.landedAt) };
    }
    return this.head(a);
  };
  private head = (a?: { blockTag?: string }) =>
    a?.blockTag === 'finalized' ? { number: this.finalized, timestamp: BigInt(NOW) } : { number: 130n, timestamp: BigInt(NOW) };
  getBlockNumber = async () => 130n;
  getTransactionCount = async () => 3;
  getLogs = async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
    this.getLogsCalls.push({ from: fromBlock, to: toBlock });
    return this.registered
      .filter((r) => r.block >= fromBlock && r.block <= toBlock)
      .map((r) => ({ args: { token: r.token, hash: r.hash }, blockNumber: r.block }));
  };
  multicall = async ({ contracts }: { contracts: { functionName: string; args: [Address, Hex] }[] }) =>
    contracts.map((c) => {
      const at = this.at.get(`${c.args[0].toLowerCase()}:${c.args[1].toLowerCase()}`);
      return at === undefined ? { status: 'failure', error: new Error('no state') } : { status: 'success', result: { at: BigInt(at), observedSince: BigInt(this.observedSince.get(`${c.args[0].toLowerCase()}:${c.args[1].toLowerCase()}`) ?? 0) } };
    });
  simulateContract = async ({ functionName, address, args }: { functionName: string; address: Address; args: [Address, Hex] }) => {
    expect(functionName).toBe('recordRate');
    expect(address.toLowerCase()).toBe(this.guard.toLowerCase());
    if (this.refuses.has(`${args[0].toLowerCase()}:${args[1].toLowerCase()}`)) {
      throw new ContractFunctionRevertedError({ abi: GUARD_ABI, data: encodeErrorResult({ abi: GUARD_ABI, errorName: 'UnknownRateBinding', args }), functionName });
    }
    this.last = { token: args[0], hash: args[1] };
    return { result: undefined };
  };
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({
    transactionHash: hash,
    status: 'success',
    blockNumber: 131n,
    logs: [eventLog(this.outcome, this.last!.token, this.last!.hash, this.restartedAt ?? this.observedSince.get(`${this.last!.token.toLowerCase()}:${this.last!.hash.toLowerCase()}`) ?? 1)],
  });

  client(): PublicClient {
    return this as unknown as PublicClient;
  }
  ctx(): KeeperContext {
    return {
      client: this.client(),
      diamond: DIAMOND,
      chainId: CHAIN,
      notAfterMs: Date.now() + 120_000,
      wallet: {
        account: { address: KEEPER },
        writeContract: async ({ args }: { args: [Address, Hex] }) => {
          this.sent.push({ token: args[0], hash: args[1] });
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

function memoryQueue(): BindingQueue & { items: Map<string, number>; touched: string[][] } {
  const items = new Map<string, number>();
  const touched: string[][] = [];
  return {
    items,
    touched,
    async enqueue(list: readonly WorkItem<Record<string, never>>[]) {
      for (const w of list) if (!items.has(w.item)) items.set(w.item, w.block);
    },
    async open(limit: number) {
      return [...items.keys()].slice(0, limit);
    },
    async touch(list: readonly string[]) {
      touched.push([...list]);
      // To the back of the rotation, as the queue's checked mark does.
      for (const i of list) {
        const b = items.get(i)!;
        items.delete(i);
        items.set(i, b);
      }
    },
  };
}

const key = (token: Address, hash: Hex) => `${token.toLowerCase()}:${hash.toLowerCase()}`;

describe('the rate record step', () => {
  let f: Fake;
  let queue: ReturnType<typeof memoryQueue>;
  let cursors: ReturnType<typeof memoryScanCursors>;

  beforeEach(() => {
    f = new Fake();
    queue = memoryQueue();
    cursors = memoryScanCursors();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (sendDeadline = Date.now() + 120_000, floor = 100) =>
    recordRatesOnce(CHAIN, DIAMOND, {
      client: f.client(),
      readClient: f.client(),
      context: () => f.ctx(),
      sendDeadline,
      queue,
      cursors,
      floor,
      visit: 0,
    });

  it('finds bindings from the guard logs, queues them before the cursor moves, and records the due ones', async () => {
    f.registered = [
      { block: 105n, token: TOKEN_A, hash: HASH_1 },
      { block: 110n, token: TOKEN_A, hash: HASH_2 },
      { block: 112n, token: TOKEN_B, hash: HASH_1 },
    ];
    f.at.set(key(TOKEN_A, HASH_1), NOW - RECORD_AFTER_SEC); // due
    f.at.set(key(TOKEN_A, HASH_2), NOW - 60); // recorded a minute ago
    f.at.set(key(TOKEN_B, HASH_1), 0); // never recorded
    const r = await run();
    expect(r.discovery).toEqual({ from: 100, to: 120, queued: 3, caughtUp: true });
    expect(cursors.rows.get(cursorItem(GUARD))).toBe('121');
    expect(r.queued).toBe(3);
    expect(r.notDue).toBe(1);
    expect(r.unknown).toEqual([`${TOKEN_B.toLowerCase()}:${HASH_1.slice(0, 10)}`]);
    expect(f.sent).toEqual([{ token: TOKEN_A.toLowerCase(), hash: HASH_1 }]);
    expect(r.recorded).toEqual([`${TOKEN_A.toLowerCase()}:${HASH_1.slice(0, 10)}`]);
    expect(queue.touched).toHaveLength(1);
    expect(describeReport(r)).toMatch(/recorded=0x0+a:0x11111111 .*never-recorded=/);
  });

  it('reads on from its cursor, not from the floor, on the next run', async () => {
    await run();
    f.finalized = 140n;
    f.getLogsCalls = [];
    const r = await run();
    expect(f.getLogsCalls).toEqual([{ from: 121n, to: 140n }]);
    expect(r.discovery).toMatchObject({ from: 121, to: 140 });
  });

  it('keeps a cursor per guard, so a replacement guard is read from the floor', async () => {
    await cursors.put(cursorItem(GUARD), '500');
    f.guard = '0x00000000000000000000000000000000000000b7';
    const r = await run();
    expect(r.discovery).toMatchObject({ from: 100, to: 120 });
  });

  it('works only the bindings of the current guard', async () => {
    await queue.enqueue([{ item: `0x${'cd'.repeat(20)}:${TOKEN_A.toLowerCase()}:${HASH_1}`, block: 1, payload: {} }]);
    const r = await run();
    expect(r.queued).toBe(0);
    expect(f.sent).toEqual([]);
  });

  it('names a distrusted rate and one under observation from the receipt', async () => {
    f.registered = [{ block: 105n, token: TOKEN_A, hash: HASH_1 }];
    f.at.set(key(TOKEN_A, HASH_1), 1);
    f.outcome = 'RateDistrusted';
    expect((await run()).distrusted).toHaveLength(1);
    f.outcome = 'RateObserved';
    expect((await run()).observed).toHaveLength(1);
  });

  it('sends at most its per-run cap and counts the rest as deferred', async () => {
    const extra = MAX_SENDS_PER_RUN + 2;
    for (let i = 0; i < extra; i++) {
      const hash = hashOf(i);
      f.registered.push({ block: 105n, token: TOKEN_A, hash });
      f.at.set(key(TOKEN_A, hash), 1);
    }
    const r = await run();
    expect(f.sent).toHaveLength(MAX_SENDS_PER_RUN);
    expect(r.deferred).toBe(2);
  });

  it('works the deferred bindings first next run, so refused ones never hold back another', async () => {
    const extra = MAX_SENDS_PER_RUN + 2;
    for (let i = 0; i < extra; i++) {
      const hash = hashOf(i);
      f.registered.push({ block: 105n, token: TOKEN_A, hash });
      f.at.set(key(TOKEN_A, hash), 1);
      if (i < MAX_SENDS_PER_RUN) f.refuses.add(key(TOKEN_A, hash));
    }
    const first = await run();
    expect(f.sent).toHaveLength(0);
    expect(first.refused.size).toBe(MAX_SENDS_PER_RUN);
    await run();
    expect(f.sent.map((s) => s.hash)).toEqual([hashOf(MAX_SENDS_PER_RUN), hashOf(MAX_SENDS_PER_RUN + 1)]);
  });

  it('says in the same run that a rate became distrusted, and until when it is observed', async () => {
    f.registered = [{ block: 105n, token: TOKEN_A, hash: HASH_1 }];
    f.at.set(key(TOKEN_A, HASH_1), 1);
    f.outcome = 'RateDistrusted';
    const fell = await run();
    expect(fell.trusted).toEqual([]);
    expect(distrustEntries(fell)).toHaveLength(1);

    f.observedSince.set(key(TOKEN_A, HASH_1), NOW - 3600);
    f.outcome = 'RateObserved';
    const [e] = distrustEntries(await run());
    expect(e!.key).toBe(distrustEntries(fell)[0]!.key);
    expect(e!.detail).toContain(`since ${new Date((NOW - 3600) * 1000).toISOString()}`);
    expect(e!.detail).toContain(`from ${new Date((NOW - 3600 + 86_400) * 1000).toISOString()} at the earliest`);

    f.observedSince.clear();
    f.outcome = 'RateRecorded';
    const back = await run();
    expect(distrustEntries(back)).toEqual([]);
    expect(back.trusted).toEqual([{ token: TOKEN_A.toLowerCase(), hash: HASH_1 }]);
  });

  it('dates an observation from what the landed call did, not from the read before it', async () => {
    f.registered = [{ block: 105n, token: TOKEN_A, hash: HASH_1 }];
    f.at.set(key(TOKEN_A, HASH_1), 1);
    const iso = (sec: number) => new Date(sec * 1000).toISOString();

    // A fall begins it at the block the call landed in.
    f.outcome = 'RateDistrusted';
    expect(distrustEntries(await run())[0]!.detail).toContain(`since ${iso(NOW + 40)}; it can be confirmed from ${iso(NOW + 40 + 86_400)}`);

    // A reading that breaks the rule restarts it: the old start is gone.
    f.observedSince.set(key(TOKEN_A, HASH_1), NOW - 86_000);
    f.outcome = 'RateObserved';
    f.restartedAt = NOW + 40;
    const entries = distrustEntries(await run());
    expect(entries).toHaveLength(1);
    expect(entries[0]!.detail).toContain(`since ${iso(NOW + 40)}; it can be confirmed from ${iso(NOW + 40 + 86_400)}`);
    expect(entries[0]!.detail).not.toContain(iso(NOW - 86_000));
  });

  it('says the start is not known when the landed block cannot be read, and names no time', async () => {
    f.registered = [{ block: 105n, token: TOKEN_A, hash: HASH_1 }];
    f.at.set(key(TOKEN_A, HASH_1), 1);
    f.outcome = 'RateDistrusted';
    f.landedAt = null;
    const [e] = distrustEntries(await run());
    expect(e!.detail).toContain('could not be read');
    expect(e!.detail).toContain('24 hours after that at the earliest');
    expect(e!.detail).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('still works the queued bindings when the log read outlasts its cutoff', async () => {
    await queue.enqueue([{ item: `${GUARD.toLowerCase()}:${TOKEN_A.toLowerCase()}:${HASH_1}`, block: 1, payload: {} }]);
    f.at.set(key(TOKEN_A, HASH_1), 1);
    f.registered = [{ block: 105n, token: TOKEN_B, hash: HASH_2 }];
    f.getLogs = () => new Promise(() => {});
    // The discovery cutoff is 20 s before the deadline: 50 ms from now.
    const r = await run(Date.now() + 20_050);
    expect(r.discovery).toBeNull();
    expect(r.unread.get('discovery')).toContain('in flight at its cutoff');
    expect(f.sent).toHaveLength(1);
  });

  it('alerts once while a rate stays distrusted and forgets the alert once it is trusted', async () => {
    const env = { KEEPER_DB: createKeeperD1().d1, TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: '1' } as unknown as Env;
    const post = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', post);
    armHeldFence();
    try {
      f.registered = [{ block: 105n, token: TOKEN_A, hash: HASH_1 }];
      f.at.set(key(TOKEN_A, HASH_1), 1);
      f.observedSince.set(key(TOKEN_A, HASH_1), NOW - 3600);
      f.outcome = 'RateObserved';
      const held = await run();
      await alertDistrusted(env, held, Date.now() + 120_000);
      await alertDistrusted(env, held, Date.now() + 120_000);
      expect(post).toHaveBeenCalledTimes(1);
      f.observedSince.clear();
      f.outcome = 'RateRecorded';
      await alertDistrusted(env, await run(), Date.now() + 120_000);
      expect(post).toHaveBeenCalledTimes(1);
      await alertDistrusted(env, held, Date.now() + 120_000);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      disarmEpochFence();
      vi.unstubAllGlobals();
    }
  });

  it('names an unreadable binding state as unread and sends nothing for it', async () => {
    f.registered = [{ block: 105n, token: TOKEN_A, hash: HASH_1 }];
    const r = await run();
    expect(f.sent).toEqual([]);
    expect(r.unread.get('bindings')).toMatch(/the state of 1 binding/);
  });

  it('does nothing on a Diamond with no price guard, and says so', async () => {
    f.guard = '0x0000000000000000000000000000000000000000';
    const r = await run();
    expect(r.skipped).toMatch(/no price guard/);
    expect(describeReport(r)).toMatch(/not worked this run/);
  });

  it('parses its own items and refuses anything else', () => {
    const item = `${GUARD}:${TOKEN_A}:${HASH_1}`;
    expect(parseItem(item)).toEqual({ guard: GUARD, token: TOKEN_A, hash: HASH_1 });
    expect(parseItem(`${GUARD}:${TOKEN_A}`)).toBeNull();
    expect(registeredBindings(GUARD, [
      { args: { token: TOKEN_A, hash: HASH_1 }, blockNumber: 5n },
      { args: { token: TOKEN_A, hash: HASH_1 }, blockNumber: 6n },
      { args: {}, blockNumber: 7n },
    ])).toEqual([{ item, block: 5, payload: {} }]);
  });

  it('reads an outcome only from the guard', () => {
    const log = eventLog('RateRecorded', TOKEN_A, HASH_1);
    expect(recordOutcome(GUARD, [log])).toEqual({ kind: 'recorded' });
    expect(recordOutcome(GUARD, [{ ...log, address: DIAMOND }])).toEqual({ kind: 'unknown' });
  });
});
