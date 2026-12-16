// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {LibOfferMatchExecute} from "../libraries/LibOfferMatchExecute.sol";
import {LibBasketMatch} from "../libraries/LibBasketMatch.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibPriorityRouting} from "../libraries/LibPriorityRouting.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {OfferMatchIntentFacet} from "./OfferMatchIntentFacet.sol";
import {OfferPriceGuardFacet} from "./OfferPriceGuardFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  BasketMatchFacet
 * @author Vaipakam Developer Team
 * @notice Match a lender's basket offer with a borrower's basket offer
 *         (#4537 A3b-2). Permissionless, like the single match: the caller is
 *         the matcher and is paid the matcher's slice of the initiation fee.
 *         The borrower's basket is filled whole (a borrower basket offer is
 *         all or nothing), each of its legs must be an asset the lender
 *         named, and the lender's cap for that asset governs the leg. The
 *         single `matchOffers` refuses a basket offer (its collateral read
 *         refuses one by name), so this is the only match of two baskets.
 *         A borrower's basket offer is also filled here from a lender's
 *         basket slot ({matchBasketSlot}, #4537 A3d-2); the pair slot's
 *         `matchIntent` refuses a basket key.
 * @dev    The rule is {LibBasketMatch}. The loan opens through the ordinary
 *         accept of the borrower offer, with the match as the fill, so the
 *         fee charge, delivery, screening, position tokens and loan creation
 *         are the single loan's own, and the collateral steps run the one
 *         basket opening rule on the staged legs ({BasketLoanFacet}).
 *
 *         **Refreshed together with OfferAcceptFacet, OfferAcceptTermsFacet,
 *         BasketLoanFacet, LoanFacet, LoanOpenRecordFacet and
 *         RateLinkFacet; for the slot fill also with MarketLedgerFacet
 *         (`recordSlotLoan`) and BasketSlotFacet (the slot record).**
 */
contract BasketMatchFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /**
     * @notice Match lender basket offer `lenderOfferId` with borrower basket
     *         offer `borrowerOfferId`, opening one loan for the borrower
     *         offer's whole amount.
     * @dev    Entry gates in the single match's order: the pause, the
     *         matcher's sanctions screen, the matching switch
     *         (`partialFillEnabled`, `FunctionDisabled(3)` when off). The
     *         solver charge is the last step, so a refused charge reverts the
     *         match whole.
     * @param lenderOfferId   A stored lender offer that names two or three
     *                        collateral assets.
     * @param borrowerOfferId A stored borrower offer that pledges two or three
     *                        collateral legs.
     * @return loanId         The loan opened.
     */
    function matchBasketOffers(uint256 lenderOfferId, uint256 borrowerOfferId)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 loanId)
    {
        LibVaipakam.assertMayOpenScreen(msg.sender);
        if (!LibVaipakam.storageSlot().protocolCfg.partialFillEnabled) {
            revert LibOfferMatchExecute.FunctionDisabled(3);
        }
        loanId = LibBasketMatch.matchStored(lenderOfferId, borrowerOfferId, msg.sender);
        LibServiceCapacity.chargeSolver();
    }

    /**
     * @notice Whether {matchBasketOffers} would match the two offers now, and
     *         on what terms.
     * @dev    The entry gates first, in the entry's order (`Paused`,
     *         `Sanctioned`, `MatcherDisabled`), then the match checks on the
     *         stored offers, then the solver's capacity. Two offers that are
     *         not both baskets read as `WrongOfferType`. NOT previewed: the
     *         checks loan creation runs after these (the stored-offer
     *         refusals, the cadence, the makers' price-move guards, each
     *         holder's risk access per leg, and the basket opening rule:
     *         each leg's price, exposure limit and line bound and the opening
     *         health factor). An `Ok` here can still revert on one of them.
     * @param matcher   The account that would send the match.
     * @param initiator The transaction's originator, for the solver charge's
     *                  route (the matcher when it sends its own transaction).
     * @return result   The single match's result shape; `reqCollateral` is 0.
     */
    function previewBasketMatch(uint256 lenderOfferId, uint256 borrowerOfferId, address matcher, address initiator)
        external
        view
        returns (LibOfferMatch.MatchResult memory result)
    {
        if (LibPausable.paused()) {
            result.errorCode = LibOfferMatch.MatchError.Paused;
            return result;
        }
        if (LibVaipakam.isSanctionedAddress(matcher)) {
            result.errorCode = LibOfferMatch.MatchError.Sanctioned;
            return result;
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.protocolCfg.partialFillEnabled) {
            result.errorCode = LibOfferMatch.MatchError.MatcherDisabled;
            return result;
        }
        if (
            lenderOfferId == 0 || borrowerOfferId == 0 || s.offers[lenderOfferId].id != lenderOfferId
                || s.offers[borrowerOfferId].id != borrowerOfferId || !LibLoanCollateral.isBasket(s.offers[lenderOfferId])
                || !LibLoanCollateral.isBasket(s.offers[borrowerOfferId])
        ) {
            result.errorCode = LibOfferMatch.MatchError.WrongOfferType;
            return result;
        }
        (result,) = LibBasketMatch.preview(
            s.offers[lenderOfferId], LibLoanCollateral.legs(s.offers[lenderOfferId]), s.offers[borrowerOfferId]
        );
        if (result.errorCode == LibOfferMatch.MatchError.Ok && !LibServiceCapacity.fillCovered(s, matcher, initiator)) {
            result.errorCode = LibOfferMatch.MatchError.CapacityExhausted;
        }
    }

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
     *            (and market link), then {LibBasketMatch.matchSlot}: the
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
        LibVaipakam.LenderIntent memory intent = s.basketIntent[lender][lendingAsset][slot];
        LibIntentFill.requireSlotLive(intent, lender);
        if (intent.requiresKeeperAuth) {
            LibAuth.requireKeeperForPrincipal(LibVaipakam.KEEPER_ACTION_SIGNED_FILL, lender);
        }
        LibCarried.requireStored(borrowerOfferId);
        LibVaipakam.Offer storage cp = s.offers[borrowerOfferId];
        uint256 amount = cp.amount;
        LibIntentFill.admitTerms(
            s, intent, lender, lendingAsset, address(0), slot,
            cp.durationDays, cp.useFullTermInterest, cp.allowsPartialRepay, amount
        );
        LibVaipakam.BasketLeg[] memory named = s.basketIntentLegs[lender][lendingAsset][slot];
        _requireLegsCalm(s, lender, lendingAsset, slot, named, LibLoanCollateral.legs(cp));

        loanId = LibBasketMatch.matchSlot(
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
     * @dev    The entry gates (`Paused`, `Sanctioned`, `MatcherDisabled`),
     *         then the slot (`WrongOfferType` when it is not active or the
     *         borrower offer is not a stored basket), then the match checks on
     *         the slot's side and the stored offer, then the solver's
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
        if (LibVaipakam.isSanctionedAddress(matcher)) {
            result.errorCode = LibOfferMatch.MatchError.Sanctioned;
            return result;
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.protocolCfg.partialFillEnabled) {
            result.errorCode = LibOfferMatch.MatchError.MatcherDisabled;
            return result;
        }
        LibVaipakam.LenderIntent memory intent = s.basketIntent[lender][lendingAsset][slot];
        LibVaipakam.Offer storage cp = s.offers[borrowerOfferId];
        if (!intent.active || borrowerOfferId == 0 || cp.id != borrowerOfferId || !LibLoanCollateral.isBasket(cp)) {
            result.errorCode = LibOfferMatch.MatchError.WrongOfferType;
            return result;
        }
        (result,) = LibBasketMatch.preview(
            _slotSide(lender, lendingAsset, intent, cp), s.basketIntentLegs[lender][lendingAsset][slot], cp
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
        L.durationDays = cp.durationDays;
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
