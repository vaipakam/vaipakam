import { describe, expect, it } from 'vitest';
import { positionTokenText } from './positionTokenText';

const base = { chainId: 8453, name: 'Base' };

describe('positionTokenText (#4365)', () => {
  it('adds the short form when the id carries the network it was read on', () => {
    expect(positionTokenText(84530000000057n, base)).toBe('84530000000057 (#57 · Base)');
    expect(positionTokenText('84530000000057', base)).toBe('84530000000057 (#57 · Base)');
  });

  it('shows an id from another network in full alone', () => {
    expect(positionTokenText(4216140000000003n, base)).toBe('4216140000000003');
  });

  it('shows an id without a network prefix in full alone', () => {
    expect(positionTokenText(57n, base)).toBe('57');
  });

  it('keeps a Sepolia-sized id exact, past the safe integer limit', () => {
    const id = 111551110000000001n;
    expect(positionTokenText(id, { chainId: 11155111, name: 'Sepolia' })).toBe('111551110000000001 (#1 · Sepolia)');
  });
});
