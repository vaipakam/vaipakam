/**
 * What a rental listing that did not finish tells the owner about it and the
 * NFT. A listing step can stop in three places: before the NFT moved, between
 * the NFT's send and the listing, and after the listing itself went out. Only
 * a transaction that settled without effect ({@link TxNotSettledError}) proves
 * the listing is not there: a sent one whose result was not read may stand.
 */
import { TxNotSettledError } from '../contracts/ownReceipt';

/** The `copy.rent` sentence to add, or null when the error says it all. */
export type FailedListingNote = 'listingUnknown' | 'sentNotListed' | 'sentUnknown';

export function failedListingNote(at: {
  err: unknown;
  /** The NFT reached the vault for this listing. */
  nftSent: boolean;
  /** The NFT's own send went out and its result was not read. */
  nftUnread: boolean;
  /** The listing's transaction was handed to the network. */
  listingSent: boolean;
}): FailedListingNote | null {
  if (at.listingSent && !(at.err instanceof TxNotSettledError)) return 'listingUnknown';
  if (at.nftSent) return 'sentNotListed';
  return at.nftUnread ? 'sentUnknown' : null;
}
