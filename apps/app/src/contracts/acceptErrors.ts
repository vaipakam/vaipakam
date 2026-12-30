/**
 * `OfferAcceptFacet.AcceptError` — the vocabulary `previewAccept`
 * answers in, mirrored for the app (#1645).
 *
 * WHY A MIRROR EXISTS AT ALL: Solidity enums encode as `uint8` and do
 * not appear in the ABI, so the ABI tells us the width and nothing
 * else. The names live only in `OfferAcceptFacet.sol`. A hand-kept copy
 * is the shape that caused the watcher offer-decode drift, so
 * `scripts/check-accept-errors.mjs` pins `ACCEPT_ERROR_NAMES` to the
 * contract's ordered member list on every typecheck. Order is
 * load-bearing — the numbers are positional, and the enum's own
 * comments promise "APPENDED — prior values stay stable" at nearly
 * every member.
 *
 * WHY THE COPY IS HERE AND NOT INVENTED PER-SCREEN: several members of
 * that enum carry an explicit instruction from the contract about what
 * a surface built on them must say, because saying the wrong thing
 * sends the reader somewhere that cannot help. `SaleListingTermsStale`
 * must blame the LISTING, never the buyer's terms — the buyer signed
 * the listing faithfully and re-signing reproduces the same bad
 * vehicle. `ProtocolPaused` must not give a listing-, offer- or
 * buyer-specific reason, since none of them are actionable while the
 * protocol is paused. (`RetiredVaultUpgradeRequired` is never
 * produced since #3204 and reads as the generic refusal.) Those are honoured below and should not be reworded casually.
 *
 * WHAT THIS SURFACE MUST NOT CLAIM: `previewAccept`'s struct carries
 * `effectivePrincipal`, `interestRateBps`, `collateralAmount`,
 * `lifEstimate` and `collateralResidualRefund` — and no health figures.
 * So the solvency-floor copy states the shortfall WITHOUT quoting a
 * number. The contract is emphatic that a health figure may be shown
 * for the floor code and no other; here it cannot be shown for any,
 * because this view does not carry one. Quoting `0`, or reusing a
 * figure from a different read, would assert a measurement this call
 * never made.
 */
import { copy, type CopySource } from '../content/copy';

/**
 * The contract's members, in contract order. Index === the on-chain
 * `uint8`. Pinned by `scripts/check-accept-errors.mjs` — edit only to
 * follow `OfferAcceptFacet.sol`, never to reshape this list.
 */
export const ACCEPT_ERROR_NAMES = [
  'None',
  'OfferAlreadyAccepted',
  'SanctionedAcceptor',
  'SanctionedCreator',
  'AssetPaused',
  'CountriesNotCompatible',
  'RiskAndTermsConsentRequired',
  'KYCRequired',
  'OfferExpired',
  'OfferPartiallyFilled',
  'SaleLoanNotActive',
  'SaleSelfBuy',
  'OfferIsCancelled',
  'SaleLoanPastMaturity',
  'SalePositionBelowSolvencyFloor',
  'SaleAdmissionBlocked',
  'SaleListingTermsStale',
  'ProtocolPaused',
  // #3204 — retired with the mandatory vault version; never produced.
  'RetiredVaultUpgradeRequired',
  'SelfTrade',
  'RefinanceRequestUntakeable',
  'CadenceNotAdmitted',
  // #3358 — the offer's price-move guard would refuse the fill.
  'PriceGuardRefused',
  // #3443 — transient: clears once the terms have stood the minimum age.
  'TermsTooFresh',
  // #3552 — reported only by `previewSignedOfferAccept`, the signed-offer
  // preview this app does not call; `previewAccept` never returns them.
  'SignedOfferMalformed',
  'SignedOfferDeadlinePassed',
  'SignedOfferNonceUsed',
  'SignedOfferConsumed',
  'SignedOfferBadSignature',
  'SignedOfferUnsupportedShape',
  'SignedOfferMakerShort',
  'SignedOfferBelowMinimumValue',
  // #3327 — the maker protections' refusals, appended in the enum.
  'SignedOfferBelowCancelFloor',
  'SignedOfferFeeAboveCap',
  'SignedOfferTakerNotAllowed',
  'SignedOfferCoSignatureInvalid',
  // #3328 — a collection offer: it fills only through the collection-offer
  // route, one loan per token, never by a direct accept.
  'CollectionParent',
  // #3734 — the taker or the offer's maker is not current on the Terms.
  'TermsNotAccepted',
  // #3635 A — a rate-linked offer whose link cannot be used now, or whose
  // linked bound crossed its typed opposite bound.
  'RateReferenceUnavailable',
  'RateReferenceUnusual',
  'RateRangeEmpty',
  // #3864 — the network is closing: no new position may open on it.
  'NetworkClosing',
  // #3805 — whoever holds the offer's position token now is flagged.
  'SanctionedOfferHolder',
  // #3844 — an offer posted for one named loan's obligation handover; only
  // that handover consumes it.
  'TakeoverOffer',
  // #4164 — the loan's collateral would take its asset's pledged total past
  // the platform's exposure limit for that asset.
  'ExposureLimitReached',
  // #4399 — the collateral asset's pledged total is short, so new loans in it
  // are stopped until the record is corrected.
  'PledgeRecordShort',
  // #4475 — the collateral's opening stamp is outside the bound the
  // borrower's offer carries (words follow with the bound's display).
  'OpeningStampOutsideBound',
  // #4810 — a signed order's taker stages, reported only by the signed-offer
  // preview this app does not call.
  'SignedOfferTakerNotListed',
  'SignedOfferTakerListAndTaker',
  'SignedOfferOpenTimeWithoutTaker',
  'SignedOfferListTimeWithoutBoth',
  'SignedOfferOpenTimeNotAfterListTime',
  'SignedOfferListNotYetOpen',
  // Two more signed-offer codes, reported only by the signed-offer preview.
  'SignedOfferSettingsChanged',
  'SignedOfferPriceLimitMalformed',
  // The total owed in the lending asset would pass the platform's limit.
  'LendingLimitReached',
  // An asset is no longer liquid, or not, as the maker agreed to it, or its
  // price cannot be trusted now.
  'AssetsNotAsAgreed',
  // The listed loan's sale could not complete as listed.
  'SaleCannotComplete',
  // A wallet that would hold a side of the loan has no vault yet.
  'PayeeHasNoVault',
] as const;

export type AcceptErrorName = (typeof ACCEPT_ERROR_NAMES)[number];

/** `None` — the accept is not blocked by any classifier. */
export const ACCEPT_OK = 0;

/** The leaf names under `copy.errors.acceptBlocked`. */
type AcceptBlockedKey = keyof CopySource['errors']['acceptBlocked'];

/**
 * Per-member copy, held as the KEY of the catalog leaf rather than the
 * string itself. Keyed by member name rather than by index so a member
 * inserted upstream (which the enum forbids, but which the guard would
 * catch) cannot silently re-point an existing message at a different
 * condition.
 *
 * Storing keys is load-bearing, not a style choice. `copy` is an
 * i18n proxy that resolves each string leaf through i18next AT ACCESS
 * TIME; a module-level read captures whatever was resolvable at import,
 * which is before the i18n bootstrap finishes. `reactiveCopy.ts` says
 * so directly — *"a module-level read evaluates once and stays
 * English"*. Building this table out of resolved strings therefore
 * froze all twenty messages in English and made every translated
 * bundle dead weight. The lookup happens in `acceptBlockReason`, inside
 * the caller's scope, so the active language wins.
 */
const ACCEPT_ERROR_COPY_KEY: Record<AcceptErrorName, AcceptBlockedKey | null> = {
  None: null,
  OfferAlreadyAccepted: 'alreadyAccepted',
  SanctionedAcceptor: 'flaggedAcceptor',
  SanctionedCreator: 'flaggedCreator',
  AssetPaused: 'assetPaused',
  CountriesNotCompatible: 'countryBlocked',
  RiskAndTermsConsentRequired: 'consentRequired',
  KYCRequired: 'kycBlocked',
  OfferExpired: 'expired',
  OfferPartiallyFilled: 'partiallyFilled',
  SaleLoanNotActive: 'saleLoanNotActive',
  SaleSelfBuy: 'saleSelfBuy',
  OfferIsCancelled: 'cancelled',
  SaleLoanPastMaturity: 'saleLoanPastMaturity',
  SalePositionBelowSolvencyFloor: 'saleBelowFloor',
  SaleAdmissionBlocked: 'saleAdmissionBlocked',
  SaleListingTermsStale: 'saleListingStale',
  ProtocolPaused: 'protocolPaused',
  RetiredVaultUpgradeRequired: null,
  SelfTrade: 'selfTrade',
  RefinanceRequestUntakeable: 'refinanceUntakeable',
  CadenceNotAdmitted: 'cadenceNotAdmitted',
  PriceGuardRefused: 'priceGuardRefused',
  TermsTooFresh: 'termsTooFresh',
  // #3552 — never produced by the preview this app reads (see the names
  // above), so, like `RetiredVaultUpgradeRequired`, no copy; one would
  // still render the generic refusal, never an all-clear.
  SignedOfferMalformed: null,
  SignedOfferDeadlinePassed: null,
  SignedOfferNonceUsed: null,
  SignedOfferConsumed: null,
  SignedOfferBadSignature: null,
  SignedOfferUnsupportedShape: null,
  SignedOfferMakerShort: null,
  SignedOfferBelowMinimumValue: null,
  SignedOfferBelowCancelFloor: null,
  SignedOfferFeeAboveCap: null,
  SignedOfferTakerNotAllowed: null,
  SignedOfferCoSignatureInvalid: null,
  CollectionParent: 'collectionParent',
  TermsNotAccepted: 'termsNotAccepted',
  RateReferenceUnavailable: 'rateReferenceUnavailable',
  RateReferenceUnusual: 'rateReferenceUnusual',
  RateRangeEmpty: 'rateRangeEmpty',
  NetworkClosing: 'networkClosing',
  SanctionedOfferHolder: 'flaggedHolder',
  TakeoverOffer: 'takeoverOffer',
  ExposureLimitReached: 'exposureLimitReached',
  PledgeRecordShort: 'pledgeRecordShort',
  OpeningStampOutsideBound: 'openingStampOutsideBound',
  // #4810 — signed-offer codes, like #3552's: no copy, generic refusal.
  SignedOfferTakerNotListed: null,
  SignedOfferTakerListAndTaker: null,
  SignedOfferOpenTimeWithoutTaker: null,
  SignedOfferListTimeWithoutBoth: null,
  SignedOfferOpenTimeNotAfterListTime: null,
  SignedOfferListNotYetOpen: null,
  SignedOfferSettingsChanged: null,
  SignedOfferPriceLimitMalformed: null,
  LendingLimitReached: 'lendingLimitReached',
  AssetsNotAsAgreed: 'assetsNotAsAgreed',
  SaleCannotComplete: 'saleCannotComplete',
  PayeeHasNoVault: 'payeeHasNoVault',
};

/**
 * Turn a raw `errorCode` into something to show, or `null` when the
 * accept is clear.
 *
 * An out-of-range code is a REFUSAL we have no words for, not an
 * all-clear: the app can be older than the Diamond it is talking to,
 * and the enum grows by appending. Returning the generic refusal keeps
 * the failure on the safe side of that skew — the alternative would let
 * a newly-added blocker read as "fine" and walk the user into the
 * revert this whole path exists to prevent.
 */
export function acceptBlockReason(code: number): string | null {
  if (code === ACCEPT_OK) return null;
  const name = ACCEPT_ERROR_NAMES[code] as AcceptErrorName | undefined;
  const key = name === undefined ? undefined : ACCEPT_ERROR_COPY_KEY[name];
  // Read the leaf HERE, not at module scope — see the note on
  // ACCEPT_ERROR_COPY_KEY. Every branch resolves through the proxy in
  // the caller's scope so the active language applies.
  if (!key) return copy.errors.acceptBlocked.unknown;
  return copy.errors.acceptBlocked[key];
}

/** Name for logs and test assertions. Never user-facing. */
export function acceptErrorName(code: number): string {
  return ACCEPT_ERROR_NAMES[code] ?? `Unknown(${code})`;
}
