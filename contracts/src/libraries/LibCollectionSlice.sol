// src/libraries/LibCollectionSlice.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFacet} from "./LibFacet.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibAcceptTerms} from "./LibAcceptTerms.sol";
import {OfferAcceptFacet} from "../facets/OfferAcceptFacet.sol";

/**
 * @title  LibCollectionSlice
 * @author Vaipakam Developer Team
 * @notice The one way a collection offer's one-token lender slice is
 *         accepted (#3328): through the ordinary accept, as the caller, so
 *         every origination check applies to the slice. Shared by the stored
 *         collection fill (`CollectionOfferFacet.fillCollectionOffer`) and
 *         the signed one (`SignedCollectionOfferFacet.fillSignedCollectionOffer`,
 *         split off for EIP-170 room in #4734).
 */
library LibCollectionSlice {
    /// @dev Route `slice` through `OfferAcceptFacet.acceptStoredInternal`,
    ///      with the caller as the taker (carried to the accept, #3851).
    function acceptThroughStoredAccept(uint256 slice, LibAcceptTerms.AcceptTerms calldata terms)
        internal
        returns (uint256 loanId)
    {
        bytes memory res = LibFacet.crossFacetCallReturn(
            abi.encodeWithSelector(
                OfferAcceptFacet.acceptStoredInternal.selector,
                slice, // #3851 — the slice, read once by the accept
                terms.riskAndTermsConsent,
                LibCarried.acceptedBy(msg.sender, terms.minLiquidationLtvBps, terms.maxLiqDiscountBps)
            ),
            bytes4(0)
        );
        loanId = abi.decode(res, (uint256));
    }
}
