// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {LibSafeRead} from "../src/oracle/LibSafeRead.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IFeedRegistryPairBase} from "../src/interfaces/IFeedRegistryPairBase.sol";
import {FeedRegistryInterface} from "@vaipakam-vendor/chainlink/FeedRegistryInterface.sol";
import {MockChainlinkAggregator} from "./mocks/MockChainlinkAggregator.sol";
import {MisbehavingPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";

/**
 * @title  PriceGuardSafeReadTest
 * @notice The one rule by which the price guard reads an outside contract
 *         (#4003, PRC-030, PRC-040, PRC-041, PRC-130). Every source is read
 *         with a fixed gas bound and its reply taken only at its exact
 *         length, each word checked against its type. So:
 *           1. A primary part that cannot be read, in any way, is a
 *              distrusted price: the read refuses {PrimaryReadFailed} and
 *              the status reads Divergent, never Unavailable.
 *           2. Only a guard whose settings name no source reads Unavailable.
 *           3. A stale, zero or incomplete primary is distrusted too.
 *           4. A secondary source that fails is no information: the price
 *              stands, and {secondaryReadings} says the read failed.
 *           5. A sequencer feed that cannot be read is distrusted: no price
 *              is vouched for, and the outage counts from now.
 *           6. A read that could not be handed its whole bound refuses
 *              {PriceReadOutOfGas} by name.
 *           7. A source set with a reply of another shape is refused when
 *              it is set, {SourceShapeRefused}; one that refuses the
 *              question is accepted.
 */
contract PriceGuardSafeReadTest is Test {
    PriceGuard internal g;
    address internal registry = makeAddr("registry");
    address internal asset = makeAddr("asset");
    MockChainlinkAggregator internal anchor;

    address internal constant USD = LibTestPriceGuard.USD;
    address internal constant ETH = LibTestPriceGuard.ETH;

    function setUp() public {
        vm.warp(1_000_000);
        g = LibTestPriceGuard.deployGuard(address(this));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, registry);
        anchor = new MockChainlinkAggregator(int256(4000e8), block.timestamp, 8);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.EthNumeraireFeed, address(anchor));
    }

    // ─── 1. A failed primary read is distrusted ──────────────────────────

    /// @custom:spec PRC-010 unit
    function test_AHealthyFeedIsPriced() public {
        MisbehavingPriceSource feed = _feed();
        (uint256 p, uint8 d) = g.getAssetPrice(asset);
        assertEq(p, 20e8);
        assertEq(d, 8);
        _assertStatus(IPriceGuard.PriceStatus.Priced);
        assertEq(feed.answer(), int256(20e8));
    }

    function test_EveryFailedRoundReadIsDistrusted() public {
        MisbehavingPriceSource feed = _feed();
        for (uint256 m = 1; m <= uint256(type(MisbehavingPriceSource.Mode).max); ++m) {
            feed.setModes(MisbehavingPriceSource.Mode(m), MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
            vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PrimaryReadFailed.selector, address(feed)));
            g.getAssetPrice(asset);
            _assertStatus(IPriceGuard.PriceStatus.Divergent);
        }
    }

    function test_EveryFailedDecimalsReadIsDistrusted() public {
        MisbehavingPriceSource feed = _feed();
        for (uint256 m = 1; m <= uint256(type(MisbehavingPriceSource.Mode).max); ++m) {
            feed.setModes(MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode(m), MisbehavingPriceSource.Mode.Good);
            vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PrimaryReadFailed.selector, address(feed)));
            g.getAssetPrice(asset);
            _assertStatus(IPriceGuard.PriceStatus.Divergent);
        }
    }

    function test_AFailedRegistryLookupIsDistrusted() public {
        MisbehavingPriceSource reg = new MisbehavingPriceSource(0, 0, 0);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, address(reg));
        MockChainlinkAggregator feed = new MockChainlinkAggregator(int256(20e8), block.timestamp, 8);
        reg.setFeed(asset, USD, address(feed));
        assertEq(_priceOf(), 20e8, "a registry that answers well");

        for (uint256 m = 1; m <= uint256(type(MisbehavingPriceSource.Mode).max); ++m) {
            reg.setModes(MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode(m));
            vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PrimaryReadFailed.selector, address(reg)));
            g.getAssetPrice(asset);
            _assertStatus(IPriceGuard.PriceStatus.Divergent);
        }
    }

    // ─── 2. Only no source in the settings is no price ───────────────────

    /// @custom:spec PRC-010 unit
    function test_NoSourceInTheSettingsIsNoPrice() public {
        // The registry has no feed for the asset in either quote.
        vm.expectRevert(IPriceGuard.NoPriceFeed.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Unavailable);
    }

    // ─── 3. Stale, zero and incomplete primaries are distrusted ──────────

    /// @custom:spec PRC-010 unit
    function test_AStaleOrZeroPrimaryIsDistrusted() public {
        MisbehavingPriceSource feed = _feed();
        feed.setRound(int256(20e8), block.timestamp - 3 days);
        vm.expectRevert(IPriceGuard.StalePriceData.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);

        feed.setRound(0, block.timestamp);
        vm.expectRevert(IPriceGuard.StalePriceData.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);
    }

    /// @notice PRC-103: an answer of nil or less is never used, and where the
    ///         feed has a least answer set, an answer one step below it is
    ///         not used either. Each reads as a distrusted price (PRC-012),
    ///         never as no price; the least answer itself is priced.
    /// @custom:spec PRC-103 unit
    /// @custom:spec PRC-012 extra
    function test_NilNegativeAndBelowTheLeastAnswerAreDistrusted() public {
        MisbehavingPriceSource feed = _feed();

        int256[2] memory bad = [int256(0), int256(-1)];
        for (uint256 i; i < bad.length; ++i) {
            feed.setRound(bad[i], block.timestamp);
            vm.expectRevert(IPriceGuard.StalePriceData.selector);
            g.getAssetPrice(asset);
            _assertStatus(IPriceGuard.PriceStatus.Divergent);
        }
        feed.setRound(type(int256).min, block.timestamp);
        vm.expectRevert(IPriceGuard.StalePriceData.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);

        int256 least = int256(19e8);
        LibTestPriceGuard.setOn(
            g, PriceGuardState.Kind.FeedMinAnswer, bytes32(uint256(uint160(address(feed)))), bytes32(uint256(least))
        );
        feed.setRound(least, block.timestamp);
        assertEq(_priceOf(), uint256(least), "the least answer itself is priced");
        _assertStatus(IPriceGuard.PriceStatus.Priced);

        feed.setRound(least - 1, block.timestamp);
        vm.expectRevert(IPriceGuard.StalePriceData.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);
    }

    function test_AnEthQuotedFeedWithNoEthPriceIsDistrusted() public {
        PriceGuard bare = LibTestPriceGuard.deployGuard(address(this));
        LibTestPriceGuard.setAddressOn(bare, PriceGuardState.Kind.FeedRegistry, registry);
        MockChainlinkAggregator perEth = new MockChainlinkAggregator(int256(5e15), block.timestamp, 18);
        _mockFeed(asset, ETH, address(perEth));

        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.PriceRouteIncomplete.selector, asset));
        bare.getAssetPrice(asset);
        (IPriceGuard.PriceStatus st,,) = bare.getAssetPriceStatus(asset);
        assertEq(uint8(st), uint8(IPriceGuard.PriceStatus.Divergent));
    }

    function test_AnEthQuotedFeedIsPricedThroughTheAnchor() public {
        MockChainlinkAggregator perEth = new MockChainlinkAggregator(int256(5e15), block.timestamp, 18);
        _mockFeed(asset, ETH, address(perEth));
        (uint256 p,) = g.getAssetPrice(asset);
        assertGt(p, 0);
        _assertStatus(IPriceGuard.PriceStatus.Priced);
    }

    // ─── 4. A failed secondary is no information ─────────────────────────

    function test_ASecondaryInAnotherShapeLeavesThePriceStanding() public {
        _feed();
        vm.mockCall(
            registry, abi.encodeCall(IFeedRegistryPairBase.pairBase, (asset, USD)), abi.encode(bytes32("LINK"))
        );
        address tellor = makeAddr("tellor");
        LibTestPriceGuard.etchShapeStub(tellor);
        _setSource(PriceGuardState.Source.Tellor, tellor);

        // The two-value consumer form where the oracle's three are expected:
        // the read fails, the price stands.
        vm.mockCall(
            tellor,
            abi.encodeWithSignature("getDataBefore(bytes32,uint256)"),
            abi.encode(abi.encode(uint256(20e18)), block.timestamp - 1 hours)
        );
        assertEq(_priceOf(), 20e8, "a secondary that fails is no information");
        PriceGuardState.SecondaryReading[3] memory r = g.secondaryReadings(asset);
        assertEq(uint8(r[0]), uint8(PriceGuardState.SecondaryReading.ReadFailed), "tellor read failed");
        assertEq(uint8(r[1]), uint8(PriceGuardState.SecondaryReading.Unset), "api3 unset");
        assertEq(uint8(r[2]), uint8(PriceGuardState.SecondaryReading.Unset), "dia unset");

        // The deployed oracle's shape (TellorFlex): it agrees.
        vm.mockCall(
            tellor,
            abi.encodeWithSignature("getDataBefore(bytes32,uint256)"),
            abi.encode(true, abi.encode(uint256(20e18)), block.timestamp - 1 hours)
        );
        r = g.secondaryReadings(asset);
        assertEq(uint8(r[0]), uint8(PriceGuardState.SecondaryReading.Agree), "tellor agrees");
    }

    /// @notice The second sources are asked about the pair the primary was
    ///         read from. When that pair has no name they are asked about
    ///         none, never about the asset's other pair.
    function test_ASecondaryIsAskedOnlyAboutThePairThePrimaryWasReadFrom() public {
        _feed();
        vm.mockCall(registry, abi.encodeCall(IFeedRegistryPairBase.pairBase, (asset, USD)), abi.encode(bytes32(0)));
        vm.mockCall(registry, abi.encodeCall(IFeedRegistryPairBase.pairBase, (asset, ETH)), abi.encode(bytes32("OTHER")));
        address tellor = makeAddr("tellor");
        LibTestPriceGuard.etchShapeStub(tellor);
        _setSource(PriceGuardState.Source.Tellor, tellor);
        vm.mockCall(
            tellor,
            abi.encodeWithSignature("getDataBefore(bytes32,uint256)"),
            abi.encode(true, abi.encode(uint256(90e18)), block.timestamp - 1 hours)
        );
        (uint256 agreeing, uint256 disagreeing) = g.countLiveSecondaryOracleFeeds(asset);
        assertEq(agreeing + disagreeing, 0, "nothing is known under a name");
        assertEq(_priceOf(), 20e8, "another pair's reading refuses nothing");
    }

    /// @notice A price composed of two positive feeds that rounds down to
    ///         nothing is refused by name on every read, before anything is
    ///         compared with it.
    function test_APriceThatRoundsToNothingIsRefusedByNameOnEveryRead() public {
        _mockFeed(asset, USD, address(0));
        // The composed price keeps the finer scale (18 here), so it is zero
        // only when both answers are one unit: 1e-18 of an ETH at 1e-8.
        _mockFeed(asset, ETH, address(new MisbehavingPriceSource(int256(1), block.timestamp, 18)));
        anchor.setRound(int256(1), block.timestamp);
        vm.mockCall(
            registry, abi.encodeCall(IFeedRegistryPairBase.pairBase, (asset, ETH)), abi.encode(bytes32("DUST"))
        );
        bytes memory refusal = abi.encodeWithSelector(IPriceGuard.ZeroPrice.selector, asset);
        vm.expectRevert(refusal);
        g.getAssetPrice(asset);
        vm.expectRevert(refusal);
        g.countLiveSecondaryOracleFeeds(asset);
        vm.expectRevert(refusal);
        g.secondaryReadings(asset);
        vm.expectRevert(refusal);
        g.crossCheckState(asset);
    }

    // ─── 5. A sequencer feed that cannot be read is distrusted ───────────

    /// @custom:spec PRC-135 unit
    function test_AnUnreadableSequencerFeedIsDistrusted() public {
        _feed();
        MisbehavingPriceSource seq = new MisbehavingPriceSource(0, block.timestamp, 0);
        // Up since well past the grace period.
        seq.setRound(0, block.timestamp);
        vm.warp(block.timestamp + 2 hours);
        anchor.setRound(int256(4000e8), block.timestamp);
        MisbehavingPriceSource(_feedAddr).setRound(int256(20e8), block.timestamp);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        assertTrue(g.sequencerHealthy());
        assertEq(_priceOf(), 20e8);

        for (uint256 m = 1; m <= uint256(type(MisbehavingPriceSource.Mode).max); ++m) {
            seq.setModes(MisbehavingPriceSource.Mode(m), MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
            vm.expectRevert(IPriceGuard.SequencerUnreadable.selector);
            g.getAssetPrice(asset);
            _assertStatus(IPriceGuard.PriceStatus.Divergent);
            assertFalse(g.sequencerHealthy(), "no price is vouched for");
            // With no failure recorded, the outage counts from now.
            (uint256 downAt, uint256 windowEnd) = g.sequencerOutageWindow();
            assertEq(downAt, block.timestamp);
            assertEq(windowEnd, block.timestamp + g.SEQUENCER_GRACE_PERIOD());
        }

        // A sequencer that reads down is distrusted too.
        seq.setModes(MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
        seq.setRound(1, block.timestamp);
        vm.expectRevert(IPriceGuard.SequencerDown.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);
    }

    /// @notice PRC-135: no price is vouched for while the sequencer is down
    ///         or inside the recovery window after it is back. One second
    ///         inside the window is a distrusted price; at its end, and one
    ///         second after, the price stands. With no sequencer feed set
    ///         (a network that reports no state) the price stands throughout.
    /// @custom:spec PRC-135 unit
    /// @custom:spec PRC-012 extra
    function test_RecoveryWindowOneSecondEdges() public {
        _feed();
        assertEq(_priceOf(), 20e8, "a network that reports no sequencer state is unaffected");

        uint256 grace = g.SEQUENCER_GRACE_PERIOD();
        MockSequencerUptimeFeed seq = new MockSequencerUptimeFeed(1, block.timestamp - 3 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        vm.expectRevert(IPriceGuard.SequencerDown.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);

        // Back up; one second short of the end of the recovery window.
        seq.setStatus(0, block.timestamp - grace + 1);
        vm.expectRevert(IPriceGuard.SequencerGracePeriod.selector);
        g.getAssetPrice(asset);
        _assertStatus(IPriceGuard.PriceStatus.Divergent);
        assertFalse(g.sequencerHealthy());

        _tick(1);
        assertEq(_priceOf(), 20e8, "priced at the end of the recovery window");
        _assertStatus(IPriceGuard.PriceStatus.Priced);
        assertTrue(g.sequencerHealthy());

        _tick(1);
        assertEq(_priceOf(), 20e8, "priced one second after it");
    }

    /// @dev Moves time on and keeps the asset feed and the anchor fresh.
    function _tick(uint256 secs) internal {
        vm.warp(block.timestamp + secs);
        anchor.setRound(int256(4000e8), block.timestamp);
        MisbehavingPriceSource(_feedAddr).setRound(int256(20e8), block.timestamp);
    }

    // ─── 6. A starved read refuses by name ───────────────────────────────

    function test_AReadHandedTooLittleGasRefusesByName() public {
        _feed();
        vm.expectRevert(LibSafeRead.PriceReadOutOfGas.selector);
        g.getAssetPrice{gas: 600_000}(asset);

        vm.expectRevert(LibSafeRead.PriceReadOutOfGas.selector);
        g.getAssetPriceStatus{gas: 950_000}(asset);

        // Handed the entry figure, the status read answers.
        (IPriceGuard.PriceStatus st,,) = g.getAssetPriceStatus{gas: g.GUARD_ENTRY_GAS()}(asset);
        assertEq(uint8(st), uint8(IPriceGuard.PriceStatus.Priced));
    }

    // ─── 7. The setter checks a new source's shape ───────────────────────

    function test_ASourceInAnotherShapeIsRefusedWhenSet() public {
        MisbehavingPriceSource bad = new MisbehavingPriceSource(int256(4000e8), block.timestamp, 8);
        bad.setModes(MisbehavingPriceSource.Mode.Long, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
        PriceGuardState.Kind kind = PriceGuardState.Kind.EthNumeraireFeed;
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.SourceShapeRefused.selector, kind, address(bad)));
        g.proposeChange(kind, bytes32(0), bytes32(uint256(uint160(address(bad)))));

        bad.setModes(MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Wide, MisbehavingPriceSource.Mode.Good);
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.SourceShapeRefused.selector, kind, address(bad)));
        g.proposeChange(kind, bytes32(0), bytes32(uint256(uint160(address(bad)))));

        // A feed that refuses the question cannot price anything either.
        bad.setModes(MisbehavingPriceSource.Mode.Revert, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good);
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.SourceShapeRefused.selector, kind, address(bad)));
        g.proposeChange(kind, bytes32(0), bytes32(uint256(uint160(address(bad)))));
    }

    function test_ASecondaryThatRefusesTheQuestionIsAcceptedOneInAnotherShapeIsNot() public {
        address api3 = makeAddr("api3");
        LibTestPriceGuard.etchShapeStub(api3);
        PriceGuardState.Kind kind = PriceGuardState.Kind.SecondarySource;
        bytes32 subject = bytes32(uint256(PriceGuardState.Source.Api3));

        // One word where two are expected.
        vm.mockCall(api3, abi.encodeWithSignature("readDataFeedWithDapiNameHash(bytes32)"), abi.encode(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.SourceShapeRefused.selector, kind, api3));
        g.proposeChange(kind, subject, bytes32(uint256(uint160(api3))));

        // A source with no value for the name refuses it: accepted.
        vm.clearMockedCalls();
        LibTestPriceGuard.setOn(g, kind, subject, bytes32(uint256(uint160(api3))));
        assertEq(g.secondarySource(PriceGuardState.Source.Api3), api3);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    address internal _feedAddr;

    /// @dev A well-behaved asset/USD feed at $20, named by the registry.
    function _feed() internal returns (MisbehavingPriceSource feed) {
        feed = new MisbehavingPriceSource(int256(20e8), block.timestamp, 8);
        _feedAddr = address(feed);
        _mockFeed(asset, USD, address(feed));
    }

    function _mockFeed(address base, address quote, address feed) internal {
        vm.mockCall(registry, abi.encodeCall(FeedRegistryInterface.getFeed, (base, quote)), abi.encode(feed));
    }

    function _setSource(PriceGuardState.Source source, address value) internal {
        LibTestPriceGuard.setOn(
            g, PriceGuardState.Kind.SecondarySource, bytes32(uint256(source)), bytes32(uint256(uint160(value)))
        );
    }

    function _priceOf() internal view returns (uint256 p) {
        (p,) = g.getAssetPrice(asset);
    }

    function _assertStatus(IPriceGuard.PriceStatus want) internal view {
        (IPriceGuard.PriceStatus st,,) = g.getAssetPriceStatus(asset);
        assertEq(uint8(st), uint8(want), "status");
    }
}
