// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibVaultWaiting as W} from "../src/vault/LibVaultWaiting.sol";

/// @title VaultWaitingTest
/// @notice The one rule for a protected account's waiting change: an instant
///         before and after each limit, across a raise and a lowering of the
///         delay (VLT-402, VLT-411).
contract VaultWaitingTest is Test {
    uint64 internal constant T0 = 1_800_000_000;
    uint64 internal constant EPOCH = 7;

    W.Waiting internal w;

    function setUp() public {
        vm.warp(T0);
        W.ask(w, 3 days, EPOCH, 3 days);
    }

    function _at(uint256 t, uint32 delay) internal returns (W.State) {
        vm.warp(t);
        return W.state(w, EPOCH, delay);
    }

    function requireReadyExternal(uint64 epoch, uint32 delay) external view {
        W.requireReady(w, epoch, delay);
    }

    /// @custom:spec VLT-411 functional
    function test_unchangedDelay_waitsOneAndLapsesAfterOneMore() public {
        assertEq(uint8(_at(T0, 3 days)), uint8(W.State.Waiting));
        assertEq(uint8(_at(T0 + 3 days - 1, 3 days)), uint8(W.State.Waiting));
        assertEq(uint8(_at(T0 + 3 days, 3 days)), uint8(W.State.Ready));
        assertEq(uint8(_at(T0 + 6 days, 3 days)), uint8(W.State.Ready));
        assertEq(uint8(_at(T0 + 6 days + 1, 3 days)), uint8(W.State.Lapsed));
    }

    /// @dev A raise lengthens the wait and the time before the lapse.
    /// @custom:spec VLT-402 functional
    function test_raisedDelay_isTheLongerWait() public {
        assertEq(uint8(_at(T0 + 5 days - 1, 5 days)), uint8(W.State.Waiting));
        assertEq(uint8(_at(T0 + 5 days, 5 days)), uint8(W.State.Ready));
        assertEq(uint8(_at(T0 + 10 days, 5 days)), uint8(W.State.Ready));
        assertEq(uint8(_at(T0 + 10 days + 1, 5 days)), uint8(W.State.Lapsed));
    }

    /// @dev A lowering never shortens the wait; the lapse counts the delay
    ///      then in force.
    /// @custom:spec VLT-402 extra
    function test_loweredDelay_neverShortensTheWait() public {
        assertEq(uint8(_at(T0 + 3 days - 1, 2 days)), uint8(W.State.Waiting));
        assertEq(uint8(_at(T0 + 3 days, 2 days)), uint8(W.State.Ready));
        assertEq(uint8(_at(T0 + 5 days, 2 days)), uint8(W.State.Ready));
        assertEq(uint8(_at(T0 + 5 days + 1, 2 days)), uint8(W.State.Lapsed));
    }

    /// @dev An event that starts a new epoch ends it in every state.
    function test_anotherEpoch_readsAsNone() public {
        uint256[3] memory t = [uint256(T0), T0 + 3 days, T0 + 7 days];
        for (uint256 i; i < t.length; ++i) {
            vm.warp(t[i]);
            assertEq(uint8(W.state(w, EPOCH + 1, 3 days)), uint8(W.State.None));
            assertFalse(W.alive(w, EPOCH + 1, 3 days));
        }
    }

    function test_requireReady_namesTheReason() public {
        vm.expectRevert(abi.encodeWithSelector(W.StillWaiting.selector, T0 + 3 days));
        this.requireReadyExternal(EPOCH, 3 days);
        vm.expectRevert(abi.encodeWithSelector(W.NothingWaiting.selector, uint64(0)));
        this.requireReadyExternal(EPOCH + 1, 3 days);
        vm.warp(T0 + 3 days);
        this.requireReadyExternal(EPOCH, 3 days);
        assertTrue(W.alive(w, EPOCH, 3 days));
        vm.warp(T0 + 6 days + 1);
        vm.expectRevert(abi.encodeWithSelector(W.NothingWaiting.selector, T0 + 6 days));
        this.requireReadyExternal(EPOCH, 3 days);
        assertFalse(W.alive(w, EPOCH, 3 days));
    }

    /// @dev Whatever the delays: never ready before the wait it was asked
    ///      under, never before the delay in force, and the four states follow
    ///      one another in order.
    function testFuzz_order(uint32 wait, uint32 delay, uint64 a, uint64 b) public {
        wait = uint32(bound(wait, 2 days, 60 days));
        delay = uint32(bound(delay, 2 days, 5 days));
        a = uint64(bound(a, 0, 70 days));
        b = uint64(bound(b, a, 70 days));
        vm.warp(T0);
        W.ask(w, wait, EPOCH, delay);
        W.State first = _at(T0 + a, delay);
        W.State later = _at(T0 + b, delay);
        assertLe(uint8(first), uint8(later), "the states only move on");
        if (later == W.State.Ready) assertTrue(b >= wait && b >= delay, "both waits passed");
    }
}
