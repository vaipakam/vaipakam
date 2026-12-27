import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { BaseError, ContractFunctionRevertedError, zeroAddress } from 'viem';
import { readLiveHolderOrNull } from './positionNft';

const DIAMOND = DEPLOYMENTS[84532]!.diamond;
const HOLDER = '0x00000000000000000000000000000000000000aa';
const revert = () => new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'read' }) });

const read = (answers: Record<string, unknown>) =>
  readLiveHolderOrNull(
    {
      readContract: async ({ functionName }: { functionName: string }) => {
        const a = answers[functionName];
        if (a instanceof Error) throw a;
        return a;
      },
    },
    DIAMOND,
    7n,
  );

describe('readLiveHolderOrNull', () => {
  it('gives the holder, and null when the chain answers there is none', async () => {
    expect(await read({ holderOf: HOLDER, isPositionRetired: false })).toBe(HOLDER);
    expect(await read({ holderOf: HOLDER, isPositionRetired: true })).toBeNull();
    expect(await read({ holderOf: zeroAddress, isPositionRetired: false })).toBeNull();
  });

  it('throws for a read that failed, a revert included, so the next source is asked', async () => {
    await expect(read({ holderOf: HOLDER, isPositionRetired: revert() })).rejects.toThrow('reverted');
    await expect(read({ holderOf: revert(), isPositionRetired: false })).rejects.toThrow('reverted');
  });
});
