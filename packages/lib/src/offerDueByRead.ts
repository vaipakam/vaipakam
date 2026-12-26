/**
 * #4734 — the due date of offers read through a view that does not carry it
 * (`getOffersWithState`, the paged lists). The one read every app makes for
 * it: from the offer's own record (`getOffer`), and only for the offers that
 * can name a date. It carries only the facet that answers it, so a list on an
 * app's first screen never loads the whole Diamond ABI for it.
 */
import type { Address, PublicClient } from 'viem';
import { OfferCancelFacetABI } from '@vaipakam/contracts/abis';
import { canNameDueBy, type KnownDueBy } from './dueBy';

/** One {@link KnownDueBy} per offer, in order. A failed read is `null`, so a
 *  caller either says the term is unknown or fails its own read. */
export async function readOfferDueBys(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  offers: readonly { id: bigint; offerType: number; assetType: number }[],
): Promise<KnownDueBy[]> {
  return Promise.all(
    offers.map(async (o): Promise<KnownDueBy> => {
      if (!canNameDueBy(o) || o.id === 0n) return 0n;
      try {
        const offer = (await client.readContract({
          address: diamond,
          abi: OfferCancelFacetABI,
          functionName: 'getOffer',
          args: [o.id],
        } as never)) as { dueBy: bigint | number };
        return BigInt(offer.dueBy);
      } catch {
        return null;
      }
    }),
  );
}
