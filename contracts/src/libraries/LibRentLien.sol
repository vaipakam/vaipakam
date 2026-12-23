// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFacet} from "./LibFacet.sol";

/// @dev The rent lien's host, for the self-call encoding.
interface IRentLienHost {
    function setRentLien(uint256 loanId, uint256 amount) external;
}

/**
 * @title  LibRentLien
 * @notice The one route to an NFT rental's lien on its prepaid rent and
 *         buffer. The renter pays the whole term and a buffer up front into
 *         their own vault; the lien keeps that money for the rental until it
 *         is paid as rent, forfeited, or returned to the borrower position's
 *         holder.
 *
 *         Set where the rental opens (`LoanFacet`) and where it passes to a
 *         new renter (`PrecloseFacet`'s handover); lowered to what remains,
 *         before the money leaves, by the daily deduction, a part repayment,
 *         the handover's catch-up rent, a full repayment and an early close
 *         (to the refund). A default and the borrower's claim release it with
 *         the loan's collateral lien (`CollateralLienFacet.releaseCollateralLien`),
 *         which every end of a loan passes.
 * @dev    Hosted, so the facets carry one self-call and not the lien code.
 */
library LibRentLien {
    /// @notice Set rental `loanId`'s lien to exactly `amount`.
    function set(uint256 loanId, uint256 amount) internal {
        LibFacet.crossFacetCall(abi.encodeCall(IRentLienHost.setRentLien, (loanId, amount)), bytes4(0));
    }
}
