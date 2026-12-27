import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import { claimRuns } from '@vaipakam/lib/rewardClaimPreview';
import { ClaimPreviewUnavailable, readHeldReward, rewardsSnapshot } from './rewards';

/** The card's snapshot keeps what the protocol answered: whether a claim runs
 *  never follows from what it pays, and a known wait is not a failed check. */
describe('rewardsSnapshot', () => {
  const exact = (amount: bigint) => ({ kind: 'exact', amount, fromDay: 2n, toDay: 4n, atBlock: 9n }) as const;

  it('carries the amount a claim pays', () => {
    expect(rewardsSnapshot(exact(123n))).toEqual({ answer: exact(123n), pending: 123n });
  });
  it('keeps a claim that runs without paying apart from nothing to claim', () => {
    const unpaid = rewardsSnapshot(exact(0n))!;
    expect([unpaid.pending, claimRuns(unpaid.answer)]).toEqual([0n, true]);
    const none = rewardsSnapshot({ kind: 'none' })!;
    expect([none.pending, claimRuns(none.answer)]).toEqual([0n, false]);
    expect(rewardsSnapshot({ kind: 'not-started' })).toEqual({ answer: { kind: 'none' }, pending: 0n });
  });
  it('keeps the day and the reason a claim waits for', () => {
    const waiting = { kind: 'waiting', day: 7n, why: 'delivery', atBlock: 9n } as const;
    expect(rewardsSnapshot(waiting)).toEqual({ answer: waiting, pending: 0n });
  });
  it('surfaces an operational refusal, never as nothing owed (#2459 r1)', () => {
    expect(() => rewardsSnapshot({ kind: 'paused' })).toThrow(ClaimPreviewUnavailable);
    expect(() => rewardsSnapshot({ kind: 'short', why: 'backing', needed: 5n, available: 2n })).toThrow(ClaimPreviewUnavailable);
    expect(() => rewardsSnapshot({ kind: 'refused', code: 'StagingHeld' })).toThrow(ClaimPreviewUnavailable);
  });
  it('is absent only where the network has no such entry (#4641)', () => {
    expect(rewardsSnapshot({ kind: 'refused', code: 'FunctionDoesNotExist' })).toBeNull();
  });
});

/**
 * #2489 r2 — the held balance is read on its OWN, so the Claim Center can
 * offer it exactly when the combined claim's preview is unavailable.
 */
describe('readHeldReward', () => {
  const DIAMOND = '0xdia0000000000000000000000000000000000000' as const;
  const USER = '0x00000000000000000000000000000000000a11ce' as const;
  const client = (read: () => unknown) => ({ readContract: async () => read() }) as never;

  it('returns the wallet held balance', async () => {
    await expect(readHeldReward(client(() => [7n, 9n]), DIAMOND, USER)).resolves.toBe(7n);
  });

  it('a missing route (the view absent on this chain) is absent (null), never a zero', async () => {
    const missing = () => {
      throw new Error('execution reverted: FunctionDoesNotExist()');
    };
    await expect(readHeldReward(client(missing), DIAMOND, USER)).resolves.toBeNull();
  });

  it('any other revert is unknown and rethrows, never zero (#4641)', async () => {
    const reverted = () => {
      const inner = new ContractFunctionRevertedError({ abi: [], data: undefined, functionName: 'getSanctionsHeldReward' });
      const err = new BaseError('reverted');
      (err as unknown as { walk: (fn: unknown) => unknown }).walk = () => inner;
      throw err;
    };
    await expect(readHeldReward(client(reverted), DIAMOND, USER)).rejects.toThrow('reverted');
  });

  it('a transport failure throws — never read as "nothing held"', async () => {
    await expect(readHeldReward(client(() => { throw new Error('fetch failed'); }), DIAMOND, USER)).rejects.toThrow(
      'fetch failed',
    );
  });
});
