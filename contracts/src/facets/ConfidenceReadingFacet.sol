// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPoolRange} from "../libraries/LibPoolRange.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IConfidencePoolReader} from "../interfaces/IConfidencePoolReader.sol";

/**
 * @title ConfidenceReadingFacet
 * @author Vaipakam Developer Team
 * @notice #4083 — one pool's part in a reading of an asset's tier
 *         (PRC-544, PRC-552, PRC-553), read from the pool's liquidity levels
 *         ({LibPoolRange}). Diamond-only: `OracleFacet.readConfidenceTier`
 *         self-calls it for each pool, and `ConfidenceTierFacet.recordReading`
 *         records what the reading returns.
 * @dev    Split off `ConfidenceTierFacet` when the walk bound took it over
 *         EIP-170 (#4083 walk-bound ruling). It reads only and writes
 *         nothing. Refreshed together with `OracleFacet` (the caller) and
 *         `ConfidenceTierFacet` (the recorder): a reading with no host
 *         reverts `FunctionDoesNotExist`, a hard revert, never a reading
 *         taken another way.
 */
contract ConfidenceReadingFacet is IConfidencePoolReader {
    /// @inheritdoc IConfidencePoolReader
    /// @dev The E reading (#4083): the level at the average tick is rebuilt
    ///      from the present one ({LibPoolRange.levelAtMean}) under the
    ///      admission band; then each stretch toward the sale, out to twice
    ///      the range a sale within the slippage bound can move the price
    ///      ({LibPoolRange.saleRangeTicks}: no tested size that passes
    ///      reaches further), is credited the lower of its level and the average.
    ///      Hosted here, not in `OracleFacet` or `ConfidenceTierFacet`, for
    ///      EIP-170 room; one entry for every caller of a reading.
    function readPool(
        address pool,
        uint24 fee,
        bool assetIsToken0,
        int24[2] calldata ticks,
        uint256[2] calldata liquidity,
        uint256[4] calldata amountsIn
    ) external view returns (uint256 mark, uint256[4] memory impacts) {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        for (uint256 i; i < 4; ++i) impacts[i] = type(uint256).max;
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(ticks[1]);
        mark = LibPoolRange.assetDepth(liquidity[1], sqrtMean, assetIsToken0) << LibPoolRange.DEPTH_SHIFT;
        int24 spacing = LibPoolRange.spacingOf(pool);
        uint8 poolLayout = LibPoolRange.LAYOUT_UNISWAP_V3;
        uint256 limit = LibVaipakam.cfgLiquiditySlippageBps();
        uint256 band = LibVaipakam.cfgTwapConsistencyBps();
        uint256 range = LibPoolRange.saleRangeTicks(limit);
        // One bound per pool, counted in reads and sized to the pool's whole
        // reach, shared by both walks (#4083 walk-bound ruling).
        LibPoolRange.Reads memory r = LibPoolRange.reads(LibPoolRange.readBound(spacing, band, range));
        (bool ok, bool budget, uint256 level) =
            LibPoolRange.levelAtMean(pool, poolLayout, spacing, ticks[0], liquidity[0], ticks[1], band, r);
        if (!ok && !budget) return (mark | LibPoolRange.NOTE_UNREAD, impacts);
        // A walk stopped at the bound before the average tick credits
        // nothing, and each size is still decided on its own (PRC-553): the
        // capped figure fails a size the whole range could not carry at the
        // average liquidity, and every other size is undecided.
        LibPoolRange.Path memory p = budget
            ? LibPoolRange.stoppedPath(ticks[1], liquidity[1], assetIsToken0, range)
            : LibPoolRange.salePath(pool, poolLayout, spacing, ticks[1], level, liquidity[1], assetIsToken0, range, r);
        uint256 undecided;
        // The passing and live bits, at their places in the mark.
        uint256 bits;
        for (uint256 i; i < 4; ++i) {
            if (amountsIn[i] == 0) continue;
            // The figure credited no more than the average depth: it can
            // clear a step (PRC-544).
            (bool passed, uint256 imp) =
                LibPoolRange.saleImpactBps(p, sqrtMean, amountsIn[i], fee, assetIsToken0, false);
            if (passed) {
                impacts[i] = imp;
                if (imp <= limit) bits |= uint256(1) << (LibPoolRange.CAPPED_PASS_SHIFT + i);
            } else if (p.budget && imp <= limit) {
                // Not absorbed before a budget stop, and the least impact the
                // whole sale can have is within the bound: undecided, never
                // read as failing.
                undecided |= uint256(1) << i;
            }
            // Otherwise the size is shown to fail here: its least impact is
            // past the bound, the walk reached the furthest a passing sale
            // can move the price, or the pool's own records ended the walk.
            //
            // The figure credited the liquidity as it stands can fail a step,
            // and only the keeper's readings use it (PRC-545). No stretch is
            // credited less here, so a size the capped figure passes passes
            // here too.
            (passed, imp) = LibPoolRange.saleImpactBps(p, sqrtMean, amountsIn[i], fee, assetIsToken0, true);
            if (passed) {
                if (imp <= limit) bits |= uint256(1) << (LibPoolRange.LIVE_PASS_SHIFT + i);
            } else if (p.budget && imp <= limit) {
                bits |= uint256(1) << (LibPoolRange.LIVE_UNDECIDED_SHIFT + i);
            }
        }
        mark |= p.stopped ? LibPoolRange.NOTE_STOPPED : LibPoolRange.NOTE_COUNTED;
        mark |= (undecided << LibPoolRange.UNDECIDED_SHIFT) | bits;
    }
}
