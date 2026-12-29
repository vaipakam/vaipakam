// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

import {ITreasuryFeeHost} from "./ITreasuryFeeHost.sol";

/// @title  ITreasuryParkHost
/// @notice #3669 — the treasury entry of `TreasuryParkFacet` that
///         `LibFacet.treasuryShareOrPark` self-calls, declared apart so the
///         library needs no import of the facet.
interface ITreasuryParkHost {
    function treasuryShareOrPark(
        uint8 source,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount,
        ITreasuryFeeHost.FeeBasis calldata basis
    )
        external
        returns (uint256 accrued, bool parked);
}
