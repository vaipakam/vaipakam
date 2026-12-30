// src/libraries/LibSlotSale.sol
// SPDX-License-Identifier: BUSL-1.1
// Try-out of the wave checks; never merged into main.
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibSlotSale
 * @author Vaipakam Developer Team
 * @notice #3667 Part B — the one price rule for selling a lender position to
 *         an Auto-lend slot that buys existing loans
 *         (SecondaryDebtMarketDesign §5). The sale, its preview and every
 *         read that states the price compute it here, so a quote and its
 *         fill agree to the unit.
 * @dev    The price is never above par. A loan whose rate is at or above the
 *         slot's minimum sells at par; a loan below it sells at par less the
 *         interest the slot would miss over the interest term left, rounded
 *         up for the buyer, so the slot's return to the due date at that
 *         price is at least its minimum. That is the direct sale's rate
 *         shortfall, stated as a price.
 */
library LibSlotSale {
    /// @notice The price a slot with minimum rate `floorBps` pays for a loan
    ///         of `principal` outstanding at `loanRateBps`, with
    ///         `remainingSecs` of interest term left. Zero when the shortfall
    ///         reaches the whole principal.
    function price(uint256 principal, uint256 loanRateBps, uint256 floorBps, uint256 remainingSecs)
        internal
        pure
        returns (uint256)
    {
        if (loanRateBps >= floorBps) return principal;
        uint256 denom = LibVaipakam.SECONDS_PER_YEAR * LibVaipakam.BASIS_POINTS;
        uint256 missed = (principal * (floorBps - loanRateBps) * remainingSecs + denom - 1) / denom;
        return missed >= principal ? 0 : principal - missed;
    }

    /// @notice The least amount `floorBps` of `principal` allows, rounded up
    ///         for the seller.
    function floorAmount(uint256 principal, uint256 floorBps) internal pure returns (uint256) {
        return (principal * floorBps + LibVaipakam.BASIS_POINTS - 1) / LibVaipakam.BASIS_POINTS;
    }
}
