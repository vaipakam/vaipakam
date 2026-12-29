import { ContractFunctionRevertedError } from 'viem';
import { describe, expect, it } from 'vitest';
import { readSideClaim } from './loanClaimReview';

type Hex = `0x${string}`;
const D = '0x00000000000000000000000000000000000000d1' as Hex;
const A = '0x00000000000000000000000000000000000000aa' as Hex;
const NONE = '0x0000000000000000000000000000000000000000' as Hex;

const PLAIN: Record<string, unknown> = {
  getClaimable: [A, 9n, false, 0, 0n, 0n, 2n, false],
  getClaimParts: [
    { part: 0, kind: 0, asset: A, tokenId: 0n, amount: 9n, vaultOwner: D },
    { part: 2, kind: 1, asset: D, tokenId: 4n, amount: 1n, vaultOwner: D },
  ],
  getParkedLenderLeg: { payer: NONE },
  getParkedHeldLeg: [{ payer: NONE }, 0n],
};
/** A chain that answers `over` beside a plain ended loan; `null` reverts. */
const claim = (side: 'lender' | 'borrower', over: Record<string, unknown> = {}) =>
  readSideClaim(
    {
      readContract: async ({ functionName }: { functionName: string }) => {
        const answer = { ...PLAIN, ...over }[functionName];
        if (answer === null || answer === undefined) throw new ContractFunctionRevertedError({ abi: [], functionName });
        return answer;
      },
    } as never,
    D,
    7n,
    side,
    {},
    11n,
  );

describe('one side’s claim, as the protocol lists it', () => {
  it('lists every payout still recorded, in the protocol’s order', async () => {
    const c = await claim('lender');
    expect(c?.parts).toEqual([
      { kind: 'row', asset: A, assetType: 0, tokenId: 0n, amount: 9n },
      { kind: 'rentalReturn', asset: D, assetType: 1, tokenId: 4n, amount: 1n },
    ]);
    expect(c?.waits).toBeNull();
  });
  it('is unread when any read of it is refused or names a payout this app does not know', async () => {
    for (const f of ['getClaimable', 'getClaimParts', 'getParkedLenderLeg', 'getParkedHeldLeg']) expect(await claim('lender', { [f]: null })).toBeNull();
    expect(await claim('lender', { getClaimParts: [{ part: 9, kind: 0, asset: A, tokenId: 0n, amount: 1n }] })).toBeNull();
  });
  it('says what waits with its payer, and that a shared payment’s figure is not known', async () => {
    const final = { getParkedLenderLeg: { payer: D } };
    expect((await claim('lender', { ...final, positionWorth: { claimKnown: true } }))?.waits).toEqual({ finalPayment: true, toBeShared: false, openPayments: 0n });
    expect((await claim('lender', { ...final, positionWorth: { claimKnown: false } }))?.waits?.toBeShared).toBe(true);
    expect((await claim('lender', { ...final, positionWorth: null }))?.waits?.toBeShared).toBe(true);
    expect((await claim('lender', { getParkedHeldLeg: [{ payer: NONE }, 2n] }))?.waits).toEqual({ finalPayment: false, toBeShared: false, openPayments: 2n });
  });
  it('asks nothing about waiting payments on the borrower side', async () => {
    expect((await claim('borrower', { getParkedLenderLeg: null, getParkedHeldLeg: null }))?.waits).toBeNull();
  });
});
