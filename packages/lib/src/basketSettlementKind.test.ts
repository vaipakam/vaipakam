import { describe, expect, it } from 'vitest';
import { basketSettlementByInstruction, basketSettlementForm } from './basketSettlementKind';

describe('basketSettlementForm (#4537)', () => {
  it('reads the holder’s and the exit instruction’s close and partial', () => {
    expect(basketSettlementForm(4)).toBe('close');
    expect(basketSettlementForm(6n)).toBe('close');
    expect(basketSettlementForm('5')).toBe('partial');
    expect(basketSettlementForm(7)).toBe('partial');
  });

  it('reads every other kind as no change', () => {
    for (const k of [0, 1, 2, 3, 8, undefined, 'x']) expect(basketSettlementForm(k)).toBeNull();
  });

  it('names the instruction’s runs', () => {
    expect([4, 5, 6, 7].map(basketSettlementByInstruction)).toEqual([false, false, true, true]);
  });
});
