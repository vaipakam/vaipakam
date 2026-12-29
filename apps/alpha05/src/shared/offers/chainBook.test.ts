import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { OFFER_TYPE_LENDER } from '../positions/model';
import type { SingleOffer } from './acceptTerms';

const BORROWER_TYPE = OFFER_TYPE_LENDER === 0 ? 1 : 0;
const DIAMOND = '0x7777777777777777777777777777777777777777' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;

function offer(id: bigint, over: Partial<SingleOffer> = {}): SingleOffer {
  return {
    id,
    positionTokenId: 0n,
    creator: '0x1111111111111111111111111111111111111111',
    offerType: OFFER_TYPE_LENDER,
    assetType: 0,
    collateralKind: 'single',
    collateralAssetType: 0,
    lendingAsset: '0x2222222222222222222222222222222222222222',
    collateralAsset: '0x3333333333333333333333333333333333333333',
    amount: 100n,
    amountMax: 100n,
    amountFilled: 0n,
    interestRateBps: 500n,
    interestRateBpsMax: 500n,
    collateralAmount: 50n,
    collateralAmountMax: 80n,
    collateralAmountFilled: 0n,
    durationDays: 30n,
    dueBy: 0n,
    tokenId: 0n,
    collateralTokenId: 0n,
    quantity: 0n,
    collateralQuantity: 0n,
    prepayAsset: ZERO,
    useFullTermInterest: false,
    allowsPartialRepay: false,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    parallelSaleOrderHash: '0x00',
    periodicInterestCadence: 0,
    fillMode: 0,
    lifecycleFlex: 0,
    expiresAt: 0n,
    createdAt: 0n,
    accepted: false,
    creatorFull: false,
    ...over,
  };
}

const offers = new Map<bigint, SingleOffer>();
const blocks: (bigint | undefined)[] = [];
vi.mock('./reads', () => ({
  readOffer: async (_c: unknown, _d: unknown, id: bigint, b?: { blockNumber: bigint }) => {
    blocks.push(b?.blockNumber);
    const o = offers.get(id);
    if (!o) throw new Error('unreadable');
    return o;
  },
}));

const { chainBookRow, readChainBook } = await import('./chainBook');

function client(ids: bigint[], linked: Record<string, bigint>, takeover: Record<string, bigint>) {
  const asked: string[] = [];
  const c = {
    getBlockNumber: async () => 42n,
    readContract: async ({ functionName, args, blockNumber }: { functionName: string; args?: bigint[]; blockNumber?: bigint }) => {
      asked.push(`${functionName}@${blockNumber}`);
      if (functionName === 'getActiveOffersCount') return BigInt(ids.length);
      if (functionName === 'getActiveOffersPaginated') {
        const [off, lim] = args as [bigint, bigint];
        return ids.slice(Number(off), Number(off + lim));
      }
      const id = (args as bigint[])[0].toString();
      if (functionName === 'getOfferLinkedLoanId') return linked[id] ?? 0n;
      if (functionName === 'getTakeoverOfferLoan') return takeover[id] ?? 0n;
      throw new Error(`unexpected ${functionName}`);
    },
  };
  return { c: c as unknown as PublicClient, asked };
}

describe('chainBookRow', () => {
  it('states what only the index knows as unknown, and reads a refinance request from its target', () => {
    const lend = chainBookRow(offer(1n));
    expect(lend.moved).toBeNull();
    expect(lend.makerTerms).toBe('unknown');
    expect(lend.kind).toBe('plain');
    // A lender offer's collateral is one amount.
    expect(lend).toMatchObject({ collateralAmountMax: 50n });
    const refi = chainBookRow(offer(2n, { offerType: BORROWER_TYPE, refinanceTargetLoanId: 9n }));
    expect(refi.kind).toBe('refinance');
    expect(refi).toMatchObject({ collateralAmountMax: 80n });
  });
});

describe('readChainBook', () => {
  it('reads newest first at one block, leaves out bound offers and counts what it could not read', async () => {
    offers.clear();
    blocks.length = 0;
    for (const id of [1n, 2n, 3n, 4n]) offers.set(id, offer(id, { offerType: id === 3n ? BORROWER_TYPE : OFFER_TYPE_LENDER }));
    // Offer 5 is listed but its record cannot be read.
    const { c, asked } = client([2n, 5n, 1n, 4n, 3n], { '4': 7n }, { '3': 8n });
    const book = await readChainBook(c, DIAMOND);
    expect(book.block).toBe(42n);
    expect(book.total).toBe(5n);
    expect(book.rows.map((r) => r.id)).toEqual([2n, 1n]);
    expect(book.heldBack).toBe(2);
    expect(book.unread).toBe(1);
    expect(book.notRead).toBe(0n);
    expect(book.oldestRead).toBe(1n);
    // Every read is pinned to the one block.
    expect(asked.every((a) => a.endsWith('@42'))).toBe(true);
    expect(blocks.every((b) => b === 42n)).toBe(true);
    // A lender offer is never a takeover request, so its record is not read.
    expect(asked.filter((a) => a.startsWith('getTakeoverOfferLoan'))).toHaveLength(1);
  });

  it('reads only the newest offers up to the cap and says how many it did not reach', async () => {
    offers.clear();
    for (const id of [1n, 2n, 3n, 4n]) offers.set(id, offer(id));
    const { c } = client([1n, 2n, 3n, 4n], {}, {});
    const book = await readChainBook(c, DIAMOND, 2);
    expect(book.rows.map((r) => r.id)).toEqual([4n, 3n]);
    expect(book.notRead).toBe(2n);
  });
});
