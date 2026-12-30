/**
 * OFF-41, OFF-45 — one offer as the chain holds it, read at one block: its
 * stored terms, the state the protocol reports, and the loan it is tied to
 * when it is a loan-sale or offset offer. The detail page acts on this read,
 * never on the index's row, so a stale book can never offer an action the
 * protocol would refuse.
 *
 * The protocol keeps no count of offers, and an offer cancelled before
 * anything filled it has its terms cleared, so an id with no stored terms
 * is reported as exactly that: cancelled, or never posted. Which one is not
 * known, and the page says so.
 */
import type { PublicClient } from 'viem';
import { ASSET_ERC20, OFFER_TYPE_LENDER } from '../positions/model';
import { ZERO_ADDRESS, type StoredOffer } from './acceptTerms';
import type { BookKind } from './book';
import { readOfferHolder } from './parties';
import { readLinkedLoanId, readOffer, readOfferRouteDead, readOfferState, type OfferState } from './reads';

type Hex = `0x${string}`;

export type OfferDetail =
  | { kind: 'no-terms'; id: bigint; block: bigint }
  | {
      kind: 'offer';
      id: bigint;
      offer: StoredOffer;
      state: OfferState;
      /** What the offer is for, from the chain (never `refinance-unknown`). */
      purpose: Exclude<BookKind, 'refinance-unknown'>;
      /** The running loan a loan-sale or offset offer is tied to; 0 otherwise. */
      linkedLoanId: bigint;
      /** #4245 — for an open loan-sale, offset or refinance offer, whether
       *  the route it is bound to is dead (it can never complete, and anyone
       *  may cancel it); null for every other offer, or when unread. */
      routeDead: boolean | null;
      /** #3744 — the wallet the offer belongs to (`readOfferHolder`); null when
       *  it is not open or was not read. */
      owner: Hex | null;
      block: bigint;
    };

export function purposeOf(o: Pick<StoredOffer, 'offerType' | 'refinanceTargetLoanId'>, linkedLoanId: bigint): Exclude<BookKind, 'refinance-unknown'> {
  if (linkedLoanId !== 0n) return o.offerType === OFFER_TYPE_LENDER ? 'offset' : 'loan-sale';
  return o.offerType !== OFFER_TYPE_LENDER && o.refinanceTargetLoanId > 0n ? 'refinance' : 'plain';
}

export async function readOfferDetail(client: PublicClient, diamond: Hex, id: bigint): Promise<OfferDetail> {
  const block = await client.getBlockNumber({ cacheTime: 0 });
  const at = { blockNumber: block };
  const offer = await readOffer(client, diamond, id, at);
  if (offer.creator.toLowerCase() === ZERO_ADDRESS) return { kind: 'no-terms', id, block };
  const [state, linkedLoanId] = await Promise.all([readOfferState(client, diamond, id, at), readLinkedLoanId(client, diamond, id, at)]);
  const purpose = purposeOf(offer, linkedLoanId);
  const routeDead = state === 'open' && purpose !== 'plain' ? await readOfferRouteDead(client, diamond, id, at) : null;
  const owner = state === 'open' ? await readOfferHolder(client, diamond, offer, block) : null;
  return { kind: 'offer', id, offer, state, purpose, linkedLoanId, routeDead, owner, block };
}

/** #4245 — what the offer's page states about its route: `dead` (it can
 *  never complete), `unread` (a bound offer whose verdict the chain did not
 *  give: unknown, never live), or nothing (not open, or a plain offer, which
 *  is bound to no position). */
export function detailRouteVerdict(d: Pick<Extract<OfferDetail, { kind: 'offer' }>, 'state' | 'purpose' | 'routeDead'>): 'dead' | 'unread' | null {
  if (d.state !== 'open' || d.purpose === 'plain') return null;
  return d.routeDead === true ? 'dead' : d.routeDead === null ? 'unread' : null;
}

/** What the reader may do with an offer from its detail page. Taking it is
 *  offered here for a loan of an ERC-20 against ERC-20 collateral that is a
 *  plain offer, a refinance request or a sale of a running loan's lender
 *  position (the shared acceptance flow, with the sale's own review), for an
 *  owner's NFT listed for rent (the rental flow) and for a renter's request
 *  (the owner's flow); every other kind says where it is taken instead. */
export type DetailAction =
  | { kind: 'accept' }
  /** An owner's NFT listed for rent: rented here (NFT-02). */
  | { kind: 'rent' }
  /** A renter's request to rent an NFT: an owner takes it here. */
  | { kind: 'take-request' }
  | { kind: 'cancel' }
  /** The viewer posted it and another wallet holds its token now: only that
   *  wallet may cancel it. */
  | { kind: 'moved' }
  | { kind: 'clean-up' }
  /** #4245 — an open offer whose route is dead: it can never complete, and
   *  anyone may cancel it (what it holds goes back to its holder). */
  | { kind: 'clear-dead' }
  | { kind: 'connect' }
  /** An NFT loan, a basket, a collection offer or an offset: not taken in
   *  this app yet. */
  | { kind: 'elsewhere'; why: 'nft' | 'offset' | 'basket' | 'collection' }
  /** What the offer's collateral is could not be read, so nothing is
   *  offered until it is. */
  | { kind: 'collateral-unread' }
  /** Nothing to do: the offer ended. */
  | { kind: 'none' };

export function detailAction(d: Extract<OfferDetail, { kind: 'offer' }>, viewer: Hex | null): DetailAction {
  const o = d.offer;
  const same = (a: Hex) => viewer !== null && a.toLowerCase() === viewer.toLowerCase();
  if (d.state === 'expired') return viewer === null ? { kind: 'connect' } : { kind: 'clean-up' };
  if (d.state !== 'open') return { kind: 'none' };
  // The right to cancel follows the offer's token. An owner that was not
  // read falls back to the creator; the cancel's own check decides.
  if (same(d.owner ?? o.creator)) return { kind: 'cancel' };
  if (d.routeDead === true) return viewer === null ? { kind: 'connect' } : { kind: 'clear-dead' };
  if (same(o.creator)) return { kind: 'moved' };
  if (d.purpose === 'offset') return { kind: 'elsewhere', why: 'offset' };
  if (o.assetType !== ASSET_ERC20) {
    if (viewer === null) return { kind: 'connect' };
    return o.offerType === OFFER_TYPE_LENDER ? { kind: 'rent' } : { kind: 'take-request' };
  }
  if (o.collateralKind === 'unread') return { kind: 'collateral-unread' };
  // A listed basket loan is bought here (its own review reads the loan's
  // assets); an offer to open a basket loan is not taken here yet.
  if (o.collateralKind === 'basket') {
    if (d.purpose !== 'loan-sale') return { kind: 'elsewhere', why: 'basket' };
  } else if (o.collateralKind === 'collection') return { kind: 'elsewhere', why: 'collection' };
  else if (o.collateralAssetType !== ASSET_ERC20) return { kind: 'elsewhere', why: 'nft' };
  return viewer === null ? { kind: 'connect' } : { kind: 'accept' };
}
