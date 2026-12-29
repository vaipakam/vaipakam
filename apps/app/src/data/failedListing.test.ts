import { describe, expect, it } from 'vitest';
import { TxNotSettledError } from '../contracts/ownReceipt';
import { failedListingNote } from './failedListing';

const at = { err: new Error('timed out'), nftSent: true, nftUnread: false, listingSent: false };

describe('failedListingNote', () => {
  it('never says a listing that was sent is not listed while its result is unread', () => {
    expect(failedListingNote({ ...at, listingSent: true })).toBe('listingUnknown');
    // The same when the NFT was in the vault from the start.
    expect(failedListingNote({ ...at, nftSent: false, listingSent: true })).toBe('listingUnknown');
  });

  it('says it is not listed when the listing was never sent, or settled without effect', () => {
    expect(failedListingNote(at)).toBe('sentNotListed');
    const reverted = new TxNotSettledError('reverted', '0x01', 'createOffer');
    expect(failedListingNote({ ...at, err: reverted, listingSent: true })).toBe('sentNotListed');
    expect(failedListingNote({ ...at, err: reverted, nftSent: false, listingSent: true })).toBeNull();
  });

  it('keeps an unread NFT send apart, and adds nothing when nothing moved', () => {
    expect(failedListingNote({ ...at, nftSent: false, nftUnread: true })).toBe('sentUnknown');
    expect(failedListingNote({ ...at, nftSent: false })).toBeNull();
  });
});
