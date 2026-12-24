import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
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
    isRatePriced: false,
    ...over,
  };
  return { readContract: async ({ functionName }: { functionName: string }) => (functionName in answers && answers[functionName] !== undefined ? answers[functionName] : refused()) } as unknown as PublicClient;
}

describe('where a pair’s prices come from (#4531)', () => {
  it('lists the price, its time and each source that checks it', async () => {
    const r = await readPairSources(client(), A, A, B);
    expect(r.lending).toEqual({
      price: { value: 200_000_000n, decimals: 8 },
      state: 'priced',
      fromRate: false,
      updatedAt: 1_800_000_000n,
      checks: [{ name: 'Pyth', says: 'agrees' }, { name: 'API3', says: 'agrees' }, { name: 'DIA', says: 'differs' }],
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
  it('a source that is not set for the asset is not listed', () => {
    expect([0, 1, 2, 3, 4, 5].map(secondaryCheck)).toEqual([null, null, 'none', 'none', 'agrees', 'differs']);
  });
});
