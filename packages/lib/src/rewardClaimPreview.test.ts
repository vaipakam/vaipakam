import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, parseAbi } from 'viem';
import { claimRuns, onlyMovesOn, pendingFromRevert, readPendingRewards, revertOf, type PreviewClient } from './rewardClaimPreview';

const ME = '0x00000000000000000000000000000000000000a1' as const;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;

describe('pendingFromRevert', () => {
  it('reads the simulation revert as the exact figure', () => {
    expect(pendingFromRevert({ errorName: 'InteractionRewardsSimulation', args: [5n, 1n, 4n] }, 9n)).toEqual({ kind: 'exact', amount: 5n, fromDay: 1n, toDay: 4n, atBlock: 9n });
  });
  it('names each refusal the claim itself would raise', () => {
    expect(pendingFromRevert({ errorName: 'NoInteractionRewardsToClaim', args: [] }, 9n)).toEqual({ kind: 'none' });
    expect(pendingFromRevert({ errorName: 'InteractionDayGlobalNotFinalized', args: [7n] }, 9n)).toEqual({ kind: 'waiting', day: 7n, why: 'global', atBlock: 9n });
    expect(pendingFromRevert({ errorName: 'InteractionDayAwaitingDelivery', args: [8n] }, 9n)).toEqual({ kind: 'waiting', day: 8n, why: 'delivery', atBlock: 9n });
    expect(pendingFromRevert({ errorName: 'InteractionPoolExhausted', args: [] }, 9n)).toEqual({ kind: 'short', why: 'pool-exhausted', needed: null, available: null });
    expect(pendingFromRevert({ errorName: 'InteractionPoolReservedShortfall', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'pool-reserved', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'RecycleBucketReservedShortfall', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'recycled-reserved', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'InteractionRewardBackingShort', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'backing', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'DeliveredFreshShortfall', args: [5n, 2n] }, 9n)).toEqual({ kind: 'short', why: 'backing', needed: 5n, available: 2n });
    expect(pendingFromRevert({ errorName: 'InteractionEmissionsNotStarted', args: [] }, 9n)).toEqual({ kind: 'not-started' });
    expect(pendingFromRevert({ errorName: 'VPFITokenNotSet', args: [] }, 9n)).toEqual({ kind: 'not-started' });
    expect(pendingFromRevert({ errorName: 'EnforcedPause', args: [] }, 9n)).toEqual({ kind: 'paused' });
    expect(pendingFromRevert({ errorName: 'SanctionedAddress', args: [ME] }, 9n)).toEqual({ kind: 'barred' });
  });
  it('keeps any other refusal by its name, never as "nothing to claim"', () => {
    expect(pendingFromRevert({ errorName: 'RewardDeliveryNotSelectable', args: [3] }, 9n)).toEqual({ kind: 'refused', code: 'RewardDeliveryNotSelectable' });
  });
});

describe('revertOf', () => {
  const ERRORS = parseAbi(['error InteractionRewardsSimulation(uint256 paid, uint256 fromDay, uint256 toDay)', 'error InteractionDayGlobalNotFinalized(uint256 dayId)']);
  it('decodes revert bytes a wallet quoted only in its message text', () => {
    const data = encodeErrorResult({ abi: ERRORS, errorName: 'InteractionDayGlobalNotFinalized', args: [12n] });
    const err = Object.assign(new Error(`execution reverted with the signature ${data.slice(0, 10)} | (data: ${data})`), { code: 3 });
    expect(revertOf(err)).toEqual({ errorName: 'InteractionDayGlobalNotFinalized', args: [12n] });
  });
  it('decodes the simulation figure from a structured field', () => {
    const data = encodeErrorResult({ abi: ERRORS, errorName: 'InteractionRewardsSimulation', args: [5n, 1n, 30n] });
    expect(revertOf({ data })).toEqual({ errorName: 'InteractionRewardsSimulation', args: [5n, 1n, 30n] });
  });
  it("reads viem's own decoding from another copy of viem, whose classes are not this package's", () => {
    const inner = Object.assign(new Error('reverted'), { name: 'ContractFunctionRevertedError', data: { errorName: 'InteractionDayGlobalNotFinalized', args: [12n] } });
    const err = Object.assign(new Error('call failed'), { name: 'ContractFunctionExecutionError', cause: inner });
    expect(revertOf(err)).toEqual({ errorName: 'InteractionDayGlobalNotFinalized', args: [12n] });
  });
  it('is null for a failure that never reached the contract', () => {
    expect(revertOf(new Error('fetch failed'))).toBeNull();
  });
  it('is null for a revert whose source dropped the reason, so the next source is asked', () => {
    expect(revertOf(new ContractFunctionRevertedError({ abi: ERRORS, functionName: 'simulateClaimInteractionRewards' }))).toBeNull();
  });
});

describe('a claim that runs without paying', () => {
  it('is told from a claim that does nothing, whatever part of the entries it reads', () => {
    const whole = pendingFromRevert({ errorName: 'InteractionRewardsSimulation', args: [0n, 2n, 4n] }, 9n);
    expect(claimRuns(whole)).toBe(true);
    expect(onlyMovesOn(whole)).toBe(false);
    expect(claimRuns(pendingFromRevert({ errorName: 'NoInteractionRewardsToClaim', args: [] }, 9n))).toBe(false);
  });
});

describe('readPendingRewards', () => {
  const ABI = parseAbi(['error InteractionRewardsSimulation(uint256 paid, uint256 fromDay, uint256 toDay)', 'error FunctionDoesNotExist()']);
  const blocks: unknown[] = [];
  const client = (errorName: 'InteractionRewardsSimulation' | 'FunctionDoesNotExist', window: () => unknown): PreviewClient =>
    ({
      getBlockNumber: async () => 9n,
      simulateContract: async (c: { blockNumber: bigint; args: unknown[] }) => {
        blocks.push(c.blockNumber, c.args[1]);
        throw Object.assign(new Error('reverted'), {
          data: errorName === 'FunctionDoesNotExist' ? encodeErrorResult({ abi: ABI, errorName }) : encodeErrorResult({ abi: ABI, errorName, args: [5n, 1n, 4n] }),
        });
      },
      readContract: async (c: { blockNumber: bigint }) => {
        blocks.push(c.blockNumber);
        return window();
      },
    }) as unknown as PreviewClient;
  const absent = () => {
    throw Object.assign(new Error('reverted'), { data: encodeErrorResult({ abi: ABI, errorName: 'FunctionDoesNotExist' }) });
  };

  it('reads the claim and its window at one block, for the delivery the claim will ask for', async () => {
    blocks.length = 0;
    await expect(readPendingRewards(client('InteractionRewardsSimulation', () => [0n, 2n, 3n, 0n]), DIAMOND, ME, 2)).resolves.toEqual({
      kind: 'exact', amount: 5n, fromDay: 1n, toDay: 4n, atBlock: 9n, window: { from: 0n, to: 2n, total: 3n },
    });
    expect(blocks).toEqual([9n, 2, 9n]);
  });
  it('keeps the figure where the network has no window, and throws where the window was not read', async () => {
    await expect(readPendingRewards(client('InteractionRewardsSimulation', absent), DIAMOND, ME, 0)).resolves.not.toHaveProperty('window');
    await expect(
      readPendingRewards(client('InteractionRewardsSimulation', () => { throw new Error('fetch failed'); }), DIAMOND, ME, 0),
    ).rejects.toThrow('fetch failed');
  });
  it('names an entry the network does not have', async () => {
    await expect(readPendingRewards(client('FunctionDoesNotExist', absent), DIAMOND, ME, 0)).resolves.toEqual({ kind: 'refused', code: 'FunctionDoesNotExist' });
  });
});
