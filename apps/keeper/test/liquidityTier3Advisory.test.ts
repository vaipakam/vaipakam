/**
 * #2746 — the Tier-3 "battle-tested elsewhere" advisory requires evidence that
 * the asset is used as COLLATERAL elsewhere, and market presence cannot stand
 * in for it.
 */
import { describe, expect, it, vi } from 'vitest';
import { collateralListed, joinCollateralPools, tier3Verdict } from '../src/liquidityConfidence';

const TOKEN = '0x' + 'a'.repeat(40);
const pool = (over: Record<string, unknown>) => ({
  project: 'aave-v3',
  chain: 'Ethereum',
  pool: 'p1',
  tvlUsd: 50_000_000,
  underlyingTokens: ['0x' + 'A'.repeat(40)],
  ...over,
});

describe('#2746 Tier-3 collateral advisory', () => {
  it('CoinGecko alone never passes: the collateral listing is required', () => {
    expect(tier3Verdict(false, true, true)).toBe(false);
    expect(tier3Verdict(true, false, false)).toBe(false);
    expect(tier3Verdict(true, true, false)).toBe(true);
    expect(tier3Verdict(true, false, true)).toBe(true);
  });

  it('counts a curated pool that enables the asset as collateral', () => {
    const pools = joinCollateralPools({ data: [pool({})] }, [{ pool: 'p1', ltv: 0.8 }]);
    expect(collateralListed(pools, 'Ethereum', TOKEN, 10_000_000)).toBe(true);
  });

  it('a supply-only pool (LTV 0) is not a collateral listing', () => {
    const pools = joinCollateralPools({ data: [pool({})] }, [{ pool: 'p1', ltv: 0 }]);
    expect(collateralListed(pools, 'Ethereum', TOKEN, 10_000_000)).toBe(false);
  });

  it('a pool with no lendBorrow row has no stated LTV and is dropped', () => {
    const pools = joinCollateralPools({ data: [pool({})] }, [{ pool: 'other', ltv: 0.8 }]);
    expect(pools).toEqual([]);
  });

  it('Morpho Blue does not count: its LLTV is above zero by construction', () => {
    const pools = joinCollateralPools({ data: [pool({ project: 'morpho-blue' })] }, [{ pool: 'p1', ltv: 0.86 }]);
    expect(collateralListed(pools, 'Ethereum', TOKEN, 10_000_000)).toBe(false);
  });

  it('respects the chain and the TVL floor', () => {
    const pools = joinCollateralPools(
      { data: [pool({}), pool({ pool: 'p2', chain: 'Base', tvlUsd: 5_000_000 })] },
      [
        { pool: 'p1', ltv: 0.8 },
        { pool: 'p2', ltv: 0.8 },
      ],
    );
    expect(collateralListed(pools, 'Base', TOKEN, 10_000_000)).toBe(false);
    expect(collateralListed(pools, 'Arbitrum', TOKEN, 10_000_000)).toBe(false);
  });

  it('malformed responses yield no rows (fail closed)', () => {
    expect(joinCollateralPools(null, null)).toEqual([]);
    expect(joinCollateralPools({ data: 'x' }, [])).toEqual([]);
    expect(joinCollateralPools({ data: [pool({ tvlUsd: '1' })] }, [{ pool: 'p1', ltv: 0.8 }])).toEqual([]);
  });
});

/**
 * #4077 — the advisory reads DeFiLlama and CoinGecko only while each source's
 * shared switch allows it. A source off, or refused on a mainnet keeper for a
 * missing key, reads as a failed fetch: the advisory fails, so the tier is
 * held at 2. The rule itself is unchanged.
 */
describe('#4077 the Tier-3 advisory and the market-data switches', () => {
  const ASSET = ('0x' + 'a'.repeat(40)) as `0x${string}`;
  const listed = { data: [pool({})] };
  const lendBorrow = [{ pool: 'p1', ltv: 0.8 }];
  const market = { market_data: { market_cap: { usd: 2e9 }, total_volume: { usd: 1e8 } } };

  /** Fresh module per case: the advisory caches its reads for an hour. */
  async function advisory(env: Record<string, string>) {
    vi.resetModules();
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
      const url = String(input);
      calls.push({ url, headers: { ...init?.headers } });
      const body = url.endsWith('/pools') ? listed : url.endsWith('/lendBorrow') ? lendBorrow : market;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(' '));
    try {
      const mod = await import('../src/liquidityConfidence');
      const passed = await mod.battleTestedElsewhere(env as never, 1, ASSET);
      const unread = mod.stateUnreadSources(env as never);
      return { passed, calls, unread, lines };
    } finally {
      globalThis.fetch = real;
      console.log = log;
    }
  }

  it('with both sources off, as shipped, reads nothing, holds Tier 3 back and says why once', async () => {
    const r = await advisory({});
    expect(r.passed).toBe(false);
    expect(r.calls).toEqual([]);
    expect(r.unread).toBe(
      '[keeper] liq-confidence: Tier 3 is held back (no asset is raised to it, and one at it drops to 2) ' +
        'while a source its check needs is not read: DeFiLlama off (MARKET_DATA_DEFILLAMA_ENABLED unset); ' +
        'CoinGecko off (MARKET_DATA_COINGECKO_ENABLED unset)',
    );
  });

  it('with only CoinGecko off, the listing is read but the market signals fail', async () => {
    const r = await advisory({ MARKET_DATA_DEFILLAMA_ENABLED: 'true' });
    expect(r.passed).toBe(false);
    expect(r.calls.map((c) => c.url)).toEqual(['https://yields.llama.fi/pools', 'https://yields.llama.fi/lendBorrow']);
  });

  it('on a testnet keeper with both on and no key, reads the public APIs as before', async () => {
    const r = await advisory({ MARKET_DATA_DEFILLAMA_ENABLED: 'true', MARKET_DATA_COINGECKO_ENABLED: 'true' });
    expect(r.passed).toBe(true);
    expect(r.unread).toBeNull();
    expect(r.calls[2].url).toBe(`https://api.coingecko.com/api/v3/coins/ethereum/contract/${ASSET}`);
  });

  it('on a mainnet keeper, refuses a source with no key and reads nothing from it', async () => {
    const r = await advisory({
      MARKET_DATA_DEFILLAMA_ENABLED: 'true',
      MARKET_DATA_COINGECKO_ENABLED: 'true',
      RPC_ETH: 'https://eth.example',
    });
    expect(r.passed).toBe(false);
    expect(r.calls).toEqual([]);
    expect(r.unread).toContain('DeFiLlama refused: MARKET_DATA_DEFILLAMA_ENABLED is on but DEFILLAMA_API_KEY is unset');
  });

  it('with keys, reads the paid APIs and keeps the keys out of every log line', async () => {
    const r = await advisory({
      MARKET_DATA_DEFILLAMA_ENABLED: 'true',
      MARKET_DATA_COINGECKO_ENABLED: 'true',
      RPC_ETH: 'https://eth.example',
      DEFILLAMA_API_KEY: 'll-secret',
      COINGECKO_API_KEY: 'cg-secret',
    });
    expect(r.passed).toBe(true);
    expect(r.calls[0].url).toBe('https://pro-api.llama.fi/ll-secret/yields/pools');
    expect(r.calls[2]).toEqual({
      url: `https://pro-api.coingecko.com/api/v3/coins/ethereum/contract/${ASSET}`,
      headers: { 'x-cg-pro-api-key': 'cg-secret' },
    });
    expect(r.lines.join('\n')).not.toMatch(/secret/);
  });
});
