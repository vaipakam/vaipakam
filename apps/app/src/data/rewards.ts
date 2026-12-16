/**
 * Interaction rewards (VPFI) — pull-model, claimable after a loan
 * closes AND the cross-chain reward day finalizes. `waiting` captures
 * the finalization window so the UI can show an honest "being
 * finalized" state instead of a zero that looks like "no rewards".
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Address,
  type PublicClient,
} from 'viem';
import { isMissingSelectorError } from '../contracts/preflights';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';

export interface RewardsSnapshot {
  /** Claimable VPFI (18-dec) right now. */
  pending: bigint;
  /** True when a reward day is still finalizing for this user. */
  waiting: boolean;
  /** #1787 — the part of the wallet's reward entries a claim made now reads,
   *  when it is only part of them; absent when the claim reads every entry
   *  (or the Diamond predates the claim window). */
  window?: ClaimWindow;
  /** #1787 — a claim made now runs, pays nothing and reads only part of the
   *  entries: its one effect is to move the claim on to the next part, which
   *  is the only action that lets a later claim reach the rest. */
  movesOnOnly: boolean;
}

/** #1787 — the reward entries a claim made now reads: positions
 *  `from` (inclusive) to `to` (exclusive) of the wallet's `total`. */
export interface ClaimWindow {
  from: bigint;
  to: bigint;
  total: bigint;
}

/** The outcome of running the claim for the wallet: what it would pay, and
 *  whether it would run at all (`runs` is false where the claim's revert
 *  means nothing is owed). */
export interface ClaimOutcome {
  paid: bigint;
  runs: boolean;
}

/**
 * The EXACT claimable figure, read BY EXECUTION (A2-iii): the Diamond's
 * `simulateClaimInteractionRewards` runs the real claim for `user` and then
 * always reverts with `InteractionRewardsSimulation(paid, fromDay, toDay)`,
 * so an `eth_call` (viem's `simulateContract`) carries the figure in its
 * revert data and nothing it did survives. A different revert is what the
 * claim itself would revert with. Only the reverts that MEAN nothing is owed
 * read as zero ({NOTHING_OWED_REVERTS}); every other one — the pause, a
 * staging hold, a sanctions refusal — throws {ClaimPreviewUnavailable}, so
 * the card says "unavailable" instead of telling a user whose rewards are
 * merely held that there is nothing (#2459 r1). The lens's
 * `previewInteractionRewards` view still exists for on-chain readers, as a
 * conservative lower bound; the app reads the exact figure.
 */
/** The claim's reverts that mean nothing is claimable — and only those. */
export const NOTHING_OWED_REVERTS: ReadonlySet<string> = new Set([
  'NoInteractionRewardsToClaim',
  'InteractionEmissionsNotStarted',
]);

/**
 * The claim would revert for an OPERATIONAL reason (paused, held, refused),
 * not because nothing is owed. Deliberately not a viem error: the snapshot
 * hook maps viem reverts to its quiet empty state, and this must not be.
 */
export class ClaimPreviewUnavailable extends Error {
  readonly errorName: string;
  constructor(errorName: string) {
    super(`claim preview unavailable: ${errorName}`);
    this.name = 'ClaimPreviewUnavailable';
    this.errorName = errorName;
  }
}

export async function previewClaimByExecution(
  client: Pick<PublicClient, 'simulateContract'>,
  diamond: Address,
  user: Address,
): Promise<bigint> {
  return (await previewClaimOutcome(client, diamond, user)).paid;
}

/** {@link previewClaimByExecution}, keeping whether the claim would RUN: a
 *  claim that pays nothing can still run, when it moves the claim window on
 *  (#1787), and that is a different answer from "nothing is owed". */
export async function previewClaimOutcome(
  client: Pick<PublicClient, 'simulateContract'>,
  diamond: Address,
  user: Address,
): Promise<ClaimOutcome> {
  try {
    await client.simulateContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'simulateClaimInteractionRewards',
      args: [user, 0 /* RewardDelivery.Default */],
      account: user,
    });
  } catch (err) {
    const revert =
      err instanceof BaseError
        ? err.walk((e) => e instanceof ContractFunctionRevertedError)
        : null;
    if (revert instanceof ContractFunctionRevertedError) {
      if (revert.data?.errorName === 'InteractionRewardsSimulation') {
        const [paid] = (revert.data.args ?? [0n]) as readonly [bigint, bigint, bigint];
        return { paid, runs: true };
      }
      const name = revert.data?.errorName ?? 'unknown';
      if (NOTHING_OWED_REVERTS.has(name)) return { paid: 0n, runs: false };
      throw new ClaimPreviewUnavailable(name);
    }
    // Empty return data is not the Diamond's answer (an unrouted selector
    // reverts FunctionDoesNotExist), so it says nothing about what is owed:
    // unknown, never "nothing owed" (#4641).
    const zero =
      err instanceof BaseError &&
      err.walk((e) => e instanceof ContractFunctionZeroDataError) !== null;
    if (zero) throw new ClaimPreviewUnavailable('ZeroData');
    throw err;
  }
  // The entry cannot return: it reverts by construction. A return means the
  // routed code is not this one, and a figure invented here would be wrong.
  throw new Error('simulateClaimInteractionRewards returned without reverting');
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

/**
 * #1787 — the claim window (`getRewardClaimWindow`): the part of the wallet's
 * reward entries a claim made now reads. Null only where the Diamond
 * answers that it has no such view (it predates the window, and its claim
 * reads every entry; no window line is shown and no figure is drawn from
 * it); any other failure throws, so the card never reports a window it did
 * not read (#4641).
 */
export async function readClaimWindow(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  user: Address,
): Promise<ClaimWindow | null> {
  try {
    const [from, to, total] = (await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getRewardClaimWindow',
      args: [user],
    })) as readonly [bigint, bigint, bigint, bigint];
    return { from, to, total };
  } catch (err) {
    // Only a confirmed missing route means "predates the window" (#4641).
    if (isMissingSelectorError(err)) return null;
    throw err;
  }
}

/** #1787 — the snapshot's window fields from the claim's outcome and the
 *  window. Pure, so the rule is tested once: a window is kept only when it
 *  covers part of the entries, and a claim that runs paying nothing over
 *  such a window only moves on. */
export function windowFields(
  outcome: ClaimOutcome,
  window: ClaimWindow | null,
): Pick<RewardsSnapshot, 'window' | 'movesOnOnly'> {
  const partial = window !== null && window.to - window.from < window.total;
  return {
    ...(partial ? { window } : {}),
    movesOnOnly: partial && outcome.runs && outcome.paid === 0n,
  };
}

export function useInteractionRewards() {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  return useQuery({
    queryKey: ['interactionRewards', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(publicClient),
    // RPC read-diet PR A — receipt + focus + push + 180s net (§4.1.2).
    refetchInterval: signalAware(60_000),
    // Null = interaction rewards are not on this network (a confirmed
    // missing route): the card is hidden, never a zero (#4641, Security).
    queryFn: async (): Promise<RewardsSnapshot | null> => {
      try {
        const [outcome, claimability, window] = await Promise.all([
          previewClaimOutcome(publicClient!, readChain.diamondAddress, address!),
          publicClient!.readContract({
            address: readChain.diamondAddress,
            abi: DIAMOND_ABI_VIEM,
            functionName: 'getInteractionClaimability',
            args: [address!],
          }) as Promise<readonly [bigint, bigint, bigint, boolean, bigint]>,
          readClaimWindow(publicClient!, readChain.diamondAddress, address!),
        ]);
        return {
          pending: outcome.paid,
          waiting: (claimability[4] ?? 0n) > 0n,
          ...windowFields(outcome, window),
        };
      } catch (err) {
        // Only a confirmed missing route means "rewards facet absent on
        // this chain" → null, and the card is hidden: it never says
        // "nothing to claim" for a feature this network does not have. Any
        // other failure, a revert included (#4641), is NOT "no rewards" —
        // rethrow so the card shows unavailable.
        if (isMissingSelectorError(err)) return null;
        throw err;
      }
    },
  });
}
