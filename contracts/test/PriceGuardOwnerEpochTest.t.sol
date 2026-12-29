// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";
import {PriceGuardDeployment} from "../script/lib/PriceGuardDeployment.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";

/// @dev A token-rate reader that always answers one.
contract OneRateReader {
    function rate(address, address) external pure returns (uint256) {
        return 1e18;
    }
}

/**
 * @title  PriceGuardOwnerEpochTest
 * @notice A change the price guard has waiting ends when its owner changes,
 *         whatever kind of change it is: every {PriceGuardState.Kind} is
 *         walked, and a source's removal, which waits in a row of its own.
 */
contract PriceGuardOwnerEpochTest is Test {
    address internal owner = makeAddr("deployer");
    address internal timelock = makeAddr("timelock");
    address internal guardian = makeAddr("pauserSafe");
    uint64 internal constant DELAY = 3 days;

    PriceGuard internal g;
    address internal source;
    address internal token;
    address internal under;
    OneRateReader internal reader;

    function setUp() public {
        vm.chainId(31337);
        vm.warp(100 days);
        source = _stub("source");
        token = _stub("token");
        under = _stub("under");
        reader = new OneRateReader();
        PriceGuardState.Change[] memory c = new PriceGuardState.Change[](2);
        c[0] = PriceGuardState.Change(PriceGuardState.Kind.FeedRegistry, 0, _w(_stub("registry")));
        c[1] = PriceGuardState.Change(PriceGuardState.Kind.EthNumeraireFeed, 0, _w(_stub("anchor")));
        // An industrial identity, so that a direct feed is a setting too.
        PriceGuardState.Identity memory id = PriceGuardState.Identity({
            numeraireDenominator: address(978),
            numeraireSymbol: bytes32("eur"),
            padDenominator: address(840),
            ethDenominator: LibTestPriceGuard.ETH
        });
        g = PriceGuard(PriceGuardDeployment.build(owner, guardian, id, DELAY, c));
    }

    function test_EveryKindOfWaitingChangeEndsWithItsOwner() public {
        uint8 last = uint8(type(PriceGuardState.Kind).max);
        uint256 clean = vm.snapshotState();
        for (uint8 k; k <= last; ++k) {
            _endsWithItsOwner(PriceGuardState.Kind(k));
            vm.revertToState(clean);
        }
    }

    function _endsWithItsOwner(PriceGuardState.Kind kind) private {
        string memory at = string.concat("kind ", vm.toString(uint256(uint8(kind))));
        bytes32 subject = _propose(owner, kind);
        assertEq(g.waitingChanges(), 1, at);
        (, uint256 due) = g.pendingChange(kind, subject);
        assertGt(due, block.timestamp, at);

        // An offer alone ends nothing.
        vm.prank(owner);
        g.transferOwnership(timelock);
        assertEq(g.waitingChanges(), 1, at);

        vm.prank(timelock);
        g.acceptOwnership();
        assertEq(g.waitingChanges(), 0, at);
        (bytes32 value, uint256 none) = g.pendingChange(kind, subject);
        assertEq(value, 0, at);
        assertEq(none, 0, at);
        assertEq(g.lapsesAt(kind, subject), 0, at);
        vm.warp(due);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 2));
        g.executeChange(kind, subject);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.NothingPending.selector, kind, subject));
        g.cancelChange(kind, subject);

        // It takes no place: the new owner asks for the same at once, waits
        // in full, and its own change applies.
        _propose(timelock, kind);
        assertEq(g.waitingChanges(), 1, at);
        (, due) = g.pendingChange(kind, subject);
        assertGt(due, vm.getBlockTimestamp(), at);
        vm.warp(due);
        g.executeChange(kind, subject);
        assertEq(g.waitingChanges(), 0, at);
    }

    function test_AWaitingRemovalEndsWithItsOwner() public {
        PriceGuardState.Source src = PriceGuardState.Source.Tellor;
        vm.startPrank(owner);
        g.proposeSecondaryRemoval(src);
        assertEq(g.waitingChanges(), 1);
        g.transferOwnership(timelock);
        vm.stopPrank();
        vm.prank(timelock);
        g.acceptOwnership();

        assertEq(g.waitingChanges(), 0);
        assertEq(g.secondaryRemovalAt(src), 0);
        assertEq(g.secondaryRemovalLapsesAt(src), 0);
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 2));
        g.executeSecondaryRemoval(src);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.NoSecondaryRemovalPending.selector, src));
        g.cancelSecondaryRemoval(src);
        // The mute that came with it is a stop, and stands.
        assertEq(uint8(g.secondaryState(src)), uint8(PriceGuardState.SecondaryState.Muted));

        vm.prank(timelock);
        g.proposeSecondaryRemoval(src);
        assertEq(g.waitingChanges(), 1);
        assertEq(g.secondaryRemovalAt(src), vm.getBlockTimestamp() + 48 hours);
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        g.executeSecondaryRemoval(src);
        assertEq(g.waitingChanges(), 0);
        assertEq(uint8(g.secondaryState(src)), uint8(PriceGuardState.SecondaryState.Removed));
    }

    function test_AnOwnerThatComesBackRevivesNothing() public {
        PriceGuardState.Kind kind = PriceGuardState.Kind.PythMaxStaleness;
        _propose(owner, kind);
        _move(owner, timelock);
        _move(timelock, owner);
        (, uint256 due) = g.pendingChange(kind, 0);
        assertEq(due, 0);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 3));
        g.executeChange(kind, 0);
    }

    /// @notice The count follows each way a change can stop waiting.
    function test_TheCountFollowsEveryEnd() public {
        PriceGuardState.Source src = PriceGuardState.Source.Tellor;
        _propose(owner, PriceGuardState.Kind.PythMaxStaleness);
        _propose(owner, PriceGuardState.Kind.Delay);
        vm.prank(owner);
        g.proposeSecondaryRemoval(src);
        assertEq(g.waitingChanges(), 3);

        vm.startPrank(guardian);
        g.cancelChange(PriceGuardState.Kind.PythMaxStaleness, 0);
        assertEq(g.waitingChanges(), 2, "cancelled");
        g.cancelSecondaryRemoval(src);
        assertEq(g.waitingChanges(), 1, "removal cancelled");
        vm.stopPrank();
        vm.prank(owner);
        g.raiseDelay(4 days);
        assertEq(g.waitingChanges(), 0, "ended by the tighter one");

        // A mute ends the re-enable it overrules, and a re-enable the removal.
        _propose(owner, PriceGuardState.Kind.SecondaryEnabled);
        vm.prank(guardian);
        g.muteSecondary(src);
        assertEq(g.waitingChanges(), 0, "ended by the mute");
        vm.prank(owner);
        g.proposeSecondaryRemoval(src);
        _propose(owner, PriceGuardState.Kind.SecondaryEnabled);
        assertEq(g.waitingChanges(), 2);
        vm.warp(block.timestamp + 4 days);
        g.executeChange(PriceGuardState.Kind.SecondaryEnabled, 0);
        assertEq(g.waitingChanges(), 0, "the re-enable applied and ended the removal");

        // One that lapsed counts until it is replaced, and then once.
        _propose(owner, PriceGuardState.Kind.PythMaxStaleness);
        vm.warp(vm.getBlockTimestamp() + 4 days + 14 days + 1);
        assertEq(g.waitingChanges(), 1, "lapsed");
        _propose(owner, PriceGuardState.Kind.PythMaxStaleness);
        assertEq(g.waitingChanges(), 1, "replaced");
        vm.prank(owner);
        g.proposeSecondaryRemoval(src);
        vm.warp(vm.getBlockTimestamp() + 48 hours + 14 days + 1);
        vm.prank(owner);
        g.proposeSecondaryRemoval(src);
        assertEq(g.waitingChanges(), 2, "a lapsed removal replaced");
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _move(address from, address to) private {
        vm.prank(from);
        g.transferOwnership(to);
        vm.prank(to);
        g.acceptOwnership();
    }

    /// @dev Propose a change of `kind` that may stand. Its subject.
    function _propose(address by, PriceGuardState.Kind kind) private returns (bytes32 subject) {
        if (kind == PriceGuardState.Kind.RateBinding) {
            PriceGuardState.RateBinding memory b = PriceGuardState.RateBinding({
                underlying: under,
                source: address(reader),
                sourceIsReader: true,
                rateHeartbeat: 0,
                marketFeed: address(0),
                marketHeartbeat: 0,
                maxRiseBpsPerDay: 50,
                maxFallBps: 500
            });
            // The underlying has a price source of its own.
            vm.mockCall(
                address(g),
                abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, under),
                abi.encode(IPriceGuard.PriceStatus.Priced, uint256(1e8), uint8(8))
            );
            vm.prank(by);
            g.proposeRateBinding(token, b);
            return _w(token);
        }
        bytes32 value;
        (subject, value) = _valid(kind);
        vm.prank(by);
        g.proposeChange(kind, subject, value);
    }

    function _valid(PriceGuardState.Kind kind) private view returns (bytes32 subject, bytes32 value) {
        if (kind == PriceGuardState.Kind.PythMaxStaleness) return (0, _u(600));
        if (kind == PriceGuardState.Kind.PythMaxDeviationBps) return (0, _u(400));
        if (kind == PriceGuardState.Kind.PythConfidenceMaxBps) return (0, _u(200));
        if (kind == PriceGuardState.Kind.PythFeedId) return (0, bytes32("id"));
        if (kind == PriceGuardState.Kind.SecondaryMaxDeviationBps) return (0, _u(400));
        if (kind == PriceGuardState.Kind.SecondaryMaxStaleness) return (0, _u(1200));
        if (kind == PriceGuardState.Kind.FeedMaxStaleness) return (_w(source), _u(600));
        if (kind == PriceGuardState.Kind.FeedMinAnswer) return (_w(source), _u(1));
        if (kind == PriceGuardState.Kind.StableRef) return (bytes32("EUR"), _w(source));
        if (kind == PriceGuardState.Kind.AssetDirectFeed) return (_w(token), _w(source));
        if (kind == PriceGuardState.Kind.SecondaryEnabled) return (0, _u(1));
        if (kind == PriceGuardState.Kind.Delay) return (0, _u(1 days));
        if (kind == PriceGuardState.Kind.RateObservation) return (0, _u(12 hours));
        if (kind == PriceGuardState.Kind.RateSourceEnabled) return (_w(token), _u(1));
        if (kind == PriceGuardState.Kind.PriceFloor) {
            (uint64 e, uint64 r) = g.priceVersion();
            return (0, _u((uint256(e) << 64) | r));
        }
        if (kind == PriceGuardState.Kind.SequencerUnknownCap) return (0, _u(2 days));
        if (kind == PriceGuardState.Kind.CrossCheckFeed) return (_w(token), bytes32("id"));
        if (kind == PriceGuardState.Kind.CrossCheckReadingMaxAge) return (0, _u(30));
        if (kind == PriceGuardState.Kind.CrossCheckNeedAfter) return (0, _u(30 minutes));
        if (kind == PriceGuardState.Kind.CrossCheckWaitCap) return (0, _u(2 hours));
        if (kind == PriceGuardState.Kind.CrossCheckEnabled) return (_w(token), _u(1));
        if (kind == PriceGuardState.Kind.LastResortWait) return (0, _u(60 days));
        if (kind == PriceGuardState.Kind.LastSaleLength) return (0, _u(48 hours));
        if (kind == PriceGuardState.Kind.LastSaleHalvings) return (0, _u(8));
        if (kind == PriceGuardState.Kind.LongWait) return (0, _u(200 days));
        // Every other kind names a source.
        return (0, _w(source));
    }

    function _stub(string memory name) private returns (address a) {
        a = makeAddr(name);
        LibTestPriceGuard.etchShapeStub(a);
    }

    function _w(address a) private pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    function _u(uint256 v) private pure returns (bytes32) {
        return bytes32(v);
    }
}
