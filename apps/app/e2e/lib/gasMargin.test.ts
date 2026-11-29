import { describe, expect, it } from 'vitest';
import { marginGasAnswer } from './gasMargin';

describe('marginGasAnswer (#4087)', () => {
  it('margins an eth_estimateGas answer by the shared rule', () => {
    // 1,000,000 + 30% = 1,300,000
    expect(marginGasAnswer('eth_estimateGas', [{}], '0xf4240')).toBe('0x13d620');
  });
  it('margins the gas of an eth_fillTransaction answer, which viem asks first', () => {
    const answer = { raw: '0x02', tx: { gas: '0xf4240', nonce: '0x1' } };
    expect(marginGasAnswer('eth_fillTransaction', [{ to: '0xa' }], answer)).toEqual({
      raw: '0x02',
      tx: { gas: '0x13d620', nonce: '0x1' },
    });
  });
  it('leaves a fill whose request named its own gas limit alone', () => {
    const answer = { tx: { gas: '0xf4240' } };
    expect(marginGasAnswer('eth_fillTransaction', [{ gas: '0xf4240' }], answer)).toBe(answer);
  });
  it('passes every other answer through unchanged', () => {
    expect(marginGasAnswer('eth_call', [{}], '0x01')).toBe('0x01');
    expect(marginGasAnswer('eth_fillTransaction', [{}], { tx: {} })).toEqual({ tx: {} });
  });
});
