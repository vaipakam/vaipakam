/** #3538 — the failed-sale notice: one block, active loans only. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { LoanStatus } from '../lib/types';

const reads = vi.hoisted(() => ({ status: 0, blocks: [] as unknown[] }));
vi.mock('../contracts/loanLive', () => ({
  readLoanLive: vi.fn(async (_c: unknown, _d: unknown, _id: unknown, block: unknown) => {
    reads.blocks.push(block);
    return { status: reads.status };
  }),
}));
import { readFailedSaleNotice } from './failedSale';

const D = `0x${'d'.repeat(40)}` as const;
const client = (gate: () => readonly [bigint, bigint, bigint]) =>
  ({
    getBlock: async () => ({ number: 77n, timestamp: 1_000n }),
    readContract: async (a: { blockNumber: unknown }) => {
      reads.blocks.push(a.blockNumber);
      return gate();
    },
  }) as unknown as PublicClient;
const read = (gate: () => readonly [bigint, bigint, bigint]) => readFailedSaleNotice(client(gate), D, 7n);

describe('readFailedSaleNotice (#3538)', () => {
  beforeEach(() => {
    reads.status = LoanStatus.Active;
    reads.blocks = [];
  });

  it('gives the time while it is ahead, every fact read at one block', async () => {
    expect(await read(() => [1n, 900n, 1_500n])).toEqual({ opensAt: 1_500 });
    expect(reads.blocks).toEqual([77n, 77n]);
  });
  it('says it is open from the second the chain opens it', async () => {
    expect(await read(() => [1n, 400n, 1_001n])).toEqual({ opensAt: 1_001 });
    expect(await read(() => [1n, 400n, 1_000n])).toEqual({ opensAt: null });
  });
  it('shows nothing without a record', async () => {
    expect(await read(() => [0n, 0n, 0n])).toBeNull();
  });
  it('shows nothing for a loan already in settlement, whose record outlives the entry', async () => {
    reads.status = LoanStatus.FallbackPending;
    expect(await read(() => [2n, 400n, 1_000n])).toBeNull();
  });
  it('shows nothing on a Diamond without the read, and throws on any other failure', async () => {
    await expect(
      read(() => {
        throw new ContractFunctionRevertedError({
          abi: DIAMOND_ABI_VIEM,
          data: '0xa9ad62f8',
          functionName: 'getFallbackGate',
        });
      }),
    ).resolves.toBeNull();
    await expect(
      read(() => {
        throw new Error('rpc down');
      }),
    ).rejects.toThrow('rpc down');
  });
});
