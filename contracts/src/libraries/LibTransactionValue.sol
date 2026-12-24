// src/libraries/LibTransactionValue.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibCompliance} from "./LibCompliance.sol";
import {BasketLoanFacet} from "../facets/BasketLoanFacet.sol";

/**
 * @title  LibTransactionValue
 * @author Vaipakam Developer Team
 * @notice The KYC transaction value of a loan opening from an offer, the one
 *         rule the accept applies and every reader of it asks (#627, #3044).
 *         Moved out of `OfferAcceptFacet` (#4734) so the accept keeps the
 *         rule inline and its public view lives on `OfferAcceptTermsFacet`
 *         (EIP-170 room), with one copy of the rule's text.
 */
library LibTransactionValue {
    /// @dev The value of a loan opening from `offer` at `lendingAmount`: the
    ///      rule {LibCompliance.offerValueNumeraire}. For an ERC-20 loan, the
    ///      liquid principal; for an NFT rental, the whole term's rent
    ///      (`lendingAmount`, the daily rate, times the duration) in the
    ///      prepay asset; plus the liquid collateral in both cases. 1e18-scaled
    ///      through `NumeraireValueFacet` (#2419), an illiquid leg worth 0.
    ///      `lendingAmount` is the actual loan principal (role-aware for a
    ///      direct accept, the matched amount under a match), never the raw
    ///      `offer.amount`. A basket fill values the principal plus every
    ///      staged leg through the basket host (only during a basket accept).
    ///      For a lender-sale vehicle offer (no collateral of its own) the
    ///      live loan's collateral is used, so KYC is not undercounted.
    function ofOffer(LibVaipakam.Offer memory offer, uint256 lendingAmount) internal view returns (uint256) {
        if (LibLoanCollateral.isBasketMem(offer)) {
            return BasketLoanFacet(address(this)).basketTransactionValue(offer.id, lendingAmount);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 effectiveCollateral = LibLoanCollateral.amountMem(offer);
        uint256 linkedLoanId = offer.id == 0 ? 0 : s.saleOfferToLoanId[offer.id];
        if (linkedLoanId != 0 && effectiveCollateral == 0) {
            effectiveCollateral = LibLoanCollateral.amount(s.loans[linkedLoanId]);
        }
        return LibCompliance.offerValueNumeraire(
            address(this),
            offer.assetType,
            offer.lendingAsset,
            offer.prepayAsset,
            lendingAmount,
            offer.durationDays,
            LibLoanCollateral.assetMem(offer),
            effectiveCollateral
        );
    }
}
