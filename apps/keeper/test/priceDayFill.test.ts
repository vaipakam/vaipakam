/**
 * #3384 — the past price days pass, run against a fake feed and a fake
 * `fillPriceDay` that applies the contract's own rules to the answers named.
 */
import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, type Address, type Hex, type PublicClient } from 'viem';
import {
  ABI,
  ASSETS_PER_RUN,
  DAYS_PER_RUN,
  KEPT_DAYS,
  MARKS,
  RETRY_AFTER_MS,
  answersInForce,
  assetsToFill,
  counts,
  coverDay,
  describeReport,
  emptyDays,
  fillOnce,
  marksOf,
  type FillDeps,
  type PastFeed,
} from '../src/priceDayFill';
import type { KeeperContext } from '../src/keeper';
import type { Env } from '../src/env';
import { createSharedD1 } from './helpers/schemas';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const GUARD: Address = '0x00000000000000000000000000000000000000a1';
const WETH: Address = '0x00000000000000000000000000000000000000e1';
const FEED: Address = '0x00000000000000000000000000000000000000f1';
const ETH_FEED: Address = '0x00000000000000000000000000000000000000f2';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const HASH: Hex = `0x${'77'.repeat(32)}`;
const TODAY = 20_800;
const TIME = BigInt(TODAY) * 86_400n + 40_000n;

const feedOf = (feed: Address, over: Partial<PastFeed> = {}): PastFeed => ({
  feed,
  decimals: 8,
  maxAge: 4_500,
  maxAgeOffPeg: 4_500,
  minAnswer: 0n,
  pegLow: 0n,
  pegHigh: 0n,
  ...over,
});
const NO_FEED = feedOf(ZERO, { decimals: 0, maxAge: 0, maxAgeOffPeg: 0 });

const refusal = (errorName: string, args: readonly unknown[]) =>
  new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'fillPriceDay' });

/** A feed whose current phase answered every `every` seconds from `from` on. */
class Feed {
  phase = 3n;
  answers: { answer: bigint; updatedAt: bigint }[] = [];
  reads = 0;
  constructor(from: bigint, every: bigint, to: bigint = TIME) {
    for (let t = from; t <= to; t += every) this.answers.push({ answer: 2_000n * 10n ** 8n, updatedAt: t });
  }
  round(id: bigint) {
    if (id >> 64n !== this.phase) throw refusal('PastAnswerNotCurrent', [FEED, id]);
    const a = this.answers[Number((id & ((1n << 64n) - 1n)) - 1n)];
    if (!a) throw refusal('PastAnswerUnreadable', [FEED, id]);
    return [id, a.answer, a.updatedAt, a.updatedAt, id] as const;
  }
  call(fn: string, args: readonly unknown[]) {
    if (fn === 'phaseId') return Number(this.phase);
    if (fn === 'latestRoundData') return this.round((this.phase << 64n) + BigInt(this.answers.length));
    this.reads += 1;
    return this.round(args[0] as bigint);
  }
}

interface Rec {
  running: number;
  days: Set<number>;
  feeds: [PastFeed, PastFeed];
}

class Fake {
  feeds = new Map<Address, Feed>([[FEED, new Feed(TIME - 100n * 86_400n, 3_600n)]]);
  assets = new Map<Address, Rec>([[WETH, { running: TODAY, days: new Set(), feeds: [feedOf(FEED), NO_FEED] }]]);
  memory = new Map<string, number>();
  nowMs = 1_000_000;
  batches = 0;
  down = false;
  refuseWith: Error | null = null;
  sent: { asset: Address; day: number; rounds: readonly bigint[]; ethRounds: readonly bigint[] }[] = [];

  /** `LibPastPrice.atEachHour`, on the fake feed. */
  private atEachHour(f: PastFeed, rounds: readonly bigint[], day: number): boolean[] {
    const feed = this.feeds.get(f.feed)!;
    const start = BigInt(day) * 86_400n;
    const out: boolean[] = [];
    for (const id of rounds) {
      if (out.length === MARKS) break;
      const [, answer, from] = feed.round(id);
      const until = feed.round(id + 1n)[2];
      if (until <= from) throw refusal('PastAnswerUnreadable', [f.feed, id]);
      if (from > start + BigInt(out.length) * 3_600n) throw refusal('PastHourNotCovered', [f.feed, BigInt(out.length)]);
      while (out.length < MARKS && start + BigInt(out.length) * 3_600n < until) out.push(counts(f, answer, start + BigInt(out.length) * 3_600n - from));
    }
    if (out.length !== MARKS) throw refusal('PastHourNotCovered', [f.feed, BigInt(out.length)]);
    return out;
  }

  private fill(asset: Address, day: number, rounds: readonly bigint[], ethRounds: readonly bigint[]): void {
    if (this.refuseWith) throw this.refuseWith;
    const r = this.assets.get(asset)!;
    if (day >= TODAY || TODAY - day > KEPT_DAYS || day >= r.running || r.days.has(day)) throw refusal('PastDayRefused', [asset, BigInt(day)]);
    const own = this.atEachHour(r.feeds[0], rounds, day);
    const eth = r.feeds[1].feed === ZERO ? null : this.atEachHour(r.feeds[1], ethRounds, day);
    const hours = own.filter((ok, h) => h < 24 && ok && (eth === null || eth[h])).length;
    if (hours < 20) throw refusal('PastHoursTooFew', [asset, BigInt(day), BigInt(hours)]);
  }

  private answer(address: Address, fn: string, args: readonly unknown[]): unknown {
    const feed = this.feeds.get(address);
    if (feed) return feed.call(fn, args);
    if (fn === 'getPriceGuard') return GUARD;
    const r = this.assets.get(args[0] as Address)!;
    if (fn === 'pastFeeds') return r.feeds;
    if (fn === 'priceSwing') return { level: 1, swingBps: 0, daysOnRecord: r.days.size, daysMissing: 0, daysFilled: 0 };
    if (fn === 'getRunningPriceDay') return { day: r.running };
    if (fn === 'getFinishedPriceDays') return [...r.days].map((day) => ({ day, swingBps: 0, missing: false, filled: false }));
    if (fn === 'fillPriceDay') return this.fill(args[0] as Address, Number(args[1]), args[2] as bigint[], args[3] as bigint[]);
    throw new Error(`unexpected ${fn} on ${address}`);
  }

  readContract = async (c: { address: Address; functionName: string; args?: readonly unknown[] }) => this.answer(c.address, c.functionName, c.args ?? []);
  multicall = async ({ contracts }: { contracts: { address: Address; functionName: string; args: readonly unknown[] }[] }) => {
    this.batches += 1;
    return contracts.map((c) => {
      try {
        if (this.down && c.functionName === 'getRoundData') throw new Error('request timed out');
        return { status: 'success', result: this.answer(c.address, c.functionName, c.args) };
      } catch (error) {
        return { status: 'failure', error };
      }
    });
  };
  simulateContract = async (c: { address: Address; functionName: string; args: readonly unknown[] }) => ({ result: this.answer(c.address, c.functionName, c.args) });
  getChainId = async () => CHAIN;
  getBlock = async () => ({ number: 121n, timestamp: TIME });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async () => ({ status: 'success', logs: [], blockNumber: 121n, transactionHash: HASH });

  run(visit = 0) {
    const client = this as unknown as PublicClient;
    const deps: FillDeps = {
      client,
      readClient: client,
      sendDeadline: Number.POSITIVE_INFINITY,
      visit,
      assets: async () => [...this.assets.keys()],
      memory: this.memory,
      now: () => this.nowMs,
      context: () =>
        ({
          client,
          diamond: DIAMOND,
          chainId: CHAIN,
          notAfterMs: Number.POSITIVE_INFINITY,
          wallet: {
            account: { address: '0x00000000000000000000000000000000000000ee' },
            writeContract: async ({ args }: { args: readonly [Address, bigint, bigint[], bigint[]] }) => {
              this.sent.push({ asset: args[0], day: Number(args[1]), rounds: args[2], ethRounds: args[3] });
              this.assets.get(args[0])!.days.add(Number(args[1]));
              return HASH;
            },
          },
        }) as unknown as KeeperContext,
    };
    return fillOnce(CHAIN, DIAMOND, deps);
  }
}

const plainBatch = (client: Fake) => async <K,>(keys: readonly K[], calls: (k: K) => readonly unknown[]) =>
  new Map(await Promise.all(keys.map(async (k) => [k, (await client.multicall({ contracts: calls(k) as never })) as never] as const)));

describe('which days', () => {
  it('takes the empty days before the running one, newest first, within the days kept', () => {
    expect(emptyDays(100, 98, new Set([97]))).toEqual([96, 95, 94, 93, 92, 91, 90, ...Array.from({ length: 80 }, (_, i) => 89 - i)]);
    expect(emptyDays(200, 200, new Set()).at(-1)).toBe(110);
    expect(emptyDays(200, 0, new Set())).toEqual([]);
  });
});

describe('which answers', () => {
  it('finds the answer in force at every hour, at uneven times and with several an hour', async () => {
    const f = new Fake();
    const feed = f.feeds.get(FEED)!;
    // An answer exactly on an hour is in force from that second on.
    feed.answers = [0, 100, 3_600, 3_601, 9_000, 14_000, 14_001, 60_000].map((t) => ({ answer: BigInt(t + 1), updatedAt: 1_000_000n * 3_600n + BigInt(t) }));
    const marks = Array.from({ length: 18 }, (_, h) => (1_000_000n + BigInt(h)) * 3_600n);
    const got = (await answersInForce(plainBatch(f), FEED, marks))!;
    for (const m of marks) {
      const at = feed.answers.findLastIndex((a) => a.updatedAt <= m);
      expect(got.get(m)).toEqual(at === feed.answers.length - 1 ? null : { id: (3n << 64n) + BigInt(at + 1), ...feed.answers[at] });
    }
  });

  it('says nothing for an hour before the first answer', async () => {
    const f = new Fake();
    const first = f.feeds.get(FEED)!.answers[0].updatedAt;
    const got = (await answersInForce(plainBatch(f), FEED, [first - 1n, first]))!;
    expect(got.get(first - 1n)).toBeNull();
    expect(got.get(first)!.id).toBe((3n << 64n) + 1n);
  });

  it('names an answer once, and counts the hours by the age and the peg', () => {
    const f = feedOf(FEED, { maxAge: 90_000, maxAgeOffPeg: 3_600, pegLow: 99n, pegHigh: 101n });
    const from = BigInt(TODAY) * 86_400n;
    const at = marksOf(TODAY).map((_, h) => (h < 12 ? { id: 7n, answer: 100n, updatedAt: from } : { id: 9n, answer: 105n, updatedAt: from + 12n * 3_600n }));
    const day = coverDay(f, TODAY, at)!;
    expect(day.rounds).toEqual([7n, 9n]);
    expect(day.priced.filter(Boolean)).toHaveLength(14); // twelve in the peg, two young enough out of it
    expect(coverDay(f, TODAY, [...at.slice(0, 24), null])).toBeNull();
  });
});

describe('a run', () => {
  it('fills the newest days first, up to its share, and goes on in the next runs', async () => {
    const f = new Fake();
    const r = await f.run();
    expect(f.sent.map((s) => s.day)).toEqual(Array.from({ length: DAYS_PER_RUN }, (_, i) => TODAY - 1 - i));
    expect(f.sent[0].ethRounds).toEqual([]);
    expect(r.filled).toHaveLength(DAYS_PER_RUN);
    expect(r.refused.size + r.unread.size + r.cannot.size).toBe(0);
    expect(f.batches).toBeLessThan(35);
    for (let v = 1; v < 6; v += 1) await f.run(v);
    expect(f.assets.get(WETH)!.days.size).toBe(30);
  });

  it('costs one batch once every asset has its days', async () => {
    const f = new Fake();
    for (let d = 1; d <= 30; d += 1) f.assets.get(WETH)!.days.add(TODAY - d);
    const r = await f.run();
    expect(f.batches).toBe(1);
    expect(r.short).toBe(0);
  });

  it('asks nothing for an asset without a first price of its own, or without a feed', async () => {
    const f = new Fake();
    f.assets.get(WETH)!.running = 0;
    expect((await f.run()).short).toBe(0);
    f.assets.get(WETH)!.running = TODAY;
    f.assets.get(WETH)!.feeds = [NO_FEED, NO_FEED];
    const r = await f.run();
    expect(r.searched).toEqual([]);
    expect(f.sent).toEqual([]);
  });

  it('names the answers of both feeds for an asset priced in ETH', async () => {
    const f = new Fake();
    f.feeds.set(ETH_FEED, new Feed(TIME - 95n * 86_400n, 1_200n));
    f.assets.get(WETH)!.feeds = [feedOf(FEED), feedOf(ETH_FEED)];
    const r = await f.run();
    expect(r.filled).toHaveLength(DAYS_PER_RUN);
    expect(f.sent[0].ethRounds.length).toBe(MARKS);
  });

  it('leaves a day with too few priced hours alone for a day, and asks again when the limits change', async () => {
    const f = new Fake();
    // One answer every six hours, taken for 75 minutes: eight priced hours a day.
    f.feeds.set(FEED, new Feed(TIME - 100n * 86_400n, 21_600n));
    const r = await f.run();
    expect(f.sent).toEqual([]);
    expect([...r.cannot.values()][0]).toMatch(/^a price at \d+ of its 24 full hours, 20 are needed$/);
    const reads = f.feeds.get(FEED)!.reads;
    for (let v = 1; v < 9; v += 1) await f.run(v); // the other empty days, then none
    const after = f.feeds.get(FEED)!.reads;
    expect(after).toBeGreaterThan(reads);
    await f.run(9);
    expect(f.feeds.get(FEED)!.reads).toBe(after);
    f.assets.get(WETH)!.feeds = [feedOf(FEED, { maxAge: 22_000, maxAgeOffPeg: 22_000 }), NO_FEED];
    expect((await f.run(10)).filled).toHaveLength(DAYS_PER_RUN);
    f.nowMs += RETRY_AFTER_MS;
    f.assets.get(WETH)!.feeds = [feedOf(FEED), NO_FEED];
    expect((await f.run(11)).searched).toEqual([WETH]);
  });

  it('reports a feed that does not reach back, and one that keeps no past answers', async () => {
    const f = new Fake();
    f.feeds.set(FEED, new Feed(TIME - 3n * 86_400n, 3_600n));
    const r = await f.run();
    expect(f.sent.map((s) => s.day)).toEqual([TODAY - 1, TODAY - 2]);
    expect(r.cannot.get(`${WETH}/${TODAY - 3}`)).toBe('its price source has no answer for the whole day');
    const g = new Fake();
    g.feeds.get(FEED)!.call = (fn) => {
      if (fn === 'phaseId') throw refusal('NoPastAnswers', [WETH]);
      return [1n, 1n, 1n, 1n, 1n];
    };
    expect((await g.run()).cannot.get(WETH)).toBe('its price source keeps no past answers');
    expect((await g.run()).searched).toEqual([]);
  });

  it('takes an unanswered read for no answer at all: nothing sent, nothing remembered', async () => {
    const f = new Fake();
    f.down = true;
    const r = await f.run();
    expect(r.unread.get(`feed:${WETH}`)).toBe('Error');
    expect(f.sent).toEqual([]);
    expect(f.memory.size).toBe(0);
    f.down = false;
    expect((await f.run()).filled).toHaveLength(DAYS_PER_RUN);
  });

  it('does not repeat a day the contract refuses', async () => {
    const f = new Fake();
    f.refuseWith = refusal('PastHoursTooFew', [WETH, 1n, 3n]);
    const r = await f.run();
    expect(r.cannot.size).toBe(DAYS_PER_RUN);
    expect(f.memory.size).toBe(DAYS_PER_RUN);
  });

  it('gives every asset its turn', async () => {
    const f = new Fake();
    const all = Array.from({ length: 7 }, (_, i) => `0x${(0xb0 + i).toString(16).padStart(40, '0')}` as Address);
    f.assets.clear();
    for (const a of all) f.assets.set(a, { running: TODAY, days: new Set(), feeds: [feedOf(FEED), NO_FEED] });
    for (let v = 0; v < 40; v += 1) {
      const r = await f.run(v);
      expect(r.searched.length).toBeLessThanOrEqual(ASSETS_PER_RUN);
    }
    expect([...f.assets.values()].map((r) => r.days.size)).toEqual(all.map(() => 30));
    expect(describeReport(await f.run(41))).toBe(`[keeper] priceDayFill chain=${CHAIN} watched=7 short=0 filled=none`);
  });
});

describe('the assets in use', () => {
  it('takes those of offers and Auto-lend slots, before any loan exists', async () => {
    const shared = createSharedD1();
    const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
    const insert = (table: string, given: Record<string, unknown>) => {
      const row = { ...given };
      const cols = shared.db.prepare(`SELECT name, type, "notnull" AS nn, dflt_value AS d FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown }[];
      for (const c of cols) if (c.nn && c.d === null && !(c.name in row)) row[c.name] = c.type === 'TEXT' ? '0' : 0;
      shared.db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...(Object.values(row) as never[]));
    };
    const offer = { chain_id: CHAIN, status: 'active', asset_type: 0, collateral_asset_type: 0, is_stub: 0, expires_at: 0 };
    insert('offers', { ...offer, offer_id: 1, lending_asset: a(1), collateral_asset: a(2) });
    insert('offers', { ...offer, offer_id: 2, lending_asset: a(8), collateral_asset: a(9), expires_at: 5 });
    insert('auto_lend_slot', { chain_id: CHAIN, owner: a(50), lending_asset: a(3), collateral_asset: ZERO, slot: 0, active: 1 });
    insert('auto_lend_slot', { chain_id: CHAIN, owner: a(50), lending_asset: a(1), collateral_asset: a(4), slot: 1, active: 1 });
    insert('auto_lend_slot', { chain_id: CHAIN, owner: a(50), lending_asset: a(6), collateral_asset: a(7), slot: 2, active: 0 });
    const got = await assetsToFill({ DB: shared.d1 } as unknown as Env, CHAIN, 10);
    expect([...got].sort()).toEqual([1, 2, 3, 4].map(a));
  });
});
