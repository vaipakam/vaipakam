// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IRateSourceReader
 * @author Vaipakam Developer Team
 * @notice A small fixed contract that reads one kind of outside lending
 *         market's BORROWING INDEX for an asset, for the rate reference
 *         (#3337 part 1, `RateReferenceDesign.md` section 3). The index is
 *         the factor by which a debt opened at the market's start has grown:
 *         its growth over a stretch of time is what a borrower there was
 *         really charged over that time.
 * @dev    A reader has no owner, no settings and no memory, and it returns no
 *         rate: the rate reference alone turns two readings of an index into
 *         a rate, so no two readers can work it out differently. The scale is
 *         the market's own, since only the ratio of two readings is used. A
 *         read the market cannot answer returns `ok = false` rather than
 *         reverting where the reader can tell; the rate reference also treats
 *         a revert as a failed read.
 */
interface IRateSourceReader {
    /// @notice The market's borrowing index for `asset` as of now, with the
    ///         interest since the market's last booking in it.
    /// @param asset         The lending asset the index is for.
    /// @param market        The market contract the binding names.
    /// @param marketAssetId The market's own identifier for the asset, where
    ///                      the market needs one beside the asset's address
    ///                      (zero where it does not).
    /// @return ok    False when the market gave no usable answer.
    /// @return index The index, in the market's own scale.
    function readIndex(address asset, address market, bytes32 marketAssetId)
        external
        view
        returns (bool ok, uint256 index);

    /// @notice Whether a second, separate getter of the market bears `index`
    ///         out as its borrowing index as of now, so a market whose
    ///         answers mean something else is refused and not followed.
    /// @param index What {readIndex} answered in the same moment.
    function confirmsIndex(address asset, address market, bytes32 marketAssetId, uint256 index)
        external
        view
        returns (bool);
}
