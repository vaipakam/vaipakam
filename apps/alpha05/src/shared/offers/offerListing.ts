/**
 * Where a collateral sale listing posted on an offer stands. The offer's own
 * record keeps the order's hash after the listing has ended (the position it
 * was posted for moved, closed or was replaced), so the hash alone never says
 * that the collateral can still be sold: the protocol's `offerListing` does.
 */
import { parseAbi, type PublicClient } from 'viem';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

/** `OfferParallelSaleFacet.offerListing`, written out so a page does not
 *  carry that facet's whole ABI; a test holds it to the exported one. */
export const OFFER_LISTING_ABI = parseAbi(['function offerListing(uint96 offerId) view returns (bytes32 orderHash, bool live, address seller, uint256 loanId, bool fillable, uint256 opensAt)']);

/** `none`: no listing is recorded. `live`: it stands (before a loan opens
 *  from the offer it can sell at once; after, only once the borrower side has
 *  been held for the set wait, `fillable` and `opensAt`).
 *  `ended`: recorded, and it can no longer sell. `unread`: one is recorded
 *  and where it stands could not be read. */
export type OfferListing = 'none' | 'live' | 'ended' | 'unread';

const NO_HASH = /^0x0*$/;

/** The listing on `offer`, asked only where its record names one. A failed
 *  source is thrown, as every read on the own rail is. */
export async function readOfferListing(
  c: Pick<PublicClient, 'readContract'>,
  diamond: Hex,
  offer: { id: bigint; parallelSaleOrderHash: Hex },
  blockNumber?: bigint,
): Promise<OfferListing> {
  if (NO_HASH.test(offer.parallelSaleOrderHash)) return 'none';
  const v = await answerOrNull(c.readContract({ address: diamond, abi: OFFER_LISTING_ABI, functionName: 'offerListing', args: [offer.id], blockNumber }));
  if (v === null) return 'unread';
  // Taken down between the offer's own read and this one.
  if (NO_HASH.test(v[0])) return 'none';
  return v[1] ? 'live' : 'ended';
}
