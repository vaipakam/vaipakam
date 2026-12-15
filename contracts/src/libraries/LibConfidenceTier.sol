// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IVersionedFeedRegistry} from "../interfaces/IVersionedFeedRegistry.sol";
import {LibSafeRead} from "../oracle/LibSafeRead.sol";
import {LibPriceRoute} from "../oracle/LibPriceRoute.sol";

/**
 * @title LibConfidenceTier — the one rule for an asset's on-chain
 *        confidence tier (#4083, PRC-521..529, PRC-542..547).
 * @notice An asset earns its confidence tier from readings (PRC-544).
 *         Anyone may record one, but only the keeper's give an hour its
 *         verdict (PRC-528). Each reading
 *         carries two figures: one credited no more than the average depth,
 *         which can clear a step, and one credited the liquidity as it
 *         stands, which can fail one. An hour fails a step when two keeper
 *         readings, at least the confirmation gap apart (PRM-116), are both
 *         below it as it stands; it clears a step when two, the same gap
 *         apart, both clear it capped and none is below it as it stands;
 *         otherwise it says nothing on that step (PRC-545). A verdict is
 *         final once the hour has ended. A step up is held once clearing
 *         hours add up to the step's time at depth inside twice that time,
 *         after the step below was held (PRC-521). A held step is lapsed,
 *         and does not read, once no ended hour has cleared it within the
 *         confidence age (lapse ruling): hours with no verdict, and refused hours,
 *         do not keep it. It comes back after as many clearing hours in a
 *         row as a loss needs, while the keeper's silence lasted no longer
 *         than the first steps' time at depth; a keeper silence (no reading
 *         recorded or refused) longer than that loses every step (PRC-527).
 *         A refused hour keeps the held steps from being lost by silence and
 *         does nothing else (PRC-554). Failing
 *         hours put new loans one step down and pause the count, and as many
 *         of them, with no clearing hour among them, lose the step at once,
 *         by the least loss any of them shows (PRC-546).
 *
 *         Every reader and writer goes through {settle}, which folds the
 *         last ended hour and the silence into a copy of the record, so a
 *         view and the next write can never disagree about where the asset
 *         stands.
 * @dev    Inlined into `OracleFacet` (the effective tier reads {readsAs})
 *         and `ConfidenceTierFacet` (the only writer).
 */
library LibConfidenceTier {
    /// @dev Defaults of the settings (PRM-064, 101, 102, 104, 065, 103).
    uint16 internal constant DEFAULT_FIRST_STEP_HOURS = 24;
    uint16 internal constant DEFAULT_TOP_STEP_HOURS = 168;
    uint16 internal constant DEFAULT_PROVING_HOURS = 720;
    uint8 internal constant DEFAULT_LOSS_HOURS = 3;
    uint32 internal constant DEFAULT_CONFIDENCE_AGE_SEC = 6 hours;
    uint32 internal constant DEFAULT_READING_WINDOW_SEC = 1 hours;

    /// @dev Bounds of the settings. The upper bounds keep every count a
    ///      bounded walk of the hour record (at most 2 x 1,440 hours).
    uint16 internal constant MIN_FIRST_STEP_HOURS = 24;
    uint16 internal constant MAX_FIRST_STEP_HOURS = 168;
    uint16 internal constant MIN_TOP_STEP_HOURS = 168;
    uint16 internal constant MAX_TOP_STEP_HOURS = 720;
    uint16 internal constant MAX_PROVING_HOURS = 1440;
    uint8 internal constant MIN_LOSS_HOURS = 3;
    uint8 internal constant MAX_LOSS_HOURS = 24;
    /// @dev PRM-065: at least 6 hours, and never above the first steps'
    ///      time at depth (PRM-064), which the setter also checks.
    uint32 internal constant MIN_CONFIDENCE_AGE_SEC = 6 hours;
    uint32 internal constant MAX_CONFIDENCE_AGE_SEC = 168 hours;
    uint32 internal constant MIN_READING_WINDOW_SEC = 1 hours;
    uint32 internal constant MAX_READING_WINDOW_SEC = 24 hours;

    /// @dev The bits of an hour's byte in `confidenceHours`. HAS_VERDICT: a
    ///      keeper reading was recorded in the hour. COUNTS: the hour may
    ///      count toward a step up (no lapse when its first reading came).
    ///      REFUSED: a keeper reading was refused in the hour and none was
    ///      recorded (PRC-554). The low two bits hold the highest step the
    ///      hour clears (zero: none); the next two the step the hour fails
    ///      down to, every step above it failed (three: fails nothing).
    uint256 internal constant HOUR_HAS_VERDICT = 0x80;
    uint256 internal constant HOUR_COUNTS = 0x40;
    uint256 internal constant HOUR_REFUSED = 0x20;
    uint256 internal constant HOUR_TIER_MASK = 0x03;
    uint256 internal constant HOUR_FAIL_SHIFT = 2;

    /// @notice PRM-116: two keeper readings give an hour a verdict only when
    ///         their blocks are at least this far apart. Fixed in code.
    uint256 internal constant CONFIRMATION_GAP_SEC = 5 minutes;

    /// @notice Why a step was lost.
    enum LossCause { None, Failure, Silence, Lowering, SourceLeft }

    /// @notice Where the asset's primary source stands against the record's
    ///         stamp (PRC-542).
    enum Source { Stands, Left, Unreadable }

    /// @notice What {settle} found beyond the record itself.
    /// @dev The gas each read of the register of feeds is handed, as the
    ///      price guard hands its own (`REGISTRY_READ_GAS`).
    uint256 internal constant REGISTER_READ_GAS = 20_000;
    /// @dev The gas the departure read is handed: the register examines at
    ///      most `MAX_DEPARTURE_CHECKS` (8) removals, each a short walk of
    ///      two pairs' bindings, and answers "left" past that.
    uint256 internal constant DEPARTURE_READ_GAS = 300_000;

    /// @notice The register of feeds could not be read, so whether `asset`'s
    ///         primary source left it is not known (PRC-542).
    error SourceRegisterUnreadable(address asset);

    struct Settled {
        uint8 lostFrom;
        uint8 lostTo;
        LossCause cause;
        bool restored;
        /// @dev PRC-527: the held step fell from `waitFrom` to `waitTo`
        ///      because it stayed lapsed past the first steps' time at
        ///      depth; it waits again (0 = no change).
        uint8 waitFrom;
        uint8 waitTo;
        /// @dev The proven tier before the source left (PRC-542), when it
        ///      was not none.
        uint8 provenFrom;
        /// @dev The register could not be read, so whether the source left
        ///      is not known: a read takes the record as none, a write
        ///      refuses.
        bool sourceUnreadable;
        /// @dev PRC-527: settling found the held step `lapsedStep` lapsed
        ///      inside the hour it finalized, before any keeper reading
        ///      noted it, `lapsedSince` seconds after the last hour that
        ///      cleared it ended (0 = no hour had cleared it).
        uint8 lapsedStep;
        uint256 lapsedSince;
    }

    // ─── Settings ────────────────────────────────────────────────────────

    function firstStepHours() internal view returns (uint256) {
        uint16 v = LibVaipakam.storageSlot().confidenceCfg.firstStepHours;
        return v == 0 ? DEFAULT_FIRST_STEP_HOURS : v;
    }

    function topStepHours() internal view returns (uint256) {
        uint16 v = LibVaipakam.storageSlot().confidenceCfg.topStepHours;
        return v == 0 ? DEFAULT_TOP_STEP_HOURS : v;
    }

    /// @notice The proving time of the top step, never below its time at
    ///         depth (PRM-102).
    function provingHours() internal view returns (uint256 v) {
        v = LibVaipakam.storageSlot().confidenceCfg.provingHours;
        if (v == 0) v = DEFAULT_PROVING_HOURS;
        uint256 top = topStepHours();
        if (v < top) v = top;
    }

    function lossHours() internal view returns (uint256) {
        uint8 v = LibVaipakam.storageSlot().confidenceCfg.lossHours;
        return v == 0 ? DEFAULT_LOSS_HOURS : v;
    }

    function confidenceAgeSec() internal view returns (uint256) {
        uint32 v = LibVaipakam.storageSlot().confidenceCfg.confidenceAgeSec;
        return v == 0 ? DEFAULT_CONFIDENCE_AGE_SEC : v;
    }

    /// @notice The reading window, never below the averaging window
    ///         (PRM-103).
    function readingWindowSec() internal view returns (uint256 v) {
        v = LibVaipakam.storageSlot().confidenceCfg.readingWindowSec;
        if (v == 0) v = DEFAULT_READING_WINDOW_SEC;
        uint256 avg = LibVaipakam.cfgTwapWindowSec();
        if (v < avg) v = avg;
    }

    // ─── The record ──────────────────────────────────────────────────────

    /// @notice The byte of `hour` in `asset`'s hour record.
    function hourByte(address asset, uint256 hour) internal view returns (uint256) {
        return (LibVaipakam.storageSlot().confidenceHours[asset][hour >> 5] >> ((hour & 31) * 8)) & 0xff;
    }

    /// @notice Writes the byte of `hour`.
    function setHourByte(address asset, uint256 hour, uint256 b) internal {
        mapping(uint256 => uint256) storage words = LibVaipakam.storageSlot().confidenceHours[asset];
        uint256 shift = (hour & 31) * 8;
        uint256 w = words[hour >> 5];
        words[hour >> 5] = (w & ~(uint256(0xff) << shift)) | ((b & 0xff) << shift);
    }

    /// @notice The hours in `[from, to)` whose verdict counts and cleared
    ///         `minTier`.
    function countClearing(address asset, uint256 from, uint256 to, uint256 minTier)
        internal
        view
        returns (uint256 n)
    {
        if (from >= to) return 0;
        mapping(uint256 => uint256) storage words = LibVaipakam.storageSlot().confidenceHours[asset];
        uint256 h = from;
        while (h < to) {
            uint256 w = words[h >> 5];
            uint256 end = ((h >> 5) + 1) << 5;
            if (end > to) end = to;
            if (w != 0) {
                for (; h < end; ++h) {
                    uint256 b = (w >> ((h & 31) * 8)) & 0xff;
                    if (
                        b & HOUR_HAS_VERDICT != 0 && b & HOUR_COUNTS != 0 && (b & HOUR_TIER_MASK) >= minTier
                    ) ++n;
                }
            }
            h = end;
        }
    }

    /// @notice `asset`'s record as it stands at `nowTs`: the last ended
    ///         hour's verdict folded in, and a silence past the first steps'
    ///         time at depth applied. A copy; the caller decides whether to
    ///         write it back.
    function settle(address asset, uint256 nowTs)
        internal
        view
        returns (LibVaipakam.ConfidenceTier memory c, Settled memory o)
    {
        c = LibVaipakam.storageSlot().confidenceTier[asset];
        if (c.lastReadingAt == 0) return (c, o);
        uint256 nowHour = nowTs / 1 hours;
        if (c.lastReadingHour != c.finalizedHour && c.lastReadingHour < nowHour) {
            // PRC-527: a held step that lapsed before the hour ended stays
            // lapsed, though the hour cleared it: note the lapse before the
            // hour moves the last clearing hour on.
            _lapseWithin(c, o, nowTs, (uint256(c.lastReadingHour) + 1) * 1 hours);
            _finalize(c, o, c.lastReadingHour, hourByte(asset, c.lastReadingHour));
            c.finalizedHour = c.lastReadingHour;
        }
        if (c.held != 0 && nowTs - c.lastReadingAt > firstStepHours() * 1 hours) {
            // PRC-527: silence past the first steps' time at depth loses
            // every held step; the asset starts again from none.
            o.lostFrom = c.held;
            o.lostTo = 0;
            o.cause = LossCause.Silence;
            loseTo(c, 0, uint32(nowHour));
        }
        _waitAgain(c, o, nowTs);
        if (c.held != 0 || c.proven != 0) {
            Source st = source(asset, c);
            if (st != Source.Stands) {
                // PRC-542: the primary source left the register, so the
                // asset starts again from none, its proven tier with it. A
                // register that cannot be read counts the same way here; a
                // write refuses instead, so nothing is lost for good on it.
                o.sourceUnreadable = st == Source.Unreadable;
                if (c.held != 0) {
                    o.lostFrom = c.held;
                    o.lostTo = 0;
                    o.cause = LossCause.SourceLeft;
                }
                o.provenFrom = c.proven;
                c.proven = 0;
                // forge-lint: disable-next-line(unsafe-typecast)
                loseTo(c, 0, uint32(nowHour));
                c.topProofFrom = 0;
            }
        }
    }

    /// @notice `asset`'s proven tier as it reads now (PRC-542): the stored
    ///         tier, or none once its primary source has left the register
    ///         since the record was written (or the register cannot be
    ///         read).
    function provenNow(address asset) internal view returns (uint8 p) {
        LibVaipakam.ConfidenceTier storage s = LibVaipakam.storageSlot().confidenceTier[asset];
        p = s.proven;
        if (p == 0 || s.sourceRegistry == address(0)) return p;
        LibVaipakam.ConfidenceTier memory c = s;
        if (source(asset, c) != Source.Stands) p = 0;
    }

    /// @notice Whether `asset`'s primary source still stands against `c`'s
    ///         stamp (PRC-542), judged on the route the price guard prices
    ///         from, named by the guard's own rule ({LibPriceRoute}). On the
    ///         register route, the source is the register's price entries for
    ///         the asset quoted in the guard's PAD and ETH denominators; an
    ///         entry the guard does not read keeps nothing alive, and a change
    ///         of source that leaves one of those entries bound is not a
    ///         departure. An asset priced through a rate binding, from the
    ///         guard's own direct feed (industrial guards) or, as WETH, from
    ///         the guard's own ETH anchor has no register route: it stands
    ///         while that route holds, and a record written on a rate binding
    ///         or a direct feed that is gone has left. A record never written
    ///         against a register stands; a register replaced since the stamp
    ///         counts as left.
    /// @dev    A rate binding or a direct feed removed and set again between
    ///         two reads is not seen: the guard keeps no history of them.
    function source(address asset, LibVaipakam.ConfidenceTier memory c) internal view returns (Source) {
        if (c.sourceRegistry == address(0)) return Source.Stands;
        (bool hasGuard, bool ok, address reg) = currentRegister();
        if (!hasGuard || !ok) return Source.Unreadable;
        if (reg != c.sourceRegistry) return Source.Left;
        (bool routed, bool rate, LibPriceRoute.Route route, address[] memory quotes) = _route(IPriceGuard(_guard()), asset);
        if (!routed) return Source.Unreadable;
        if (rate) return Source.Stands;
        if (c.sourceRate) return Source.Left;
        if (route == LibPriceRoute.Route.Direct) return Source.Stands;
        if (c.sourceDirect) return Source.Left;
        if (quotes.length == 0) return Source.Stands;
        (bool read, bytes memory ret) = LibSafeRead.read(
            reg,
            abi.encodeCall(IVersionedFeedRegistry.departedSince, (asset, quotes, c.sourceEpoch)),
            DEPARTURE_READ_GAS,
            64
        );
        if (!read) return Source.Unreadable;
        (bool okBool, uint256 departed) = LibSafeRead.asUint(ret, 0, 1);
        if (!okBool) return Source.Unreadable;
        return departed == 1 ? Source.Left : Source.Stands;
    }

    /// @dev The price guard's route for `asset`: whether it is priced
    ///      through a rate binding, else its primary route by the guard's own
    ///      rule ({LibPriceRoute}), and on the register route the quotes it
    ///      is read in. `ok` is false when the guard cannot be asked.
    function _route(IPriceGuard g, address asset)
        private
        view
        returns (bool ok, bool rate, LibPriceRoute.Route route, address[] memory quotes)
    {
        try g.isRatePriced(asset) returns (bool r) {
            rate = r;
        } catch {
            return (false, false, route, quotes);
        }
        if (rate) return (true, true, route, quotes);
        address pad;
        bool isWeth;
        address direct;
        try g.weth() returns (address w) { isWeth = asset != address(0) && asset == w; } catch { return (false, false, route, quotes); }
        try g.PAD_DENOMINATOR() returns (address p) { pad = p; } catch { return (false, false, route, quotes); }
        bool retail;
        try g.NUMERAIRE_DENOMINATOR() returns (address n) { retail = pad == n; } catch { return (false, false, route, quotes); }
        if (!retail) {
            try g.assetDirectFeed(asset) returns (address d) { direct = d; } catch { return (false, false, route, quotes); }
        }
        route = LibPriceRoute.routeOf(retail, direct, isWeth);
        if (route != LibPriceRoute.Route.Registry) return (true, false, route, quotes);
        address ethQuote;
        try g.ETH_DENOMINATOR() returns (address e) { ethQuote = e; } catch { return (false, false, route, quotes); }
        uint256 count = (pad != address(0) ? 1 : 0) + (ethQuote != address(0) ? 1 : 0);
        quotes = new address[](count);
        count = 0;
        if (pad != address(0)) quotes[count++] = pad;
        if (ethQuote != address(0)) quotes[count] = ethQuote;
        ok = true;
    }

    /// @dev The price guard, when there is one (zero otherwise).
    function _guard() private view returns (address) {
        (bool has, IPriceGuard g) = LibPriceGuard.tryGuard();
        return has ? address(g) : address(0);
    }

    /// @notice Stamp `c` with the register and epoch it is written against
    ///         (PRC-542), and with whether the guard prices the asset through
    ///         a rate binding or through its own direct feed. No register, or one that keeps no epoch (not a
    ///         Vaipakam register of feeds; every deploy names one), stamps
    ///         zero: there is no departure record to compare with. Reverts
    ///         {SourceRegisterUnreadable} when the guard cannot be asked.
    /// @dev    The reads are handed a fixed gas ({REGISTER_READ_GAS}) and
    ///         refuse to start short of it, so what they answer is a fact
    ///         about the chain, never a caller's choice of gas.
    function stamp(address asset, LibVaipakam.ConfidenceTier memory c) internal view {
        (bool hasGuard, bool ok, address reg) = currentRegister();
        if (!ok) revert SourceRegisterUnreadable(asset);
        uint256 e;
        if (reg != address(0)) {
            bool read;
            (read, e) = LibSafeRead.uintWord(reg, abi.encodeCall(IVersionedFeedRegistry.epoch, ()), REGISTER_READ_GAS, 64);
            if (!read) reg = address(0);
        }
        bool rate;
        LibPriceRoute.Route route;
        if (hasGuard && reg != address(0)) {
            bool routed;
            (routed, rate, route,) = _route(IPriceGuard(_guard()), asset);
            if (!routed) revert SourceRegisterUnreadable(asset);
        }
        c.sourceRegistry = reg;
        // forge-lint: disable-next-line(unsafe-typecast)
        c.sourceEpoch = reg == address(0) ? 0 : uint64(e);
        c.sourceRate = rate;
        c.sourceDirect = !rate && route == LibPriceRoute.Route.Direct;
    }

    /// @notice The register of feeds the price guard reads now. Without a
    ///         guard (`hasGuard` false) there is no register; `ok` is false
    ///         when the guard cannot be asked; zero when it names none.
    function currentRegister() internal view returns (bool hasGuard, bool ok, address reg) {
        IPriceGuard g;
        (hasGuard, g) = LibPriceGuard.tryGuard();
        if (!hasGuard) return (false, true, address(0));
        try g.feedRegistry() returns (address r) {
            return (true, true, r);
        } catch {
            return (true, false, address(0));
        }
    }

    /// @notice The confidence tier as it reads at `block.timestamp`, with
    ///         a keeper hold and a lowering by governance applied: the cap
    ///         {OracleFacet.getEffectiveLiquidityTier} takes the lower of
    ///         (PRC-522).
    function readsAs(address asset) internal view returns (uint8 t) {
        (LibVaipakam.ConfidenceTier memory c,) = settle(asset, block.timestamp);
        t = held(c, block.timestamp);
        if (c.holdTier != 0 && block.timestamp - c.holdAt <= confidenceAgeSec() && c.holdTier - 1 < t) {
            t = c.holdTier - 1;
        }
    }

    /// @notice The held step as it reads: the highest step at or below it
    ///         that an ended hour has cleared within the confidence age, the
    ///         held step itself not while it is being restored (PRC-527,
    ///         lapse ruling); one step below the held step while hours are failing
    ///         (PRC-546); never above a lowering (PRC-543).
    function held(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (uint8 t) {
        t = c.held;
        if (t == 0) return 0;
        if (c.restoring || c.failRun != 0) t -= 1;
        uint256 age = confidenceAgeSec();
        while (t != 0 && (!_clearedWithin(c, t, nowTs, age) || c.stepLapsedAt[t] != 0)) --t;
        if (c.lowered != 0 && c.lowered - 1 < t) t = c.lowered - 1;
    }

    /// @notice Whether `c`'s held step is lapsed (no ended hour has cleared
    ///         it within the confidence age) or still being restored.
    function lapsed(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (bool) {
        return c.held != 0 && (c.restoring || !_clearedWithin(c, c.held, nowTs, confidenceAgeSec()));
    }

    /// @notice When step `step` lapses unless another hour clears it: the
    ///         end of the last ended hour that cleared it plus the
    ///         confidence age (0 = no hour has cleared it).
    function clearedUntil(LibVaipakam.ConfidenceTier memory c, uint8 step) internal view returns (uint256) {
        uint32 h = c.clearedAtHour[step];
        return h == 0 ? 0 : (uint256(h) + 1) * 1 hours + confidenceAgeSec();
    }

    /// @dev PRC-527: hour `hour` cleared step `s`. If the step had lapsed
    ///      since the hour that last cleared it (its confidence age ran out
    ///      before this hour ended), the lapse is noted; the run of clearing
    ///      hours in a row is carried on or begun; and a noted lapse ends
    ///      once {lossHours} hours in a row, all begun at or after it, have
    ///      cleared the step. The same rule as the held step's restore, for
    ///      every step, so a lower step that lapsed with the held one does
    ///      not read again on one clearing hour.
    function _clearStep(LibVaipakam.ConfidenceTier memory c, uint8 s, uint32 hour) private view {
        uint32 prev = c.clearedAtHour[s];
        // Only a held step can lapse; a step above it is still being earned.
        if (prev != 0 && s <= c.held) {
            uint256 lapse = (uint256(prev) + 1) * 1 hours + confidenceAgeSec();
            // forge-lint: disable-next-line(unsafe-typecast)
            if (lapse < (uint256(hour) + 1) * 1 hours && c.stepLapsedAt[s] == 0) c.stepLapsedAt[s] = uint40(lapse);
        }
        if (prev == 0 || hour != prev + 1) c.stepRunFrom[s] = hour;
        c.clearedAtHour[s] = hour;
        uint256 at = c.stepLapsedAt[s];
        if (at != 0) {
            // The first hour begun at or after the lapse.
            uint256 from = (at + 1 hours - 1) / 1 hours;
            if (c.stepRunFrom[s] > from) from = c.stepRunFrom[s];
            if (hour >= from && hour - from + 1 >= lossHours()) c.stepLapsedAt[s] = 0;
        }
    }

    /// @dev Whether an ended hour cleared `step` within `age` of `nowTs`
    ///      (PRC-527): the age runs from the end of that hour.
    function _clearedWithin(LibVaipakam.ConfidenceTier memory c, uint8 step, uint256 nowTs, uint256 age)
        private
        pure
        returns (bool)
    {
        uint32 h = c.clearedAtHour[step];
        return h != 0 && nowTs <= (uint256(h) + 1) * 1 hours + age;
    }

    /// @notice When the held step lapsed, or zero when it is not lapsed: the
    ///         moment noted when its restoring began, else the end of the
    ///         confidence age after the last ended hour that cleared it (as
    ///         {lapsed} reads it; the hour it was held in if none has).
    function lapseStart(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (uint256) {
        if (c.held == 0) return 0;
        if (c.restoring) return c.lapseAt;
        uint256 h = c.clearedAtHour[c.held];
        if (h == 0) h = c.heldAtHour[c.held];
        uint256 at = (h + 1) * 1 hours + confidenceAgeSec();
        return nowTs > at ? at : 0;
    }

    /// @dev PRC-527: note the held step's lapse when it fell before `end`
    ///      (the end of the hour about to be finalized) and no keeper
    ///      reading noted it. With a confidence age that is not a whole
    ///      number of hours the lapse can fall inside an hour whose readings
    ///      came before it; finalizing that hour would otherwise move the
    ///      last clearing hour past the lapse and lose it.
    function _lapseWithin(LibVaipakam.ConfidenceTier memory c, Settled memory o, uint256 nowTs, uint256 end)
        private
        view
    {
        if (c.held == 0 || c.restoring) return;
        uint256 at = lapseStart(c, end);
        if (at == 0) return;
        c.restoring = true;
        c.restoreRun = 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        c.lapseAt = uint40(at);
        o.lapsedStep = c.held;
        o.lapsedSince = c.clearedAtHour[c.held] == 0 ? 0 : nowTs - (at - confidenceAgeSec());
    }

    /// @dev PRC-527 (lapse ruling, option C): a held step lapsed longer than the
    ///      first steps' time at depth [PRM-064] while the keeper is still
    ///      reading (silence past it loses every step first, in {settle})
    ///      waits again: the asset holds the step below, and the step is
    ///      held again only when its time at depth is counted afresh, from
    ///      the hour after that time ran out. The steps below it and the
    ///      proven tier stand; a step below lapsed as long waits again too.
    function _waitAgain(LibVaipakam.ConfidenceTier memory c, Settled memory o, uint256 nowTs) private view {
        uint256 first = firstStepHours() * 1 hours;
        while (c.held != 0) {
            uint256 at = lapseStart(c, nowTs);
            if (at == 0 || nowTs - at <= first) return;
            if (o.waitFrom == 0) o.waitFrom = c.held;
            uint8 h = c.held - 1;
            o.waitTo = h;
            c.heldAtHour[c.held] = 0;
            c.stepLapsedAt[c.held] = 0;
            c.held = h;
            c.failRun = 0;
            c.failMax = 0;
            c.restoring = false;
            c.restoreRun = 0;
            c.lapseAt = 0;
            // forge-lint: disable-next-line(unsafe-typecast)
            c.countFromHour = uint32((at + first) / 1 hours + 1);
        }
    }

    /// @dev Lose every step above `to`: the held step falls to `to`, the
    ///      loss and restore counts clear and every count starts again from
    ///      `fromHour` (PRC-546: "every count of that asset starts again").
    function loseTo(LibVaipakam.ConfidenceTier memory c, uint8 to, uint32 fromHour) internal pure {
        c.held = to;
        for (uint256 s = uint256(to) + 1; s < 4; ++s) {
            c.heldAtHour[s] = 0;
            c.stepLapsedAt[s] = 0;
        }
        c.failRun = 0;
        c.failMax = 0;
        c.restoring = false;
        c.restoreRun = 0;
        c.lapseAt = 0;
        c.countFromHour = fromHour;
    }

    /// @notice Fold a keeper reading recorded at `nowTs` (capped figure
    ///         `tier`, live figure `live`) into `c`'s state for its hour, and
    ///         return the hour's byte as it now stands (PRC-545).
    /// @param  b The hour's byte before this reading.
    function foldKeeperReading(
        LibVaipakam.ConfidenceTier memory c,
        uint256 b,
        uint256 nowTs,
        uint8 tier,
        uint8 live
    ) internal pure returns (uint256) {
        uint256 hour = nowTs / 1 hours;
        if (c.keeperHour != hour || b & HOUR_HAS_VERDICT == 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            c.keeperHour = uint32(hour);
            delete c.failAt;
            delete c.clearAt;
            c.failLevel = 3;
            c.clearLevel = 0;
            c.minLive = 3;
            // The first reading recorded in the hour decides whether it may
            // count toward a step up (PRC-527).
            b = HOUR_HAS_VERDICT | (c.restoring ? 0 : HOUR_COUNTS);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        uint16 t = uint16(nowTs % 1 hours) + 1;
        // Failing: paired with the earliest reading, at least the gap
        // earlier, whose live figure was lowest. Both are below every step
        // above the higher of the two.
        for (uint8 v; v < 3; ++v) {
            uint16 at = c.failAt[v];
            if (at != 0 && uint256(at) + CONFIRMATION_GAP_SEC <= t) {
                uint8 f = live > v ? live : v;
                if (f < c.failLevel) c.failLevel = f;
                break;
            }
        }
        for (uint8 v = live; v < 3; ++v) {
            if (c.failAt[v] == 0) c.failAt[v] = t;
        }
        // Clearing: paired with the reading, at least the gap earlier, whose
        // capped figure was highest. Both clear every step up to the lower.
        for (uint8 v = 3; v != 0; --v) {
            uint16 at = c.clearAt[v - 1];
            if (at != 0 && uint256(at) + CONFIRMATION_GAP_SEC <= t) {
                uint8 k = tier < v ? tier : v;
                if (k > c.clearLevel) c.clearLevel = k;
                break;
            }
        }
        for (uint8 v = 1; v <= tier; ++v) {
            if (c.clearAt[v - 1] == 0) c.clearAt[v - 1] = t;
        }
        if (live < c.minLive) c.minLive = live;
        // A step is cleared only while no keeper reading of the hour is
        // below it as it stands.
        uint8 cleared = c.clearLevel < c.minLive ? c.clearLevel : c.minLive;
        return (b & (HOUR_HAS_VERDICT | HOUR_COUNTS)) | (uint256(c.failLevel) << HOUR_FAIL_SHIFT) | cleared;
    }

    /// @dev Fold one ended hour's verdict on the held step into the loss and
    ///      restore counts. An hour that neither fails nor clears the held
    ///      step does nothing, as an hour with no reading does (PRC-545).
    function _finalize(LibVaipakam.ConfidenceTier memory c, Settled memory o, uint32 hour, uint256 b) private view {
        if (b & HOUR_HAS_VERDICT == 0) return;
        // lapse ruling (PRC-527): the hour cleared every step up to its level; that
        // is what keeps a held step from lapsing.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 clearedTo = uint8(b & HOUR_TIER_MASK);
        for (uint8 s = 1; s <= clearedTo; ++s) _clearStep(c, s, hour);
        uint8 h = c.held;
        if (h == 0) return;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 failTo = uint8((b >> HOUR_FAIL_SHIFT) & 3);
        uint256 need = lossHours();
        if (failTo >= h) {
            // forge-lint: disable-next-line(unsafe-typecast)
            if (uint8(b & HOUR_TIER_MASK) < h) return;
            // A clearing verdict ends a failing run and resets nothing.
            c.failRun = 0;
            c.failMax = 0;
            // PRC-527: only an hour that began at or after the lapse counts
            // toward restoring it; an hour the lapse fell inside cleared the
            // step, if at all, before it lapsed.
            if (c.restoring && uint256(hour) * 1 hours >= c.lapseAt) {
                c.restoreRun = (c.restoreRun != 0 && hour == c.restoreLastHour + 1) ? c.restoreRun + 1 : 1;
                c.restoreLastHour = hour;
                // A restoring ends by the hour the lapse reaches the first
                // steps' time at depth; after that the step waits again
                // ({_waitAgain}).
                if (c.restoreRun >= need && (uint256(hour) + 1) * 1 hours <= c.lapseAt + firstStepHours() * 1 hours) {
                    c.restoring = false;
                    c.restoreRun = 0;
                    c.lapseAt = 0;
                    o.restored = true;
                    // The proving time needs hours with no lapse (PRC-542).
                    if (h == 3) c.topProofFrom = hour + 1;
                }
            }
            return;
        }
        // A failing verdict: the hour fails the held step, down to `failTo`.
        c.restoreRun = 0;
        c.failMax = c.failRun == 0 || failTo > c.failMax ? failTo : c.failMax;
        c.failRun += 1;
        if (c.failRun >= need) {
            // PRC-546: lost at once, by the least loss any of the hours
            // shows (the highest step they fail down to).
            o.lostFrom = h;
            o.lostTo = c.failMax;
            o.cause = LossCause.Failure;
            loseTo(c, c.failMax, hour + 1);
        }
    }
}
