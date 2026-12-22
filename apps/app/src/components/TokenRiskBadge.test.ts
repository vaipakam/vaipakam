/** The offer book's security badge covers every token an offer names: a
 *  basket's collateral is its legs. */
import { describe, expect, it } from 'vitest';
import type { CollateralLegsJson } from '../data/basketLegs';
import type { IndexedOffer } from '../data/indexer';
import { legVerdictKey, type TokenSecurityVerdict } from '../data/tokenSecurity';
import { AssetType } from '../lib/types';
import { offerRiskLevel, offerScreenableLegs, offerScreenPending } from './TokenRiskBadge';

const at = (n: string) => `0x${n.repeat(20)}`;
const ZERO = `0x${'0'.repeat(40)}`;
const offer = (collateralLegs: CollateralLegsJson, collateralAsset = ZERO) =>
  ({
    chainId: 1,
    offerId: 7,
    assetType: AssetType.ERC20,
    collateralAssetType: AssetType.ERC20,
    lendingAsset: at('a1'),
    collateralAsset,
    collateralLegs,
  }) as unknown as IndexedOffer;
const read = (...assets: string[]): CollateralLegsJson =>
  ({ state: 'read', found: 'basket', readBlock: 1, legs: assets.map((asset) => ({ asset, amount: '1' })) }) as never;
const verdicts = (v: Record<string, TokenSecurityVerdict>) =>
  Object.fromEntries(Object.entries(v).map(([a, x]) => [legVerdictKey(1, a), x]));
const clean: TokenSecurityVerdict = { kind: 'clean' };

describe('the offer security badge', () => {
  const basket = offer(read(at('b1'), at('b2')));

  it('asks about every basket leg', () => {
    expect(offerScreenableLegs(basket).map((l) => l.address)).toEqual([at('a1'), at('b1'), at('b2')]);
  });

  it('shows the worst answer across the legs, and waits for each', () => {
    const some = verdicts({ [at('a1')]: clean, [at('b1')]: clean });
    expect(offerScreenPending(basket, some)).toBe(true);
    const flagged = { ...some, ...verdicts({ [at('b2')]: { kind: 'block', reasons: ['x'] } }) };
    expect(offerRiskLevel(basket, flagged)).toBe('block');
    expect(offerScreenPending(basket, flagged)).toBe(false);
  });

  it('never shows a basket whose legs are not read as clear', () => {
    const unread = offer({ state: 'not-read' });
    expect(offerRiskLevel(unread, verdicts({ [at('a1')]: clean }))).toBe('unchecked');
  });

  it('reads single collateral from its own column', () => {
    const single = offer(null, at('c1'));
    expect(offerScreenableLegs(single).map((l) => l.address)).toEqual([at('a1'), at('c1')]);
    expect(offerRiskLevel(single, verdicts({ [at('a1')]: clean, [at('c1')]: clean }))).toBeNull();
  });
});
