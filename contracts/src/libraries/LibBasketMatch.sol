// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDueBy} from "./LibDueBy.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibOfferMatch} from "./LibOfferMatch.sol";
import {LibOfferMatchExecute} from "./LibOfferMatchExecute.sol";
import {LibBasketStage} from "./LibBasketStage.sol";
import {LibBasketCadence} from "./LibBasketCadence.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibTiming} from "./LibTiming.sol";
import {LibPriceCache} from "./LibPriceCache.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibOfferRefund} from "./LibOfferRefund.sol";
import {LibRiskAccess} from "./LibRiskAccess.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {RateLinkFacet} from "../facets/RateLinkFacet.sol";
import {RiskAccessFacet} from "../facets/RiskAccessFacet.sol";
import {OfferAcceptFacet} from "../facets/OfferAcceptFacet.sol";
import {OfferAcceptTermsFacet} from "../facets/OfferAcceptTermsFacet.sol";
import {EncumbranceMutateFacet} from "../facets/EncumbranceMutateFacet.sol";
import {VaipakamNFTFacet} from "../facets/VaipakamNFTFacet.sol";

/**
 * @title  LibBasketMatch
 * @author Vaipakam Developer Team
 * @notice The basket match (#4537 A3b-2): a lender's basket offer filled by a
 *         borrower's basket offer in one keeper transaction. The borrower's
 *         offer is all or nothing (its creation refuses anything else), so a
 *         match fills it whole: its amount, its legs and each leg's line bound
 *         as posted. Each of its legs must be an asset the lender named, and
 *         the lender's cap for that asset governs the leg.
 * @dev    The single match core reads one collateral and cannot carry a
 *         basket, so the basket match has its own preview and execution here.
 *         Both reuse the single core's pieces wherever the rule is the same:
 *         the term checks (expiry, self-trade, durations, lifecycle terms,
 *         the all-or-nothing rule, the rate overlap through
 *         {RateLinkFacet.matchRate}, the terms age), the stored-offer refusals
 *         ({OfferAcceptTermsFacet.requireStoredMatchable}), the error mapping,
 *         the lender's fill and close, and the match event. What differs is
 *         the collateral: no collateral is picked here. The borrower's legs
 *         are staged ({LibBasketStage}) with the lender's caps, and the
 *         opening runs the one basket opening rule (part A2's verdict, each
 *         leg's exposure limit and line bound) inside loan creation, exactly
 *         as on the basket accept.
 */
library LibBasketMatch {
    /// @notice The two offers are not both basket offers. A single offer is
    ///         matched by `matchOffers`; a basket offer only here.
    error BasketMatchNeedsBaskets(uint256 lenderOfferId, uint256 borrowerOfferId);

    /// @notice {preview} for a caller that only reports: it also asks the
    ///         cadence rule for each leg, as the opening does, and answers
    ///         `CadenceNotAdmitted`. The fill itself does not use it: there
    ///         the opening refuses with the rule's own error.
    function previewFill(
        LibVaipakam.Offer memory L,
        LibVaipakam.BasketLeg[] memory lenderLegs,
        LibVaipakam.Offer memory B
    ) internal view returns (LibOfferMatch.MatchResult memory r) {
        LibVaipakam.BasketLeg[] memory staged;
        (r, staged) = preview(L, lenderLegs, B);
        if (
            r.errorCode == LibOfferMatch.MatchError.Ok
                && LibBasketCadence.refusal(LibBasketCadence.termsOf(B, r.matchAmount), staged).length != 0
        ) r.errorCode = LibOfferMatch.MatchError.CadenceNotAdmitted;
    }

    /**
     * @notice Whether lender side `L` (whose named assets and caps are
     *         `lenderLegs`) matches borrower basket offer `B`, and on what
     *         terms; with the legs the fill would stage.
     * @dev    A view on values. `B` is a stored borrower offer (`B.id != 0`):
     *         its legs are read from its record. The result's codes are the
     *         single match's ({LibOfferMatch.MatchError}); a borrower leg the
     *         lender did not name reads as `AssetMismatch`. `reqCollateral`
     *         is always 0: a basket's collateral is its legs.
     * @param L          The lender side's value.
     * @param lenderLegs The lender side's named assets, each with its cap.
     * @param B          The borrower's basket offer, loaded.
     * @return r         The verdict and the agreed amount and rate.
     * @return staged    The legs to stage on `B`: its assets and amounts, the
     *                   lender's cap for each, line bound 0 (the bound is
     *                   read from `B`'s own record at the opening).
     */
    function preview(
        LibVaipakam.Offer memory L,
        LibVaipakam.BasketLeg[] memory lenderLegs,
        LibVaipakam.Offer memory B
    ) internal view returns (LibOfferMatch.MatchResult memory r, LibVaipakam.BasketLeg[] memory staged) {
        if (
            L.creator == address(0) || B.creator == address(0) || B.id == 0
                || L.offerType != LibVaipakam.OfferType.Lender || B.offerType != LibVaipakam.OfferType.Borrower
        ) {
            r.errorCode = LibOfferMatch.MatchError.WrongOfferType;
            return (r, staged);
        }
        if (L.accepted || B.accepted || B.amountFilled != 0) {
            r.errorCode = LibOfferMatch.MatchError.OfferAccepted;
            return (r, staged);
        }
        // A listing of an open basket loan's position sells that loan; only
        // its own acceptance completes it, never a match.
        if (LibVaipakam.storageSlot().saleOfferToLoanId[B.id] != 0) {
            r.errorCode = LibOfferMatch.MatchError.SaleVehicleTagged;
            return (r, staged);
        }
        // A refinance request carries a single collateral over; neither side
        // of a basket match may be one.
        if (L.refinanceTargetLoanId != 0 || B.refinanceTargetLoanId != 0) {
            r.errorCode = LibOfferMatch.MatchError.RefinanceTagged;
            return (r, staged);
        }
        if (LibVaipakam.offerExpiryPassed(L.expiresAt) || LibVaipakam.offerExpiryPassed(B.expiresAt)) {
            r.errorCode = LibOfferMatch.MatchError.OfferExpired;
            return (r, staged);
        }
        // #4734 — a due-by basket request takes the whole days left to its
        // date as its term, now ({LibDueBy}); `B` is updated in place, so the
        // fill carries that term into the accept and the loan. Past the
        // expiry check a whole day is always left (as in the single match).
        LibDueBy.tryResolve(B);
        if (LibOfferRefund.sharedPartyOf(L, B) != address(0)) {
            r.errorCode = LibOfferMatch.MatchError.SelfTrade;
            return (r, staged);
        }
        if (L.lendingAsset != B.lendingAsset) {
            r.errorCode = LibOfferMatch.MatchError.AssetMismatch;
            return (r, staged);
        }
        if (L.assetType != LibVaipakam.AssetType.ERC20 || B.assetType != LibVaipakam.AssetType.ERC20) {
            r.errorCode = LibOfferMatch.MatchError.AssetTypeMismatch;
            return (r, staged);
        }
        if (!LibOfferMatch._durationsAgree(L, B)) {
            r.errorCode = LibOfferMatch.MatchError.DurationMismatch;
            return (r, staged);
        }
        if (!LibOfferMatch._lifecycleTermsAgree(L, B)) {
            r.errorCode = LibOfferMatch.MatchError.LifecycleTermsMismatch;
            return (r, staged);
        }

        // The borrower's basket is filled whole: its amount must sit in the
        // lender's range and remaining capacity.
        uint256 lenderRemaining = L.amountMax - L.amountFilled;
        uint256 amount = B.amount;
        if (amount < L.amount || amount > lenderRemaining) {
            r.errorCode = LibOfferMatch.MatchError.AmountNoOverlap;
            return (r, staged);
        }
        if (L.fillMode == LibVaipakam.FillMode.Aon && (amount != L.amount || L.amountFilled != 0)) {
            r.errorCode = LibOfferMatch.MatchError.AonRequiresFullFill;
            return (r, staged);
        }
        r.matchAmount = amount;

        {
            uint8 rateRefusal;
            (r.matchRateBps, rateRefusal, r.rateFromLink) = RateLinkFacet(address(this)).matchRate(
                RateLinkFacet.PairRates({
                    asset: L.lendingAsset,
                    termDays: B.durationDays,
                    lenderFloor: L.interestRateBps,
                    lenderMax: L.interestRateBpsMax,
                    lenderKind: L.linkKind,
                    lenderMargin: L.linkMarginBps,
                    borrowerFloor: B.interestRateBps,
                    borrowerMax: B.interestRateBpsMax,
                    borrowerKind: B.linkKind,
                    borrowerMargin: B.linkMarginBps
                })
            );
            if (rateRefusal != 0) {
                r.errorCode = rateRefusal == 3
                    ? LibOfferMatch.MatchError.RateNoOverlap
                    : rateRefusal == 1
                        ? LibOfferMatch.MatchError.ReferenceUnavailable
                        : LibOfferMatch.MatchError.ReferenceUnusual;
                return (r, staged);
            }
        }

        // Each of the borrower's legs, with the lender's cap for its asset.
        LibVaipakam.BasketLeg[] memory offered = LibLoanCollateral.legs(LibVaipakam.storageSlot().offers[B.id]);
        staged = new LibVaipakam.BasketLeg[](offered.length);
        for (uint256 i; i < offered.length; ++i) {
            uint16 cap = _namedCap(lenderLegs, offered[i].asset);
            if (cap == 0) {
                r.errorCode = LibOfferMatch.MatchError.AssetMismatch;
                return (r, new LibVaipakam.BasketLeg[](0));
            }
            staged[i] = LibVaipakam.BasketLeg(offered[i].asset, offered[i].amount, 0, cap, 0);
        }

        r.lenderRemainingPostMatch = lenderRemaining - amount;
        if (
            !LibTiming.offerAged(L.termsSetAt, L.refinanceTargetLoanId)
                || !LibTiming.offerAged(B.termsSetAt, B.refinanceTargetLoanId)
        ) {
            r.errorCode = LibOfferMatch.MatchError.TermsTooFresh;
            return (r, staged);
        }
        r.errorCode = LibOfferMatch.MatchError.Ok;
    }

    /**
     * @notice Match stored lender basket offer `lenderOfferId` against stored
     *         borrower basket offer `borrowerOfferId`, paying `matcher` the
     *         match share.
     * @dev    The calling entry holds the Diamond's guard and applies the
     *         entry gates (pause, the matcher's screen, the match switch, the
     *         solver charge). Order:
     *         1. both offers loaded, the stored-offer refusals asked, both
     *            required to be baskets;
     *         2. the preview, a refusal reverting with the single match's
     *            typed error;
     *         3. each holder's risk access asked per leg (gate on only);
     *         4. the borrower's legs staged with the lender's caps, and one
     *            price per asset warmed;
     *         5. the lender offer's lien reduced by the amount, then the
     *            ordinary accept of the borrower offer with the match as the
     *            fill: its basket steps release the borrower offer's lien on
     *            its legs and open the loan's collateral through the one
     *            basket opening rule; a stage left over refuses the match;
     *         6. the lender offer's fill and close, the borrower offer's close
     *            (filled whole), the offer tokens' marks and retirement, and
     *            `OfferMatched`.
     * @return loanId The loan opened.
     */
    function matchStored(uint256 lenderOfferId, uint256 borrowerOfferId, address matcher)
        internal
        returns (uint256 loanId)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (lenderOfferId == 0 || borrowerOfferId == 0) revert LibOfferMatchExecute.MatchOfferNotFound(0);
        LibVaipakam.Offer memory L = s.offers[lenderOfferId];
        LibVaipakam.Offer memory B = s.offers[borrowerOfferId];
        if (L.id != lenderOfferId) revert LibOfferMatchExecute.MatchOfferNotFound(lenderOfferId);
        if (B.id != borrowerOfferId) revert LibOfferMatchExecute.MatchOfferNotFound(borrowerOfferId);
        if (!LibLoanCollateral.isBasketMem(L) || !LibLoanCollateral.isBasketMem(B)) {
            revert BasketMatchNeedsBaskets(lenderOfferId, borrowerOfferId);
        }
        OfferAcceptTermsFacet(address(this)).requireStoredMatchable(lenderOfferId, borrowerOfferId);
        loanId = _fill(
            L,
            LibLoanCollateral.legs(s.offers[lenderOfferId]),
            B,
            matcher,
            LibVaipakam.LoanSource.BookMatch,
            bytes32(lenderOfferId)
        );
    }

    /**
     * @notice Fill stored borrower basket offer `borrowerOfferId` from a
     *         basket slot (#4537 A3d-2): `L` is the slot's lender side, built
     *         as a value in the call (id zero, creator = the slot's owner),
     *         and `lenderLegs` the slot's accepted assets with their caps.
     * @dev    The calling entry has already run the slot's own admission
     *         (live, aged, keeper consent, smallest fill, exposure, term,
     *         lend-until, lifecycle, the calm check per leg). The borrower
     *         offer gets the same refusals as on the book match; the slot
     *         side has no stored rows, so none are read for it. Its principal
     *         is drawn from the owner's lending balance in the step that
     *         delivers it, as on a pair slot.
     * @param slot   The slot, recorded as the loan's source reference.
     * @return loanId The loan opened.
     */
    function matchSlot(
        LibVaipakam.Offer memory L,
        LibVaipakam.BasketLeg[] memory lenderLegs,
        uint256 borrowerOfferId,
        address matcher,
        uint8 slot
    ) internal returns (uint256 loanId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibCarried.requireStored(borrowerOfferId);
        LibVaipakam.Offer memory B = s.offers[borrowerOfferId];
        if (B.id != borrowerOfferId) revert LibOfferMatchExecute.MatchOfferNotFound(borrowerOfferId);
        if (!LibLoanCollateral.isBasketMem(B)) revert BasketMatchNeedsBaskets(0, borrowerOfferId);
        OfferAcceptTermsFacet(address(this)).requireStoredMatchable(0, borrowerOfferId);
        loanId = _fill(L, lenderLegs, B, matcher, LibVaipakam.LoanSource.Slot, bytes32(uint256(slot)));
    }

    /// @dev The one basket fill after the sides are loaded or built: the
    ///      preview (a refusal reverts with the single match's typed error),
    ///      each holder's risk access per leg, the stage, one price per
    ///      asset, the lender's principal drawn (a stored offer's lien
    ///      reduced, or a slot's lending balance), the ordinary accept of the
    ///      borrower offer with the match as the fill, the stage check, the
    ///      lender offer's fill (stored only), the borrower offer's close,
    ///      the offer tokens' marks and retirement, and `OfferMatched`.
    function _fill(
        LibVaipakam.Offer memory L,
        LibVaipakam.BasketLeg[] memory lenderLegs,
        LibVaipakam.Offer memory B,
        address matcher,
        LibVaipakam.LoanSource kind,
        bytes32 ref
    ) private returns (uint256 loanId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (LibOfferMatch.MatchResult memory mr, LibVaipakam.BasketLeg[] memory staged) = preview(L, lenderLegs, B);
        if (mr.errorCode != LibOfferMatch.MatchError.Ok) LibOfferMatchExecute._revertMatchError(mr, L, B);

        _requireRiskAccess(L, B, staged);

        LibBasketStage.stage(B.id, staged);
        LibPriceCache.warm(L.lendingAsset);
        for (uint256 i; i < staged.length; ++i) {
            LibPriceCache.warm(staged[i].asset);
        }

        // The lender's principal leaves its hold in the step that delivers
        // it, as on the single match: a stored offer's lien shrinks by the
        // amount; a slot side draws it from the owner's lending balance.
        if (L.id != 0) {
            LibFacet.crossFacetCall(
                abi.encodeCall(EncumbranceMutateFacet.decrementOfferPrincipalLien, (L.id, mr.matchAmount)),
                bytes4(0)
            );
        } else {
            if (kind != LibVaipakam.LoanSource.Slot) revert LibOfferMatchExecute.ValueLenderSourceUnsupported(kind);
            LibEncumbrance.unlienLendingBalance(L.creator, L.lendingAsset, mr.matchAmount);
        }
        loanId = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    OfferAcceptFacet.acceptOfferInternal,
                    (B,
                    /* acceptorRiskAndTermsConsent */ true,
                    LibCarried.Fill({
                        isMatch: true,
                        amount: mr.matchAmount,
                        rateBps: mr.matchRateBps,
                        rateFromLink: mr.rateFromLink,
                        collateralAmount: 0, // a basket's collateral is its staged legs
                        counterparty: L.creator,
                        matcher: matcher,
                        lenderOfferId: L.id,
                        taker: address(0),
                        chargeLoanId: 0,
                        integrator: address(0),
                        sourceKind: kind,
                        sourceRef: ref,
                        // #4475 — the borrower's bound is per leg, read from
                        // its offer's record at the opening.
                        boundMinLiquidationLtvBps: 0,
                        boundMaxLiqDiscountBps: 0,
                        lenderLendingLiquidity: L.principalLiquidity,
                        lenderCollateralLiquidity: L.collateralLiquidity
                    }))
                ),
                LibOfferMatchExecute.MatchAcceptFailed.selector
            ),
            (uint256)
        );
        // The opening took the stage; one left over would mean the loan
        // opened without reading the staged legs.
        if (LibBasketStage.isStaged(B.id)) revert LibBasketStage.BasketStageMismatch(B.id);

        uint256 lenderRemaining = L.id != 0 ? LibOfferMatchExecute._applyLenderFill(s, L.id, mr.matchAmount) : 0;
        _closeBorrower(s, B.id, mr.matchAmount);
        LibPositionNFT.markOffersValueOut(L.id, B.id);
        LibFacet.crossFacetCall(
            abi.encodeCall(VaipakamNFTFacet.retireTerminalOfferTokens, (L.id, B.id)),
            LibOfferMatchExecute.NFTBurnFailed.selector
        );
        LibOfferMatchExecute._emitMatched(s, L, B, loanId, matcher, mr, lenderRemaining);
    }

    /// @dev The borrower's basket offer, filled whole, closes. The accept left
    ///      the close to the match (partial fill on); its lien on the legs was
    ///      released by the accept's basket step, and nothing is left over to
    ///      refund: every leg went into the loan.
    function _closeBorrower(LibVaipakam.Storage storage s, uint256 borrowerOfferId, uint256 amount) private {
        LibVaipakam.Offer storage bm = s.offers[borrowerOfferId];
        if (bm.accepted) return;
        bm.amountFilled = amount;
        bm.accepted = true;
        LibMetricsHooks.onOfferAccepted(borrowerOfferId);
        emit LibOfferMatchExecute.OfferClosed(borrowerOfferId, LibOfferMatchExecute.OfferCloseReason.FullyFilled);
    }

    /// @dev Each holder's risk access to the pair of the lending asset and
    ///      each leg, against the live tier and consents (gate on only), as
    ///      the single match asks it of its one pair.
    function _requireRiskAccess(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B,
        LibVaipakam.BasketLeg[] memory legs
    ) private view {
        if (!LibVaipakam.cfgRiskAccessGateEnabled()) return;
        address lenderHolder = LibOfferRefund.holderOfMemory(L);
        address borrowerHolder = LibOfferRefund.holderOfMemory(B);
        for (uint256 i; i < legs.length; ++i) {
            LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
                lendAsset: B.lendingAsset,
                lendType: LibVaipakam.AssetType.ERC20,
                lendTokenId: 0,
                collAsset: legs[i].asset,
                collType: LibVaipakam.AssetType.ERC20,
                collTokenId: 0,
                prepayAsset: B.prepayAsset
            });
            RiskAccessFacet(address(this)).requireActorMayTransact(lenderHolder, pair);
            RiskAccessFacet(address(this)).requireActorMayTransact(borrowerHolder, pair);
        }
    }

    /// @dev The lender's cap for `asset`, or 0 when the lender did not name
    ///      it (a lender's named leg always carries a cap above 0).
    function _namedCap(LibVaipakam.BasketLeg[] memory named, address asset) private pure returns (uint16) {
        for (uint256 j; j < named.length; ++j) {
            if (named[j].asset == asset) return named[j].lenderCapBps;
        }
        return 0;
    }
}
