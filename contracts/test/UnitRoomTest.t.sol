// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {LibOutflowLimitBounds} from "../src/governance/LibOutflowLimitBounds.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {LibOutflowLimiter} from "../src/libraries/LibOutflowLimiter.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title  UnitRoomTest
 * @notice #4230 — the withdrawal limit's rooms in a token's own units: they
 *         hold a withdrawal, priced or not, up to its last date and no longer.
 */
contract UnitRoomTest is OutflowLimitBase {
    uint256 constant LAST_WAIT = 48 hours;

    function _rooms(address asset, uint128 vaultCap, uint128 platformCap) internal {
        IOutflowLimitConfig.Limits memory l = _limits(250_000e18, PLATFORM_CAP, 20);
        mockCfg.set(l);
        mockCfg.setUnitRoom(asset, IOutflowLimitConfig.UnitRoom(vaultCap, 24 hours, platformCap, 24 hours));
        _point(address(mockCfg));
    }

    function _lastDate(uint256 id) internal view returns (uint256 at) {
        (,,,, at,) = _lim().payoutWait(id);
    }

    function _unitsLeft(address who, address asset) internal view returns (uint256 vaultLeft, uint256 platformLeft) {
        (, platformLeft,, vaultLeft) = _lim().unitRooms(who, asset);
    }

    // ─── Holding a withdrawal ────────────────────────────────────────────

    /// A token with no price is held by its vault's room in units.
    /// @custom:spec VLT-740 functional
    function testAnUnpricedTokenIsHeldByTheVaultsRoom() public {
        _rooms(address(bare), 100 ether, 1_000 ether);
        _deposit(user, bare, 500 ether);
        assertEq(_lim().payableNow(user, address(bare), 500 ether), 100 ether);
        assertEq(_withdraw(user, bare, 60 ether), 0, "within the room");
        (uint256 vaultLeft, uint256 platformLeft) = _unitsLeft(user, address(bare));
        assertEq(vaultLeft, 40 ether);
        assertEq(platformLeft, 940 ether);
        uint256 id = _withdraw(user, bare, 41 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_VAULT_UNITS);
        vm.warp(_row(id).releaseAt);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED, "the room refilled");
    }

    /// All vaults' room in units, kept empty by others all the time, holds a
    /// row up to its last date and not after it. What it can't cover is said.
    function testOthersKeepingTheSharedRoomEmptyHoldNothingFromTheLastDate() public {
        _rooms(address(bare), 100 ether, 100 ether);
        _deposit(other, bare, 1_000 ether);
        _deposit(user, bare, 50 ether);
        assertEq(_withdraw(other, bare, 100 ether), 0);
        uint256 id = _withdraw(user, bare, 50 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_PLATFORM_UNITS);
        uint256 lastDate = _lastDate(id);
        while (vm.getBlockTimestamp() + 24 hours < lastDate) {
            vm.warp(vm.getBlockTimestamp() + 24 hours);
            assertEq(_withdraw(other, bare, 100 ether), 0, "the other takes each refill");
            vm.expectRevert();
            _pay().releasePayout(id);
        }
        vm.warp(lastDate);
        assertEq(_withdraw(other, bare, 100 ether), 0, "and the one at the last date");
        uint256 w0 = bare.balanceOf(user);
        vm.expectEmit(address(diamond));
        emit LibOutflowLimiter.OutflowPastUnitRoom(user, address(bare), 50 ether, 0);
        _pay().releasePayout(id);
        assertEq(bare.balanceOf(user) - w0, 50 ether, "whole");
        (, uint256 platformLeft) = _unitsLeft(user, address(bare));
        assertEq(platformLeft, 0, "nil at most");
    }

    /// The refusal names what each room in units has left.
    function testTheRefusalNamesTheRoomInUnits() public {
        _rooms(address(bare), 100 ether, 100 ether);
        _deposit(other, bare, 100 ether);
        _deposit(user, bare, 50 ether);
        uint256 id = _withdraw(user, bare, 50 ether);
        assertEq(id, 0);
        _deposit(user, bare, 60 ether);
        id = _withdraw(user, bare, 60 ether);
        vm.warp(_row(id).releaseAt);
        assertEq(_withdraw(other, bare, 100 ether), 0);
        (uint8 reason, uint256 payNow,, uint256 nextAt,,) = _lim().payoutWait(id);
        assertEq(reason, LibOutflowRule.REASON_PLATFORM_UNITS);
        assertEq(payNow, 0);
        assertGt(nextAt, vm.getBlockTimestamp());
        vm.expectRevert(
            abi.encodeWithSelector(LibOutflowRule.OutflowUnitRoomEmpty.selector, address(bare), 100 ether, 0)
        );
        _pay().releasePayout(id);
    }

    /// A release in parts takes the smaller of the two kinds of room.
    function testAPartFollowsTheRoomInUnits() public {
        _rooms(address(token), 2_000 ether, 10_000 ether);
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_THRESHOLD);
        vm.warp(_row(id).releaseAt);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 3_000 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibOutflowRule.OutflowUnitRoomEmpty.selector, address(token), 0, LibOutflowRule.NO_SHARED_ROOM
            )
        );
        _pay().releasePayout(id);
    }

    // ─── The last date ───────────────────────────────────────────────────

    /// A room of one unit: a token with no price is paid whole at the last
    /// date.
    function testARoomOfOneUnitHoldsNothingFromTheLastDate() public {
        _rooms(address(bare), 1, 2);
        _deposit(user, bare, 500 ether);
        uint256 id = _withdraw(user, bare, 500 ether);
        vm.warp(_row(id).releaseAt);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 500 ether - 1, "one unit before it");
        vm.warp(_lastDate(id));
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
        assertEq(bare.balanceOf(user), 2_000_000 ether);
    }

    /// The same for a token with a price: in parts of the vault's room in the
    /// unit of account.
    function testARoomOfOneUnitLeavesTheValueRoomBinding() public {
        _rooms(address(token), 1, 2);
        _deposit(user, token, 400_000 ether);
        uint256 id = _withdraw(user, token, 400_000 ether);
        uint256 lastDate = _lastDate(id);
        vm.warp(lastDate);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 150_000 ether);
        vm.expectRevert();
        _pay().releasePayout(id);
        vm.warp(lastDate + 24 hours);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// A room given while a row waits holds it up to its last date, which
    /// stays where it was.
    function testARoomGivenWhileARowWaits() public {
        _rooms(address(bare), type(uint128).max, type(uint128).max);
        _deposit(user, token, 5_000 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        uint256 lastDate = _lastDate(id);
        mockCfg.setUnitRoom(address(token), IOutflowLimitConfig.UnitRoom(10 ether, 24 hours, 20 ether, 24 hours));
        assertEq(_lastDate(id), lastDate);
        vm.warp(lastDate - 1);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 4_990 ether);
        vm.warp(lastDate);
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// A token that gives ten units for each one while a row waits: the room
    /// in units is a tenth of what it was, and the last date still pays.
    function testATokenThatChangesItsUnitsWhileARowWaits() public {
        _rooms(address(token), 2_000 ether, 4_000 ether);
        _deposit(user, token, 30_000 ether);
        uint256 id = _withdraw(user, token, 30_000 ether);
        address vault = address(P.vaultOf(address(diamond), user));
        token.mint(vault, 270_000 ether);
        vm.mockCall(
            guard,
            abi.encodeWithSelector(IPriceGuard.getAssetPriceStatus.selector, address(token)),
            abi.encode(IPriceGuard.PriceStatus.Priced, 1e7, uint8(8))
        );
        vm.warp(_row(id).releaseAt);
        _pay().releasePayout(id);
        assertEq(_row(id).amount, 28_000 ether);
        vm.warp(_lastDate(id));
        _pay().releasePayout(id);
        assertEq(_row(id).state, LibProtectedAccount.ROW_RELEASED);
    }

    /// A lock and a cancel at the last date still win.
    function testALockAndACancelAtTheLastDateWin() public {
        _rooms(address(bare), 1, 2);
        P.enable(address(diamond), user, 2 days);
        _deposit(user, bare, 500 ether);
        uint256 a = _withdraw(user, bare, 200 ether);
        uint256 b = _withdraw(user, bare, 300 ether);
        vm.warp(_lastDate(b));
        uint256 w0 = bare.balanceOf(user);
        vm.prank(user);
        _pay().cancelPayout(a);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.RowNotQueued.selector, a));
        _pay().releasePayout(a);
        P.lock(address(diamond), user, user);
        assertEq(_row(b).state, LibProtectedAccount.ROW_CANCELLED, "the lock ends it at once");
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.RowNotQueued.selector, b));
        _pay().releasePayout(b);
        assertEq(bare.balanceOf(user), w0, "nothing paid");
    }

    // ─── The escape ──────────────────────────────────────────────────────

    /// The escape asks no room, draws what is there and says it went past it.
    function testAnEscapeWithNoRoomLeft() public {
        _rooms(address(bare), 100 ether, 200 ether);
        _deposit(user, bare, 1_000 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 w0 = bare.balanceOf(user);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(bare), 0, 400 ether, user);
        vm.expectEmit(address(diamond));
        emit LibOutflowLimiter.OutflowPastUnitRoom(user, address(bare), 600 ether, 0);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(bare), 0, 600 ether, user);
        assertEq(bare.balanceOf(user) - w0, 1_000 ether);
        (uint256 vaultLeft, uint256 platformLeft) = _unitsLeft(user, address(bare));
        assertEq(vaultLeft, 0);
        assertEq(platformLeft, 0);
    }

    // ─── The settings ────────────────────────────────────────────────────

    /// A token with a price and one without each have their rooms, and no step
    /// of the platform or a stranger writes a setting.
    /// @custom:spec VLT-740 extra
    function testRoomsOnBothKindsOfTokenAndOnlyGovernanceWrites() public {
        IOutflowLimitConfig.UnitRoom memory u = IOutflowLimitConfig.UnitRoom(100 ether, 24 hours, 200 ether, 24 hours);
        cfg.proposeUnitRoom(address(token), u);
        cfg.proposeUnitRoom(address(bare), u);
        _deposit(user, token, 500 ether);
        _deposit(user, bare, 500 ether);
        assertEq(_row(_withdraw(user, token, 101 ether)).limitReason, LibOutflowRule.REASON_VAULT_UNITS);
        assertEq(_row(_withdraw(user, bare, 101 ether)).limitReason, LibOutflowRule.REASON_VAULT_UNITS);
        address[2] memory who = [address(diamond), other];
        for (uint256 i; i < 2; ++i) {
            bytes memory refused = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, who[i]);
            vm.startPrank(who[i]);
            vm.expectRevert(refused);
            cfg.proposeUnitRoom(address(bare), IOutflowLimitConfig.UnitRoom(1, 24 hours, 2, 24 hours));
            vm.expectRevert(refused);
            cfg.propose(LibOutflowLimitBounds.Param.LastWait, 24 hours, 0);
            vm.stopPrank();
        }
    }

    /// None by default. Giving and tightening apply at once; loosening and
    /// removing wait, and the guardian may cancel them.
    function testGivingAppliesAtOnceAndLooseningWaits() public {
        address a = address(bare);
        assertEq(cfg.unitRoom(a).vaultCap, 0);
        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(100, 24 hours, 200, 24 hours));
        assertEq(cfg.unitRoom(a).vaultCap, 100);
        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(50, 24 hours, 200, 24 hours));
        assertEq(cfg.unitRoom(a).vaultCap, 50, "tighter at once");

        uint256 at = vm.getBlockTimestamp() + cfg.MIN_CONFIG_DELAY();
        IOutflowLimitConfig.UnitRoom memory none;
        cfg.proposeUnitRoom(a, none);
        assertEq(cfg.unitRoom(a).vaultCap, 50, "a removal waits");
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.UnitRoomChangePending.selector, a, at));
        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(60, 24 hours, 200, 24 hours));
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.UnitRoomChangeTooEarly.selector, a, at));
        cfg.executeUnitRoom(a);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.NotOwnerOrGuardian.selector, other));
        cfg.cancelUnitRoom(a);
        vm.prank(safe);
        cfg.cancelUnitRoom(a);
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.NoUnitRoomChange.selector, a));
        cfg.executeUnitRoom(a);

        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(50, 1 hours, 200, 24 hours));
        assertEq(cfg.unitRoom(a).vaultRefill, 24 hours, "a faster refill loosens");
        vm.warp(vm.getBlockTimestamp() + cfg.MIN_CONFIG_DELAY());
        vm.prank(other);
        cfg.executeUnitRoom(a);
        assertEq(cfg.unitRoom(a).vaultRefill, 1 hours, "anyone applies it");
    }

    /// A tightening ends a waiting loosening of the same rooms; a loosening
    /// lapses, and one that a former owner asked for never applies.
    function testAWaitingLooseningEndsWithATighteningItsTimeOrItsOwner() public {
        address a = address(bare);
        IOutflowLimitConfig.UnitRoom memory none;
        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(100, 24 hours, 200, 24 hours));
        cfg.proposeUnitRoom(a, none);
        assertEq(cfg.waitingChanges(), 1);
        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(50, 24 hours, 200, 24 hours));
        assertEq(cfg.waitingChanges(), 0, "ended by the tighter rooms");
        (, uint256 at) = cfg.pendingUnitRoom(a);
        assertEq(at, 0);

        cfg.proposeUnitRoom(a, none);
        (, at) = cfg.pendingUnitRoom(a);
        uint256 last = at + LibChangeLapse.LIFETIME;
        vm.warp(last + 1);
        (, at) = cfg.pendingUnitRoom(a);
        assertEq(at, 0, "a lapsed one reads as none");
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, last));
        cfg.executeUnitRoom(a);
        cfg.proposeUnitRoom(a, none);
        assertEq(cfg.waitingChanges(), 1, "it took the lapsed one's place");

        cfg.transferOwnership(other);
        vm.prank(other);
        cfg.acceptOwnership();
        assertEq(cfg.waitingChanges(), 0);
        (, at) = cfg.pendingUnitRoom(a);
        assertEq(at, 0, "void with its owner");
        vm.warp(vm.getBlockTimestamp() + cfg.MIN_CONFIG_DELAY());
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 2));
        cfg.executeUnitRoom(a);
        assertEq(cfg.unitRoom(a).vaultCap, 50);
    }

    /// @custom:spec VLT-740 unit
    function testRoomsOutOfBoundsAreRefused() public {
        address a = address(bare);
        IOutflowLimitConfig.UnitRoom[6] memory bad = [
            IOutflowLimitConfig.UnitRoom(0, 24 hours, 200, 24 hours),
            IOutflowLimitConfig.UnitRoom(100, 24 hours, 199, 24 hours),
            IOutflowLimitConfig.UnitRoom(100, 1 hours - 1, 200, 24 hours),
            IOutflowLimitConfig.UnitRoom(100, 24 hours + 1, 200, 24 hours),
            IOutflowLimitConfig.UnitRoom(100, 24 hours, 200, 1 hours - 1),
            IOutflowLimitConfig.UnitRoom(100, 24 hours, 200, 24 hours + 1)
        ];
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(LibOutflowLimitBounds.UnitRoomOutOfBounds.selector, a));
            cfg.proposeUnitRoom(a, bad[i]);
        }
        IOutflowLimitConfig.UnitRoom memory none;
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.UnitRoomUnchanged.selector, a));
        cfg.proposeUnitRoom(a, none);
        vm.expectRevert(abi.encodeWithSelector(OutflowLimitConfig.UnitRoomAssetInvalid.selector, user));
        cfg.proposeUnitRoom(user, IOutflowLimitConfig.UnitRoom(100, 24 hours, 200, 24 hours));
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, other));
        cfg.proposeUnitRoom(a, IOutflowLimitConfig.UnitRoom(100, 24 hours, 200, 24 hours));
    }
}
