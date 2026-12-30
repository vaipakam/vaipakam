// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibReentrancyGuard} from "./LibReentrancyGuard.sol";

/**
 * @title  LibListingFill
 * @author Vaipakam Developer Team
 * @notice The one rule for a marketplace fill's callback into the Diamond: a
 *         fill a buyer starts takes the Diamond's guard for itself, and the
 *         only fill admitted inside a guarded action is the one the Diamond's
 *         own match is making, for the one loan it named ({begin}).
 * @dev    The mark is transient and is cleared as soon as the marketplace
 *         returns. A fill of a listing posted on an offer names no loan (0)
 *         and is never the Diamond's own, so it always takes the guard.
 */
library LibListingFill {
    /// @dev keccak256("vaipakam.transient.ListingFill.ownLoan")
    bytes32 private constant SLOT = 0x443ea23765b5eb2fb169ffe7d62e6bd8c3b6115bdb34ade6ba84c39bafc106c9;

    /// @notice The Diamond is about to fill `loanId`'s own listing.
    function begin(uint256 loanId) internal {
        bytes32 slot = SLOT;
        assembly ("memory-safe") {
            tstore(slot, loanId)
        }
    }

    /// @notice The marketplace has returned.
    function end() internal {
        begin(0);
    }

    /// @notice Open a fill callback for `loanId` (0 = an offer's listing).
    ///         Returns whether this callback took the guard, for {exit}.
    function enter(uint256 loanId) internal returns (bool took) {
        bytes32 slot = SLOT;
        uint256 own;
        assembly ("memory-safe") {
            own := tload(slot)
        }
        if (loanId != 0 && own == loanId && LibReentrancyGuard.entered()) return false;
        LibReentrancyGuard._enter(); // refuses inside any other guarded action
        return true;
    }

    /// @notice Close the callback {enter} opened.
    function exit(bool took) internal {
        if (took) LibReentrancyGuard._exit();
    }
}
