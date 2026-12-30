// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";

/**
 * @title  LibPriceDays
 * @author Vaipakam Developer Team
 * @notice The record of how far each asset's price moves in a day, and the
 *         highest tier that record allows a new loan to read (PRC-664,
 *         PRC-665).
 *
 *         A day is a UTC calendar day. Its swing is how far its lowest price
 *         lies under its highest, over the hourly prices recorded that day
 *         and the last one recorded before it. A day with fewer than
 *         {MIN_HOURS} recorded hours is a missing day; an hour inside a
 *         recorded sequencer outage is not held against it. The last {KEPT}
 *         days count.
 *
 *         A day before the platform's own record may be filled from the price
 *         source's own past answers. Filled days count as days on record, but
 *         never raise what the platform's own days allow: see {swing}.
 *
 * @dev    `PriceRecordFacet` is the one writer. The running day is three
 *         slots per asset; a finished day is one 16-bit entry of a ring of
 *         {RING} days. A day is closed by the next price recorded after it,
 *         and the reads close it in memory by the same rule, so nobody has to
 *         write for a read to be right.
 */
library LibPriceDays {
    /// @dev PRM-166: the days that count.
    uint256 internal constant KEPT = 90;
    /// @dev PRM-167: the days on record before an asset leaves the first
    ///      tier, and the platform's own days before it leaves the second.
    uint256 internal constant NEEDED = 30;
    /// @dev PRM-168: the hours a day needs.
    uint256 internal constant MIN_HOURS = 20;
    /// @dev Entries in the ring, 16 a word: the first whole number of words
    ///      that holds {KEPT} finished days.
    uint256 internal constant RING = 96;
    uint256 private constant WORDS = 6;

    /// @dev A finished day's entry: zero = never entered, {MISSING} = a
    ///      missing day, anything else = the swing in bps (rounded up) plus
    ///      one, with {FILLED} set when the day was filled from the price
    ///      source's own past answers. A filled day is never a missing one.
    uint256 private constant MISSING = 0x3FFF;
    uint256 private constant FILLED = 0x4000;

    /// @dev What closing a running day finds.
    struct Closed {
        uint256 hoursSeen;
        uint256 outageHours;
        uint256 swingBps;
        bool missing;
    }

    /// @notice What the record says about an asset.
    /// @param level        The highest tier it allows: 3, 2, 1, or 0 for none.
    /// @param swingBps     The day swing that decided the level, in bps; a
    ///                     missing day counts as the third step. Zero when no
    ///                     day decided it.
    /// @param daysOnRecord Finished days among the last 90, missing ones
    ///                     included.
    /// @param daysMissing  How many of those are missing days.
    /// @param daysFilled   How many of those were filled from the price
    ///                     source's own past answers.
    struct Swing {
        uint8 level;
        uint16 swingBps;
        uint8 daysOnRecord;
        uint8 daysMissing;
        uint8 daysFilled;
    }

    /// @dev What a set of finished days adds up to.
    /// @param top      The five widest days, a missing one at the third step.
    /// @param measured The two widest that are not missing.
    /// @param count    The days, missing ones included.
    /// @param missing  How many are missing.
    struct Tally {
        uint256[5] top;
        uint256[2] measured;
        uint256 count;
        uint256 missing;
    }

    /// @notice The three swing steps in effect (PRM-165), in bps.
    function steps() internal view returns (LibVaipakam.PriceSwingSteps memory c) {
        c = LibVaipakam.storageSlot().priceSwingSteps;
        if (c.step1Bps == 0) c.step1Bps = LibVaipakam.PRICE_SWING_STEP1_BPS_DEFAULT;
        if (c.step2Bps == 0) c.step2Bps = LibVaipakam.PRICE_SWING_STEP2_BPS_DEFAULT;
        if (c.step3Bps == 0) c.step3Bps = LibVaipakam.PRICE_SWING_STEP3_BPS_DEFAULT;
    }

    /// @notice What `asset`'s record allows now (PRC-665).
    /// @dev    The deciding figure is the wider of two: over the platform's
    ///         own days alone, and over all days with the filled ones. So a
    ///         filled day never makes an asset look calmer than the
    ///         platform's own days do.
    function swing(address asset) internal view returns (Swing memory r) {
        uint256 step3 = steps().step3Bps;
        uint256 today = block.timestamp / 1 days;
        uint256[WORDS] memory ring = finished(asset, today);

        Tally memory own;
        Tally memory all;
        for (uint256 back = 1; back <= KEPT && back <= today; ++back) {
            uint256 e = entry(ring, today - back);
            if (e == 0) continue;
            _count(all, e, step3);
            if (e & FILLED == 0) _count(own, e, step3);
        }

        // Only the platform's own 90 days leave out their four widest.
        bool full = own.count == KEPT;
        uint256 deciding = Math.max(_deciding(own, full), _deciding(all, full));
        // safe: a swing is at most 10,000 bps and a count at most 90.
        // forge-lint: disable-start(unsafe-typecast)
        r.level = _level(deciding, all.count < NEEDED ? 1 : own.count < NEEDED ? 2 : 3);
        r.swingBps = uint16(deciding);
        r.daysOnRecord = uint8(all.count);
        r.daysMissing = uint8(all.missing);
        r.daysFilled = uint8(all.count - own.count);
        // forge-lint: disable-end(unsafe-typecast)
    }

    /// @dev Add finished day `e` to `t`.
    function _count(Tally memory t, uint256 e, uint256 step3) private pure {
        ++t.count;
        uint256 w;
        if (e == MISSING) {
            ++t.missing;
            w = step3;
        } else {
            w = (e & ~FILLED) - 1;
            if (w > t.measured[0]) (t.measured[0], t.measured[1]) = (w, t.measured[0]);
            else if (w > t.measured[1]) t.measured[1] = w;
        }
        for (uint256 i; i < 5; ++i) {
            if (w > t.top[i]) (t.top[i], w) = (w, t.top[i]);
        }
    }

    /// @dev The swing that decides over the days of `t`: the second widest,
    ///      or the fifth widest of a `full` record. Before {NEEDED} days are
    ///      in, missing days don't decide, and a single measured day does.
    function _deciding(Tally memory t, bool full) private pure returns (uint256) {
        if (t.count < NEEDED) return t.count - t.missing == 1 ? t.measured[0] : t.measured[1];
        return full ? t.top[4] : t.top[1];
    }

    /// @dev The highest tier a deciding swing allows, at most `most`.
    function _level(uint256 deciding, uint8 most) private view returns (uint8 level) {
        LibVaipakam.PriceSwingSteps memory c = steps();
        level = deciding <= c.step1Bps ? 3 : deciding <= c.step2Bps ? 2 : deciding <= c.step3Bps ? 1 : 0;
        if (level > most) level = most;
    }

    /// @notice `asset`'s finished days as they stand on `today`: the stored
    ///         ring, with a running day that is over closed and every day
    ///         since entered as missing.
    function finished(address asset, uint256 today) internal view returns (uint256[WORDS] memory ring) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.PriceDay memory d = s.priceDay[asset];
        if (d.day == 0) return ring;
        ring = s.finishedPriceDays[asset];
        if (d.day < today) enter(ring, d.day, close(d, today), today);
    }

    /// @notice Close running day `d`, seen from the later day `today`.
    /// @dev    An outage is asked about only where the answer can matter: the
    ///         day fell short of {MIN_HOURS}, and it is closed on the day
    ///         after it. Later than that the guard may count history it can no
    ///         longer read as outage, which would credit hours nobody can
    ///         check. The credit is the whole hours of outage time inside each
    ///         unbroken run of missing hours.
    function close(LibVaipakam.PriceDay memory d, uint256 today) internal view returns (Closed memory c) {
        uint256 mask = d.hoursSeen;
        for (uint256 h; h < 24; ++h) c.hoursSeen += (mask >> h) & 1;
        if (c.hoursSeen < MIN_HOURS && today == uint256(d.day) + 1) {
            uint256 start = uint256(d.day) * 1 days;
            for (uint256 h; h < 24 && c.hoursSeen + c.outageHours < MIN_HOURS;) {
                if ((mask >> h) & 1 == 1) {
                    ++h;
                    continue;
                }
                uint256 from = h;
                while (h < 24 && (mask >> h) & 1 == 0) ++h;
                uint256 whole =
                    LibLoanClock.guardOutageBetween(start + from * 1 hours, start + h * 1 hours) / 1 hours;
                c.outageHours += whole < h - from ? whole : h - from;
            }
        }
        c.missing = c.hoursSeen + c.outageHours < MIN_HOURS;
        c.swingBps = swingOf(d.low, d.high);
    }

    /// @notice How far `low` lies under `high`, in bps, rounded up.
    function swingOf(uint256 low, uint256 high) internal pure returns (uint256) {
        return Math.mulDiv(high - low, LibVaipakam.BASIS_POINTS, high, Math.Rounding.Ceil);
    }

    /// @notice Enter closed day `day` in `ring`, and every day between it and
    ///         `today` as missing.
    function enter(uint256[WORDS] memory ring, uint256 day, Closed memory c, uint256 today) internal pure {
        _put(ring, day, c.missing ? MISSING : c.swingBps + 1);
        // Past one whole turn every entry is a missing day already.
        uint256 from = today > day + RING ? today - RING : day + 1;
        for (uint256 i = from; i < today; ++i) _put(ring, i, MISSING);
    }

    /// @notice Enter `day` in `ring` with swing `swingBps`, as filled from the
    ///         price source's own past answers.
    function enterFilled(uint256[WORDS] memory ring, uint256 day, uint256 swingBps) internal pure {
        _put(ring, day, FILLED | (swingBps + 1));
    }

    /// @notice `day`'s entry in `ring`: whether it is a missing day, and
    ///         whether it was filled rather than recorded.
    function read(uint256[WORDS] memory ring, uint256 day)
        internal
        pure
        returns (bool entered, bool missing, bool filled, uint256 swingBps)
    {
        uint256 e = entry(ring, day);
        if (e == 0) return (false, false, false, 0);
        if (e == MISSING) return (true, true, false, 0);
        return (true, false, e & FILLED != 0, (e & ~FILLED) - 1);
    }

    /// @dev Write to `stored` the words of `ring` that changed.
    function store(uint256[WORDS] storage stored, uint256[WORDS] memory ring) internal {
        for (uint256 i; i < WORDS; ++i) {
            if (stored[i] != ring[i]) stored[i] = ring[i];
        }
    }

    function entry(uint256[WORDS] memory ring, uint256 day) internal pure returns (uint256) {
        uint256 i = day % RING;
        return (ring[i / 16] >> ((i % 16) * 16)) & 0xFFFF;
    }

    function _put(uint256[WORDS] memory ring, uint256 day, uint256 value) private pure {
        uint256 i = day % RING;
        uint256 shift = (i % 16) * 16;
        ring[i / 16] = (ring[i / 16] & ~(uint256(0xFFFF) << shift)) | (value << shift);
    }
}
