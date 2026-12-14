import { describe, expect, it } from 'vitest';
import { EXPOSED_ACTIONS_MASK, KEEPER_ACTIONS, RETIRED_ACTIONS_MASK } from './keepers';

describe('keeper action bits (#3790 K1/K2, #3934 K3)', () => {
  it('offers only the protected-account lock, inside the grantable set 0x140', () => {
    expect(KEEPER_ACTIONS().map((a) => a.bit)).toEqual([0x100]);
    expect(EXPOSED_ACTIONS_MASK).toBe(0x100);
    expect(EXPOSED_ACTIONS_MASK & ~0x140).toBe(0);
  });
  it('names the six retired bits apart from the offered ones, none of them grantable', () => {
    expect(RETIRED_ACTIONS_MASK).toBe(0x01 | 0x02 | 0x04 | 0x08 | 0x20 | 0x80);
    expect(RETIRED_ACTIONS_MASK & EXPOSED_ACTIONS_MASK).toBe(0);
    expect(RETIRED_ACTIONS_MASK & 0x140).toBe(0);
  });
  it('leaves the signed-fill bit 0x40 outside both sets, so a save keeps it', () => {
    expect((EXPOSED_ACTIONS_MASK | RETIRED_ACTIONS_MASK) & 0x40).toBe(0);
  });
});
