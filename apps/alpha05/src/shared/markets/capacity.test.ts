import { describe, expect, it } from 'vitest';
import { collateralRoom } from './capacity';

describe('market collateral capacity', () => {
  const data = { short: false, priced: true, roomAmount: 15n };

  it('prioritizes a short record over price and amount, even if a refresh fails', () => {
    expect(collateralRoom({ ...data, short: true }, false)).toBe('stopped');
    expect(collateralRoom({ ...data, short: true, priced: false }, true)).toBe('stopped');
  });

  it('distinguishes unavailable capacity from a full or open market', () => {
    expect(collateralRoom(null, false)).toBeNull();
    expect(collateralRoom(data, true)).toBeNull();
    expect(collateralRoom({ ...data, priced: false }, false)).toBeNull();
    expect(collateralRoom({ ...data, roomAmount: 0n }, false)).toBe(0n);
    expect(collateralRoom(data, false)).toBe(15n);
  });
});
