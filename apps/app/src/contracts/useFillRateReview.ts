/**
 * The rate an accept review shows and the signer signs (`fillRate.ts`). An
 * offer with no market link answers from its typed terms with no read; a
 * rate-linked one is read live for the term the review shows.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { idleAware } from '../lib/idle';
import { readFillRate, type FillRate, type RateFields } from './fillRate';

export interface FillRateReview {
  /** The offer's rate follows a market link. */
  linked: boolean;
  /** The rate, or why the link gives none; undefined while unknown. */
  rate: FillRate | undefined;
  /** The rate the review shows; undefined while unknown or refused. */
  rateBps: bigint | undefined;
  /** The last read failed; the review offers a retry. */
  failed: boolean;
  refetch: () => void;
}

/** @param fields   The offer's rate terms, null while they are not read.
 *  @param termDays The term the review shows. */
export function useFillRateReview(
  fields: RateFields | null,
  termDays: number | null | undefined,
): FillRateReview {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const linked = fields !== null && fields.linkKind !== 0;
  const term = termDays ?? 0;
  const q = useQuery({
    queryKey: [
      'fillRate',
      readChain.chainId,
      fields?.lendingAsset.toLowerCase(),
      fields?.isLenderOffer,
      fields?.linkKind,
      fields?.linkMarginBps,
      fields?.typedLoBps.toString(),
      fields?.typedHiBps.toString(),
      term,
    ],
    enabled: linked && term > 0 && Boolean(client),
    staleTime: 15_000,
    refetchInterval: idleAware(30_000),
    queryFn: () => readFillRate(client!, readChain.diamondAddress, fields!, BigInt(term)),
  });
  // A failed refresh counts as unknown, like the review's other live reads.
  const rate: FillRate | undefined =
    fields === null
      ? undefined
      : !linked
        ? { rateBps: fields.typedRoleRateBps }
        : q.isError
          ? undefined
          : q.data;
  return {
    linked,
    rate,
    rateBps: rate !== undefined && 'rateBps' in rate ? rate.rateBps : undefined,
    failed: linked && q.isError,
    refetch: () => void q.refetch(),
  };
}
