// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";

/// @dev The smallest contract with one waiting change, written as every real
///      one uses the base.
contract OneWaitingChange is OwnerEpoch {
    uint256 public value;
    uint256 private _next;
    uint64 private _epoch;

    constructor(address o) Ownable(o) {}

    function ask(uint256 v) external onlyOwner {
        require(waiting() == 0, "pending");
        (_next, _epoch) = (v, _openWait());
    }

    function waiting() public view returns (uint256) {
        return _ofThisOwner(_epoch) ? _next : 0;
    }

    function apply_() external {
        _requireThisOwner(_epoch);
        value = _next;
        _end();
    }

    function cancel() external onlyOwner {
        require(waiting() != 0, "none");
        _end();
    }

    function _end() private {
        delete _next;
        _closeWait();
    }
}

/// @notice A change of owner voids what the old one asked for.
contract OwnerEpochTest is Test {
    OneWaitingChange internal c;
    address internal admin = makeAddr("admin");
    address internal timelock = makeAddr("timelock");

    function setUp() public {
        c = new OneWaitingChange(admin);
    }

    function _move(address from, address to) internal {
        vm.prank(from);
        c.transferOwnership(to);
        vm.prank(to);
        c.acceptOwnership();
    }

    function test_FirstOwnerIsEpochOneAndItsChangeApplies() public {
        assertEq(c.ownerEpoch(), 1);
        vm.prank(admin);
        c.ask(7);
        assertEq(c.waiting(), 7);
        c.apply_();
        assertEq(c.value(), 7);
    }

    function test_TheOfferAloneVoidsNothing() public {
        vm.startPrank(admin);
        c.ask(7);
        c.transferOwnership(timelock);
        vm.stopPrank();
        assertEq(c.ownerEpoch(), 1);
        assertEq(c.waiting(), 7);
        c.apply_();
        assertEq(c.value(), 7);
    }

    function test_TheAcceptanceVoidsWhatWaits() public {
        vm.prank(admin);
        c.ask(7);
        vm.prank(admin);
        c.transferOwnership(timelock);
        vm.expectEmit(true, true, false, true, address(c));
        emit OwnerEpoch.OwnerTermEnded(1, admin, 1);
        vm.prank(timelock);
        c.acceptOwnership();
        assertEq(c.ownerEpoch(), 2);
        assertEq(c.waiting(), 0, "reads as none");
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 2));
        c.apply_();
        // It does not stand in the new owner's way.
        vm.prank(timelock);
        c.ask(9);
        c.apply_();
        assertEq(c.value(), 9);
    }

    function test_AnOwnerThatComesBackRevivesNothing() public {
        vm.prank(admin);
        c.ask(7);
        _move(admin, timelock);
        _move(timelock, admin);
        assertEq(c.ownerEpoch(), 3);
        assertEq(c.waiting(), 0);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 3));
        c.apply_();
    }

    function test_ATransferToTheSameOwnerIsNoMove() public {
        vm.prank(admin);
        c.ask(7);
        _move(admin, admin);
        assertEq(c.ownerEpoch(), 1);
        assertEq(c.waiting(), 7);
    }

    function test_TheCountFollowsWhatWaits() public {
        assertEq(c.waitingChanges(), 0);
        vm.prank(admin);
        c.ask(7);
        assertEq(c.waitingChanges(), 1);
        c.apply_();
        assertEq(c.waitingChanges(), 0);
        vm.startPrank(admin);
        c.ask(8);
        c.cancel();
        assertEq(c.waitingChanges(), 0);
        c.ask(9);
        vm.stopPrank();
        _move(admin, timelock);
        assertEq(c.waitingChanges(), 0, "counted out with its owner");
        vm.prank(timelock);
        c.ask(9);
        assertEq(c.waitingChanges(), 1);
        vm.prank(timelock);
        c.cancel();
        assertEq(c.waitingChanges(), 0);
    }
}
