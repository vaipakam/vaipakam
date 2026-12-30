/** `OfferAcceptFacet.AcceptError`, by enum position: the protocol's first
 *  refusal of an acceptance, as `previewAccept` reports it. */
/** The one refusal the taker can clear in the same transaction: making the
 *  other side's vault first. */
export const PAYEE_NO_VAULT = 'PayeeHasNoVault';
export const ACCEPT_ERRORS = [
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
  // #3358 — the offer creator's price-move guard refuses the fill now.
  'PriceGuardRefused',
  // #3443 — the offer's terms were set less than the minimum age ago;
  // clears by itself within seconds.
  'TermsTooFresh',
  // #3552 — reported only by `previewSignedOfferAccept`, the preview of a
  // signed offer that is not yet stored; `previewAccept` never returns them.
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
  // #3328 — a collection offer, which fills only through the collection-offer
  // route (one loan per token); `previewAccept` reports it for a direct take.
  'CollectionParent',
  // #3734 — the taker or the offer's maker is not current on this
  // network's Terms of Service; the preview does not say which.
  'TermsNotAccepted',
  // #3635 A — a rate-linked offer whose link cannot be used now, or whose
  // linked bound crossed its typed opposite bound.
  'RateReferenceUnavailable',
  'RateReferenceUnusual',
  'RateRangeEmpty',
  // #3864 — the network is closing: no new position may open on it.
  'NetworkClosing',
  // #3744 — the wallet holding the offer's position token (the creator
  // side, once the token moved) is flagged by the sanctions screen.
  'SanctionedOfferHolder',
  // #3844 — a request posted to take over a named loan's obligation; only
  // that loan's handover consumes it.
  'TakeoverOffer',
  // #4164 — the loan's collateral would take its asset's pledged value past
  // the platform's exposure limit for that asset.
  'ExposureLimitReached',
  // #4399 — the collateral asset's pledged total is short, so new loans in it
  // are stopped until the record is corrected.
  'PledgeRecordShort',
  // #4475 — the collateral's opening stamp is outside the bound the
  // borrower's request carries.
  'OpeningStampOutsideBound',
  // #4810 — a signed order's taker stages: the taker is not on the order's
  // list, a malformed taker form, or the list stage has not opened yet.
  'SignedOfferTakerNotListed',
  'SignedOfferTakerListAndTaker',
  'SignedOfferOpenTimeWithoutTaker',
  'SignedOfferListTimeWithoutBoth',
  'SignedOfferOpenTimeNotAfterListTime',
  'SignedOfferListNotYetOpen',
  // A signed order whose signer's vault was loosened since, or whose
  // price-move limit has a form no guard can take.
  'SignedOfferSettingsChanged',
  'SignedOfferPriceLimitMalformed',
  // The lent token's own limit on what open loans owe in it.
  'LendingLimitReached',
  // A token no longer counts as liquid, or illiquid, as the maker agreed.
  'AssetsNotAsAgreed',
  // A listed loan whose sale would be refused as it completes.
  'SaleCannotComplete',
  // A borrower's side held by a wallet with no vault to receive the amount.
  PAYEE_NO_VAULT,
] as const;
/** The app's own refusal beside the protocol's: the opening screen can't be
 *  read, so an acceptance is refused though the preview, which reports only
 *  a real flag, names nothing (`readPreview`). */
export const SCREEN_UNAVAILABLE = 'ScreenUnavailable';
export type AcceptErrorName = (typeof ACCEPT_ERRORS)[number] | 'Unrecognised' | typeof SCREEN_UNAVAILABLE;

export function acceptErrorName(code: number): AcceptErrorName {
  return ACCEPT_ERRORS[code] ?? 'Unrecognised';
}
