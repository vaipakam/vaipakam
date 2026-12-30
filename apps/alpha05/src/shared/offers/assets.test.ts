import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { loadLastPair, parsePasted, readOpeningClass, saveLastPair } from './assets';
import { TLIQ, WETH } from './testOffer';

type Hex = `0x${string}`;
const DIAMOND: Hex = '0x9999999999999999999999999999999999999999';

const NONE = '0x0000000000000000000000000000000000000000';

/** A protocol whose `liquidityAnswer` is what `answer` gives. */
function client(answer: () => readonly [number, string]): PublicClient {
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName !== 'liquidityAnswer') throw new Error(functionName);
      return answer();
    }),
  } as unknown as PublicClient;
}

describe('an asset’s class, as the protocol reads it', () => {
  it('reads liquid and illiquid from the protocol’s own answer', async () => {
    expect(await readOpeningClass(client(() => [0, NONE]), DIAMOND, WETH)).toBe('liquid');
    expect(await readOpeningClass(client(() => [1, NONE]), DIAMOND, WETH)).toBe('illiquid');
  });
  it('is distrusted, never illiquid, while a price the answer rests on can’t be used', async () => {
    expect(await readOpeningClass(client(() => [1, WETH]), DIAMOND, WETH)).toBe('distrusted');
  });
  it('lets a read failure through rather than guessing a class', async () => {
    const down = client(() => {
      throw new Error('rpc down');
    });
    await expect(readOpeningClass(down, DIAMOND, WETH)).rejects.toThrow('rpc down');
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
