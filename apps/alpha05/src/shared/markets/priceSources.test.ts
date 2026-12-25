import { BaseError, ContractFunctionRevertedError, zeroAddress, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import { readPairSources, secondaryCheck } from './priceSources';

const A = '0x00000000000000000000000000000000000000aa' as const;
const B = '0x00000000000000000000000000000000000000bb' as const;
const FEED = `0x${'1'.repeat(64)}`;
const refused = () => Promise.reject(new BaseError('x', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'x' }) }));

function client(over: Record<string, unknown> = {}): PublicClient {
  const answers: Record<string, unknown> = {
    getPriceGuard: B,
    getAssetPriceStatus: [0, 200_000_000n, 8],
    crossCheckState: { feedId: FEED, readingCounts: true, diverging: false, muted: false, primaryUpdatedAt: 1_800_000_000n },
    secondaryReadings: [0, 4, 5],
    config: `0x${'0'.repeat(64)}`,
    secondaryState: 0,
    ...over,
  };
  return {
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      const a = answers[functionName];
      return a === undefined ? refused() : typeof a === 'function' ? a(...(args ?? [])) : a;
    },
  } as unknown as PublicClient;
}

describe('where a pair’s prices come from (#4531)', () => {
  it('lists the price, its time and each source that checks it', async () => {
    const r = await readPairSources(client(), A, A, B);
    expect(r.lending).toEqual({
      price: { value: 200_000_000n, decimals: 8 },
      state: 'priced',
      fromRate: false,
      marketHeld: false,
      updatedAt: 1_800_000_000n,
      checks: [
        { name: 'Pyth', says: 'agrees', onHold: null },
        { name: 'API3', says: 'agrees', onHold: null },
        { name: 'DIA', says: 'differs', onHold: null },
      ],
      checksUnread: false,
    });
  });
  it('a price the guard does not trust is no price, and names no cause', async () => {
    const r = await readPairSources(client({ getAssetPriceStatus: [2, 0n, 0] }), A, A, B);
    expect(r.lending).toMatchObject({ price: null, state: 'distrusted' });
  });
  it('what the guard does not answer is unread, never a price of nothing', async () => {
    const r = await readPairSources(client({ getAssetPriceStatus: undefined, crossCheckState: undefined, secondaryReadings: undefined }), A, A, B);
    expect(r.lending).toMatchObject({ price: null, state: 'unread', updatedAt: null, checks: [], checksUnread: true });
  });
  it('a source on hold stays listed with its answer, since a difference still blocks the price', async () => {
    const cross = { feedId: FEED, readingCounts: true, diverging: true, muted: true, primaryUpdatedAt: 1_800_000_000n };
    const r = await readPairSources(client({ crossCheckState: cross, secondaryState: (i: number) => (i === 1 ? 1 : 0) }), A, A, B);
    expect(r.lending.checks).toEqual([
      { name: 'Pyth', says: 'differs', onHold: 'cross' },
      { name: 'API3', says: 'agrees', onHold: 'second' },
      { name: 'DIA', says: 'differs', onHold: null },
    ]);
    expect(r.lending.checksUnread).toBe(false);
  });
  it('a second source whose standing is unread is not listed as if it counted', async () => {
    const r = await readPairSources(client({ secondaryState: undefined }), A, A, B);
    expect(r.lending.checks.map((k) => k.name)).toEqual(['Pyth']);
    expect(r.lending.checksUnread).toBe(true);
  });
  it('a token priced from a rate is cross-checked on the asset under it', async () => {
    const asked: unknown[] = [];
    const over = {
      config: FEED,
      rateBindingOf: { underlying: B, marketFeed: A },
      crossCheckState: (a: unknown) => {
        asked.push(a);
        return { feedId: FEED, readingCounts: true, diverging: false, muted: false, primaryUpdatedAt: 1n };
      },
    };
    const r = await readPairSources(client(over), A, A, A);
    expect(r.lending).toMatchObject({ fromRate: true, marketHeld: true });
    const alone = await readPairSources(client({ ...over, crossCheckState: undefined, rateBindingOf: { underlying: B, marketFeed: zeroAddress } }), A, A, A);
    expect(alone.lending).toMatchObject({ fromRate: true, marketHeld: false });
    expect(asked).toEqual([B, B]);
    const unread = await readPairSources(client({ ...over, rateBindingOf: undefined }), A, A, A);
    expect(unread.lending).toMatchObject({ fromRate: null, checksUnread: true, updatedAt: null });
  });
  it('a source that is not set for the asset is not listed', () => {
    expect([0, 1, 2, 3, 4, 5].map(secondaryCheck)).toEqual([null, null, 'none', 'none', 'agrees', 'differs']);
  });
});
