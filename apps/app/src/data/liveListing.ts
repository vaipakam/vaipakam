/**
 * The sale listing an offer's collateral carries, for the accept review: what
 * it costs, when it ends, and that a buyer may come first. Read from the
 * protocol's own record (`@vaipakam/lib/parallelListing`); a read that fails
 * is said, never left out.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, Hex } from 'viem';
import { readParallelListing, type ParallelListing } from '@vaipakam/lib/parallelListing';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useTokenMeta } from '../contracts/erc20';
import { ZERO_HASH } from '../contracts/acceptReview';
import { formatDateTime, formatTokenAmountExact } from '../lib/format';

/** The listing in words. `token` is the price token's metadata: undefined
 *  while it is read, null when it could not be. */
export function listingText(
  listing: ParallelListing,
  token: { symbol: string; decimals: number } | null | undefined,
  nowSeconds: number,
): string {
  const t = copy.acceptTerms;
  if (listing.kind === 'unread') return t.listingUnread;
  if (listing.kind === 'not-found') return t.listingNotFound;
  if (listing.kind === 'ended') return t.listingNoLongerSells;
  if (token === undefined) return t.listingChecking;
  const price =
    token === null
      ? t.listingPriceUnnamed
      : (listing.fixedPrice ? t.listingPrice : t.listingPriceNotFixed)(
          `${formatTokenAmountExact(listing.price, token.decimals)} ${token.symbol}`,
        );
  if (listing.endsAt === null) return `${price} ${t.listingNoEnd} ${t.listingBuyerFirst} ${t.liveListing}`;
  const when = formatDateTime(Number(listing.endsAt));
  if (listing.endsAt <= BigInt(nowSeconds)) return `${price} ${t.listingEnded(when)}`;
  return `${price} ${t.listingEnds(when)} ${t.listingBuyerFirst} ${t.liveListing}`;
}

/** The words for the listing `orderHash` names on `offerId`; undefined when
 *  the offer carries no listing. */
export function useLiveListingText(offerId: string | number | undefined, orderHash: Hex): string | undefined {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const has = orderHash !== ZERO_HASH;
  const enabled = has && offerId !== undefined && Boolean(client);
  const listing = useQuery({
    queryKey: ['parallelListing', readChain.chainId, readChain.diamondAddress, String(offerId), orderHash],
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    queryFn: () => readParallelListing(client!, readChain.diamondAddress as Address, BigInt(offerId!), orderHash),
  });
  const token = useTokenMeta(listing.data?.kind === 'listed' ? listing.data.priceAsset : undefined);
  if (!has) return undefined;
  if (listing.isError || !enabled) return copy.acceptTerms.listingUnread;
  if (listing.data === undefined) return copy.acceptTerms.listingChecking;
  return listingText(listing.data, token.data ?? (token.isError ? null : undefined), Math.floor(listing.dataUpdatedAt / 1000));
}
