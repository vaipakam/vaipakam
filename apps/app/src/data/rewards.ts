/**
 * Interaction rewards (VPFI) — pull-model, claimable after a loan
 * closes AND the cross-chain reward day finalizes. What a claim made now
 * would do is the protocol's own answer (`@vaipakam/lib/rewardClaimPreview`):
 * it pays, it runs without paying, it waits for a named day, or there is
 * nothing to claim.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { readPendingRewards, type PendingRewards } from '@vaipakam/lib/rewardClaimPreview';
import { isMissingSelectorError } from '../contracts/preflights';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';

/** `RewardDelivery.Default`, the delivery `claimInteractionRewards` asks for. */
const DEFAULT_DELIVERY = 0;

/** What a claim made now would do. `exact` RUNS, whatever it pays: a claim
 *  that would do nothing is refused by the protocol, so one that pays zero
 *  still moves the wallet's claim on and is offered as that. */
export type RewardsAnswer = Extract<PendingRewards, { kind: 'exact' | 'waiting' | 'none' }>;

export interface RewardsSnapshot {
  answer: RewardsAnswer;
  /** What a claim made now pays (18-dec); zero when it pays nothing. The
   *  amount never decides whether a claim is offered: {@link claimRuns} does. */
  pending: bigint;
}

/**
 * The claim would refuse for an OPERATIONAL reason (paused, held, refused, no
 * funds to pay it), which is not the same as nothing owed (#2459 r1): the
 * card says the rewards could not be checked and offers the set-aside part on
 * its own.
 */
export class ClaimPreviewUnavailable extends Error {
  readonly errorName: string;
  constructor(errorName: string) {
    super(`claim preview unavailable: ${errorName}`);
    this.name = 'ClaimPreviewUnavailable';
    this.errorName = errorName;
  }
}

/** The card's snapshot from the protocol's answer; null = rewards are not on
 *  this network, and the card is hidden, never a zero (#4641). Pure. */
export function rewardsSnapshot(preview: PendingRewards): RewardsSnapshot | null {
  switch (preview.kind) {
    case 'exact':
      return { answer: preview, pending: preview.amount };
    case 'waiting':
    case 'none':
      return { answer: preview, pending: 0n };
    case 'not-started':
      return { answer: { kind: 'none' }, pending: 0n };
    case 'refused':
      if (preview.code === 'FunctionDoesNotExist') return null;
      throw new ClaimPreviewUnavailable(preview.code);
    default:
      throw new ClaimPreviewUnavailable(preview.kind);
  }
}

/**
 * #2489 r2 — the VPFI set aside for this wallet (`getSanctionsHeldReward`),
 * read on its OWN: the combined claim's preview can be unavailable (an
 * exhausted pool, a held staging page) exactly when this balance is the part
 * the wallet can still take, through `claimHeldInteractionRewards`. Null only
 * where the Diamond answers that it has no such view (not on this network:
 * no line is shown); any other failure throws, so the card never claims there
 * is nothing when it could not check (#4641).
 */
export function useHeldReward() {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['interactionRewards', 'held', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(publicClient),
    refetchInterval: signalAware(60_000),
    queryFn: () => readHeldReward(publicClient!, readChain.diamondAddress, address!),
  });
}

/** The read behind {@link useHeldReward}: the wallet's held balance; null
 *  only for a confirmed missing route (not on this network); any other
 *  failure throws. Pure over its client, for the tests. */
export async function readHeldReward(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  user: Address,
): Promise<bigint | null> {
  try {
    const [held] = (await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getSanctionsHeldReward',
      args: [user],
    })) as readonly [bigint, bigint];
    return held;
  } catch (err) {
    // Only a confirmed missing route is absent (null): the held balance is
    // not on this network and the card shows no line for it, never a zero.
    // Any other failure, a revert included, is unknown and rethrows (#4641).
    if (isMissingSelectorError(err)) return null;
    throw err;
  }
}

export function useInteractionRewards() {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  return useQuery({
    queryKey: ['interactionRewards', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(publicClient),
    // RPC read-diet PR A — receipt + focus + push + 180s net (§4.1.2).
    refetchInterval: signalAware(60_000),
    // The figure, its window and the day it waits for are one block's answer.
    queryFn: async (): Promise<RewardsSnapshot | null> =>
      rewardsSnapshot(await readPendingRewards(publicClient!, readChain.diamondAddress, address!, DEFAULT_DELIVERY)),
  });
}
