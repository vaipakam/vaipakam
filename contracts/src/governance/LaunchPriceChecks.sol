// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLaunchReadiness} from "./LibLaunchReadiness.sol";

/**
 * @title LaunchPriceChecks
 * @notice Reads the price and route launch requirements (the price feed, the
 *         swap route, the WETH quote route, the feed registry, the
 *         confidence read reach, the sequencer uptime feed and the access
 *         levels) for {LaunchGate} (#4451).
 *
 * @dev The second companion, on the seam {LaunchCrossChainChecks} set
 *      (#2975): the whole list in one contract exceeds EIP-170. The gate
 *      creates it in its own constructor, so its creation code is part of the
 *      gate's: the gate's deterministic address still commits to the exact
 *      code of all three, and a reviewer reads this contract's address from
 *      {LaunchGate.priceChecks}.
 *
 *      Stateless, ownerless and view-only: it reads the chain and returns the
 *      seven {LibLaunchReadiness.Check} entries {LibLaunchReadiness.priceChecks}
 *      builds, nothing else.
 */
contract LaunchPriceChecks {
    /// @notice The price and route rows, in the order
    ///         {LibLaunchReadiness.compose} places them, read off the live
    ///         chain against `declared`.
    function checks(address diamond, LibLaunchReadiness.Declared calldata declared)
        external
        view
        returns (LibLaunchReadiness.Check[7] memory)
    {
        return LibLaunchReadiness.priceChecks(diamond, declared);
    }
}
