import { describe, expect, it } from 'vitest';
import { AssetType } from '../lib/types';
import { isRentalListing, offerAcceptPath } from './offerLinks';

const base = { offerId: 9, chainId: 84532 };

describe('offerAcceptPath', () => {
  it('borrows against a lending offer and lends into a borrow request', () => {
    expect(offerAcceptPath({ ...base, offerType: 0, assetType: AssetType.ERC20 })).toBe(
      '/borrow?offer=9&chain=84532',
    );
    expect(offerAcceptPath({ ...base, offerType: 1, assetType: AssetType.ERC20 })).toBe(
      '/lend?offer=9&chain=84532',
    );
  });

  it('rents an NFT listing', () => {
    expect(offerAcceptPath({ ...base, offerType: 0, assetType: AssetType.ERC721 })).toBe(
      '/rent?offer=9&chain=84532',
    );
    expect(isRentalListing({ offerType: 0, assetType: AssetType.ERC1155 })).toBe(true);
    expect(isRentalListing({ offerType: 1, assetType: AssetType.ERC721 })).toBe(false);
  });
});

describe('#4537 basket offers', () => {
  const leg = {
    asset: '0x00000000000000000000000000000000000000a1',
    amount: '0',
    openingCapBps: 0,
    lenderCapBps: 7000,
    minLineBps: 0,
    tierAtOpen: null,
    lineBpsAtOpen: null,
    readBlock: 1,
  };

  it('takes a basket offer on the basket screen, whichever side posted it', () => {
    const basket = { state: 'read' as const, found: 'basket' as const, readBlock: 1, legs: [leg, leg] };
    for (const offerType of [0, 1]) {
      expect(
        offerAcceptPath({ ...base, offerType, assetType: AssetType.ERC20, collateralLegs: basket }),
      ).toBe('/basket-accept?offer=9&chain=84532');
    }
  });

  it('sends a row whose legs are not read yet to the basket screen too', () => {
    expect(
      offerAcceptPath({ ...base, offerType: 0, assetType: AssetType.ERC20, collateralLegs: { state: 'not-read' } }),
    ).toBe('/basket-accept?offer=9&chain=84532');
  });

  it('keeps single-collateral rows on the guided flows', () => {
    expect(
      offerAcceptPath({ ...base, offerType: 0, assetType: AssetType.ERC20, collateralLegs: null }),
    ).toBe('/borrow?offer=9&chain=84532');
    expect(
      offerAcceptPath({
        ...base,
        offerType: 1,
        assetType: AssetType.ERC20,
        collateralLegs: { state: 'read', found: 'single', readBlock: 1, legs: [] },
      }),
    ).toBe('/lend?offer=9&chain=84532');
  });
});
