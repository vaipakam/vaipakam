// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IRateReference} from "../../interfaces/IRateReference.sol";
import {IRateSourceReader} from "../../interfaces/IRateSourceReader.sol";
import {OwnerEpoch} from "../../governance/OwnerEpoch.sol";
import {LibChangeLapse} from "../../libraries/LibChangeLapse.sol";
import {LibSafeRead} from "../LibSafeRead.sol";
import {TestnetChains} from "../../compliance/TestnetChains.sol";
import {RateReferenceReads} from "./RateReferenceReads.sol";

/**
 * @title  RateReference
 * @author Vaipakam Developer Team
 * @notice The one rate reference (#3337 part 1, #3713;
 *         `RateReferenceDesign.md`, `TermAverageAndLinkGuardsDesign.md`):
 *         per lending asset, an annual variable borrowing rate measured from
 *         what three to five outside lending markets charged, the index built from it, its
 *         hourly and daily checkpoints, the averaged reads, the "market
 *         unusual" state, the term average and the warning band. It opens no
 *         loan and moves no funds. The Diamond finds it through the protocol
 *         registry's `RATE_REFERENCE` pointer (`LibRateReference`).
 *
 * @dev    Rules this contract holds by itself:
 *         - It is not upgradeable. A different rule set is a new contract,
 *           swapped in by the registry pointer under the registry's delay.
 *         - **Series.** A series is one immutable configuration of an asset
 *           (its sources, update interval, minimum spacing, step limit,
 *           agreement tolerance and ceiling) with its own reference, index,
 *           held time and checkpoints. A change of any of them opens a new
 *           series by a delayed change, so no configuration change alters the
 *           figure behind an average already measured. An asset has one live
 *           series, its reference, and at most one pending: opening the new
 *           one retires the old at once (#4173). A retired series is no
 *           longer written; its checkpoints stay readable, and a long window
 *           continues back through it.
 *         - **A reading.** A source's reading is the growth of its market's
 *           borrowing index since the series' last update, over that time, as
 *           a simple annual rate: what the market charged, and not the rate
 *           it shows in one moment. A rate that held for no time is in no
 *           reading. The reference keeps each source's last index and its
 *           time and works every reading out in one place.
 *         - **One stretch of time.** All readings of an update cover the time
 *           since the update before it. A source with no index from then
 *           (new, back from a failure, or with an index that did not grow) is
 *           noted anew: it gives no reading this once and is back at the next
 *           update. An index is noted anew only when the market's second
 *           getter bears it out.
 *         - **The quorum.** An update reads every source of the series that
 *           is not muted. While any is muted the reference holds; the others
 *           are still noted. Otherwise a new reference needs three or more
 *           readings, and more than half of the sources the series NAMES
 *           within the tolerance of their median; else it holds. A source
 *           made to fail never lowers that count.
 *         - **Bounded movement.** An accepted figure is cut to the ceiling,
 *           then to the step limit for the time since the last update
 *           counted as at most one interval, so many updates in a row move
 *           the reference no further than waiting would.
 *         - **Accrual order.** Each update first adds the reference that was
 *           in force times the seconds since the last update, and only then
 *           stores the new one, so a reading never prices time before it.
 *         - **Held time.** While the reference holds, held time grows with
 *           the index; seconds beyond one interval between two updates count
 *           as held whatever the quorum said, since nobody observed them. A
 *           mute holds a series from its own moment, before any update says
 *           so. One rule ({_accrued}) serves the update, the opening of a
 *           series, the averaged reads and the status.
 *         - **Starting a series.** The proposal only notes the sources'
 *           indexes; at least three must answer. The first figure is measured
 *           by the first update after it that agrees, and later ones follow
 *           under the step limit through the delay. A series with no figure,
 *           or whose last update did not agree or is too old, is not opened.
 *           The index starts at zero when it opens.
 *         - **Changes.** Every change is the owner's (the Timelock's)
 *           proposal, executable by anyone once the delay has passed, one
 *           pending per entry. The owner or the guardian may cancel one. A
 *           change not applied within 14 days of its delay's end has lapsed
 *           ({LibChangeLapse}), and one still waiting when the owner changes
 *           is void ({OwnerEpoch}): either reads as none and may be
 *           proposed again.
 *           The delay is 7 to 14 days on a production chain; a testnet may
 *           set 0. A raised delay ends a waiting lower one.
 *         - **One fast lever, stop-only.** The owner or the guardian may MUTE
 *           a source at once: every series that lists it holds until it is
 *           unmuted, which waits the delay. A mute never makes a reading
 *           acceptable nor moves a figure.
 *         - **The update is open to anyone.** Nothing breaks if it is late:
 *           interest accrues at the held figure and the averaged reads report
 *           themselves unavailable. No reward is paid here (design section 8).
 */
contract RateReference is IRateReference, OwnerEpoch {
    // ─── Constants ───────────────────────────────────────────────────────

    uint64 public constant MIN_DELAY = 7 days;
    uint64 public constant MAX_DELAY = 14 days;

    uint256 public constant MIN_SOURCES = 3;
    uint256 public constant MAX_SOURCES = 5;

    uint32 public constant INTERVAL_MIN = 15 minutes;
    uint32 public constant INTERVAL_MAX = 6 hours;
    uint32 public constant MIN_SPACING_MIN = 5 minutes;
    uint16 public constant STEP_BPS_MIN = 10;
    uint16 public constant STEP_BPS_MAX = 500;
    uint16 public constant TOLERANCE_BPS_MIN = 50;
    uint16 public constant TOLERANCE_BPS_MAX = 1000;
    /// @notice The protocol's maximum interest rate (100% a year).
    uint16 public constant CEILING_BPS_MAX = 10_000;

    /// @notice The long half of the term average, and the longest window any
    ///         averaged read takes.
    uint256 public constant LONG_TERM_WINDOW = 90 days;
    /// @notice The shortest window an averaged read takes.
    uint256 public constant MIN_WINDOW = 1 hours;
    /// @notice A window longer than this may continue into the asset's
    ///         previous series; the short-window bound, so the 24-hour read
    ///         never does (#3713 section 4).
    uint256 public constant CONTINUE_ABOVE = 72 hours;

    /// @notice How many earlier series a long-window read may continue
    ///         through: bounded reads, and more than a 90-day window can
    ///         plausibly cross.
    uint256 public constant MAX_CONTINUE_HOPS = 8;

    /// @notice The term (days) of each row of the term-average weight table.
    uint256 private constant ROWS = 5;

    /// @notice How many hour slots a checkpoint search reads: one more than
    ///         the hours in the longest permitted update interval, so a
    ///         series updating on time always has an hourly checkpoint in
    ///         reach and never falls back to a day checkpoint that may be
    ///         too old for a short window. Tied to `INTERVAL_MAX`, so raising
    ///         that bound widens the search with it.
    uint256 private constant HOUR_SEARCH_SLOTS = INTERVAL_MAX / 1 hours + 1;

    /// @notice How many day slots a checkpoint search reads before it gives
    ///         up; a day always holds many updates, so a few suffice.
    uint256 private constant DAY_SEARCH_SLOTS = 4;

    /// @notice The gas one source read is given: exactly this much.
    uint256 public constant SOURCE_READ_GAS = 150_000;
    /// @dev The cost of the call itself, beyond what the 63/64 rule passes on.
    uint256 private constant READ_OVERHEAD_GAS = 20_000;

    /// @notice 1 basis point of annual rate at the 1e18 scale.
    uint256 private constant BPS = 1e14;
    /// @dev A reading above 1000% a year is no market's honest answer.
    uint256 private constant MAX_READING = 10e18;

    // ─── Identity ────────────────────────────────────────────────────────

    /// @notice True when this chain may set a delay below {MIN_DELAY}.
    bool public immutable TESTNET;
    /// @notice The read side (term average, linked rate, band), deployed by
    ///         this contract: a {RateReferenceReads}.
    address public immutable override READS;

    // ─── State ───────────────────────────────────────────────────────────

    address public guardian;
    uint64 public delay;

    Settings private _settings;

    uint32 public seriesCount;
    mapping(uint32 => Series) private _series;
    mapping(uint32 => SeriesConfig) private _config;
    mapping(uint32 => mapping(uint256 => Checkpoint)) private _hourly;
    mapping(uint32 => mapping(uint256 => Checkpoint)) private _daily;

    /// @inheritdoc IRateReference
    mapping(address => uint32) public newestSeries;
    /// @dev The series of an asset proposed and not yet opened; read through
    ///      {pendingSeries}, which leaves a lapsed one out.
    mapping(address => uint32) private _pendingSeries;

    /// @dev A source's borrowing index and when it was noted, one slot.
    struct Noted {
        uint128 index;
        uint64 at;
    }

    /// @dev The last index of each source, by series and the source's place in
    ///      the series' list.
    mapping(uint32 => mapping(uint256 => Noted)) private _noted;

    /// @notice Since when a source of an asset is muted, by
    ///         {sourceKey}(asset, source); 0 = not muted.
    mapping(bytes32 => uint64) public mutedAt;
    /// @dev The asset a source key belongs to, for the unmute event.
    mapping(bytes32 => address) private _unmuteAsset;

    struct Pending {
        bytes32 value;
        uint64 executableAt;
        /// @dev The owner epoch it was proposed in ({OwnerEpoch}).
        uint64 askedIn;
    }

    mapping(bytes32 => Pending) private _pending;

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    error NotOwnerOrGuardian(address caller);
    error RenounceDisabled();
    error DelayOutOfRange(uint256 delay, uint256 min, uint256 max);
    error InvalidChange(Kind kind, bytes32 subject, bytes32 value);
    error ChangePending(Kind kind, bytes32 subject);
    error NothingPending(Kind kind, bytes32 subject);
    error NotReady(Kind kind, bytes32 subject, uint64 executableAt);
    error InvalidSeriesConfig(uint8 field);
    error SeriesPendingForAsset(address asset, uint32 seriesId);
    /// @notice The proposal could not note three sources of the series, or one
    ///         of them is muted; `outcome` says which.
    error NoStartingReference(address asset, Outcome outcome);
    /// @notice The market of the source at `position` answers an index its own
    ///         second getter does not bear out.
    error SourceNotConfirmed(address asset, uint256 position);
    error NoReference(address asset);
    error SeriesNotWarm(uint32 seriesId, uint64 lastUpdate, bool holding);
    error WindowOutOfRange(uint256 window);
    error UnknownSource(address asset, bytes32 sourceKey);
    /// @notice Too little gas was left to give a source read its whole
    ///         budget. Raise the transaction's gas limit; nothing was read.
    error UpdateOutOfGas();

    // ─── Construction ────────────────────────────────────────────────────

    /// @param owner_    The chain's admin (the Timelock takes it at handover).
    /// @param guardian_ The Pauser Safe.
    /// @param delay_    The starting delay, within the chain's bounds.
    constructor(address owner_, address guardian_, uint64 delay_) Ownable(owner_) {
        if (guardian_ == address(0)) revert ZeroAddress();
        TESTNET = TestnetChains.isTestnet(block.chainid);
        READS = address(new RateReferenceReads(this));
        _checkDelay(delay_);
        delay = delay_;
        guardian = guardian_;
        emit GuardianSet(address(0), guardian_);
        emit DelaySet(0, delay_);
        _settings = Settings({
            stalenessIntervals: 3,
            shortWindow: 24 hours,
            mediumWindow: 7 days,
            longWindow: 30 days,
            unusualDistanceBps: 500,
            bandAboveBps: 15_000,
            bandBelowBps: 5_000,
            bandMinDistanceBps: 200,
            weightsBps: [uint16(10_000), 7_500, 5_000, 2_500, 1_000]
        });
    }

    // ─── The update ──────────────────────────────────────────────────────

    /// @notice Update the series of `asset` that are written: the newest
    ///         and a proposed one waiting to open. Anyone may call. A series
    ///         updated less than its minimum spacing ago is left as it is.
    function update(address asset) external {
        uint32 n = newestSeries[asset];
        uint32 p = pendingSeries(asset);
        if (n == 0 && p == 0) revert NoReference(asset);
        if (n != 0) _updateSeries(n);
        if (p != 0) _updateSeries(p);
    }

    /// @dev One series: accrue the reference in force, read the sources and
    ///      note their indexes, ask the quorum, bound the new figure, store
    ///      it, checkpoint.
    function _updateSeries(uint32 id) private {
        Series storage s = _series[id];
        SeriesConfig storage c = _config[id];
        uint256 dt = block.timestamp - s.lastUpdate;
        if (dt < c.minSpacing) return;
        bool live_ = s.state == SeriesState.Live;

        // 1. Accrue the reference that was in force (a pending series has no
        //    index yet).
        if (live_) {
            uint256 held;
            (s.index, held,,) = _accrued(s, c);
            // safe: held seconds since the series opened.
            // forge-lint: disable-next-line(unsafe-typecast)
            s.held = uint64(held);
        }

        // 2. The readings since the last update, and the quorum.
        (uint256[] memory readings, ReadState[] memory states, uint256[] memory indexes,) = _readSources(id, s, c);
        _note(id, s, indexes);
        (Outcome outcome, uint256 median) = _quorum(readings, states, c.toleranceBps);

        // 3. Bound and store.
        bool stepLimited;
        bool ceilingApplied;
        if (outcome == Outcome.Accepted) {
            uint256 next = median;
            uint256 ceiling = uint256(c.ceilingBps) * BPS;
            if (next > ceiling) {
                next = ceiling;
                ceilingApplied = true;
            }
            uint256 counted = dt < c.interval ? dt : c.interval;
            uint256 maxStep = uint256(c.stepBpsPerHour) * BPS * counted / 1 hours;
            uint256 prev = s.referenceRate;
            // A series' first figure has none before it to step from.
            if (prev == 0) {
                // `next` stands.
            } else if (next > prev + maxStep) {
                next = prev + maxStep;
                stepLimited = true;
            } else if (prev > next + maxStep) {
                next = prev - maxStep;
                stepLimited = true;
            }
            // safe: `next` is at most the ceiling, itself below 1e18.
            // forge-lint: disable-next-line(unsafe-typecast)
            s.referenceRate = uint128(next);
            s.holding = false;
            s.holdingSince = 0;
        } else if (!s.holding) {
            s.holding = true;
            uint64 since = _mutedSince(s.asset, c);
            s.holdingSince = since != 0 ? since : uint64(block.timestamp);
        }
        s.lastUpdate = uint64(block.timestamp);

        emit SeriesUpdated(
            s.asset, id, readings, states, outcome, median, s.referenceRate, stepLimited, ceilingApplied, s.index, s.held
        );

        // 4. Checkpoints, for a series that has an index.
        if (live_) _checkpoint(id, s);
    }

    /// @dev A series carried to now at the reference in force, as its next
    ///      update carries it. The one rule of what counts as held: all of the
    ///      time since the last update while the reference holds, else what
    ///      lies beyond one interval of it (nobody observed that) or since a
    ///      source was muted, whichever began first.
    function _accrued(Series storage s, SeriesConfig storage c)
        private
        view
        returns (uint256 index, uint256 held, bool holding, uint64 holdingSince)
    {
        uint256 dt = block.timestamp - s.lastUpdate;
        index = s.index + uint256(s.referenceRate) * dt;
        (holding, holdingSince) = (s.holding, s.holdingSince);
        uint256 over = dt;
        if (!holding) {
            uint256 interval = c.interval;
            over = dt > interval ? dt - interval : 0;
            holdingSince = _mutedSince(s.asset, c);
            if (holdingSince != 0) {
                holding = true;
                // The last update found every source unmuted, so the mute is
                // no earlier than it.
                uint256 sinceMute = block.timestamp - holdingSince;
                if (sinceMute > over) over = sinceMute;
            }
        }
        held = uint256(s.held) + over;
    }

    /// @dev When the first of the series' sources muted now was muted; 0 =
    ///      none is.
    function _mutedSince(address asset, SeriesConfig storage c) private view returns (uint64 since) {
        uint256 n = c.sources.length;
        for (uint256 i; i < n; ++i) {
            uint64 at = mutedAt[sourceKey(asset, c.sources[i])];
            if (at != 0 && (since == 0 || at < since)) since = at;
        }
    }

    /// @dev Read every source of a series that is not muted, as of now. The
    ///      one place where two indexes become a rate.
    /// @return readings  The annual rate each market charged since the series'
    ///                   indexes were last noted; 0 where it gives none.
    /// @return states    What each source gave.
    /// @return indexes   The index to note now for each source; 0 = none.
    /// @return disputed  One more than the place of the last source whose own
    ///                   second getter does not bear its index out; 0 = none.
    function _readSources(uint32 id, Series storage s, SeriesConfig storage c)
        private
        view
        returns (uint256[] memory readings, ReadState[] memory states, uint256[] memory indexes, uint256 disputed)
    {
        uint256 n = c.sources.length;
        readings = new uint256[](n);
        states = new ReadState[](n);
        indexes = new uint256[](n);
        address asset = s.asset;
        uint64 notedAt = s.notedAt;
        for (uint256 i; i < n; ++i) {
            Source memory src = c.sources[i];
            if (mutedAt[sourceKey(asset, src)] != 0) {
                states[i] = ReadState.Muted;
                continue;
            }
            states[i] = ReadState.Failed;
            (bool ok, uint256 index) = _ask(src.reader, abi.encodeCall(IRateSourceReader.readIndex, (asset, src.market, src.marketAssetId)), 64);
            if (!ok || index == 0 || index > type(uint128).max) continue;
            Noted memory last = _noted[id][i];
            // Only an index noted at the series' last update covers the same
            // time as the others.
            bool carried = last.index != 0 && last.at == notedAt && notedAt < block.timestamp;
            if (carried && index > last.index) {
                // No overflow: 128 bits, and under 90 for the two factors.
                uint256 r = ((index - last.index) * 1e18 * 365 days) / (uint256(last.index) * (block.timestamp - notedAt));
                if (r != 0 && r <= MAX_READING) {
                    states[i] = ReadState.Live;
                    readings[i] = r;
                    indexes[i] = index;
                    continue;
                }
            }
            // No reading: start this source anew from an index its market
            // bears out twice.
            (ok,) = _ask(src.reader, abi.encodeCall(IRateSourceReader.confirmsIndex, (asset, src.market, src.marketAssetId, index)), 32);
            if (!ok) {
                disputed = i + 1;
                continue;
            }
            indexes[i] = index;
            if (!carried) states[i] = ReadState.Noted;
        }
    }

    /// @dev Keep the indexes just read, all at this moment.
    function _note(uint32 id, Series storage s, uint256[] memory indexes) private {
        for (uint256 i; i < indexes.length; ++i) {
            if (indexes[i] == 0) continue;
            // safe: {_readSources} refuses an index above 128 bits.
            // forge-lint: disable-next-line(unsafe-typecast)
            _noted[id][i] = Noted({index: uint128(indexes[i]), at: uint64(block.timestamp)});
        }
        s.notedAt = uint64(block.timestamp);
    }

    /// @dev What the readings decide, and their median (0 unless accepted). A
    ///      muted source holds the whole series.
    function _quorum(uint256[] memory readings, ReadState[] memory states, uint256 toleranceBps)
        private
        pure
        returns (Outcome, uint256)
    {
        uint256 n = readings.length;
        uint256[] memory ok = new uint256[](n);
        uint256 count;
        for (uint256 i; i < n; ++i) {
            if (states[i] == ReadState.Muted) return (Outcome.HeldMuted, 0);
            if (states[i] == ReadState.Live) ok[count++] = readings[i];
        }
        if (count < MIN_SOURCES) return (Outcome.HeldFewReadings, 0);
        _sort(ok, count);
        uint256 m = count % 2 == 1 ? ok[count / 2] : (ok[count / 2 - 1] + ok[count / 2]) / 2;
        uint256 agreeing;
        for (uint256 i; i < count; ++i) {
            uint256 d = ok[i] > m ? ok[i] - m : m - ok[i];
            if (d <= toleranceBps * BPS) ++agreeing;
        }
        // More than half of the sources NAMED, so at least one sound source
        // always bears the figure out while most of them are sound.
        if (agreeing * 2 <= n) return (Outcome.HeldNoAgreement, 0);
        return (Outcome.Accepted, m);
    }

    /// @dev One question to a reader, by the price guard's safe read
    ///      ({LibSafeRead}, #4003): a revert or a reply of any other shape or
    ///      length is a failed read, never a revert of the update. The first
    ///      word of the reply says whether there is an answer (1), the second,
    ///      where one is asked for, is the figure.
    ///      Each question gets exactly {SOURCE_READ_GAS}, and the update
    ///      refuses to start one it cannot give that much, so whoever sends an
    ///      update cannot starve a source into reading as failed and hold the
    ///      reference with a chosen gas limit (the #3504 rule, as the price
    ///      guard's reads keep it).
    function _ask(address reader, bytes memory question, uint256 len) private view returns (bool ok, uint256 figure) {
        if (gasleft() < SOURCE_READ_GAS * 64 / 63 + READ_OVERHEAD_GAS) revert UpdateOutOfGas();
        (bool read, bytes memory ret) = LibSafeRead.read(reader, question, SOURCE_READ_GAS, len);
        if (!read || uint256(LibSafeRead.word(ret, 0)) != 1) return (false, 0);
        return (true, len == 64 ? uint256(LibSafeRead.word(ret, 1)) : 1);
    }

    /// @dev Insertion sort of the first `n` entries (n <= 5).
    function _sort(uint256[] memory a, uint256 n) private pure {
        for (uint256 i = 1; i < n; ++i) {
            uint256 v = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > v) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = v;
        }
    }

    /// @dev The first update in a UTC hour, and in a UTC day, records a
    ///      checkpoint that names the one before it.
    function _checkpoint(uint32 id, Series storage s) private {
        uint256 hour = block.timestamp / 1 hours;
        if (_hourly[id][hour].at == 0) {
            _hourly[id][hour] = Checkpoint({index: s.index, held: s.held, at: uint64(block.timestamp), prev: s.lastHour});
            s.lastHour = uint64(hour);
            emit HourCheckpointed(id, hour, s.index, s.held);
        }
        uint256 day = block.timestamp / 1 days;
        if (_daily[id][day].at == 0) {
            _daily[id][day] = Checkpoint({index: s.index, held: s.held, at: uint64(block.timestamp), prev: s.lastDay});
            s.lastDay = uint64(day);
            emit DayCheckpointed(id, day, s.index, s.held);
        }
    }

    // ─── Series ──────────────────────────────────────────────────────────

    /// @notice Propose a new series for `asset`: its first, or a new
    ///         configuration. The sources' indexes are noted now: at least
    ///         three must answer, none may be muted, and none may answer an
    ///         index its own market does not bear out. The updates from here
    ///         on measure the figure it opens with. Refused while another
    ///         series of the asset is pending; one whose opening lapsed, or
    ///         that an earlier owner proposed, is cancelled here.
    /// @return id The proposed series.
    function proposeSeries(address asset, SeriesConfig calldata cfg) external onlyOwner returns (uint32 id) {
        if (asset == address(0)) revert ZeroAddress();
        uint32 waiting = _pendingSeries[asset];
        if (waiting != 0) {
            if (pendingSeries(asset) != 0) revert SeriesPendingForAsset(asset, waiting);
            _cancelSeries(asset, waiting);
        }
        _validateConfig(cfg);

        id = ++seriesCount;
        SeriesConfig storage c = _config[id];
        for (uint256 i; i < cfg.sources.length; ++i) {
            c.sources.push(cfg.sources[i]);
        }
        c.interval = cfg.interval;
        c.minSpacing = cfg.minSpacing;
        c.stepBpsPerHour = cfg.stepBpsPerHour;
        c.toleranceBps = cfg.toleranceBps;
        c.ceilingBps = cfg.ceilingBps;

        Series storage s = _series[id];
        s.asset = asset;
        s.state = SeriesState.Pending;
        // No figure yet: it holds, so it can't be opened, until an update
        // agrees on the first one.
        s.holding = true;
        s.holdingSince = uint64(block.timestamp);
        s.lastUpdate = uint64(block.timestamp);
        _noteFirst(id, s, c);
        _pendingSeries[asset] = id;

        uint64 at = _propose(Kind.OpenSeries, _w(asset), bytes32(uint256(id)));
        emit SeriesProposed(asset, id, cfg, at);
    }

    /// @dev Note a proposed series' indexes: three or more, none muted, none
    ///      disputed by its own market.
    function _noteFirst(uint32 id, Series storage s, SeriesConfig storage c) private {
        (, ReadState[] memory states, uint256[] memory indexes, uint256 disputed) = _readSources(id, s, c);
        if (disputed != 0) revert SourceNotConfirmed(s.asset, disputed - 1);
        uint256 count;
        for (uint256 i; i < states.length; ++i) {
            if (states[i] == ReadState.Muted) revert NoStartingReference(s.asset, Outcome.HeldMuted);
            if (indexes[i] != 0) ++count;
        }
        if (count < MIN_SOURCES) revert NoStartingReference(s.asset, Outcome.HeldFewReadings);
        _note(id, s, indexes);
    }

    function _validateConfig(SeriesConfig calldata cfg) private view {
        uint256 n = cfg.sources.length;
        if (n < MIN_SOURCES || n > MAX_SOURCES) revert InvalidSeriesConfig(0);
        for (uint256 i; i < n; ++i) {
            Source calldata a = cfg.sources[i];
            if (a.reader.code.length == 0 || a.market == address(0)) revert InvalidSeriesConfig(1);
            // One market is one source, whichever reader asks it.
            for (uint256 j; j < i; ++j) {
                Source calldata b = cfg.sources[j];
                if (a.market == b.market && a.marketAssetId == b.marketAssetId) revert InvalidSeriesConfig(2);
            }
        }
        if (cfg.interval < INTERVAL_MIN || cfg.interval > INTERVAL_MAX) revert InvalidSeriesConfig(3);
        if (cfg.minSpacing < MIN_SPACING_MIN || cfg.minSpacing > cfg.interval) revert InvalidSeriesConfig(4);
        if (cfg.stepBpsPerHour < STEP_BPS_MIN || cfg.stepBpsPerHour > STEP_BPS_MAX) revert InvalidSeriesConfig(5);
        if (cfg.toleranceBps < TOLERANCE_BPS_MIN || cfg.toleranceBps > TOLERANCE_BPS_MAX) {
            revert InvalidSeriesConfig(6);
        }
        if (cfg.ceilingBps == 0 || cfg.ceilingBps > CEILING_BPS_MAX) revert InvalidSeriesConfig(7);
    }

    /// @dev Open a pending series: it becomes the asset's newest, its index
    ///      starts at zero, and the previous newest's index and held time
    ///      now are kept so a long window may continue into it. The previous
    ///      newest is retired in the same step: no longer written.
    ///      The pending series must have been kept current through the
    ///      delay (#3782 review): its last update agreed and is within the
    ///      staleness limit. Otherwise opening would stamp an old reading as
    ///      fresh, since the index starts from this moment. A series no update
    ///      has given a figure yet is holding, so it is refused here too.
    function _openSeries(address asset, uint32 id) private {
        if (_pendingSeries[asset] != id) revert InvalidChange(Kind.OpenSeries, _w(asset), bytes32(uint256(id)));
        Series storage s = _series[id];
        (,, bool holding,) = _accrued(s, _config[id]);
        if (holding || block.timestamp - s.lastUpdate > _staleAfter(id)) {
            revert SeriesNotWarm(id, s.lastUpdate, holding);
        }
        uint32 prev = newestSeries[asset];
        if (prev != 0) {
            Series storage p = _series[prev];
            (uint256 idx, uint256 held,,) = _accrued(p, _config[prev]);
            s.prevIndexAtOpen = idx;
            // safe: held seconds since the previous series opened.
            // forge-lint: disable-next-line(unsafe-typecast)
            s.prevHeldAtOpen = uint64(held);
            s.prev = prev;
            p.state = SeriesState.Replaced;
        }
        s.state = SeriesState.Live;
        s.openedAt = uint64(block.timestamp);
        s.lastUpdate = uint64(block.timestamp);
        _pendingSeries[asset] = 0;
        newestSeries[asset] = id;
        _checkpoint(id, s);
        emit SeriesOpened(asset, id, prev);
        if (prev != 0) emit SeriesRetired(asset, prev);
    }

    /// @notice The series of `asset` proposed and waiting to open; 0 when there
    ///         is none, when its opening has lapsed, or when an earlier owner
    ///         proposed it.
    function pendingSeries(address asset) public view returns (uint32) {
        return _isWaiting(_pending[_id(Kind.OpenSeries, _w(asset))]) ? _pendingSeries[asset] : 0;
    }

    /// @dev End a series that never opened.
    function _cancelSeries(address asset, uint32 id) private {
        _series[id].state = SeriesState.Cancelled;
        _pendingSeries[asset] = 0;
        emit SeriesCancelled(asset, id);
    }

    // ─── Mutes ───────────────────────────────────────────────────────────

    /// @notice The key a source of `asset` is muted under.
    function sourceKey(address asset, Source memory src) public pure returns (bytes32) {
        return keccak256(abi.encode(asset, src.reader, src.market, src.marketAssetId));
    }

    /// @notice Mute a source of `asset` at once: every series that lists it
    ///         holds. Stop-only. It also cancels a pending unmute of it, even
    ///         one already due; unmuting is a new proposal that waits the
    ///         delay.
    function mute(address asset, Source calldata src) external onlyOwnerOrGuardian {
        bytes32 k = sourceKey(asset, src);
        _cancelPending(Kind.Unmute, k);
        if (mutedAt[k] != 0) return;
        mutedAt[k] = uint64(block.timestamp);
        emit SourceMuted(asset, k, msg.sender);
    }

    /// @notice Propose unmuting a muted source of `asset`; it waits the delay.
    function proposeUnmute(address asset, Source calldata src) external onlyOwner {
        bytes32 k = sourceKey(asset, src);
        if (mutedAt[k] == 0) revert UnknownSource(asset, k);
        _unmuteAsset[k] = asset;
        _propose(Kind.Unmute, k, bytes32(uint256(1)));
    }

    // ─── Delayed changes ─────────────────────────────────────────────────

    /// @notice The pending change to (`kind`, `subject`); `executableAt` 0 =
    ///         none, as for one that has lapsed or that an earlier owner
    ///         proposed.
    function pendingChange(Kind kind, bytes32 subject) external view returns (bytes32 value, uint64 executableAt) {
        Pending storage p = _pending[_id(kind, subject)];
        if (!_isWaiting(p)) return (0, 0);
        return (p.value, p.executableAt);
    }

    /// @notice The last moment the change asked for at (`kind`, `subject`) can
    ///         be applied: fixed when it is asked for, whatever becomes of the
    ///         delay, and still answered once it has passed. 0 = none, or one
    ///         an earlier owner asked for.
    function lapsesAt(Kind kind, bytes32 subject) external view returns (uint256) {
        Pending storage p = _pending[_id(kind, subject)];
        return _ofThisOwner(p.askedIn) ? LibChangeLapse.lapsesAt(p.executableAt) : 0;
    }

    /// @notice Propose a change of a platform setting or a lower delay. A
    ///         series opens through {proposeSeries}, an unmute through
    ///         {proposeUnmute}. Checked now and again at execution.
    function proposeChange(Kind kind, bytes32 value) external onlyOwner {
        if (kind >= Kind.OpenSeries) revert InvalidChange(kind, bytes32(0), value);
        _propose(kind, bytes32(0), value);
    }

    /// @notice Apply a pending change whose delay has passed, within the 14
    ///         days after that. Anyone may call.
    function executeChange(Kind kind, bytes32 subject) external {
        bytes32 key = _id(kind, subject);
        Pending storage p = _pending[key];
        uint64 at = p.executableAt;
        if (at == 0) revert NothingPending(kind, subject);
        _requireThisOwner(p.askedIn);
        if (block.timestamp < at) revert NotReady(kind, subject, at);
        LibChangeLapse.requireOpen(at);
        bytes32 value = p.value;
        _endPending(key);
        if (kind == Kind.OpenSeries) {
            // safe: a series id written by {proposeSeries}.
            // forge-lint: disable-next-line(unsafe-typecast)
            _openSeries(address(uint160(uint256(subject))), uint32(uint256(value)));
        } else if (kind == Kind.Unmute) {
            mutedAt[subject] = 0;
            emit SourceUnmuted(_unmuteAsset[subject], subject);
        } else if (kind == Kind.Delay) {
            uint64 d = uint64(uint256(value));
            emit DelaySet(delay, d);
            delay = d;
        } else {
            _validate(kind, value);
            _apply(kind, value);
        }
        emit ChangeExecuted(kind, subject, value);
    }

    /// @notice Cancel a pending change. The owner or the guardian; a cancel
    ///         only ever refuses a change. Cancelling a series' opening
    ///         cancels the series.
    function cancelChange(Kind kind, bytes32 subject) external onlyOwnerOrGuardian {
        if (!_cancelPending(kind, subject)) revert NothingPending(kind, subject);
        if (kind == Kind.OpenSeries) {
            address asset = address(uint160(uint256(subject)));
            _cancelSeries(asset, _pendingSeries[asset]);
        }
    }

    /// @notice Raise the delay at once: a longer wait only tightens. A lower
    ///         delay still waiting ends here.
    function raiseDelay(uint64 newDelay) external onlyOwner {
        if (newDelay <= delay) revert DelayOutOfRange(newDelay, uint256(delay) + 1, MAX_DELAY);
        _checkDelay(newDelay);
        _cancelPending(Kind.Delay, bytes32(0));
        emit DelaySet(delay, newDelay);
        delay = newDelay;
    }

    /// @notice Set the guardian. Owner only.
    function setGuardian(address next) external onlyOwner {
        if (next == address(0)) revert ZeroAddress();
        emit GuardianSet(guardian, next);
        guardian = next;
    }

    /// @notice Disabled: with no owner no series could ever open again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    modifier onlyOwnerOrGuardian() {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        _;
    }

    function _propose(Kind kind, bytes32 subject, bytes32 value) private returns (uint64 at) {
        bytes32 key = _id(kind, subject);
        Pending storage p = _pending[key];
        if (_isWaiting(p)) revert ChangePending(kind, subject);
        if (kind == Kind.Delay) {
            uint256 d = uint256(value);
            if (d >= delay) revert InvalidChange(kind, subject, value);
            _checkDelay(uint64(d));
        } else if (kind < Kind.OpenSeries) {
            _validate(kind, value);
        }
        at = uint64(block.timestamp) + delay;
        _endPending(key);
        p.value = value;
        p.executableAt = at;
        p.askedIn = _openWait();
        emit ChangeProposed(kind, subject, value, at);
    }

    /// @dev Whether a change still waits: neither lapsed nor an earlier
    ///      owner's. The one question every read of a waiting change asks.
    function _isWaiting(Pending storage p) private view returns (bool) {
        return LibChangeLapse.waiting(p.executableAt) && _ofThisOwner(p.askedIn);
    }

    /// @dev Drop a pending change, even one already due. Whether the owner in
    ///      force had one.
    function _cancelPending(Kind kind, bytes32 subject) private returns (bool found) {
        found = _endPending(_id(kind, subject));
        if (found) emit ChangeCancelled(kind, subject, msg.sender);
    }

    /// @dev Clear a row, whatever became of its change. Whether it was one of
    ///      the owner in force, whose count ({waitingChanges}) it leaves.
    function _endPending(bytes32 key) private returns (bool counted) {
        Pending storage p = _pending[key];
        counted = p.executableAt != 0 && _ofThisOwner(p.askedIn);
        if (counted) _closeWait();
        delete _pending[key];
    }

    function _checkDelay(uint64 d) private view {
        uint64 min = TESTNET ? 0 : MIN_DELAY;
        if (d < min || d > MAX_DELAY) revert DelayOutOfRange(d, min, MAX_DELAY);
    }

    /// @dev The bounds of every platform setting (design section 7 and
    ///      #3713 sections 3, 5, 6).
    function _validate(Kind kind, bytes32 value) private pure {
        uint256 v = uint256(value);
        bool ok;
        if (kind == Kind.StalenessIntervals) ok = v >= 2 && v <= 12;
        else if (kind == Kind.ShortWindow) ok = v >= 12 hours && v <= CONTINUE_ABOVE;
        else if (kind == Kind.MediumWindow) ok = v >= 3 days && v <= 14 days;
        else if (kind == Kind.LongWindow) ok = v >= 14 days && v <= 60 days;
        else if (kind == Kind.UnusualDistanceBps) ok = v >= 200 && v <= 1500;
        else if (kind == Kind.BandAboveBps) ok = v >= 11_000 && v <= 30_000;
        else if (kind == Kind.BandBelowBps) ok = v >= 2_000 && v <= 9_000;
        else if (kind == Kind.BandMinDistanceBps) ok = v >= 50 && v <= 1_000;
        else if (kind == Kind.WeightTable) ok = _weightsValid(v);
        if (!ok) revert InvalidChange(kind, bytes32(0), value);
    }

    /// @dev Five 16-bit weights, row 0 in the low bits, each at most 100%
    ///      and never rising with the term; the first row (7 days) is 100%.
    function _weightsValid(uint256 v) private pure returns (bool) {
        if (v >> (16 * ROWS) != 0) return false;
        uint256 last = 10_000;
        for (uint256 i; i < ROWS; ++i) {
            uint256 w = (v >> (16 * i)) & 0xffff;
            if (w > last) return false;
            if (i == 0 && w != 10_000) return false;
            last = w;
        }
        return true;
    }

    function _apply(Kind kind, bytes32 value) private {
        uint256 v = uint256(value);
        Settings storage st = _settings;
        // safe: every value below is range-checked by `_validate`.
        // forge-lint: disable-start(unsafe-typecast)
        if (kind == Kind.StalenessIntervals) st.stalenessIntervals = uint8(v);
        else if (kind == Kind.ShortWindow) st.shortWindow = uint32(v);
        else if (kind == Kind.MediumWindow) st.mediumWindow = uint32(v);
        else if (kind == Kind.LongWindow) st.longWindow = uint32(v);
        else if (kind == Kind.UnusualDistanceBps) st.unusualDistanceBps = uint16(v);
        else if (kind == Kind.BandAboveBps) st.bandAboveBps = uint16(v);
        else if (kind == Kind.BandBelowBps) st.bandBelowBps = uint16(v);
        else if (kind == Kind.BandMinDistanceBps) st.bandMinDistanceBps = uint16(v);
        else if (kind == Kind.WeightTable) {
            for (uint256 i; i < ROWS; ++i) {
                st.weightsBps[i] = uint16((v >> (16 * i)) & 0xffff);
            }
        }
        // forge-lint: disable-end(unsafe-typecast)
    }

    function _id(Kind kind, bytes32 subject) private pure returns (bytes32) {
        return keccak256(abi.encode(kind, subject));
    }

    function _w(address a) private pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @dev The staleness limit of a series: the platform's count of its
    ///      own update intervals.
    function _staleAfter(uint32 id) private view returns (uint256) {
        return uint256(_settings.stalenessIntervals) * _config[id].interval;
    }

    /// @inheritdoc IRateReference
    function averaged(address asset, uint256 window)
        public
        view
        returns (bool available, uint256 rate1e18, AvgReason reason)
    {
        if (window < MIN_WINDOW || window > LONG_TERM_WINDOW) revert WindowOutOfRange(window);
        uint32 id = newestSeries[asset];
        if (id == 0) return (false, 0, AvgReason.NoSeries);
        Series storage s = _series[id];
        if (block.timestamp - s.lastUpdate > _staleAfter(id)) return (false, 0, AvgReason.Stale);
        if (block.timestamp <= window) return (false, 0, AvgReason.NoCheckpoint);
        uint256 t = block.timestamp - window;
        (uint256 idxNow, uint256 heldNow,,) = _accrued(s, _config[id]);

        bool found;
        Checkpoint memory cp;
        uint256 dIdx;
        uint256 dHeld;
        if (s.openedAt <= t) {
            (found, cp) = _find(id, t);
            if (found) {
                dIdx = idxNow - cp.index;
                dHeld = heldNow - cp.held;
            }
        } else if (window > CONTINUE_ABOVE) {
            // A long read continues back through the asset's earlier series
            // until it reaches the one in force at `t`. Each series' index
            // and held time start at zero at its open, so the growth carried
            // across a boundary is the predecessor's total at that moment.
            uint256 carriedIdx = idxNow;
            uint256 carriedHeld = heldNow;
            Series storage cur = s;
            for (uint256 hop; hop < MAX_CONTINUE_HOPS && cur.prev != 0; ++hop) {
                carriedIdx += cur.prevIndexAtOpen;
                carriedHeld += cur.prevHeldAtOpen;
                uint32 p = cur.prev;
                cur = _series[p];
                if (cur.openedAt <= t) {
                    (found, cp) = _find(p, t);
                    if (found) {
                        dIdx = carriedIdx - cp.index;
                        dHeld = carriedHeld - cp.held;
                    }
                    break;
                }
            }
        }
        if (!found) return (false, 0, AvgReason.NoCheckpoint);
        uint256 age = block.timestamp - cp.at;
        if (age > 2 * window) return (false, 0, AvgReason.NoCheckpoint);
        if (dHeld * 2 > window) return (false, 0, AvgReason.TooMuchHeld);
        return (true, dIdx / age, AvgReason.Ok);
    }

    /// @dev The newest checkpoint of series `id` at or before `t`: from the
    ///      hour slots back across one longest update interval, else, after a
    ///      longer silence, from the last day that has one. Bounded reads; the
    ///      caller refuses a find older than twice the window.
    function _find(uint32 id, uint256 t) private view returns (bool found, Checkpoint memory c) {
        mapping(uint256 => Checkpoint) storage hourly = _hourly[id];
        uint256 slot = t / 1 hours;
        for (uint256 k; k < HOUR_SEARCH_SLOTS && k <= slot; ++k) {
            c = hourly[slot - k];
            if (c.at != 0) return _atOrBefore(hourly, c, t);
        }
        uint256 day = t / 1 days;
        for (uint256 k; k < DAY_SEARCH_SLOTS && k <= day; ++k) {
            Checkpoint memory first = _daily[id][day - k];
            if (first.at == 0) continue;
            // A day's first update is its hour's first too, so the hour slots
            // hold it, and every later one of that day up to `t`.
            uint256 floor = uint256(first.at) / 1 hours;
            if (first.at > t) return _atOrBefore(hourly, hourly[floor], t);
            uint256 last = (day - k) * 24 + 23;
            if (last > slot) last = slot;
            while (last > floor && hourly[last].at == 0) --last;
            return (true, hourly[last]);
        }
        return (false, c);
    }

    /// @dev `c`, or the checkpoint before it when `c` was written in `t`'s own
    ///      slot but after `t`: that one is in an earlier slot, so at or
    ///      before `t`.
    function _atOrBefore(mapping(uint256 => Checkpoint) storage hourly, Checkpoint memory c, uint256 t)
        private
        view
        returns (bool, Checkpoint memory)
    {
        if (c.at > t) c = hourly[c.prev];
        return (c.at != 0 && c.at <= t, c);
    }

    /// @notice A series' measured state, as its last update left it.
    function seriesOf(uint32 id) external view returns (Series memory) {
        return _series[id];
    }

    /// @notice A series' fixed configuration.
    function configOf(uint32 id) external view returns (SeriesConfig memory) {
        return _config[id];
    }

    /// @inheritdoc IRateReference
    function accrued(uint32 id)
        external
        view
        override
        returns (uint256 index, uint256 held, bool holding, uint64 holdingSince)
    {
        return _accrued(_series[id], _config[id]);
    }

    /// @notice Series `id`'s checkpoint for UTC hour `hour` (`at` 0 = none).
    function hourCheckpoint(uint32 id, uint256 hour) external view returns (Checkpoint memory) {
        return _hourly[id][hour];
    }

    /// @notice Series `id`'s checkpoint for UTC day `day` (`at` 0 = none).
    function dayCheckpoint(uint32 id, uint256 day) external view returns (Checkpoint memory) {
        return _daily[id][day];
    }

    /// @notice The platform settings.
    function settings() external view override returns (Settings memory) {
        return _settings;
    }

    /// @notice Each source of series `id` as an update now would see it: the
    ///         annual rate its market charged SINCE THE SERIES' LAST UPDATE,
    ///         not the rate of this moment, and its state.
    function sourceReadings(uint32 id) external view returns (uint256[] memory readings, ReadState[] memory states) {
        (readings, states,,) = _readSources(id, _series[id], _config[id]);
    }
}
