/**
 * #4321 — the network fee figures, pure: the view from its reads, the share
 * text, and the coin's valuation rule.
 */
import { describe, expect, it } from 'vitest';
import { feeWeiOf, formatShare, networkFeeView, valuesCoinThroughWeth } from './networkFee';

describe('networkFeeView', () => {
  it('shows no figure without a gas estimate or a gas price', () => {
    expect(networkFeeView({ gasUnits: null, gasPriceWei: 1n, feeValueWad: null, loanValueWad: null })).toEqual({
      kind: 'unknown',
    });
    expect(networkFeeView({ gasUnits: 1n, gasPriceWei: null, feeValueWad: null, loanValueWad: null })).toEqual({
      kind: 'unknown',
    });
  });

  it('states the fee in the coin, its value and its share of the loan, rounded up', () => {
    const v = networkFeeView({
      gasUnits: 300_000n,
      gasPriceWei: 20_000_000_000n,
      feeValueWad: 18n * 10n ** 18n,
      loanValueWad: 1_000n * 10n ** 18n,
    });
    expect(v).toEqual({
      kind: 'known',
      feeWei: 6_000_000_000_000_000n,
      feeValueWad: 18n * 10n ** 18n,
      shareMillionths: 18_000n,
    });
    // 1 / 3 of a millionth rounds up, never down to zero.
    const third = networkFeeView({ gasUnits: 1n, gasPriceWei: 1n, feeValueWad: 1n, loanValueWad: 3_000_000n });
    expect(third.kind === 'known' && third.shareMillionths).toBe(1n);
  });

  it('leaves the share unread when either value is unread or the loan is worth zero', () => {
    for (const [feeValueWad, loanValueWad] of [
      [null, 10n],
      [10n, null],
      [10n, 0n],
    ] as const) {
      const v = networkFeeView({ gasUnits: 1n, gasPriceWei: 1n, feeValueWad, loanValueWad });
      expect(v.kind === 'known' && v.shareMillionths).toBeNull();
    }
  });

  it('multiplies gas by price', () => {
    expect(feeWeiOf(3n, 4n)).toBe(12n);
    expect(feeWeiOf(null, 4n)).toBeNull();
  });
});

describe('formatShare', () => {
  it('reads two decimals at most, rounded up, and never zero when it is not', () => {
    expect(formatShare(0n)).toBe('0');
    expect(formatShare(1n)).toBe('<0.01');
    expect(formatShare(99n)).toBe('<0.01');
    expect(formatShare(100n)).toBe('0.01');
    expect(formatShare(18_000n)).toBe('1.8');
    expect(formatShare(18_001n)).toBe('1.81');
    expect(formatShare(1_000_000n)).toBe('100');
  });
});

describe('valuesCoinThroughWeth', () => {
  it('values the coin through WETH only for ETH with a WETH address', () => {
    const weth = `0x${'11'.repeat(20)}`;
    expect(valuesCoinThroughWeth('ETH', weth)).toBe(true);
    expect(valuesCoinThroughWeth('BNB', weth)).toBe(false);
    expect(valuesCoinThroughWeth('ETH', undefined)).toBe(false);
    expect(valuesCoinThroughWeth('ETH', '0x12')).toBe(false);
  });
});
