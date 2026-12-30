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
 *         It also hosts the one basket fill for a lender's basket slot
 *         ({fillBasketSlot}, Diamond-only; the entry is
 *         `BasketSlotMatchFacet.matchBasketSlot`, #4537 A3d-2).
 * @dev    The rule is {LibBasketMatch}. The loan opens through the ordinary
 *         accept of the borrower offer, with the match as the fill, so the
 *         fee charge, delivery, screening, position tokens and loan creation
 *         are the single loan's own, and the collateral steps run the one
 *         basket opening rule on the staged legs ({BasketLoanFacet}).
 *
 *         **Refreshed together with OfferAcceptFacet, OfferAcceptTermsFacet,
 *         BasketLoanFacet, LoanFacet, LoanOpenRecordFacet and
 *         RateLinkFacet, and with BasketSlotMatchFacet (the slot fill's
 *         entry, which self-calls {fillBasketSlot}).**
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
     *         `Sanctioned` when the opening screen refuses the solver or
     *         cannot be read, `MatcherDisabled`), then the match checks on
     *         the stored offers, the cadence rule for each leg
     *         (`CadenceNotAdmitted`), then the solver's capacity. Two offers that are
     *         not both baskets read as `WrongOfferType`. NOT previewed: the
     *         checks loan creation runs after these (the stored-offer
     *         refusals, the makers' price-move guards, each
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
        if (LibVaipakam.openingScreenBlocks(matcher)) {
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
        result = LibBasketMatch.previewFill(
            s.offers[lenderOfferId], LibLoanCollateral.legs(s.offers[lenderOfferId]), s.offers[borrowerOfferId]
        );
        if (result.errorCode == LibOfferMatch.MatchError.Ok && !LibServiceCapacity.fillCovered(s, matcher, initiator)) {
            result.errorCode = LibOfferMatch.MatchError.CapacityExhausted;
        }
    }

    /**
     * @notice Fill stored borrower basket offer `borrowerOfferId` from a
     *         basket slot's lender side `L` (#4537 A3d-2), through the one
     *         basket fill ({LibBasketMatch.matchSlot}).
     * @dev    Diamond-only: `BasketSlotMatchFacet.matchBasketSlot` self-calls
     *         it after the slot's own admission, holding the Diamond's guard.
     *         Hosted here so the basket fill is compiled into one facet.
     * @param L               The slot's lender side, built as a value (id 0).
     * @param lenderLegs      The slot's accepted assets with their caps.
     * @param borrowerOfferId The stored borrower basket offer.
     * @param matcher         The account paid the matcher's share.
     * @param slot            The slot, recorded as the loan's source reference.
     * @return loanId         The loan opened.
     */
    function fillBasketSlot(
        LibVaipakam.Offer memory L,
        LibVaipakam.BasketLeg[] memory lenderLegs,
        uint256 borrowerOfferId,
        address matcher,
        uint8 slot
    ) external returns (uint256 loanId) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        loanId = LibBasketMatch.matchSlot(L, lenderLegs, borrowerOfferId, matcher, slot);
    }
}
