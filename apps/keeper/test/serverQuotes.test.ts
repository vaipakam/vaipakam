/**
 * The keeper's route building reads adapter indexes from the Diamond and
 * quotes each aggregator for its ADAPTER (#2468). The table it replaced
 * carried hand-kept indexes, quoted for the Diamond, and had no Base
 * Sepolia entry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeAbiParameters, type Address, type PublicClient } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { orchestrateServerQuotes, unquotedRoute } from '../src/serverQuotes';
import type { Env } from '../src/env';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const SELL = A(1);
const BUY = A(2);
const KEEPER = A(0xee);
const SWAP_TARGET = A(0x5a);
const BASE_SEPOLIA = 84532;
const MOCK = getDeployment(BASE_SEPOLIA)!.testnetMocks!.mockSwapAdapter as Address;

/** A Diamond listing `adapters` (address → adapterName), all enabled. */
function chain(adapters: [Address, string][], targetIsVenue = true, mockRestrictedTo: Address = A(0)): PublicClient {
  const names = new Map(adapters.map(([a, n]) => [a.toLowerCase(), n]));
  return {
    readContract: async (args: { address: Address; functionName: string }) => {
      switch (args.functionName) {
        case 'getSwapAdapters':
          return adapters.map(([a]) => a);
        case 'adapterName':
          return names.get(args.address.toLowerCase());
        case 'isSwapAdapterDisabled':
          return false;
        case 'getLiquidationConfig':
          return [0n, 600n, 0n];
        case 'VENUE':
          return targetIsVenue ? SWAP_TARGET : A(0xbad);
        // The testnet mock: live, unrestricted, 1:1, funded.
        case 'shouldRevert':
          return false;
        case 'restrictedTo':
          return mockRestrictedTo;
        case 'outputMultiplierBps':
          return 10_000n;
        case 'tokenUsdPrice8':
          return 0n;
        case 'balanceOf':
          return 10n ** 30n;
        default:
          throw new Error(`unexpected read ${args.functionName}`);
      }
    },
    call: async () => {
      throw new Error('no quoter on this chain');
    },
  } as unknown as PublicClient;
}

const sale = { sellToken: SELL, buyToken: BUY, sellAmount: 10n ** 18n };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('orchestrateServerQuotes (#2468)', () => {
  it('builds a Base Sepolia route through the testnet mock at its ON-CHAIN index', async () => {
    // The mock sits at index 1 behind an adapter this module cannot name.
    const client = chain([
      [A(0xab), 'SomethingElse'],
      [MOCK, 'Mock'],
    ]);
    const out = await orchestrateServerQuotes({} as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(out.calls).toEqual([{ adapterIdx: 1n, data: '0x' }]);
    expect(out.ranked.map((r) => r.kind)).toEqual(['testnetMock']);
  });

  it('names each ranked quote\'s adapter, for a seller outside the Diamond (#2734)', async () => {
    const client = chain([
      [A(0xab), 'SomethingElse'],
      [MOCK, 'Mock'],
    ]);
    const out = await orchestrateServerQuotes({} as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(out.ranked.map((r) => r.adapter)).toEqual([MOCK]);
  });

  it('checks the testnet mock pays the seller it names, not the Diamond (#2734)', async () => {
    const LIQUIDATOR = A(0x11);
    // A mock restricted to the liquidator pays it and nobody else.
    const client = chain([[MOCK, 'Mock']], true, LIQUIDATOR);
    const forDiamond = await orchestrateServerQuotes({} as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(forDiamond.ranked).toEqual([]);
    const forLiquidator = await orchestrateServerQuotes({} as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      seller: LIQUIDATOR,
      ...sale,
    });
    expect(forLiquidator.ranked.map((r) => r.adapter)).toEqual([MOCK]);
  });

  it('quotes 0x for ITS ADAPTER with the keeper as origin, at the index the Diamond lists', async () => {
    const zeroEx = A(0x0e);
    const client = chain([
      [MOCK, 'Mock'],
      [zeroEx, 'ZeroEx'],
    ]);
    const seen: URL[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      seen.push(new URL(url));
      return new Response(
        JSON.stringify({ transaction: { to: SWAP_TARGET, data: '0xabcd' }, buyAmount: '5' }),
        { status: 200 },
      );
    });
    const out = await orchestrateServerQuotes({ ZEROEX_API_KEY: 'k' } as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      txOrigin: KEEPER,
      ...sale,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].searchParams.get('taker')).toBe(zeroEx);
    expect(seen[0].searchParams.get('txOrigin')).toBe(KEEPER);
    // The protocol's own slippage ceiling, read from the Diamond.
    expect(seen[0].searchParams.get('slippageBps')).toBe('600');
    const zx = out.ranked.find((r) => r.kind === 'zeroex')!;
    expect(zx.call.adapterIdx).toBe(1n);
    const [target] = decodeAbiParameters([{ type: 'address' }, { type: 'bytes' }], zx.call.data);
    expect(target).toBe(SWAP_TARGET);
  });

  it('does not ask 0x without an origin, and says why', async () => {
    const client = chain([[A(0x0e), 'ZeroEx']]);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const out = await orchestrateServerQuotes({ ZEROEX_API_KEY: 'k' } as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(out.calls).toEqual([]);
    expect(out.failed).toEqual(['zeroex:origin-bound']);
    expect(out.noQuote).toBe('unreachable');
  });

  describe('what a 0x answer that is not a usable quote is called (#2480 r5)', () => {
    const zeroEx = A(0x0e);
    const ask = async (body: unknown, targetIsVenue = true) => {
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status: 200 }));
      return orchestrateServerQuotes({ ZEROEX_API_KEY: 'k' } as Env, chain([[zeroEx, 'ZeroEx']], targetIsVenue), {
        chainId: BASE_SEPOLIA,
        diamond: DIAMOND,
        txOrigin: KEEPER,
        ...sale,
      });
    };

    it('a swap target the adapter does not allow is its own outcome, not a decline', async () => {
      const out = await ask({ transaction: { to: SWAP_TARGET, data: '0xabcd' }, buyAmount: '5' }, false);
      expect(out.calls).toEqual([]);
      expect(out.failed).toEqual(['zeroex:target-not-allowed']);
      expect(out.noQuote).toBe('declined');
      expect(out.marketDeclined).toBe(false);
    });

    it("an explicit no-liquidity answer is a decline", async () => {
      const out = await ask({ liquidityAvailable: false });
      expect(out.failed).toEqual(['zeroex:declined']);
      expect(out.noQuote).toBe('declined');
      expect(out.marketDeclined).toBe(true);
      // Only an aggregator is listed: no venue can be called without a quote.
      expect(out.bareRoute).toBeNull();
    });

    it('a body that is neither is unanswered, not a market fact', async () => {
      const out = await ask({});
      expect(out.failed).toEqual(['zeroex:unanswered']);
      expect(out.noQuote).toBe('unanswered');
      expect(out.marketDeclined).toBe(false);
    });

    it('beside a silent venue, one that needs no quote still has a real route; not when the list was not read whole (#4960)', async () => {
      vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 }));
      const over = async (adapters: [Address, string][], broken?: Address) => {
        const base = chain(adapters, true, A(0xbad));
        const client = {
          ...base,
          readContract: async (a: { address: Address; functionName: string; args?: readonly unknown[] }) => {
            if (a.functionName === 'adapterName' && a.address === broken) throw new Error('rpc down');
            return (base.readContract as (x: unknown) => Promise<unknown>)(a);
          },
        } as unknown as PublicClient;
        return orchestrateServerQuotes({ ZEROEX_API_KEY: 'k' } as Env, client, { chainId: BASE_SEPOLIA, diamond: DIAMOND, txOrigin: KEEPER, ...sale });
      };
      const whole = await over([[zeroEx, 'ZeroEx'], [MOCK, 'Mock']]);
      expect(whole.failed).toContain('zeroex:unanswered');
      expect(whole.marketDeclined).toBe(false);
      expect(whole.bareRoute?.adapterIdx).toBe(1n);
      const part = await over([[zeroEx, 'ZeroEx'], [MOCK, 'Mock'], [A(0xcc), 'x']], A(0xcc));
      expect(part.failed.some((f) => f.startsWith('roster-'))).toBe(true);
      expect(part.bareRoute).toBeNull();
    });
  });

  it('says an enabled adapter it cannot name exists, rather than dropping it', async () => {
    const client = chain([[A(0xab), 'SomeNewVenue']]);
    const out = await orchestrateServerQuotes({} as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(out.calls).toEqual([]);
    expect(out.failed).toEqual(['unrecognized-adapters:1']);
    expect(out.noQuote).toBe('unreachable');
  });

  it('says no adapter is enabled, rather than an empty failure list', async () => {
    const out = await orchestrateServerQuotes({} as Env, chain([]), {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(out.calls).toEqual([]);
    expect(out.failed).toEqual(['no-enabled-adapters']);
  });

  it('reports an unreadable roster instead of throwing, without the RPC URL', async () => {
    const client = {
      readContract: async () => {
        throw new Error('HTTP request failed. URL: https://rpc.example/v2/SECRET_KEY');
      },
    } as unknown as PublicClient;
    const out = await orchestrateServerQuotes({} as Env, client, {
      chainId: BASE_SEPOLIA,
      diamond: DIAMOND,
      ...sale,
    });
    expect(out.calls).toEqual([]);
    expect(out.failed[0]).toMatch(/^roster-unread:/);
    expect(out.noQuote).toBe('unread');
    expect(out.failed[0]).not.toContain('SECRET_KEY');
  });
});

describe('unquotedRoute (#4960)', () => {
  const slot = (kind: string, idx: number, askability = 'askable') => ({ kind, askability, slot: { idx } }) as never;
  it('names a venue that needs no quote, at its own index, and never one that cannot be asked', () => {
    expect(unquotedRoute([slot('zeroex', 0), slot('univ3', 4)])?.adapterIdx).toBe(4n);
    expect(unquotedRoute([slot('testnetMock', 2)])?.adapterIdx).toBe(2n);
    expect(unquotedRoute([slot('zeroex', 0), slot('univ3', 4, 'unread')])).toBeNull();
  });
});
