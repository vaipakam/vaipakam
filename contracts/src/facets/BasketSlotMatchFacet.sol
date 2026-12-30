// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDueBy} from "../libraries/LibDueBy.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {LibOfferMatchExecute} from "../libraries/LibOfferMatchExecute.sol";
import {LibBasketMatch} from "../libraries/LibBasketMatch.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibPriorityRouting} from "../libraries/LibPriorityRouting.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {BasketMatchFacet} from "./BasketMatchFacet.sol";
import {BasketSlotFacet} from "./BasketSlotFacet.sol";
import {OfferMatchIntentFacet} from "./OfferMatchIntentFacet.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  BasketSlotMatchFacet
 * @author Vaipakam Developer Team
 * @notice Fill a borrower's basket offer from a lender's basket Auto-lend
 *         slot (#4537 A3d-2). Permissionless, like a pair slot's
 *         `matchIntent`: the caller is the matcher. The pair slot's
 *         `matchIntent` refuses a basket key, so this is the only fill of a
 *         basket slot.
 * @dev    The slot's admission is the pair slot's rule
 *         ({LibIntentFill.requireSlotLive}, {LibIntentFill.admitTerms}) with
 *         the calm check asked per leg; the fill is the one basket fill,
 *         hosted on `BasketMatchFacet.fillBasketSlot` (a Diamond-only
 *         self-call) so it is compiled into one facet. Its own facet because
 *         the slot entry did not fit beside the basket match under EIP-170.
 *
 *         **Refreshed together with BasketMatchFacet (the fill host),
 *         BasketSlotFacet (the slot record), MarketLedgerFacet
 *         (`recordSlotLoan`) and OfferPriceGuardFacet.**
 */
contract BasketSlotMatchFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /**
     * @notice Fill borrower basket offer `borrowerOfferId` from `lender`'s
     *         basket slot `slot` on `lendingAsset` (#4537 A3d-2), opening one
     *         loan for the borrower offer's whole amount. Permissionless: the
     *         caller is the matcher, as on a pair slot's `matchIntent`.
     * @dev    The pair slot's order and rules, with the basket's collateral:
     *         1. the pause, both screens, the matching switch, the
     *            aggregator-adapter pause;
     *         2. the slot live and aged, its owner able to open, the keeper
     *            consent when the slot asks for it;
     *         3. the fill-level terms ({LibIntentFill.admitTerms}): smallest
     *            fill, exposure under the slot's key, longest term,
     *            lend-until, lifecycle terms;
     *         4. the calm check for each of the borrower's legs the slot
     *            accepts (a leg it does not accept is refused by the match);
     *         5. the slot's lender side built as a value at its floor rate
     *            (and market link), then the one basket fill
     *            (`BasketMatchFacet.fillBasketSlot`, a self-call): the
     *            borrower offer's stored refusals, the match checks, each
     *            holder's risk access per leg, the principal drawn from the
     *            owner's lending balance, the ordinary accept running the one
     *            basket opening rule (each leg's cap is the slot's for its
     *            asset);
     *         6. the solver charge (or the owner's priority credit), the
     *            slot origin and ledger (`recordSlotLoan`), and
     *            `IntentMatched` with collateral asset zero.
     *         A basket slot's calm check cannot be switched off (the switch
     *         takes a pair key only), so it is always asked.
     * @param lender          The slot's owner (the loan's lender).
     * @param lendingAsset    The ERC-20 the slot lends.
     * @param slot            The basket slot.
     * @param borrowerOfferId A stored borrower offer that pledges two or three
     *                        collateral legs.
     * @return loanId         The loan opened.
     */
    function matchBasketSlot(address lender, address lendingAsset, uint8 slot, uint256 borrowerOfferId)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 loanId)
    {
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibVaipakam.assertMayOpenScreen(lender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.protocolCfg.partialFillEnabled) revert LibOfferMatchExecute.FunctionDisabled(3);
        if (s.isAggregatorAdapter[lender] && LibVaipakam.cfgAggregatorAdaptersPaused()) {
            revert OfferMatchIntentFacet.AggregatorAdaptersPaused();
        }
        // The slot's record through its home ({BasketSlotFacet}), the one
        // reader of a basket slot's terms and assets outside the walks' route.
        (LibVaipakam.LenderIntent memory intent, LibVaipakam.BasketLeg[] memory named,) =
            BasketSlotFacet(address(this)).getBasketSlot(lender, lendingAsset, slot);
        LibIntentFill.requireSlotLive(intent, lender);
        if (intent.requiresKeeperAuth) {
            LibAuth.requireKeeperForPrincipal(LibVaipakam.KEEPER_ACTION_SIGNED_FILL, lender);
        }
        LibCarried.requireStored(borrowerOfferId);
        LibVaipakam.Offer storage cp = s.offers[borrowerOfferId];
        uint256 amount = cp.amount;
        LibIntentFill.admitTerms(
            s, intent, lender, lendingAsset, address(0), slot,
            LibDueBy.term(cp.durationDays, cp.dueBy), cp.useFullTermInterest, cp.allowsPartialRepay, amount
        );
        _requireLegsCalm(s, lender, lendingAsset, slot, named, LibLoanCollateral.legs(cp));

        loanId = BasketMatchFacet(address(this)).fillBasketSlot(
            _slotSide(lender, lendingAsset, intent, cp), named, borrowerOfferId, msg.sender, slot
        );
        LibPriorityRouting.chargeFill(s, lender, lendingAsset, address(0), slot, loanId);
        LibIntentFill.recordSlotLoan(s, loanId, lender, lendingAsset, address(0), slot, amount);
        emit OfferMatchIntentFacet.IntentMatched(
            lender, msg.sender, lendingAsset, address(0), slot, 0, borrowerOfferId, loanId, amount
        );
    }

    /**
     * @notice Whether {matchBasketSlot} would pass its match checks now, and
     *         on what terms.
     * @dev    The entry gates: `Paused`; `Sanctioned` when the opening screen
     *         refuses the solver or the slot's owner, or cannot be read;
     *         `MatcherDisabled` when matching or standing slots are switched
     *         off, or the owner is a paused aggregator adapter. Then
     *         the slot (`WrongOfferType` when it is not active or the
     *         borrower offer is not a stored basket), then the match checks on
     *         the slot's side and the stored offer, the cadence rule for each
     *         leg (`CadenceNotAdmitted`), then the solver's
     *         capacity. NOT previewed: the slot's admission (age, keeper
     *         consent, smallest fill, exposure, term, lend-until, lifecycle,
     *         the calm check per leg), the borrower offer's stored refusals,
     *         each holder's risk access per leg, the lending balance and the
     *         basket opening rule. An `Ok` here can still revert on one of
     *         them; the entry names each.
     * @return result The single match's result shape; `reqCollateral` is 0.
     */
    function previewBasketSlot(
        address lender,
        address lendingAsset,
        uint8 slot,
        uint256 borrowerOfferId,
        address matcher,
        address initiator
    ) external view returns (LibOfferMatch.MatchResult memory result) {
        if (LibPausable.paused()) {
            result.errorCode = LibOfferMatch.MatchError.Paused;
            return result;
        }
        if (LibVaipakam.openingScreenBlocks(matcher) || LibVaipakam.openingScreenBlocks(lender)) {
            result.errorCode = LibOfferMatch.MatchError.Sanctioned;
            return result;
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (
            !s.protocolCfg.partialFillEnabled || !s.protocolCfg.lenderIntentEnabled
                || (s.isAggregatorAdapter[lender] && LibVaipakam.cfgAggregatorAdaptersPaused())
        ) {
            result.errorCode = LibOfferMatch.MatchError.MatcherDisabled;
            return result;
        }
        (LibVaipakam.LenderIntent memory intent, LibVaipakam.BasketLeg[] memory named,) =
            BasketSlotFacet(address(this)).getBasketSlot(lender, lendingAsset, slot);
        LibVaipakam.Offer storage cp = s.offers[borrowerOfferId];
        if (!intent.active || borrowerOfferId == 0 || cp.id != borrowerOfferId || !LibLoanCollateral.isBasket(cp)) {
            result.errorCode = LibOfferMatch.MatchError.WrongOfferType;
            return result;
        }
        result = LibBasketMatch.previewFill(
            _slotSide(lender, lendingAsset, intent, cp), named, cp
        );
        if (result.errorCode == LibOfferMatch.MatchError.Ok && !LibServiceCapacity.fillCovered(s, matcher, initiator)) {
            result.errorCode = LibOfferMatch.MatchError.CapacityExhausted;
        }
    }

    /// @dev The slot's lender side for this fill, as a value that never rests
    ///      on the book (id zero): the borrower offer's whole amount at the
    ///      slot's floor rate (any rate above it accepted) and market link,
    ///      the borrower's term and lifecycle terms (already checked against
    ///      the slot), and the slot's terms age. No collateral: a basket's
    ///      collateral is the borrower's legs, under the slot's caps.
    function _slotSide(
        address lender,
        address lendingAsset,
        LibVaipakam.LenderIntent memory intent,
        LibVaipakam.Offer storage cp
    ) private view returns (LibVaipakam.Offer memory L) {
        L.creator = lender;
        L.offerType = LibVaipakam.OfferType.Lender;
        L.lendingAsset = lendingAsset;
        L.amount = cp.amount;
        L.amountMax = cp.amount;
        L.interestRateBps = intent.minRateBps;
        L.interestRateBpsMax = LibVaipakam.MAX_INTEREST_BPS;
        // #4734 — a due-by request's term taken now; where none can be taken
        // the basket preview reports `DueByTooClose` before the terms meet.
        (uint256 termDays, bool ok) = LibDueBy.tryTerm(cp.durationDays, cp.dueBy);
        L.durationDays = ok ? termDays : cp.durationDays;
        L.assetType = LibVaipakam.AssetType.ERC20;
        L.collateralAssetType = LibVaipakam.AssetType.ERC20;
        L.prepayAsset = lendingAsset;
        L.creatorRiskAndTermsConsent = true; // consent captured when the slot was set
        L.fillMode = LibVaipakam.FillMode.Partial;
        L.useFullTermInterest = cp.useFullTermInterest;
        L.allowsPartialRepay = cp.allowsPartialRepay;
        L.linkKind = intent.linkKind;
        L.linkMarginBps = intent.linkMarginBps;
        L.termsSetAt = intent.termsSetAt;
        L.principalLiquidity = intent.lendingLiquidity;
        L.collateralLiquidity = intent.collateralLiquidity;
    }

    /// @dev The calm check for each of the borrower's legs the slot accepts:
    ///      the pair of the lending asset and the leg's asset has not moved
    ///      past the calm bound against either of the last two hourly
    ///      checkpoints, both checkpoints exist and both prices read. The
    ///      pair slot's rule, asked per leg; the refusals name the pair.
    function _requireLegsCalm(
        LibVaipakam.Storage storage s,
        address lender,
        address lendingAsset,
        uint8 slot,
        LibVaipakam.BasketLeg[] memory named,
        LibVaipakam.BasketLeg[] memory offered
    ) private view {
        for (uint256 i; i < offered.length; ++i) {
            address asset = offered[i].asset;
            bool accepted;
            for (uint256 j; j < named.length; ++j) {
                if (named[j].asset == asset) accepted = true;
            }
            if (!accepted) continue; // the match refuses it by name
            LibOfferPriceGuard.Status st =
                LibOfferPriceGuard.intentLegStatus(s, lender, lendingAsset, address(0), slot, asset);
            if (st == LibOfferPriceGuard.Status.NoCheckpoint) {
                revert OfferPriceGuardFacet.IntentPairNoCheckpoint(lendingAsset, asset);
            }
            if (st == LibOfferPriceGuard.Status.NotCalm) revert OfferPriceGuardFacet.IntentPairNotCalm(lendingAsset, asset);
            if (st == LibOfferPriceGuard.Status.Unpriced) revert OfferPriceGuardFacet.IntentPairUnpriced(lendingAsset, asset);
        }
    }
}
