// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {Erc4626RateReader} from "../src/oracle/rate/Erc4626RateReader.sol";
import {PriceGuardDeployment} from "../script/lib/PriceGuardDeployment.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {MockPythNewest} from "./mocks/MockPythNewest.sol";
import {VersionFeed, VersionToken} from "./PriceGuardVersionTest.t.sol";

/// @dev A token-rate reader whose rate the test sets.
contract SetRateReader {
    uint256 public value;

    function set(uint256 v) external {
        value = v;
    }

    function rate(address, address) external view returns (uint256) {
        return value;
    }
}

/// @dev A minimal ERC-4626-shaped share: `convertToAssets` is set by the test.
contract ShareMock {
    address public asset;
    uint8 public decimals;
    uint256 public assetsPerShare;

    constructor(address asset_, uint8 decimals_) {
        asset = asset_;
        decimals = decimals_;
    }

    function setAssetsPerShare(uint256 a) external {
        assetsPerShare = a;
    }

    function convertToAssets(uint256 shares) external view returns (uint256) {
        return shares * assetsPerShare / (10 ** uint256(decimals));
    }
}

/// @dev An underlying with settable decimals.
contract DecToken {
    uint8 public decimals;

    constructor(uint8 d) {
        decimals = d;
    }
}

/**
 * @title  PriceGuardRateTest
 * @notice #3683: collateral priced by an exchange rate. The price is the
 *         underlying's price times the accepted rate, the lower of that and
 *         a bound market feed; the rate never jumps up, a large fall stops
 *         trust until it is confirmed on one rule, and a binding starts from
 *         the rate reported when it was proposed.
 */
contract PriceGuardRateTest is Test {
    address internal constant USD = 0x0000000000000000000000000000000000000348;
    address internal constant ETH = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;
    bytes32 internal constant DIR = keccak256("directory");

    VaipakamFeedRegistry internal reg;
    PriceGuard internal guard;
    VersionFeed internal ethUsd;
    VersionFeed internal linkUsd;
    address internal link;
    address internal wrapped;
    SetRateReader internal reader;

    function setUp() public {
        vm.chainId(84532);
        vm.warp(1_800_000_000);
        reg = new VaipakamFeedRegistry(address(this), address(this));
        reg.setDelay(0);
        ethUsd = new VersionFeed("ETH / USD", 8, 3000e8);
        link = address(new VersionToken());
        wrapped = address(new VersionToken());
        PriceGuardState.Change[] memory c = new PriceGuardState.Change[](2);
        c[0] = PriceGuardState.Change(PriceGuardState.Kind.FeedRegistry, 0, _w(address(reg)));
        c[1] = PriceGuardState.Change(PriceGuardState.Kind.EthNumeraireFeed, 0, _w(address(ethUsd)));
        guard = PriceGuard(PriceGuardDeployment.build(address(this), address(this), _identity(), 0, c));
        linkUsd = new VersionFeed("LINK / USD", 8, 10e8);
        _registry(link, USD, VaipakamFeedRegistry.EntryKind.Price, address(0), address(linkUsd), 8, "LINK / USD");
        reader = new SetRateReader();
        reader.set(1.1e18);
    }

    // ─── price ───────────────────────────────────────────────────────────

    function test_PriceIsTheUnderlyingTimesTheRate() public {
        _bind(_readerBinding(500, address(0)));
        assertTrue(guard.isRatePriced(wrapped));
        (uint256 p, uint8 d) = guard.getAssetPrice(wrapped);
        assertEq(d, 8);
        assertEq(p, 11e8, "10 USD x 1.1");
    }

    function test_ARateFeedPricesLikeAReader() public {
        VersionFeed rf = new VersionFeed("wLINK / LINK exchange rate", 18, 1.2e18);
        _registry(wrapped, link, VaipakamFeedRegistry.EntryKind.Rate, address(0), address(rf), 18, "wLINK / LINK exchange rate");
        PriceGuardState.RateBinding memory b = _readerBinding(500, address(0));
        b.source = address(rf);
        b.sourceIsReader = false;
        b.rateHeartbeat = 3600;
        _bind(b);
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 12e8);
    }

    function test_AnErc4626ShareIsReadThroughItsReader() public {
        DecToken under = new DecToken(6);
        VersionFeed uf = new VersionFeed("UND / USD", 8, 1e8);
        _registry(address(under), USD, VaipakamFeedRegistry.EntryKind.Price, address(0), address(uf), 8, "UND / USD");
        ShareMock share = new ShareMock(address(under), 18);
        share.setAssetsPerShare(1.05e6); // one share = 1.05 UND
        Erc4626RateReader r = new Erc4626RateReader();
        PriceGuardState.RateBinding memory b = PriceGuardState.RateBinding({
            underlying: address(under),
            source: address(r),
            sourceIsReader: true,
            rateHeartbeat: 0,
            marketFeed: address(0),
            marketHeartbeat: 0,
            maxRiseBpsPerDay: 50,
            maxFallBps: 500
        });
        bytes32 h = guard.proposeRateBinding(address(share), b);
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(address(share)));
        assertEq(guard.rateStateOf(address(share), h).accepted, 1.05e18);
        (uint256 p,) = guard.getAssetPrice(address(share));
        assertEq(p, 1.05e8);
    }

    function test_TheMarketFeedCanOnlyLowerThePrice() public {
        VersionFeed mf = new VersionFeed("wLINK / USD", 8, 10.5e8);
        _registry(wrapped, USD, VaipakamFeedRegistry.EntryKind.Price, address(0), address(mf), 8, "wLINK / USD");
        _bind(_readerBinding(500, address(mf)));
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 10.5e8, "the market is below the rate price");
        mf.set(12e8);
        (p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 11e8, "the market above the rate price does not raise it");
    }

    // ─── the rate never jumps up ─────────────────────────────────────────

    /// @custom:spec PRC-151 extra
    function test_AnInflatedRateMovesThePriceByAtMostOneDaysBound() public {
        bytes32 h = _bind(_readerBinding(500, address(0)));
        vm.warp(vm.getBlockTimestamp() + 10 days);
        linkUsd.touch();
        ethUsd.touch();
        reader.set(2e18);
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 11e8 * 101 / 100, "one day's 1% at most, however old the record");
        guard.recordRate(wrapped, h);
        guard.recordRate(wrapped, h);
        assertEq(guard.rateStateOf(wrapped, h).accepted, 1.1e18 * 101 / 100, "a second record in the block adds nothing");
    }

    // ─── a fall ──────────────────────────────────────────────────────────

    /// @custom:spec PRC-151 extra
    function test_ASmallFallIsTakenAtOnce() public {
        bytes32 h = _bind(_readerBinding(500, address(0)));
        reader.set(1.08e18); // under 5%
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 10.8e8);
        guard.recordRate(wrapped, h);
        assertEq(guard.rateStateOf(wrapped, h).accepted, 1.08e18);
    }

    /// @custom:spec PRC-152 extra
    function test_AFallPastTheBoundIsDistrustedUntilConfirmed() public {
        bytes32 h = _bind(_readerBinding(500, address(0)));
        reader.set(0.9e18);
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPrice(wrapped);
        guard.recordRate(wrapped, h);
        assertGt(guard.rateStateOf(wrapped, h).observedSince, 0);

        vm.expectRevert();
        guard.confirmRate(wrapped, h); // the observation is not over

        vm.warp(vm.getBlockTimestamp() + 3 hours);
        reader.set(0.88e18);
        guard.recordRate(wrapped, h); // a small further fall: the lowest moves
        vm.warp(vm.getBlockTimestamp() + 6 hours);
        reader.set(0.95e18); // the source reports higher at confirmation
        linkUsd.touch();
        ethUsd.touch();
        guard.confirmRate(wrapped, h);
        PriceGuardState.RateState memory st = guard.rateStateOf(wrapped, h);
        assertEq(st.accepted, 0.88e18, "the lowest since the fall, chosen by no one");
        assertEq(st.observedSince, 0);
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 8.8e8, "and it rises from there only under the daily bound");
    }

    /// @custom:spec PRC-152 extra
    function test_AFurtherFallRestartsTheObservation() public {
        bytes32 h = _bind(_readerBinding(500, address(0)));
        reader.set(0.9e18);
        guard.recordRate(wrapped, h);
        vm.warp(vm.getBlockTimestamp() + 5 hours);
        reader.set(0.8e18); // past the bound again, from the lowest
        guard.recordRate(wrapped, h);
        assertEq(guard.rateStateOf(wrapped, h).observedSince, vm.getBlockTimestamp());
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        linkUsd.touch();
        ethUsd.touch();
        vm.expectRevert();
        guard.confirmRate(wrapped, h);
    }

    function test_MutingIsInstantAndDistrustsEveryRead() public {
        _bind(_readerBinding(500, address(0)));
        guard.muteRateSource(wrapped);
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPrice(wrapped);
    }

    /// @notice PRC-154: a mute reaches every price version at once, an open
    ///         loan's older one included, and reads as a distrusted price,
    ///         never as no price.
    /// @custom:spec PRC-154 extra
    function test_AMuteDistrustsAnOlderVersionToo() public {
        _bind(_readerBinding(500, address(0)));
        (uint64 g, uint64 r) = guard.priceVersion();
        bytes32 subject = _w(address(linkUsd));
        guard.proposeChange(PriceGuardState.Kind.FeedMaxStaleness, subject, bytes32(uint256(600)));
        guard.executeChange(PriceGuardState.Kind.FeedMaxStaleness, subject);
        (uint64 g2,) = guard.priceVersion();
        assertEq(g2, g + 1, "a newer version exists");
        (uint256 p,) = guard.getAssetPriceAt(wrapped, g, r);
        assertEq(p, 11e8, "the older version is priced before the mute");

        guard.muteRateSource(wrapped);
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPriceAt(wrapped, g, r);
        (IPriceGuard.PriceStatus s,,) = guard.getAssetPriceStatusAt(wrapped, g, r);
        assertEq(uint8(s), uint8(IPriceGuard.PriceStatus.Divergent), "distrusted at the older version");
        (s,,) = guard.getAssetPriceStatus(wrapped);
        assertEq(uint8(s), uint8(IPriceGuard.PriceStatus.Divergent), "and at the newest");
    }

    /// @notice PRC-150: the underlying keeps every check. An underlying that
    ///         is itself distrusted leaves the rate-priced token distrusted,
    ///         never priced and never "no price".
    /// @custom:spec PRC-150 extra
    function test_ADistrustedUnderlyingDistrustsTheToken() public {
        _bind(_readerBinding(500, address(0)));
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 11e8);

        linkUsd.set(0);
        (IPriceGuard.PriceStatus s,,) = guard.getAssetPriceStatus(link);
        assertEq(uint8(s), uint8(IPriceGuard.PriceStatus.Divergent), "the underlying is distrusted");
        vm.expectRevert();
        guard.getAssetPrice(wrapped);
        (s,,) = guard.getAssetPriceStatus(wrapped);
        assertEq(uint8(s), uint8(IPriceGuard.PriceStatus.Divergent), "so is the token");
    }

    // ─── how a binding starts ────────────────────────────────────────────

    function test_TheFirstRateIsTheOneReportedAtProposal() public {
        guard.raiseDelay(1 days);
        bytes32 h = guard.proposeRateBinding(wrapped, _readerBinding(500, address(0)));
        assertEq(guard.rateStateOf(wrapped, h).accepted, 1.1e18);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        linkUsd.touch();
        ethUsd.touch();
        reader.set(3e18); // pushed up for the execution
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        assertEq(guard.rateStateOf(wrapped, h).accepted, 1.1e18 * 101 / 100, "execution takes the lower value");
    }

    function test_ACorrectionWhilePendingLowersTheRateWithoutDistrust() public {
        guard.raiseDelay(1 days);
        bytes32 h = guard.proposeRateBinding(wrapped, _readerBinding(500, address(0)));
        reader.set(0.9e18); // past the 5% bound
        guard.recordRate(wrapped, h);
        PriceGuardState.RateState memory st = guard.rateStateOf(wrapped, h);
        assertEq(st.accepted, 0.9e18);
        assertEq(st.observedSince, 0, "nothing is priced from a pending binding");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        linkUsd.touch();
        ethUsd.touch();
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 9e8);

        reader.set(0.8e18); // the same kind of fall, now live
        guard.recordRate(wrapped, h);
        assertGt(guard.rateStateOf(wrapped, h).observedSince, 0, "after execution the fall rule applies");
    }

    function test_ARateBindingIsSetOnlyThroughItsProposal() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                PriceGuardState.InvalidChange.selector, PriceGuardState.Kind.RateBinding, _w(wrapped), bytes32(uint256(1))
            )
        );
        guard.proposeChange(PriceGuardState.Kind.RateBinding, _w(wrapped), bytes32(uint256(1)));
    }

    function test_ABindingChangeRaisesThePriceVersion() public {
        uint64 g = guard.epoch();
        _bind(_readerBinding(500, address(0)));
        assertEq(guard.epoch(), g + 1);
        (uint256 p,) = guard.getAssetPriceAt(wrapped, g + 1, reg.epoch());
        assertEq(p, 11e8);
        guard.proposeChange(PriceGuardState.Kind.RateBinding, _w(wrapped), bytes32(0));
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        assertFalse(guard.isRatePriced(wrapped));
        (p,) = guard.getAssetPriceAt(wrapped, g + 1, reg.epoch());
        assertEq(p, 11e8, "a loan on the old version keeps its binding");
    }

    function test_TheUnderlyingMayNotItselfBeRatePriced() public {
        _bind(_readerBinding(500, address(0)));
        address w2 = address(new VersionToken());
        PriceGuardState.RateBinding memory b = _readerBinding(500, address(0));
        b.underlying = wrapped;
        vm.expectRevert();
        guard.proposeRateBinding(w2, b);
    }

    // ─── the underlying's own price source ───────────────────────────────

    /// @notice PRC-153: an underlying whose feed was removed while the
    ///         binding waited no longer supports it. The binding does not
    ///         come into force and stays waiting; with the feed back it does.
    /// @custom:spec PRC-153 extra
    function test_AnUnderlyingWithoutASourceStopsTheExecution() public {
        guard.raiseDelay(1 days);
        bytes32 h = guard.proposeRateBinding(wrapped, _readerBinding(500, address(0)));
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _touchAll();
        _removeLinkFeed();
        uint64 e = guard.epoch();
        vm.expectRevert(
            abi.encodeWithSelector(
                PriceGuardState.InvalidChange.selector, PriceGuardState.Kind.RateBinding, _w(wrapped), h
            )
        );
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        assertEq(guard.epoch(), e, "no new version");
        assertFalse(guard.isRatePriced(wrapped));

        _registry(link, USD, VaipakamFeedRegistry.EntryKind.Price, address(0), address(linkUsd), 8, "LINK / USD");
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        assertTrue(guard.isRatePriced(wrapped), "it was still waiting");
    }

    /// @notice An underlying whose price is only distrusted at that moment (a
    ///         late feed) has a source, so the binding comes into force and
    ///         answers once the feed does.
    function test_AnUnderlyingOnlyLateDoesNotStopTheExecution() public {
        guard.raiseDelay(1 days);
        guard.proposeRateBinding(wrapped, _readerBinding(500, address(0)));
        vm.warp(vm.getBlockTimestamp() + 10 days);
        assertEq(uint8(_status(link)), uint8(IPriceGuard.PriceStatus.Divergent), "late, not without a source");
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent));
        _touchAll();
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Priced));
    }

    /// @notice #4003: an underlying that loses its source while the binding is
    ///         in force leaves the token's price distrusted, by the token's
    ///         name; only the underlying itself has no price.
    /// @custom:spec PRC-153 extra
    function test_AnUnderlyingThatLosesItsSourceDistrustsTheToken() public {
        _bind(_readerBinding(500, address(0)));
        _removeLinkFeed();
        assertEq(uint8(_status(link)), uint8(IPriceGuard.PriceStatus.Unavailable));
        vm.expectRevert(IPriceGuard.NoPriceFeed.selector);
        guard.getAssetPrice(link);
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent));
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PriceRouteIncomplete.selector, wrapped));
        guard.getAssetPrice(wrapped);
    }

    // ─── a waiting fall and the price versions ───────────────────────────

    /// @notice PRC-232: a fall waiting on the binding in force holds at every
    ///         price version, an open loan's older binding included, until it
    ///         is confirmed.
    /// @custom:spec PRC-232 extra
    function test_AWaitingFallHoldsAtAnOlderBindingToo() public {
        _bind(_readerBinding(500, address(0)));
        (uint64 g, uint64 r) = guard.priceVersion();
        bytes32 h2 = _bind(_readerBinding(600, address(0)));

        reader.set(0.9e18);
        guard.recordRate(wrapped, h2);
        reader.set(1.1e18); // the source is back, the fall is not confirmed
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPriceAt(wrapped, g, r);
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent), "and at the newest");

        vm.warp(vm.getBlockTimestamp() + 6 hours);
        _touchAll();
        guard.confirmRate(wrapped, h2);
        (uint256 p,) = guard.getAssetPriceAt(wrapped, g, r);
        assertEq(p, 11e8, "the older binding's own accepted rate");
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Priced));
    }

    /// @notice A fall the source in force reports counts for an older version
    ///         before anyone has recorded it, though that version reads another
    ///         source whose rate stands.
    function test_AFallTheSourceInForceReportsHoldsAtAnOlderVersion() public {
        (uint64 g, uint64 r, SetRateReader other) = _rebindToAnotherSource();
        (uint256 p,) = guard.getAssetPriceAt(wrapped, g, r);
        assertEq(p, 11e8, "the older version is priced while both rates stand");

        other.set(0.9e18);
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPriceAt(wrapped, g, r);
    }

    /// @notice A source in force that doesn't answer stops no older version by
    ///         itself.
    function test_ASilentSourceInForceLeavesAnOlderVersionReadable() public {
        (uint64 g, uint64 r, SetRateReader other) = _rebindToAnotherSource();
        other.set(0);
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent), "the newest has no rate");
        (uint256 p,) = guard.getAssetPriceAt(wrapped, g, r);
        assertEq(p, 11e8, "the older version reads its own source");
    }

    /// @dev Binds the token to `reader`, notes the version, then binds it to a
    ///      second source at the same rate.
    function _rebindToAnotherSource() private returns (uint64 g, uint64 r, SetRateReader other) {
        _bind(_readerBinding(500, address(0)));
        (g, r) = guard.priceVersion();
        other = new SetRateReader();
        other.set(1.1e18);
        PriceGuardState.RateBinding memory next = _readerBinding(500, address(0));
        next.source = address(other);
        _bind(next);
    }

    /// @notice A fall recorded on an earlier binding alone holds back only the
    ///         versions that read it, never the binding in force.
    function test_AFallOnAnEarlierBindingLeavesTheNewestReadable() public {
        bytes32 h1 = _bind(_readerBinding(500, address(0)));
        (uint64 g, uint64 r) = guard.priceVersion();
        _bind(_readerBinding(600, address(0)));
        reader.set(0.9e18);
        guard.recordRate(wrapped, h1);
        reader.set(1.1e18);
        (uint256 p,) = guard.getAssetPrice(wrapped);
        assertEq(p, 11e8);
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPriceAt(wrapped, g, r);
    }

    /// @notice An earlier binding set in force again with a fall still waiting
    ///         on it counts for every version from that moment.
    function test_ABindingThatReturnsWithAWaitingFallHoldsEveryVersion() public {
        PriceGuardState.RateBinding memory first = _readerBinding(500, address(0));
        bytes32 h1 = _bind(first);
        _bind(_readerBinding(600, address(0)));
        (uint64 g, uint64 r) = guard.priceVersion();
        reader.set(0.9e18);
        guard.recordRate(wrapped, h1);
        reader.set(1.1e18);
        (uint256 p,) = guard.getAssetPriceAt(wrapped, g, r);
        assertEq(p, 11e8);
        _bind(first);
        vm.expectRevert(abi.encodeWithSelector(IPriceGuard.RatePriceDistrusted.selector, wrapped));
        guard.getAssetPriceAt(wrapped, g, r);
    }

    // ─── the window of a rate feed and a market feed ─────────────────────

    /// @notice PRC-153: a rate feed counts for its window plus a tenth of it,
    ///         at least 2 minutes and at most an hour, and not a second
    ///         longer. Its own heartbeat, never a flat hour.
    /// @custom:spec PRC-153 extra
    function test_ARateFeedCountsForItsWindowAndMargin() public {
        VersionFeed rf = new VersionFeed("wLINK / LINK exchange rate", 18, 1.1e18);
        address feed = address(0);
        uint32[3] memory windows = [uint32(1 hours), 24 hours, 60];
        uint256[3] memory oldest = [uint256(66 minutes), 25 hours, 3 minutes];
        for (uint256 i; i < 3; ++i) {
            rf.touch();
            _touchAll();
            _registry(wrapped, link, VaipakamFeedRegistry.EntryKind.Rate, feed, address(rf), 18, "wLINK / LINK exchange rate", windows[i]);
            feed = address(rf);
            PriceGuardState.RateBinding memory b = _readerBinding(500, address(0));
            b.source = feed;
            b.sourceIsReader = false;
            b.rateHeartbeat = windows[i];
            _bind(b);
            _assertCountsFor(rf, oldest[i]);
        }
    }

    /// @notice The same rule for a market feed, and a market feed that
    ///         answers nothing distrusts the price rather than leave the
    ///         lower market out.
    function test_AMarketFeedCountsForItsWindowAndMargin() public {
        VersionFeed mf = new VersionFeed("wLINK / USD", 8, 11e8);
        address feed = address(0);
        uint32[2] memory windows = [uint32(1 hours), 24 hours];
        uint256[2] memory oldest = [uint256(66 minutes), 25 hours];
        for (uint256 i; i < 2; ++i) {
            mf.touch();
            _touchAll();
            _registry(wrapped, USD, VaipakamFeedRegistry.EntryKind.Price, feed, address(mf), 8, "wLINK / USD", windows[i]);
            feed = address(mf);
            PriceGuardState.RateBinding memory b = _readerBinding(500, feed);
            b.marketHeartbeat = windows[i];
            _bind(b);
            _assertCountsFor(mf, oldest[i]);
        }

        mf.set(11e8);
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Priced));
        mf.set(0);
        vm.expectRevert(IPriceGuard.StalePriceData.selector);
        guard.getAssetPrice(wrapped);
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent));
    }

    /// @dev With `feed` answering now, the token is priced one second inside
    ///      `oldest` and at its end, and distrusted a second past it. Every
    ///      other feed is kept fresh.
    function _assertCountsFor(VersionFeed feed, uint256 oldest) internal {
        feed.touch();
        vm.warp(vm.getBlockTimestamp() + oldest - 1);
        _touchAll();
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Priced), "inside");
        vm.warp(vm.getBlockTimestamp() + 1);
        _touchAll();
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Priced), "at its end");
        vm.warp(vm.getBlockTimestamp() + 1);
        _touchAll();
        assertEq(uint8(_status(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent), "past it");
    }

    // ─── the underlying's cross-check ────────────────────────────────────

    /// @notice A rate-priced token's price rests on its underlying's, so its
    ///         cross-check is the underlying's: the state read for either is
    ///         the same, and a note made for either is kept and announced for
    ///         the underlying, once.
    function test_CrossCheckOfARatePricedTokenIsItsUnderlyings() public {
        _bind(_readerBinding(500, address(0)));
        MockPythNewest pyth = new MockPythNewest();
        LibTestPriceGuard.setAddressOn(guard, PriceGuardState.Kind.PythOracle, address(pyth));
        LibTestPriceGuard.setOn(guard, PriceGuardState.Kind.CrossCheckFeed, _w(link), bytes32("LINK/USD"));
        pyth.push(bytes32("LINK/USD"), 13e8, 0, -8, block.timestamp); // 30% over the feed

        IPriceGuard.CrossCheckState memory st = guard.crossCheckState(wrapped);
        assertTrue(st.diverging);
        assertEq(st.primary, 10e8, "the underlying's own price");
        assertEq(keccak256(abi.encode(st)), keccak256(abi.encode(guard.crossCheckState(link))), "one state");

        vm.expectEmit(true, false, false, false, address(guard));
        emit PriceGuardState.CrossCheckDivergenceHeld(link, 0, 0, 0, 0, false);
        guard.noteCrossCheckDivergence(wrapped);
        assertEq(guard.crossCheckDivergentSince(link), block.timestamp, "kept for the underlying");
        assertEq(guard.crossCheckDivergentSince(wrapped), 0, "and for nothing else");
    }

    function _status(address asset) internal view returns (IPriceGuard.PriceStatus s) {
        (s,,) = guard.getAssetPriceStatus(asset);
    }

    function _touchAll() internal {
        linkUsd.touch();
        ethUsd.touch();
    }

    /// @dev The registry entry of LINK / USD removed.
    function _removeLinkFeed() internal {
        _registry(link, USD, VaipakamFeedRegistry.EntryKind.Price, address(linkUsd), address(0), 0, "");
    }

    // ─── helpers ─────────────────────────────────────────────────────────

    function _readerBinding(uint16 maxFallBps, address marketFeed)
        internal
        view
        returns (PriceGuardState.RateBinding memory)
    {
        return PriceGuardState.RateBinding({
            underlying: link,
            source: address(reader),
            sourceIsReader: true,
            rateHeartbeat: 0,
            marketFeed: marketFeed,
            marketHeartbeat: marketFeed == address(0) ? 0 : 3600,
            maxRiseBpsPerDay: 100,
            maxFallBps: maxFallBps
        });
    }

    function _bind(PriceGuardState.RateBinding memory b) internal returns (bytes32 h) {
        h = guard.proposeRateBinding(wrapped, b);
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
    }

    function _registry(
        address base,
        address quote,
        VaipakamFeedRegistry.EntryKind kind,
        address expected,
        address feed,
        uint8 dec,
        string memory pair
    ) internal {
        _registry(base, quote, kind, expected, feed, dec, pair, 3600);
    }

    function _registry(
        address base,
        address quote,
        VaipakamFeedRegistry.EntryKind kind,
        address expected,
        address feed,
        uint8 dec,
        string memory pair,
        uint32 heartbeat
    ) internal {
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](1);
        cs[0] = VaipakamFeedRegistry.Change({
            base: base,
            quote: quote,
            kind: kind,
            expectedFeed: expected,
            feed: feed,
            feedDecimals: dec,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: heartbeat,
            pair: pair
        });
        uint256 id = reg.propose(cs, DIR, 20261115);
        reg.execute(id, cs);
    }

    function _identity() internal pure returns (PriceGuardState.Identity memory) {
        return PriceGuardState.Identity({
            numeraireDenominator: USD,
            numeraireSymbol: bytes32("usd"),
            padDenominator: address(0),
            ethDenominator: ETH
        });
    }

    function _w(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }
}
