import { describe, expect, it } from 'vitest';
import { zeroAddress } from 'viem';
import { lockedCollateral, type CollateralSummary } from './positionCollateral';

const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';

const single: CollateralSummary = {
  loanId: 7n,
  loanStatus: 0,
  principalAssetType: 0,
  collateralAsset: A,
  collateralSymbol: 'WETH',
  collateralDecimals: 18,
  collateralLockedNow: 1_500_000_000_000_000_000n,
  collateralScaleKnown: true,
  collateralAssetType: 0,
  collateralKind: 0,
  collateralLegs: [],
};
/** As the chain answers for a basket: every single field is empty. */
const basket: CollateralSummary = {
  ...single,
  collateralAsset: zeroAddress,
  collateralSymbol: '',
  collateralDecimals: 0,
  collateralLockedNow: 0n,
  collateralKind: 1,
  collateralLegs: [
    { asset: A, symbol: 'WETH', decimals: 18, amount: 2_000_000_000_000_000_000n, scaleKnown: true },
    { asset: B, symbol: 'WBTC', decimals: 8, amount: 5_000_000n, scaleKnown: true },
  ],
};

describe('#4537 lockedCollateral', () => {
  it('states every asset of a basket, scaled by its own decimals', () => {
    expect(lockedCollateral(basket)).toEqual({
      basket: true,
      assets: [
        { asset: A, symbol: 'WETH', amount: '2' },
        { asset: B, symbol: 'WBTC', amount: '0.05' },
      ],
    });
  });

  it('states a single asset from its own fields', () => {
    expect(lockedCollateral(single)).toEqual({
      basket: false,
      assets: [{ asset: A, symbol: 'WETH', amount: '1.5' }],
    });
  });

  it('still states the collateral while a failed sale waits to settle', () => {
    expect(lockedCollateral({ ...basket, loanStatus: 4 })?.assets).toHaveLength(2);
  });

  it('states nothing for a closed loan, an offer or a rental', () => {
    for (const loanStatus of [1, 2, 3, 5]) expect(lockedCollateral({ ...basket, loanStatus })).toBeNull();
    expect(lockedCollateral({ ...single, loanId: 0n })).toBeNull();
    expect(lockedCollateral({ ...single, principalAssetType: 1, collateralAsset: zeroAddress })).toBeNull();
  });

  it('gives no amount it cannot scale: an NFT, or a token whose details were not read', () => {
    expect(lockedCollateral({ ...single, collateralAssetType: 1, collateralSymbol: 'Punks' })?.assets[0]).toEqual({
      asset: A,
      symbol: 'Punks',
      amount: null,
    });
    expect(lockedCollateral({ ...single, collateralSymbol: '?', collateralDecimals: 0, collateralScaleKnown: false })?.assets[0]).toEqual({
      asset: A,
      symbol: '',
      amount: null,
    });
  });
});
