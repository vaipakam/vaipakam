// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";
import {IPyth} from "../interfaces/IPyth.sol";
import {IRateReader} from "../interfaces/IRateReader.sol";
import {IVersionedFeedRegistry} from "../interfaces/IVersionedFeedRegistry.sol";
import {PriceGuardPart} from "./PriceGuardPart.sol";
import {IPastFeeds} from "../interfaces/IPastFeeds.sol";
import {LibPriceRoute} from "./LibPriceRoute.sol";
import {LibSafeRead} from "./LibSafeRead.sol";

/**
 * @title  PriceGuardRules
 * @author Vaipakam Developer Team
 * @notice The rules a {PriceGuard} asks before it writes: whether a change
 *         of a setting is allowed, and whether a source of an asset's price
 *         is silent (#3640, PRC-353, PRC-357); and the reads of the settings
 *         themselves. It decides and reads only; the
 *         guard writes and announces. Split out of the guard to keep both
 *         under the contract size limit.
 * @dev    It holds no state and no owner, exactly as the {PriceGuardReader}:
 *         the guard pins it at construction and runs this code over its own
 *         storage inside a static call. Called directly, every entry refuses
 *         ({NotThroughGuard}). `PriceGuardReaderOpcodeTest` holds that the
 *         code can neither write, log, create, destroy nor delegate.
 */
contract PriceGuardRules is PriceGuardPart {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    /// @param id The numeraire identity of the guard these rules serve.
    constructor(Identity memory id) PriceGuardPart(id) {}

    // ─── The settings themselves ─────────────────────────────────────────
    // Reads the guard forwards here to keep itself under the size limit;
    // each answers exactly as the guard's own storage read did. They price
    // nothing, so the price reader does not carry them.

    /// @dev See {PriceGuard.stableRefSymbols}.
    function stableRefSymbols() external view throughGuard returns (bytes32[] memory out) {
        bytes32[] memory all = _stableRefSymbols.values();
        uint256 n;
        out = new bytes32[](all.length);
        for (uint256 i; i < all.length; ++i) {
            if (_cfg[_id(Kind.StableRef, all[i])] != bytes32(0)) out[n++] = all[i];
        }
        assembly ("memory-safe") {
            mstore(out, n)
        }
    }

    /// @dev See {IPastFeeds.pastFeeds}. The peg is the one around 1 of the
    ///      numeraire: a registered reference (another currency, a commodity)
    ///      says only where it stands now, not where it stood then, so an
    ///      answer near one is held to the shorter age.
    function pastFeeds(address asset)
        external
        view
        throughGuard
        returns (IPastFeeds.PastFeed memory own, IPastFeeds.PastFeed memory eth)
    {
        Ver memory v = _latest();
        if (asset == address(0) || _c(Kind.RateBinding, _w(asset), v) != bytes32(0)) return (own, eth);
        bool retail = padIsNumeraire();
        address direct = retail ? address(0) : _ca(Kind.AssetDirectFeed, _w(asset), v);
        LibPriceRoute.Route route = LibPriceRoute.routeOf(retail, direct, asset == _ca(Kind.Weth, 0, v));
        if (route == LibPriceRoute.Route.Direct) return (_pastFeed(direct, true, v), eth);
        // Every other price of an industrial guard is multiplied by a rate
        // between two currencies as well.
        if (!retail) return (own, eth);
        address anchor = _ethAnchorFeed(v);
        if (route == LibPriceRoute.Route.Weth) return (_pastFeed(anchor, false, v), eth);
        address registry = _ca(Kind.FeedRegistry, 0, v);
        if (registry == address(0)) return (own, eth);
        address feed = _registryFeed(registry, asset, PAD_DENOMINATOR, v);
        if (feed != address(0)) return (_pastFeed(feed, true, v), eth);
        feed = _registryFeed(registry, asset, ETH_DENOMINATOR, v);
        if (feed == address(0) || anchor == address(0)) return (own, eth);
        return (_pastFeed(feed, false, v), _pastFeed(anchor, false, v));
    }

    /// @dev `feed` with the limits {PriceGuardReader}'s freshness rule holds
    ///      its answers to. `peg`: whether that rule gives this feed the
    ///      longer age near a peg.
    function _pastFeed(address feed, bool peg, Ver memory v) private view returns (IPastFeeds.PastFeed memory p) {
        if (feed == address(0)) return p;
        bool read;
        (read, p.decimals) = _feedDecimals(feed);
        if (!read) revert PrimaryReadFailed(feed);
        p.feed = feed;
        uint256 set = uint256(_c(Kind.FeedMaxStaleness, _w(feed), v));
        // safe: both general limits fit 40 bits, and a smaller one does too.
        // forge-lint: disable-start(unsafe-typecast)
        p.maxAge = uint40(set != 0 && set < STABLE_STALENESS ? set : STABLE_STALENESS);
        p.maxAgeOffPeg = uint40(set != 0 && set < VOLATILE_STALENESS ? set : VOLATILE_STALENESS);
        p.minAnswer = int256(uint256(_c(Kind.FeedMinAnswer, _w(feed), v)));
        if (peg && p.decimals == 8) {
            // The widest distance whose share of the peg, cut down to whole
            // bps, is still inside the tolerance.
            int256 width = (USD_PEG_1E8 * int256(PEG_TOLERANCE_BPS + 1) - 1) / int256(uint256(BPS));
            (p.pegLow, p.pegHigh) = (USD_PEG_1E8 - width, USD_PEG_1E8 + width);
        }
        // forge-lint: disable-end(unsafe-typecast)
    }

    /// @dev See {PriceGuard.rateBindingOf}.
    function rateBindingOf(bytes32 hash) external view throughGuard returns (RateBinding memory) {
        return _rateBinding[hash];
    }

    /// @dev See {PriceGuard.rateStateOf}.
    function rateStateOf(address token, bytes32 hash) external view throughGuard returns (RateState memory) {
        return _rate[token][hash];
    }

    /// @dev See {PriceGuard.configAt}.
    function configAt(Kind kind, bytes32 subject, uint64 at) external view throughGuard returns (bytes32) {
        if (at == 0 || at > epoch) revert IPriceGuard.UnknownPriceVersion(at, 0);
        return _valueAt(_id(kind, subject), at);
    }

    // ─── A change of a setting ───────────────────────────────────────────

    /// @dev The one validation of a change, run at proposal and at execution
    ///      (a contract may lose its code in between only by self-destruct,
    ///      which no longer clears code; the second run guards a stale proposal).
    function validate(Kind kind, bytes32 subject, bytes32 value) external view throughGuard {
        uint256 v = uint256(value);
        if (kind == Kind.Delay) revert InvalidChange(kind, subject, value);
        bool keyed = kind == Kind.SecondarySource || kind == Kind.FeedMaxStaleness || kind == Kind.FeedMinAnswer
            || kind == Kind.StableRef || kind == Kind.AssetDirectFeed || kind == Kind.SecondaryEnabled
            || kind == Kind.RateBinding || kind == Kind.RateSourceEnabled || kind == Kind.CrossCheckFeed
            || kind == Kind.CrossCheckEnabled;
        if (!keyed && subject != bytes32(0)) revert InvalidChange(kind, subject, value);

        if (kind == Kind.PythFeedId) return;
        if (kind == Kind.FeedMinAnswer) {
            _requireAddress(kind, subject, value, subject, false);
            return;
        }
        if (kind == Kind.PythMaxStaleness) return _range(kind, subject, value, PYTH_MAX_STALENESS_MIN, PYTH_MAX_STALENESS_MAX);
        if (kind == Kind.PythMaxDeviationBps) {
            return _range(kind, subject, value, PYTH_MAX_DEVIATION_BPS_MIN, PYTH_MAX_DEVIATION_BPS_MAX);
        }
        if (kind == Kind.PythConfidenceMaxBps) {
            return _range(kind, subject, value, PYTH_CONFIDENCE_MAX_BPS_MIN, PYTH_CONFIDENCE_MAX_BPS_MAX);
        }
        if (kind == Kind.SecondaryMaxDeviationBps) {
            return _range(kind, subject, value, SECONDARY_MAX_DEVIATION_BPS_MIN, SECONDARY_MAX_DEVIATION_BPS_MAX);
        }
        if (kind == Kind.SecondaryMaxStaleness) {
            return _range(kind, subject, value, SECONDARY_MAX_STALENESS_MIN, SECONDARY_MAX_STALENESS_MAX);
        }
        if (kind == Kind.RateObservation) {
            return _range(kind, subject, value, RATE_OBSERVATION_MIN, RATE_OBSERVATION_MAX);
        }
        if (kind == Kind.SequencerUnknownCap) {
            return _range(kind, subject, value, SEQUENCER_UNKNOWN_CAP_MIN, SEQUENCER_UNKNOWN_CAP_MAX);
        }
        if (kind == Kind.CrossCheckReadingMaxAge) {
            return _range(kind, subject, value, CROSS_CHECK_READING_MAX_AGE_MIN, CROSS_CHECK_READING_MAX_AGE_MAX);
        }
        if (kind == Kind.CrossCheckNeedAfter) {
            return _range(kind, subject, value, CROSS_CHECK_NEED_AFTER_MIN, CROSS_CHECK_NEED_AFTER_MAX);
        }
        if (kind == Kind.CrossCheckWaitCap) {
            return _range(kind, subject, value, CROSS_CHECK_WAIT_CAP_MIN, CROSS_CHECK_WAIT_CAP_MAX);
        }
        if (kind == Kind.LastResortWait) {
            return _range(kind, subject, value, LAST_RESORT_WAIT_MIN, LAST_RESORT_WAIT_MAX);
        }
        if (kind == Kind.LastSaleLength) {
            return _range(kind, subject, value, LAST_SALE_LENGTH_MIN, LAST_SALE_LENGTH_MAX);
        }
        if (kind == Kind.LastSaleHalvings) {
            return _range(kind, subject, value, LAST_SALE_HALVINGS_MIN, LAST_SALE_HALVINGS_MAX);
        }
        if (kind == Kind.LongWait) return _range(kind, subject, value, LONG_WAIT_MIN, LONG_WAIT_MAX);
        if (kind == Kind.CrossCheckFeed || kind == Kind.CrossCheckEnabled) {
            // subject = an asset; the feed id may be any value (0 removes it),
            // an unmute only 1.
            _requireAddress(kind, subject, value, subject, false);
            if (kind == Kind.CrossCheckEnabled && v != 1) revert InvalidChange(kind, subject, value);
            return;
        }
        if (kind == Kind.FeedMaxStaleness) {
            _requireAddress(kind, subject, value, subject, false);
            // 0 removes the override; a set override may only be tighter
            // than the stable ceiling, which always applies on top.
            if (v > STABLE_STALENESS) revert InvalidChange(kind, subject, value);
            return;
        }
        if (kind == Kind.SecondaryEnabled) {
            if (uint256(subject) > uint256(type(Source).max) || v != 1) revert InvalidChange(kind, subject, value);
            return;
        }
        if (kind == Kind.RateSourceEnabled) {
            if (uint256(subject) > type(uint160).max || v != 1) revert InvalidChange(kind, subject, value);
            return;
        }
        if (kind == Kind.PriceFloor) {
            // Only the current version, and only upwards (#3437).
            (uint64 g, uint64 r) = priceVersion();
            if (v != (uint256(g) << 64 | r) || (g == _floorGuardEpoch && r == _floorRegistryEpoch)) {
                revert InvalidChange(kind, subject, value);
            }
            return;
        }
        if (kind == Kind.RateBinding) return _validateRateBinding(subject, value);

        // Every remaining kind sets an address.
        if (v > type(uint160).max) revert InvalidChange(kind, subject, value);
        if (kind == Kind.FeedRegistry || kind == Kind.EthNumeraireFeed) {
            // Load-bearing: without either, nothing is priced.
            _requireAddress(kind, subject, value, value, false);
        } else if (kind == Kind.SecondarySource) {
            if (uint256(subject) > uint256(type(Source).max)) revert InvalidChange(kind, subject, value);
            _requireAddress(kind, subject, value, value, true);
        } else if (kind == Kind.StableRef) {
            uint256 len;
            while (len < 32 && subject[len] != 0) ++len;
            if (len == 0 || len > MAX_STABLE_SYMBOL_LEN) revert InvalidChange(kind, subject, value);
            _requireAddress(kind, subject, value, value, true);
        } else if (kind == Kind.AssetDirectFeed) {
            // Only the industrial pivot reads it; on retail it would be dead config.
            if (padIsNumeraire()) revert InvalidChange(kind, subject, value);
            if (uint256(subject) > type(uint160).max || subject == bytes32(0)) {
                revert InvalidChange(kind, subject, value);
            }
            _requireAddress(kind, subject, value, value, true);
        } else {
            // Weth, EthPadFeed, PadNumeraireRateFeed, SequencerFeed, PythOracle: 0 turns it off.
            _requireAddress(kind, subject, value, value, true);
        }
        _probe(kind, subject, _addr(value));
    }

    /// @dev A source is set only if a read of it now has the shape the guard
    ///      expects (#4003), at the proposal and again at the execution, and
    ///      for the guard's first settings. A feed and the registry must
    ///      answer in their shape. A cross-check or a secondary source may
    ///      refuse the question asked (it may have no reading for it), but a
    ///      reply it does give must have its shape. This is a check made once,
    ///      not the defence: every read takes a reply only in its shape.
    function _probe(Kind kind, bytes32 subject, address a) private view {
        if (a == address(0) || kind == Kind.Weth) return;
        bool well;
        if (kind == Kind.FeedRegistry) {
            (well,) = LibSafeRead.uintWord(a, abi.encodeCall(IVersionedFeedRegistry.epoch, ()), REGISTRY_READ_GAS, 64);
        } else if (kind == Kind.SequencerFeed) {
            (well,) = _round(a);
        } else if (kind == Kind.PythOracle) {
            (bool success, uint256 size,) = LibSafeRead.readUpTo(
                a, abi.encodeCall(IPyth.getPriceUnsafe, (_cfg[_id(Kind.PythFeedId, 0)])), PYTH_READ_GAS, 0
            );
            well = !success || size == 128;
        } else if (kind == Kind.SecondarySource) {
            Source source = Source(uint8(uint256(subject)));
            (bool named, bytes memory data, uint256 cap, uint256 len) = _secondaryCall(source, bytes32("eth"));
            if (!named) return;
            (Reply reply, bytes memory ret) = _secondaryReply(source, a, data, cap, len);
            if (reply == Reply.Reading) (well,,,) = _secondaryReading(source, ret);
            else well = reply != Reply.Malformed;
        } else {
            // A price feed: EthNumeraireFeed, EthPadFeed, PadNumeraireRateFeed,
            // AssetDirectFeed, StableRef.
            (well,) = _round(a);
            if (well) (well,) = _feedDecimals(a);
        }
        if (!well) revert SourceShapeRefused(kind, a);
    }

    /// @dev A binding for the token `subject` (#3683): the token is a
    ///      contract that is neither WETH nor any live binding's underlying;
    ///      the underlying is a different contract that is not itself
    ///      rate-priced; the bounds are in range; the rate source answers
    ///      now; the underlying has a price source, asked again when the
    ///      binding takes effect; and a rate feed and a market feed are each
    ///      the one the feed registry holds for the pair, with its heartbeat.
    ///      Zero removes the binding.
    function _validateRateBinding(bytes32 subject, bytes32 value) private view {
        Kind kind = Kind.RateBinding;
        _requireAddress(kind, subject, value, subject, false);
        address token = _addr(subject);
        if (value == bytes32(0)) return;
        RateBinding memory b = _rateBinding[value];
        address under = b.underlying;
        if (
            under == address(0) || under == token || token == weth() || _underlyingRefs[token] != 0
                || _cfg[_id(kind, _w(under))] != bytes32(0) || b.maxRiseBpsPerDay == 0
                || b.maxRiseBpsPerDay > RATE_MAX_RISE_BPS_PER_DAY || b.maxFallBps < RATE_MAX_FALL_BPS_MIN
                || b.maxFallBps > RATE_MAX_FALL_BPS_MAX
        ) revert InvalidChange(kind, subject, value);
        _requireAddress(kind, subject, value, _w(under), false);
        _requireAddress(kind, subject, value, _w(b.source), false);
        address registry = feedRegistry();
        if (!b.sourceIsReader) {
            IVersionedFeedRegistry.Entry memory re = IVersionedFeedRegistry(registry).rateEntry(token, under);
            if (re.feed != b.source || re.heartbeat != b.rateHeartbeat) revert InvalidChange(kind, subject, value);
        }
        if (b.marketFeed != address(0)) {
            IVersionedFeedRegistry.Entry memory me = IVersionedFeedRegistry(registry).entry(token, NUMERAIRE_DENOMINATOR);
            if (me.feed != b.marketFeed || me.heartbeat != b.marketHeartbeat) revert InvalidChange(kind, subject, value);
        }
        (bool ok,) = _reportedRate(token, b);
        if (!ok) revert InvalidChange(kind, subject, value);
        // The underlying needs a price source of its own (PRC-153): a price
        // that is only distrusted at this moment has one.
        (IPriceGuard.PriceStatus status,,) = IPriceGuard(address(this)).getAssetPriceStatus(under);
        if (status == IPriceGuard.PriceStatus.Unavailable) revert InvalidChange(kind, subject, value);
    }

    function _range(Kind kind, bytes32 subject, bytes32 value, uint256 lo, uint256 hi) private pure {
        uint256 v = uint256(value);
        if (v < lo || v > hi) revert InvalidChange(kind, subject, value);
    }

    /// @dev `word` (the change's value, or its subject for a keyed entry)
    ///      must name a contract, or be zero where `zeroAllowed`. A refusal
    ///      names the change as proposed.
    function _requireAddress(Kind kind, bytes32 subject, bytes32 value, bytes32 word, bool zeroAllowed)
        private
        view
    {
        if (uint256(word) > type(uint160).max) revert InvalidChange(kind, subject, value);
        address a = address(uint160(uint256(word)));
        if (a == address(0)) {
            if (!zeroAllowed) revert InvalidChange(kind, subject, value);
            return;
        }
        if (a.code.length == 0) revert NotAContract(kind, a);
    }

    // ─── A silent source (#3640) ─────────────────────────────────────────

    /// @dev One source the price of an asset rests on, or, with a `source` of
    ///      zero, the price itself as the guard gives it now. `underlying`: for a
    ///      token-rate reader, which gives no time with its answers, the token
    ///      its rate converts into; zero for a feed, which gives one.
    ///      `maxAge`: the oldest answer the guard ever takes from a feed.
    struct Part {
        address source;
        address underlying;
        uint256 maxAge;
    }

    /// @dev What one look at a source shows: an answer dated after a moment;
    ///      none, shown by the time of its newest answer; or none, with no
    ///      time to show it by (it can't be read, or it gives no time).
    enum Look {
        Answers,
        SilentByItsTime,
        SilentUndated
    }

    /// @notice See {IPriceSilence.silenceRecord}.
    function silenceRecord(address asset, uint64 g, uint64 r)
        external
        view
        throughGuard
        returns (IPriceSilence.SilenceRecord memory out)
    {
        (Part[] memory parts, uint256 n) = _parts(asset, _version(g, r));
        (uint256 i, Silence memory s, uint256 counted,) = _standing(parts, n, asset, true);
        // The asset's own record speaks only where no source's is confirmed.
        // It needs no look to stand: `ended` asks for the price below.
        if (s.confirmedAt == 0) {
            (Silence memory own, uint256 c) = _ownStanding(asset);
            if (own.recordedAt != 0 && (i == n || own.confirmedAt != 0)) {
                (s, counted) = (own, c);
                i = n;
            }
        }
        if (s.recordedAt == 0) return out;
        out.recordedAt = s.recordedAt;
        out.confirmedAt = s.confirmedAt;
        // safe: a count of seconds since a 64-bit time.
        // forge-lint: disable-next-line(unsafe-typecast)
        out.countedFor = uint64(counted);
        out.waitFor = s.waitFor;
        out.saleFor = s.saleFor;
        // Zero for the asset's own record: `parts` holds one empty part more.
        out.source = parts[i].source;
        out.halvings = s.halvings;
        out.ended = s.confirmedAt != 0 && IPriceGuard(address(this)).sequencerHealthy() && !_vouched(asset, g, r);
    }

    /// @notice What {PriceGuard.noteSilence} writes and announces: every
    ///         source of the asset's price at that version, looked at once,
    ///         and whether the guard vouches for a price of it now.
    /// @param  own    Whether the call is a transaction sent straight to the
    ///                guard. A source that gives no time can be made to fail
    ///                from inside another step (a token whose own call is
    ///                still open), so such a look counts only on its own.
    /// @return notes  The records to keep, each with its event. Never empty.
    function silenceNotes(address asset, uint64 g, uint64 r, bool own)
        external
        view
        throughGuard
        returns (SilenceNote[] memory notes)
    {
        // An outage is never silence (PRC-354).
        if (!IPriceGuard(address(this)).sequencerHealthy()) revert IPriceGuard.SequencerDown();
        (Part[] memory parts, uint256 n) = _parts(asset, _version(g, r));
        notes = new SilenceNote[](n + 1);
        uint256 count;
        bool undated;
        bytes memory needed;
        for (uint256 i; i <= n; ++i) {
            Silence memory s = _silence[_partKey(parts[i], asset)];
            Look look;
            if (i == n) {
                (look, needed) = _priceLook(asset);
                // Nobody can say yet: neither a sighting nor the end of one.
                if (needed.length != 0) continue;
            } else {
                uint256 age = parts[i].maxAge;
                uint256 since = s.recordedAt;
                if (since == 0 && block.timestamp > age) since = block.timestamp - age - 1;
                look = _look(parts[i], asset, since);
            }
            SilenceNote memory note = _note(parts[i], asset, s, look);
            if (note.topic0 == bytes32(0)) continue;
            if (look == Look.SilentUndated && !own) {
                undated = true;
                continue;
            }
            notes[count++] = note;
        }
        if (count == 0) {
            if (needed.length != 0) _bubble(needed);
            if (undated) revert IPriceSilence.SilenceNeedsOwnCall(asset);
            revert IPriceSilence.NoSilence(asset);
        }
        assembly ("memory-safe") {
            mstore(notes, count)
        }
    }

    /// @notice What {PriceGuard.confirmSilence} writes and announces: the one
    ///         record with the least of its wait left among those not
    ///         confirmed.
    function silenceConfirm(address asset, uint64 g, uint64 r, bool own)
        external
        view
        throughGuard
        returns (SilenceNote[] memory notes)
    {
        if (!IPriceGuard(address(this)).sequencerHealthy()) revert IPriceGuard.SequencerDown();
        (Part[] memory parts, uint256 n) = _parts(asset, _version(g, r));
        (uint256 i, Silence memory s, uint256 counted, Look look) = _standing(parts, n, asset, false);
        if (i == n || s.confirmedAt == 0) {
            (Silence memory whole, uint256 c) = _ownStanding(asset);
            if (whole.recordedAt != 0 && whole.confirmedAt == 0 && (i == n || _left(whole, c) < _left(s, counted))) {
                (s, counted, look) = (whole, c, Look.SilentUndated);
                i = n;
            } else if (i == n) {
                s = whole;
            }
        }
        if (s.recordedAt == 0 || _vouched(asset, g, r)) revert IPriceSilence.NoSilence(asset);
        if (s.confirmedAt != 0) revert IPriceSilence.SilenceAlreadyConfirmed(asset);
        if (look == Look.SilentUndated && !own) revert IPriceSilence.SilenceNeedsOwnCall(asset);
        if (counted < s.waitFor) revert IPriceSilence.SilenceWaitNotOver(asset, counted, s.waitFor);
        s.confirmedAt = uint64(block.timestamp);
        s.seenAt = uint64(block.timestamp);
        notes = new SilenceNote[](1);
        notes[0] = SilenceNote(
            _partKey(parts[i], asset), s, parts[i].source, SilenceConfirmed.selector, abi.encode(s.recordedAt)
        );
    }

    /// @dev What one look at one source, or at the asset's price, changes
    ///      about its record `s`: nothing (`topic0` zero), a new record, a
    ///      further sighting, or the end of a record.
    function _note(Part memory p, address asset, Silence memory s, Look look)
        private
        view
        returns (SilenceNote memory note)
    {
        note.key = _partKey(p, asset);
        note.source = p.source;
        if (look == Look.Answers) {
            if (s.recordedAt != 0) {
                note.topic0 = SilenceCleared.selector;
                note.data = abi.encode(s.recordedAt);
            }
            return note;
        }
        if (s.recordedAt != 0 && _stands(s, look, _countedSince(s.recordedAt))) {
            s.seenAt = uint64(block.timestamp);
            note.next = s;
            note.topic0 = SilenceSeen.selector;
            return note;
        }
        note.next = Silence({
            recordedAt: uint64(block.timestamp),
            seenAt: uint64(block.timestamp),
            confirmedAt: 0,
            // safe: each setting is held inside its bounds by {validate}.
            // forge-lint: disable-start(unsafe-typecast)
            waitFor: uint32(
                p.source == address(0)
                    ? _setting(Kind.LongWait, LONG_WAIT_DEFAULT)
                    : _setting(Kind.LastResortWait, LAST_RESORT_WAIT_DEFAULT)
            ),
            saleFor: uint32(_setting(Kind.LastSaleLength, LAST_SALE_LENGTH_DEFAULT)),
            halvings: uint8(_setting(Kind.LastSaleHalvings, LAST_SALE_HALVINGS_DEFAULT))
            // forge-lint: disable-end(unsafe-typecast)
        });
        note.topic0 = SilenceRecorded.selector;
        note.data = abi.encode(note.next.waitFor, note.next.saleFor, note.next.halvings);
    }

    /// @dev The record that speaks for the asset among those that stand for
    ///      its sources: a confirmed one first, or last, as asked. Of two
    ///      alike the older, or, where a confirmation is asked for, the one
    ///      with the least of its wait left. `at` equals `n` when none stands.
    function _standing(Part[] memory parts, uint256 n, address asset, bool confirmedFirst)
        private
        view
        returns (uint256 at, Silence memory best, uint256 counted, Look look)
    {
        at = n;
        for (uint256 i; i < n; ++i) {
            Silence memory s = _silence[_partKey(parts[i], asset)];
            if (s.recordedAt == 0) continue;
            Look l = _look(parts[i], asset, s.recordedAt);
            if (l == Look.Answers) continue;
            uint256 c = _countedSince(s.recordedAt);
            if (!_stands(s, l, c)) continue;
            if (at != n) {
                bool confirmed = s.confirmedAt != 0;
                bool better = confirmed != (best.confirmedAt != 0)
                    ? confirmed == confirmedFirst
                    : confirmedFirst ? s.recordedAt < best.recordedAt : _left(s, c) < _left(best, counted);
                if (!better) continue;
            }
            (at, best, counted, look) = (i, s, c, l);
        }
    }

    /// @dev The asset's own record, that the guard vouches for no price of it,
    ///      and the seconds counted, while it stands; else nothing. The price
    ///      is not read here.
    function _ownStanding(address asset) private view returns (Silence memory s, uint256 counted) {
        Part memory own;
        s = _silence[_partKey(own, asset)];
        if (s.recordedAt == 0) return (s, 0);
        counted = _countedSince(s.recordedAt);
        if (!_stands(s, Look.SilentUndated, counted)) delete s;
    }

    /// @dev The seconds of its wait a record still has to stand for.
    function _left(Silence memory s, uint256 counted) private pure returns (uint256) {
        return counted < s.waitFor ? s.waitFor - counted : 0;
    }

    /// @dev Where a source's record is kept: silence is a fact about the
    ///      source, so one record stands for every asset and every price
    ///      version that names it. A reader answers per token, so its record
    ///      is kept per token too. The asset's own record is kept by the
    ///      asset, and stands at every price version.
    function _partKey(Part memory p, address asset) private pure returns (bytes32) {
        if (p.source == address(0)) return keccak256(abi.encode(p.source, asset));
        return p.underlying == address(0)
            ? keccak256(abi.encode(p.source))
            : keccak256(abi.encode(p.source, asset, p.underlying));
    }

    /// @dev Whether a record stands after a look at its source. The source's
    ///      own time proves an unbroken silence by itself. Without one, no
    ///      gap between two looks may be longer than {SILENCE_SIGHTING_GAP}.
    ///      A record nobody confirmed lapses after twice its wait.
    function _stands(Silence memory s, Look look, uint256 counted) private view returns (bool) {
        if (look == Look.Answers) return false;
        if (s.confirmedAt == 0 && counted > 2 * uint256(s.waitFor)) return false;
        return look == Look.SilentByItsTime || _countedSince(s.seenAt) <= SILENCE_SIGHTING_GAP;
    }

    /// @dev The seconds since `from` outside every outage of the network and
    ///      its recovery window (PLT-090).
    function _countedSince(uint256 from) private view returns (uint256) {
        return block.timestamp - from - IPriceGuard(address(this)).sequencerOutageBetween(from, block.timestamp);
    }

    /// @dev One look at a source: does it hold an answer dated after `since`?
    ///      An answer of nil or less with a new time is an answer. A reader,
    ///      which gives no time, answers when it gives anything but nil.
    function _look(Part memory p, address asset, uint256 since) private view returns (Look) {
        if (p.underlying == address(0)) {
            (bool read, LibSafeRead.Round memory r) = _round(p.source);
            if (!read) return Look.SilentUndated;
            return r.updatedAt > since ? Look.Answers : Look.SilentByItsTime;
        }
        (bool ok, uint256 rate) = LibSafeRead.uintWord(
            p.source, abi.encodeCall(IRateReader.rate, (asset, p.underlying)), RATE_READ_GAS, 256
        );
        return ok && rate != 0 ? Look.Answers : Look.SilentUndated;
    }

    /// @dev Every source the primary price of `asset` rests on at version `v`,
    ///      each once, on the route the price read takes ({PriceGuardReader}),
    ///      and after them, at `n`, the empty part that stands for the price
    ///      of the asset itself:
    ///      the rate's source and market feed, then the feeds behind the
    ///      asset, or behind the rate's underlying. None when the settings
    ///      name no source.
    function _parts(address asset, Ver memory v) private view returns (Part[] memory parts, uint256 n) {
        parts = new Part[](7);
        bytes32 h = _c(Kind.RateBinding, _w(asset), v);
        if (h != bytes32(0)) {
            RateBinding memory b = _rateBinding[h];
            parts[n++] = Part(b.source, b.sourceIsReader ? b.underlying : address(0), _oldest(b.rateHeartbeat));
            n = _add(parts, n, b.marketFeed, _oldest(b.marketHeartbeat));
            asset = b.underlying;
        }
        bool retail = padIsNumeraire();
        address direct = retail ? address(0) : _ca(Kind.AssetDirectFeed, _w(asset), v);
        LibPriceRoute.Route route =
            LibPriceRoute.routeOf(retail, direct, asset != address(0) && asset == _ca(Kind.Weth, 0, v));
        if (route == LibPriceRoute.Route.Direct) return (parts, _add(parts, n, direct, STABLE_STALENESS));
        address own;
        address anchor;
        if (route == LibPriceRoute.Route.Weth) {
            own = _ethAnchorFeed(v);
        } else {
            address registry = _ca(Kind.FeedRegistry, 0, v);
            if (registry != address(0)) {
                own = _registryFeed(registry, asset, PAD_DENOMINATOR, v);
                if (own == address(0)) {
                    own = _registryFeed(registry, asset, ETH_DENOMINATOR, v);
                    anchor = _ethAnchorFeed(v);
                }
            }
        }
        // An asset with no source of its own has no price to lose.
        if (own == address(0)) return (parts, n);
        n = _add(parts, n, own, STABLE_STALENESS);
        n = _add(parts, n, anchor, STABLE_STALENESS);
        if (retail) return (parts, n);
        address fx = _ca(Kind.PadNumeraireRateFeed, 0, v);
        if (fx != address(0)) return (parts, _add(parts, n, fx, STABLE_STALENESS));
        n = _add(parts, n, _ca(Kind.EthNumeraireFeed, 0, v), STABLE_STALENESS);
        n = _add(parts, n, _ca(Kind.EthPadFeed, 0, v), STABLE_STALENESS);
    }

    /// @dev Add a feed, unless there is none or it is listed already.
    function _add(Part[] memory parts, uint256 n, address feed, uint256 maxAge) private pure returns (uint256) {
        if (feed == address(0)) return n;
        for (uint256 i; i < n; ++i) {
            if (parts[i].source == feed && parts[i].underlying == address(0)) return n;
        }
        parts[n] = Part(feed, address(0), maxAge);
        return n + 1;
    }

    /// @dev When a feed with a stated window counts as silent: the age at
    ///      which its answer stops counting ({_oldestAnswer}), never less
    ///      than the general limit, so no record starts before the price
    ///      itself refuses.
    function _oldest(uint32 heartbeat) private pure returns (uint256) {
        uint256 age = _oldestAnswer(heartbeat);
        return age > STABLE_STALENESS ? age : STABLE_STALENESS;
    }

    /// @dev Whether the guard vouches for a price of `asset`: at the version
    ///      named, or at the version in force, where another source may answer.
    ///      A price is of use only with the token's decimals, so a token whose
    ///      decimals can't be read has none. The ONE question of this kind the
    ///      records ask ({silenceConfirm} and `ended` in {silenceRecord}).
    function _vouched(address asset, uint64 g, uint64 r) private view returns (bool) {
        return _decimalsRead(asset)
            && (
                _reads(abi.encodeCall(IPriceGuard.getAssetPriceAt, (asset, g, r)))
                    || _reads(abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (asset)))
            );
    }

    /// @dev One look at the price itself, for the asset's own record: the
    ///      read a close-out makes, at the version in force, so the version a
    ///      caller names can neither make nor end that record.
    /// @return look   Whether the guard vouches for a price.
    /// @return needed The refusal of a read that lacks a confirming reading;
    ///                `look` says nothing then.
    function _priceLook(address asset) private view returns (Look look, bytes memory needed) {
        if (!_decimalsRead(asset)) return (Look.SilentUndated, needed);
        bool ok;
        (ok, needed) = _tryRead(abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (asset)));
        look = ok ? Look.Answers : Look.SilentUndated;
    }

    /// @dev Whether the token states its decimals in the shape every price
    ///      needs.
    function _decimalsRead(address asset) private view returns (bool ok) {
        uint256 d;
        (ok, d) = LibSafeRead.uintWord(
            asset, abi.encodeCall(AggregatorV3Interface.decimals, ()), TOKEN_DECIMALS_GAS, 256
        );
        return ok && d <= TOKEN_DECIMALS_MAX;
    }

    /// @dev One price read of the guard. A read that lacks a confirming
    ///      reading its caller should bring is passed on as the refusal it is
    ///      and never taken for "no price" (PRC-112).
    function _reads(bytes memory call) private view returns (bool ok) {
        bytes memory needed;
        (ok, needed) = _tryRead(call);
        if (needed.length != 0) _bubble(needed);
    }

    /// @dev One price read of the guard, with the refusal of one that lacks a
    ///      confirming reading. One that finds too little gas is passed on
    ///      (PRC-041).
    function _tryRead(bytes memory call) private view returns (bool ok, bytes memory needed) {
        LibSafeRead.requireGas(GUARD_ENTRY_GAS);
        bytes memory reason;
        (ok, reason) = address(this).staticcall(call);
        if (ok) return (true, needed);
        bytes4 sel = bytes4(reason);
        if (reason.length < 4 || sel == LibSafeRead.PriceReadOutOfGas.selector) _bubble(reason);
        if (sel == IPriceGuard.CrossCheckReadingNeeded.selector) needed = reason;
    }

    function _bubble(bytes memory reason) private pure {
        assembly ("memory-safe") {
            revert(add(reason, 32), mload(reason))
        }
    }

    /// @dev A setting's value, or its default while none is set.
    function _setting(Kind kind, uint256 dflt) private view returns (uint256 v) {
        v = uint256(_cfg[_id(kind, 0)]);
        if (v == 0) v = dflt;
    }
}
