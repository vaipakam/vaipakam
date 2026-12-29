// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/// @title IConfidencePoolReader — the pools' part in a reading of a tier,
///        which `OracleFacet` asks of `ConfidenceReadingFacet` through the
///        Diamond (#4083).
interface IConfidencePoolReader {
    /// @notice Read the pools the tier search found for `asset` (PRC-544,
    ///         PRC-552, PRC-553, total-bound ruling). Diamond-only.
    /// @param  slots The pools found, packed from index 0; the rest zero.
    /// @param  marks Four words per slot, then four: for slot `i`,
    ///               `marks[4i]` = fee (bits 0..23) | asset is token0
    ///               (bit 24) | present tick (bits 32..55) | average tick
    ///               (bits 56..79); `marks[4i+1]` = present liquidity << 128
    ///               | average liquidity; `marks[4i+2]` = the quote asset's
    ///               balance in the pool; `marks[4i+3]` = that balance's
    ///               worth at the guard price. Then the four tested amounts
    ///               in the asset's base units (zero = not tested) at
    ///               `marks[4 * slots.length ..]`.
    /// @return tier       The figure credited no more than the average
    ///                    depth: every step up to it is shown to clear, for
    ///                    a sale and for a purchase of its size alike.
    /// @return tierAtMost That figure with every undecided size passing.
    /// @return liveTier   The figure credited the liquidity as it stands,
    ///                    undecided sizes passing.
    /// @return pools      The pools that counted.
    /// @return stopped    Of those, the pools whose walk stopped at a bound
    ///                    or that the total bound did not reach.
    /// @return unread     The immaterial pools that could not be read at
    ///                    their average.
    /// @return lead       The pool that cleared the highest size in the
    ///                    capped figure (ties: the lower address; zero =
    ///                    none), for a sale of the asset.
    /// @return purchaseLead The same for a purchase of the asset (row 60b).
    function readPools(address asset, address[] calldata slots, uint256[] calldata marks)
        external
        view
        returns (
            uint8 tier,
            uint8 tierAtMost,
            uint8 liveTier,
            address[] memory pools,
            address[] memory stopped,
            address[] memory unread,
            address lead,
            address purchaseLead
        );
}
