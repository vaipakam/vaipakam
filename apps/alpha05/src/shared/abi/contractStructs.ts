/**
 * The contract structs alpha05 builds, each typed from the compiled ABI
 * (#4096). A builder that returns one of these is checked by tsc against the
 * contract's current struct: a field added, dropped, renamed or retyped is a
 * compile error where the struct is built. Add a struct here, not a
 * hand-written interface, when a new call takes one.
 */
import type InstantMarketTyped from './typed/InstantMarketFacet';
import type LenderIntentTyped from './typed/LenderIntentFacet';
import type MulticallTyped from './typed/MulticallFacet';
import type OfferAcceptTyped from './typed/OfferAcceptFacet';
import type OfferCreateTyped from './typed/OfferCreateFacet';
import type OfferMutateTyped from './typed/OfferMutateFacet';
import type RiskAccessTyped from './typed/RiskAccessFacet';
import type SignedOfferTyped from './typed/SignedOfferFacet';
import type VPFIDiscountTyped from './typed/VPFIDiscountFacet';
import type VaultAssetRepayTyped from './typed/VaultAssetRepayFacet';
import type VaultProtectionTyped from './typed/VaultProtection';
import type { ArgOf, ArgsOf, ElementOf, ReturnOf } from './structs';

/** `InstantMarketFacet.InstantBorrowRequest`. */
export type InstantBorrowRequest = ArgOf<typeof InstantMarketTyped, 'borrowInstant', 0>;
/** `InstantFillFacet.InstantSource`. */
export type InstantSource = ElementOf<ArgOf<typeof InstantMarketTyped, 'borrowInstant', 1>>;
/** What `borrowInstant` returns. */
export type InstantBorrowResult = ReturnOf<typeof InstantMarketTyped, 'borrowInstant'>;
/** What `previewBorrowInstant` returns. */
export type InstantPreviewResult = ReturnOf<typeof InstantMarketTyped, 'previewBorrowInstant'>;

/** `LibVaipakam.CreateOfferParams`. */
export type CreateOfferParams = ArgOf<typeof OfferCreateTyped, 'createOffer', 0>;
/** `LibVaipakam.OfferModifyParams`. */
export type OfferModifyParams = ArgOf<typeof OfferMutateTyped, 'modifyOffer', 1>;
/** `setLenderIntent`'s whole argument list. */
export type SetLenderIntentArgs = ArgsOf<typeof LenderIntentTyped, 'setLenderIntent'>;
/** `LibVaipakam.IntentRateTerms`. */
export type IntentRateTerms = ArgOf<typeof LenderIntentTyped, 'setLenderIntent', 12>;
/** `MulticallFacet.Call`. */
export type MulticallCall = ElementOf<ArgOf<typeof MulticallTyped, 'multicall', 0>>;
/** `LibAcceptTerms.AcceptTerms`. */
export type AcceptTerms = ArgOf<typeof OfferAcceptTyped, 'acceptOffer', 1>;
/** `LibSignedOffer.SignedOffer`. */
export type SignedOfferStruct = ArgOf<typeof SignedOfferTyped, 'acceptSignedOffer', 0>;
/** `LibSignedOffer.OfferSet`. */
export type OfferSetStruct = ArgOf<typeof SignedOfferTyped, 'acceptSignedOffer', 2>;
/** `LibSignedOffer.FillAuth`. */
export type FillAuthStruct = ArgOf<typeof SignedOfferTyped, 'acceptSignedOffer', 5>;
/** `LibRiskAccess.PairId`. */
export type PairIdStruct = ArgOf<typeof RiskAccessTyped, 'setIlliquidPairConsent', 0>;
/** `ISignatureTransfer.PermitTransferFrom`. */
export type PermitTransferFrom = ArgOf<typeof VPFIDiscountTyped, 'depositVPFIToVaultWithPermit', 1>;
/** `VaultProtectionBase.Auth`. */
export type VaultProtectionAuth = ArgOf<typeof VaultProtectionTyped, 'lock', 0>;
/** `VaultAssetRepayFacet.SaleRepay`. */
export type SaleRepay = ArgOf<typeof VaultAssetRepayTyped, 'repayWithVaultAsset', 0>;
