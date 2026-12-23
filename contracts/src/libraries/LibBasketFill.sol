// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibBasketAcceptTerms} from "./LibBasketAcceptTerms.sol";
import {LibBasketStage} from "./LibBasketStage.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibPriceCache} from "./LibPriceCache.sol";
import {OfferAcceptFacet} from "../facets/OfferAcceptFacet.sol";
import {OfferAcceptTermsFacet} from "../facets/OfferAcceptTermsFacet.sol";

/**
 * @title  LibBasketFill
 * @author Vaipakam Developer Team
 * @notice The one way a stored basket offer is filled by acceptance (#4537),
 *         shared by the basket accept ({BasketAcceptFacet}) and the signed
 *         basket fill ({BasketSignedOfferFacet}).
 * @dev    Three steps, then the ordinary accept:
 *         1. the acceptor's EIP-712 basket acceptance is verified and bound
 *            ({OfferAcceptTermsFacet.verifyAndBindBasketAccept}) against the
 *            offer under `offerKey`;
 *         2. exactly the signed legs are staged for this fill
 *            ({LibBasketStage});
 *         3. one price per asset is warmed for the whole accept.
 *         The fill then runs {OfferAcceptFacet.acceptStoredInternal}, whose
 *         collateral steps read the stage. A stage left over afterwards
 *         refuses the whole fill.
 */
library LibBasketFill {
    /**
     * @notice Fill basket offer `offerId` with the legs in `basket`, accepted
     *         by `acceptor`.
     * @param offerId   The stored basket offer.
     * @param offerKey  The key the acceptance names: keccak256(abi.encode(
     *                  offerId)) for a posted offer, the order hash for a
     *                  signed basket order.
     * @param basket    The acceptor's signed basket acceptance.
     * @param signature ECDSA / ERC-1271 signature over `basket`.
     * @param acceptor  The caller (the funds-mover).
     * @return loanId   The loan opened.
     */
    function fill(
        uint256 offerId,
        bytes32 offerKey,
        LibBasketAcceptTerms.BasketAcceptTerms calldata basket,
        bytes calldata signature,
        address acceptor
    ) internal returns (uint256 loanId) {
        OfferAcceptTermsFacet(address(this)).verifyAndBindBasketAccept(offerId, offerKey, basket, signature, acceptor);
        LibBasketStage.stage(offerId, LibBasketAcceptTerms.toLegs(basket.legs));

        LibPriceCache.warm(LibVaipakam.storageSlot().offers[offerId].lendingAsset);
        for (uint256 i; i < basket.legs.length; ++i) {
            LibPriceCache.warm(basket.legs[i].asset);
        }

        loanId = OfferAcceptFacet(address(this)).acceptStoredInternal(
            offerId,
            basket.terms.riskAndTermsConsent,
            LibCarried.acceptedBy(acceptor, basket.terms.minLiquidationLtvBps, basket.terms.maxLiqDiscountBps)
        );
        // The opening host took the stage; one left over would mean the loan
        // opened without reading the signed legs.
        if (LibBasketStage.isStaged(offerId)) revert LibBasketStage.BasketStageMismatch(offerId);
    }
}
