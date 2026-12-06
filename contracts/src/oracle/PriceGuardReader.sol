// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {AggregatorV2V3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV2V3Interface.sol";
import {FeedRegistryInterface} from "@vaipakam-vendor/chainlink/FeedRegistryInterface.sol";
import {IFeedRegistryPairBase} from "../interfaces/IFeedRegistryPairBase.sol";
import {ITellor} from "../interfaces/ITellor.sol";
import {IApi3ServerV1} from "../interfaces/IApi3ServerV1.sol";
import {IDIAOracleV2} from "../interfaces/IDIAOracleV2.sol";
import {IPyth} from "../interfaces/IPyth.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IVersionedFeedRegistry} from "../interfaces/IVersionedFeedRegistry.sol";
import {IRateReader} from "../interfaces/IRateReader.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";
import {PriceGuardState} from "./PriceGuardState.sol";
import {LibSafeRead} from "./LibSafeRead.sol";

/**
 * @title  PriceGuardReader
 * @author Vaipakam Developer Team
 * @notice The pricing path of a {PriceGuard} (#3437): the Chainlink primary
 *         with its pivots, the staleness, peg and sequencer rules, the Pyth
 *         cross-check, the secondary quorum and the rate-priced path
 *         (#3683), each readable at the newest price version or as of an
 *         earlier one. It was split out of the guard to keep both under the
 *         contract size limit.
 * @dev    It holds no state and no owner. Its guard runs this code over the
 *         guard's own storage, inside a static call, so a read can never
 *         write; the two share {PriceGuardState}'s layout. Called directly,
 *         every read refuses ({NotThroughGuard}): here there is no config to
 *         read, and an empty config must never look like an answer.
 */
contract PriceGuardReader is PriceGuardState {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    /// @dev This contract's own address, to refuse a direct read.
    address private immutable SELF;

    /// @notice A read was made on the reader itself, not through its guard.
    error NotThroughGuard();

    modifier throughGuard() {
        if (address(this) == SELF) revert NotThroughGuard();
        _;
    }

    /// @param id The numeraire identity of the guard this reader serves.
    constructor(Identity memory id) PriceGuardState(id) {
        SELF = address(this);
    }

    /// @notice The identity this reader was built for. Its guard refuses to
    ///         be built on a reader whose identity is not its own.
    function identity() external view returns (Identity memory id, bool testnet) {
        id = Identity({
            numeraireDenominator: NUMERAIRE_DENOMINATOR,
            numeraireSymbol: NUMERAIRE_SYMBOL,
            padDenominator: PAD_DENOMINATOR,
            ethDenominator: ETH_DENOMINATOR
        });
        testnet = TESTNET;
    }

    /// @inheritdoc IPriceGuard
    function getAssetPrice(address asset) public view throughGuard returns (uint256 price, uint8 decimals) {
        LibSafeRead.requireGas(PRICE_READ_GAS);
        return _price(asset, _latest(), false);
    }

    /// @inheritdoc IPriceGuard
    function getAssetPriceCloseOut(address asset) public view throughGuard returns (uint256 price, uint8 decimals) {
        LibSafeRead.requireGas(PRICE_READ_GAS);
        return _price(asset, _latest(), true);
    }

    /// @inheritdoc IPriceGuard
    function crossCheckNeeded(address asset)
        external
        view throughGuard
        returns (bool needed, bytes32 feedId, uint64 maxAgeSec, uint64 newestPublishTime)
    {
        CrossCheckState memory st = _crossCheckState(asset);
        return (st.needed, st.feedId, st.readingMaxAge, st.newestPublishTime);
    }

    /// @inheritdoc IPriceGuard
    function crossCheckState(address asset) external view throughGuard returns (CrossCheckState memory) {
        return _crossCheckState(asset);
    }

    /// @notice For the guard's two cross-check notes only (#4009): what to
    ///         record for `asset` and the event to announce it with. The rule
    ///         stays here; the guard writes `at` to the record the note names
    ///         and emits the log as given (`topic0` 0: nothing to announce).
    ///         - `wait`: the silence may be announced now, else
    ///           {CrossCheckWaitNotAllowed}; `at` is now, announced by
    ///           {CrossCheckWaitNoted} with the source as its second topic.
    ///         - not `wait`: while a counting reading differs beyond the
    ///           tolerance, `at` is the divergence's start (kept, else now),
    ///           announced by {CrossCheckDivergenceHeld}; once it does not, 0,
    ///           announced by {CrossCheckDivergenceEnded} when one was held.
    function crossCheckNote(address asset, bool wait)
        external
        view throughGuard
        returns (uint64 at, bytes32 topic0, bytes32 topic2, bytes memory data)
    {
        CrossCheckState memory st = _crossCheckState(asset);
        uint64 nowAt = uint64(block.timestamp);
        if (wait) {
            if (!st.waitNoteable) revert CrossCheckWaitNotAllowed(asset);
            uint64 cap = uint64(_ccSetting(Kind.CrossCheckWaitCap, CROSS_CHECK_WAIT_CAP_DEFAULT));
            return (nowAt, CrossCheckWaitNoted.selector, st.feedId, abi.encode(nowAt, nowAt + cap, nowAt + 2 * cap));
        }
        uint64 since = crossCheckDivergentSince[asset];
        if (st.diverging) {
            at = since == 0 ? nowAt : since;
            return (
                at,
                CrossCheckDivergenceHeld.selector,
                0,
                abi.encode(at, st.primary, st.reading, st.deviationBps, st.muted)
            );
        }
        if (since != 0) return (0, CrossCheckDivergenceEnded.selector, 0, abi.encode(since));
    }

    // Reads the guard forwards here to keep itself under the size limit;
    // each answers exactly as the guard's own storage read did.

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
        if (at == 0 || at > epoch) revert UnknownPriceVersion(at, 0);
        return _valueAt(_id(kind, subject), at);
    }

    /// @dev See {PriceGuard.pendingChange}.
    function pendingChange(Kind kind, bytes32 subject) external view throughGuard returns (bytes32 value, uint256 executableAt) {
        Pending storage p = _pending[_id(kind, subject)];
        return (p.value, p.executableAt);
    }

    /// @inheritdoc IPriceGuard
    function getAssetPriceAt(address asset, uint64 guardEpoch, uint64 registryEpoch)
        public
        view throughGuard
        returns (uint256 price, uint8 decimals)
    {
        LibSafeRead.requireGas(PRICE_READ_GAS);
        return _price(asset, _version(guardEpoch, registryEpoch), false);
    }

    /// @inheritdoc IPriceGuard
    /// @dev Every outside source is read by the safe read ({LibSafeRead}), so
    ///      no source's reply, of any shape or length, reaches here as revert
    ///      data: every refusal below is the reader's own error. Only
    ///      {NoPriceFeed} reads as `Unavailable` ("no price"): the guard's own
    ///      settings name no source for the asset. Every other refusal (a
    ///      failed read of a primary part, a stale or non-positive answer, a
    ///      route with a part missing, a disagreement, the sequencer) is
    ///      `Divergent`, a distrusted price (#4003). The read checks it holds
    ///      {PRICE_STATUS_GAS} before it reads anything, so its inner read is
    ///      sure of {PRICE_READ_GAS}; a read that finds too little gas is
    ///      passed on as {LibSafeRead.PriceReadOutOfGas}, never an answer.
    function getAssetPriceStatus(address asset)
        public
        view throughGuard
        returns (PriceStatus status, uint256 price, uint8 decimals)
    {
        LibSafeRead.requireGas(PRICE_STATUS_GAS);
        try this.getAssetPrice(asset) returns (uint256 p, uint8 d) {
            return (PriceStatus.Priced, p, d);
        } catch (bytes memory reason) {
            return (_statusOf(reason), 0, 0);
        }
    }

    /// @inheritdoc IPriceGuard
    /// @dev The version is checked before the read, outside the try, so an
    ///      unknown or retired version reverts rather than reading as a
    ///      missing price. A registry whose epoch cannot be read is a
    ///      distrusted price, not a refused read.
    function getAssetPriceStatusAt(address asset, uint64 guardEpoch, uint64 registryEpoch)
        public
        view throughGuard
        returns (PriceStatus status, uint256 price, uint8 decimals)
    {
        LibSafeRead.requireGas(PRICE_STATUS_GAS);
        if (guardEpoch != 0 && guardEpoch <= epoch) {
            address registry = _addr(_valueAt(_id(Kind.FeedRegistry, 0), guardEpoch));
            if (registry != address(0)) {
                (bool read,) = LibSafeRead.uintWord(
                    registry, abi.encodeCall(IVersionedFeedRegistry.epoch, ()), REGISTRY_READ_GAS, 64
                );
                if (!read) return (PriceStatus.Divergent, 0, 0);
            }
        }
        _version(guardEpoch, registryEpoch);
        try this.getAssetPriceAt(asset, guardEpoch, registryEpoch) returns (uint256 p, uint8 d) {
            return (PriceStatus.Priced, p, d);
        } catch (bytes memory reason) {
            return (_statusOf(reason), 0, 0);
        }
    }

    /// @inheritdoc IPriceGuard
    function tryGetAssetPrice(address asset) external view throughGuard returns (bool ok, uint256 price, uint8 decimals) {
        PriceStatus status;
        (status, price, decimals) = getAssetPriceStatus(asset);
        ok = status == PriceStatus.Priced;
    }

    /// @inheritdoc IPriceGuard
    function tryGetAssetPriceAt(address asset, uint64 guardEpoch, uint64 registryEpoch)
        external
        view throughGuard
        returns (bool ok, uint256 price, uint8 decimals)
    {
        PriceStatus status;
        (status, price, decimals) = getAssetPriceStatusAt(asset, guardEpoch, registryEpoch);
        ok = status == PriceStatus.Priced;
    }

    /// @inheritdoc IPriceGuard
    /// @dev A rate-priced token has no quorum of its own: its count is its
    ///      underlying's.
    function countLiveSecondaryOracleFeeds(address asset)
        external
        view throughGuard
        returns (uint8 agreeing, uint8 disagreeing)
    {
        LibSafeRead.requireGas(PRICE_READ_GAS);
        Ver memory v = _latest();
        bytes32 h = _c(Kind.RateBinding, _w(asset), v);
        if (h != bytes32(0)) asset = _rateBinding[h].underlying;
        (uint256 primary, uint8 dec,) = _primaryPrice(asset, v);
        bytes32 symbol = _secondarySymbol(asset, v);
        if (symbol == bytes32(0)) return (0, 0);
        SecondaryStatus[3] memory statuses = _secondaryStatuses(symbol, primary, dec, v);
        for (uint256 i; i < 3; ++i) {
            if (statuses[i] == SecondaryStatus.Agree) agreeing++;
            else if (statuses[i] == SecondaryStatus.Disagree) disagreeing++;
        }
    }

    /// @inheritdoc IPriceGuard
    function sequencerHealthy() external view throughGuard returns (bool) {
        address feed = sequencerFeed();
        if (feed == address(0)) return true;
        (bool ok, LibSafeRead.Round memory r) = _round(feed);
        // A failed read of the state vouches for nothing (#4003).
        if (!ok) return false;
        return r.answer == 0 && r.startedAt != 0 && r.startedAt <= block.timestamp
            && block.timestamp - r.startedAt >= SEQUENCER_GRACE_PERIOD;
    }

    /// @notice The record is the guard's own write; the reader only reads.
    function recordSequencerState() external pure returns (uint8) {
        revert NotThroughGuard();
    }

    /// @inheritdoc IPriceGuard
    function sequencerRecoveryPending() external view throughGuard returns (bool) {
        address feed = sequencerFeed();
        SequencerEpisode memory e = sequencerEpisode;
        if (feed == address(0) || e.feed != feed || e.failedAt == 0 || e.recoveredAt != 0) return false;
        (bool ok,) = _round(feed);
        return ok;
    }

    /// @inheritdoc IPriceGuard
    function sequencerOutageWindow() external view throughGuard returns (uint256 downAt, uint256 windowEnd) {
        return _outageWindow(sequencerFeed());
    }

    /// @inheritdoc IPriceGuard
    function sequencerOutageWindowAt(uint64 guardEpoch) external view throughGuard returns (uint256 downAt, uint256 windowEnd) {
        if (guardEpoch == 0 || guardEpoch > epoch) revert UnknownPriceVersion(guardEpoch, 0);
        if (guardEpoch < _floorGuardEpoch) revert PriceVersionRetired(guardEpoch, 0);
        return _outageWindow(_addr(_valueAt(_id(Kind.SequencerFeed, 0), guardEpoch)));
    }

    /// @inheritdoc IPriceGuard
    function readFeed(address feed, bool allowStablePeg)
        external
        view throughGuard
        returns (bool ok, uint256 price, uint8 decimals)
    {
        if (feed == address(0)) return (false, 0, 0);
        (bool read, LibSafeRead.Round memory r) = _round(feed);
        if (!read || !_roundUsable(r)) return (false, 0, 0);
        uint256 age = block.timestamp - r.updatedAt;
        if (age > STABLE_STALENESS) return (false, 0, 0);
        uint8 dec;
        (read, dec) = _feedDecimals(feed);
        if (!read) return (false, 0, 0);
        if (!_freshEnough(feed, r.answer, age, dec, allowStablePeg, _latest())) return (false, 0, 0);
        // safe: `answer` > 0 was checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (true, uint256(r.answer), dec);
    }

    /// @dev The status a refused read means (#4003). A read starved of gas is
    ///      passed on, never an answer. Only {NoPriceFeed}, the guard's own
    ///      settings naming no source, is "no price"; every other refusal is
    ///      a distrusted price.
    function _statusOf(bytes memory reason) private pure returns (PriceStatus) {
        if (reason.length == 4) {
            bytes4 sel = bytes4(reason);
            if (sel == LibSafeRead.PriceReadOutOfGas.selector) _bubble(reason);
            if (sel == NoPriceFeed.selector) return PriceStatus.Unavailable;
        }
        return PriceStatus.Divergent;
    }

    /// @dev Revert with exactly `reason`.
    function _bubble(bytes memory reason) private pure {
        assembly ("memory-safe") {
            revert(add(reason, 32), mload(reason))
        }
    }

    /// @dev The asset's numeraire price at version `v`: from its exchange
    ///      rate when it has a rate binding, else the Chainlink primary
    ///      under the secondary quorum.
    /// @dev `closeOut`: the read is a close-out's ({getAssetPriceCloseOut}).
    function _price(address asset, Ver memory v, bool closeOut) private view returns (uint256 price, uint8 decimals) {
        bytes32 h = _c(Kind.RateBinding, _w(asset), v);
        if (h != bytes32(0)) {
            (price, decimals) = _ratePrice(asset, h, v, closeOut);
        } else {
            uint256 at;
            (price, decimals, at) = _primaryPrice(asset, v);
            // #2419: a composed price can floor to zero from positive feeds.
            if (price == 0) revert ZeroPrice(asset);
            _enforceSecondaryQuorum(asset, price, decimals, v);
            _enforceCrossCheck(asset, price, decimals, at, v, closeOut);
        }
        if (price == 0) revert ZeroPrice(asset);
    }

    /// @dev The underlying's price, with every check it has, times the
    ///      accepted rate; then the lower of that and the token's market
    ///      price when the binding names a market feed.
    function _ratePrice(address token, bytes32 hash, Ver memory v, bool closeOut)
        private
        view
        returns (uint256 price, uint8 decimals)
    {
        RateBinding memory b = _rateBinding[hash];
        uint256 rate = _acceptedRate(token, hash, b, _requireRate(token, b));
        (uint256 up, uint8 ud, uint256 at) = _primaryPrice(b.underlying, v);
        if (up == 0) revert ZeroPrice(b.underlying);
        _enforceSecondaryQuorum(b.underlying, up, ud, v);
        _enforceCrossCheck(b.underlying, up, ud, at, v, closeOut);
        price = Math.mulDiv(up, rate, 1e18);
        decimals = ud;
        if (b.marketFeed != address(0)) {
            (bool ok, uint256 mp, uint8 md) = _readWithin(b.marketFeed, b.marketHeartbeat);
            if (!ok) revert StalePriceData();
            uint8 dec = md > ud ? md : ud;
            uint256 fromRate = _rescale(price, ud, dec);
            uint256 fromMarket = _rescale(mp, md, dec);
            price = fromRate < fromMarket ? fromRate : fromMarket;
            decimals = dec;
        }
    }

    /// @dev The rate a read uses: refused as distrusted while the source is
    ///      muted, while a recorded fall is unconfirmed, or when the source
    ///      now reports a fall past the bound; else the lower of the
    ///      reported rate and the accepted one grown by the daily bound.
    function _acceptedRate(address token, bytes32 hash, RateBinding memory b, uint256 reported)
        private
        view
        returns (uint256)
    {
        RateState storage st = _rate[token][hash];
        uint256 accepted = st.accepted;
        if (rateMuted[token] || st.observedSince != 0 || st.at == 0 || _fellPast(reported, accepted, b.maxFallBps)) {
            revert RatePriceDistrusted(token);
        }
        uint256 cap = _rateCap(accepted, st.at, b.maxRiseBpsPerDay);
        return reported < cap ? reported : cap;
    }

    /// @dev The latest outage of the sequencer behind `feed`; see
    ///      {sequencerOutageWindow}.
    function _outageWindow(address feed) private view returns (uint256 downAt, uint256 windowEnd) {
        if (feed == address(0)) return (0, 0);
        (bool ok, LibSafeRead.Round memory r) = _round(feed);
        (uint256 eDown, uint256 eEnd) = _episodeWindow(feed, ok);
        // A failed read of the state is an outage of unknown length (#4003):
        // only the episode's window is known.
        if (!ok) return (eDown, eEnd);
        (downAt, windowEnd) = _feedWindow(feed, r);
        if (eEnd == 0) return (downAt, windowEnd);
        // Both are known: one window when they overlap, else the later.
        if (eDown <= windowEnd && downAt <= eEnd) {
            return (eDown < downAt ? eDown : downAt, eEnd > windowEnd ? eEnd : windowEnd);
        }
        return eEnd > windowEnd ? (eDown, eEnd) : (downAt, windowEnd);
    }

    /// @dev The unreadable-sequencer episode's window for `feed` (#4003), or
    ///      `(0, 0)` when none applies. It runs from the first recorded failure
    ///      (from now while the read fails with no open episode recorded)
    ///      through the grace after the first recorded good read (now plus
    ///      the grace while none is recorded), and ends no later than its
    ///      start plus {sequencerUnknownCap}. `readOk` is whether the feed
    ///      reads now.
    function _episodeWindow(address feed, bool readOk) private view returns (uint256 downAt, uint256 windowEnd) {
        SequencerEpisode memory e = sequencerEpisode;
        bool applies = e.feed == feed && e.failedAt != 0;
        bool open = applies && e.recoveredAt == 0;
        if (!readOk) {
            downAt = open ? e.failedAt : block.timestamp;
            windowEnd = block.timestamp + SEQUENCER_GRACE_PERIOD;
        } else if (applies) {
            downAt = e.failedAt;
            windowEnd = (open ? block.timestamp : e.recoveredAt) + SEQUENCER_GRACE_PERIOD;
        } else {
            return (0, 0);
        }
        uint256 cap = downAt + _unknownCap();
        if (windowEnd > cap) windowEnd = cap;
    }

    /// @dev The cap in force: {sequencerUnknownCap}, or the default while
    ///      none has been set.
    function _unknownCap() private view returns (uint256) {
        uint64 c = sequencerUnknownCap;
        return c == 0 ? SEQUENCER_UNKNOWN_CAP_DEFAULT : c;
    }

    /// @dev The feed's own latest outage, from a round it answered.
    function _feedWindow(address feed, LibSafeRead.Round memory r)
        private
        view
        returns (uint256 downAt, uint256 windowEnd)
    {
        // A missing or future start is a broken feed: read as down from now.
        if (r.startedAt == 0 || r.startedAt > block.timestamp) {
            return (block.timestamp, block.timestamp + SEQUENCER_GRACE_PERIOD);
        }
        if (r.answer != 0) return (r.startedAt, block.timestamp + SEQUENCER_GRACE_PERIOD);
        // Up since `startedAt`: the outage began at the previous round, when
        // that round is readable and was a down round; otherwise unknown,
        // and only the recovery grace counts.
        downAt = r.startedAt;
        windowEnd = r.startedAt + SEQUENCER_GRACE_PERIOD;
        if (r.roundId == 0) return (downAt, windowEnd);
        (bool prevOk, LibSafeRead.Round memory p) = LibSafeRead.round(
            feed, abi.encodeCall(AggregatorV3Interface.getRoundData, (r.roundId - 1)), FEED_ROUND_GAS
        );
        if (prevOk && p.answer != 0 && p.startedAt != 0 && p.startedAt <= r.startedAt) downAt = p.startedAt;
    }

    /// @dev The Chainlink primary, quoted in the numeraire.
    ///      - Retail (PAD is the numeraire): the asset/numeraire feed from the
    ///        registry, else asset/ETH × ETH/numeraire. WETH reads the ETH
    ///        anchor directly.
    ///      - Industrial (PAD differs): an asset's direct asset/<numeraire>
    ///        feed when one is set, else its PAD price × PAD/<numeraire>.
    ///      `at` is the oldest update among the feeds the answer rests on.
    function _primaryPrice(address asset, Ver memory v)
        private
        view
        returns (uint256 price, uint8 decimals, uint256 at)
    {
        _requireSequencerHealthy(v);
        if (padIsNumeraire()) return _padPrice(asset, v);

        address direct = _ca(Kind.AssetDirectFeed, _w(asset), v);
        if (direct != address(0)) return _readStrict(direct, true, v);
        (uint256 padPrice, uint8 padDec, uint256 padAt) = _padPrice(asset, v);
        (uint256 fx, uint8 fxDec, uint256 fxAt) = _padNumeraireRate(asset, v);
        (price, decimals) = _composePrice(padPrice, padDec, fx, fxDec);
        at = padAt < fxAt ? padAt : fxAt;
    }

    /// @dev The asset's price in PAD units.
    function _padPrice(address asset, Ver memory v) private view returns (uint256 price, uint8 decimals, uint256 at) {
        address anchor = _ethAnchorFeed(v);
        if (asset != address(0) && asset == _ca(Kind.Weth, 0, v)) {
            if (anchor == address(0)) revert NoPriceFeed();
            (price, decimals, at) = _readStrict(anchor, false, v);
            _validatePythCrossCheck(asset, price, decimals, v);
            return (price, decimals, at);
        }

        address registry = _ca(Kind.FeedRegistry, 0, v);
        if (registry != address(0)) {
            address feed = _registryFeed(registry, asset, PAD_DENOMINATOR, v);
            if (feed != address(0)) return _readStrict(feed, true, v);

            address ethQuoted = _registryFeed(registry, asset, ETH_DENOMINATOR, v);
            if (ethQuoted != address(0)) {
                // A feed quoted in ETH with no ETH price is a route with a
                // part missing: distrusted, never "no price" (#4003).
                if (anchor == address(0)) revert PriceRouteIncomplete(asset);
                (uint256 perEth, uint8 perEthDec, uint256 perEthAt) = _readStrict(ethQuoted, false, v);
                (uint256 ethPad, uint8 ethDec, uint256 ethAt) = _readStrict(anchor, false, v);
                _validatePythCrossCheck(asset, ethPad, ethDec, v);
                (price, decimals) = _composePrice(perEth, perEthDec, ethPad, ethDec);
                return (price, decimals, perEthAt < ethAt ? perEthAt : ethAt);
            }
        }
        revert NoPriceFeed();
    }

    /// @dev PAD/<numeraire>: the direct feed when set, else ETH/<numeraire> ÷
    ///      ETH/PAD at the finer of the two precisions.
    function _padNumeraireRate(address asset, Ver memory v)
        private
        view
        returns (uint256 rate, uint8 decimals, uint256 at)
    {
        address direct = _ca(Kind.PadNumeraireRateFeed, 0, v);
        if (direct != address(0)) return _readStrict(direct, true, v);
        address numerFeed = _ca(Kind.EthNumeraireFeed, 0, v);
        address padFeed = _ca(Kind.EthPadFeed, 0, v);
        if (numerFeed == address(0) || padFeed == address(0)) revert PadNumeraireRateUnavailable();
        (uint256 ethNumer, uint8 numerDec, uint256 numerAt) = _readStrict(numerFeed, false, v);
        (uint256 ethPad, uint8 padDec, uint256 padAt) = _readStrict(padFeed, false, v);
        at = numerAt < padAt ? numerAt : padAt;
        _validatePythCrossCheck(asset, ethPad, padDec, v);
        uint8 outDec = numerDec > padDec ? numerDec : padDec;
        uint256 numerScaled = _rescale(ethNumer, numerDec, outDec);
        uint256 padScaled = _rescale(ethPad, padDec, outDec);
        if (padScaled == 0) revert PadNumeraireRateUnavailable();
        rate = (numerScaled * (10 ** outDec)) / padScaled;
        decimals = outDec;
    }

    /// @dev The registry's feed for (`base`, `quote`) at the read's version;
    ///      zero when it has none. A lookup that fails is never "no source"
    ///      (#4003): it reverts {PrimaryReadFailed}, a distrusted price. The
    ///      registry is the chain's own VaipakamFeedRegistry (#2880), which
    ///      answers Chainlink's `getFeed` shape on every chain; the newest
    ///      version asks exactly that.
    // slither-disable-next-line chainlink-feed-registry
    function _registryFeed(address registry, address base, address quote, Ver memory v)
        private
        view
        returns (address feed)
    {
        if (quote == address(0)) return address(0);
        bytes memory call = v.latest
            ? abi.encodeCall(FeedRegistryInterface.getFeed, (base, quote))
            : abi.encodeCall(IVersionedFeedRegistry.getFeedAt, (base, quote, v.r));
        bool ok;
        (ok, feed) = LibSafeRead.addressWord(registry, call, REGISTRY_READ_GAS);
        if (!ok) revert PrimaryReadFailed(registry);
    }

    /// @dev A Chainlink read that reverts {StalePriceData} unless the
    ///      answer passes {_freshEnough}, and {PrimaryReadFailed} when the
    ///      feed's reply cannot be read: a distrusted price either way.
    function _readStrict(address feed, bool allowStablePeg, Ver memory v)
        private
        view
        returns (uint256 price, uint8 decimals, uint256 at)
    {
        (bool read, LibSafeRead.Round memory r) = _round(feed);
        if (!read) revert PrimaryReadFailed(feed);
        if (!_roundUsable(r)) revert StalePriceData();
        uint256 age = block.timestamp - r.updatedAt;
        // The outer bound before `decimals()`, so a stale feed reports itself
        // as stale rather than tripping on an odd `decimals()` reply.
        if (age > STABLE_STALENESS) revert StalePriceData();
        uint8 dec;
        (read, dec) = _feedDecimals(feed);
        if (!read) revert PrimaryReadFailed(feed);
        if (!_freshEnough(feed, r.answer, age, dec, allowStablePeg, v)) revert StalePriceData();
        // safe: `answer` > 0 was checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (uint256(r.answer), dec, r.updatedAt);
    }

    /// @dev The ONE freshness rule for a Chainlink answer. A volatile feed
    ///      must be at most {VOLATILE_STALENESS} old; a stable one may be up
    ///      to {STABLE_STALENESS} old only when its answer sits at a peg. A
    ///      per-feed override only adds bounds: a shorter staleness budget
    ///      and a floor on the answer (#2742).
    function _freshEnough(address feed, int256 answer, uint256 age, uint8 dec, bool allowStablePeg, Ver memory v)
        private
        view
        returns (bool)
    {
        int256 floor = int256(uint256(_c(Kind.FeedMinAnswer, _w(feed), v)));
        if (floor > 0 && answer < floor) return false;
        uint256 maxAge = uint256(_c(Kind.FeedMaxStaleness, _w(feed), v));
        if (maxAge > 0 && age > maxAge) return false;
        if (age > STABLE_STALENESS) return false;
        if (age > VOLATILE_STALENESS) {
            if (!allowStablePeg) return false;
            if (!_answerWithinAnyPeg(answer, dec, v)) return false;
        }
        return true;
    }

    /// @dev An 8-decimal answer within {PEG_TOLERANCE_BPS} of $1 or of a
    ///      registered fiat or commodity reference.
    function _answerWithinAnyPeg(int256 answer, uint8 dec, Ver memory v) private view returns (bool) {
        if (dec != 8) return false;
        if (_withinPeg(answer, USD_PEG_1E8)) return true;
        uint256 n = _stableRefSymbols.length();
        for (uint256 i; i < n; ++i) {
            address ref = _ca(Kind.StableRef, _stableRefSymbols.at(i), v);
            if (ref == address(0)) continue;
            (bool ok, int256 peg) = _readRefPeg(ref);
            if (ok && _withinPeg(answer, peg)) return true;
        }
        return false;
    }

    /// @dev A peg reference (EUR/USD, XAU/USD...): fresh within the stable
    ///      ceiling and 8 decimals, never reverting.
    function _readRefPeg(address feed) private view returns (bool ok, int256 answer) {
        (bool read, LibSafeRead.Round memory r) = _round(feed);
        if (!read || !_roundUsable(r)) return (false, 0);
        if (block.timestamp - r.updatedAt > STABLE_STALENESS) return (false, 0);
        uint8 d;
        (read, d) = _feedDecimals(feed);
        if (!read || d != 8) return (false, 0);
        return (true, r.answer);
    }

    function _withinPeg(int256 answer, int256 peg) private pure returns (bool) {
        if (peg <= 0) return false;
        int256 diff = answer > peg ? answer - peg : peg - answer;
        // safe: `peg` > 0 and `diff` >= 0.
        // forge-lint: disable-next-line(unsafe-typecast)
        return (uint256(diff) * BPS) / uint256(peg) <= PEG_TOLERANCE_BPS;
    }

    function _requireSequencerHealthy(Ver memory v) private view {
        address feed = _ca(Kind.SequencerFeed, 0, v);
        if (feed == address(0)) return;
        (bool read, LibSafeRead.Round memory r) = _round(feed);
        // A network that reports its sequencer's state and cannot be read
        // vouches for no price (#4003).
        if (!read) revert SequencerUnreadable();
        // A start time in the future is a broken feed, read as down rather
        // than left to underflow.
        if (r.answer != 0 || r.startedAt == 0 || r.startedAt > block.timestamp) revert SequencerDown();
        if (block.timestamp - r.startedAt < SEQUENCER_GRACE_PERIOD) revert SequencerGracePeriod();
    }

    /// @dev Cross-check an ETH-anchor reading against Pyth. Soft-skips when
    ///      the gate is off, Pyth fails, or its snapshot is non-positive,
    ///      stale or low-confidence; reverts {OracleCrossCheckDivergence} on a
    ///      deviation beyond tolerance.
    // The publishTime and confidence gates sit below the snapshot copy;
    // both are load-bearing and tested.
    // slither-disable-start pyth-unchecked-publishtime
    // slither-disable-start pyth-unchecked-confidence
    function _validatePythCrossCheck(address asset, uint256 chainlinkPrice, uint8 chainlinkDecimals, Ver memory v)
        private
        view
    {
        address pyth = _ca(Kind.PythOracle, 0, v);
        bytes32 feedId = _c(Kind.PythFeedId, 0, v);
        if (pyth == address(0) || feedId == bytes32(0)) return;
        (bool read, IPyth.Price memory snap) = _readPyth(pyth, feedId);
        // A failed read, of any shape, is no information.
        if (!read || snap.price <= 0) return;
        if (block.timestamp > snap.publishTime + uint256(_c(Kind.PythMaxStaleness, 0, v))) return;
        uint256 pythScaled = _pythPriceToScale(uint256(uint64(snap.price)), snap.expo, chainlinkDecimals);
        if (pythScaled == 0) return;
        uint256 confBps = (uint256(snap.conf) * BPS) / uint256(uint64(snap.price));
        if (confBps > uint256(_c(Kind.PythConfidenceMaxBps, 0, v))) return;
        uint256 absDelta = chainlinkPrice > pythScaled ? chainlinkPrice - pythScaled : pythScaled - chainlinkPrice;
        uint256 deviationBps = (absDelta * BPS) / chainlinkPrice;
        uint256 maxDev = uint256(_c(Kind.PythMaxDeviationBps, 0, v));
        if (deviationBps > maxDev) {
            revert OracleCrossCheckDivergence(asset, chainlinkPrice, pythScaled, deviationBps, maxDev);
        }
    }
    // slither-disable-end pyth-unchecked-confidence
    // slither-disable-end pyth-unchecked-publishtime

    /// @dev Pyth's `getPriceUnsafe` by the safe read: `(int64 price, uint64
    ///      conf, int32 expo, uint256 publishTime)`, 128 bytes, each word
    ///      within its type.
    function _readPyth(address pyth, bytes32 feedId) private view returns (bool ok, IPyth.Price memory p) {
        bytes memory ret;
        (ok, ret) = LibSafeRead.read(pyth, abi.encodeCall(IPyth.getPriceUnsafe, (feedId)), PYTH_READ_GAS, 128);
        if (!ok) return (false, p);
        (bool a, int256 price) = LibSafeRead.asInt(ret, 0, 64);
        (bool b, uint256 conf) = LibSafeRead.asUint(ret, 1, 64);
        (bool c, int256 expo) = LibSafeRead.asInt(ret, 2, 32);
        if (!a || !b || !c) return (false, p);
        // safe: each fits its type, checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        p.price = int64(price);
        // forge-lint: disable-next-line(unsafe-typecast)
        p.conf = uint64(conf);
        // forge-lint: disable-next-line(unsafe-typecast)
        p.expo = int32(expo);
        p.publishTime = uint256(LibSafeRead.word(ret, 3));
    }

    /// @dev Pyth's (price, expo) in `targetDecimals`; 0 (treated as no data)
    ///      when the scale step exceeds 30 decimals either way.
    function _pythPriceToScale(uint256 magnitude, int32 expo, uint8 targetDecimals) private pure returns (uint256) {
        int256 net = int256(uint256(targetDecimals)) + int256(expo);
        if (net >= 0) {
            if (net > 30) return 0;
            // forge-lint: disable-next-line(unsafe-typecast)
            return magnitude * (10 ** uint256(net));
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 down = uint256(-net);
        if (down > 30) return 0;
        return magnitude / (10 ** down);
    }

    // ─── The per-asset cross-check (#4009, PRC-111, PRC-112) ─────────────

    /// @dev A cross-check setting, or its default while unset.
    function _ccSetting(Kind kind, uint64 dflt) private view returns (uint256) {
        uint256 x = uint256(_cfg[_id(kind, 0)]);
        return x == 0 ? dflt : x;
    }

    /// @dev One reading of the cross-check source the guard has set for
    ///      `asset`. Applies the rule only: nothing is set → nothing checked.
    ///      A counting reading that agrees confirms the answer, a muted
    ///      cross-check's included. One that differs refuses the answer at
    ///      any age, unless the asset's cross-check is muted. An answer older
    ///      than the general limit and confirmed by no reading is refused
    ///      {CrossCheckReadingNeeded}, unless it is on a peg, or the read is a
    ///      close-out's and an announced silence is open.
    function _enforceCrossCheck(address asset, uint256 primary, uint8 dec, uint256 at, Ver memory v, bool closeOut)
        private
        view
    {
        // A removal reaches every price version at once (PRC-213): while the
        // live setting is removed, no version reads a cross-check. A restore
        // waits the delay and gives each version back its own.
        bytes32 id = _id(Kind.CrossCheckFeed, _w(asset));
        if (_cfg[id] == bytes32(0)) return;
        bytes32 feedId = v.latest ? _cfg[id] : _valueAt(id, v.g);
        if (feedId == bytes32(0)) return;
        Reading memory r = _crossCheckReading(feedId, primary, dec, v);
        if (r.counts) {
            uint256 maxDev = uint256(_c(Kind.SecondaryMaxDeviationBps, 0, v));
            if (r.deviationBps <= maxDev) return;
            // PRC-114: refused at any age, muted or not (a mute only refuses
            // more, PRC-122); only the reading ceasing to count or a removal
            // under its announced wait (PRC-213) lifts it.
            revert OracleCrossCheckDivergence(asset, primary, r.reading, r.deviationBps, maxDev);
        }
        if (!_needsReading(primary, dec, at, v)) return;
        if (closeOut && v.latest && _waitOpen(asset, r)) return;
        revert CrossCheckReadingNeeded(asset, feedId);
    }

    /// @dev A cross-check reading. `valid`: positive, sure of itself within
    ///      the confidence bound and scalable, whatever its age. `counts`:
    ///      valid, not from the future and fresh within the reading limit
    ///      (PRM-038). `publishTime` is the newest reading the source holds,
    ///      as it reports it (0 when it could not be read).
    struct Reading {
        bool valid;
        bool counts;
        uint256 reading;
        uint256 deviationBps;
        uint256 publishTime;
    }

    // The publishTime and confidence gates are below; both are tested.
    // slither-disable-start pyth-unchecked-publishtime
    // slither-disable-start pyth-unchecked-confidence
    function _crossCheckReading(bytes32 feedId, uint256 primary, uint8 dec, Ver memory v)
        private
        view
        returns (Reading memory r)
    {
        address pyth = _ca(Kind.PythOracle, 0, v);
        if (pyth == address(0)) return r;
        (bool read, IPyth.Price memory snap) = _readPyth(pyth, feedId);
        if (!read) return r;
        r.publishTime = snap.publishTime;
        if (snap.price <= 0) return r;
        uint256 mag = uint256(uint64(snap.price));
        if ((uint256(snap.conf) * BPS) / mag > uint256(_c(Kind.PythConfidenceMaxBps, 0, v))) return r;
        r.reading = _pythPriceToScale(mag, snap.expo, dec);
        if (r.reading == 0) return r;
        r.valid = true;
        uint256 diff = primary > r.reading ? primary - r.reading : r.reading - primary;
        r.deviationBps = (diff * BPS) / primary;
        r.counts = snap.publishTime <= block.timestamp
            && block.timestamp - snap.publishTime
                <= _ccSetting(Kind.CrossCheckReadingMaxAge, CROSS_CHECK_READING_MAX_AGE_DEFAULT);
    }
    // slither-disable-end pyth-unchecked-confidence
    // slither-disable-end pyth-unchecked-publishtime

    /// @dev Whether an answer last updated at `at` needs a reading: it is
    ///      older than the general limit and not on a peg.
    function _needsReading(uint256 primary, uint8 dec, uint256 at, Ver memory v) private view returns (bool) {
        if (block.timestamp - at <= _ccSetting(Kind.CrossCheckNeedAfter, CROSS_CHECK_NEED_AFTER_DEFAULT)) {
            return false;
        }
        // safe: an 8-decimal answer within a peg is far below int256's range.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (dec == 8 && primary <= uint256(uint128(type(int128).max)) && _answerWithinAnyPeg(int256(primary), 8, v)) {
            return false;
        }
        return true;
    }

    /// @dev The announced silence of `asset`'s cross-check (PRC-113): when it
    ///      was noted, and the span a close-out may use the primary in, from
    ///      one wait [PRM-114] after the notice to two waits after it. Time in
    ///      the latest sequencer outage window after the notice does not
    ///      count toward either wait (PRC-115): the span moves later by that
    ///      overlap, as a loan's late fee does ({LibLoanClock.lateFeeStart}),
    ///      so it keeps moving while the outage window lasts.
    function _waitWindow(address asset) private view returns (uint64 notedAt, uint64 opensAt, uint64 closesAt) {
        notedAt = crossCheckWaitAt[asset];
        if (notedAt == 0) return (0, 0, 0);
        uint256 cap = _ccSetting(Kind.CrossCheckWaitCap, CROSS_CHECK_WAIT_CAP_DEFAULT);
        (uint256 downAt, uint256 windowEnd) = _outageWindow(sequencerFeed());
        uint256 lo = downAt > notedAt ? downAt : notedAt;
        uint256 hi = windowEnd < block.timestamp ? windowEnd : block.timestamp;
        uint256 start = notedAt + (hi > lo ? hi - lo : 0);
        return (notedAt, uint64(start + cap), uint64(start + 2 * cap));
    }

    /// @dev The silence noted for `asset` still stands: the source holds no
    ///      reading that counted when it was published at or after the
    ///      notice (PRC-113). A valid reading (positive, sure of itself;
    ///      PRC-111) counts at its own publish time, so one published at or
    ///      after the notice ends the silence for good, and then confirms or
    ///      refuses while it is fresh. A non-positive or unsure one ends
    ///      nothing, and bringing the source's last reading again cannot
    ///      cancel an announcement: it was published before the notice, which
    ///      was refused while any reading counted.
    function _waitStands(uint64 notedAt, Reading memory r) private pure returns (bool) {
        return notedAt != 0 && !(r.valid && r.publishTime >= notedAt);
    }

    /// @dev A close-out may use the primary alone now (PRC-113): the silence
    ///      stands, and now is from one wait after the notice to two waits
    ///      after it, sequencer outage time not counted (PRC-115). The primary
    ///      has already passed its own feed's update window.
    function _waitOpen(address asset, Reading memory r) private view returns (bool) {
        (uint64 notedAt, uint64 opensAt, uint64 closesAt) = _waitWindow(asset);
        if (!_waitStands(notedAt, r)) return false;
        return block.timestamp >= opensAt && block.timestamp <= closesAt;
    }

    /// @dev {crossCheckState}: read whole, refusing nothing but the primary.
    ///      A rate-priced token is cross-checked on its underlying: ask about
    ///      the underlying.
    function _crossCheckState(address asset) private view returns (CrossCheckState memory st) {
        LibSafeRead.requireGas(PRICE_READ_GAS);
        Ver memory v = _latest();
        (uint256 primary, uint8 dec, uint256 at) = _primaryPrice(asset, v);
        st.primary = primary;
        st.primaryUpdatedAt = uint64(at);
        st.feedId = _c(Kind.CrossCheckFeed, _w(asset), v);
        st.muted = crossCheckMuted[asset];
        st.readingMaxAge = uint64(_ccSetting(Kind.CrossCheckReadingMaxAge, CROSS_CHECK_READING_MAX_AGE_DEFAULT));
        (st.waitNotedAt, st.waitOpensAt, st.waitClosesAt) = _waitWindow(asset);
        if (st.feedId == bytes32(0) || primary == 0) return st;
        Reading memory r = _crossCheckReading(st.feedId, primary, dec, v);
        st.newestPublishTime = r.publishTime > type(uint64).max ? type(uint64).max : uint64(r.publishTime);
        st.readingCounts = r.counts;
        st.reading = r.reading;
        st.deviationBps = r.deviationBps;
        bool agrees = r.counts && r.deviationBps <= uint256(_c(Kind.SecondaryMaxDeviationBps, 0, v));
        st.diverging = r.counts && !agrees;
        st.needed = !agrees && _needsReading(primary, dec, at, v);
        if (!st.needed) return st;
        st.waitOpen = _waitOpen(asset, r);
        bool running = _waitStands(st.waitNotedAt, r) && block.timestamp <= st.waitClosesAt;
        (, uint256 outageEnd) = _outageWindow(sequencerFeed());
        st.waitNoteable = !r.counts && !running && outageEnd <= block.timestamp;
    }

    /// @dev Every secondary unavailable: accept the primary alone. Any one
    ///      counted source agreeing: accept. Some disagreeing and none
    ///      agreeing: revert {OraclePriceDivergence}.
    function _enforceSecondaryQuorum(address asset, uint256 primary, uint8 dec, Ver memory v) private view {
        bytes32 symbol = _secondarySymbol(asset, v);
        if (symbol == bytes32(0)) return;
        SecondaryStatus[3] memory st = _secondaryStatuses(symbol, primary, dec, v);
        if (st[0] == SecondaryStatus.Agree || st[1] == SecondaryStatus.Agree || st[2] == SecondaryStatus.Agree) return;
        if (st[0] == SecondaryStatus.Disagree || st[1] == SecondaryStatus.Disagree || st[2] == SecondaryStatus.Disagree) {
            revert OraclePriceDivergence();
        }
    }

    /// @dev The one reading of every source as the quorum counts it, in
    ///      {Source} order: a removed source is not asked, and a muted
    ///      source's agreement reads as no data while its disagreement stands.
    function _secondaryStatuses(bytes32 symbol, uint256 primary, uint8 dec, Ver memory v)
        private
        view
        returns (SecondaryStatus[3] memory st)
    {
        st[0] = _asCounted(Source.Tellor, _checkSecondary(Source.Tellor, symbol, primary, dec, v));
        st[1] = _asCounted(Source.Api3, _checkSecondary(Source.Api3, symbol, primary, dec, v));
        st[2] = _asCounted(Source.Dia, _checkSecondary(Source.Dia, symbol, primary, dec, v));
    }

    function _asCounted(Source source, SecondaryStatus status) private view returns (SecondaryStatus) {
        if (status == SecondaryStatus.Agree && secondaryState[source] == SecondaryState.Muted) {
            return SecondaryStatus.Unavailable;
        }
        return status;
    }

    /// @dev One secondary source's reading of `symbol` against `primary`,
    ///      by the safe read: Tellor SpotPrice (the newest value reported at
    ///      least {TELLOR_DISPUTE_BUFFER} ago, #665, 18 decimals), the API3
    ///      dAPI `<SYMBOL>/<NUMERAIRE>` (18 decimals) or the DIA key
    ///      `<SYMBOL>/<NUMERAIRE>` (8 decimals). A failed read of any shape or
    ///      length is {SecondaryReading.ReadFailed}, never a revert.
    function _readSecondary(Source source, bytes32 symbol, uint256 primary, uint8 dec, Ver memory v)
        private
        view
        returns (SecondaryReading)
    {
        if (secondaryState[source] == SecondaryState.Removed) return SecondaryReading.Removed;
        address src = _ca(Kind.SecondarySource, bytes32(uint256(uint8(source))), v);
        if (src == address(0)) return SecondaryReading.Unset;
        (bool named, bytes memory data, uint256 cap, uint256 len) = _secondaryCall(source, symbol);
        if (!named) return SecondaryReading.NoReading;
        (bool read, bytes memory ret) = LibSafeRead.read(src, data, cap, len);
        if (!read) return SecondaryReading.ReadFailed;
        (bool well, uint256 value, uint8 valueDec, uint256 at) = _secondaryReading(source, ret);
        if (!well) return SecondaryReading.ReadFailed;
        if (value == 0 || at == 0 || at > block.timestamp) return SecondaryReading.NoReading;
        if (block.timestamp - at > uint256(_c(Kind.SecondaryMaxStaleness, 0, v))) return SecondaryReading.NoReading;
        SecondaryStatus st = _classify(primary, _rescale(value, valueDec, dec), v);
        if (st == SecondaryStatus.Agree) return SecondaryReading.Agree;
        if (st == SecondaryStatus.Disagree) return SecondaryReading.Disagree;
        return SecondaryReading.NoReading;
    }

    /// @dev {_readSecondary} as the quorum counts it.
    function _checkSecondary(Source source, bytes32 symbol, uint256 primary, uint8 dec, Ver memory v)
        private
        view
        returns (SecondaryStatus)
    {
        SecondaryReading r = _readSecondary(source, symbol, primary, dec, v);
        if (r == SecondaryReading.Agree) return SecondaryStatus.Agree;
        if (r == SecondaryReading.Disagree) return SecondaryStatus.Disagree;
        return SecondaryStatus.Unavailable;
    }

    /// @notice What each secondary source's read gives for `asset` now, in
    ///         {Source} order, against the asset's primary price (#4003): the
    ///         view the daily launch check reads to report a source that is
    ///         set but never counts. Reverts as {getAssetPrice} does when the
    ///         primary cannot be read; every entry is `Unset` when the asset
    ///         has no registered pair name.
    function secondaryReadings(address asset) external view throughGuard returns (SecondaryReading[3] memory out) {
        LibSafeRead.requireGas(PRICE_READ_GAS);
        Ver memory v = _latest();
        bytes32 h = _c(Kind.RateBinding, _w(asset), v);
        if (h != bytes32(0)) asset = _rateBinding[h].underlying;
        (uint256 primary, uint8 dec,) = _primaryPrice(asset, v);
        bytes32 symbol = _secondarySymbol(asset, v);
        if (symbol == bytes32(0) || primary == 0) return out;
        for (uint256 i; i < 3; ++i) out[i] = _readSecondary(Source(i), symbol, primary, dec, v);
    }

    /// @dev Agree within the secondary tolerance; a secondary that scales to
    ///      zero is no data.
    function _classify(uint256 primary, uint256 secondary, Ver memory v) private view returns (SecondaryStatus) {
        if (secondary == 0) return SecondaryStatus.Unavailable;
        uint256 diff = primary > secondary ? primary - secondary : secondary - primary;
        if ((diff * BPS) / primary > uint256(_c(Kind.SecondaryMaxDeviationBps, 0, v))) return SecondaryStatus.Disagree;
        return SecondaryStatus.Agree;
    }

    /// @dev #2745: the asset's price identity is the base symbol of its
    ///      registered pair, never the token's own `symbol()`. Looked up
    ///      under the quotes the primary tries, in its order. WETH is ETH.
    ///      Zero (every secondary Unavailable) when no pair is registered.
    function _secondarySymbol(address asset, Ver memory v) private view returns (bytes32) {
        if (asset != address(0) && asset == _ca(Kind.Weth, 0, v)) return bytes32("ETH");
        address registry = _ca(Kind.FeedRegistry, 0, v);
        if (registry == address(0)) return bytes32(0);
        bytes32 symbol = _pairBase(registry, asset, PAD_DENOMINATOR, v);
        if (symbol == bytes32(0)) symbol = _pairBase(registry, asset, ETH_DENOMINATOR, v);
        return symbol;
    }

    /// @dev One `pairBase` read at the read's version, by the safe read; a
    ///      failure or a reply that is not one word is no name.
    function _pairBase(address registry, address base, address quote, Ver memory v)
        private
        view
        returns (bytes32 symbol)
    {
        bytes memory call = v.latest
            ? abi.encodeCall(IFeedRegistryPairBase.pairBase, (base, quote))
            : abi.encodeCall(IVersionedFeedRegistry.pairBaseAt, (base, quote, v.r));
        (bool ok, bytes memory ret) = LibSafeRead.read(registry, call, REGISTRY_READ_GAS, 32);
        if (ok) symbol = LibSafeRead.word(ret, 0);
    }
}
