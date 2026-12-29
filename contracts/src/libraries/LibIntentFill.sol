// src/libraries/LibIntentFill.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibTiming} from "./LibTiming.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibRiskMath} from "./LibRiskMath.sol";
import {LibLendingBalance} from "./LibLendingBalance.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {LibIntentTerms} from "./LibIntentTerms.sol";
import {LibOfferMatch} from "./LibOfferMatch.sol";
import {LibOfferPriceGuard} from "./LibOfferPriceGuard.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibOfferMatchExecute} from "./LibOfferMatchExecute.sol";
import {OfferCreateFacet} from "../facets/OfferCreateFacet.sol";
import {VaipakamNFTFacet} from "../facets/VaipakamNFTFacet.sol";
import {MarketLedgerFacet} from "../facets/MarketLedgerFacet.sol";
import {OfferPriceGuardFacet} from "../facets/OfferPriceGuardFacet.sol";
import {RateLinkFacet} from "../facets/RateLinkFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibIntentFill
 * @author Vaipakam Developer Team
 * @notice The one rule for filling an Auto-lend slot (a lender's standing
 *         intent), shared by every route that fills one: a solver's
 *         `OfferMatchIntentFacet.matchIntent` and a borrower's own instant
 *         borrow (`InstantFillFacet`, #3656). Both run the same admission
 *         (the slot is active and its terms aged, the fill is within its
 *         smallest fill, its exposure, its longest term and its lend-until
 *         time, its lifecycle terms admitted, the pair calm unless the slot's
 *         owner switched that check off, its loan-to-value limit
 *         resolvable), draw the fill from the owner's lending balance the
 *         same way at the step that delivers it, build the lender side as a
 *         value the same way (#3851: nothing rests on the book), and record the
 *         loan's slot origin the same way. A route adds only what is its own:
 *         the solver route its keeper-authorization check and service-capacity
 *         charge, the instant route its instant-market consent.
 * @dev    Inlined into each host; every check reverts with the error the
 *         solver route has always raised, so the two routes refuse a slot
 *         with the same reason.
 */
library LibIntentFill {
    /// @notice No active standing intent for `(lender, lendingAsset, collateralAsset, slot)`.
    error LenderIntentInactive();
    /// @notice `fillAmount` is below the intent's `minFillAmount`, or zero.
    error LenderIntentFillBelowMin();
    /// @notice This fill would push the intent's live principal past `maxExposure`.
    error LenderIntentExposureExceeded();
    /// @notice The loan's term exceeds the intent's `maxDurationDays`.
    error LenderIntentDurationTooLong();
    /// @notice #3618 — the loan would be agreed to mature after the intent's
    ///         lend-until time. `maturity` is the loan's agreed maturity (now +
    ///         the term); `lendUntil` is the intent's bound.
    error LenderIntentPastLendUntil(uint256 maturity, uint256 lendUntil);
    /// @notice The request is pro-rata (`useFullTermInterest == false`) and
    ///         the intent has not opted in (`acceptsProRata`, #3619).
    error LenderIntentFullTermRequired();
    /// @notice The request allows partial repayment on terms the intent does
    ///         not admit ({LibIntentTerms.lifecycleVerdict}).
    error LenderIntentPartialRepayNotAllowed();
    /// @notice The init-LTV-cap collateral floor is unresolvable (missing oracle
    ///         price / illiquid collateral), so the intent's LTV ceiling can't be
    ///         enforced — refuse rather than open a loan blind to the bound.
    error LenderIntentCollateralUnresolvable();

    /// @notice A slot's effective floor for a loan of `termDays` on
    ///         `asset`: its typed floor, or with a market link (#3635 A) the
    ///         higher of that and the linked rate. Refused by name while the
    ///         link cannot be used. The one rule every slot admission prices
    ///         by (instant fill, takeover).
    function slotFloor(LibVaipakam.LenderIntent memory intent, address asset, uint256 termDays)
        internal
        view
        returns (uint256 rateBps)
    {
        rateBps = intent.minRateBps;
        if (intent.linkKind != 0) {
            rateBps = RateLinkFacet(address(this)).linkedFloor(
                asset, termDays, intent.linkKind, intent.linkMarginBps, rateBps
            );
        }
    }

    /// @notice Whether the slot may be drawn at all, in the one order every
    ///         route asks it: the fill switch, the slot is on, its terms have
    ///         stood the minimum age, its owner may open a commitment. The
    ///         fills refuse with it ({requireSlotLive}); the preview reports it.
    /// @return code    `Ok`, or the first refusal.
    /// @return refusal With `LenderCannotOpen`, the account rule's own error.
    function slotLive(LibVaipakam.LenderIntent memory intent, address lender)
        internal
        view
        returns (LibOfferMatch.IntentError code, bytes memory refusal)
    {
        // The standing-intent fill switch stops every route that draws a
        // lending balance through a slot (a match, an instant borrow, a takeover), here, once.
        if (!LibVaipakam.storageSlot().protocolCfg.lenderIntentEnabled) {
            return (LibOfferMatch.IntentError.IntentDisabled, refusal);
        }
        if (!intent.active) return (LibOfferMatch.IntentError.Inactive, refusal);
        if (!LibTiming.termsAged(intent.termsSetAt)) return (LibOfferMatch.IntentError.TermsTooFresh, refusal);
        // A slot fill becomes a new loan commitment of its owner, so an
        // owner who may not open one (a locked, retired or recovered
        // account) has no live slot, on every route that draws one.
        refusal = LibProtectedAccount.openRefusal(lender);
        if (refusal.length != 0) code = LibOfferMatch.IntentError.LenderCannotOpen;
    }

    /// @notice {slotLive}, refusing with the check's own error.
    function requireSlotLive(LibVaipakam.LenderIntent memory intent, address lender) internal view {
        (LibOfferMatch.IntentError code, bytes memory refusal) = slotLive(intent, lender);
        if (code == LibOfferMatch.IntentError.Ok) return;
        if (code == LibOfferMatch.IntentError.IntentDisabled) revert LibOfferMatchExecute.FunctionDisabled(4);
        if (code == LibOfferMatch.IntentError.Inactive) revert LenderIntentInactive();
        if (code == LibOfferMatch.IntentError.TermsTooFresh) LibTiming.requireIntentAged(lender, intent.termsSetAt);
        LibRevert.bubble(refusal);
    }

    /// @notice The fill-level admission, in the one order every route asks
    ///         it: the terms every slot shares ({termsVerdict}), the pair calm,
    ///         and the collateral the slot's loan-to-value limit requires.
    /// @return code    `Ok`, or the first refusal.
    /// @return reqColl With `Ok`, the collateral that limit requires.
    function fillVerdict(
        LibVaipakam.Storage storage s,
        LibVaipakam.LenderIntent memory intent,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 durationDays,
        bool useFullTermInterest,
        bool allowsPartialRepay,
        uint256 fillAmount
    ) internal view returns (LibOfferMatch.IntentError code, uint256 reqColl) {
        code = termsVerdict(
            s, intent, lender, lendingAsset, collateralAsset, slot,
            durationDays, useFullTermInterest, allowsPartialRepay, fillAmount
        );
        if (code != LibOfferMatch.IntentError.Ok) return (code, 0);
        // The calm-price check (on unless the slot's owner switched it off):
        // no fill while the pair moved past the calm bound in the last two
        // hours, a checkpoint is missing, or a price cannot be read.
        LibOfferPriceGuard.Status calm = OfferPriceGuardFacet(address(this)).intentCalmStatus(
            lender, lendingAsset, collateralAsset, slot
        );
        if (calm == LibOfferPriceGuard.Status.NoCheckpoint) return (LibOfferMatch.IntentError.PairNoCheckpoint, 0);
        if (calm == LibOfferPriceGuard.Status.NotCalm) return (LibOfferMatch.IntentError.PairNotCalm, 0);
        if (calm == LibOfferPriceGuard.Status.Unpriced) return (LibOfferMatch.IntentError.PairUnpriced, 0);
        reqColl = LibRiskMath.minCollateralForLtvCap(
            fillAmount, lendingAsset, collateralAsset, intent.maxInitLtvBps
        );
        if (reqColl == 0 || reqColl == type(uint256).max) {
            return (LibOfferMatch.IntentError.CollateralUnresolvable, 0);
        }
    }

    /// @notice {fillVerdict}, refusing with the check's own error.
    /// @return reqColl The collateral the slot's init-LTV ceiling requires.
    function admitFill(
        LibVaipakam.Storage storage s,
        LibVaipakam.LenderIntent memory intent,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 durationDays,
        bool useFullTermInterest,
        bool allowsPartialRepay,
        uint256 fillAmount
    ) internal view returns (uint256 reqColl) {
        LibOfferMatch.IntentError code;
        (code, reqColl) = fillVerdict(
            s, intent, lender, lendingAsset, collateralAsset, slot,
            durationDays, useFullTermInterest, allowsPartialRepay, fillAmount
        );
        if (code == LibOfferMatch.IntentError.Ok) return reqColl;
        _refuseTerms(code, intent, durationDays);
        // Only the pair and the collateral are left; the pair's host names its
        // own refusal and passes a calm pair.
        OfferPriceGuardFacet(address(this)).requireIntentPairCalm(lender, lendingAsset, collateralAsset, slot);
        revert LenderIntentCollateralUnresolvable();
    }

    /// @notice The fill-level terms every slot shares, pair or basket:
    ///         smallest fill, exposure (the slot's live principal under its
    ///         key, `collateralAsset` zero for a basket slot), longest term,
    ///         lend-until and lifecycle terms. The price checks are the
    ///         caller's: one pair, or each leg of a basket.
    /// @return `Ok`, or the first refusal.
    function termsVerdict(
        LibVaipakam.Storage storage s,
        LibVaipakam.LenderIntent memory intent,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 durationDays,
        bool useFullTermInterest,
        bool allowsPartialRepay,
        uint256 fillAmount
    ) internal view returns (LibOfferMatch.IntentError) {
        if (fillAmount == 0 || fillAmount < intent.minFillAmount) return LibOfferMatch.IntentError.BelowMinFill;
        // The slot's live principal is the outstanding principal of the loans
        // it holds (#3714), so the exposure cap bounds what is out now.
        if (
            s.lenderIntentLivePrincipal[lender][lendingAsset][collateralAsset][slot] + fillAmount
                > intent.maxExposure
        ) return LibOfferMatch.IntentError.ExposureExceeded;
        if (durationDays > intent.maxDurationDays) return LibOfferMatch.IntentError.DurationTooLong;
        (bool fits,) = LibIntentTerms.fitsLendUntil(intent, durationDays);
        if (!fits) return LibOfferMatch.IntentError.PastLendUntil;
        LibIntentTerms.Lifecycle verdict = LibIntentTerms.lifecycleVerdict(
            intent.acceptsProRata, useFullTermInterest, allowsPartialRepay
        );
        if (verdict == LibIntentTerms.Lifecycle.FullTermRequired) return LibOfferMatch.IntentError.FullTermRequired;
        if (verdict == LibIntentTerms.Lifecycle.PartialRepayNotAllowed) {
            return LibOfferMatch.IntentError.PartialRepayNotAllowed;
        }
        return LibOfferMatch.IntentError.Ok;
    }

    /// @notice {termsVerdict}, refusing with the check's own error.
    function admitTerms(
        LibVaipakam.Storage storage s,
        LibVaipakam.LenderIntent memory intent,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 durationDays,
        bool useFullTermInterest,
        bool allowsPartialRepay,
        uint256 fillAmount
    ) internal view {
        _refuseTerms(
            termsVerdict(
                s, intent, lender, lendingAsset, collateralAsset, slot,
                durationDays, useFullTermInterest, allowsPartialRepay, fillAmount
            ),
            intent,
            durationDays
        );
    }

    /// @dev Raise the error of a {termsVerdict} refusal; any other code passes.
    function _refuseTerms(
        LibOfferMatch.IntentError code,
        LibVaipakam.LenderIntent memory intent,
        uint256 durationDays
    ) private view {
        if (code == LibOfferMatch.IntentError.BelowMinFill) revert LenderIntentFillBelowMin();
        if (code == LibOfferMatch.IntentError.ExposureExceeded) revert LenderIntentExposureExceeded();
        if (code == LibOfferMatch.IntentError.DurationTooLong) revert LenderIntentDurationTooLong();
        if (code == LibOfferMatch.IntentError.PastLendUntil) {
            (, uint256 maturity) = LibIntentTerms.fitsLendUntil(intent, durationDays);
            revert LenderIntentPastLendUntil(maturity, intent.lendUntil);
        }
        if (code == LibOfferMatch.IntentError.FullTermRequired) revert LenderIntentFullTermRequired();
        if (code == LibOfferMatch.IntentError.PartialRepayNotAllowed) revert LenderIntentPartialRepayNotAllowed();
    }

    /// @dev Build the slot's lender side for this fill as a value (#3851):
    ///      single-fill (creator = the slot's owner) at the slot's minimum
    ///      rate, carrying the slot's market link, the collateral the slot's
    ///      loan-to-value limit requires and the request's interest mode and
    ///      repayment shape, already checked against the slot in {admitFill}.
    ///      Nothing rests on the book: the principal stays under the owner's
    ///      lending-balance lien until the match core draws it, in the step
    ///      that delivers it.
    ///      Every check of the creation rule runs in this step and nothing is
    ///      written, so the preview runs the same step.
    /// @return value   The lender side, when `refusal` is empty.
    /// @return refusal The step's own error, byte for byte.
    function trySlotLenderValue(
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 fillAmount,
        uint256 reqColl,
        uint256 minRateBps,
        uint256 durationDays,
        bool useFullTermInterest,
        bool allowsPartialRepay
    ) internal view returns (LibVaipakam.Offer memory value, bytes memory refusal) {
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = lendingAsset;
        p.amount = fillAmount;
        p.amountMax = fillAmount; // single fill
        p.interestRateBps = minRateBps; // the lender's floor
        p.interestRateBpsMax = LibVaipakam.MAX_INTEREST_BPS; // accept any rate ≥ floor
        p.collateralAsset = collateralAsset;
        p.collateralAmount = reqColl; // init-LTV-cap requirement
        p.collateralAmountMax = reqColl;
        p.durationDays = durationDays;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.prepayAsset = lendingAsset; // unused for ERC20 lend; non-zero placeholder
        p.creatorRiskAndTermsConsent = true; // consent captured when the slot was set
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.None;
        p.useFullTermInterest = useFullTermInterest;
        p.allowsPartialRepay = allowsPartialRepay;
        LibVaipakam.LenderIntent storage intent =
            LibVaipakam.storageSlot().lenderIntent[lender][lendingAsset][collateralAsset][slot];
        // #3635 A — the side carries the slot's market link, so the match core
        // reads the slot's effective floor for this fill's term. The band was
        // checked on the slot's floor when the slot was set; this side is that
        // write, not a new one.
        p.linkKind = intent.linkKind;
        p.linkMarginBps = intent.linkMarginBps;
        p.rateFarFromAverageAcknowledged = true;
        (value, refusal) = _tryBuildValue(p, lender);
        if (refusal.length == 0) {
            // What the owner agreed to when the slot was set, not what the
            // assets are at this fill; loan creation compares the two.
            value.principalLiquidity = intent.lendingLiquidity;
            value.collateralLiquidity = intent.collateralLiquidity;
        }
    }

    /// @dev {trySlotLenderValue}, refusing with the step's own error.
    function slotLenderValue(
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 fillAmount,
        uint256 reqColl,
        uint256 minRateBps,
        uint256 durationDays,
        bool useFullTermInterest,
        bool allowsPartialRepay
    ) internal view returns (LibVaipakam.Offer memory value) {
        bytes memory refusal;
        (value, refusal) = trySlotLenderValue(
            lender, lendingAsset, collateralAsset, slot, fillAmount, reqColl,
            minRateBps, durationDays, useFullTermInterest, allowsPartialRepay
        );
        if (refusal.length != 0) LibRevert.bubble(refusal);
    }

    /// @dev Check and build a side that never rests on the book, through the
    ///      one host of the creation rule for such a side
    ///      (`OfferCreateFacet.buildOfferValue`). Bubbles the inner revert.
    function buildValue(LibVaipakam.CreateOfferParams memory params, address creator)
        internal
        view
        returns (LibVaipakam.Offer memory value)
    {
        bytes memory refusal;
        (value, refusal) = _tryBuildValue(params, creator);
        if (refusal.length != 0) LibRevert.bubble(refusal);
    }

    /// @dev {buildValue}, handing the host's refusal back instead of raising
    ///      it. A failure that names no reason is not a refusal: it reverts.
    function _tryBuildValue(LibVaipakam.CreateOfferParams memory params, address creator)
        private
        view
        returns (LibVaipakam.Offer memory value, bytes memory refusal)
    {
        (bool ok, bytes memory ret) =
            LibFacet.tryCrossFacetView(abi.encodeCall(OfferCreateFacet.buildOfferValue, (creator, params)));
        if (!ok) return (value, ret);
        value = abi.decode(ret, (LibVaipakam.Offer));
    }

    /// @dev A slot lends: state how long the lent money had waited (#4163),
    ///      then {joinSlot}. The event goes first, while the waiting time is
    ///      still the one before this fill.
    function recordSlotLoan(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 amount
    ) internal {
        emit LibLendingBalance.SlotFillWaitingSince(
            loanId, lender, lendingAsset, collateralAsset, slot,
            LibLendingBalance.fillWaitingSince(lender, lendingAsset, collateralAsset, slot)
        );
        joinSlot(s, loanId, lender, lendingAsset, collateralAsset, slot, amount);
    }

    /// @dev The loan joins the slot, lending nothing new (a collateral swap
    ///      calls it alone). Record the loan's slot origin: the origin key (so
    ///      the release survives a lender-position sale), the roll-discovery
    ///      entry, and, on the ledger's one host
    ///      (`MarketLedgerFacet.onSlotFilled`), the slot's live principal, the
    ///      lent-from-slots figure and the slot's Declared and Available
    ///      shares (#3714). `amount` is the loan's principal as it joins the
    ///      slot; the live principal follows the outstanding principal from
    ///      then on.
    function joinSlot(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 amount
    ) internal {
        s.intentOrigin[loanId] = LibVaipakam.IntentOrigin({
            owner: lender,
            lendingAsset: lendingAsset,
            collateralAsset: collateralAsset,
            amount: amount,
            slot: slot
        });
        LibVaipakam.addIntentLoan(loanId);
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(MarketLedgerFacet.onSlotFilled.selector, loanId),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
    }

    /// @dev A collection offer's lender slice (the collection draw still rests
    ///      one, until stage 3 of #3851) is the match ACCEPTOR, so its own OfferCreated
    ///      NFT and reverse-map entry are orphaned: burn and unmap them so it
    ///      is not a phantom open offer.
    function retireLenderSlice(LibVaipakam.Storage storage s, uint256 sliceOfferId) internal {
        LibMetricsHooks.onOfferAccepted(sliceOfferId);
        uint256 slicePosToken = s.offers[sliceOfferId].positionTokenId;
        delete s.offerIdByPositionTokenId[slicePosToken];
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(VaipakamNFTFacet.retirePosition.selector, slicePosToken),
            LibOfferMatchExecute.NFTBurnFailed.selector
        );
    }
}
