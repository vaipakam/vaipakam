// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {CollateralLienFacet} from "../facets/CollateralLienFacet.sol";
import {LibRevert} from "./LibRevert.sol";

/**
 * @title  LibLoanLien
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 — the calls that keep the vault's record of a loan's
 *         collateral lien with its loan. The code is on `CollateralLienFacet`,
 *         once; every step that needs it self-calls it from here.
 */
library LibLoanLien {
    /// @notice The principal of `loanId`, or its lender position token,
    ///         changed: tell the vault that holds its collateral lien. Called
    ///         by the one writer of each (`LibInterestLedger`,
    ///         `LibLoan.migrateLenderPosition`), never by a route.
    function follow(uint256 loanId) internal {
        _host(abi.encodeCall(CollateralLienFacet.followLoan, (loanId)));
    }

    /// @notice Move the collateral lien of `loanId`, whole, to `newUser`'s
    ///         vault, ahead of the collateral.
    function moveTo(uint256 loanId, address newUser) internal {
        _host(abi.encodeCall(CollateralLienFacet.moveCollateralLien, (loanId, newUser)));
    }

    function _host(bytes memory data) private {
        (bool ok, bytes memory ret) = address(this).call(data);
        LibRevert.bubbleOnFailureTyped(ok, ret, bytes4(0));
    }
}
