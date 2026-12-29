// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibLoanConsent
 * @author Vaipakam Developer Team
 * @notice #4192 — one side's agreement to new terms for an open loan, and when
 *         it ends. One record per side, on the chain: both sides do the same
 *         thing, and the second agreement to the same terms makes the change.
 *
 *         An agreement ends by itself when its time is over, when either
 *         position token moves, when value leaves the loan or its collateral,
 *         when the terms change, when its account is locked or replaced, and
 *         when the loan ends. Nothing revives it: it compares against counts
 *         that only rise.
 * @dev    The terms change and every payment out of the loan raise the two
 *         tokens' state numbers (#3710), and {loanMark} names the principal,
 *         so a record needs no writer in any other step to end with them.
 */
library LibLoanConsent {
    /// @notice The longest an agreement may stand.
    uint256 internal constant MAX_STANDING = 14 days;

    /// @notice Where an agreement stands.
    enum Standing {
        None, // no agreement recorded
        Waiting, // recorded, and counts once its account's delay is over
        Counts, // counts now
        Ended // recorded, and can never count again
    }

    /// @notice The loan's principal, and the state number and the number of
    ///         moves of both position tokens, hashed: an agreement names the
    ///         loan as it stood.
    /// @dev    The principal is named on its own: a part repayment that is
    ///         paid in full lowers it without a value-out on either token.
    function loanMark(LibVaipakam.Loan storage loan) internal view returns (bytes32) {
        (uint256 borrowerState,,) = LibPositionNFT.stateOf(loan.borrowerTokenId);
        (uint256 lenderState,,) = LibPositionNFT.stateOf(loan.lenderTokenId);
        return keccak256(
            abi.encode(
                loan.principal,
                loan.borrowerTokenId,
                borrowerState,
                LibPositionNFT.transferCountOf(loan.borrowerTokenId),
                loan.lenderTokenId,
                lenderState,
                LibPositionNFT.transferCountOf(loan.lenderTokenId)
            )
        );
    }

    /// @notice One number for "has `account` been locked or replaced since":
    ///         a lock of either kind and a replacement raise it, and it never
    ///         falls.
    function accountMark(address account) internal view returns (bytes32) {
        return keccak256(
            abi.encode(LibProtectedAccount.manager(account), LibProtectedAccount.lockGeneration(account))
        );
    }

    /// @notice Where the agreement `c` for `loan` stands now, for the holder
    ///         `holder` of its side.
    function standing(
        LibVaipakam.LoanConsent storage c,
        LibVaipakam.Loan storage loan,
        address holder
    ) internal view returns (Standing) {
        uint64 until = c.until;
        if (until == 0) return Standing.None;
        if (
            block.timestamp > until || loan.status != LibVaipakam.LoanStatus.Active
                || c.loanMark != loanMark(loan) || c.accountMark != accountMark(holder)
        ) return Standing.Ended;
        return block.timestamp < c.countsFrom ? Standing.Waiting : Standing.Counts;
    }
}
