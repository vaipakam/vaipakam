// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IPastFeeds} from "../interfaces/IPastFeeds.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {LibPairCalm} from "../libraries/LibPairCalm.sol";
import {LibPastPrice} from "../libraries/LibPastPrice.sol";
import {LibPriceDays} from "../libraries/LibPriceDays.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";

/**
 * @title PriceRecordFacet
 * @author Vaipakam Developer Team
 * @notice The platform's own record of prices, written by one call anyone may
 *         make:
 *         - the hourly checkpoints the calm test reads (#3359, #3437): each
 *           asset's oracle price that hour, set by the hour's first caller;
 *         - the day record (PRC-664): the lowest and highest price of the
 *           running UTC day, and each finished day's swing for the last 90
 *           days, which limits the tier a new loan reads (PRC-665).
 *
 *         A caller chooses only when a price is recorded, never the price: it
 *         is the oracle's own reading. A later price of the same hour can
 *         widen the day and change nothing else, so no caller can make a day
 *         look calmer than an earlier one left it.
 *
 *         A day before the platform's own record may be filled, by anyone,
 *         from the price source's own past answers (PRC-664): whole, and
 *         marked as filled wherever it is shown.
 *
 * @dev    The checkpoints were on SaleFloorFacet, which keeps the sale-floor
 *         rule itself. Recording works during a pause and before lending
 *         opens, and the keeper pass behind it ships disarmed.
 */
contract PriceRecordFacet is DiamondAccessControl, DiamondReentrancyGuard {
    /// @notice An hourly price checkpoint was recorded, read at price
    ///         version (`guardEpoch`, `registryEpoch`) of the guard `guard`.
    /// @custom:event-category informational/config
    event HourlyPriceCheckpointed(
        address indexed asset,
        uint256 indexed hourIndex,
        uint256 price1e18,
        address guard,
        uint64 guardEpoch,
        uint64 registryEpoch
    );

    /// @notice A day of `asset`'s prices is over and entered in its record.
    /// @param asset       The asset.
    /// @param day         The UTC day (`timestamp / 1 days`).
    /// @param low1e18     Its lowest price, the last one before it included.
    /// @param high1e18    Its highest price, the last one before it included.
    /// @param last1e18    The last price recorded in it. For a chart only: no
    ///                    rule reads it from here.
    /// @param hoursSeen   The hours in which a price was recorded.
    /// @param outageHours The missing hours a recorded sequencer outage
    ///                    covers, counted only where the day fell short.
    /// @param swingBps    How far the lowest lies under the highest, in bps,
    ///                    rounded up.
    /// @param missing     Whether too few hours were recorded, so it counts as
    ///                    a missing day and its swing is not used.
    /// @custom:event-category informational/config
    event PriceDayFinished(
        address indexed asset,
        uint256 indexed day,
        uint256 low1e18,
        uint256 high1e18,
        uint256 last1e18,
        uint256 hoursSeen,
        uint256 outageHours,
        uint256 swingBps,
        bool missing
    );

    /// @notice Nobody recorded a price of `asset` on the days `fromDay` to
    ///         `toDay` (both included): they are entered as missing.
    /// @custom:event-category informational/config
    event PriceDaysMissing(address indexed asset, uint256 fromDay, uint256 toDay);

    /// @notice The source of `asset`'s price changed, so `day` starts again
    ///         from `price1e18`. Finished days stay as they are.
    /// @custom:event-category informational/config
    event PriceDayRestarted(
        address indexed asset,
        uint256 indexed day,
        uint256 price1e18,
        address guard,
        uint64 guardEpoch,
        uint64 registryEpoch
    );

    /// @notice A day before `asset`'s own record was filled from the past
    ///         answers of its price source.
    /// @param asset     The asset.
    /// @param day       The UTC day (`timestamp / 1 days`).
    /// @param low1e18   The lowest price at the day's full hours, both
    ///                  midnights included.
    /// @param high1e18  The highest.
    /// @param hoursSeen The full hours of the day with a price.
    /// @param hoursDead The full hours proven to have none.
    /// @param swingBps  How far the lowest lies under the highest, in bps,
    ///                  rounded up.
    /// @param feed      The feed the answers are from.
    /// @param ethFeed   The feed of ETH they are multiplied by, when the
    ///                  asset's own feed is in ETH; else zero.
    /// @custom:event-category informational/config
    event PriceDayFilled(
        address indexed asset,
        uint256 indexed day,
        uint256 low1e18,
        uint256 high1e18,
        uint256 hoursSeen,
        uint256 hoursDead,
        uint256 swingBps,
        address feed,
        address ethFeed
    );

    /// @notice Another past answer widened a filled day: `price1e18`. The day
    ///         now runs from `low1e18` to `high1e18`.
    /// @custom:event-category informational/config
    event PriceDayWidened(
        address indexed asset,
        uint256 indexed day,
        uint256 price1e18,
        uint256 low1e18,
        uint256 high1e18,
        uint256 swingBps
    );

    /// @notice `day` can't be filled for `asset`: only an empty day before the
    ///         platform's own record, among the last 90, can be. To widen, the
    ///         day must be a filled one among the last 90.
    error PastDayRefused(address asset, uint256 day);

    /// @notice Only `hoursSeen` full hours of the day had a price, fewer than
    ///         a day needs.
    error PastHoursTooFew(address asset, uint256 day, uint256 hoursSeen);

    /// @notice Governance set the three swing steps; the figures now in
    ///         effect, in bps.
    /// @custom:event-category state-change/risk-config
    event PriceSwingStepsSet(uint16 step1Bps, uint16 step2Bps, uint16 step3Bps);

    /// @notice One finished day of an asset's record.
    struct FinishedDay {
        uint32 day;
        uint16 swingBps;
        bool missing;
        bool filled; // from the price source's own past answers
    }

    // ─── Recording ───────────────────────────────────────────────────────

    /// @notice Record each asset's oracle price now: the hour's checkpoint
    ///         and the running day.
    /// @dev    Anyone may call. The first caller in an hour sets that hour's
    ///         checkpoint; a later price of the hour can only widen the day.
    ///         The first price of a day closes the day before it. A price that
    ///         cannot be read (stale, divergent, missing) is skipped, so the
    ///         hour stays open for a later caller and a batch never fails on
    ///         one asset. With no reachable guard nothing can be priced, so
    ///         nothing is recorded.
    ///         Inside a running guarded step it records nothing: a close-out
    ///         or exit may price from one source alone (`LibCloseOutRead`),
    ///         and such a price must not become a record.
    /// @param  assets The assets to record.
    function checkpointHourlyPrices(address[] calldata assets) external onlyBetweenSteps {
        (bool hasGuard, IPriceGuard g) = LibPriceGuard.tryGuard();
        if (!hasGuard) return;
        (uint64 ge, uint64 re) = g.priceVersion();
        for (uint256 i; i < assets.length; ++i) {
            address asset = assets[i];
            if (asset == address(0)) continue;
            (bool ok, uint256 p) = LibPairCalm.price1e18(asset);
            if (!ok || p > type(uint128).max) continue;
            // safe: bounded just above.
            // forge-lint: disable-next-line(unsafe-typecast)
            _record(asset, uint128(p), g, ge, re);
        }
    }

    /**
     * @notice Fill `day`, a day before `asset`'s own record, from the answers
     *         its price source gave then.
     * @dev    Anyone may call. The caller names the answers and the source
     *         says what and when they were. They must cover the day whole: at
     *         each full hour, both midnights included, the answer in force is
     *         named, and it either gives a price or is proven not to have
     *         counted (too old, nil or less, under the feed's floor). An hour
     *         nobody named refuses the call. At most four full hours may be
     *         without a price, as for a recorded day.
     *         A day of the platform's own, a missing one included, is never
     *         replaced. Filling needs a first price of the platform's own, so
     *         that "before its record" has a meaning.
     *         Works during a pause and before lending opens, like recording.
     * @param  asset     The asset.
     * @param  day       The UTC day (`timestamp / 1 days`).
     * @param  rounds    The answers of the asset's own feed, by number and in
     *                   order, from the one in force at the day's first
     *                   midnight to the one in force at its last. An answer in
     *                   force at no full hour may be left out.
     * @param  ethRounds The same for the feed of ETH, when the asset's own
     *                   feed is in ETH; not read otherwise.
     */
    function fillPriceDay(address asset, uint256 day, uint80[] calldata rounds, uint80[] calldata ethRounds)
        external
        nonReentrant
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[6] storage stored = s.finishedPriceDays[asset];
        uint256[6] memory ring = stored;
        // Every day from the first own one to the running one is entered or
        // running, so an empty day before the running one is before them all.
        // With no price yet there is no running day, and `day` is refused.
        if (!_kept(day) || day >= s.priceDay[asset].day || LibPriceDays.entry(ring, day) != 0) {
            revert PastDayRefused(asset, day);
        }

        (IPastFeeds.PastFeed memory own, IPastFeeds.PastFeed memory eth) = LibPastPrice.feedsOf(asset);
        (uint256 low, uint256 high, uint256 hoursSeen) = _hoursOf(asset, own, eth, rounds, ethRounds, day);
        if (hoursSeen < LibPriceDays.MIN_HOURS) revert PastHoursTooFew(asset, day, hoursSeen);

        s.filledPriceDay[asset][day] =
            LibVaipakam.FilledPriceDay({low: SafeCast.toUint128(low), high: SafeCast.toUint128(high)});
        uint256 swingBps = LibPriceDays.swingOf(low, high);
        LibPriceDays.enterFilled(ring, day, swingBps);
        LibPriceDays.store(stored, ring);
        emit PriceDayFilled(asset, day, low, high, hoursSeen, 24 - hoursSeen, swingBps, own.feed, eth.feed);
    }

    /**
     * @notice Add another answer of a filled day: one that was in force at
     *         some moment of it, at a full hour or not. It can only widen the
     *         day.
     * @param  asset    The asset.
     * @param  day      The filled UTC day.
     * @param  round    The answer of the asset's own feed, by number.
     * @param  ethRound The answer of the feed of ETH in force with it, when
     *                  the asset's own feed is in ETH; not read otherwise.
     */
    function widenPriceDay(address asset, uint256 day, uint80 round, uint80 ethRound) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[6] storage stored = s.finishedPriceDays[asset];
        uint256[6] memory ring = stored;
        (,, bool filled,) = LibPriceDays.read(ring, day);
        if (!_kept(day) || !filled) revert PastDayRefused(asset, day);

        (IPastFeeds.PastFeed memory own, IPastFeeds.PastFeed memory eth) = LibPastPrice.feedsOf(asset);
        uint128 p = SafeCast.toUint128(LibPastPrice.once(asset, own, eth, round, ethRound, day * 1 days));
        LibVaipakam.FilledPriceDay memory d = s.filledPriceDay[asset][day];
        // A price too small to state is none.
        if (p == 0 || (p >= d.low && p <= d.high)) return;
        if (p < d.low) d.low = p;
        else d.high = p;
        s.filledPriceDay[asset][day] = d;
        uint256 swingBps = LibPriceDays.swingOf(d.low, d.high);
        LibPriceDays.enterFilled(ring, day, swingBps);
        LibPriceDays.store(stored, ring);
        emit PriceDayWidened(asset, day, p, d.low, d.high, swingBps);
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice The lowest and highest price of a day filled for `asset` from
    ///         its price source's past answers, 1e18-scaled; zero for any
    ///         other day.
    function getFilledPriceDay(address asset, uint256 day)
        external
        view
        returns (LibVaipakam.FilledPriceDay memory)
    {
        return LibVaipakam.storageSlot().filledPriceDay[asset][day];
    }

    /// @notice The checkpoint for `asset` in UTC hour `hourIndex`
    ///         (`timestamp / 3600`), 1e18-scaled; 0 = none kept. Only the
    ///         last few hours are kept, which is all the calm test reads.
    function getHourlyPriceCheckpoint(address asset, uint256 hourIndex) external view returns (uint256) {
        return LibPairCalm.checkpoint(asset, hourIndex).price1e18;
    }

    /// @notice The price version `asset`'s checkpoint in UTC hour
    ///         `hourIndex` was read at, and the guard that read it (#3437);
    ///         all zero when none is kept.
    function getHourlyPriceCheckpointVersion(address asset, uint256 hourIndex)
        external
        view
        returns (address guard, uint64 guardEpoch, uint64 registryEpoch)
    {
        LibVaipakam.HourlyPriceCheckpoint memory c = LibPairCalm.checkpoint(asset, hourIndex);
        return (c.guard, c.guardEpoch, c.registryEpoch);
    }

    /// @notice The highest tier `asset`'s price record allows a new loan to
    ///         read now, and what decided it (PRC-665).
    function priceSwing(address asset) external view returns (LibPriceDays.Swing memory) {
        return LibPriceDays.swing(asset);
    }

    /// @notice The day being recorded for `asset`: the last day a price was
    ///         recorded on, which may be over. All zero before the first.
    function getRunningPriceDay(address asset) external view returns (LibVaipakam.PriceDay memory) {
        return LibVaipakam.storageSlot().priceDay[asset];
    }

    /// @notice `asset`'s finished days among the last 90, oldest first, as
    ///         {priceSwing} counts them now.
    function getFinishedPriceDays(address asset) external view returns (FinishedDay[] memory list) {
        uint256 today = block.timestamp / 1 days;
        uint256[6] memory ring = LibPriceDays.finished(asset, today);
        list = new FinishedDay[](LibPriceDays.KEPT);
        uint256 n;
        for (uint256 back = LibPriceDays.KEPT; back != 0; --back) {
            if (back > today) continue;
            (bool entered, bool missing, bool filled, uint256 swingBps) = LibPriceDays.read(ring, today - back);
            if (!entered) continue;
            // safe: a day number, and a swing of at most 10,000 bps.
            // forge-lint: disable-next-line(unsafe-typecast)
            list[n++] = FinishedDay(uint32(today - back), uint16(swingBps), missing, filled);
        }
        assembly ("memory-safe") {
            mstore(list, n)
        }
    }

    // ─── Config ──────────────────────────────────────────────────────────

    /// @notice Set the three swing steps (PRM-165). At most the first allows
    ///         every tier, at most the second the second tier, at most the
    ///         third the first, and more than that none. Pass 0 for any to
    ///         restore its default.
    /// @dev    ADMIN_ROLE-only (the Timelock after handover). Each lies in
    ///         [5%, 25%] and above the one before it. Open loans keep the
    ///         tier they recorded.
    function setPriceSwingSteps(uint16 step1Bps, uint16 step2Bps, uint16 step3Bps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().priceSwingSteps =
            LibVaipakam.PriceSwingSteps({step1Bps: step1Bps, step2Bps: step2Bps, step3Bps: step3Bps});
        LibVaipakam.PriceSwingSteps memory c = LibPriceDays.steps();
        _inRange("priceSwingStep1Bps", c.step1Bps, LibVaipakam.PRICE_SWING_STEP_BPS_MIN);
        _inRange("priceSwingStep2Bps", c.step2Bps, uint256(c.step1Bps) + 1);
        _inRange("priceSwingStep3Bps", c.step3Bps, uint256(c.step2Bps) + 1);
        emit PriceSwingStepsSet(c.step1Bps, c.step2Bps, c.step3Bps);
    }

    /// @notice The three swing steps in effect, in bps.
    function getPriceSwingSteps() external view returns (LibVaipakam.PriceSwingSteps memory) {
        return LibPriceDays.steps();
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Whether `day` is over and among the last 90.
    function _kept(uint256 day) private view returns (bool) {
        uint256 today = block.timestamp / 1 days;
        return day < today && today - day <= LibPriceDays.KEPT;
    }

    /// @dev The lowest and highest price of `asset` at the full hours of
    ///      `day`, both midnights included, and how many of its 24 full hours
    ///      had one. The midnight that ends the day counts for its range and
    ///      is an hour of the next day.
    function _hoursOf(
        address asset,
        IPastFeeds.PastFeed memory own,
        IPastFeeds.PastFeed memory eth,
        uint80[] calldata rounds,
        uint80[] calldata ethRounds,
        uint256 day
    ) private view returns (uint256 low, uint256 high, uint256 hoursSeen) {
        uint256[25] memory at = LibPastPrice.atEachHour(asset, own, rounds, day * 1 days);
        uint256[25] memory ethAt;
        bool inEth = eth.feed != address(0);
        if (inEth) ethAt = LibPastPrice.atEachHour(asset, eth, ethRounds, day * 1 days);
        low = type(uint256).max;
        for (uint256 h; h < LibPastPrice.MARKS; ++h) {
            uint256 p = inEth ? LibPastPrice.inEth(at[h], ethAt[h]) : at[h];
            if (p == 0) continue;
            if (p < low) low = p;
            if (p > high) high = p;
            if (h < 24) ++hoursSeen;
        }
    }

    /// @dev Record price `p` of `asset`, read now at version (`ge`, `re`) of
    ///      guard `g`.
    function _record(address asset, uint128 p, IPriceGuard g, uint64 ge, uint64 re) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 hour = block.timestamp / 1 hours;
        if (LibPairCalm.checkpoint(asset, hour).price1e18 == 0) {
            // safe: an hour number.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint64 h = uint64(hour);
            s.hourlyPriceCheckpoint[asset][hour % LibPairCalm.HOURS_KEPT] = LibVaipakam.HourlyPriceCheckpoint({
                price1e18: p,
                guardEpoch: ge,
                registryEpoch: re,
                guard: address(g),
                hour: h
            });
            emit HourlyPriceCheckpointed(asset, hour, p, address(g), ge, re);
        }

        uint256 today = hour / 24;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint24 bit = uint24(1 << (hour % 24));
        LibVaipakam.PriceDay storage row = s.priceDay[asset];
        LibVaipakam.PriceDay memory d = row;
        bool started = d.day != 0;
        bool sameSource = started && _sameSource(d, asset, p, g, ge, re);
        if (started && d.day < today) _finish(s, asset, d, today);

        if (sameSource && d.day == today) {
            // Nothing new: the hour is counted and the price lies inside.
            if (d.hoursSeen & bit != 0 && p >= d.low && p <= d.high) return;
            d.hoursSeen |= bit;
        } else {
            // A new day: it starts at the last price before it. After a
            // change of source it starts from this price alone.
            if (!sameSource) (d.low, d.high) = (p, p);
            else (d.low, d.high) = (d.last, d.last);
            // forge-lint: disable-next-line(unsafe-typecast)
            d.day = uint32(today);
            d.hoursSeen = bit;
            if (started && !sameSource) emit PriceDayRestarted(asset, today, p, address(g), ge, re);
        }
        if (p < d.low) d.low = p;
        if (p > d.high) d.high = p;
        d.last = p;
        (d.guard, d.guardEpoch, d.registryEpoch) = (address(g), ge, re);
        _store(row, d);
    }

    /// @dev Close `asset`'s running day `d` and enter it, with every day
    ///      since on which nobody recorded a price.
    function _finish(
        LibVaipakam.Storage storage s,
        address asset,
        LibVaipakam.PriceDay memory d,
        uint256 today
    ) private {
        LibPriceDays.Closed memory c = LibPriceDays.close(d, today);
        uint256[6] storage stored = s.finishedPriceDays[asset];
        uint256[6] memory ring = stored;
        LibPriceDays.enter(ring, d.day, c, today);
        LibPriceDays.store(stored, ring);
        emit PriceDayFinished(
            asset, d.day, d.low, d.high, d.last, c.hoursSeen, c.outageHours, c.swingBps, c.missing
        );
        if (uint256(d.day) + 1 < today) emit PriceDaysMissing(asset, uint256(d.day) + 1, today - 1);
    }

    /// @dev Whether `p`, read now, comes from the source `d` was recorded
    ///      from. The same price version is the same source. Under a newer one
    ///      (any change of the guard's or the registry's settings, most of
    ///      them about other assets) it still is when the version `d` was
    ///      recorded at gives this same price now. Another guard, or a version
    ///      the guard no longer answers, is a change of source.
    function _sameSource(
        LibVaipakam.PriceDay memory d,
        address asset,
        uint256 p,
        IPriceGuard g,
        uint64 ge,
        uint64 re
    ) private view returns (bool) {
        if (d.guard != address(g)) return false;
        if (d.guardEpoch == ge && d.registryEpoch == re) return true;
        (bool ok, uint256 then) = LibPairCalm.priceAtVersion(g, asset, d.guardEpoch, d.registryEpoch);
        return ok && then == p;
    }

    /// @dev Write `d`, touching only the slots that changed: the lowest and
    ///      highest, and the source, stay the same in most hours.
    function _store(LibVaipakam.PriceDay storage row, LibVaipakam.PriceDay memory d) private {
        if (row.low != d.low || row.high != d.high) (row.low, row.high) = (d.low, d.high);
        (row.last, row.registryEpoch, row.day, row.hoursSeen) = (d.last, d.registryEpoch, d.day, d.hoursSeen);
        if (row.guard != d.guard || row.guardEpoch != d.guardEpoch) {
            (row.guard, row.guardEpoch) = (d.guard, d.guardEpoch);
        }
    }

    function _inRange(bytes32 name, uint256 value, uint256 lo) private pure {
        if (value < lo || value > LibVaipakam.PRICE_SWING_STEP_BPS_MAX) {
            revert IVaipakamErrors.ParameterOutOfRange(name, value, lo, LibVaipakam.PRICE_SWING_STEP_BPS_MAX);
        }
    }
}
