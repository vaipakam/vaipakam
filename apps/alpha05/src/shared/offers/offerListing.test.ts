import { BaseError, ContractFunctionRevertedError, toFunctionSelector, type AbiFunction } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { OfferParallelSaleFacetABI } from '@vaipakam/contracts/abis';
import { OFFER_LISTING_ABI, readOfferListing } from './offerListing';

const DIAMOND = `0x${'d1'.repeat(20)}` as const;
const SELLER = `0x${'5e'.repeat(20)}` as const;
const NO_HASH = `0x${'00'.repeat(32)}` as const;
const HASH = `0x${'ab'.repeat(32)}` as const;
const reader = (answer: () => Promise<unknown>) => {
  const readContract = vi.fn(answer);
  return { c: { readContract } as unknown as Parameters<typeof readOfferListing>[0], readContract };
};
const at = (c: Parameters<typeof readOfferListing>[0], parallelSaleOrderHash: `0x${string}` = HASH) => readOfferListing(c, DIAMOND, { id: 7n, parallelSaleOrderHash });

describe('a listing posted on an offer', () => {
  it('is the exported view, result included', () => {
    const exported = (OfferParallelSaleFacetABI as readonly { type: string; name?: string }[]).find((x) => x.type === 'function' && x.name === 'offerListing') as AbiFunction;
    expect(toFunctionSelector(OFFER_LISTING_ABI[0])).toBe(toFunctionSelector(exported));
    expect(OFFER_LISTING_ABI[0].outputs.map((o) => [o.name, o.type])).toEqual(exported.outputs.map((o) => [o.name, o.type]));
  });

  it('is not asked about where the offer records none', async () => {
    const { c, readContract } = reader(async () => [HASH, true, SELLER, 0n, true, 0n]);
    expect(await at(c, NO_HASH)).toBe('none');
    expect(readContract).not.toHaveBeenCalled();
  });

  it('is live only by the protocol’s own word, never by the recorded hash', async () => {
    expect(await at(reader(async () => [HASH, true, SELLER, 0n, true, 0n]).c)).toBe('live');
    expect(await at(reader(async () => [HASH, false, `0x${'00'.repeat(20)}`, 0n, false, 0n]).c)).toBe('ended');
    expect(await at(reader(async () => [NO_HASH, false, `0x${'00'.repeat(20)}`, 0n, false, 0n]).c)).toBe('none');
  });

  it('is unread when the contract gives no answer, and a failed source is passed on', async () => {
    const refused = new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: OFFER_LISTING_ABI, functionName: 'offerListing' }) });
    expect(await at(reader(async () => Promise.reject(refused)).c)).toBe('unread');
    await expect(at(reader(async () => Promise.reject(new Error('timeout'))).c)).rejects.toThrow('timeout');
  });
});
