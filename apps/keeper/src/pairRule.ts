/**
 * pairRule.ts: which lender and borrower offers can never open a loan
 * together, decided from the two offers alone.
 *
 * The match core (`LibOfferMatch._previewMatchCore`) refuses most pairs of a
 * full book for something the two offers already say: a rate, an amount, a
 * term, a repayment option. Asking the chain about each of them spends the
 * walk's previews on answers known beforehand. So the walks ask here first.
 *
 * THIS SAYS "NEVER", IT NEVER SAYS "YES". A pair passed here is still
 * previewed on the chain before anything is sent, and whatever the offers do
 * not show (a holder, a price, a market link's rate, a balance, a limit) is
 * left to that preview. Every rule below is one the contract applies whatever
 * amount and rate it picks:
 *
 *   - the contract picks an amount in [lo, hi], so a rule on the amount is
 *     asked of the whole window, or of its low end where a higher amount only
 *     asks for more;
 *   - a market link can only narrow the typed rate range, never widen it.
 *
 * A field an older Diamond does not return is read as the value that refuses
 * nothing. `matcher.ts` keeps checking the rule against the chain while it
 * runs (`pairRuleCheck.ts`) and stops using it on a network where the two
 * disagree.
 */
import type { OfferLite } from './matcher';
import { DUE_BY_MIN_TERM_DAYS } from './dueBy';

/** `LibVaipakam.LIFECYCLE_FLEX_*`: what a lender offer leaves to the borrower. */
export const LIFECYCLE_FLEX_PARTIAL_REPAY = 1;
export const LIFECYCLE_FLEX_PREPAY_LISTING = 2;
/** #4733: a full-term-interest lender offer takes a full-term borrower offer
 *  of the same or a shorter term. */
export const LIFECYCLE_FLEX_SHORTER_TERM = 4;

const OFFER_TYPE_LENDER = 0;
const OFFER_TYPE_BORROWER = 1;
/** `LibVaipakam.AssetType.ERC20` / `LibVaipakam.FillMode.Aon`. */
const ASSET_TYPE_ERC20 = 0;
const FILL_MODE_AON = 1;

/** The keeper's clock and a block's are not the same: an offer counts as
 *  lapsed here only this long after its end. */
export const EXPIRY_MARGIN_SEC = 60;

/**
 * The match core's term rule (`LibOfferMatch._durationsAgree`, #3615,
 * #4733): equal terms always fit. A borrower term below the lender's fits when
 * both offers use the same interest mode and either that mode is pro-rata, or
 * it is full-term and the lender offer is marked "this term or shorter"
 * ({@link LIFECYCLE_FLEX_SHORTER_TERM}); the loan runs the borrower's term.
 */
export function termsFit(lender: OfferLite, borrower: OfferLite): boolean {
  const l = fillTerms(lender);
  const b = fillTerms(borrower);
  if (l === null || b === null) return false;
  // Some term each side could take is equal (a fixed-term offer's window is
  // its one term).
  if (l.lo <= b.hi && b.lo <= l.hi) return true;
  // Otherwise only a borrower term below the lender's can fit, with the same
  // interest mode on both sides: pro-rata, or full-term with the lender's
  // "this term or shorter" mark (#4733).
  if (!(b.lo < l.hi)) return false;
  if (lender.useFullTermInterest !== borrower.useFullTermInterest) return false;
  return !lender.useFullTermInterest || (lender.lifecycleFlex & LIFECYCLE_FLEX_SHORTER_TERM) !== 0;
}

/** #4734 — the terms a fill of `o` could take, as an inclusive window with its
 *  low end raised to the shortest term a fill may take; null when no fill can
 *  be taken (a due-by request with less than one whole day left,
 *  `DueByTooClose`). An offer read without a window, or with no due-by date,
 *  has its own term at both ends. Pure. */
export function fillTerms(o: Pick<OfferLite, 'durationDays' | 'termWindow'>): { lo: bigint; hi: bigint } | null {
  const w = o.termWindow ?? { lo: o.durationDays, hi: o.durationDays };
  if (o.termWindow === undefined) return w;
  if (w.hi < DUE_BY_MIN_TERM_DAYS) return null;
  return { lo: w.lo < DUE_BY_MIN_TERM_DAYS ? DUE_BY_MIN_TERM_DAYS : w.lo, hi: w.hi };
}

/** Why a pair can never match, or null when only the chain can say. */
export type NeverReason =
  | 'side'
  | 'sameCreator'
  | 'refinanceTag'
  | 'expired'
  | 'asset'
  | 'rental'
  | 'term'
  | 'lifecycle'
  | 'amount'
  | 'allOrNothing'
  | 'rate'
  | 'collateral';

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);
const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/** An option of the loan agrees when both offers name it alike, or the lender
 *  offer leaves it to the borrower. A side read without it agrees. */
function optionAgrees(l: boolean | undefined, b: boolean | undefined, flex: number, bit: number): boolean {
  return l === undefined || b === undefined || l === b || (flex & bit) !== 0;
}

/** The reason `L` and `B` can never open a loan together as they stand, or
 *  null. In the contract's own order of checks. Pure. */
export function neverMatches(L: OfferLite, B: OfferLite, nowSec: number): NeverReason | null {
  if (L.offerType !== OFFER_TYPE_LENDER || B.offerType !== OFFER_TYPE_BORROWER) return 'side';
  // A borrower's refinance request can match; a lender's offer carrying the
  // tag cannot.
  if ((L.refinanceTargetLoanId ?? 0n) !== 0n) return 'refinanceTag';
  const lapsed = (o: OfferLite) => (o.expiresAt ?? 0n) !== 0n && BigInt(nowSec - EXPIRY_MARGIN_SEC) >= o.expiresAt!;
  if (lapsed(L) || lapsed(B)) return 'expired';
  if (same(L.creator, B.creator)) return 'sameCreator';
  if (
    !same(L.lendingAsset, B.lendingAsset) ||
    !same(L.collateralAsset, B.collateralAsset) ||
    L.assetType !== B.assetType ||
    L.collateralAssetType !== B.collateralAssetType
  ) {
    return 'asset';
  }
  if (B.assetType !== ASSET_TYPE_ERC20) return 'rental';
  if (
    L.collateralAssetType !== ASSET_TYPE_ERC20 &&
    ((L.collateralTokenId ?? 0n) !== (B.collateralTokenId ?? 0n) ||
      (L.collateralQuantity ?? 0n) !== (B.collateralQuantity ?? 0n))
  ) {
    return 'asset';
  }
  if (!termsFit(L, B)) return 'term';
  if (
    L.useFullTermInterest !== B.useFullTermInterest ||
    !optionAgrees(L.allowsPartialRepay, B.allowsPartialRepay, L.lifecycleFlex, LIFECYCLE_FLEX_PARTIAL_REPAY) ||
    !optionAgrees(L.allowsPrepayListing, B.allowsPrepayListing, L.lifecycleFlex, LIFECYCLE_FLEX_PREPAY_LISTING) ||
    (L.periodicInterestCadence ?? 0) !== (B.periodicInterestCadence ?? 0)
  ) {
    return 'lifecycle';
  }

  // The window the contract picks the amount from.
  const lo = max(L.amount, B.amount);
  const hi = min(L.amountMax - L.amountFilled, B.amountMax - B.amountFilled);
  if (lo > hi) return 'amount';
  // An all-or-nothing offer takes one fill of exactly its amount.
  const cannotFillWhole = (o: OfferLite) =>
    o.fillMode === FILL_MODE_AON && (o.amountFilled !== 0n || o.amount < lo || o.amount > hi);
  if (cannotFillWhole(L) || cannotFillWhole(B)) return 'allOrNothing';

  const floor = max(L.interestRateBps ?? 0n, B.interestRateBps ?? 0n);
  if (floor > min(L.interestRateBpsMax, B.interestRateBpsMax)) return 'rate';

  // The lender's collateral for the smallest amount of the window, against the
  // most the borrower can still put up. A larger amount only asks for more.
  if (L.collateralAmount !== undefined && B.collateralAmount !== undefined && L.amountMax > 0n) {
    const ceiling = (B.collateralAmountMax ?? 0n) === 0n ? B.collateralAmount : B.collateralAmountMax!;
    const left = ceiling - (B.collateralAmountFilled ?? 0n);
    if ((L.collateralAmount * lo) / L.amountMax > (left > 0n ? left : 0n)) return 'collateral';
  }
  return null;
}
