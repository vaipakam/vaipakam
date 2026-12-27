/**
 * #3865 — the fallback-end pass: the finish in kind of a loan left in the
 * fallback state past its dated end, and the holders' notices before it, run
 * against a fake Diamond that applies `getFallbackEnd` / `finishFallbackInKind`'s
 * own rules.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetTurns } from '../src/itemTurns';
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
import { readFileSync } from 'node:fs';
import {
  ABI,
  DAY_SEC,
  MAX_FINISHES_PER_RUN,
  MAX_NOTICES_PER_RUN,
  PASS_CADENCE_SEC,
  WEEK_SEC,
  d1NoticeStore,
  describeReport,
  fallbackEndOnce,
  finishedBy,
  pendingFrom,
  stageFor,
  type FallbackEndDeps,
  type NoticeKey,
  type NoticeStore,
  type Notify,
} from '../src/fallbackEnd';
import { PASS_CADENCE_SEC as POSITION_UPKEEP_CADENCE_SEC } from '../src/positionUpkeep';
import type { DeliveryOutcome } from '../src/alertDelivery';
import type { KeeperContext } from '../src/keeper';
import { createSqliteD1 } from './helpers/sqliteD1';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const NFT: Address = '0x00000000000000000000000000000000000000d1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const NOW = 1_800_000_000;
const addr = (n: number): Address => `0x${n.toString(16).padStart(40, '0')}` as Address;
const LENDER = (id: bigint) => addr(0x1000 + Number(id));
const BORROWER = (id: bigint) => addr(0x2000 + Number(id));

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function finishedLog(loanId: bigint, from: Address = DIAMOND): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === 'FallbackFinishedInKind') as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName: 'FallbackFinishedInKind', args: { loanId, caller: KEEPER } } as never) as Hex[];
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [1n, 2n, 3n]);
  return { address: from, topics, data };
}

interface FakeLoan {
  enteredAt: number;
  endAt: number;
}

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  hasDatedEnd = true;
  paused = false;
  /** loanId → its fallback episode; absent = not in the fallback state. */
  loans = new Map<bigint, FakeLoan>();
  active: bigint[] = [];
  /** Token ids retired (no live holder). */
  retired = new Set<bigint>();
  /** Loans whose getLoanDetails read fails. */
  detailsFail = new Set<bigint>();
  finished: bigint[] = [];
  lastLogs: ReturnType<typeof finishedLog>[] = [];
  beforeSend: (() => void) | null = null;
  /** The next landed send emits no event. */
  silentNext = false;
  /** Loans with a parked lender leg (#3865 follow-up): the finish is refused. */
  parked = new Set<bigint>();

  finishable(id: bigint): boolean {
    const l = this.loans.get(id);
    return l !== undefined && this.now >= l.endAt && !this.paused && !this.parked.has(id);
  }

  readContract = async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    const a = args as readonly any[];
    switch (functionName) {
      case 'getFallbackEnd': {
        if (!this.hasDatedEnd) throw new ContractFunctionRevertedError({ abi: ABI, data: '0xa9ad62f8', functionName });
        const l = this.loans.get(a[0] as bigint);
        if (!l) return [0n, 0n, 0n, false];
        return [BigInt(l.enteredAt), 30n * BigInt(DAY_SEC), BigInt(l.endAt), this.finishable(a[0] as bigint)];
      }
      case 'paused':
        return this.paused;
      case 'getLoanDetails': {
        const id = a[0] as bigint;
        if (this.detailsFail.has(id)) throw new Error('rpc timeout');
        return { lenderTokenId: 1000n + id, borrowerTokenId: 2000n + id };
      }
      case 'holderOf': {
        const t = a[0] as bigint;
        return t >= 2000n ? BORROWER(t - 2000n) : LENDER(t - 1000n);
      }
      case 'isPositionRetired':
        return this.retired.has(a[0] as bigint);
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

  simulateContract = async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    if (functionName !== 'finishFallbackInKind') throw new Error(`unexpected call ${functionName}`);
    const id = args[0] as bigint;
    if (this.paused) throw revert('EnforcedPause');
    const l = this.loans.get(id);
    if (!l) throw revert('FallbackNotFinishable', [id]);
    if (this.now < l.endAt) throw revert('FallbackEndNotReached', [id, BigInt(l.endAt)]);
    if (this.parked.has(id)) throw revert('FallbackLenderLegParked', [id]);
    return { result: undefined };
  };

  getChainId = async () => this.chainServed;
  getBlock = async () => ({ number: 120n, timestamp: BigInt(this.now) });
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
          const id = args[0] as bigint;
          this.finished.push(id);
          this.loans.delete(id);
          this.lastLogs = this.silentNext ? [] : [finishedLog(id)];
          this.silentNext = false;
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

class MemoryStore implements NoticeStore {
  rows = new Map<string, number>();
  private k(key: NoticeKey) {
    return `${key.chainId}:${key.diamond}:${key.loanId}:${key.enteredAt}:${key.role}:${key.holder.toLowerCase()}`;
  }
  async sentRank(key: NoticeKey) {
    return this.rows.get(this.k(key)) ?? 0;
  }
  async markSent(key: NoticeKey, rank: number) {
    this.rows.set(this.k(key), Math.max(rank, this.rows.get(this.k(key)) ?? 0));
  }
}

type Sent = Parameters<Notify>[0];
function notifier(outcome: DeliveryOutcome = { telegram: 'sent', push: 'off' }): { notify: Notify; sent: Sent[] } {
  const sent: Sent[] = [];
  return { sent, notify: async (n) => (sent.push(n), outcome) };
}

function deps(d: FakeDiamond, over: Partial<FallbackEndDeps> = {}): FallbackEndDeps {
  return {
    client: d.client(),
    readClient: d.client(),
    context: () => d.ctx(),
    sendDeadline: Date.now() + 120_000,
    visit: 0,
    finishArmed: true,
    noticesArmed: true,
    window: async () => ({ ids: d.active, blockNumber: 120n, blockTime: BigInt(d.now), window: { index: 0, count: 1, total: d.active.length, round: 0 } }),
    positions: () => ({ nft: NFT, diamond: DIAMOND }),
    store: new MemoryStore(),
    notify: notifier().notify,
    ...over,
  };
}

/** Puts `id` in the fallback state, its end `left` seconds after now. */
function inFallback(d: FakeDiamond, id: bigint, left: number): void {
  d.loans.set(id, { enteredAt: NOW - 1000, endAt: NOW + left });
  if (!d.active.includes(id)) d.active.push(id);
}

describe('pure rules', () => {
  it('stages by the time left, with nothing due once the end has come', () => {
    expect(stageFor(NOW + WEEK_SEC + 1, NOW)).toBe('entered');
    expect(stageFor(NOW + WEEK_SEC, NOW)).toBe('week');
    expect(stageFor(NOW + DAY_SEC + 1, NOW)).toBe('week');
    expect(stageFor(NOW + DAY_SEC, NOW)).toBe('day');
    expect(stageFor(NOW + 1, NOW)).toBe('day');
    expect(stageFor(NOW, NOW)).toBeNull();
    expect(stageFor(NOW - 5, NOW)).toBeNull();
  });

  it('reads a loan with no end date as not in the fallback state, and an unread one as unknown', () => {
    expect(pendingFrom(1n, { status: 'success', result: [0n, 0n, 0n, false] })).toBeNull();
    expect(pendingFrom(1n, { status: 'success', result: [5n, 9n, 14n, true] })).toEqual({ loanId: 1n, enteredAt: 5, endAt: 14, finishable: true });
    expect(pendingFrom(1n, { status: 'failure', error: new Error('x') })).toBeUndefined();
    expect(pendingFrom(1n, undefined)).toBeUndefined();
  });

  it('confirms a finish only by the loan’s own event from the Diamond', () => {
    expect(finishedBy(DIAMOND, 4n, [finishedLog(4n)] as never)).toBe(true);
    expect(finishedBy(DIAMOND, 4n, [finishedLog(5n)] as never)).toBe(false);
    expect(finishedBy(DIAMOND, 4n, [finishedLog(4n, addr(0xbad))] as never)).toBe(false);
  });

  it('runs on the cadence of the slot that hosts it', () => {
    expect(PASS_CADENCE_SEC).toBe(POSITION_UPKEEP_CADENCE_SEC);
  });
});

describe('the finish in kind', () => {
  it('finishes every loan past its end, confirmed by the event, and leaves the rest', async () => {
    const d = new FakeDiamond();
    inFallback(d, 1n, -10);
    inFallback(d, 2n, 3 * DAY_SEC);
    d.active.push(3n); // active, not in the fallback state
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.pending).toBe(2);
    expect(r.finishable).toBe(1);
    expect(r.finished).toEqual([1n]);
    expect(d.finished).toEqual([1n]);
    expect(describeReport(r)).toContain('finished=1 (loans 1)');
  });

  it('sends nothing while FALLBACK_FINISH_ENABLED is off, and names the loans waiting', async () => {
    const d = new FakeDiamond();
    inFallback(d, 1n, -10);
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { finishArmed: false }));
    expect(d.finished).toEqual([]);
    expect(r.finishDeferred).toEqual([1n]);
    expect(describeReport(r)).toContain('finish-off (FALLBACK_FINISH_ENABLED unset)=1');
  });

  it('caps the finishes a run, leaving the rest for the next', async () => {
    const d = new FakeDiamond();
    for (let i = 1n; i <= BigInt(MAX_FINISHES_PER_RUN + 2); i++) inFallback(d, i, -10);
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.finished).toHaveLength(MAX_FINISHES_PER_RUN);
    expect(r.finishDeferred).toHaveLength(2);
  });

  it('treats a loan another caller finished first as a race, not a refusal', async () => {
    const d = new FakeDiamond();
    inFallback(d, 1n, -10);
    d.beforeSend = null;
    // Another caller finishes it between the read and the simulation.
    const orig = d.simulateContract;
    d.simulateContract = async (c) => {
      d.loans.delete(1n);
      return orig(c);
    };
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.finished).toEqual([]);
    expect(r.refused.size).toBe(0);
    expect(d.finished).toEqual([]);
  });

  it('skips a loan past its end whose lender leg is parked, and names it held', async () => {
    const d = new FakeDiamond();
    inFallback(d, 1n, -10);
    inFallback(d, 2n, -10);
    d.parked.add(2n);
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.finished).toEqual([1n]);
    expect(d.finished).toEqual([1n]);
    expect(r.heldPastEnd).toEqual([2n]);
    expect(r.refused.size).toBe(0);
    expect(describeReport(r)).toContain('held-past-end=2 (not finishable');
  });

  it('treats a lender leg parked between the read and the send as a race', async () => {
    const d = new FakeDiamond();
    inFallback(d, 1n, -10);
    const orig = d.simulateContract;
    d.simulateContract = async (c) => {
      d.parked.add(1n);
      return orig(c);
    };
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.finished).toEqual([]);
    expect(r.refused.size).toBe(0);
    expect(d.finished).toEqual([]);
  });

  it('says so when a landed send carried no finish event', async () => {
    const d = new FakeDiamond();
    inFallback(d, 1n, -10);
    d.silentNext = true;
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.finished).toEqual([]);
    expect(r.finishUnconfirmed).toEqual([1n]);
    expect(describeReport(r)).toContain('landed-without-event=1');
  });

  it('skips a Diamond that predates the dated end, naming why', async () => {
    const d = new FakeDiamond();
    d.hasDatedEnd = false;
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.skipped).toMatch(/does not answer getFallbackEnd [\s\S]* no #3865 dated end/);
  });

  it('skips a chain whose RPC serves another chain', async () => {
    const d = new FakeDiamond();
    d.chainServed = 1;
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d));
    expect(r.skipped).toMatch(/serves chain 1/);
  });
});

describe('the notices', () => {
  beforeEach(forgetTurns);

  it('tells both live holders the current stage once, then the next stage as the date nears', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, 20 * DAY_SEC);
    const store = new MemoryStore();
    const n = notifier();
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    expect(n.sent.map((s) => [s.role, s.holder, s.stage])).toEqual([
      ['lender', LENDER(7n), 'entered'],
      ['borrower', BORROWER(7n), 'entered'],
    ]);
    expect(n.sent[0].endAt).toBe(NOW + 20 * DAY_SEC);

    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    expect(n.sent).toHaveLength(2); // nothing new

    d.now = NOW + 14 * DAY_SEC; // six days left
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    expect(n.sent.slice(2).map((s) => s.stage)).toEqual(['week', 'week']);

    d.now = NOW + 19 * DAY_SEC + 3600; // under a day left
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    expect(n.sent.slice(4).map((s) => s.stage)).toEqual(['day', 'day']);
  });

  it('tells a holder first seen late from the current stage only', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, 12 * 3600);
    const n = notifier();
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { notify: n.notify }));
    expect(n.sent.map((s) => s.stage)).toEqual(['day', 'day']);
  });

  it('holds every notice while the protocol is paused', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, 20 * DAY_SEC);
    d.paused = true;
    const n = notifier();
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { notify: n.notify }));
    expect(n.sent).toEqual([]);
    expect(describeReport(r)).toContain('notices=held (the protocol is paused');
  });

  it('sends no notice for a loan past its end', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, -10);
    const n = notifier();
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { notify: n.notify, finishArmed: false }));
    expect(n.sent).toEqual([]);
  });

  it('skips a retired position, and counts a loan whose positions were not read', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, 20 * DAY_SEC);
    inFallback(d, 8n, 20 * DAY_SEC);
    d.retired.add(1007n); // loan 7's lender token
    d.detailsFail.add(8n);
    const n = notifier();
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { notify: n.notify }));
    expect(n.sent.map((s) => [s.loanId, s.role])).toEqual([[7n, 'borrower']]);
    expect(r.holdersUnread).toBe(1);
  });

  it('leaves a notice unstamped when no channel took it whether or not one may now, and sends it once one can', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, 20 * DAY_SEC);
    const store = new MemoryStore();
    const retry = notifier({ telegram: 'retry', push: 'off' });
    const r1 = await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: retry.notify }));
    expect(r1.noticesRetry).toBe(2);
    expect(store.rows.size).toBe(0);

    const none = notifier({ telegram: 'off', push: 'off' });
    const r2 = await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: none.notify }));
    expect([r2.noticesNoChannel, r2.noticesSent]).toEqual([2, 0]);
    expect(store.rows.size).toBe(0);

    const back = notifier({ telegram: 'sent', push: 'off' });
    expect((await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: back.notify }))).noticesSent).toBe(2);
    expect((await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: back.notify }))).noticesSent).toBe(0);
    expect(back.sent).toHaveLength(2);
  });

  it('reaches every notice in as few runs as the cap allows, although none of them goes', async () => {
    const d = new FakeDiamond();
    const loans = MAX_NOTICES_PER_RUN;
    for (let i = 1n; i <= BigInt(loans); i++) inFallback(d, i, 20 * DAY_SEC);
    const n = notifier({ telegram: 'off', push: 'off' });
    for (let run = 0; run < 2; run += 1) {
      // eslint-disable-next-line no-await-in-loop
      await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { notify: n.notify }));
    }
    expect(new Set(n.sent.map((s) => `${s.loanId}:${s.role}`)).size).toBe(2 * loans);
  });

  it('reaches every notice although none that goes can be recorded', async () => {
    const d = new FakeDiamond();
    const loans = MAX_NOTICES_PER_RUN;
    for (let i = 1n; i <= BigInt(loans); i++) inFallback(d, i, 20 * DAY_SEC);
    const store = new MemoryStore();
    store.markSent = async () => {
      throw new Error('store down');
    };
    const n = notifier();
    for (let run = 0; run < 2; run += 1) {
      // eslint-disable-next-line no-await-in-loop
      await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    }
    expect(new Set(n.sent.map((s) => `${s.loanId}:${s.role}`)).size).toBe(2 * loans);
  });

  it.each([
    ['one window, runs 60 min 20 s apart', 1, 60 * 60_000 + 20_000],
    ['two windows, runs an hour apart', 2, 60 * 60_000],
    ['five windows, runs an hour apart', 5, 60 * 60_000],
  ])('reaches every notice over real run times: %s', async (_what, windows, apartMs) => {
    const d = new FakeDiamond();
    const each = MAX_NOTICES_PER_RUN;
    for (let i = 1; i <= each * windows; i++) inFallback(d, BigInt(i), 20 * DAY_SEC);
    const n = notifier({ telegram: 'off', push: 'off' });
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Each window holds twice what a run may send, so two rounds reach all.
      for (let visit = 0; visit < 2 * windows; visit += 1) {
        vi.setSystemTime(start + visit * apartMs);
        const index = visit % windows;
        const ids = d.active.slice(index * each, (index + 1) * each);
        const window = async () => ({ ids, blockNumber: 120n, blockTime: BigInt(d.now), window: { index, count: windows, total: d.active.length, round: Math.floor(visit / windows) } });
        // eslint-disable-next-line no-await-in-loop
        await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { visit, window, notify: n.notify }));
      }
    } finally {
      vi.useRealTimers();
    }
    expect(new Set(n.sent.map((s) => `${s.loanId}:${s.role}`)).size).toBe(2 * each * windows);
  });

  it('caps the notices a run', async () => {
    const d = new FakeDiamond();
    const loans = MAX_NOTICES_PER_RUN / 2 + 3;
    for (let i = 1n; i <= BigInt(loans); i++) inFallback(d, i, 20 * DAY_SEC);
    const n = notifier();
    const r = await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { notify: n.notify }));
    expect(n.sent).toHaveLength(MAX_NOTICES_PER_RUN);
    expect(r.noticesDeferred).toBe(6);
  });

  it('a new episode of the same loan is told again', async () => {
    const d = new FakeDiamond();
    inFallback(d, 7n, 20 * DAY_SEC);
    const store = new MemoryStore();
    const n = notifier();
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    d.loans.set(7n, { enteredAt: NOW + 5, endAt: NOW + 25 * DAY_SEC });
    await fallbackEndOnce(CHAIN, DIAMOND, deps(d, { store, notify: n.notify }));
    expect(n.sent.map((s) => s.stage)).toEqual(['entered', 'entered', 'entered', 'entered']);
  });
});

describe('the notice record on its migration DDL', () => {
  const DDL = readFileSync(new URL('../migrations/0010_keeper_fallback_alert.sql', import.meta.url), 'utf8');
  const key: NoticeKey = { chainId: CHAIN, diamond: DIAMOND.toUpperCase(), loanId: 7n, enteredAt: 5, role: 'lender', holder: LENDER(7n) };

  it('keeps the highest stage sent per key, never lowering it', async () => {
    const { d1 } = createSqliteD1([DDL]);
    const store = d1NoticeStore(d1 as D1Database);
    expect(await store.sentRank(key)).toBe(0);
    await store.markSent(key, 2, 100);
    expect(await store.sentRank(key)).toBe(2);
    await store.markSent(key, 1, 200);
    expect(await store.sentRank(key)).toBe(2);
    await store.markSent(key, 3, 300);
    expect(await store.sentRank({ ...key, diamond: DIAMOND.toLowerCase() })).toBe(3);
    expect(await store.sentRank({ ...key, role: 'borrower' })).toBe(0);
    expect(await store.sentRank({ ...key, enteredAt: 6 })).toBe(0);
  });
});
