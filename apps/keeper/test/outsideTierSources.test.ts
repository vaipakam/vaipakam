/**
 * The outside checks on a top-tier asset (approved confidence-tier rule,
 * rule 6): what counts as a clear answer from each source, the switches
 * (#4077), and the silence record. Security's tests are marked (S).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  coinGeckoAnswer,
  collateralEnvelopeProblem,
  collateralListed,
  countsAsOff,
  holdingSources,
  joinCollateralPools,
  newSourceTally,
  nextSourceAnswer,
  SILENT_AFTER_SEC,
  tallyReadings,
  type OutsideReading,
} from '../src/outsideTierSources';

const TOKEN = '0x' + 'a'.repeat(40);
const pool = (over: Record<string, unknown>) => ({
  project: 'aave-v3',
  chain: 'Ethereum',
  pool: 'p1',
  tvlUsd: 50_000_000,
  underlyingTokens: ['0x' + 'A'.repeat(40)],
  ...over,
});

/** The join over a well-formed envelope (a null here is a test bug). */
function joined(poolsBody: unknown, lendBorrowBody: unknown) {
  const pools = joinCollateralPools(poolsBody, lendBorrowBody);
  if (pools === null) throw new Error('expected a well-formed envelope');
  return pools;
}

describe('DeFiLlama: what a collateral listing is', () => {
  it('counts a curated pool that enables the asset as collateral', () => {
    const pools = joined({ data: [pool({})] }, [{ pool: 'p1', ltv: 0.8 }]);
    expect(collateralListed(pools, 'Ethereum', TOKEN, 10_000_000)).toBe(true);
  });

  it('a supply-only pool (LTV 0) is not a collateral listing', () => {
    const pools = joined({ data: [pool({})] }, [{ pool: 'p1', ltv: 0 }]);
    expect(collateralListed(pools, 'Ethereum', TOKEN, 10_000_000)).toBe(false);
  });

  it('a pool with no lendBorrow row has no stated LTV and is dropped', () => {
    const pools = joined({ data: [pool({})] }, [{ pool: 'other', ltv: 0.8 }]);
    expect(pools).toEqual([]);
  });

  it('Morpho Blue does not count: its LLTV is above zero by construction', () => {
    const pools = joined({ data: [pool({ project: 'morpho-blue' })] }, [{ pool: 'p1', ltv: 0.86 }]);
    expect(collateralListed(pools, 'Ethereum', TOKEN, 10_000_000)).toBe(false);
  });

  it('respects the chain and the TVL floor', () => {
    const pools = joined(
      { data: [pool({}), pool({ pool: 'p2', chain: 'Base', tvlUsd: 5_000_000 })] },
      [
        { pool: 'p1', ltv: 0.8 },
        { pool: 'p2', ltv: 0.8 },
      ],
    );
    expect(collateralListed(pools, 'Base', TOKEN, 10_000_000)).toBe(false);
    expect(collateralListed(pools, 'Arbitrum', TOKEN, 10_000_000)).toBe(false);
  });

  it('a malformed envelope is missing evidence (null), never an empty list', () => {
    expect(joinCollateralPools(null, null)).toBeNull();
    expect(joinCollateralPools({ data: 'x' }, [])).toBeNull();
    expect(joinCollateralPools({ status: 'error', message: 'rate limited' }, [])).toBeNull();
    expect(joinCollateralPools({ status: 'error', data: [] }, [])).toBeNull();
    expect(joinCollateralPools({ data: [] }, { error: 'down' })).toBeNull();
    expect(collateralEnvelopeProblem({ status: 'error' }, [])).toBe('pools status is not success');
    expect(collateralEnvelopeProblem({ status: 'success', data: [] }, [])).toBeNull();
  });

  it('a malformed row inside a well-formed envelope is dropped', () => {
    expect(joinCollateralPools({ data: [pool({ tvlUsd: '1' })] }, [{ pool: 'p1', ltv: 0.8 }])).toEqual([]);
  });
});

describe('CoinGecko: what a clear answer is', () => {
  const body = (mc: number, v: number) => ({ market_data: { market_cap: { usd: mc }, total_volume: { usd: v } } });
  it('for when either figure reaches its threshold, against when both are under', () => {
    expect(coinGeckoAnswer(200, body(2e9, 1), 1e9, 5e7).answer).toBe('for');
    expect(coinGeckoAnswer(200, body(1, 6e7), 1e9, 5e7).answer).toBe('for');
    expect(coinGeckoAnswer(200, body(1, 1), 1e9, 5e7).answer).toBe('against');
  });
  it('a 404 is a clear answer against: no such token on the network', () => {
    expect(coinGeckoAnswer(404, null, 1e9, 5e7).answer).toBe('against');
  });
  it('a 429, a 5xx or a body without the figures is no answer', () => {
    expect(coinGeckoAnswer(429, null, 1e9, 5e7).answer).toBe('none');
    expect(coinGeckoAnswer(503, null, 1e9, 5e7).answer).toBe('none');
    expect(coinGeckoAnswer(200, { market_data: {} }, 1e9, 5e7).answer).toBe('none');
  });
});

describe('what holds a tier back', () => {
  const r = (source: 'defillama' | 'coingecko', asked: boolean, answer: OutsideReading['answer']): OutsideReading => ({
    source,
    asked,
    answer,
    detail: '',
  });
  it('only a clear answer against from a source that was asked', () => {
    expect(holdingSources([r('defillama', true, 'against'), r('coingecko', true, 'for')])).toEqual(['defillama']);
    expect(holdingSources([r('defillama', false, 'against')])).toEqual([]);
  });
  it('(S) every source failing at once holds nothing back', () => {
    expect(holdingSources([r('defillama', true, 'none'), r('coingecko', true, 'none')])).toEqual([]);
  });
});

describe('a silent source counts as off after 7 days (S)', () => {
  const T0 = 1_800_000_000;
  const fresh = { source: 'coingecko' as const, last_answer_ts: T0 - 10, silent_since_ts: null };
  const silent = nextSourceAnswer(fresh, { asked: 3, answered: 0 }, T0);

  it('starts the silence at the first unanswered ask and keeps it', () => {
    expect(silent.silent_since_ts).toBe(T0);
    expect(nextSourceAnswer(silent, { asked: 1, answered: 0 }, T0 + 99).silent_since_ts).toBe(T0);
    // A run that did not ask the source changes nothing.
    expect(nextSourceAnswer(silent, { asked: 0, answered: 0 }, T0 + 99)).toBe(silent);
  });
  it('is not off a second before 7 days, and is off at 7 days and after', () => {
    expect(countsAsOff(silent, T0 + SILENT_AFTER_SEC - 1)).toBe(false);
    expect(countsAsOff(silent, T0 + SILENT_AFTER_SEC)).toBe(true);
    expect(countsAsOff(silent, T0 + SILENT_AFTER_SEC + 1)).toBe(true);
  });
  it('one clear answer, for or against, ends the silence', () => {
    const back = nextSourceAnswer(silent, { asked: 2, answered: 1 }, T0 + SILENT_AFTER_SEC + 5);
    expect(back).toMatchObject({ silent_since_ts: null, last_answer_ts: T0 + SILENT_AFTER_SEC + 5 });
    expect(countsAsOff(back, T0 + 30 * 86_400)).toBe(false);
  });
  it('counts only the sources asked', () => {
    const t = newSourceTally();
    tallyReadings(t, [
      { source: 'defillama', asked: false, answer: 'none', detail: '' },
      { source: 'coingecko', asked: true, answer: 'none', detail: '' },
    ]);
    expect(t).toEqual({ defillama: { asked: 0, answered: 0 }, coingecko: { asked: 1, answered: 0 } });
  });
});

/**
 * #4077 with the approved rule: each source is read only while its switch
 * allows it; a source off, or refused on a mainnet keeper for a missing key,
 * is not asked, and holds nothing back.
 */
describe('the outside reads and the market-data switches', () => {
  const ASSET = ('0x' + 'a'.repeat(40)) as `0x${string}`;
  const lendBorrow = [{ pool: 'p1', ltv: 0.8 }];

  /** Fresh module per case: the reads are cached. */
  async function readings(
    env: Record<string, string>,
    opts: { listed?: boolean; market?: unknown; cgStatus?: number; fail?: boolean } = {},
  ) {
    vi.resetModules();
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
      const url = String(input);
      calls.push({ url, headers: { ...init?.headers } });
      if (opts.fail) throw new Error(`connect failed ${url}`);
      if (url.endsWith('/pools')) return new Response(JSON.stringify({ data: opts.listed === false ? [] : [pool({})] }));
      if (url.endsWith('/lendBorrow')) return new Response(JSON.stringify(lendBorrow));
      const market = opts.market ?? { market_data: { market_cap: { usd: 2e9 }, total_volume: { usd: 1e8 } } };
      return new Response(JSON.stringify(market), { status: opts.cgStatus ?? 200 });
    }) as typeof fetch;
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      const mod = await import('../src/outsideTierSources');
      const rs = await mod.readOutsideSources(env as never, 1, ASSET);
      return { rs, calls, lines, held: mod.holdingSources(rs) };
    } finally {
      globalThis.fetch = real;
      console.log = log;
    }
  }

  it('with both sources off, as shipped, asks nothing and holds nothing back', async () => {
    const r = await readings({});
    expect(r.calls).toEqual([]);
    expect(r.rs.map((x) => x.asked)).toEqual([false, false]);
    expect(r.held).toEqual([]);
  });

  it('on a testnet keeper with both on and no key, reads the public APIs', async () => {
    const r = await readings({ MARKET_DATA_DEFILLAMA_ENABLED: 'true', MARKET_DATA_COINGECKO_ENABLED: 'true' });
    expect(r.calls.map((c) => c.url)).toEqual([
      'https://yields.llama.fi/pools',
      'https://yields.llama.fi/lendBorrow',
      `https://api.coingecko.com/api/v3/coins/ethereum/contract/${ASSET}`,
    ]);
    expect(r.rs.map((x) => x.answer)).toEqual(['for', 'for']);
    expect(r.held).toEqual([]);
  });

  it('(S) a clear answer against from one source holds the asset back', async () => {
    const r = await readings(
      { MARKET_DATA_DEFILLAMA_ENABLED: 'true', MARKET_DATA_COINGECKO_ENABLED: 'true' },
      { listed: false },
    );
    expect(r.held).toEqual(['defillama']);
    const cg = await readings({ MARKET_DATA_COINGECKO_ENABLED: 'true' }, { cgStatus: 404 });
    expect(cg.held).toEqual(['coingecko']);
  });

  it('(S) every source failing at once is no answer and holds nothing back', async () => {
    const r = await readings({ MARKET_DATA_DEFILLAMA_ENABLED: 'true', MARKET_DATA_COINGECKO_ENABLED: 'true' }, { fail: true });
    expect(r.rs.map((x) => [x.asked, x.answer])).toEqual([
      [true, 'none'],
      [true, 'none'],
    ]);
    expect(r.held).toEqual([]);
  });

  it('(S) a 200 carrying an error object is no answer, holds nothing back, and is not kept as an answer', async () => {
    vi.resetModules();
    const real = globalThis.fetch;
    const realNow = Date.now;
    let now = 1_800_000_000_000;
    let poolsBody: unknown = { status: 'error', message: 'upstream unavailable' };
    let poolsFetches = 0;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/pools')) {
        poolsFetches += 1;
        return new Response(JSON.stringify(poolsBody));
      }
      return new Response(JSON.stringify(lendBorrow));
    }) as typeof fetch;
    Date.now = () => now;
    try {
      const mod = await import('../src/outsideTierSources');
      const env = { MARKET_DATA_DEFILLAMA_ENABLED: 'true' } as never;
      const first = await mod.readOutsideSources(env, 1, ASSET);
      expect(first[0]).toMatchObject({ source: 'defillama', asked: true, answer: 'none' });
      expect(first[0].detail).toMatch(/malformed response \(pools status is not success\)/);
      expect(mod.holdingSources(first)).toEqual([]);
      // Well inside the hour an answer is kept, but past the failure TTL: the
      // malformed read was not kept as an answer, so the source is asked again.
      poolsBody = { status: 'success', data: [pool({})] };
      now += 11 * 60 * 1000;
      const second = await mod.readOutsideSources(env, 1, ASSET);
      expect(poolsFetches).toBe(2);
      expect(second[0].answer).toBe('for');
    } finally {
      globalThis.fetch = real;
      Date.now = realNow;
    }
  });

  it('on a mainnet keeper, refuses a source with no key and asks nothing of it', async () => {
    const r = await readings({
      MARKET_DATA_DEFILLAMA_ENABLED: 'true',
      MARKET_DATA_COINGECKO_ENABLED: 'true',
      RPC_ETH: 'https://eth.example',
    });
    expect(r.calls).toEqual([]);
    expect(r.rs[0].detail).toContain('DeFiLlama refused: MARKET_DATA_DEFILLAMA_ENABLED is on but DEFILLAMA_API_KEY is unset');
    expect(r.held).toEqual([]);
  });

  it('does not ask about a network the source does not map', async () => {
    vi.resetModules();
    const mod = await import('../src/outsideTierSources');
    const rs = await mod.readOutsideSources({ MARKET_DATA_DEFILLAMA_ENABLED: 'true', MARKET_DATA_COINGECKO_ENABLED: 'true' } as never, 84532, ASSET);
    expect(rs.map((x) => x.asked)).toEqual([false, false]);
  });

  it('with keys, reads the paid APIs and keeps the keys out of every reading and log line', async () => {
    const r = await readings(
      {
        MARKET_DATA_DEFILLAMA_ENABLED: 'true',
        MARKET_DATA_COINGECKO_ENABLED: 'true',
        RPC_ETH: 'https://eth.example',
        DEFILLAMA_API_KEY: 'll-secret',
        COINGECKO_API_KEY: 'cg-secret',
      },
      { fail: true },
    );
    expect(r.calls[0].url).toBe('https://pro-api.llama.fi/ll-secret/yields/pools');
    expect(r.calls[2]).toEqual({
      url: `https://pro-api.coingecko.com/api/v3/coins/ethereum/contract/${ASSET}`,
      headers: { 'x-cg-pro-api-key': 'cg-secret' },
    });
    expect(JSON.stringify(r.rs) + r.lines.join('\n')).not.toMatch(/secret/);
  });
});
