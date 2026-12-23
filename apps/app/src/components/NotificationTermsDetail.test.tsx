/**
 * #4537 — a basket's terms in the inbox: one line per asset, and a plain
 * statement when the row's events did not name them.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const WETH = '0x' + '11'.repeat(20);
const WBTC = '0x' + '22'.repeat(20);
const USDC = '0x' + '33'.repeat(20);
const META: Record<string, { symbol: string; decimals: number }> = {
  [WETH]: { symbol: 'WETH', decimals: 18 },
  [WBTC]: { symbol: 'WBTC', decimals: 8 },
  [USDC]: { symbol: 'USDC', decimals: 6 },
};
vi.mock('../contracts/erc20', () => ({ useTokenMeta: (a?: string) => ({ data: a ? META[a] : undefined }) }));

import { NotificationTermsDetail } from './NotificationTermsDetail';
import type { IndexedNotification } from '../data/indexer';

const lines = (kind: string, data: Record<string, unknown>): string[] => {
  const html = renderToStaticMarkup(<NotificationTermsDetail row={{ kind, data } as unknown as IndexedNotification} />);
  return [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => m[1].replace(/&#x27;/g, "'"));
};

describe('a basket in the inbox', () => {
  it('names each pledged asset with its amount and what it counts at', () => {
    const got = lines('loan_matched', {
      principal: '1000000',
      principalAsset: USDC,
      assetType: 0,
      collateralAssetType: 0,
      collateralLegs: [
        { asset: WETH, amount: '1500000000000000000', capBps: 7000 },
        { asset: WBTC, amount: '10000000', capBps: 6550 },
      ],
    });
    expect(got).toContain('Collateral: 1.5 WETH · counts at up to 70.00% of its value');
    expect(got).toContain('Collateral: 0.1 WBTC · counts at up to 65.50% of its value');
  });

  it('says the assets are not stated when the row has none of them, or one it cannot read', () => {
    const missing = 'Collateral: a basket, but the assets in it are not stated here.';
    const base = { principal: '1000000', principalAsset: USDC, assetType: 0 };
    expect(lines('loan_matched', { ...base, collateralNotStated: true })).toContain(missing);
    const partly = lines('loan_matched', { ...base, collateralLegs: [{ asset: WETH, amount: '1' }, { asset: 'x' }] });
    expect(partly).toContain(missing);
    expect(partly.join()).not.toContain('WETH');
  });

  it('states an offer’s accepted assets and a slot’s own lowest rate, and names no integrator field the slot lacks', () => {
    expect(
      lines('offer_terms', { step: 'created', offerId: '4', lendingAsset: USDC, collateralLegs: [{ asset: WETH, lenderCapBps: 5000 }, { asset: WBTC, amount: '10000000', minLineBps: 8000 }] }),
    ).toEqual(
      expect.arrayContaining([
        'Accepted collateral: WETH · the lender’s cap: 50.00% of its value',
        'Collateral: 0.1 WBTC · the borrower’s lowest accepted liquidation line: 80.00%',
      ]),
    );
    const slot = lines('slot_terms', { step: 'basket_slot', slot: 1, lendingAsset: USDC, minRateBps: 450, maxDurationDays: 90, warnings: 0, collateralLegs: [{ asset: WETH, lenderCapBps: 7000 }] });
    expect(slot).toEqual([
      'Basket lending slot 1: USDC',
      'Accepted collateral: WETH · the lender’s cap: 70.00% of its value',
      'Lowest rate: 4.50% a year',
      'Longest term: 90 days',
    ]);
  });
});
