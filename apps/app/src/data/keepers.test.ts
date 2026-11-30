import { describe, expect, it } from 'vitest';
import { EXPOSED_ACTIONS_MASK, KEEPER_ACTIONS, RETIRED_ACTIONS_MASK } from './keepers';

describe('keeper action bits (#3790 K1/K2)', () => {
  it('offers only the extension, the one lifecycle bit a contract path still reads', () => {
    expect(KEEPER_ACTIONS().map((a) => a.bit)).toEqual([0x20]);
    expect(EXPOSED_ACTIONS_MASK).toBe(0x20);
  });
  it('names the four retired bits (sale completion, offset, listing, early close) apart from the offered ones', () => {
    expect(RETIRED_ACTIONS_MASK).toBe(0x01 | 0x02 | 0x04 | 0x08);
    expect(RETIRED_ACTIONS_MASK & EXPOSED_ACTIONS_MASK).toBe(0);
  });
});
