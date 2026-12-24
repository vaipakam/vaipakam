import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { loadLastPair, parsePasted, readOpeningClass, saveLastPair } from './assets';
import { TLIQ, WETH } from './testOffer';

type Hex = `0x${string}`;
const DIAMOND: Hex = '0x9999999999999999999999999999999999999999';

function client(status: number, liquidity: () => number): PublicClient {
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => (functionName === 'getAssetPriceStatus' ? [status, 0n, 0] : liquidity())),
  } as unknown as PublicClient;
}

describe('an asset’s class, as the protocol reads it', () => {
  it('reports a distrusted price before asking about liquidity', async () => {
    expect(
      await readOpeningClass(
        client(2, () => 0),
        DIAMOND,
        WETH,
      ),
    ).toBe('distrusted');
  });
  it('reads liquid and illiquid from the liquidity probe', async () => {
    expect(
      await readOpeningClass(
        client(0, () => 0),
        DIAMOND,
        WETH,
      ),
    ).toBe('liquid');
    expect(
      await readOpeningClass(
        client(1, () => 1),
        DIAMOND,
        WETH,
      ),
    ).toBe('illiquid');
  });
  it('lets a read failure through rather than guessing a class', async () => {
    await expect(
      readOpeningClass(
        client(0, () => {
          throw new Error('rpc down');
        }),
        DIAMOND,
        WETH,
      ),
    ).rejects.toThrow('rpc down');
  });
  it('follows the probe a new loan records when the close-out probe answers differently', async () => {
    const disagreeing = (opening: number, closeOut: number) =>
      ({
        readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
          functionName === 'getAssetPriceStatus' ? [0, 0n, 0] : functionName === 'checkLiquidity' ? opening : closeOut,
        ),
      }) as unknown as PublicClient;
    expect(await readOpeningClass(disagreeing(1, 0), DIAMOND, WETH)).toBe('illiquid');
    expect(await readOpeningClass(disagreeing(0, 1), DIAMOND, WETH)).toBe('liquid');
  });
});

describe('a pasted address and the remembered pair', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('accepts an address of the right shape, checksummed, and nothing else', () => {
    expect(parsePasted(`  ${WETH.toLowerCase()} `)).toBe(WETH);
    expect(parsePasted('0x123')).toBeNull();
    expect(parsePasted('weth')).toBeNull();
  });
  it('keeps the pair per network and survives a blocked store', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    saveLastPair('t', 1, { lending: WETH, collateral: TLIQ });
    expect(loadLastPair('t', 1)).toEqual({ lending: WETH, collateral: TLIQ });
    expect(loadLastPair('t', 2)).toBeNull();
    store.set('t:3', '{"lending":"nope"}');
    expect(loadLastPair('t', 3)).toBeNull();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      },
    });
    expect(loadLastPair('t', 1)).toBeNull();
    expect(() => saveLastPair('t', 1, { lending: WETH, collateral: TLIQ })).not.toThrow();
  });
});
