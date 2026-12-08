import { describe, expect, it } from 'vitest';
import {
  POSITION_TOKEN_ID_RANGE,
  positionTokenShortLabel,
  splitPositionTokenId,
  toPositionTokenId,
} from './positionTokenId';

describe('position token id network prefix (#4365)', () => {
  it('splits a prefixed id into its network and number', () => {
    expect(splitPositionTokenId('84530000000057')).toEqual({ chainId: 8453, serial: 57n });
    expect(splitPositionTokenId(84530000000057n)).toEqual({ chainId: 8453, serial: 57n });
    expect(splitPositionTokenId(`${1n * POSITION_TOKEN_ID_RANGE + 1n}`)).toEqual({ chainId: 1, serial: 1n });
  });

  it('keeps the largest testnet id exact (Arbitrum Sepolia, beyond a float-safe pattern)', () => {
    const last = 421614n * POSITION_TOKEN_ID_RANGE + (POSITION_TOKEN_ID_RANGE - 1n);
    expect(splitPositionTokenId(last.toString())).toEqual({ chainId: 421614, serial: POSITION_TOKEN_ID_RANGE - 1n });
  });

  it('reads an id beyond the safe integer limit without losing digits', () => {
    const big = '90071992547409930000000001';
    expect(toPositionTokenId(big)).toBe(90071992547409930000000001n);
  });

  it('gives no network for an unprefixed, malformed or oversized id', () => {
    expect(splitPositionTokenId('57')).toBeNull();
    expect(splitPositionTokenId('9999999999')).toBeNull();
    expect(splitPositionTokenId('0x10')).toBeNull();
    expect(splitPositionTokenId('-1')).toBeNull();
    expect(splitPositionTokenId('')).toBeNull();
    expect(splitPositionTokenId((BigInt(Number.MAX_SAFE_INTEGER) + 1n) * POSITION_TOKEN_ID_RANGE)).toBeNull();
  });

  it('shows the short form only for the network the id was read on', () => {
    expect(positionTokenShortLabel('84530000000057', 8453, 'Base')).toBe('#57 · Base');
    expect(positionTokenShortLabel('84530000000057', 42161, 'Arbitrum')).toBeNull();
    expect(positionTokenShortLabel('57', 8453, 'Base')).toBeNull();
  });
});
