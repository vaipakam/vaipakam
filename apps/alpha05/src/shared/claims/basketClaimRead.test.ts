import { ContractFunctionRevertedError } from 'viem';
import { describe, expect, it } from 'vitest';
import { readSideClaim } from './loanClaimReview';

type Hex = `0x${string}`;
const D = '0x00000000000000000000000000000000000000d1' as Hex;
const A = '0x00000000000000000000000000000000000000aa' as Hex;
const B = '0x00000000000000000000000000000000000000bb' as Hex;

const PLAIN: Record<string, unknown> = {
  getClaimable: [A, 0n, true, 0, 0n, 0n, 0n, false],
  getBorrowerSurplusClaim: [A, 0n, false],
  getLoanCollateralLien: { asset: A, amount: 0n, released: true },
  getBasketRestHeld: [[], []],
  basketSlicesRecorded: false,
};
/** A chain that answers `over` beside a plain ended loan; `null` reverts. */
const chain = (over: Record<string, unknown>) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) => {
      const answer = { ...PLAIN, ...over }[functionName];
      if (answer === null || answer === undefined) throw new ContractFunctionRevertedError({ abi: [], functionName });
      return answer;
    },
  }) as never;
const claim = (side: 'lender' | 'borrower', over: Record<string, unknown>) => readSideClaim(chain(over), D, 7n, side, {}, { status: 2, assetType: 0 });

describe('one side’s claim on a loan that may carry a basket record', () => {
  it('has no basket when the chain answers that there is none', async () => {
    expect((await claim('lender', {}))?.basket).toBeNull();
    expect((await claim('borrower', {}))?.basket).toBeNull();
  });
  it('is unread when the chain refuses to say whether there is one', async () => {
    expect(await claim('lender', { basketSlicesRecorded: null })).toBeNull();
    expect(await claim('borrower', { getBasketRestHeld: null })).toBeNull();
  });
  it('keeps recorded shares whose amounts are not read', async () => {
    const recorded = { basketSlicesRecorded: true };
    for (const over of [{ getLoanCollateral: null }, { getLoanCollateral: [2, [{ asset: A, amount: 5n }]], getBasketRestHeld: null }])
      expect((await claim('lender', { ...recorded, ...over }))?.basket).toEqual({ slicesRecorded: true, slices: 'unread', heldRest: [] });
    const read = await claim('lender', { ...recorded, getLoanCollateral: [2, [{ asset: A, amount: 5n }, { asset: B, amount: 3n }]], getBasketRestHeld: [[A, B], [0n, 3n]] });
    expect(read?.basket?.slices).toEqual([{ asset: A, amount: 5n }]);
  });
});
