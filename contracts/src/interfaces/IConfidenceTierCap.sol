// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @title IConfidenceTierCap — the reads `OracleFacet` asks of
///        `ConfidenceTierFacet` through the Diamond (#4083).
interface IConfidenceTierCap {
    /// @notice `asset`'s confidence tier as it reads now, with any keeper
    ///         hold and governance lowering applied (0..3).
    function confidenceCap(address asset) external view returns (uint8);

    /// @notice One pool's part in a reading of a tier (PRC-544, PRC-552),
    ///         read from the pool's liquidity levels ({LibPoolRange}).
    ///         Diamond-only.
    /// @param  ticks     The pool's present tick, then its average tick over
    ///                   the reading window.
    /// @param  liquidity The pool's present `liquidity()`, then its average
    ///                   liquidity over the window.
    /// @param  amountsIn The asset amounts the reading tests, in base units
    ///                   (zero = not tested).
    /// @return mark      The pool's asset-side depth at its average
    ///                   liquidity and price, shifted left 8 bits, over a
    ///                   low byte holding one of `LibPoolRange.NOTE_*` in its
    ///                   low four bits and the sizes a budget left undecided
    ///                   above them (`LibPoolRange.UNDECIDED_SHIFT`).
    /// @return impacts   Each tested amount's price impact in basis points,
    ///                   or `type(uint256).max` where the credited levels
    ///                   cannot absorb it or the size is undecided.
    function readPool(
        address pool,
        uint24 fee,
        bool assetIsToken0,
        int24[2] calldata ticks,
        uint256[2] calldata liquidity,
        uint256[4] calldata amountsIn
    ) external view returns (uint256 mark, uint256[4] memory impacts);
}
