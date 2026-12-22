// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/// @title IConfidenceTierCap — the cap `OracleFacet` asks of
///        `ConfidenceTierFacet` through the Diamond (#4083).
interface IConfidenceTierCap {
    /// @notice `asset`'s confidence tier as it reads now, with any keeper
    ///         hold and governance lowering applied (0..3).
    function confidenceCap(address asset) external view returns (uint8);
}
