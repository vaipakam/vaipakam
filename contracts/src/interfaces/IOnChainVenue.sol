// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title IOnChainVenue
 * @author Vaipakam Developer Team
 * @notice Stated by a swap adapter that can sell with chain data alone, so a
 *         sale still runs when every outside quote service is down. An adapter
 *         that needs such a service does not answer it; the launch check
 *         counts no answer as "needs one".
 */
interface IOnChainVenue {
    /// @notice Always true: no outside quote is needed to sell here.
    function sellsWithoutOutsideQuote() external view returns (bool);
}
