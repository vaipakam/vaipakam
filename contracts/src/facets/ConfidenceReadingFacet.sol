// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPoolRange} from "../libraries/LibPoolRange.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IConfidencePoolReader} from "../interfaces/IConfidencePoolReader.sol";

/**
 * @title ConfidenceReadingFacet
 * @author Vaipakam Developer Team
 * @notice #4083 — the pools' part in a reading of an asset's tier
 *         (PRC-544, PRC-552, PRC-553): each pool read from its liquidity
 *         levels ({LibPoolRange}) in the chain's own order under one total
 *         read bound, and the tiers the reading shows. Diamond-only:
 *         `OracleFacet.readConfidenceTier` finds the pools and self-calls
 *         it, and `ConfidenceTierFacet.recordReading` records what the
 *         reading returns.
 * @dev    Split off `ConfidenceTierFacet` when the walk bound took it over
 *         EIP-170 (#4083 walk-bound ruling). It reads only and writes
 *         nothing. Refreshed together with `OracleFacet` (the caller) and
 *         `ConfidenceTierFacet` (the recorder): a reading with no host
 *         reverts `FunctionDoesNotExist`, a hard revert, never a reading
 *         taken another way.
 */
contract ConfidenceReadingFacet is IConfidencePoolReader {
    /// @notice A pool deep enough to count (PRC-552) could not be read at
    ///         its own average. Byte-identical to `OracleFacet.ReadingRefused`,
    ///         so its selector is the one `ConfidenceTierFacet.recordReading`
    ///         turns into a refused keeper hour.
    error ReadingRefused(address asset, address pool);

    /// @dev One pool as the search found it, with what is known of it
    ///      before any walk: its depth at its average (PRC-552's
    ///      materiality) and the sizes it fails exactly, with no walk.
    struct Found {
        address pool;
        uint24 fee;
        bool down;
        int24 cur;
        int24 mean;
        uint256 curLiq;
        uint256 avgLiq;
        uint256 balance;
        uint256 worth;
        uint256 depth;
        /// @dev The price at its average tick, worked out once per reading.
        uint160 sqrtMean;
        /// @dev Sizes it fails in both figures: the quote asset it holds is
        ///      less than the least a sale within the slippage bound must be
        ///      paid, and a pool never pays more than it holds.
        uint256 balFail;
        /// @dev Sizes it fails in the figure credited no more than the
        ///      average: its whole probed range at its average liquidity
        ///      could not carry them (the PRC-553 ceiling bound).
        uint256 capFail;
    }

    /// @dev The settings a reading runs under, and the reads it has left.
    struct Run {
        uint256 limit;
        uint256 band;
        uint256 range;
        uint256 left;
        uint256 tested;
    }

    /// @dev What the pools read so far show, per size (bit i = size i).
    struct Tally {
        uint256 capPass;
        uint256 capUnd;
        uint256 livePass;
        uint256 liveUnd;
        /// @dev Sizes some pool the total bound did not reach might decide,
        ///      in each figure: never failed, only undecided (PRC-553).
        uint256 capUnknown;
        uint256 liveUnknown;
        uint256 leadBit;
        address lead;
    }

    /// @inheritdoc IConfidencePoolReader
    /// @dev Total-bound ruling (2026-12-14). Every walk read counts
    ///      against one bound for the whole reading
    ///      ({LibPoolRange.TOTAL_READ_CEILING}), and reaching it never
    ///      reverts and never refuses: each size is decided on what was
    ///      read. A size clears when a pool read clears it; it fails only
    ///      when every pool that counts was read, or fails it exactly with
    ///      no walk, and fails it; otherwise it is undecided. The pools the
    ///      bound did not reach are named among `stopped`.
    ///
    ///      The order is the chain's own, so no caller chooses it (PRC-517):
    ///      first the pool that led the asset's last recorded keeper
    ///      reading, then by the worth of the quote asset each pool holds at
    ///      the guard price, largest first, ties by the lower address.
    ///      Liquidity at one price is cheap to place with a narrow position;
    ///      a quote balance is capital.
    ///
    ///      A pool is walked only for the sizes it holds the quote asset to
    ///      pay for: one holding less than the least a sale within the
    ///      slippage bound must be paid (the walk's own value at the pool's
    ///      average price, less the bound, rounded down) fails that size in
    ///      both figures with no walk. So dust on unused fee tiers, with no
    ///      quote capital behind it, costs a reading no walk at all.
    ///
    ///      Reading gas ruling (2026-12-14): the walk stops once every
    ///      tested size is cleared, so a steady reading walks the pool that
    ///      led the last one and no other. Every pool found still has its
    ///      admission band checked from the one pre-read of its state, so a
    ///      material pool off the band refuses the reading however early the
    ///      sizes were decided (PRC-552). The lead is the pool that clears
    ///      the highest size among those walked.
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
            address lead
        )
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        uint256 n = slots.length;
        uint256[4] memory amounts = [marks[4 * n], marks[4 * n + 1], marks[4 * n + 2], marks[4 * n + 3]];
        Run memory run;
        run.limit = LibVaipakam.cfgLiquiditySlippageBps();
        run.band = LibVaipakam.cfgTwapConsistencyBps();
        run.range = LibPoolRange.saleRangeTicks(run.limit);
        run.left = LibPoolRange.TOTAL_READ_CEILING;
        for (uint256 i; i < 4; ++i) {
            if (amounts[i] != 0) run.tested |= uint256(1) << i;
        }
        (Found[] memory fs, uint256 deepest) = _found(slots, marks, amounts, run);
        uint256[] memory order = _order(fs, LibVaipakam.storageSlot().confidenceTier[asset].leadPool);
        Tally memory t;
        // Each pool's note, plus one (zero = not yet read).
        uint256[] memory notes = new uint256[](fs.length);
        uint256[3] memory count;
        for (uint256 o; o < order.length; ++o) {
            uint256 at = order[o];
            uint256 note = _take(asset, fs[at], amounts, run, t, deepest);
            notes[at] = note + 1;
            ++count[note];
        }
        // A size no pool clears is undecided where a pool not reached might.
        t.capUnd = (t.capUnd | t.capUnknown) & ~t.capPass;
        tier = LibPoolRange.tierOfPassing(t.capPass);
        tierAtMost = LibPoolRange.tierOfPassing(t.capPass | t.capUnd);
        liveTier = LibPoolRange.tierOfPassing(t.livePass | t.liveUnd | t.liveUnknown);
        lead = t.lead;
        pools = new address[](count[0] + count[1]);
        stopped = new address[](count[1]);
        unread = new address[](count[2]);
        delete count;
        for (uint256 i; i < fs.length; ++i) {
            uint256 note = notes[i] - 1;
            if (note == LibPoolRange.NOTE_UNREAD) {
                unread[count[2]++] = fs[i].pool;
                continue;
            }
            pools[count[0]++] = fs[i].pool;
            if (note == LibPoolRange.NOTE_STOPPED) stopped[count[1]++] = fs[i].pool;
        }
    }

    /// @dev The pools found, decoded, each with its depth at its average and
    ///      the sizes it fails exactly; and the deepest depth.
    function _found(
        address[] calldata slots,
        uint256[] calldata marks,
        uint256[4] memory amounts,
        Run memory run
    ) private pure returns (Found[] memory fs, uint256 deepest) {
        uint256 k;
        while (k < slots.length && slots[k] != address(0)) ++k;
        fs = new Found[](k);
        for (uint256 i; i < k; ++i) {
            Found memory f = fs[i];
            uint256 a = marks[4 * i];
            uint256 l = marks[4 * i + 1];
            f.pool = slots[i];
            // forge-lint: disable-next-line(unsafe-typecast)
            f.fee = uint24(a);
            f.down = (a >> 24) & 1 == 1;
            // forge-lint: disable-next-line(unsafe-typecast)
            f.cur = int24(uint24(a >> 32));
            // forge-lint: disable-next-line(unsafe-typecast)
            f.mean = int24(uint24(a >> 56));
            f.curLiq = l >> 128;
            f.avgLiq = uint128(l);
            f.balance = marks[4 * i + 2];
            f.worth = marks[4 * i + 3];
            uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(f.mean);
            f.sqrtMean = sqrtMean;
            f.depth = LibPoolRange.assetDepth(f.avgLiq, sqrtMean, f.down);
            if (f.depth > deepest) deepest = f.depth;
            LibPoolRange.Path memory whole = LibPoolRange.stoppedPath(f.mean, f.avgLiq, f.down, run.range);
            for (uint256 si; si < 4; ++si) {
                if (amounts[si] == 0) continue;
                if (f.balance < LibPoolRange.leastPayment(amounts[si], sqrtMean, f.down, run.limit)) {
                    f.balFail |= uint256(1) << si;
                }
                (bool passed, uint256 imp) =
                    LibPoolRange.saleImpactBps(whole, sqrtMean, amounts[si], f.fee, f.down, false);
                if (!passed && imp > run.limit) f.capFail |= uint256(1) << si;
            }
        }
    }

    /// @dev The order the pools are walked in: `leadPool` first when found,
    ///      then by quote worth, largest first, ties by the lower address.
    function _order(Found[] memory fs, address leadPool) private pure returns (uint256[] memory order) {
        uint256 k = fs.length;
        order = new uint256[](k);
        bool[] memory taken = new bool[](k);
        for (uint256 o; o < k; ++o) {
            uint256 at = type(uint256).max;
            for (uint256 i; i < k; ++i) {
                if (taken[i]) continue;
                if (at == type(uint256).max || _before(fs[i], fs[at], leadPool)) at = i;
            }
            taken[at] = true;
            order[o] = at;
        }
    }

    function _before(Found memory x, Found memory y, address leadPool) private pure returns (bool) {
        if (leadPool != address(0)) {
            if (x.pool == leadPool) return true;
            if (y.pool == leadPool) return false;
        }
        if (x.worth != y.worth) return x.worth > y.worth;
        return x.pool < y.pool;
    }

    /// @dev Read one pool in turn and fold it into the tally; returns its
    ///      note. A pool every tested size of which it fails exactly is not
    ///      walked. One the total bound no longer reaches is named stopped,
    ///      and the sizes it might decide are left undecided. A pool's walk
    ///      ends once its sizes are decided, and the reads it did not need
    ///      stay in the total bound for the pools after it (the reading gas
    ///      ruling, 2026-12-14): a later pool can then decide a size an
    ///      earlier walk, which spent a pool's whole bound, left undecided.
    ///      It decides it only from its own reads (PRC-553). A material
    ///      pool that cannot be read at its average refuses the reading
    ///      (PRC-552); an immaterial one is named and gives nothing.
    function _take(
        address asset,
        Found memory f,
        uint256[4] memory amounts,
        Run memory run,
        Tally memory t,
        uint256 deepest
    ) private view returns (uint256 note) {
        // PRC-552 for every pool, walked or not: one whose price stands
        // outside the admission band cannot be read at its average, so a
        // material one refuses the reading and an immaterial one is named
        // and gives nothing. The pre-read every candidate already had is
        // enough to tell.
        int256 off = int256(f.cur) - int256(f.mean);
        if ((off < 0 ? -off : off) > int256(run.band)) return _unread(asset, f, deepest);
        // Walk only for sizes still open: not yet cleared by a pool read
        // before (the reading gas ruling's stop once decided, 2026-12-14),
        // and not failed here exactly. A size cleared in the capped figure is
        // cleared in the live one too, so once every tested size is cleared
        // no later pool can change the reading, and none is walked.
        uint256 need = run.tested & ~t.capPass & ~f.balFail;
        uint256 mark;
        if (need == 0) {
            return LibPoolRange.NOTE_COUNTED;
        } else if (run.left == 0) {
            t.capUnknown |= need & ~f.capFail;
            t.liveUnknown |= need;
            return LibPoolRange.NOTE_STOPPED;
        }
        uint256 spent;
        (mark, spent) = _readPool(f, amounts, run);
        run.left -= spent;
        note = mark & LibPoolRange.NOTE_MASK;
        if (note == LibPoolRange.NOTE_UNREAD) return _unread(asset, f, deepest);
        // The exact fails stand over what the walk showed.
        uint256 capKeep = ~(f.balFail | f.capFail);
        uint256 capPass = (mark >> LibPoolRange.CAPPED_PASS_SHIFT) & 0x0f & capKeep;
        t.capPass |= capPass;
        t.capUnd |= (mark >> LibPoolRange.UNDECIDED_SHIFT) & 0x0f & capKeep;
        t.livePass |= (mark >> LibPoolRange.LIVE_PASS_SHIFT) & 0x0f & ~f.balFail;
        t.liveUnd |= (mark >> LibPoolRange.LIVE_UNDECIDED_SHIFT) & 0x0f & ~f.balFail;
        // The lead: the pool that clears the highest size (ties: the lower
        // address), as a bit one above the size so zero is none.
        for (uint256 b = 4; b > 0; --b) {
            if (capPass & (uint256(1) << (b - 1)) == 0) continue;
            if (b > t.leadBit || (b == t.leadBit && f.pool < t.lead)) {
                t.leadBit = b;
                t.lead = f.pool;
            }
            break;
        }
    }

    /// @dev A pool that cannot be read at its average: refuses the reading
    ///      when material (PRC-552), else is named unread and gives nothing.
    function _unread(address asset, Found memory f, uint256 deepest) private pure returns (uint256) {
        if (f.depth != 0 && f.depth * LibPoolRange.MATERIAL_DIVISOR >= deepest) revert ReadingRefused(asset, f.pool);
        return LibPoolRange.NOTE_UNREAD;
    }

    /// @dev The E reading (#4083) of one pool: the level at the
    ///      average tick is rebuilt from the present one
    ///      ({LibPoolRange.levelAtMean}) under the admission band; then each
    ///      stretch toward the sale, out to twice the range a sale within
    ///      the slippage bound can move the price
    ///      ({LibPoolRange.saleRangeTicks}: no tested size that passes
    ///      reaches further), is credited the lower of its level and the
    ///      average. Returns the pool's mark (see `LibPoolRange.NOTE_*`) and
    ///      the reads it spent. Its bound is its own reach, under the
    ///      per-pool ceiling and the reads the reading has left; a walk
    ///      stopped at either leaves its sizes undecided, never failed.
    function _readPool(Found memory f, uint256[4] memory amountsIn, Run memory run)
        private
        view
        returns (uint256 mark, uint256 spent)
    {
        mark = f.depth << LibPoolRange.DEPTH_SHIFT;
        int24 spacing = LibPoolRange.spacingOf(f.pool);
        uint8 poolLayout = LibPoolRange.LAYOUT_UNISWAP_V3;
        uint256 limit = run.limit;
        uint256 range = run.range;
        bool assetIsToken0 = f.down;
        uint24 fee = f.fee;
        // One bound per pool, counted in reads and sized to the pool's whole
        // reach, shared by both walks (#4083 walk-bound ruling), and never
        // more than the reading has left (total-bound ruling).
        uint256 own = LibPoolRange.readBound(spacing, run.band, range);
        LibPoolRange.Reads memory r = LibPoolRange.reads(own < run.left ? own : run.left);
        uint256 given = r.left;
        (bool ok, bool budget, uint256 level) =
            LibPoolRange.levelAtMean(f.pool, poolLayout, spacing, f.cur, f.curLiq, f.mean, run.band, r);
        if (!ok && !budget) return (mark | LibPoolRange.NOTE_UNREAD, given - r.left);
        // Every size but those the pool fails exactly on its quote balance
        // (masked out of every figure by the caller), decided as the walk
        // goes; it ends once every one is decided (#4510).
        LibPoolRange.Sale memory w = LibPoolRange.openSale(
            f.sqrtMean, amountsIn, 0x0f & ~f.balFail, fee, f.avgLiq, limit, assetIsToken0, f.mean, range
        );
        if (budget) {
            // A walk stopped at the bound before the average tick credits
            // nothing, and each size is still decided on its own (PRC-553):
            // the capped figure fails a size the whole range could not carry
            // at the average liquidity, and every other size is undecided.
            w.stopped = true;
            w.budget = true;
            LibPoolRange.finishSale(w);
        } else {
            LibPoolRange.walkSale(f.pool, poolLayout, spacing, f.mean, level, range, r, w);
        }
        spent = given - r.left;
        uint256 undecided;
        // The passing and live bits, at their places in the mark.
        uint256 bits;
        for (uint256 i; i < 4; ++i) {
            if (amountsIn[i] == 0) continue;
            // The figure credited no more than the average depth: it can
            // clear a step (PRC-544).
            if (w.passed & (uint256(1) << i) != 0) {
                if (w.impact[i] <= limit) bits |= uint256(1) << (LibPoolRange.CAPPED_PASS_SHIFT + i);
            } else if (w.budget && w.impact[i] <= limit) {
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
            if (w.passed & (uint256(1) << (4 + i)) != 0) {
                if (w.impact[4 + i] <= limit) bits |= uint256(1) << (LibPoolRange.LIVE_PASS_SHIFT + i);
            } else if (w.budget && w.impact[4 + i] <= limit) {
                bits |= uint256(1) << (LibPoolRange.LIVE_UNDECIDED_SHIFT + i);
            }
        }
        mark |= w.stopped ? LibPoolRange.NOTE_STOPPED : LibPoolRange.NOTE_COUNTED;
        mark |= (undecided << LibPoolRange.UNDECIDED_SHIFT) | bits;
    }
}
