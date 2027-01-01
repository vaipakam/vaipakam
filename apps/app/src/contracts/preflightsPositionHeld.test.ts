import { describe, expect, it } from 'vitest';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { BaseError, ContractFunctionRevertedError, zeroAddress, type PublicClient } from 'viem';
import { copy } from '../content/copy';
import { assertPositionNftHeldLive } from './preflights';

const DIAMOND = getDeployment(84532)!.diamond as `0x${string}`;
const ME = '0x00000000000000000000000000000000000000aa' as const;
const YOU = '0x00000000000000000000000000000000000000bb' as const;
const revert = (functionName: string) =>
  new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: [], functionName }) });

const check = (answers: Record<string, unknown>) =>
  assertPositionNftHeldLive({
    publicClient: {
      readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        // An account that was never moved manages itself.
        if (functionName === 'protectionManagerOf' && !(functionName in answers)) return args?.[0];
        const a = answers[functionName];
        if (a instanceof Error) throw a;
        return a;
      },
    } as unknown as PublicClient,
    diamondAddress: DIAMOND,
    tokenId: '7',
    expectedOwner: ME,
  });

describe('assertPositionNftHeldLive', () => {
  it('passes for the live holder', async () => {
    await expect(check({ holderOf: ME, isPositionRetired: false })).resolves.toBeUndefined();
  });

  it.each([
    ['someone else holds it', { holderOf: YOU, isPositionRetired: false }],
    ['its position closed', { holderOf: ME, isPositionRetired: true }],
    ['it was never minted', { holderOf: zeroAddress, isPositionRetired: false }],
  ])('says the position moved when the chain answers that %s', async (_why, answers) => {
    await expect(check(answers)).rejects.toThrow(copy.errors.positionMoved);
  });

  it.each([
    ['the holder read', { holderOf: revert('holderOf'), isPositionRetired: false }],
    ['the retired read', { holderOf: ME, isPositionRetired: revert('isPositionRetired') }],
    ['the manager read', { holderOf: ME, isPositionRetired: false, protectionManagerOf: revert('protectionManagerOf') }],
  ])('says it could not check when %s fails, and still stops', async (_which, answers) => {
    await expect(check(answers)).rejects.toThrow(copy.errors.checkRetry);
  });
});
