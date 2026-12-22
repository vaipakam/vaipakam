import { describe, expect, it } from 'vitest';
import { groupByAsset, sumFigure, type AssetValue } from './glance';

const A = '0x00000000000000000000000000000000000000aa' as const;
const B = '0x00000000000000000000000000000000000000bb' as const;
const N = '0x00000000000000000000000000000000000000cc' as const;

const values = (entries: [string, AssetValue][]) => new Map(entries.map(([k, v]) => [k.toLowerCase(), v]));

describe('groupByAsset', () => {
  it('sums one asset across lines, case-blind, and drops a zero total', () => {
    const out = groupByAsset([
      { asset: A, amount: 5n, priceable: true },
      { asset: A.toUpperCase().replace('0X', '0x') as typeof A, amount: 7n, priceable: true },
      { asset: B, amount: 0n, priceable: true },
    ]);
    expect(out).toEqual([{ asset: A, amount: 12n, priceable: true }]);
  });

  it('marks an asset unread when any of its lines is unread', () => {
    expect(groupByAsset([{ asset: A, amount: 5n, priceable: true }, { asset: A, amount: null, priceable: true }])).toEqual([{ asset: A, amount: null, priceable: true }]);
  });
});

describe('sumFigure', () => {
  it('says "not read" when the list behind it was cut short, never a partial sum', () => {
    expect(sumFigure({ assets: [{ asset: A, amount: 1n, priceable: true }], complete: false }, values([[A, { kind: 'value', value: 10n }]]))).toEqual({
      kind: 'notRead',
    });
  });

  it('says "not read" when an amount or a valuation could not be read', () => {
    expect(sumFigure({ assets: [{ asset: A, amount: null, priceable: true }], complete: true }, values([]))).toEqual({ kind: 'notRead' });
    expect(sumFigure({ assets: [{ asset: A, amount: 1n, priceable: true }], complete: true }, values([]))).toEqual({ kind: 'notRead' });
  });

  it('is a true zero only when everything was read and nothing is there', () => {
    expect(sumFigure({ assets: [], complete: true }, values([]))).toEqual({ kind: 'value', value: 0n, unpriced: [], assets: [] });
  });

  it('adds the priced assets and names the ones with no price', () => {
    const r = sumFigure(
      {
        assets: [
          { asset: A, amount: 1n, priceable: true },
          { asset: B, amount: 2n, priceable: true },
          { asset: N, amount: 1n, priceable: false },
        ],
        complete: true,
      },
      values([
        [A, { kind: 'value', value: 10n }],
        [B, { kind: 'distrusted' }],
      ]),
    );
    expect(r.kind).toBe('value');
    if (r.kind !== 'value') return;
    expect(r.value).toBe(10n);
    expect(r.unpriced.map((u) => u.asset)).toEqual([B, N]);
  });

  it('says "no price" when nothing in the figure has one, never zero', () => {
    const r = sumFigure({ assets: [{ asset: N, amount: 1n, priceable: false }], complete: true }, values([]));
    expect(r.kind).toBe('noPrice');
  });

  it('names an NFT collection whose tokens are not listed, so a vault holding only one is never a zero', () => {
    const assets = groupByAsset([{ asset: N, amount: 0n, priceable: false, uncounted: true }]);
    expect(assets).toEqual([{ asset: N, amount: 0n, priceable: false, uncounted: true }]);
    const r = sumFigure({ assets, complete: true }, values([]));
    expect(r.kind).toBe('noPrice');
    if (r.kind !== 'noPrice') return;
    expect(r.assets[0]?.uncounted).toBe(true);
  });

  it('keeps a listed token of a collection marked as not fully counted', () => {
    const assets = groupByAsset([
      { asset: N, amount: 1n, priceable: false },
      { asset: N, amount: 0n, priceable: false, uncounted: true },
      { asset: A, amount: 5n, priceable: true },
    ]);
    const r = sumFigure({ assets, complete: true }, values([[A, { kind: 'value', value: 7n }]]));
    expect(r.kind).toBe('value');
    if (r.kind !== 'value') return;
    expect(r.value).toBe(7n);
    expect(r.unpriced).toEqual([{ asset: N, amount: 1n, priceable: false, uncounted: true, value: { kind: 'unpriced' } }]);
  });
});
