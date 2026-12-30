/**
 * #4427 A3 — the offer book read from the chain, for when the index cannot
 * answer. The protocol keeps its own list of open offers
 * (`MetricsFacet.getActiveOffersPaginated`), so a reader is never told the
 * book is empty because the index is down.
 *
 * Everything is read at one pinned block, so the list is one moment of the
 * chain. The list is walked only so far: it holds every open offer's id,
 * and each row costs several reads, so the newest `CHAIN_BOOK_CAP` are read
 * and the page says how many more there are. What only the index knows is
 * stated as unknown: whether the position behind the offer moved (`moved`)
 * and the maker's standing on the Terms (`makerTerms`). An offer bound to a
 * loan or reserved for a takeover is left out, as the index-fed book leaves
 * it out; one whose records could not be read is counted, never dropped
 * silently.
 */
import type { Abi, PublicClient } from 'viem';
import { MetricsFacetABI, OfferCancelFacetABI, OfferCreateFacetABI } from '@vaipakam/contracts/abis';
import { OFFER_TYPE_LENDER } from '../positions/model';
import { mapLimit } from '../reads/mapLimit';
import type { BookRow } from './book';
import type { ListedCollateral } from './offerCollateral';
import { readOffer } from './reads';
import type { StoredOffer } from './acceptTerms';
import { offerTermNow } from '@vaipakam/lib/dueBy';

type Hex = `0x${string}`;

const METRICS = MetricsFacetABI as Abi;
const CANCEL = OfferCancelFacetABI as Abi;
const CREATE = OfferCreateFacetABI as Abi;

/** How many offers, newest first, one chain read of the book covers. */
export const CHAIN_BOOK_CAP = 60;
/** How many ids one page of the protocol's list returns. */
const ID_PAGE = 500n;
/** How many offers are read at once. */
const PARALLEL = 8;

export interface ChainBook {
  /** The block every figure was read at. */
  block: bigint;
  /** Open offers the protocol lists at that block. */
  total: bigint;
  /** Offers listed in the book, newest first. */
  rows: BookRow[];
  /** Offers read and left out: bound to a loan or reserved for a takeover. */
  heldBack: number;
  /** Offers whose records could not be read. */
  unread: number;
  /** Open offers the walk did not reach (older than the ones read). */
  notRead: bigint;
  /** The lowest offer number the walk reached; null when it reached none. */
  oldestRead: bigint | null;
}

/** The collateral as a list row states it. */
export function listedCollateral(o: StoredOffer): ListedCollateral {
  switch (o.collateralKind) {
    case 'single':
      return {
        collateralKind: 'single',
        collateralAssetType: o.collateralAssetType,
        collateralAsset: o.collateralAsset,
        collateralAmount: o.collateralAmount,
        collateralAmountMax: o.offerType === OFFER_TYPE_LENDER ? o.collateralAmount : o.collateralAmountMax,
        collateralTokenId: o.collateralTokenId,
        collateralQuantity: o.collateralQuantity,
      };
    case 'basket':
      return { collateralKind: 'basket', legs: o.legs };
    case 'collection':
      return {
        collateralKind: 'collection',
        collateralAsset: o.collateralAsset,
        collateralAssetType: o.collateralAssetType,
        collateralQuantity: o.collateralQuantity,
        set: o.set,
        perLoan: o.perLoan,
        loans: o.loans,
        filled: o.filled,
      };
    case 'unread':
      return { collateralKind: 'unread' };
  }
}

/** A stored offer as a book row. The two figures only the index keeps are
 *  stated as unknown. */
export function chainBookRow(o: StoredOffer): BookRow {
  return {
    ...listedCollateral(o),
    id: o.id,
    creator: o.creator,
    offerType: o.offerType,
    assetType: o.assetType,
    lendingAsset: o.lendingAsset,
    amount: o.amount,
    amountMax: o.amountMax,
    amountFilled: o.amountFilled,
    interestRateBps: o.interestRateBps,
    interestRateBpsMax: o.interestRateBpsMax,
    // #4734 — the term a fill now binds, and the date it is read from.
    durationDays: BigInt(offerTermNow(o)),
    dueBy: o.dueBy,
    useFullTermInterest: o.useFullTermInterest,
    fillMode: o.fillMode,
    tokenId: o.tokenId,
    quantity: o.quantity,
    prepayAsset: o.prepayAsset,
    expiresAt: o.expiresAt,
    kind: o.offerType !== OFFER_TYPE_LENDER && o.refinanceTargetLoanId > 0n ? 'refinance' : 'plain',
    moved: null,
    makerTerms: 'unknown',
  };
}

type Read = { row: BookRow } | 'held' | 'unread';

/** Every open offer id the protocol lists at `block`. */
async function readIds(c: PublicClient, diamond: Hex, total: bigint, block: bigint): Promise<bigint[]> {
  const ids: bigint[] = [];
  for (let offset = 0n; offset < total; offset += ID_PAGE) {
    const page = (await c.readContract({ address: diamond, abi: METRICS, functionName: 'getActiveOffersPaginated', args: [offset, ID_PAGE], blockNumber: block })) as readonly bigint[];
    ids.push(...page);
    if (BigInt(page.length) < ID_PAGE) break;
  }
  return ids;
}

async function readOne(c: PublicClient, diamond: Hex, id: bigint, block: bigint): Promise<Read> {
  try {
    const at = { blockNumber: block };
    const offer = await readOffer(c, diamond, id, at);
    const [linked, takeover] = await Promise.all([
      c.readContract({ address: diamond, abi: CANCEL, functionName: 'getOfferLinkedLoanId', args: [id], ...at }) as Promise<bigint>,
      offer.offerType === OFFER_TYPE_LENDER
        ? Promise.resolve(0n)
        : (c.readContract({ address: diamond, abi: CREATE, functionName: 'getTakeoverOfferLoan', args: [id], ...at }) as Promise<bigint>),
    ]);
    if (linked !== 0n || takeover !== 0n) return 'held';
    return { row: chainBookRow(offer) };
  } catch {
    return 'unread';
  }
}

/** The book at one block, newest first, at most `cap` offers read. Throws
 *  when the list itself cannot be read (the caller states the failure). */
export async function readChainBook(c: PublicClient, diamond: Hex, cap = CHAIN_BOOK_CAP): Promise<ChainBook> {
  const block = await c.getBlockNumber({ cacheTime: 0 });
  const total = (await c.readContract({ address: diamond, abi: METRICS, functionName: 'getActiveOffersCount', blockNumber: block })) as bigint;
  const ids = [...new Set(await readIds(c, diamond, total, block))].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  const wanted = ids.slice(0, cap);
  const reads = await mapLimit(wanted, PARALLEL, (id) => readOne(c, diamond, id, block));
  const rows: BookRow[] = [];
  let heldBack = 0;
  let unread = 0;
  for (const r of reads) {
    if (r === 'held') heldBack += 1;
    else if (r === 'unread') unread += 1;
    else rows.push(r.row);
  }
  const reached = BigInt(wanted.length);
  return { block, total, rows, heldBack, unread, notRead: total > reached ? total - reached : 0n, oldestRead: wanted.at(-1) ?? null };
}
