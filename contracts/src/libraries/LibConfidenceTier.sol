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

    /// @notice PRM-164: how long a silence of the keeper leaves an asset the
    ///         level it had (PRC-661). Fixed in code.
    uint256 internal constant KEPT_SILENCE_SEC = 7 days;
    /// @notice PRC-661: a further silence longer than this, while the tier is
    ///         being earned again, ends the kept level. Fixed in code.
    uint256 internal constant KEPT_BREAK_SEC = 24 hours;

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
        /// @dev The held step a run of clearing hours restored (0 = none).
        uint8 restored;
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
        /// @dev When that step lapsed.
        uint256 lapsedAt;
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

    /// @notice PRC-527: the hour held step lapsed in at `lapsedAt` does not
    ///         count toward a step up, though a keeper reading before the
    ///         lapse marked it as counting. Every writer that notes a held
    ///         step's lapse ({noteLapses}) calls this.
    function uncountLapseHour(address asset, uint256 lapsedAt) internal {
        uint256 hour = lapsedAt / 1 hours;
        uint256 b = hourByte(asset, hour);
        if (b & HOUR_COUNTS != 0) setHourByte(asset, hour, b & ~HOUR_COUNTS);
    }

    /// @notice The hour that no longer counts toward a step up though its
    ///         byte still says so, because nothing has written the held
    ///         step's lapse yet ({uncountLapseHour}); `type(uint256).max`
    ///         for none. `c` and `o` are what {settle} answered at `nowTs`.
    ///         The reads leave it out, as the next write will.
    function pendingLapseHour(LibVaipakam.ConfidenceTier memory c, Settled memory o, uint256 nowTs)
        internal
        view
        returns (uint256)
    {
        uint256 at = o.lapsedStep != 0 ? o.lapsedAt : lapseOf(c, c.held, nowTs);
        return at == 0 ? type(uint256).max : at / 1 hours;
    }

    /// @notice The hours in `[from, to)` whose verdict counts and cleared
    ///         `minTier`, without the hour `leftOut`
    ///         ({pendingLapseHour}).
    function countClearing(address asset, uint256 from, uint256 to, uint256 minTier, uint256 leftOut)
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
                        h != leftOut && b & HOUR_HAS_VERDICT != 0 && b & HOUR_COUNTS != 0
                            && (b & HOUR_TIER_MASK) >= minTier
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
            // PRC-527: a step that lapsed before the hour ended stays
            // lapsed, though the hour cleared it: note the lapses before the
            // hour moves any last clearing hour on.
            (o.lapsedStep, o.lapsedSince, o.lapsedAt) =
                noteLapses(c, nowTs, (uint256(c.lastReadingHour) + 1) * 1 hours);
            _finalize(c, o, c.lastReadingHour, hourByte(asset, c.lastReadingHour));
            c.finalizedHour = c.lastReadingHour;
            // PRC-661: the ended hour may have given the tier back, or taken
            // it: what the level may keep follows it. An hour of refused
            // readings alone is silence and changes nothing here.
            if (c.recordedAt / 1 hours == c.lastReadingHour) {
                noteTier(c, (uint256(c.lastReadingHour) + 1) * 1 hours);
            }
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
                endKept(c);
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
        (bool okAt, uint256 at) = LibSafeRead.asUint(ret, 1, 64);
        if (!okBool || !okAt) return Source.Unreadable;
        if (departed == 0) return Source.Stands;
        // A departure names its epoch. One that names none is a question the
        // register left unanswered, and nothing is erased on it.
        return at == 0 ? Source.Unreadable : Source.Left;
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

    // ─── Lapse (PRC-527): ONE rule per held step ──────────────────────────
    //
    // Every held step, the held one and each below it, lapses the same way
    // and is restored the same way, and every path asks the same function:
    // {lapseOf}. A step lapses when no ended hour has cleared it within the
    // confidence age; the lapse is noted ({noteLapses}) before an hour is
    // finalized (settle, including the view settle) and when a keeper
    // reading is taken; it ends only after {lossHours} clearing hours in a
    // row, all begun at or after it and ending within the first steps' time
    // at depth (PRM-064) after it ({_clearStep}); a step lapsed longer than
    // that waits again, from the top ({_waitAgain}).

    /// @notice When held step `s` lapsed, or zero while it reads: the lapse
    ///         noted for it, else the end of the confidence age after the
    ///         last ended hour that cleared it (the hour it was held in if
    ///         none has) once `nowTs` is past it.
    function lapseOf(LibVaipakam.ConfidenceTier memory c, uint8 s, uint256 nowTs) internal view returns (uint256) {
        if (s == 0 || s > c.held) return 0;
        uint256 at = lapseTime(c, s);
        return c.stepLapsedAt[s] != 0 || nowTs > at ? at : 0;
    }

    /// @notice The one time held step `s` lapsed at or will: the lapse noted
    ///         for it, which hours clearing it toward its restore do not
    ///         move; else the end of the confidence age after the last ended
    ///         hour that cleared it (the hour it was held in if none has).
    ///         Zero when the step is not held.
    function lapseTime(LibVaipakam.ConfidenceTier memory c, uint8 s) internal view returns (uint256) {
        if (s == 0 || s > c.held) return 0;
        uint256 noted = c.stepLapsedAt[s];
        if (noted != 0) return noted;
        uint256 h = c.clearedAtHour[s];
        if (h == 0) h = c.heldAtHour[s];
        return (h + 1) * 1 hours + confidenceAgeSec();
    }

    /// @notice The held step as it reads: the highest step at or below it
    ///         that has not lapsed ({lapseOf}); one step below the held step
    ///         while hours are failing (PRC-546); never above a lowering
    ///         (PRC-543).
    function held(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (uint8 t) {
        t = c.held;
        if (t == 0) return 0;
        if (c.failRun != 0) t -= 1;
        while (t != 0 && lapseOf(c, t, nowTs) != 0) --t;
        if (c.lowered != 0 && c.lowered - 1 < t) t = c.lowered - 1;
    }

    /// @notice Whether `c`'s held step is lapsed, a restore not yet complete
    ///         included.
    function lapsed(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (bool) {
        return lapseOf(c, c.held, nowTs) != 0;
    }

    /// @notice When the held step lapsed, or zero when it reads.
    function lapseStart(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (uint256) {
        return lapseOf(c, c.held, nowTs);
    }

    /// @notice How many clearing hours in a row, begun at or after its
    ///         lapse, step `s` has toward its restore at `nowTs` (0 = none,
    ///         or not lapsed). The run stands only while its last hour is
    ///         the most recently ended one: any other hour after it ends it.
    ///         `c` is settled to `nowTs`.
    function restoreHours(LibVaipakam.ConfidenceTier memory c, uint8 s, uint256 nowTs)
        internal
        pure
        returns (uint256)
    {
        uint256 at = c.stepLapsedAt[s];
        if (at == 0) return 0;
        uint256 from = _restoreFrom(c, s, at);
        uint256 last = c.clearedAtHour[s];
        if (last + 1 < nowTs / 1 hours) return 0;
        return last >= from ? last - from + 1 : 0;
    }

    /// @notice Note, for every held step, a lapse that fell at or before
    ///         `at` and is not yet noted (PRC-527). Settling calls it with
    ///         the end of the hour it is about to finalize, before that hour
    ///         moves any step's last clearing hour on; a keeper reading with
    ///         its own time. Returns the held step when its lapse was noted
    ///         here, the seconds from the end of the last hour that cleared
    ///         it to `nowTs` (0 = none had), and when it lapsed. The caller
    ///         that writes takes the hour it lapsed in out of the count
    ///         toward a step up ({HOUR_COUNTS}): a lapsed hour never counts.
    function noteLapses(LibVaipakam.ConfidenceTier memory c, uint256 nowTs, uint256 at)
        internal
        view
        returns (uint8 heldLapsed, uint256 since, uint256 lapsedAt)
    {
        for (uint8 s = 1; s <= c.held; ++s) {
            if (c.stepLapsedAt[s] != 0) continue;
            uint256 l = lapseOf(c, s, at);
            if (l == 0) continue;
            // forge-lint: disable-next-line(unsafe-typecast)
            c.stepLapsedAt[s] = uint40(l);
            if (s == c.held) {
                heldLapsed = s;
                lapsedAt = l;
                since = c.clearedAtHour[s] == 0 ? 0 : nowTs - (l - confidenceAgeSec());
            }
        }
    }

    /// @dev Hour `hour` cleared step `s`: carry on or begin its run of
    ///      clearing hours in a row, and end a noted lapse once {lossHours}
    ///      of them, all begun at or after it, have cleared it, the last
    ///      ending within the first steps' time at depth after the lapse.
    ///      Returns whether a lapse ended here.
    function _clearStep(LibVaipakam.ConfidenceTier memory c, uint8 s, uint32 hour) private view returns (bool restored) {
        uint32 prev = c.clearedAtHour[s];
        if (prev == 0 || hour != prev + 1) c.stepRunFrom[s] = hour;
        c.clearedAtHour[s] = hour;
        uint256 at = c.stepLapsedAt[s];
        if (at == 0) return false;
        uint256 from = _restoreFrom(c, s, at);
        if (
            hour >= from && hour - from + 1 >= lossHours()
                && (uint256(hour) + 1) * 1 hours <= at + firstStepHours() * 1 hours
        ) {
            c.stepLapsedAt[s] = 0;
            return true;
        }
    }

    /// @dev The first hour of step `s`'s current clearing run that counts
    ///      toward ending a lapse at `at`: no hour begun before the lapse.
    function _restoreFrom(LibVaipakam.ConfidenceTier memory c, uint8 s, uint256 at) private pure returns (uint256 from) {
        from = (at + 1 hours - 1) / 1 hours;
        if (c.stepRunFrom[s] > from) from = c.stepRunFrom[s];
    }

    /// @dev PRC-527 (lapse ruling, option C): a held step lapsed longer than the
    ///      first steps' time at depth [PRM-064] while the keeper is still
    ///      reading (silence past it loses every step first, in {settle})
    ///      waits again: the asset holds the step below, and the step is
    ///      held again only when its time at depth is counted afresh, from
    ///      the hour after that time ran out. The steps below it and the
    ///      proven tier stand; a step below lapsed as long, by its own lapse
    ///      ({lapseOf}), waits again too.
    function _waitAgain(LibVaipakam.ConfidenceTier memory c, Settled memory o, uint256 nowTs) private view {
        uint256 first = firstStepHours() * 1 hours;
        while (c.held != 0) {
            uint256 at = lapseOf(c, c.held, nowTs);
            if (at == 0 || nowTs - at <= first) return;
            if (o.waitFrom == 0) o.waitFrom = c.held;
            uint8 h = c.held - 1;
            o.waitTo = h;
            c.heldAtHour[c.held] = 0;
            c.stepLapsedAt[c.held] = 0;
            c.held = h;
            c.failRun = 0;
            c.failMax = 0;
            // forge-lint: disable-next-line(unsafe-typecast)
            c.countFromHour = uint32((at + first) / 1 hours + 1);
        }
    }

    /// @dev Lose every step above `to`: the held step falls to `to`, the
    ///      loss count and the lapses of the steps lost clear, and every
    ///      count starts again from `fromHour` (PRC-546: "every count of
    ///      that asset starts again").
    function loseTo(LibVaipakam.ConfidenceTier memory c, uint8 to, uint32 fromHour) internal pure {
        c.held = to;
        for (uint256 s = uint256(to) + 1; s < 4; ++s) {
            c.heldAtHour[s] = 0;
            c.stepLapsedAt[s] = 0;
        }
        c.failRun = 0;
        c.failMax = 0;
        c.countFromHour = fromHour;
    }

    // ─── The level kept through a silence (PRC-661) ───────────────────────
    //
    // A silence of the keeper is no news about a market. An asset whose tier
    // reads lower through silence alone keeps, for the LEVEL an account must
    // hold and for nothing else, the tier it had: for {KEPT_SILENCE_SEC} of
    // silence, then for twice the time earning that tier takes, counted from
    // the first new reading, unless a second silence passes
    // {KEPT_BREAK_SEC}. A failing reading, a hold below it, a lowering and a
    // source that left end it at once, also one that stood when the silence
    // began. Only RECORDED keeper readings break a silence: a refused hour
    // counts as silence. The tier itself, and every figure read from it, is
    // untouched. The one reader, `RiskAccessFacet.assetRiskLevel`, asks the
    // market's live test of the kept tier on top, at each use.

    /// @dev Note the tier `c` reads at `at` as the one a silence beginning
    ///      now would keep: none while hours are failing, while the last
    ///      recorded hour has a reading below it as it stood, or while a hold
    ///      is below it. A kept tier that is earned again is kept no longer.
    function noteTier(LibVaipakam.ConfidenceTier memory c, uint256 at) internal view {
        uint8 t = held(c, at);
        if (t != 0) {
            bool hold = c.holdTier != 0 && c.holdTier - 1 < t && c.holdAt + confidenceAgeSec() >= at;
            if (hold || c.failRun != 0 || c.minLive < t) t = 0;
        }
        c.recordedTier = t;
        if (t >= c.keptTier) (c.keptTier, c.keptBackAt) = (0, 0);
    }

    /// @dev End what the level keeps, and what it could keep.
    function endKept(LibVaipakam.ConfidenceTier memory c) internal pure {
        (c.recordedTier, c.keptTier, c.keptBackAt) = (0, 0, 0);
    }

    /// @dev A keeper reading with the live figure `live` was recorded at
    ///      `nowTs` and is folded into `c`: the first after a silence that
    ///      cost the tier starts the time to earn it again; a later one keeps
    ///      it going or, failing, ends it. `c` is settled to `nowTs`.
    function noteRecorded(LibVaipakam.ConfidenceTier memory c, uint256 nowTs, uint8 live) internal view {
        uint8 k = kept(c, nowTs);
        if (c.keptTier != 0 && (k != c.keptTier || live < k)) {
            (c.keptTier, c.keptBackAt) = (0, 0);
            k = kept(c, nowTs);
        }
        if (c.keptTier == 0 && k != 0 && live >= k && held(c, nowTs) < k) {
            c.keptTier = k;
            // forge-lint: disable-next-line(unsafe-typecast)
            c.keptBackAt = uint40(nowTs);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        c.recordedAt = uint40(nowTs);
        noteTier(c, nowTs);
    }

    /// @dev {keptUntil} without the end.
    function kept(LibVaipakam.ConfidenceTier memory c, uint256 nowTs) internal view returns (uint8 tier) {
        (tier,) = keptUntil(c, nowTs);
    }

    /// @notice The tier `c`'s level keeps at `nowTs`, and the last second it
    ///         does (zero, zero = none). While the tier still reads, what a
    ///         silence beginning at the last recorded reading would keep. `c`
    ///         is settled to `nowTs`.
    function keptUntil(LibVaipakam.ConfidenceTier memory c, uint256 nowTs)
        internal
        view
        returns (uint8 tier, uint256 until)
    {
        tier = c.keptTier;
        if (tier != 0) {
            until = c.keptBackAt + 2 * earningHours(tier) * 1 hours;
            uint256 broken = uint256(c.recordedAt) + KEPT_BREAK_SEC;
            if (broken < until) until = broken;
            if (nowTs <= until) return (tier, until);
        }
        // Silence alone: the last hour that cleared the tier is that of the
        // last recorded reading, or the one before it. An older one means the
        // readings themselves had stopped clearing it.
        tier = c.recordedTier;
        until = uint256(c.recordedAt) + KEPT_SILENCE_SEC;
        if (tier == 0 || nowTs > until || uint256(c.clearedAtHour[tier]) + 1 < c.recordedAt / 1 hours) return (0, 0);
    }

    /// @notice The hours at depth that earning `tier` from none takes
    ///         (PRM-064 for each of the first two steps, PRM-101 for the top).
    function earningHours(uint8 tier) internal view returns (uint256 h) {
        h = firstStepHours() * (tier < 2 ? tier : 2);
        if (tier == 3) h += topStepHours();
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
    ) internal view returns (uint256) {
        uint256 hour = nowTs / 1 hours;
        if (c.keeperHour != hour || b & HOUR_HAS_VERDICT == 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            c.keeperHour = uint32(hour);
            delete c.failAt;
            delete c.clearAt;
            c.failLevel = 3;
            c.clearLevel = 0;
            c.minLive = 3;
            // An hour the held step is lapsed in ({lapseOf}) never counts
            // toward a step up (PRC-527); one it lapses in after this reading
            // is taken out when the lapse is noted ({uncountLapseHour}).
            b = HOUR_HAS_VERDICT | (lapseOf(c, c.held, nowTs) != 0 ? 0 : HOUR_COUNTS);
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
        // lapse ruling (PRC-527): the hour cleared every step up to its
        // level; that keeps a held step from lapsing, and counts toward
        // ending each step's lapse ({_clearStep}).
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 clearedTo = uint8(b & HOUR_TIER_MASK);
        uint8 h = c.held;
        for (uint8 s = 1; s <= clearedTo; ++s) {
            if (_clearStep(c, s, hour) && s == h) {
                o.restored = s;
                // The proving time needs hours with no lapse (PRC-542).
                if (h == 3) c.topProofFrom = hour + 1;
            }
        }
        if (h == 0) return;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 failTo = uint8((b >> HOUR_FAIL_SHIFT) & 3);
        if (failTo >= h) {
            // A clearing verdict ends a failing run and resets nothing.
            if (clearedTo >= h) {
                c.failRun = 0;
                c.failMax = 0;
            }
            return;
        }
        // A failing verdict: the hour fails the held step, down to `failTo`.
        c.failMax = c.failRun == 0 || failTo > c.failMax ? failTo : c.failMax;
        c.failRun += 1;
        if (c.failRun >= lossHours()) {
            // PRC-546: lost at once, by the least loss any of the hours
            // shows (the highest step they fail down to).
            o.lostFrom = h;
            o.lostTo = c.failMax;
            o.cause = LossCause.Failure;
            loseTo(c, c.failMax, hour + 1);
        }
    }
}
