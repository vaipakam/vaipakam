/**
 * #4475 — the opening stamp a review shows: the liquidation line and
 * discount a loan on the collateral would record if it opened now. Read
 * only when the borrower's signature binds it (a borrower accepting a
 * lender's offer, or posting a borrower offer or refinance request, on an
 * ERC-20 collateral the review does not show as illiquid); the signer signs
 * exactly these figures as the borrower's bound and refuses if they have
 * moved against the borrower since (`stampBoundToSign`).
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { idleAware } from '../lib/idle';
import { readOpeningStamp, type OpeningStamp } from './openingStamp';

export interface OpeningStampReview {
  /** The review shows a stamp (and the signature binds it). */
  shown: boolean;
  /** The stamp shown: null when none is shown, undefined while unknown
   *  (loading, or the last read failed). */
  stamp: OpeningStamp | null | undefined;
  /** Nothing about the stamp is still unknown, so the review may sign. */
  known: boolean;
  /** The last read failed; the review offers a retry. */
  failed: boolean;
  refetch: () => void;
}

/**
 * @param subject            Whether the signing party binds a stamp
 *                           (`acceptorBindsStamp` / `makerBindsStamp`) and
 *                           the pair, or null while there is nothing
 *                           to review yet.
 * @param collateralIlliquid The review shows the collateral as illiquid:
 *                           such a collateral stamps neither figure, so
 *                           nothing is shown or bound.
 */
export function useOpeningStampReview(
  subject: { binds: boolean; collateralAsset: string; lendingAsset: string } | null,
  collateralIlliquid: boolean,
): OpeningStampReview {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const shown = subject !== null && subject.binds && !collateralIlliquid;
  const asset = (subject?.collateralAsset ?? '') as `0x${string}`;
  const lending = (subject?.lendingAsset ?? '') as `0x${string}`;
  const q = useQuery({
    queryKey: ['openingStamp', readChain.chainId, asset.toLowerCase(), lending.toLowerCase()],
    enabled: shown && Boolean(client),
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: () => readOpeningStamp(client!, readChain.diamondAddress, asset, lending),
  });
  // A failed refresh counts as unknown, like the review's other live reads:
  // an older answer is not shown as the current one.
  const stamp = shown ? (q.isError ? undefined : q.data) : null;
  return {
    shown,
    stamp,
    known: stamp !== undefined,
    failed: shown && q.isError,
    refetch: () => void q.refetch(),
  };
}
