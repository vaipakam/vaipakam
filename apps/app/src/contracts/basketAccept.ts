/**
 * #4537 part F — the basket acceptance's EIP-712 type and the pure rules
 * the basket accept screen and its signer share.
 *
 * A basket offer's collateral is two or three ERC-20 legs. It is accepted
 * through `BasketAcceptFacet.acceptBasketOffer`, never the single accept:
 * the contract refuses a basket offer on every other route
 * (`BasketOfferNeedsBasketAccept`). The call carries `BasketAcceptTerms`,
 * the single `AcceptTerms` (every single-collateral field zero, the single
 * stamp bound zero) plus the acceptor's side of the basket as legs. The
 * acceptor signs it as a `BasketAccept` commitment in its own vault's
 * domain, each leg a field the wallet shows by name (#4537 part B; the one
 * builder is `@vaipakam/lib/basketAcceptCommitment`). Same nonce space as
 * the single acceptance (`LibBasketAcceptTerms`).
 *
 * The acceptor's side, as `BasketLoanFacet._compose` reads it:
 * - accepting a LENDER's offer (the acceptor borrows): any two of the
 *   lender's named assets, or all three, each with the amount the borrower
 *   pledges, cap 0, and the lowest liquidation line the borrower accepts
 *   for the leg. This app fills that bound from one source only: the line
 *   `BasketFacet.basketLegOpeningCap` reports for the asset when the review
 *   reads it (coordinator ruling, #4537 A3b). The signer re-reads it and
 *   refuses to sign when it moved.
 * - accepting a BORROWER's offer (the acceptor lends): the offer's legs
 *   restated in order, each with the lender's own cap (0 = the tier's cap
 *   alone, at most 10000) and line bound 0 (the borrower's offer carries
 *   its own bounds).
 *
 * Nothing here reads the chain: the hook and the page do, and hand the
 * figures in.
 */
import type { Address } from 'viem';
import { consentFingerprint } from '../hooks/useReviewConsent';
import type { AcceptTerms } from './useAcceptTerms';

/** One leg as the acceptor signs it (`LibBasketAcceptTerms.CollateralLeg`). */
export interface SignedBasketLeg {
  asset: Address;
  amount: bigint;
  capBps: number;
  minLineBps: number;
}

/** The whole signed message. */
export interface BasketAcceptTerms {
  terms: AcceptTerms;
  legs: SignedBasketLeg[];
}

/** One leg of the stored offer, as `getOfferCollateral` reports it. A
 *  lender's offer names each asset with its own cap and no amount; a
 *  borrower's offer names each asset with its amount and line bound. */
export interface OfferBasketLeg {
  asset: Address;
  amount: bigint;
  openingCapBps: number;
  lenderCapBps: number;
  minLineBps: number;
}

/** `LibVaipakam.CollateralKind.Basket`. */
export const COLLATERAL_KIND_BASKET = 1;
/** A basket holds two or three legs (design 3.1). */
export const BASKET_MIN_LEGS = 2;
export const BASKET_MAX_LEGS = 3;
/** The largest cap a lender may state, in basis points (100%). */
export const BASKET_MAX_CAP_BPS = 10_000;

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What the borrower picked for one of the lender's named assets. */
export interface BorrowerPick {
  asset: Address;
  /** The amount pledged, in the asset's smallest unit. */
  amount: bigint;
}

/** Why a borrower's picks cannot be signed, or null when they can. */
export type BorrowerPickRefusal =
  | 'tooFew'
  | 'tooMany'
  | 'notNamed'
  | 'duplicate'
  | 'noAmount';

/**
 * Whether `picks` is a basket the lender's offer admits: two or three
 * distinct assets, each one the offer names, each with an amount. The
 * contract checks the same and more (prices, caps, power); this only stops
 * a pick the contract refuses by shape from reaching the wallet.
 */
export function borrowerPickRefusal(
  offerLegs: readonly OfferBasketLeg[],
  picks: readonly BorrowerPick[],
): BorrowerPickRefusal | null {
  if (picks.length < BASKET_MIN_LEGS) return 'tooFew';
  if (picks.length > BASKET_MAX_LEGS) return 'tooMany';
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i]!;
    if (!offerLegs.some((l) => sameAddress(l.asset, p.asset))) return 'notNamed';
    for (let j = 0; j < i; j++) {
      if (sameAddress(picks[j]!.asset, p.asset)) return 'duplicate';
    }
    if (p.amount <= 0n) return 'noAmount';
  }
  return null;
}

/**
 * The legs a borrower signs: the picks in the offer's own order (the
 * contract takes any order; one fixed order keeps the review and the
 * signature identical), cap 0, and each leg's bound set to the line the
 * review read for its asset. `lineBpsOf` must answer for every pick; a pick
 * with no line read is refused by the caller before it gets here.
 */
export function borrowerSignedLegs(
  offerLegs: readonly OfferBasketLeg[],
  picks: readonly BorrowerPick[],
  lineBpsOf: (asset: Address) => number,
): SignedBasketLeg[] {
  const ordered = offerLegs
    .map((l) => picks.find((p) => sameAddress(p.asset, l.asset)))
    .filter((p): p is BorrowerPick => p !== undefined);
  return ordered.map((p) => ({
    asset: p.asset,
    amount: p.amount,
    capBps: 0,
    minLineBps: lineBpsOf(p.asset),
  }));
}

/**
 * The legs a lender signs: the borrower's legs restated in order with the
 * lender's own cap for each (null or 0 = the tier's cap alone) and no line
 * bound.
 */
export function lenderSignedLegs(
  offerLegs: readonly OfferBasketLeg[],
  capsBps: readonly (number | null)[],
): SignedBasketLeg[] {
  return offerLegs.map((l, i) => ({
    asset: l.asset,
    amount: l.amount,
    capBps: capsBps[i] ?? 0,
    minLineBps: 0,
  }));
}

/**
 * Parse a lender's cap typed as a percentage ("55", "55.5"). Empty means no
 * cap of the lender's own (null). Anything else must be a plain decimal
 * above 0 and at most 100 with at most two decimals, so it is a whole
 * number of basis points; otherwise `undefined` (not a cap).
 */
export function parseCapPercent(text: string): number | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return undefined;
  const [whole, frac = ''] = t.split('.');
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (bps <= 0 || bps > BASKET_MAX_CAP_BPS) return undefined;
  return bps;
}

/** The lender cap `basketLegOpeningCap` is asked with, per asset: the
 *  offer's cap on a lender's offer, the acceptor's on a borrower's. */
export function lenderCapFor(
  asset: Address,
  offerLegs: readonly OfferBasketLeg[],
  acceptorLends: boolean,
  acceptorCaps: readonly (number | null)[],
): number {
  const i = offerLegs.findIndex((l) => sameAddress(l.asset, asset));
  if (i < 0) return 0;
  return acceptorLends ? (acceptorCaps[i] ?? 0) : offerLegs[i]!.lenderCapBps;
}

/** One leg the risk-access gate would block, with each party's block code:
 *  0 = clear, 1 = tier too low, 2 = illiquid pair needs a standing consent,
 *  3 = strict-mode mid-tier pair needs a fresh acknowledgement. */
export interface BasketLegBlock {
  asset: Address;
  holder: number;
  acceptor: number;
}

/**
 * What `previewBasketAccept` answered for exactly the legs being signed:
 *
 * - `verdict`: the opening verdict (`refusal` null when the loan would open,
 *   else the first reason it would not, including the first leg below the
 *   borrower's line bound), every leg the risk-access gate would block, and
 *   whether that gate is switched on at the same block (`gateEnabled`; off,
 *   no leg's access was checked).
 * - `refused`: the preview itself refused by name (not a basket offer, a leg
 *   the offer does not allow), so no verdict exists.
 * - `retry`: a price read ran short of gas (`PriceReadOutOfGas`), so nothing
 *   was decided. It is never shown as a verdict; read again.
 */
export type BasketAcceptPreviewRead =
  | { kind: 'verdict'; powerValue: bigint; healthFactor: bigint; refusal: string | null; blocked: BasketLegBlock[]; gateEnabled: boolean }
  | { kind: 'refused'; refusal: string }
  | { kind: 'retry' };

/** What the review states beside the signed terms: facts the message does
 *  not carry, but that the user consents to by signing it. */
export interface BasketAcceptDisclosures {
  /** The grace window repayment is judged against for this term. */
  graceSeconds: bigint;
  /** The rate's place against the term average's warning band, or null when
   *  it is inside. */
  rateWarning: { above: boolean; averageBps: number } | null;
  /** The chain's preview of this accept: borrowing power, opening health
   *  factor, and each leg's access. */
  preview: BasketAcceptPreviewRead;
}

/** The names of the disclosures that differ from what the review showed
 *  (empty when nothing moved). */
export function basketDisclosureMismatches(
  reviewed: BasketAcceptDisclosures,
  live: BasketAcceptDisclosures,
): (keyof BasketAcceptDisclosures)[] {
  const names = ['graceSeconds', 'rateWarning', 'preview'] as const;
  return names.filter((n) => consentFingerprint(reviewed[n]) !== consentFingerprint(live[n]));
}

/**
 * Everything the review showed that the user consents to by signing: the
 * terms and legs the signature binds, and the disclosures beside them. The
 * signer compares all of it with what it reads from the chain before the
 * wallet prompt and refuses on any difference: the signature is the
 * acknowledgement, so terms the user did not review never receive one.
 */
export interface ReviewedBasketAccept {
  offerId: bigint;
  offerType: number;
  offerCreator: Address;
  lendingAsset: Address;
  amount: bigint;
  interestRateBps: bigint;
  /** term-at-fill: the term the review showed, resolved at the fill
   *  (`BasketOfferLive.durationDays`). */
  durationDays: bigint;
  prepayAsset: Address;
  useFullTermInterest: boolean;
  allowsPartialRepay: boolean;
  allowsPrepayListing: boolean;
  periodicInterestCadence: number;
  /** The offer's legs as the review showed them. */
  offerLegs: OfferBasketLeg[];
  /** The legs the review showed the acceptor signing, bounds included. */
  legs: SignedBasketLeg[];
  /** What the review stated beside those terms. */
  disclosures: BasketAcceptDisclosures;
}

const legKey = (l: { asset: string; amount: bigint }) => `${l.asset.toLowerCase()}:${l.amount}`;

/** The names of the reviewed terms and legs that differ from the canonical
 *  ones (empty when nothing moved). The disclosures beside them are compared
 *  by `basketDisclosureMismatches`. */
export function basketReviewMismatches(
  reviewed: ReviewedBasketAccept,
  canonical: {
    terms: AcceptTerms;
    offerLegs: readonly OfferBasketLeg[];
    legs: readonly SignedBasketLeg[];
  },
): string[] {
  const t = canonical.terms;
  const out: string[] = [];
  if (reviewed.offerType !== t.offerType) out.push('offerType');
  if (!sameAddress(reviewed.offerCreator, t.offerCreator)) out.push('offerCreator');
  if (!sameAddress(reviewed.lendingAsset, t.lendingAsset)) out.push('lendingAsset');
  if (reviewed.amount !== t.amount) out.push('amount');
  if (reviewed.interestRateBps !== t.interestRateBps) out.push('interestRateBps');
  if (reviewed.durationDays !== t.durationDays) out.push('durationDays');
  if (!sameAddress(reviewed.prepayAsset, t.prepayAsset)) out.push('prepayAsset');
  if (reviewed.useFullTermInterest !== t.useFullTermInterest) out.push('useFullTermInterest');
  if (reviewed.allowsPartialRepay !== t.allowsPartialRepay) out.push('allowsPartialRepay');
  if (reviewed.allowsPrepayListing !== t.allowsPrepayListing) out.push('allowsPrepayListing');
  if (reviewed.periodicInterestCadence !== t.periodicInterestCadence) {
    out.push('periodicInterestCadence');
  }
  const sameOfferLegs =
    reviewed.offerLegs.length === canonical.offerLegs.length &&
    reviewed.offerLegs.every((l, i) => {
      const c = canonical.offerLegs[i]!;
      return (
        legKey(l) === legKey(c) &&
        l.lenderCapBps === c.lenderCapBps &&
        l.minLineBps === c.minLineBps
      );
    });
  if (!sameOfferLegs) out.push('offerLegs');
  const sameLegs =
    reviewed.legs.length === canonical.legs.length &&
    reviewed.legs.every((l, i) => {
      const c = canonical.legs[i]!;
      return legKey(l) === legKey(c) && l.capBps === c.capBps && l.minLineBps === c.minLineBps;
    });
  if (!sameLegs) out.push('legs');
  return out;
}

/**
 * Accepting a borrower's basket offer: the offer's legs whose liquidation
 * line now is below the borrower's own lowest accepted line for that leg
 * (`minLineBps`, 0 = any line). The opening's leg stamp refuses such a leg
 * (`BasketLegLineBelowBound`), and `previewBasketAccept` reports the first
 * one only; this lists every one, so the review can name each. A leg
 * listed here means the loan would not open now. `lineOf` returns the
 * line `basketLegOpeningCap` reports for the asset now, or null while it is
 * not read (such a leg is not listed: the caller blocks on the read itself).
 */
export function legsBelowOfferBound(
  offerLegs: readonly OfferBasketLeg[],
  lineOf: (asset: Address) => number | null,
): { asset: Address; lineBps: number; boundBps: number }[] {
  const out: { asset: Address; lineBps: number; boundBps: number }[] = [];
  for (const l of offerLegs) {
    if (l.minLineBps === 0) continue;
    const line = lineOf(l.asset);
    if (line !== null && line < l.minLineBps) {
      out.push({ asset: l.asset, lineBps: line, boundBps: l.minLineBps });
    }
  }
  return out;
}

/** `RateLinkFacet.offerRateBounds` refusal: the link's reference cannot be
 *  read for the term (1), the market is unusual for a term over 30 days
 *  (2), or the linked bound crossed the offer's typed opposite bound (3). */
export type RateLinkRefusal = 'rateReferenceUnavailable' | 'rateReferenceUnusual' | 'rateRangeEmpty';

/**
 * The rate a direct accept of the offer opens at, and so the rate the
 * acceptor signs. An unlinked offer opens at its stored role rate (the
 * signed rate must equal it exactly, `OfferTermsMismatch(8)`). A rate-linked
 * offer opens at its effective endpoint for its term now
 * (`RateLinkFacet.originationRate`): a lender's effective floor, a
 * borrower's effective ceiling. The signed rate is then the acceptor's
 * limit, and the opening refuses (`RateBeyondAcceptorLimit`) if the
 * endpoint moved against the acceptor before the loan opens.
 */
export function acceptRateFor(input: {
  isLenderOffer: boolean;
  linkKind: number;
  storedRoleRateBps: bigint;
  bounds: { loBps: bigint; hiBps: bigint; refusal: number } | null;
}): { rateBps: bigint } | { refusal: RateLinkRefusal } | null {
  if (input.linkKind === 0) return { rateBps: input.storedRoleRateBps };
  if (input.bounds === null) return null;
  const { loBps, hiBps, refusal } = input.bounds;
  if (refusal === 3) return { refusal: 'rateRangeEmpty' };
  if (refusal === 2) return { refusal: 'rateReferenceUnusual' };
  if (refusal !== 0) return { refusal: 'rateReferenceUnavailable' };
  return { rateBps: input.isLenderOffer ? loBps : hiBps };
}
