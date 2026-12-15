import { describe, expect, it } from 'vitest';
import { COLLATERAL_KIND_BASKET, COLLATERAL_KIND_SINGLE, collateralShape, type CollateralRead } from './collateral';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const WETH = '0x00000000000000000000000000000000000000aa' as const;
const LEGS: CollateralRead['legs'] = [
  { asset: WETH, amount: 5n, openingCapBps: 6500, lenderCapBps: 0 },
  { asset: '0x00000000000000000000000000000000000000bb', amount: 7n, openingCapBps: 5000, lenderCapBps: 4500 },
];

describe('collateralShape', () => {
  it('follows the chain kind when it was read', () => {
    expect(collateralShape({ assetType: 0, collateralAsset: ZERO }, { kind: COLLATERAL_KIND_BASKET, legs: LEGS })).toEqual({ kind: 'basket', legs: LEGS });
    expect(collateralShape({ assetType: 0, collateralAsset: WETH }, { kind: COLLATERAL_KIND_SINGLE, legs: [LEGS[0]!] })).toEqual({ kind: 'single' });
  });

  it('never reads a kind it does not know as single', () => {
    expect(collateralShape({ assetType: 0, collateralAsset: WETH }, { kind: 7, legs: [] })).toEqual({ kind: 'unknown' });
  });

  it('without the view, a named collateral asset is single', () => {
    expect(collateralShape({ assetType: 0, collateralAsset: WETH }, null)).toEqual({ kind: 'single' });
  });

  it('without the view, an ERC-20 loan with no collateral asset named may be a basket', () => {
    expect(collateralShape({ assetType: 0, collateralAsset: ZERO }, null)).toEqual({ kind: 'unknown' });
  });

  it('a rental is never a basket', () => {
    expect(collateralShape({ assetType: 1, collateralAsset: ZERO }, null)).toEqual({ kind: 'single' });
  });
});
