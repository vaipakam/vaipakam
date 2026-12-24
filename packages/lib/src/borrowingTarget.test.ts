import { describe, expect, it } from 'vitest';
import { borrowingTarget, borrowingUnchanged } from './borrowingTarget';

const DIAMOND = '0x00000000000000000000000000000000000000dd' as const;

describe('borrowingTarget', () => {
  it('names the borrowing the review showed, and the loan only when it counts in none', () => {
    expect(borrowingTarget(7n, 42n)).toEqual([7n, 0n]);
    expect(borrowingTarget(0n, 42n)).toEqual([0n, 42n]);
    expect(borrowingTarget(7n, 0n)).toEqual([7n, 0n]);
  });
});

describe('borrowingUnchanged', () => {
  const at = (now: bigint) => ({ readContract: async () => now }) as never;
  it('holds only while the loan counts where the review said', async () => {
    expect(await borrowingUnchanged(at(7n), DIAMOND, 42n, 7n)).toBe(true);
    expect(await borrowingUnchanged(at(9n), DIAMOND, 42n, 7n)).toBe(false);
    expect(await borrowingUnchanged(at(0n), DIAMOND, 42n, 7n)).toBe(false);
    expect(await borrowingUnchanged(at(9n), DIAMOND, 42n, 0n)).toBe(false);
    expect(await borrowingUnchanged(at(0n), DIAMOND, 42n, 0n)).toBe(true);
  });
  it('throws when the chain does not answer', async () => {
    const down = { readContract: async () => { throw new Error('down'); } } as never;
    await expect(borrowingUnchanged(down, DIAMOND, 42n, 7n)).rejects.toThrow('down');
  });
});
