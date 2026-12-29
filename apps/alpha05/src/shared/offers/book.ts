/**
 * OFF-39, OFF-40 — the offer book: every open offer on the chain, newest
 * first, as the indexer files it (the world rail, RB-RAILS). The index only
 * NAMES candidates: an offer's state and terms are read from the chain on
 * its detail page before anything is offered (OFF-41), so a row here never
 * carries an action of its own.
 *
 * What the index cannot establish is said, never guessed: a lapsed offer
 * still filed as active is shown as expired (expiry is lazy on-chain), a
 * row whose answer does not have the expected shape is counted as unread
 * instead of being dropped, and a failed read is a degraded-source warning,
 * never an empty book.
 */
import { getAddress } from 'viem';
import { knownDueBy, offerTermNow } from '@vaipakam/lib/dueBy';
import { ASSET_ERC20, OFFER_TYPE_LENDER } from '../positions/model';
import type { IndexerClient } from '../reads/world/indexerClient';
import type { ListedCollateral, OfferLeg } from './offerCollateral';
import type { OfferLineFields } from './offerLine';

type Hex = `0x${string}`;

/** How many offers one read of the book covers. */
export const BOOK_PAGE = 50;

/** What an offer is for, as the index records it. `refinance-unknown`: the
 *  index has not read whether it is a refinance request. A loan sale buys a
 *  running loan's lender position; an offset closes a borrower's loan early
 *  by handing it to whoever takes the offer. */
export type BookKind = 'plain' | 'refinance' | 'refinance-unknown' | 'loan-sale' | 'offset';

/** A row of the offer book: what the offer lends or asks for, and its
 *  collateral as far as the list knows it. */
export type BookRow = BookRowBase & ListedCollateral;

/** A row with one collateral: the only kind a market of two tokens lists. */
export type PairRow = BookRowBase & Extract<ListedCollateral, { collateralKind: 'single' }>;

export interface BookRowBase extends OfferLineFields {
  fillMode?: number;
  useFullTermInterest?: boolean;
  /** #4734 (Codex #4884 r3) — the term a fill at the row's read time would
   *  bind, read through the one rule (`@vaipakam/lib/dueBy`): on a request
   *  due by a date, the whole days left to it, never the stored figure. A
   *  market check reads the term at its own clock from `dueBy`.
   *  term-at-fill: resolved when the row is read. */
  durationDays: bigint;
  /** #4734 — the date a request must be repaid by (unix seconds); 0 when it
   *  names a term instead. A request whose date the index has not read has
   *  no known term, so it is counted as unread and is never a row here. */
  dueBy: bigint;
  creator: Hex;
  amountFilled: bigint;
  /** 0 = never expires. */
  expiresAt: bigint;
  kind: BookKind;
  /** #3205: the offer is bound to a loan position that moved since it
   *  opened, so it can never complete. Null when the index cannot tell. */
  moved: boolean | null;
  /** #3734 — the maker's standing on this network's Terms as the index
   *  reads it: `exempt` for a listing that sells the maker's own loan or
   *  collateral (never marked), `unknown` when the index does not say. The
   *  offer's page reads the protocol's own verdict before anything is
   *  offered; this only marks the list. */
  makerTerms: MakerTerms;
}

export type MakerTerms = 'current' | 'not-current' | 'exempt' | 'none' | 'unknown';

export function makerTermsOf(o: Json): MakerTerms {
  const t = o.makerTerms as { state?: unknown } | null | undefined;
  switch (t?.state) {
    case 'current':
      return 'current';
    case 'not-current':
      return 'not-current';
    case 'exempt':
      return 'exempt';
    case 'no-terms-in-force':
      return 'none';
    default:
      return 'unknown';
  }
}

export interface BookPage {
  rows: BookRow[];
  /** Rows the index returned that this app could not read. */
  unread: number;
  /** Where the next, older page starts; null at the end of the book. */
  nextBefore: string | null;
}

type Json = Record<string, unknown>;

const HEX = /^0x[0-9a-fA-F]{40}$/;

function big(v: unknown): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  throw new Error('not a whole number');
}

function addr(v: unknown): Hex {
  // The index stores addresses lowercased; shown in checksum form, as
  // every other address on the page is.
  if (typeof v === 'string' && HEX.test(v)) return getAddress(v);
  throw new Error('not an address');
}

function kindOf(o: Json, offerType: number): BookKind {
  if (o.isSaleVehicle === true) return 'loan-sale';
  if (o.isOffsetVehicle === true) return 'offset';
  // Only a borrowing request can ask to refinance.
  if (offerType === OFFER_TYPE_LENDER) return 'plain';
  const target = o.refinanceTargetLoanId;
  if (target === null || target === undefined) return 'refinance-unknown';
  return big(target) > 0n ? 'refinance' : 'plain';
}

function movedOf(o: Json): boolean | null {
  const flow = o.positionFlow as { movedSinceOpened?: unknown } | null | undefined;
  if (flow === null) return false;
  return flow?.movedSinceOpened === true ? true : flow?.movedSinceOpened === false ? false : null;
}

/** #4734 — the row's due-by date, through the one rule (`knownDueBy`): 0 on
 *  an offer that names a term. Throws on a request whose date the index has
 *  not read: its stored term is not its term. */
function dueByOf(o: Json, offerType: number, assetType: number): bigint {
  const dueBy = knownDueBy({ offerType, assetType, dueBy: o.dueBy === null || o.dueBy === undefined ? null : big(o.dueBy) });
  if (dueBy === null) throw new Error('the request’s due date is not read');
  return dueBy;
}

/** A basket's assets as the index filed them; null when it has not read them
 *  (or not since the offer last changed). Throws on a leg it cannot read. */
function indexLegs(v: unknown): OfferLeg[] | null {
  const r = v as { state?: unknown; found?: unknown; legs?: unknown } | null | undefined;
  if (r?.state !== 'read' || r.found !== 'basket' || !Array.isArray(r.legs)) return null;
  return (r.legs as Json[]).map((l) => ({ asset: addr(l.asset), amount: big(l.amount), lenderCapBps: Number(big(l.lenderCapBps ?? 0)) }));
}

/** What the index says of the offer's collateral. */
function collateralFrom(o: Json, offerType: number, assetType: number): ListedCollateral {
  const collateralAssetType = Number(big(o.collateralAssetType));
  const collateralAsset = addr(o.collateralAsset);
  const loan = assetType === ASSET_ERC20;
  if (loan && collateralAssetType === ASSET_ERC20 && BigInt(collateralAsset) === 0n) return { collateralKind: 'basket', legs: indexLegs(o.collateralLegs) };
  if (loan && collateralAssetType !== ASSET_ERC20 && offerType === OFFER_TYPE_LENDER) return { collateralKind: 'nft', collateralAsset, collateralAssetType };
  const collateralAmount = big(o.collateralAmount);
  return {
    collateralKind: 'single',
    collateralAssetType,
    collateralAsset,
    collateralAmount,
    collateralAmountMax: offerType === OFFER_TYPE_LENDER ? collateralAmount : o.collateralAmountMax === null || o.collateralAmountMax === undefined ? null : big(o.collateralAmountMax),
    collateralTokenId: big(o.collateralTokenId),
    collateralQuantity: big(o.collateralQuantity),
  };
}

/** One indexer row as a book row; throws on any field it cannot read. */
export function bookRowFrom(o: Json): BookRow {
  const offerType = Number(big(o.offerType));
  const assetType = Number(big(o.assetType));
  const dueBy = dueByOf(o, offerType, assetType);
  return {
    ...collateralFrom(o, offerType, assetType),
    id: big(o.offerId),
    fillMode: typeof o.fillMode === 'number' ? o.fillMode : undefined,
    useFullTermInterest: typeof o.useFullTermInterest === 'boolean' ? o.useFullTermInterest : undefined,
    creator: addr(o.creator),
    offerType,
    assetType,
    lendingAsset: addr(o.lendingAsset),
    amount: big(o.amount),
    amountMax: big(o.amountMax),
    amountFilled: big(o.amountFilled),
    interestRateBps: big(o.interestRateBps),
    interestRateBpsMax: big(o.interestRateBpsMax),
    durationDays: BigInt(offerTermNow({ durationDays: big(o.durationDays), dueBy })),
    dueBy,
    tokenId: big(o.tokenId),
    quantity: big(o.quantity),
    prepayAsset: addr(o.prepayAsset),
    expiresAt: big(o.expiresAt),
    kind: kindOf(o, offerType),
    moved: movedOf(o),
    makerTerms: makerTermsOf(o),
  };
}

/** One page of the book, newest first, older than `before` when given.
 *  Throws (the indexer's own failure) when the index does not answer. */
export async function readBookPage(indexer: IndexerClient, chainId: number, before: string | null, limit = BOOK_PAGE, pair?: { lending: Hex; collateral: Hex }): Promise<BookPage> {
  // A takeover request (#3844) is never takeable from a book; the chain's
  // record is read again where the book renders (`useBookLinks`).
  const q = new URLSearchParams({ chainId: String(chainId), limit: String(limit), excludeTakeoverOffers: '1' });
  if (pair) {
    q.set('lendingAsset', pair.lending.toLowerCase());
    q.set('collateralAsset', pair.collateral.toLowerCase());
  }
  if (before !== null) q.set('before', before);
  const res = await indexer.getJson<{ offers?: unknown; nextBefore?: unknown }>(`/offers/active?${q.toString()}`);
  if (!Array.isArray(res.offers)) throw new Error('The index answered without an offer list.');
  const rows: BookRow[] = [];
  let unread = 0;
  for (const o of res.offers) {
    try {
      rows.push(bookRowFrom(o as Json));
    } catch {
      unread += 1;
    }
  }
  const next = res.nextBefore;
  return { rows, unread, nextBefore: typeof next === 'number' || typeof next === 'string' ? String(next) : null };
}

/** The book's two tabs: loans of an ERC-20, and NFT rentals. */
export const BOOK_TABS = ['loans', 'rentals'] as const;
export type BookTab = (typeof BOOK_TABS)[number];

/** Which side's offers to show: lenders' offers, borrowers' requests, or both. */
export const BOOK_SIDES = ['all', 'lender', 'borrower'] as const;
export type BookSide = (typeof BOOK_SIDES)[number];

export interface BookFilter {
  tab: BookTab;
  side: BookSide;
  /** The connected wallet, when its own offers are hidden. */
  hide: Hex | null;
  /** One token's rentals only (a kit "rent this token" link): the
   *  collection and the token id the offer names. */
  token?: { asset: Hex; tokenId: bigint } | null;
}

export function inBook(r: BookRow, f: BookFilter): boolean {
  if ((r.assetType === ASSET_ERC20) !== (f.tab === 'loans')) return false;
  if (f.side === 'lender' && r.offerType !== OFFER_TYPE_LENDER) return false;
  if (f.side === 'borrower' && r.offerType === OFFER_TYPE_LENDER) return false;
  if (f.hide !== null && r.creator.toLowerCase() === f.hide.toLowerCase()) return false;
  if (f.token && (r.lendingAsset.toLowerCase() !== f.token.asset.toLowerCase() || r.tokenId !== f.token.tokenId)) return false;
  return true;
}

/** An offer the index still files as active though its expiry has passed:
 *  nobody can accept it, and anyone may clean it up. */
export function lapsed(r: Pick<BookRow, 'expiresAt'>, nowSec: number): boolean {
  return r.expiresAt > 0n && r.expiresAt <= BigInt(Math.floor(nowSec));
}
