// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @title IConfidenceTierCap — the one read of an asset's confidence cap
///        (#4083), hosted by `ConfidenceTierFacet` and called by
///        `OracleFacet` through the Diamond.
interface IConfidenceTierCap {
    /// @notice `asset`'s confidence tier as it reads now, with any keeper
    ///         hold and governance lowering applied (0..3).
    function confidenceCap(address asset) external view returns (uint8);
}
