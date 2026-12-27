/**
 * #4537 C4 round 2 — the borrower rest a basket loan holds for its borrower
 * position holder after an in-kind close-out.
 *
 * At the close-out each leg's rest goes free to the borrower position holder,
 * except when that holder was flagged then: the rest stays in the borrower's
 * vault, under the loan's lien, until the holder (once clear) runs
 * the borrower claim, `claimAsBorrower`. The chain's own read, `getBasketRestHeld`, states it per
 * leg; this module reads it and nothing else, so the card never shows an
 * amount the chain does not hold for that side.
 *
 * A read the chain refuses (a Diamond without the read, or a loan that is not
 * a basket) is "nothing held"; a transport failure is `unconfirmed`, never
 * "nothing held".
 */
import { pairBasketRest } from '@vaipakam/lib/basketRest';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { isRevert } from './liveLoanRow';

/**
 * Whether the chain lets the borrower position holder run the borrower claim
 * on a loan in this status, and so whether a held basket rest can be waiting
 * for that holder. Mirrors the contract rule
 * `LibCloseoutFreeze.borrowerClaimableStatus`: Repaid, Defaulted and
 * InternalMatched. The app's `liquidated` is Defaulted on chain.
 *
 * A rest is held whenever the holder was flagged at the close-out, and the
 * close-out may be a default or liquidation in kind, but also a holder's exit
 * or a swap-to-repay full close that ends the loan Repaid (#4824 r9). Every
 * held-rest read and surface gates on this one rule, never on the default
 * statuses alone.
 */
export function borrowerClaimableStatus(status: string | null | undefined): boolean {
  return (
    status === 'repaid' ||
    status === 'defaulted' ||
    status === 'liquidated' ||
    status === 'internal_matched'
  );
}

/** One leg's held rest. */
export interface HeldRest {
  asset: `0x${string}`;
  amount: bigint;
}

/** The legs with a rest held for the borrower position holder, in leg order. */
export async function readBasketRestHeld(
  publicClient: Pick<PublicClient, 'readContract'>,
  diamond: `0x${string}`,
  loanId: number | string,
): Promise<HeldRest[] | 'unconfirmed'> {
  try {
    const [assets, amounts] = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getBasketRestHeld',
      args: [BigInt(loanId)],
    } as never)) as readonly [readonly `0x${string}`[], readonly bigint[]];
    // Lists that do not match say nothing about a missing amount.
    const rest = pairBasketRest(assets, amounts);
    if (rest === null) return 'unconfirmed';
    return rest.filter((r) => r.amount > 0n);
  } catch (e) {
    return isRevert(e) ? [] : 'unconfirmed';
  }
}

/** The held rest of `loanId` on the active chain. Disabled until `enabled`. */
export function useBasketRestHeld(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['basketRestHeld', readChain.chainId, loanId],
    enabled: enabled && Boolean(client) && loanId > 0,
    queryFn: () => readBasketRestHeld(client!, readChain.diamondAddress, loanId),
    // A transport failure is asked again soon rather than kept.
    refetchInterval: (q) => (q.state.data === 'unconfirmed' ? 30_000 : false),
  });
}
