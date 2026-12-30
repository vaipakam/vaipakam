import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { readRepayWindow, partCap, fullCap } from './window';

const D = `0x${'d1'.repeat(20)}` as const;
const client = (answer: () => unknown) => ({ readContract: async () => answer() }) as unknown as PublicClient;
const revert = (data: `0x${string}`) => () => {
  throw new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: DIAMOND_ABI_VIEM, data, functionName: 'repaymentWindow' }) });
};

describe('the repayment window (#3640)', () => {
  it('is the protocol’s own answer', async () => {
    const read = (n: number) => readRepayWindow(client(() => n), D, 1n);
    expect(await Promise.all([0, 1, 2, 3, 4, 5].map(read))).toEqual(['none', 'beforeGraceEnd', 'waitsForPrice', 'fullOnly', 'fallback', 'closed']);
    // An answer this build does not know is unread, never a guess.
    expect(await read(6)).toBeNull();
  });

  it('falls back to the grace end only where the network has no such rule', async () => {
    expect(await readRepayWindow(client(revert('0xa9ad62f8')), D, 1n)).toBe('byDate');
    expect(await readRepayWindow(client(revert('0x')), D, 1n)).toBeNull();
    await expect(readRepayWindow(client(() => { throw new Error('offline'); }), D, 1n)).rejects.toThrow('offline');
  });

  it('quotes a part to the grace end and a full repayment with no date', () => {
    const caps = (['beforeGraceEnd', 'byDate', 'waitsForPrice', 'fullOnly'] as const).map((repayWindow) => [partCap({ graceEnd: 9n, repayWindow }), fullCap({ graceEnd: 9n, repayWindow })]);
    expect(caps).toEqual([[9n, null], [9n, 9n], [null, null], [9n, null]]);
  });
});
