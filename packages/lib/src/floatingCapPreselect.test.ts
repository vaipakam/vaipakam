import { describe, expect, it } from 'vitest';
import { preselectCapLevel, type CapLevel } from './floatingCapPreselect';

const L = (id: number, rateBps: number, open = true): CapLevel => ({ id: BigInt(id), rateBps, open });

describe('preselectCapLevel (#4066)', () => {
  it('picks the lowest open level at or above the reference', () => {
    expect(preselectCapLevel([L(1, 600), L(2, 800), L(3, 1000)], 650)).toBe(2n);
    expect(preselectCapLevel([L(1, 600), L(2, 800)], 800)).toBe(2n);
  });
  it('skips retired levels', () => {
    expect(preselectCapLevel([L(1, 700, false), L(2, 900)], 650)).toBe(2n);
  });
  it('falls back to the highest open level when all are below the reference', () => {
    expect(preselectCapLevel([L(1, 300), L(2, 500)], 650)).toBe(2n);
  });
  it('returns null with no open level', () => {
    expect(preselectCapLevel([], 500)).toBeNull();
    expect(preselectCapLevel([L(1, 700, false)], 500)).toBeNull();
  });
  it('is independent of input order', () => {
    expect(preselectCapLevel([L(3, 1000), L(1, 600), L(2, 800)], 650)).toBe(2n);
  });
});
