import { describe, expect, it } from 'vitest';
import { collateralLine, loanCollateralShape, readLoanCollateral } from './loanCollateral';
import { AssetType } from '../lib/types';
import type { CollateralLegsJson } from './basketLegs';

const ZERO = '0x0000000000000000000000000000000000000000';
const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';
const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;

const row = (o: Partial<Parameters<typeof loanCollateralShape>[0]> = {}) => ({
  assetType: AssetType.ERC20 as number,
  collateralAsset: ZERO,
  collateralAmount: '0',
  collateralAssetType: AssetType.ERC20 as number,
  ...o,
});
const leg = (asset: string, amount: string) => ({
  asset,
  amount,
  openingCapBps: 0,
  lenderCapBps: 0,
  minLineBps: null,
  tierAtOpen: null,
  lineBpsAtOpen: null,
  readBlock: 1,
});
const indexed: CollateralLegsJson = { state: 'read', found: 'basket', readBlock: 1, legs: [leg(A, '5'), leg(B, '7')] };
const basket = { kind: 'basket' as const, legs: [{ asset: A, amount: 4n }, { asset: B, amount: 7n }] };

describe('loanCollateralShape', () => {
  it('reads one asset from the columns, an NFT with no amount included', () => {
    expect(loanCollateralShape(row({ collateralAsset: A, collateralAmount: '1' }), undefined)).toEqual({ kind: 'single' });
    expect(
      loanCollateralShape(row({ collateralAsset: A, collateralAssetType: AssetType.ERC721 }), undefined),
    ).toEqual({ kind: 'single' });
    expect(loanCollateralShape(row({ collateralAsset: A }), undefined)).toEqual({ kind: 'none' });
  });

  it('takes a basket from the chain first, then from the indexed legs', () => {
    expect(loanCollateralShape(row({ collateralLegs: indexed }), basket)).toEqual(basket);
    expect(loanCollateralShape(row({ collateralLegs: indexed }), undefined)).toEqual({
      kind: 'basket',
      legs: [{ asset: A, amount: 5n }, { asset: B, amount: 7n }],
    });
  });

  it('never reads empty columns as no collateral unless a source says so', () => {
    expect(loanCollateralShape(row(), undefined)).toEqual({ kind: 'unread' });
    expect(loanCollateralShape(row({ collateralLegs: { state: 'not-read' } }), undefined)).toEqual({ kind: 'unread' });
    expect(
      loanCollateralShape(row({ collateralLegs: { state: 'read', found: 'basket', readBlock: 1, legs: [leg(A, 'x')] } }), undefined),
    ).toEqual({ kind: 'unread' });
    expect(loanCollateralShape(row({ collateralLegs: null }), undefined)).toEqual({ kind: 'none' });
    expect(loanCollateralShape(row(), { kind: 'none' })).toEqual({ kind: 'none' });
  });

  it('does not ask for a basket on a rental', () => {
    expect(loanCollateralShape(row({ assetType: AssetType.ERC721 }), undefined)).toEqual({ kind: 'none' });
  });
});

describe('readLoanCollateral', () => {
  const client = (answer: unknown) => ({ readContract: async () => answer }) as never;
  it('maps the chain kinds, and throws when the read fails', async () => {
    expect(await readLoanCollateral(client([1, basket.legs]), DIAMOND, 7)).toEqual(basket);
    expect(await readLoanCollateral(client([0, []]), DIAMOND, 7)).toEqual({ kind: 'none' });
    const failing = { readContract: async () => { throw new Error('fetch failed'); } } as never;
    await expect(readLoanCollateral(failing, DIAMOND, 7)).rejects.toThrow('fetch failed');
  });
});

describe('collateralLine', () => {
  const say = { known: () => 'known', none: 'none', unread: 'unread' };
  it('has a line for each answer', () => {
    expect(collateralLine({ kind: 'single' }, say)).toBe('known');
    expect(collateralLine(basket, say)).toBe('known');
    expect(collateralLine({ kind: 'none' }, say)).toBe('none');
    expect(collateralLine({ kind: 'unread' }, say)).toBe('unread');
  });
});
