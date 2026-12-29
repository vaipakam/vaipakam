import { describe, expect, it, vi } from 'vitest';
import { CollateralConcentrationFacetABI, DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { Address } from 'viem';
import {
  NO_STAMP_BOUND,
  acceptorBindsStamp,
  boundFromStamp,
  makerBindsStamp,
  openingStampRows,
  readOpeningStamp,
  stampBoundToSign,
  stampMovedAgainst,
  type OpeningStamp,
} from './openingStamp';
import { copy } from '../content/copy';

const ZERO = '0x0000000000000000000000000000000000000000';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Address;
const WETH = '0x4200000000000000000000000000000000000006' as Address;
const DIAMOND = '0x1111111111111111111111111111111111111111' as Address;

const LENDER_OFFER = { offerType: 0, collateralAssetType: 0, collateralAsset: WETH };
const STAMP: OpeningStamp = { liquidationLtvBps: 8_500, liqDiscountBps: 500 };

describe('acceptorBindsStamp (#4475)', () => {
  it('binds a borrower accepting a lender offer on ERC-20 collateral', () => {
    expect(acceptorBindsStamp(LENDER_OFFER)).toBe(true);
    expect(acceptorBindsStamp({ ...LENDER_OFFER, offerType: 0n, collateralAssetType: 0n })).toBe(
      true,
    );
  });
  it('binds nothing for a lender acceptor: the borrower offer carries the bound', () => {
    expect(acceptorBindsStamp({ ...LENDER_OFFER, offerType: 1 })).toBe(false);
  });
  it('binds nothing for NFT collateral or a rental with no collateral', () => {
    expect(acceptorBindsStamp({ ...LENDER_OFFER, collateralAssetType: 1 })).toBe(false);
    expect(acceptorBindsStamp({ ...LENDER_OFFER, collateralAsset: ZERO })).toBe(false);
  });
});

describe('makerBindsStamp (#4475)', () => {
  it('binds a borrower offer on ERC-20 collateral', () => {
    expect(makerBindsStamp({ ...LENDER_OFFER, offerType: 1 })).toBe(true);
  });
  it('binds nothing for a lender offer, NFT collateral or no collateral', () => {
    expect(makerBindsStamp(LENDER_OFFER)).toBe(false);
    expect(makerBindsStamp({ ...LENDER_OFFER, offerType: 1, collateralAssetType: 2 })).toBe(false);
    expect(makerBindsStamp({ ...LENDER_OFFER, offerType: 1, collateralAsset: ZERO })).toBe(false);
  });
});

describe('stampMovedAgainst', () => {
  it('is false for the same or a better stamp', () => {
    expect(stampMovedAgainst(STAMP, STAMP)).toBe(false);
    expect(stampMovedAgainst(STAMP, { liquidationLtvBps: 9_000, liqDiscountBps: 0 })).toBe(false);
  });
  it('is true for a lower line or a larger discount', () => {
    expect(stampMovedAgainst(STAMP, { ...STAMP, liquidationLtvBps: 8_499 })).toBe(true);
    expect(stampMovedAgainst(STAMP, { ...STAMP, liqDiscountBps: 501 })).toBe(true);
  });
  it('treats a closed discount opening as a move against the borrower', () => {
    const closed = { ...STAMP, liqDiscountBps: 0 };
    expect(stampMovedAgainst(closed, { ...closed, liqDiscountBps: 300 })).toBe(true);
  });
});

describe('stampBoundToSign', () => {
  const readLive = vi.fn(async () => STAMP);
  const base = {
    binds: true,
    reviewed: STAMP,
    collateralIlliquidNow: false,
    readLive,
  };

  it('signs exactly the reviewed figures as the bound', async () => {
    await expect(stampBoundToSign(base)).resolves.toEqual({
      minLiquidationLtvBps: 8_500,
      maxLiqDiscountBps: 500,
    });
    expect(boundFromStamp(STAMP)).toEqual({ minLiquidationLtvBps: 8_500, maxLiqDiscountBps: 500 });
  });
  it('signs the reviewed figures when the live stamp is better', async () => {
    await expect(
      stampBoundToSign({ ...base, readLive: async () => ({ liquidationLtvBps: 9_000, liqDiscountBps: 0 }) }),
    ).resolves.toEqual({ minLiquidationLtvBps: 8_500, maxLiqDiscountBps: 500 });
  });
  it('refuses when the live stamp moved against the reviewed one', async () => {
    await expect(
      stampBoundToSign({ ...base, readLive: async () => ({ ...STAMP, liquidationLtvBps: 8_000 }) }),
    ).rejects.toThrow(copy.match.termsChanged);
  });
  it('refuses a bound the review did not show', async () => {
    await expect(stampBoundToSign({ ...base, reviewed: null })).rejects.toThrow(
      copy.match.termsChanged,
    );
  });
  it('fails closed on a failed live read', async () => {
    await expect(
      stampBoundToSign({
        ...base,
        readLive: async () => {
          throw new Error('rpc down');
        },
      }),
    ).rejects.toThrow('rpc down');
  });
  it('signs no bound for a party that binds none, without reading', async () => {
    const read = vi.fn(async () => STAMP);
    await expect(
      stampBoundToSign({ ...base, binds: false, reviewed: null, readLive: read }),
    ).resolves.toEqual(NO_STAMP_BOUND);
    expect(read).not.toHaveBeenCalled();
  });
  it('signs no bound for a collateral that is not liquid now', async () => {
    await expect(
      stampBoundToSign({ ...base, reviewed: null, collateralIlliquidNow: true }),
    ).resolves.toEqual(NO_STAMP_BOUND);
  });
  it('keeps the reviewed bound when the collateral turned illiquid since the review', async () => {
    const read = vi.fn(async () => STAMP);
    await expect(
      stampBoundToSign({ ...base, collateralIlliquidNow: true, readLive: read }),
    ).resolves.toEqual(boundFromStamp(base.reviewed!));
    expect(read).not.toHaveBeenCalled();
  });
  it('no bound is 0 / 10000', () => {
    expect(NO_STAMP_BOUND).toEqual({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
  });
});

describe('readOpeningStamp', () => {
  it('reads getOpeningStamp on the Diamond for the pair', async () => {
    const readContract = vi.fn(async () => [8_500, 500] as const);
    const out = await readOpeningStamp({ readContract } as never, DIAMOND, WETH, USDC);
    expect(out).toEqual(STAMP);
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: DIAMOND, functionName: 'getOpeningStamp', args: [WETH, USDC] }),
    );
  });
  it('the Diamond ABI carries the facet view', () => {
    const fromDiamond = DIAMOND_ABI_VIEM.find(
      (e) => e.type === 'function' && 'name' in e && e.name === 'getOpeningStamp',
    );
    const fromFacet = (CollateralConcentrationFacetABI as readonly { type: string; name?: string }[]).find(
      (e) => e.type === 'function' && e.name === 'getOpeningStamp',
    );
    expect(fromDiamond).toBeDefined();
    expect(fromDiamond).toEqual(fromFacet);
  });
});

describe('openingStampRows', () => {
  it('states the line and the discount', () => {
    const rows = openingStampRows(STAMP);
    expect(rows.map((r) => r.label)).toEqual([
      copy.acceptTerms.stampLineLabel,
      copy.acceptTerms.stampDiscountLabel,
    ]);
    expect(rows[0].value).toContain('85%');
    expect(rows[1].value).toContain('5%');
  });
  it('states a closed discount as none', () => {
    expect(openingStampRows({ ...STAMP, liqDiscountBps: 0 })[1].value).toBe(
      copy.acceptTerms.stampDiscountNone,
    );
  });
});
