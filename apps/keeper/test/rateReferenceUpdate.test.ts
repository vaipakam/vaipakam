/**
 * #3337 — the rate reference update pass: the keeper's backing for
 * `RateReference.update(asset)`, run against a fake Diamond and reference
 * that apply the update's own rule (every written series past its minimum
 * spacing is updated and emits `SeriesUpdated`; an asset with no series
 * refuses `NoReference`).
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
  MAX_SENDS_PER_RUN,
  PASS_CADENCE_SEC,
  SERIES_STATE,
  describeReport,
  isStale,
  runRateReferenceUpdate,
  seriesDue,
  seriesView,
  updateOnce,
  writesIn,
  type RateReferenceDeps,
} from '../src/rateReferenceUpdate';
import type { Env } from '../src/env';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const REFERENCE: Address = '0x00000000000000000000000000000000000000f1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const NOW = 1_800_000_000n;
const HOUR = 3600;

const asset = (n: number): Address => `0x${n.toString(16).padStart(40, '0')}` as Address;

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function updatedLog(a: Address, id: number, outcome: number, from: Address = REFERENCE): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === 'SeriesUpdated') as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName: 'SeriesUpdated', args: { asset: a, seriesId: id } } as never) as Hex[];
  const data = encodeAbiParameters(
    [
      { type: 'uint256[]' },
      { type: 'uint8[]' },
      { type: 'uint8' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'bool' },
      { type: 'bool' },
      { type: 'uint256' },
      { type: 'uint256' },
    ],
    [[1n, 2n, 3n], [0, 0, 0], outcome, 2n, 2n, false, false, 0n, 0n],
  );
  return { address: from, topics, data };
}

interface FakeSeries {
  asset: Address;
  state: number;
  lastUpdate: bigint;
  interval: number;
  minSpacing: number;
  /** Whether an update of it is held, and how (an Outcome other than 0). */
  outcome?: number;
}

class Fake {
  chainServed = CHAIN;
  now = NOW;
  /** What the Diamond's getRateReference answers; null = it refuses it. */
  pointer: Address | null = REFERENCE;
  stalenessIntervals = 3;
  series: FakeSeries[] = [];
  /** asset → series ids an update writes (newest and older with loans). */
  live = new Map<Address, number[]>();
  pending = new Map<Address, number>();
  sent: Address[] = [];
  lastLogs: ReturnType<typeof updatedLog>[] = [];
  beforeSend: (() => void) | null = null;

  add(a: Address, s: Partial<FakeSeries> & { age: number }, how: 'live' | 'pending' | 'retired' = 'live'): number {
    const id = this.series.length + 1;
    this.series.push({
      asset: a,
      state: how === 'pending' ? SERIES_STATE.Pending : SERIES_STATE.Live,
      lastUpdate: this.now - BigInt(s.age),
      interval: s.interval ?? HOUR,
      minSpacing: s.minSpacing ?? 300,
      outcome: s.outcome,
    });
    if (how === 'live') this.live.set(a, [...(this.live.get(a) ?? []), id]);
    if (how === 'pending') this.pending.set(a, id);
    return id;
  }

  readContract = async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    const a = args as readonly any[];
    if (address === DIAMOND) {
      if (functionName !== 'getRateReference') throw new Error(`unexpected Diamond read ${functionName}`);
      if (this.pointer === null) throw new ContractFunctionRevertedError({ abi: ABI, data: '0xa9ad62f8', functionName });
      return this.pointer;
    }
    if (address !== REFERENCE) throw new Error(`read from unexpected ${address}`);
    switch (functionName) {
      case 'seriesCount':
        return this.series.length;
      case 'settings':
        return { stalenessIntervals: this.stalenessIntervals };
      case 'seriesOf': {
        const s = this.series[Number(a[0]) - 1];
        return { asset: s.asset, state: s.state, lastUpdate: s.lastUpdate };
      }
      case 'configOf': {
        const s = this.series[Number(a[0]) - 1];
        return { sources: [], interval: s.interval, minSpacing: s.minSpacing, stepBpsPerHour: 50, toleranceBps: 100, ceilingBps: 10_000 };
      }
      case 'liveSeries':
        return this.live.get((a[0] as string).toLowerCase() as Address) ?? [];
      case 'pendingSeries':
        return this.pending.get((a[0] as string).toLowerCase() as Address) ?? 0;
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts }: { contracts: { address: Address; functionName: string; args?: readonly unknown[] }[] }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract(c) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  private written(a: Address): number[] {
    const p = this.pending.get(a);
    return [...(this.live.get(a) ?? []), ...(p ? [p] : [])];
  }

  /** The reference's update rule. */
  private apply(a: Address): void {
    this.lastLogs = [];
    for (const id of this.written(a)) {
      const s = this.series[id - 1];
      if (this.now - s.lastUpdate < BigInt(s.minSpacing)) continue;
      s.lastUpdate = this.now;
      this.lastLogs.push(updatedLog(a, id, s.outcome ?? 0));
    }
  }

  simulateContract = async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
    if (address !== REFERENCE || functionName !== 'update') throw new Error(`unexpected call ${functionName} to ${address}`);
    const a = (args[0] as string).toLowerCase() as Address;
    if (this.written(a).length === 0) throw revert('NoReference', [a]);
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
        writeContract: async ({ address, args }: { address: Address; args: readonly unknown[] }) => {
          if (address !== REFERENCE) throw new Error(`send to unexpected ${address}`);
          this.beforeSend?.();
          const a = (args[0] as string).toLowerCase() as Address;
          this.sent.push(a);
          this.apply(a);
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

function deps(f: Fake, over: Partial<RateReferenceDeps> = {}): RateReferenceDeps {
  return { client: f.client(), readClient: f.client(), context: () => f.ctx(), sendDeadline: Date.now() + 120_000, visit: 0, ...over };
}

afterEach(() => vi.restoreAllMocks());

describe('what is due', () => {
  const hourly = { interval: HOUR, minSpacing: 300 };

  it('writes a series before it would pass its interval, not after', () => {
    expect(seriesDue(HOUR - PASS_CADENCE_SEC, hourly).due, 'exactly one cadence short: the next run is on time').toBe(false);
    expect(seriesDue(HOUR - PASS_CADENCE_SEC + 1, hourly).due, 'the next run would be late').toBe(true);
    expect(seriesDue(HOUR + 5, hourly).due).toBe(true);
    expect(seriesDue(10, hourly).due).toBe(false);
  });

  it('never calls a series inside its minimum spacing, whatever its interval', () => {
    const fast = { interval: 600, minSpacing: 600 };
    expect(seriesDue(599, fast)).toEqual({ writes: false, due: false });
    expect(seriesDue(600, fast)).toEqual({ writes: true, due: true });
  });

  it('judges staleness the way the reference reads it', () => {
    expect(isStale(3 * HOUR, HOUR, 3)).toBe(false);
    expect(isStale(3 * HOUR + 1, HOUR, 3)).toBe(true);
  });

  it('reads a series view, and an unread one as unknown', () => {
    expect(seriesView(4, { status: 'success', result: { asset: asset(0xab), state: 2, lastUpdate: 9n } })).toEqual({
      id: 4,
      asset: asset(0xab),
      state: 2,
      lastUpdate: 9n,
    });
    expect(seriesView(4, { status: 'failure', error: new Error('x') })).toBeUndefined();
  });

  it("reads the series written from the reference's own events only", () => {
    const logs = [updatedLog(asset(1), 1, 0), updatedLog(asset(1), 2, 3, asset(99))];
    expect(writesIn(REFERENCE, logs as never)).toEqual([{ asset: asset(1), seriesId: 1, outcome: 0 }]);
  });
});

describe("one chain's run", () => {
  it('updates each due asset once and leaves fresh ones alone', async () => {
    const f = new Fake();
    const [a, b, c] = [asset(1), asset(2), asset(3)];
    f.add(a, { age: HOUR - 30 });
    f.add(b, { age: 600 });
    f.add(c, { age: HOUR + 60, outcome: 3 }); // its sources disagree
    const r = await updateOnce(CHAIN, DIAMOND, deps(f));
    expect(r.skipped).toBeUndefined();
    expect(f.sent.sort()).toEqual([a, c]);
    expect(r.due).toBe(2);
    expect(r.updates).toEqual(expect.arrayContaining([{ asset: a, seriesId: 1, outcome: 0 }, { asset: c, seriesId: 3, outcome: 3 }]));
    const line = describeReport(r);
    expect(line).toContain(`reference=${REFERENCE} series=3 assets=3 written-series=3 due=2 updated=2 accepted=1`);
    expect(line).toContain('held=3(HeldNoAgreement)');
  });

  it('writes a pending series and every live one the asset carries, and skips a retired one', async () => {
    const f = new Fake();
    const a = asset(1);
    f.add(a, { age: 5 * HOUR }, 'retired'); // still Live, no longer written
    const older = f.add(a, { age: HOUR });
    const pending = f.add(a, { age: HOUR }, 'pending');
    const r = await updateOnce(CHAIN, DIAMOND, deps(f));
    expect(f.sent).toEqual([a]);
    expect(r.written).toBe(2);
    expect(r.updates.map((u) => u.seriesId).sort()).toEqual([older, pending]);
    expect(r.stale, 'a retired series reads no rate link').toEqual([]);
  });

  it('names a newest series already stale when read', async () => {
    const f = new Fake();
    const id = f.add(asset(1), { age: 4 * HOUR });
    const r = await updateOnce(CHAIN, DIAMOND, deps(f));
    expect(r.stale).toEqual([id]);
    expect(describeReport(r)).toContain(`stale-when-read=${id}`);
  });

  it('names a series another caller wrote first', async () => {
    const f = new Fake();
    const a = asset(1);
    const id = f.add(a, { age: 2 * HOUR });
    f.beforeSend = () => {
      f.series[id - 1].lastUpdate = f.now;
    };
    const r = await updateOnce(CHAIN, DIAMOND, deps(f));
    expect(r.updates).toEqual([]);
    expect(r.notWritten).toEqual([id]);
  });

  it('takes a NoReference refusal as a race, not a refusal', async () => {
    const f = new Fake();
    const a = asset(1);
    f.add(a, { age: 2 * HOUR }, 'pending');
    f.beforeSend = () => {};
    const orig = f.simulateContract;
    f.simulateContract = async (x) => {
      f.pending.delete(a); // governance cancelled it between the read and the send
      return orig(x);
    };
    const r = await updateOnce(CHAIN, DIAMOND, deps(f));
    expect(f.sent).toEqual([]);
    expect(r.refused.size).toBe(0);
  });

  it(`sends at most ${MAX_SENDS_PER_RUN} calls and defers the rest`, async () => {
    const f = new Fake();
    for (let i = 1; i <= MAX_SENDS_PER_RUN + 3; i++) f.add(asset(i), { age: 2 * HOUR });
    const r = await updateOnce(CHAIN, DIAMOND, deps(f));
    expect(f.sent).toHaveLength(MAX_SENDS_PER_RUN);
    expect(r.deferred).toBe(3);
  });

  it('skips a Diamond without the rate reference, one with the pointer unset, and a reference with no series', async () => {
    const f = new Fake();
    f.pointer = null;
    expect((await updateOnce(CHAIN, DIAMOND, deps(f))).skipped).toMatch(/does not answer getRateReference/);
    f.pointer = '0x0000000000000000000000000000000000000000';
    expect((await updateOnce(CHAIN, DIAMOND, deps(f))).skipped).toMatch(/pointer is unset/);
    f.pointer = REFERENCE;
    expect((await updateOnce(CHAIN, DIAMOND, deps(f))).skipped).toMatch(/no series yet/);
    expect(f.sent).toEqual([]);
  });

  it('refuses to work an RPC that serves another chain', async () => {
    const f = new Fake();
    f.chainServed = 1;
    f.add(asset(1), { age: 2 * HOUR });
    expect((await updateOnce(CHAIN, DIAMOND, deps(f))).skipped).toMatch(/serves chain 1/);
    expect(f.sent).toEqual([]);
  });
});

describe('arming', () => {
  it('skips the whole pass while RATE_REFERENCE_UPDATE_ENABLED is unset, without touching a chain', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    const env = { KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`, KEEPER_ENABLED: 'true' } as unknown as Env;
    await runRateReferenceUpdate(env, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 });
    expect(lines).toEqual(['[keeper] rateReferenceUpdate skipped: RATE_REFERENCE_UPDATE_ENABLED unset']);
  });
});
