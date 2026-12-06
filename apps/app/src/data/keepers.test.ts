import { describe, expect, it } from 'vitest';
import { RETIRED_ACTIONS_MASK } from './keepers';

describe('retired keeper bits (#3790 K1/K2, #3042, #3934 K3)', () => {
  it('names every lifecycle bit no contract path reads: sale completion, offset, listing, early close, refinance and extension', () => {
    expect(RETIRED_ACTIONS_MASK).toBe(0x01 | 0x02 | 0x04 | 0x08 | 0x10 | 0x20);
  });
  it('leaves the capital-deployment and vault-lock bits alone', () => {
    expect(RETIRED_ACTIONS_MASK & (0x40 | 0x80 | 0x100)).toBe(0);
  });
});
