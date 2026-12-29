import { describe, expect, it } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { LIQUIDITY_ANSWER, liquidNow } from './liquidityAnswer';

const ZERO = '0x0000000000000000000000000000000000000000';
const TOKEN = '0x4200000000000000000000000000000000000006';

describe('liquidNow', () => {
  it('reads the two verdicts', () => {
    expect(liquidNow([0, ZERO])).toBe(true);
    expect(liquidNow([1, ZERO])).toBe(false);
  });
  it('reads an answer resting on an unusable price as unknown, never illiquid', () => {
    expect(liquidNow([1, TOKEN])).toBeNull();
    expect(liquidNow([0, TOKEN])).toBeNull();
  });
  it('the Diamond carries the view with this shape', () => {
    const f = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string; outputs?: { type: string }[] }[]).find(
      (e) => e.type === 'function' && e.name === LIQUIDITY_ANSWER,
    );
    expect(f?.outputs?.map((o) => o.type)).toEqual(['uint8', 'address']);
  });
});
