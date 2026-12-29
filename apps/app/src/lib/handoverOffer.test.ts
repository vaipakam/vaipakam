import { describe, expect, it } from 'vitest';
import type { LoanLive } from '../contracts/loanLive';
import type { IndexedOffer } from '../data/indexer';
import { offerEligible } from './handoverOffer';
import { AssetType } from './types';

const A = (n: string) => `0x${n.repeat(40)}` as `0x${string}`;
const DAY = 86_400n;

/** A loan and a request that fits it, both with the collateral under test. */
function eligible(
  type: number,
  loan: { amount?: bigint; id?: bigint; units?: bigint },
  offer: { amount?: string; id?: string; units?: string; asset?: `0x${string}`; type?: number },
): boolean {
  const live = {
    principal: 1000n,
    principalAsset: A('1'),
    startTime: 0n,
    durationDays: 30n,
    pauseLog: [],
    outageWindow: { start: 0n, end: 0n },
    readAtTimestamp: DAY,
    collateralAsset: A('2'),
    collateralAssetType: type,
    collateralAmount: loan.amount ?? 0n,
    collateralTokenId: loan.id ?? 0n,
    collateralQuantity: loan.units ?? 0n,
    prepayAsset: A('0'),
  } as unknown as LoanLive;
  const o = {
    offerType: 1,
    takeoverLoanId: 7,
    status: 'active',
    isSaleVehicle: false,
    assetType: AssetType.ERC20,
    lendingAsset: A('1'),
    collateralAsset: offer.asset ?? A('2'),
    collateralAssetType: offer.type ?? type,
    prepayAsset: A('0'),
    amount: '1000',
    amountMax: '0',
    amountFilled: '0',
    collateralAmount: offer.amount ?? '0',
    collateralTokenId: offer.id ?? '0',
    collateralQuantity: offer.units ?? '0',
    durationDays: 10,
    creator: A('3'),
    expiresAt: 0,
  } as unknown as IndexedOffer;
  return offerEligible(o, 7, live, DAY, A('4'));
}

describe('the collateral of a request to take over a loan', () => {
  it('ERC-20: the same token, and not less of it', () => {
    expect(eligible(AssetType.ERC20, { amount: 50n }, { amount: '50' })).toBe(true);
    expect(eligible(AssetType.ERC20, { amount: 50n }, { amount: '51' })).toBe(true);
    expect(eligible(AssetType.ERC20, { amount: 50n }, { amount: '49' })).toBe(false);
    expect(eligible(AssetType.ERC20, { amount: 50n }, { amount: '50', asset: A('5') })).toBe(false);
  });

  it('ERC-1155: the same token id, and not fewer units', () => {
    const loan = { id: 4n, units: 10n };
    expect(eligible(AssetType.ERC1155, loan, { id: '4', units: '10' })).toBe(true);
    expect(eligible(AssetType.ERC1155, loan, { id: '4', units: '11' })).toBe(true);
    expect(eligible(AssetType.ERC1155, loan, { id: '4', units: '9' })).toBe(false);
    expect(eligible(AssetType.ERC1155, loan, { id: '5', units: '10' })).toBe(false);
  });

  it('ERC-1155: the amount field says nothing about units', () => {
    expect(eligible(AssetType.ERC1155, { id: 4n, units: 10n, amount: 1n }, { id: '4', units: '10' })).toBe(true);
  });

  it('ERC-721: no request fits, since nobody else holds that token', () => {
    expect(eligible(AssetType.ERC721, { id: 4n }, { id: '4' })).toBe(false);
    expect(eligible(AssetType.ERC721, { id: 4n }, { id: '5' })).toBe(false);
  });
});
