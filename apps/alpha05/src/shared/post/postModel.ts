/**
 * OFF-04 / OFF-06 / OFF-07 / OFF-12 / OFF-13 / OFF-18 — the borrow request or
 * lending offer a reader types, as plain rules: what each field accepts, what
 * the protocol is sent for it, and what it promises the reader. Nothing here
 * reads the chain; the review (postReview.ts) adds the protocol's own figures
 * and verdict. A lending offer (OFF-06) is the same shape from the other
 * side: the amount it lends is what posting locks, and its collateral is the
 * one figure every borrower must lock.
 *
 * Basic posts a single-value request: the amount, the rate and the
 * collateral are each one figure (the protocol's minimum and maximum are
 * the same), so a lender lends exactly that amount or nothing.
 *
 * OFF-10 / OFF-11 (Advanced): a range lets a lender lend anywhere from the
 * smallest to the largest amount, the rate stays the one most you pay, and
 * the collateral is the most you lock with, optionally, a smaller amount for
 * the smallest loan (the protocol's floor); a fill mode says how matches
 * may fill it. A lender taking it directly lends the smallest amount at your
 * rate against the floor, and the collateral above the floor goes back to
 * your wallet (spec §4, direct-accept semantics).
 *
 * A lending offer's range (OFF-10, Advanced) runs the other way: the whole
 * amount is locked and a borrower taking the offer directly borrows all of
 * it, while matches may lend it in parts of at least the smallest part,
 * each asking a matching share of the collateral, until less than that
 * part is left; that rest then returns to the lender's wallet.
 */
import { interestAtDue, listFee } from '../offers/model';
import type { LifTerms } from '../offers/initiationFee';
import type { CreateOfferParams } from '../abi/contractStructs';

/** #4734 — the params this app posts: never a dated request, and the type
 *  says so, so the term these params name is the term posted. */
export type UndatedCreateOfferParams = CreateOfferParams & { dueBy: 0n };

import type { Cadence } from '../offers/cadence';
import type { TariffChoice } from '../offers/fullTariff';
import { NO_STAMP_BOUND, type StampBound } from '../risk/stampBound';

type Hex = `0x${string}`;

export const ZERO: Hex = '0x0000000000000000000000000000000000000000';

/** OFF-04: the duration buckets the picker offers. None is chosen for the
 *  user: the term is a decision the wizard asks for (#4520). */
export const DURATION_BUCKETS = [1, 3, 7, 14, 30, 60, 90, 180, 365] as const;

/** OFF-12: how long the request stays open before it lapses unaccepted;
 *  `custom` takes a typed number of days. */
export const EXPIRY_CHOICES = ['never', '1d', '7d', '30d', 'custom'] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];
const EXPIRY_DAYS: Readonly<Record<Exclude<ExpiryChoice, 'never' | 'custom'>, number>> = { '1d': 1, '7d': 7, '30d': 30 };
/** The furthest expiry the protocol accepts: one year ahead. */
export const MAX_EXPIRY_DAYS = 365;

/** The protocol's offer types, by side, and its ERC-20 leg. */
export const OFFER_TYPE_LENDER = 0;
export const OFFER_TYPE_BORROWER = 1;
export const ASSET_ERC20 = 0;

/**
 * Which side posts: a borrower's request (OFF-04), which locks the
 * collateral, or a lender's offer (OFF-06), which locks the amount lent.
 * The form, the review and the signing flow are one module keyed by it, so
 * the two sides cannot drift apart on a shared rule.
 */
export type PostSide = 'borrower' | 'lender';

export const OFFER_TYPE: Readonly<Record<PostSide, number>> = { borrower: OFFER_TYPE_BORROWER, lender: OFFER_TYPE_LENDER };

/** What the reader typed, kept as text so nothing is rounded on the way. */
export interface PostInput {
  amount: string;
  /** The ERC-20 amount locked, or an ERC-1155 token's quantity, as typed. */
  collateral: string;
  /** NFT-13: the id of the NFT pledged (ERC-721 or ERC-1155), as typed. */
  tokenId: string;
  /** The yearly rate in percent, as typed ("8.5"). */
  rate: string;
  /** OFF-04: the bucket chosen, or null until the user picks one. */
  durationDays: number | null;
  /** OFF-04: a term typed in days instead of a bucket, when `customTerm`. */
  customTerm: boolean;
  termDays: string;
  /** #4734 bridge (a borrower's request): the term is set by a date the loan must
   *  be due by, not typed; the date also sets the request's expiry. */
  termByDate: boolean;
  /** The local date (`YYYY-MM-DD`) every part must be due by, when
   *  `termByDate`. */
  dueDate: string;
  expiry: ExpiryChoice;
  /** The days typed for a `custom` expiry. */
  expiryDays: string;
  /** OFF-13: the full-term interest floor (the default) or pro-rata. */
  fullTerm: boolean;
  /** #4733 (a lending offer charging interest for the whole term): the
   *  offer also takes a borrower asking for a shorter term than its own,
   *  and that loan runs for the borrower's term. */
  shorterTerm: boolean;
  allowsPartialRepay: boolean;
  /** OFF-10 (Advanced): the amount is a range. For a request it runs from
   *  `amount` to `amountMax`; for a lending offer `amount` stays the whole
   *  amount locked and `minPart` is the smallest part one match may lend. */
  ranged: boolean;
  amountMax: string;
  /** OFF-10 (Advanced, a lending offer): the smallest part one match may
   *  lend, as typed. */
  minPart: string;
  /** OFF-10 (Advanced): the collateral locked for the smallest loan, as
   *  typed; blank means the same as `collateral` (no collateral range). */
  collateralFloor: string;
  /** #2525 (Advanced, a range): the rate's other end, as typed; blank is
   *  one rate. A lender's is the highest a match may settle at; a
   *  borrower's is the lowest. */
  rateOther: string;
  /** OFF-11 (Advanced): how matches may fill the request. */
  fillMode: FillMode;
  /** OFF-14 (Advanced): the periodic-interest schedule, by the protocol's
   *  cadence position; 0 is interest at repayment. */
  cadence: Cadence;
  /** OFF-22 (Advanced): pay the Full VPFI fee tariff on each loan. */
  tariff: boolean;
  /** The most VPFI one loan may take, as typed; blank means today's tariff
   *  for the largest loan, filled in by the form. */
  tariffCeiling: string;
  /** Whether a loan the tariff cannot be taken on opens without it. */
  tariffDowngrade: boolean;
  /** #3358 (Advanced): post with a price-move guard, armed in the same
   *  transaction; only an ERC-20 against ERC-20 offer can carry one. */
  guard: boolean;
  /** The guard's limit in percent, as typed ("5"). */
  guardPercent: string;
}

/** OFF-11: the fill modes, in the protocol's `FillMode` order. */
export const FILL_MODES = ['partial', 'aon', 'ioc'] as const;
export type FillMode = (typeof FILL_MODES)[number];
export const FILL_MODE_CODE: Readonly<Record<FillMode, number>> = { partial: 0, aon: 1, ioc: 2 };

export const DEFAULT_INPUT: PostInput = {
  amount: '',
  collateral: '',
  tokenId: '',
  rate: '',
  durationDays: null,
  customTerm: false,
  termDays: '',
  termByDate: false,
  dueDate: '',
  expiry: '7d',
  expiryDays: '',
  fullTerm: true,
  shorterTerm: false,
  allowsPartialRepay: false,
  ranged: false,
  amountMax: '',
  minPart: '',
  collateralFloor: '',
  rateOther: '',
  fillMode: 'partial',
  cadence: 0,
  tariff: false,
  tariffCeiling: '',
  tariffDowngrade: false,
  guard: false,
  guardPercent: '',
};

/** Why a fill mode cannot go with the rest of the request: all-or-none
 *  takes one amount, never a range, and immediate-or-cancel needs an
 *  expiry (the protocol refuses both shapes). A mode that fills in parts
 *  (partial, immediate-or-cancel) needs a range (#3520): `LibOfferMatch`
 *  keeps each match between the offer's smallest amount and what is left
 *  of its largest, so an offer of one size only ever fills whole. */
export type FillModeBlock = 'aon-range' | 'parts-one-size' | 'ioc-open';

export function fillModeBlock(mode: FillMode, ranged: boolean, expiry: ExpiryChoice): FillModeBlock | null {
  if (mode === 'aon' && ranged) return 'aon-range';
  if (mode !== 'aon' && !ranged) return 'parts-one-size';
  if (mode === 'ioc' && expiry === 'never') return 'ioc-open';
  return null;
}

/** #3520: the fill mode a post sends. An offer of one size (smallest
 *  amount equal to the largest) fills whole whatever mode it carries, so
 *  it posts all-or-none, the mode that says so; only a range carries the
 *  mode chosen for it. */
export function postedFillMode(chosen: FillMode, amount: bigint, amountMax: bigint): FillMode {
  return amount < amountMax ? chosen : 'aon';
}

/** #3520: the mode the guided forms show as chosen: all-or-none for one
 *  size, else the mode chosen for the range (partial when none was). */
export function shownFillMode(chosen: FillMode, ranged: boolean): FillMode {
  if (!ranged) return 'aon';
  return chosen === 'aon' ? 'partial' : chosen;
}

/** Why a range is not well formed: the largest amount below the smallest,
 *  or the floor collateral above what is locked. */
export type RangeError = 'max-below-min' | 'floor-above-lock';

/**
 * Each half of the range is checked from its own two figures, so the amount
 * step can refuse a reversed range before any collateral is typed (#4520,
 * RB-WIZARD: Next stays on a step whose values do not stand). A figure not
 * yet read (`null`) leaves only its own half unchecked. A floor left empty
 * is passed as `null`: the whole lock is the floor then.
 */
export function rangeError(amount: bigint | null, amountMax: bigint | null, collateral: bigint | null, floor: bigint | null): RangeError | null {
  if (amount !== null && amountMax !== null && amountMax < amount) return 'max-below-min';
  if (collateral !== null && floor !== null && floor > collateral) return 'floor-above-lock';
  return null;
}

/** Why a lending offer's range is not well formed: the smallest part one
 *  match may lend is more than the whole amount. */
export function partError(minPart: bigint, amount: bigint): 'part-above-amount' | null {
  return minPart > amount ? 'part-above-amount' : null;
}

/**
 * OFF-10 for a lending offer: the least collateral a match lending `part`
 * asks of the borrower. The protocol pro-rates the requirement, stated for
 * the whole amount, to the part matched, rounding down
 * (`collateral × part ÷ amountMax`); a borrower who posted a collateral
 * range may lock more.
 */
export function partCollateral(collateral: bigint, part: bigint, amountMax: bigint): bigint {
  return amountMax === 0n ? collateral : (collateral * part) / amountMax;
}

/** The Advanced options a request carries, named so a Basic reader is told
 *  they still apply (RB-MODE: switching mode never drops what was set). */
export type AdvancedOption = 'range' | 'fill' | 'cadence' | 'tariff' | 'guard';

export function advancedSet(input: PostInput): AdvancedOption[] {
  const out: AdvancedOption[] = [];
  if (input.ranged) out.push('range');
  if (shownFillMode(input.fillMode, input.ranged) === 'ioc') out.push('fill');
  if (input.cadence !== 0) out.push('cadence');
  if (input.tariff) out.push('tariff');
  if (input.guard) out.push('guard');
  return out;
}

export type ParseError = 'empty' | 'invalid' | 'zero' | 'decimals';

/**
 * A typed amount in the token's base units, exactly: digits with at most
 * one decimal point. More decimals than the token has are refused, never
 * rounded (OFF-18), and zero is refused, since the protocol takes no empty
 * leg.
 */
export function parseAmount(text: string, decimals: number): { ok: true; value: bigint } | { ok: false; error: ParseError } {
  const t = text.trim();
  if (t === '') return { ok: false, error: 'empty' };
  if (!/^\d*\.?\d*$/.test(t) || t === '.') return { ok: false, error: 'invalid' };
  const [whole = '', frac = ''] = t.split('.');
  if (frac.length > decimals) return { ok: false, error: 'decimals' };
  const value = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((frac || '').padEnd(decimals, '0') || '0');
  if (value === 0n) return { ok: false, error: 'zero' };
  return { ok: true, value };
}

/** The highest yearly rate a request may carry: 100% (10,000 bps). */
export const MAX_RATE_BPS = 10_000n;

/** A typed yearly rate in basis points, exactly (at most two decimals). */
export function parseRateBps(text: string): { ok: true; value: bigint } | { ok: false; error: ParseError | 'high' } {
  const r = parseAmount(text, 2);
  if (!r.ok) return r;
  if (r.value > MAX_RATE_BPS) return { ok: false, error: 'high' };
  return r;
}

/** A typed whole number of days from 1 to `max`. */
export function parseDays(text: string, max: number): { ok: true; value: number } | { ok: false; error: 'empty' | 'invalid' | 'zero' | 'high' } {
  const t = text.trim();
  if (t === '') return { ok: false, error: 'empty' };
  if (!/^\d+$/.test(t)) return { ok: false, error: 'invalid' };
  const n = Number(t);
  if (n === 0) return { ok: false, error: 'zero' };
  if (n > max) return { ok: false, error: 'high' };
  return { ok: true, value: n };
}

/** Whether a duration is inside the live range (1 day to the configured
 *  maximum); the maximum is read from the protocol, never assumed. */
export function durationOk(days: number, maxDays: bigint): boolean {
  return Number.isInteger(days) && days >= 1 && BigInt(days) <= maxDays;
}

/** The buckets inside the live range, so the picker never offers a term
 *  the protocol would refuse. */
export function bucketsWithin(maxDays: bigint): number[] {
  return DURATION_BUCKETS.filter((d) => BigInt(d) <= maxDays);
}

/** The request's expiry as the protocol stores it: 0 for open until taken
 *  or cancelled, else an absolute time that many days after `nowSeconds`
 *  (`customDays` for a `custom` choice). */
export function expiresAt(choice: ExpiryChoice, nowSeconds: bigint, customDays = 0): bigint {
  if (choice === 'never') return 0n;
  const days = choice === 'custom' ? customDays : EXPIRY_DAYS[choice];
  return nowSeconds + BigInt(days) * 86_400n;
}

/** The figures a request carries once parsed; null fields failed to parse. */
export interface ParsedPost {
  /** The smallest amount a lender may lend (the whole amount when single). */
  amount: bigint;
  /** The largest amount a match may lend; equal to `amount` when single. */
  amountMax: bigint;
  /** The ERC-20 amount locked now; for an ERC-721, the one token (1); for an
   *  ERC-1155, the quantity of the one token. */
  collateral: bigint;
  /** The ERC-20 collateral the smallest loan locks (the protocol's floor);
   *  equal to `collateral` without a collateral range, and unused for an
   *  NFT leg. */
  collateralFloor: bigint;
  fillMode: FillMode;
  /** OFF-14: the schedule; 0 is interest at repayment. */
  cadence: Cadence;
  /** OFF-22: the Full tariff opt-in, armed by its own transaction after
   *  posting; null when not chosen. */
  tariff: TariffChoice | null;
  /** #3358: the price-move guard armed with the post, in bps of the
   *  collateral-to-principal rate; null for none. */
  guardBps: number | null;
  /** The rate a direct take is made at: the least a lender takes, the most
   *  a borrower pays. */
  rateBps: bigint;
  /** #2525: the rate's other end for a match (a lender's highest, a
   *  borrower's lowest); null or absent for one rate. */
  rateOtherBps?: bigint | null;
  durationDays: number;
  expiry: ExpiryChoice;
  fullTerm: boolean;
  /** #4733: a lending offer that also takes a shorter term (the protocol's
   *  "this term or shorter" mark); false everywhere else. */
  shorterTerm: boolean;
  allowsPartialRepay: boolean;
}

/** NFT-13: what the collateral leg is. An ERC-721 token is pledged whole,
 *  by its id; an ERC-1155 leg is a quantity of one token, by its id. */
export type CollateralLeg = { kind: 'erc20' } | { kind: 'erc721'; tokenId: bigint } | { kind: 'erc1155'; tokenId: bigint; quantity: bigint };

export interface PostPair {
  lending: Hex;
  collateral: Hex;
  leg: CollateralLeg;
}

/** The two assets the borrower picked, and the standard the collateral's
 *  contract claims; the form adds the token id for an ERC-721 leg. */
export interface PostAssets {
  lending: Hex;
  collateral: Hex;
  standard: CollateralLeg['kind'];
}

/** The protocol's `AssetType` positions for the NFT standards. */
export const ASSET_ERC721 = 1;
export const ASSET_ERC1155 = 2;

/**
 * What posting moves from the wallet into the vault, for an ERC-20 stake: a
 * borrower's request locks its collateral; a lender's offer locks its
 * largest amount, which the protocol escrows whole when the offer is
 * posted (`createOffer` pulls `amountMax` and liens it in the vault).
 */
export function stakeOf(side: PostSide, p: Pick<ParsedPost, 'collateral' | 'amountMax'>, pair: Pick<PostPair, 'lending' | 'collateral'>): { asset: Hex; amount: bigint } {
  return side === 'lender' ? { asset: pair.lending, amount: p.amountMax } : { asset: pair.collateral, amount: p.collateral };
}

/**
 * The lifecycle terms a request or offer carries beyond its amount, rate,
 * term and collateral: the interest model, partial repayment, listing
 * consent and the periodic-interest schedule, as the protocol call states
 * them. One place, so the call and every check that compares these terms
 * with a counterparty's (a standing lender's fixed terms, #3319) read the
 * same answer.
 */
export function lifecycleTerms(p: Pick<PostInput, 'fullTerm' | 'allowsPartialRepay' | 'cadence'>) {
  return {
    useFullTermInterest: p.fullTerm,
    allowsPartialRepay: p.allowsPartialRepay,
    allowsPrepayListing: false,
    periodicInterestCadence: p.cadence,
  } as const;
}

export type LifecycleTerms = ReturnType<typeof lifecycleTerms>;

/** #4733 — the protocol's "this term or shorter" mark on a lender's offer
 *  (`LIFECYCLE_FLEX_SHORTER_TERM`). */
export const LIFECYCLE_FLEX_SHORTER_TERM = 4;

/** Whether this post may offer "this term or shorter": a lending offer that
 *  charges interest for the whole term. A pro-rata offer already takes a
 *  shorter term (#3615), and the protocol refuses the mark on it. */
export function shorterTermApplies(side: PostSide, fullTerm: boolean): boolean {
  return side === 'lender' && fullTerm;
}

/** The lifecycle flex the post sends: only the shorter-term mark, and only
 *  where it applies, so a stale choice left on the form is never sent. */
export function lifecycleFlexOf(p: Pick<ParsedPost, 'fullTerm' | 'shorterTerm'>, side: PostSide): number {
  return p.shorterTerm && shorterTermApplies(side, p.fullTerm) ? LIFECYCLE_FLEX_SHORTER_TERM : 0;
}

/**
 * The protocol call for this request or offer (`createOffer`'s
 * parameters). The range fields carry the range (equal ends for a single
 * value); the rate's two ends are the one rate, the most a borrower pays
 * or the least a lender takes, unless a range names the other end for a
 * match (#2525). A lender's offer states the one collateral
 * every borrower must lock, so both collateral fields carry it (the
 * protocol requires that of a lender's offer). Every option this page does
 * not offer is sent at its stated default (no listing rights, no refinance
 * target), and the review states each.
 */
/** `integrator` is the one a kit link named and the reader kept (#3773):
 *  paid a share only on a borrower's request, attribution only on a
 *  lender's offer. The app names none of its own. */
/** `stampBound` (#4475) is a borrower's bound on the opening stamp, from
 *  the stamp the review showed; a lender's offer binds no borrower's stamp,
 *  so it always posts none. */
export function createParams(
  p: ParsedPost,
  pair: PostPair,
  expiry: bigint,
  side: PostSide,
  integrator: Hex = ZERO,
  stampBound: StampBound = NO_STAMP_BOUND,
): UndatedCreateOfferParams {
  const bound = side === 'borrower' ? stampBound : NO_STAMP_BOUND;
  const leg = pair.leg;
  const nft = leg.kind !== 'erc20';
  return {
    offerType: OFFER_TYPE[side],
    lendingAsset: pair.lending,
    amount: p.amount,
    // A direct take is made at `rateBps` (the protocol takes a lender's
    // floor and a borrower's ceiling); a match settles inside both ranges.
    interestRateBps: side === 'borrower' ? (p.rateOtherBps ?? p.rateBps) : p.rateBps,
    collateralAsset: pair.collateral,
    // An NFT leg carries no amount: the token is named by its id, and an
    // ERC-1155 leg carries its quantity. A lender's requirement is one
    // figure, never a floor.
    collateralAmount: nft ? 0n : side === 'lender' ? p.collateral : p.collateralFloor,
    durationDays: BigInt(p.durationDays),
    assetType: ASSET_ERC20,
    tokenId: 0n,
    quantity: 1n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: ZERO,
    collateralAssetType: leg.kind === 'erc721' ? ASSET_ERC721 : leg.kind === 'erc1155' ? ASSET_ERC1155 : ASSET_ERC20,
    collateralTokenId: leg.kind === 'erc20' ? 0n : leg.tokenId,
    collateralQuantity: leg.kind === 'erc721' ? 1n : leg.kind === 'erc1155' ? leg.quantity : 0n,
    amountMax: p.amountMax,
    interestRateBpsMax: side === 'lender' ? (p.rateOtherBps ?? p.rateBps) : p.rateBps,
    collateralAmountMax: nft ? 0n : p.collateral,
    expiresAt: expiry,
    fillMode: FILL_MODE_CODE[p.fillMode],
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    ...lifecycleTerms(p),
    // #3621 — this app posts no lender "either" offers (bits 1 and 2).
    // #4733 — a lender's full-term offer may carry "this term or shorter".
    lifecycleFlex: lifecycleFlexOf(p, side),
    integrator,
    linkKind: 0, // #3635 A — no market link
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false, // #3713
    minLiquidationLtvBps: bound.minLiquidationLtvBps, // #4475
    maxLiqDiscountBps: bound.maxLiqDiscountBps,
    // #4734 — this page posts a term, never a due-by date.
    dueBy: 0n,
  } as const;
}

export type CreateParams = ReturnType<typeof createParams>;

/** What a request would pay the borrower and ask back, if a lender takes it
 *  at once and the protocol never pauses. */
export interface PostFigures {
  /** The amount less the list-rate fee: the most the fee leaves you. */
  received: bigint;
  fee: bigint;
  interest: bigint;
  owedAtDue: bigint;
}

/** Whether the request is a range: a lender may lend less than the most it
 *  asks, or the smallest loan locks less than everything posted. */
export function isRanged(p: Pick<ParsedPost, 'amount' | 'amountMax' | 'collateral' | 'collateralFloor'>): boolean {
  return p.amountMax !== p.amount || p.collateralFloor !== p.collateral;
}

/** OFF-19: the fee is the list rule's rate at the term (#3649) on the
 *  amount, charged once in the lending asset when a lender takes the
 *  request; a discount tier can only lower it, and the tier counts as of
 *  that moment. */
export function postFigures(amount: bigint, rateBps: bigint, durationDays: number, lif: LifTerms): PostFigures {
  const fee = listFee(amount, lif, durationDays);
  const interest = interestAtDue(amount, rateBps, BigInt(durationDays));
  return { received: amount - fee, fee, interest, owedAtDue: amount + interest };
}

/** What a lending offer would do for its lender, if a borrower takes it at
 *  once and the protocol never pauses: the borrower's list-rate fee comes
 *  out of what the borrower receives, never out of the amount lent; the
 *  interest at the due date; and the most the protocol keeps of it at
 *  today's share (`shareBps`; the loan fixes the share in force when it
 *  opens, and a fee-discount tier can only lower it). */
export interface LenderPostFigures {
  /** What the borrower receives: the amount less the list-rate fee. */
  borrowerGets: bigint;
  fee: bigint;
  interest: bigint;
  /** The most the protocol keeps of that interest, at today's share. */
  protocolShare: bigint;
  /** The amount plus the interest, less that share. */
  backAtDue: bigint;
}

export function lenderPostFigures(amount: bigint, rateBps: bigint, durationDays: number, lif: LifTerms, shareBps: bigint): LenderPostFigures {
  const { received, fee, interest } = postFigures(amount, rateBps, durationDays, lif);
  const protocolShare = (interest * shareBps) / 10_000n;
  return { borrowerGets: received, fee, interest, protocolShare, backAtDue: amount + interest - protocolShare };
}
