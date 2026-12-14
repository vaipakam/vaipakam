// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @title IConfidencePoolReader — one pool's part in a reading of a tier,
///        which `OracleFacet` asks of `ConfidenceReadingFacet` through the
///        Diamond (#4083).
interface IConfidencePoolReader {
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
    ///                   liquidity and price, shifted left
    ///                   `LibPoolRange.DEPTH_SHIFT` bits, over the note and
    ///                   the three masks of the tested sizes (see
    ///                   `LibPoolRange.NOTE_*`): undecided in the capped
    ///                   figure, passing in the live figure, undecided in the
    ///                   live figure.
    /// @return impacts   Each tested amount's price impact in basis points in
    ///                   the figure credited no more than the average depth,
    ///                   or `type(uint256).max` where it cannot absorb the
    ///                   amount or the size is undecided.
    function readPool(
        address pool,
        uint24 fee,
        bool assetIsToken0,
        int24[2] calldata ticks,
        uint256[2] calldata liquidity,
        uint256[4] calldata amountsIn
    ) external view returns (uint256 mark, uint256[4] memory impacts);
}
