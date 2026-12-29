// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibDueBy} from "./LibDueBy.sol";
import {LibPriceRead} from "./LibPriceRead.sol";
import {CadenceAdmissionFacet} from "../facets/CadenceAdmissionFacet.sol";

/**
 * @title  LibBasketCadence
 * @author Vaipakam Developer Team
 * @notice Whether a basket loan may carry its periodic-interest cadence: the
 *         one cadence rule, asked for the lending asset with each leg. The
 *         basket opening reverts with what this returns; the basket accept,
 *         match and slot previews report it. One loop, so a preview cannot
 *         miss a leg the opening asks about.
 */
library LibBasketCadence {
    /// @notice The first leg's refusal, ABI-encoded exactly as the cadence
    ///         rule raises it, or empty when every leg admits the cadence.
    /// @dev    Reverts by name when a read inside ran short of gas, which is
    ///         never reported as a refusal.
    /// @param  terms The loan's figures; the two collateral fields are set
    ///               here, leg by leg.
    /// @param  legs  The loan's legs.
    function refusal(LibCarried.CadenceTerms memory terms, LibVaipakam.BasketLeg[] memory legs)
        internal
        view
        returns (bytes memory)
    {
        terms.collateralAssetType = LibVaipakam.AssetType.ERC20;
        for (uint256 i; i < legs.length; ++i) {
            terms.collateralAsset = legs[i].asset;
            (bool ok, bytes memory reason) = LibPriceRead.trySelfRead(
                abi.encodeCall(CadenceAdmissionFacet.requireOriginationCadenceAdmitted, (terms))
            );
            if (!ok) return reason;
        }
        return "";
    }

    /// @notice The figures of the loan a fill of `offer` for `principal` would
    ///         open now. A due-by request takes the whole days left to its
    ///         date; where none are left the accept refuses before this rule
    ///         is asked, and the stored term stands in.
    function termsOf(LibVaipakam.Offer memory offer, uint256 principal)
        internal
        view
        returns (LibCarried.CadenceTerms memory terms)
    {
        LibDueBy.tryResolve(offer);
        terms.lendingAsset = offer.lendingAsset;
        terms.assetType = offer.assetType;
        terms.durationDays = offer.durationDays;
        terms.cadence = offer.periodicInterestCadence;
        terms.principal = principal;
    }
}
