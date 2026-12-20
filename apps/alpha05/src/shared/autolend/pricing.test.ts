import { expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { linkedFloor, readTermRates } from './pricing';

it('honours the minimum with negative margins and lets a higher linked rate win', () => {
  expect(linkedFloor(505n, -100, 450n)).toBe(450n);
  expect(linkedFloor(505n, 50, 400n)).toBe(555n);
  expect(linkedFloor(200n, -300, 0n)).toBe(0n);
});

it('checks the loan term at a single block and distinguishes a refusal from zero APR', async () => {
  const readContract = vi.fn().mockResolvedValueOnce([0n, 0]).mockResolvedValueOnce([0n, 1]);
  const client = { readContract } as unknown as PublicClient;
  expect(await readTermRates(client, '0x01', '0x02', 30, 123n)).toEqual([
    { term: 1, bps: 0n }, { term: 30, bps: null },
  ]);
  expect(readContract).toHaveBeenLastCalledWith(expect.objectContaining({
    functionName: 'rateLinkBound', blockNumber: 123n, args: ['0x02', 30n, 2, 0, true],
  }));
});
