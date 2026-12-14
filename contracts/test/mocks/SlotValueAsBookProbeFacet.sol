// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibPriceCache} from "../../src/libraries/LibPriceCache.sol";
import {LibIntentFill} from "../../src/libraries/LibIntentFill.sol";
import {OfferMatchFacet} from "../../src/facets/OfferMatchFacet.sol";

/**
 * @title  SlotValueAsBookProbeFacet
 * @notice Test-only facet (#3851 stage 2). Builds an Auto-lend slot's
 *         lender side as a value, exactly as the slot fill does, and hands
 *         it to the match core under a source kind other than the slot. No
 *         production entry can do this (every builder of a lender value names
 *         the slot), so the probe is the only way to reach the core's refusal
 *         of a built lender side under another source kind.
 */
contract SlotValueAsBookProbeFacet {
    /// @notice The slot fill's lender value against a stored borrower offer,
    ///         sent to the match core as a book match.
    function matchSlotValueAsBook(
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 counterpartyOfferId,
        uint256 fillAmount
    ) external returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibPriceCache.warmPair(lendingAsset, collateralAsset);
        LibVaipakam.LenderIntent memory intent = s.lenderIntent[lender][lendingAsset][collateralAsset][slot];
        LibVaipakam.Offer storage cp = s.offers[counterpartyOfferId];
        LibVaipakam.Offer memory lenderSide = LibIntentFill.slotLenderValue(
            lender, lendingAsset, collateralAsset, slot, fillAmount, cp.collateralAmount,
            intent.minRateBps, cp.durationDays, cp.useFullTermInterest, cp.allowsPartialRepay
        );
        LibVaipakam.Offer memory borrowerSide;
        borrowerSide.id = counterpartyOfferId;
        return OfferMatchFacet(address(this)).matchCoreValues(
            lenderSide, borrowerSide, 0, address(0), LibVaipakam.LoanSource.BookMatch, bytes32(counterpartyOfferId)
        );
    }
}
