import { describe, expect, it } from 'vitest';
import { basketCollateralText, offerBasketShape, type IndexedBasketLeg } from './basketLegs';

const leg = (asset: string, amount: string): IndexedBasketLeg => ({
  asset,
  amount,
  openingCapBps: 0,
  lenderCapBps: 0,
  minLineBps: null,
  tierAtOpen: null,
  lineBpsAtOpen: null,
  readBlock: 1,
});

const metas: Record<string, { symbol: string; decimals: number }> = {
  '0xa': { symbol: 'AAA', decimals: 0 },
  '0xb': { symbol: 'BBB', decimals: 0 },
  '0xc': { symbol: 'CCC', decimals: 0 },
};
const labels = {
  notRead: 'not read',
  accepts: (assets: string) => `two or three of ${assets}`,
  pledges: (legs: string) => `basket of ${legs}`,
};
const text = (legs: IndexedBasketLeg[] | null, isLending: boolean) =>
  basketCollateralText({
    legs,
    isLending,
    metaOf: (a) => metas[a],
    formatAmount: (amount) => amount.toString(),
    labels,
  });

describe('#4537 offerBasketShape', () => {
  it('reads the indexer answer', () => {
    expect(offerBasketShape({ collateralLegs: null })).toEqual({ kind: 'single' });
    expect(offerBasketShape({ collateralLegs: undefined })).toEqual({ kind: 'single' });
    expect(offerBasketShape({ collateralLegs: { state: 'not-read' } })).toEqual({ kind: 'basket', legs: null });
    expect(
      offerBasketShape({ collateralLegs: { state: 'read', found: 'refused', readBlock: 1, legs: [] } }),
    ).toEqual({ kind: 'single' });
  });
});

describe('#4537 basketCollateralText', () => {
  it('states legs not read yet', () => {
    expect(text(null, true)).toBe('not read');
  });

  it("names a lender offer's assets", () => {
    expect(text([leg('0xa', '0'), leg('0xb', '0'), leg('0xc', '0')], true)).toBe('two or three of AAA, BBB, CCC');
    expect(text([leg('0xa', '0'), leg('0xb', '0')], true)).toBe('basket of AAA, BBB');
  });

  it("states a borrower offer's amounts, and unknown details as unknown", () => {
    expect(text([leg('0xa', '5'), leg('0xb', '7')], false)).toBe('basket of 5 AAA, 7 BBB');
    expect(text([leg('0xa', '5'), leg('0xd', '7')], false)).toBe('basket of 5 AAA, …');
  });
});
