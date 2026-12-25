import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { OFFER_TYPE_LENDER } from '../positions/model';
import type { IndexerClient } from '../reads/world/indexerClient';

const ASSET = '0x2222222222222222222222222222222222222222' as const;
const DIAMOND = '0x7777777777777777777777777777777777777777' as const;
const BORROWER = OFFER_TYPE_LENDER === 0 ? 1 : 0;

let chainBook: (() => Promise<unknown>) | null = null;
let chainReads = 0;
vi.mock('../offers/chainBook', () => ({
  readChainBook: async () => {
    chainReads += 1;
    return chainBook!();
  },
}));
const { readRequestIds } = await import('./reads');

const request = (id: bigint) => ({ id, offerType: BORROWER, assetType: 0, collateralAssetType: 0, lendingAsset: ASSET });
const book = (ids: bigint[], notRead = 0n) => async () => ({ rows: ids.map(request), notRead, unread: 0 });
const index = (ids: number[]) =>
  ({ getJson: async () => ({ offers: ids.map((offerId) => ({ offerId, offerType: BORROWER, assetType: 0, collateralAssetType: 0, createdAt: 1000 + offerId })), nextBefore: null }) }) as unknown as IndexerClient;
const down = { getJson: async () => Promise.reject(new Error('no answer')) } as unknown as IndexerClient;
const c = {} as PublicClient;
const ask = (i: IndexerClient, mayMiss: boolean) => readRequestIds(i, 84532, c, DIAMOND, ASSET, mayMiss);

beforeEach(() => {
  chainReads = 0;
  chainBook = book([]);
});

describe('readRequestIds', () => {
  it('takes the index alone while it holds all records', async () => {
    expect(await ask(index([3, 1]), false)).toEqual({ source: 'index', ids: [1n, 3n], partial: false, indexError: null });
    expect(chainReads).toBe(0);
  });

  it('adds the chain\u2019s requests while the index may miss some, each once, oldest first', async () => {
    chainBook = book([9n, 3n, 7n]);
    expect(await ask(index([3, 1]), true)).toEqual({ source: 'both', ids: [1n, 3n, 7n, 9n], partial: false, indexError: null });
    chainBook = book([9n], 4n);
    expect((await ask(index([3]), true)).partial).toBe(true);
  });

  it('keeps the index\u2019s list when the chain does not answer', async () => {
    chainBook = async () => Promise.reject(new Error('rpc'));
    expect(await ask(index([3]), true)).toEqual({ source: 'index', ids: [3n], partial: false, indexError: null });
  });

  it('reads the chain when the index does not answer', async () => {
    chainBook = book([5n]);
    expect(await ask(down, false)).toEqual({ source: 'chain', ids: [5n], partial: true, indexError: 'no answer' });
  });
});
