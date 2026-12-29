// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibUserLoans
 * @author Vaipakam Developer Team
 * @notice The one writer of a wallet's loan list (`userLoanIds`). A loan is
 *         listed once for every wallet that ever stood on one of its sides,
 *         and the membership flag beside the list says whether it already is.
 * @dev    The cost of an addition doesn't depend on how long the list is. A
 *         wallet's list can be made as long as anybody likes, by opening loans
 *         or by handing positions to it, so no step may walk it: a liquidation
 *         or a default that adds the position's holder must cost the same for
 *         every holder. Only off-chain reads page through it.
 */
library LibUserLoans {
    /// @notice List `loanId` for `user`, unless it is listed already.
    function add(LibVaipakam.Storage storage s, address user, uint256 loanId) internal {
        mapping(uint256 => bool) storage listed = s.userLoanIndexed[user];
        if (listed[loanId]) return;
        listed[loanId] = true;
        s.userLoanIds[user].push(loanId);
    }
}
