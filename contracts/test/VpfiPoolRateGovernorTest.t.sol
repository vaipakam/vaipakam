// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {RateLimiter} from "@chainlink/contracts-ccip/contracts/libraries/RateLimiter.sol";

import {GuardianRole} from "../src/crosschain/GuardianRole.sol";
import {LibClosing} from "../src/crosschain/LibClosing.sol";
import {
    VpfiPoolRateGovernor,
    ITokenPoolRateLimit
} from "../src/crosschain/VpfiPoolRateGovernor.sol";

/**
 * @dev Records the last `setChainRateLimiterConfig` it received — stands
 *      in for a CCIP `TokenPool` so the governor can be unit-tested
 *      without a live CCIP deployment.
 */
contract MockRateLimitPool is ITokenPoolRateLimit {
    error NonExistentChain(uint64 remoteChainSelector);

    uint64 public lastSelector;
    RateLimiter.Config public lastOutbound;
    RateLimiter.Config public lastInbound;
    uint256 public callCount;
    mapping(uint64 => bool) public removed;

    function setRemoved(uint64 selector, bool gone) external {
        removed[selector] = gone;
    }

    function isSupportedChain(uint64 selector) external view override returns (bool) {
        return !removed[selector];
    }

    function setChainRateLimiterConfig(
        uint64 remoteChainSelector,
        RateLimiter.Config memory outboundConfig,
        RateLimiter.Config memory inboundConfig
    ) external override {
        // As the real pool: a lane it doesn't have takes no limits.
        if (removed[remoteChainSelector]) revert NonExistentChain(remoteChainSelector);
        lastSelector = remoteChainSelector;
        lastOutbound = outboundConfig;
        lastInbound = inboundConfig;
        ++callCount;
    }

    function getRateLimitAdmin() external pure override returns (address) {
        return address(0);
    }
}

/**
 * @title VpfiPoolRateGovernorTest
 * @notice T-068 Phase 2 — unit tests for the bounds-checked CCIP
 *         rate-limit admin. Verifies the ET-008 capacity/rate bounds, the
 *         "a lane limit can never be disabled" stance, owner-gating, and
 *         that an in-bounds call reaches the pool verbatim.
 */
contract VpfiPoolRateGovernorTest is Test {
    uint64 internal constant SEL = 5009297550715157269;

    address internal owner = makeAddr("owner");
    address internal guardian = makeAddr("guardian");
    address internal stranger = makeAddr("stranger");

    VpfiPoolRateGovernor internal governor;
    MockRateLimitPool internal pool;

    function setUp() public {
        pool = new MockRateLimitPool();
        VpfiPoolRateGovernor impl = new VpfiPoolRateGovernor();
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), abi.encodeCall(
                VpfiPoolRateGovernor.initialize, (owner, address(pool))
            )))));
        governor = VpfiPoolRateGovernor(address(proxy));
        vm.prank(owner);
        governor.setGuardian(guardian);
    }

    function _assertShut(MockRateLimitPool p) internal view {
        assertEq(p.lastSelector(), SEL, "selector");
        (bool onOut, uint128 capOut, uint128 rateOut) = p.lastOutbound();
        (bool onIn, uint128 capIn, uint128 rateIn) = p.lastInbound();
        assertTrue(onOut && onIn, "the limit stays on");
        assertEq(uint256(capOut) + rateOut + capIn + rateIn, 0, "at zero, both ways");
    }

    /// @dev A valid config — the design's starting values (50k cap, ~6/s).
    function _cfg() internal pure returns (RateLimiter.Config memory) {
        return RateLimiter.Config({
            isEnabled: true,
            capacity: 50_000 ether,
            rate: 6 ether
        });
    }

    // ─── Happy path ─────────────────────────────────────────────────────────

    function test_SetLaneRateLimits_ForwardsToPool() public {
        RateLimiter.Config memory c = _cfg();
        vm.prank(owner);
        governor.setLaneRateLimits(SEL, c, c);

        assertEq(pool.callCount(), 1, "pool received one config call");
        assertEq(pool.lastSelector(), SEL, "selector forwarded");
        (bool en, uint128 cap, uint128 rate) = pool.lastOutbound();
        assertTrue(en, "enabled");
        assertEq(cap, 50_000 ether, "capacity forwarded");
        assertEq(rate, 6 ether, "rate forwarded");
    }

    function test_SetLaneRateLimits_AcceptsBoundEdges() public {
        RateLimiter.Config memory lo = RateLimiter.Config({
            isEnabled: true,
            capacity: governor.MIN_RATE_LIMIT_CAPACITY(),
            rate: governor.MIN_RATE_LIMIT_RATE()
        });
        RateLimiter.Config memory hi = RateLimiter.Config({
            isEnabled: true,
            capacity: governor.MAX_RATE_LIMIT_CAPACITY(),
            rate: governor.MAX_RATE_LIMIT_RATE()
        });
        vm.prank(owner);
        governor.setLaneRateLimits(SEL, lo, hi);
        assertEq(pool.callCount(), 1, "bound edges accepted");
    }

    // ─── Bounds + disable guard ─────────────────────────────────────────────

    function test_RevertWhen_Disabled() public {
        RateLimiter.Config memory off =
            RateLimiter.Config({isEnabled: false, capacity: 0, rate: 0});
        vm.prank(owner);
        vm.expectRevert(
            VpfiPoolRateGovernor.RateLimitDisableForbidden.selector
        );
        governor.setLaneRateLimits(SEL, off, _cfg());
    }

    function test_RevertWhen_CapacityTooLow() public {
        RateLimiter.Config memory c = _cfg();
        c.capacity = governor.MIN_RATE_LIMIT_CAPACITY() - 1;
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiPoolRateGovernor.CapacityOutOfBounds.selector, c.capacity
            )
        );
        governor.setLaneRateLimits(SEL, c, _cfg());
    }

    function test_RevertWhen_CapacityTooHigh() public {
        RateLimiter.Config memory c = _cfg();
        c.capacity = governor.MAX_RATE_LIMIT_CAPACITY() + 1;
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiPoolRateGovernor.CapacityOutOfBounds.selector, c.capacity
            )
        );
        governor.setLaneRateLimits(SEL, c, _cfg());
    }

    function test_RevertWhen_RateTooLow() public {
        RateLimiter.Config memory c = _cfg();
        c.rate = governor.MIN_RATE_LIMIT_RATE() - 1;
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiPoolRateGovernor.RateOutOfBounds.selector, c.rate
            )
        );
        governor.setLaneRateLimits(SEL, c, _cfg());
    }

    function test_RevertWhen_RateTooHigh() public {
        RateLimiter.Config memory c = _cfg();
        c.rate = governor.MAX_RATE_LIMIT_RATE() + 1;
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiPoolRateGovernor.RateOutOfBounds.selector, c.rate
            )
        );
        governor.setLaneRateLimits(SEL, c, _cfg());
    }

    /// @dev The inbound config is validated too — a bad inbound is caught
    ///      even when outbound is fine.
    function test_RevertWhen_InboundOutOfBounds() public {
        RateLimiter.Config memory bad = _cfg();
        bad.rate = governor.MAX_RATE_LIMIT_RATE() + 1;
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VpfiPoolRateGovernor.RateOutOfBounds.selector, bad.rate
            )
        );
        governor.setLaneRateLimits(SEL, _cfg(), bad);
    }

    // ─── Access control ─────────────────────────────────────────────────────

    function test_RevertWhen_NotOwnerSetsLimits() public {
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                OwnableUpgradeable.OwnableUnauthorizedAccount.selector,
                stranger
            )
        );
        governor.setLaneRateLimits(SEL, _cfg(), _cfg());
    }

    function test_SetPool_OnlyOwner() public {
        address newPool = makeAddr("newPool");
        vm.prank(owner);
        governor.setPool(newPool);
        assertEq(governor.pool(), newPool, "pool rotated");

        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                OwnableUpgradeable.OwnableUnauthorizedAccount.selector,
                stranger
            )
        );
        governor.setPool(address(pool));
    }

    function test_Initialize_RevertWhen_CalledTwice() public {
        vm.expectRevert();
        governor.initialize(owner, address(pool));
    }

    // ─── Closing one token lane ─────────────────────────────────────────────

    function test_CloseLane_ZeroLimitsStillOn_AndLimitsRefused() public {
        vm.prank(guardian);
        vm.expectEmit(address(governor));
        emit VpfiPoolRateGovernor.TokenLaneClosedOff(SEL, 1, guardian);
        governor.closeLane(SEL);
        _assertShut(pool);

        // A limit change queued before the closing can't open the lane.
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VpfiPoolRateGovernor.TokenLaneClosed.selector, SEL, uint64(1)));
        governor.setLaneRateLimits(SEL, _cfg(), _cfg());

        // Another lane is untouched.
        vm.prank(owner);
        governor.setLaneRateLimits(SEL + 1, _cfg(), _cfg());
    }

    function test_OpenLane_NamesItsClosing_AndSetsLimitsInBounds() public {
        vm.prank(guardian);
        governor.closeLane(SEL);
        vm.prank(guardian);
        governor.closeLane(SEL);

        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(LibClosing.ClosingCountMoved.selector, uint64(1), uint64(2)));
        governor.openLane(SEL, 1, _cfg(), _cfg());
        RateLimiter.Config memory off = RateLimiter.Config({isEnabled: false, capacity: 0, rate: 0});
        vm.expectRevert(VpfiPoolRateGovernor.RateLimitDisableForbidden.selector);
        governor.openLane(SEL, 2, off, _cfg());

        vm.expectEmit(address(governor));
        emit VpfiPoolRateGovernor.TokenLaneOpened(SEL, 2);
        governor.openLane(SEL, 2, _cfg(), _cfg());
        (, uint128 cap,) = pool.lastInbound();
        assertEq(cap, _cfg().capacity);
        (bool closed, uint64 count) = governor.laneClosing(SEL);
        assertFalse(closed);
        assertEq(count, 2);
        governor.setLaneRateLimits(SEL, _cfg(), _cfg());
        vm.expectRevert(LibClosing.NotClosed.selector);
        governor.openLane(SEL, 2, _cfg(), _cfg());
        vm.stopPrank();
    }

    function test_ClosedLane_StaysClosedOnANewPool() public {
        vm.prank(guardian);
        governor.closeLane(SEL);
        MockRateLimitPool next = new MockRateLimitPool();
        vm.prank(owner);
        governor.setPool(address(next));
        assertEq(next.callCount(), 1);
        _assertShut(next);

        // Once open again, a later pool is left alone.
        MockRateLimitPool third = new MockRateLimitPool();
        vm.startPrank(owner);
        governor.openLane(SEL, 1, _cfg(), _cfg());
        governor.setPool(address(third));
        vm.stopPrank();
        assertEq(third.callCount(), 0);
    }

    function test_ClosedLane_ThePoolNoLongerHas_CanBeDropped_AndTheCountStays() public {
        vm.startPrank(owner);
        governor.closeLane(SEL);
        vm.expectRevert(abi.encodeWithSelector(VpfiPoolRateGovernor.TokenLaneInPool.selector, SEL));
        governor.dropLane(SEL, 1);

        pool.setRemoved(SEL, true);
        vm.expectRevert(abi.encodeWithSelector(MockRateLimitPool.NonExistentChain.selector, SEL));
        governor.openLane(SEL, 1, _cfg(), _cfg());
        vm.expectRevert(abi.encodeWithSelector(LibClosing.ClosingCountMoved.selector, uint64(0), uint64(1)));
        governor.dropLane(SEL, 0);
        vm.stopPrank();
        vm.prank(guardian);
        vm.expectRevert(
            abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian)
        );
        governor.dropLane(SEL, 1);

        vm.startPrank(owner);
        vm.expectEmit(address(governor));
        emit VpfiPoolRateGovernor.TokenLaneDropped(SEL, 1);
        governor.dropLane(SEL, 1);
        (bool closed, uint64 count) = governor.laneClosing(SEL);
        assertFalse(closed);
        assertEq(count, 1);
        vm.expectRevert(LibClosing.NotClosed.selector);
        governor.dropLane(SEL, 1);

        // Back in the pool, it can be closed and opened as any lane; the
        // earlier closing's number opens nothing.
        pool.setRemoved(SEL, false);
        governor.closeLane(SEL);
        vm.expectRevert(abi.encodeWithSelector(LibClosing.ClosingCountMoved.selector, uint64(1), uint64(2)));
        governor.openLane(SEL, 1, _cfg(), _cfg());
        governor.openLane(SEL, 2, _cfg(), _cfg());
        vm.stopPrank();
    }

    function test_SetPool_SkipsAClosedLaneTheNewPoolDoesNotHave() public {
        MockRateLimitPool next = new MockRateLimitPool();
        next.setRemoved(SEL, true);
        vm.startPrank(owner);
        governor.closeLane(SEL);
        governor.closeLane(SEL + 1);
        governor.setPool(address(next));
        vm.stopPrank();
        // The other closed lane was still written, and this one stays closed.
        assertEq(next.callCount(), 1);
        assertEq(next.lastSelector(), SEL + 1);
        (bool closed,) = governor.laneClosing(SEL);
        assertTrue(closed);
    }

    function test_Closing_WhoMay_AndWhatCannotBeGivenUp() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(GuardianRole.NotGuardianOrOwner.selector, stranger));
        governor.closeLane(SEL);
        vm.startPrank(guardian);
        governor.closeLane(SEL);
        vm.expectRevert(
            abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian)
        );
        governor.openLane(SEL, 1, _cfg(), _cfg());
        vm.stopPrank();
        vm.startPrank(owner);
        governor.closeLane(SEL);
        vm.expectRevert(GuardianRole.RenounceDisabled.selector);
        governor.renounceOwnership();
        vm.expectRevert(GuardianRole.ZeroGuardian.selector);
        governor.setGuardian(address(0));
        vm.stopPrank();
    }
}
