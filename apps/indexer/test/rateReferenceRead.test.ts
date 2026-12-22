/**
 * #3751 — the rate curve's reference half: decoding one reading of the rate
 * reference, the read through a stubbed node, and storing it on the day's
 * rows of the REAL migrated schema, served through the shared reader.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, type PublicClient } from 'viem';
import { parseRateCurveAnswer, parseRateCurveHistoryAnswer } from '@vaipakam/lib/rateCurveAnswer';
import {
  MAX_ASSETS,
  REFERENCE_READ_COST,
  bpsOf,
  readReference,
  seriesAssetsOf,
  termReadingOf,
  unusualNameOf,
  type ReferenceReading,
} from '../src/rateReferenceRead';
import {
  handleRateCurve,
  handleRateCurveHistory,
  recordReferenceReading,
  refreshRateCurveForChain,
} from '../src/rateCurveRoutes';
import type { Env } from '../src/env';
import { createSqliteD1 } from './helpers/sqliteD1';

const DAY = 86_400;
const E14 = 10n ** 14n;
const bps = (n: number) => BigInt(n) * E14;

/** Now, or an hour into today when the day is younger than that: a test
 *  that records a reading an hour earlier must keep it on the same day, or
 *  it fails between 00:00 and 01:00 UTC. */
function nowAtLeastAnHourIntoTheDay(): number {
  const now = Math.floor(Date.now() / 1000);
  return Math.max(now, Math.floor(now / DAY) * DAY + 3600);
}

describe('reference reading: decoding', () => {
  it('rounds a 1e18 rate down to whole basis points', () => {
    expect(bpsOf(bps(512) + E14 - 1n)).toBe(512);
    expect(bpsOf(0n)).toBe(0);
    expect(bpsOf(10n ** 40n)).toBeNull();
  });

  it('states the 90-day half under a90 and under the long half', () => {
    const t = termReadingOf(90, {
      available: true,
      rate1e18: bps(450),
      average24h: bps(500),
      averageLong: bps(400),
      longWindow: BigInt(90 * DAY),
      weightBps: 5000,
    });
    expect(t).toEqual({
      days: 90,
      available: true,
      valueBps: 450,
      a24Bps: 500,
      a90Bps: 400,
      longBps: 400,
      longWindowDays: 90,
      weightBps: 5000,
    });
  });

  it('never shows a 60- or 30-day long half as the 90-day average', () => {
    const t = termReadingOf(180, {
      available: true,
      rate1e18: bps(420),
      average24h: bps(500),
      averageLong: bps(400),
      longWindow: BigInt(60 * DAY),
      weightBps: 2000,
    });
    expect(t.a90Bps).toBeNull();
    expect(t.longBps).toBe(400);
    expect(t.longWindowDays).toBe(60);
  });

  it('reads no long half when the 24-hour average carries the whole weight', () => {
    const t = termReadingOf(7, {
      available: true,
      rate1e18: bps(500),
      average24h: bps(500),
      averageLong: 0n,
      longWindow: 0n,
      weightBps: 10_000,
    });
    expect(t).toMatchObject({ valueBps: 500, a24Bps: 500, a90Bps: null, longBps: null, longWindowDays: null, weightBps: 10_000 });
  });

  it('shows no figure for an unavailable term average, only its weight setting', () => {
    const t = termReadingOf(30, {
      available: false,
      rate1e18: 0n,
      average24h: bps(500),
      averageLong: 0n,
      longWindow: 0n,
      weightBps: 8000,
    });
    expect(t).toEqual({
      days: 30,
      available: false,
      valueBps: null,
      a24Bps: null,
      a90Bps: null,
      longBps: null,
      longWindowDays: null,
      weightBps: 8000,
    });
  });

  it('names the unusual state and lists live and pending series assets once', () => {
    expect([0, 1, 2, 7].map(unusualNameOf)).toEqual(['not-known', 'calm', 'unusual', 'not-known']);
    expect(unusualNameOf(2n)).toBe('unusual');
    const A = '0x00000000000000000000000000000000000000Aa';
    const B = '0x00000000000000000000000000000000000000bb';
    const C = '0x00000000000000000000000000000000000000cc';
    expect(
      seriesAssetsOf([
        { status: 'success', result: { asset: A, state: 2 } },
        { status: 'success', result: { asset: A.toLowerCase(), state: 1 } },
        { status: 'success', result: { asset: B, state: 3 } },
        { status: 'failure', error: new Error('x') },
        { status: 'success', result: { asset: C, state: 1 } },
      ]),
    ).toEqual([A.toLowerCase(), C]);
  });

  it('prices its reads within the indexer allowance', () => {
    expect(REFERENCE_READ_COST.external).toBeLessThanOrEqual(15);
  });
});

// ─── The read, through a stubbed node ────────────────────────────────

const CHAIN = 84532;
const DIAMOND = '0x000000000000000000000000000000000000d1a0';
const REF = '0x00000000000000000000000000000000000000f1';
const READS = '0x00000000000000000000000000000000000000f2';
const USDC = '0x00000000000000000000000000000000000000c1';
const WETH = '0x00000000000000000000000000000000000000e1';
const NOW = 1_800_000_000;

function stubClient(over: Partial<Record<string, unknown>> = {}): PublicClient {
  const ta = (rate: number) => ({
    available: true,
    rate1e18: bps(rate),
    average24h: bps(rate + 10),
    averageLong: bps(rate - 10),
    longWindow: BigInt(90 * DAY),
    weightBps: 5000,
  });
  return {
    getChainId: async () => CHAIN,
    getBlock: async () => ({ number: 1234n, timestamp: BigInt(NOW), hash: '0xab' }),
    getBlockNumber: async () => 1266n,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'getRateReference') return over.reference ?? REF;
      throw new Error(functionName);
    },
    multicall: async ({ contracts }: { contracts: { functionName: string; args?: unknown[] }[] }) =>
      contracts.map((c) => {
        switch (c.functionName) {
          case 'READS':
            return { status: 'success', result: READS };
          case 'seriesCount':
            return { status: 'success', result: 2 };
          case 'seriesOf':
            return { status: 'success', result: { asset: Number(c.args![0]) === 1 ? USDC : WETH, state: 2 } };
          case 'unusual':
            return { status: 'success', result: c.args![0] === USDC ? 1 : 2 };
          case 'termAverage':
            return c.args![0] === WETH && c.args![1] === 365n
              ? { status: 'failure', error: new ContractFunctionRevertedError({ abi: [], functionName: 'termAverage' }) }
              : { status: 'success', result: ta(c.args![0] === USDC ? 500 : 300) };
          default:
            throw new Error(c.functionName);
        }
      }),
  } as unknown as PublicClient;
}

describe('reference reading: the read', () => {
  it('reads every live series asset at one block, point by point', async () => {
    const r = await readReference(stubClient(), CHAIN, DIAMOND);
    expect(r.kind).toBe('read');
    if (r.kind !== 'read') return;
    expect(r).toMatchObject({ reference: REF, block: 1234, readAt: NOW, day: Math.floor(NOW / DAY), seriesNotListed: 0, seriesComplete: true });
    expect(r.seriesAssets).toEqual([USDC, WETH]);
    const usdc = r.assets.find((a) => a.asset === USDC)!;
    expect(usdc.unusual).toBe('calm');
    expect(usdc.terms.map((t) => t.days)).toEqual([7, 30, 90, 180, 365]);
    expect(usdc.terms[0]).toMatchObject({ valueBps: 500, a24Bps: 510, a90Bps: 490 });
    const weth = r.assets.find((a) => a.asset === WETH)!;
    expect(weth.unusual).toBe('unusual');
    // A refused read is the reference giving no answer, with no setting stated.
    expect(weth.terms[4]).toMatchObject({ available: false, valueBps: null, weightBps: null });
  });

  it('says not-published when the Diamond names no reference', async () => {
    const r = await readReference(stubClient({ reference: '0x0000000000000000000000000000000000000000' }), CHAIN, DIAMOND);
    expect(r.kind).toBe('not-published');
  });

  it('says unread, never a figure, when the node answers for another chain or fails', async () => {
    const other = { ...stubClient(), getChainId: async () => 1 } as unknown as PublicClient;
    expect((await readReference(other, CHAIN, DIAMOND)).kind).toBe('unread');
    const down = {
      ...stubClient(),
      multicall: async () => {
        throw new Error('https://rpc.example/KEY failed');
      },
    } as unknown as PublicClient;
    const r = await readReference(down, CHAIN, DIAMOND);
    expect(r.kind).toBe('unread');
    // The reason is built from bounded fields, never the message with its URL.
    if (r.kind === 'unread') expect(r.why).not.toContain('KEY');
  });

  it('reads nothing at a block the chain did not call settled', async () => {
    const guessed = {
      ...stubClient(),
      getBlock: async (a: { blockTag?: string }) => {
        if (a.blockTag === 'safe') throw new Error('unsupported tag');
        return { number: 1234n, timestamp: BigInt(NOW), hash: '0xab' };
      },
    } as unknown as PublicClient;
    const r = await readReference(guessed, CHAIN, DIAMOND);
    expect(r.kind).toBe('unread');
    if (r.kind === 'unread') expect(r.why).toContain('settled');
  });

  it('sends each group as one request, as its cost counts', async () => {
    const sizes: unknown[] = [];
    const base = stubClient();
    const counting = {
      ...base,
      multicall: async (args: { batchSize?: number }) => {
        sizes.push(args.batchSize);
        return (base.multicall as (a: unknown) => Promise<unknown>)(args);
      },
    } as unknown as PublicClient;
    await readReference(counting, CHAIN, DIAMOND);
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes.every((b) => b === 0)).toBe(true);
  });

  it('does not call the series listing whole when one listing was refused', async () => {
    const base = stubClient();
    const partial = {
      ...base,
      multicall: async (args: { contracts: { functionName: string; args?: unknown[] }[] }) => {
        const res = (await (base.multicall as (a: unknown) => Promise<{ status: string }[]>)(args)) as unknown[];
        return args.contracts.map((c, i) =>
          c.functionName === 'seriesOf' && Number(c.args![0]) === 2
            ? { status: 'failure', error: new ContractFunctionRevertedError({ abi: [], functionName: 'seriesOf' }) }
            : res[i],
        );
      },
    } as unknown as PublicClient;
    const r = await readReference(partial, CHAIN, DIAMOND);
    expect(r.kind).toBe('read');
    if (r.kind === 'read') {
      expect(r.seriesAssets).toEqual([USDC]);
      expect(r.seriesComplete).toBe(false);
    }
  });

  it('caps the assets one reading reads', () => {
    expect(MAX_ASSETS).toBeGreaterThan(0);
  });
});

// ─── Stored on the REAL migrated schema ──────────────────────────────

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const migrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const OPEN = { limit: async () => ({ success: true }) };
const DAI = '0x00000000000000000000000000000000000000d5';

/** A reading of USDC and WETH at `now`. */
function readingAt(now: number): Extract<ReferenceReading, { kind: 'read' }> {
  const terms = (rate: number) =>
    ([7, 30, 90, 180, 365] as const).map((days) =>
      termReadingOf(days, {
        available: days !== 365,
        rate1e18: bps(rate),
        average24h: bps(rate + 10),
        averageLong: bps(rate - 10),
        longWindow: BigInt((days === 180 ? 60 : 90) * DAY),
        weightBps: days === 7 ? 10_000 : 4000,
      }),
    );
  return {
    kind: 'read',
    reference: REF,
    block: 99,
    readAt: now,
    day: Math.floor(now / DAY),
    seriesAssets: [USDC, WETH],
    assets: [
      { asset: USDC, unusual: 'calm', terms: terms(500) },
      { asset: WETH, unusual: 'unusual', terms: terms(300) },
    ],
    seriesNotListed: 0,
    seriesComplete: true,
  };
}

describe('reference reading: stored on the day', () => {
  // These tests read the day row for `floor(now / DAY)` after recording
  // readings an hour or a day either side of `now`. Pin the clock to midday
  // UTC of the current day so those offsets stay on the day each test means,
  // whatever hour the suite runs (#4742: it failed every day from 00:00 to
  // 01:00 UTC). Only Date is faked; timers and fetch run as before.
  beforeEach(() => {
    const day = Math.floor(Date.now() / 1000 / DAY);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((day * DAY + DAY / 2) * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function seeded() {
    const h = createSqliteD1(migrations());
    return h;
  }
  const env = (h: ReturnType<typeof seeded>) =>
    ({ DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' }) as unknown as Env;

  it("fills the day's reference half and serves it through the shared reader", async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded();
    // A row the own-loans half wrote for an asset the reference does not follow.
    await refreshRateCurveForChain(h.d1 as D1Database, CHAIN, now);
    h.db
      .prepare(
        `INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, own_reason, computed_at)
         VALUES (?, ?, 30, ?, 'withheld', 'not-enough-loans', ?)`,
      )
      .run(CHAIN, DAI, Math.floor(now / DAY), now);
    expect(await recordReferenceReading(h.d1 as D1Database, CHAIN, readingAt(now), now)).toBe(10);

    const res = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${CHAIN}&asset=${USDC}`), env(h));
    const parsed = parseRateCurveAnswer(await res.json(), { chainId: CHAIN, asset: USDC });
    const t = (d: number) => parsed.reference.terms.find((x) => x.days === d)!;
    expect(t(90)).toMatchObject({ state: 'available', valueBps: 500, a24Bps: 510, a90Bps: 490, longBps: 490, longWindowDays: 90, weightBps: 4000, unusual: 'calm', readAt: now, block: 99 });
    expect(t(180)).toMatchObject({ state: 'available', a90Bps: null, longBps: 490, longWindowDays: 60 });
    expect(t(365)).toMatchObject({ state: 'unavailable', valueBps: null, weightBps: 4000 });
    // The own half of an asset with no loans was never computed, and says so.
    expect(parsed.ownLoans.terms.every((x) => x.state === 'not-computed' && x.leftOut === null)).toBe(true);

    const dai = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${CHAIN}&asset=${DAI}`), env(h));
    const pd = parseRateCurveAnswer(await dai.json(), { chainId: CHAIN, asset: DAI });
    expect(pd.reference.terms.find((x) => x.days === 30)).toMatchObject({ state: 'no-series', valueBps: null, readAt: now });
    expect(pd.ownLoans.terms.find((x) => x.days === 30)).toMatchObject({ state: 'withheld' });

    const hist = await handleRateCurveHistory(
      new Request(`https://x/rates/curve/history?chainId=${CHAIN}&asset=${WETH}&days=30&range=30d`),
      env(h),
    );
    const ph = parseRateCurveHistoryAnswer(await hist.json(), { chainId: CHAIN, asset: WETH, days: 30 });
    expect(ph.rows).toHaveLength(1);
    expect(ph.rows[0].reference).toMatchObject({ state: 'available', valueBps: 300, unusual: 'unusual' });
  });

  it('says unread, not no-series, for an asset a partial listing did not reach', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded();
    h.db
      .prepare(
        `INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, own_reason, ref_state, computed_at)
         VALUES (?, ?, 30, ?, 'withheld', 'not-enough-loans', 'not-recorded', ?)`,
      )
      .run(CHAIN, DAI, Math.floor(now / DAY), now);
    await recordReferenceReading(h.d1 as D1Database, CHAIN, { ...readingAt(now), seriesComplete: false, seriesNotListed: 3 }, now);
    const row = h.db
      .prepare('SELECT ref_state, ref_value_bps FROM rate_curve_daily WHERE asset = ? AND term_days = 30')
      .get(DAI) as Record<string, unknown>;
    expect(row).toEqual({ ref_state: 'unread', ref_value_bps: null });
  });

  it('carries a reference-only asset to the next day, so its latest answer is the new state', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded();
    const env0 = { DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    await recordReferenceReading(h.d1 as D1Database, CHAIN, readingAt(now - DAY), now - DAY);
    // Next day: the reference follows only USDC now; WETH has no loans.
    const next = readingAt(now);
    await recordReferenceReading(
      h.d1 as D1Database,
      CHAIN,
      { ...next, seriesAssets: [USDC], assets: next.assets.filter((a) => a.asset === USDC) },
      now,
    );
    const weth = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${CHAIN}&asset=${WETH}`), env0);
    const pw = parseRateCurveAnswer(await weth.json(), { chainId: CHAIN, asset: WETH });
    expect(pw.day).toBe(Math.floor(now / DAY));
    expect(pw.reference.terms.every((t) => t.state === 'no-series' && t.valueBps === null)).toBe(true);
    // The day after: no-series is not carried again, and the reference
    // being removed reaches USDC.
    await recordReferenceReading(h.d1 as D1Database, CHAIN, { kind: 'not-published', why: 'x' }, now + DAY);
    const usdc = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${CHAIN}&asset=${USDC}`), env0);
    const pu = parseRateCurveAnswer(await usdc.json(), { chainId: CHAIN, asset: USDC });
    expect(pu.day).toBe(Math.floor(now / DAY) + 1);
    expect(pu.reference.terms.every((t) => t.state === 'not-published')).toBe(true);
    const n = h.db.prepare('SELECT COUNT(*) AS n FROM rate_curve_daily WHERE asset = ? AND day = ?').get(WETH, Math.floor(now / DAY) + 1) as { n: number };
    expect(n.n).toBe(0);
  });

  it('advances the answer time when a later reading lands on a reference-only row', async () => {
    const now = nowAtLeastAnHourIntoTheDay();
    const h = seeded();
    await recordReferenceReading(h.d1 as D1Database, CHAIN, readingAt(now - 3600), now - 3600);
    await recordReferenceReading(h.d1 as D1Database, CHAIN, readingAt(now), now);
    const env0 = { DB: h.d1, RATE_CURVE_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const res = await handleRateCurve(new Request(`https://x/rates/curve?chainId=${CHAIN}&asset=${USDC}`), env0);
    expect(parseRateCurveAnswer(await res.json(), { chainId: CHAIN, asset: USDC }).asOf).toBe(now);
  });

  it("keeps the own-loans half when the reading lands, and the reading when the own half is rewritten", async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded();
    const day = Math.floor(now / DAY);
    h.db
      .prepare(
        `INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, own_reason, own_loans, computed_at)
         VALUES (?, ?, 30, ?, 'withheld', 'not-enough-loans', 3, ?)`,
      )
      .run(CHAIN, USDC, day, now);
    await recordReferenceReading(h.d1 as D1Database, CHAIN, readingAt(now), now);
    const row = h.db
      .prepare('SELECT own_state, own_loans, ref_state, ref_value_bps FROM rate_curve_daily WHERE asset = ? AND term_days = 30 AND day = ?')
      .get(USDC, day) as Record<string, unknown>;
    expect(row).toEqual({ own_state: 'withheld', own_loans: 3, ref_state: 'available', ref_value_bps: 500 });
  });

  it('keeps an earlier reading of the day when a later one is unread, and marks a day with none', async () => {
    const now = nowAtLeastAnHourIntoTheDay();
    const h = seeded();
    const day = Math.floor(now / DAY);
    await recordReferenceReading(h.d1 as D1Database, CHAIN, readingAt(now - 3600), now - 3600);
    h.db
      .prepare(
        `INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, ref_state, computed_at)
         VALUES (?, ?, 30, ?, 'withheld', 'not-recorded', ?)`,
      )
      .run(CHAIN, DAI, day, now);
    await recordReferenceReading(h.d1 as D1Database, CHAIN, { kind: 'unread', why: 'x' }, now);
    const state = (asset: string) =>
      (h.db.prepare('SELECT ref_state, ref_value_bps FROM rate_curve_daily WHERE asset = ? AND term_days = 30 AND day = ?').get(asset, day) as Record<string, unknown>);
    expect(state(USDC)).toEqual({ ref_state: 'available', ref_value_bps: 500 });
    expect(state(DAI)).toEqual({ ref_state: 'unread', ref_value_bps: null });

    await recordReferenceReading(h.d1 as D1Database, CHAIN, { kind: 'not-published', why: 'x' }, now);
    expect(state(USDC)).toEqual({ ref_state: 'not-published', ref_value_bps: null });
  });

  it('says unread, not no-series, for a followed asset past the reading cap', async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = seeded();
    const day = Math.floor(now / DAY);
    h.db
      .prepare(`INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, computed_at) VALUES (?, ?, 30, ?, 'withheld', ?)`)
      .run(CHAIN, DAI, day, now);
    const r = readingAt(now);
    await recordReferenceReading(h.d1 as D1Database, CHAIN, { ...r, seriesAssets: [...r.seriesAssets, DAI] }, now);
    const row = h.db.prepare('SELECT ref_state FROM rate_curve_daily WHERE asset = ? AND day = ?').get(DAI, day) as Record<string, unknown>;
    expect(row.ref_state).toBe('unread');
  });

  it('relabels rows written before the reading existed as not recorded', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const read = (f: string) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8');
    const at = names.indexOf('0150_rate_curve_reference_reading.sql');
    const h = createSqliteD1(names.slice(0, at).map(read));
    h.db
      .prepare(`INSERT INTO rate_curve_daily (chain_id, asset, term_days, day, own_state, computed_at) VALUES (?, ?, 30, 1, 'withheld', 1)`)
      .run(CHAIN, USDC);
    for (const f of names.slice(at)) h.db.exec(read(f));
    const row = h.db.prepare('SELECT ref_state FROM rate_curve_daily').get() as Record<string, unknown>;
    expect(row.ref_state).toBe('not-recorded');
  });
});
