import { describe, expect, it } from 'vitest';
import { AUTO_LEND_BOOK_NOTICE, LEND_BOOK_SOURCE } from './lendBookAnswer';
import { AssetDepthAnswerError, offerTotal, parseAssetDepthAnswer } from './assetDepthAnswer';

const A = '0x' + 'a'.repeat(40);
const body = (o: Record<string, unknown> = {}) => ({
  chainId: 84532,
  lendingAsset: A,
  notice: AUTO_LEND_BOOK_NOTICE,
  source: LEND_BOOK_SOURCE,
  asOf: { block: 10, chainTime: 100 },
  judgedAt: 120,
  indexBehind: false,
  offers: offerTotal(2, [5n, 7n], 5000),
  signed: offerTotal(5001, [], 5000),
  ...o,
});
const part = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return (e as AssetDepthAnswerError).part;
  }
  return null;
};

describe('offerTotal', () => {
  it('sums the open money, skips spent offers, and refuses a source past its cap', () => {
    expect(offerTotal(3, [5n, 0n, 7n], 5000)).toEqual({ state: 'shown', count: 2, amount: '12' });
    expect(offerTotal(0, [], 5000)).toEqual({ state: 'shown', count: 0, amount: '0' });
    expect(offerTotal(5001, [1n], 5000)).toEqual({ state: 'too-many', cap: 5000 });
  });
});

describe('parseAssetDepthAnswer', () => {
  it('reads a sum of many uint256 orders, which no single order could state', () => {
    const max = (1n << 256n) - 1n;
    const a = parseAssetDepthAnswer(JSON.parse(JSON.stringify(body({ signed: offerTotal(9, Array(9).fill(max), 5000) }))));
    expect(a.signed).toEqual({ state: 'shown', count: 9, amount: (max * 9n).toString() });
  });

  it('reads a sound answer and checks it against the request', () => {
    const a = parseAssetDepthAnswer(JSON.parse(JSON.stringify(body())), { chainId: 84532, lendingAsset: A.toUpperCase().replace('0X', '0x') });
    expect(a.offers).toEqual({ state: 'shown', count: 2, amount: '12' });
    expect(a.signed).toEqual({ state: 'too-many', cap: 5000 });
    // Signed orders waiting on a reorg re-read: not shown, with their count.
    const held = parseAssetDepthAnswer(JSON.parse(JSON.stringify(body({ signed: { state: 'replay-pending', count: 2 } }))));
    expect(held.signed).toEqual({ state: 'replay-pending', count: 2 });
    expect(part(() => parseAssetDepthAnswer(body(), { chainId: 1, lendingAsset: A }))).toBe('chainId');
  });

  it('refuses a malformed part by name', () => {
    expect(part(() => parseAssetDepthAnswer(body({ notice: 'forecast' })))).toBe('notice');
    expect(part(() => parseAssetDepthAnswer(body({ offers: { state: 'shown', count: 1, amount: '0' } })))).toBe('offers.amount');
    expect(part(() => parseAssetDepthAnswer(body({ offers: { state: 'shown', count: 0, amount: '5' } })))).toBe('offers.amount');
    expect(part(() => parseAssetDepthAnswer(body({ signed: { state: 'shown', count: 1, amount: '-1' } })))).toBe('signed.amount');
    expect(part(() => parseAssetDepthAnswer(body({ offers: { state: 'replay-pending', count: 1 } })))).toBe('offers.state');
    expect(part(() => parseAssetDepthAnswer(body({ signed: { state: 'replay-pending', count: 0 } })))).toBe('signed.count');
    expect(part(() => parseAssetDepthAnswer(body({ judgedAt: 90 })))).toBe('judgedAt');
    expect(part(() => parseAssetDepthAnswer(body({ indexBehind: 'no' })))).toBe('indexBehind');
    expect(part(() => parseAssetDepthAnswer(body({ lendingAsset: A.toUpperCase() })))).toBe('lendingAsset');
  });
});
