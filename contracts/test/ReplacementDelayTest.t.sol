// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultWaiting} from "../src/vault/LibVaultWaiting.sol";
import {LibVaultProtectionStorage} from "../src/vault/LibVaultProtectionStorage.sol";
import {VaultProtectionReads} from "../src/vault/VaultProtectionReads.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaultRecovery} from "../src/vault/VaultRecovery.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";

/**
 * @title  ReplacementDelayTest
 * @notice #3350 — protected mode's optional replacement delay (7 to 28 days)
 *         for a replacement of the owner wallet that a signer majority
 *         carries. Unset, it is the payout delay, as before. A raise applies
 *         at once; a lowering waits the wait in force and dies with a lock.
 *         It does not change while locked or while a replacement is
 *         proposed, and switching protected mode off returns it to unset.
 */
contract ReplacementDelayTest is SetupTest {
    uint32 internal constant DELAY = 3 days;
    uint256 internal constant OWNER_KEY = 0xA11CE;
    address internal acct;
    address internal s1 = makeAddr("s1");
    address internal s2 = makeAddr("s2");
    address internal s3 = makeAddr("s3");
    address internal nominee = makeAddr("nominee");
    VaipakamVaultImplementation internal vault;

    function setUp() public {
        setupHelper();
        acct = vm.addr(OWNER_KEY);
        vault = P.vaultOf(address(diamond), acct);
        P.enable(address(diamond), acct, DELAY);
    }

    function _set(address key, uint32 d) internal {
        P.call(address(diamond), acct, key, abi.encodeCall(VaultReplacement.setReplacementDelay, (d, P.direct(key))));
    }

    function _expectSetRevert(address key, uint32 d, bytes memory err) internal {
        vm.prank(key);
        vm.expectRevert(err);
        vault.protect(abi.encodeCall(VaultReplacement.setReplacementDelay, (d, P.direct(key))));
    }

    function _state() internal returns (uint32 inForce, uint64 wait, uint32 pending, uint64 pendingAt) {
        bytes memory ret = vault.protect(abi.encodeCall(VaultReplacement.replacementDelayState, ()));
        return abi.decode(ret, (uint32, uint64, uint32, uint64));
    }

    function _threeSigners() internal {
        P.addSigner(address(diamond), acct, acct, s1, DELAY);
        P.addSigner(address(diamond), acct, acct, s2, DELAY);
        P.addSigner(address(diamond), acct, acct, s3, DELAY);
    }

    function test_unsetItIsThePayoutDelay() public {
        (uint32 inForce, uint64 wait, uint32 pending, uint64 pendingAt) = _state();
        assertEq(inForce, 0, "unset");
        assertEq(wait, DELAY, "the payout delay");
        assertEq(pending, 0);
        assertEq(pendingAt, 0);
    }

    function test_theBoundsAndTheOwnerOnly() public {
        _expectSetRevert(acct, 7 days - 1, abi.encodeWithSelector(VaultProtectionBase.BadReplacementDelay.selector, 7 days - 1));
        _expectSetRevert(acct, 28 days + 1, abi.encodeWithSelector(VaultProtectionBase.BadReplacementDelay.selector, 28 days + 1));
        _threeSigners();
        _expectSetRevert(s1, 14 days, abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, s1));
        _set(acct, 28 days);
        (uint32 inForce,,,) = _state();
        assertEq(inForce, 28 days, "the upper bound is accepted");
    }

    /// A signer-majority replacement waits the replacement delay; the owner's
    /// own proposal still waits the payout delay.
    function test_aSignerMajorityWaitsTheReplacementDelay_theOwnersOwnDoesNot() public {
        _threeSigners();
        _set(acct, 14 days);
        (uint32 inForce, uint64 wait,,) = _state();
        assertEq(inForce, 14 days, "a raise applies at once");
        assertEq(wait, 14 days);

        P.propose(address(diamond), acct, s1, nominee);
        P.approve(address(diamond), acct, s2, nominee);
        (,, uint64 readyAt,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(readyAt, block.timestamp + 14 days, "the majority starts the replacement delay");
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, readyAt));
        P.completeReplacement(address(diamond), acct);
        vm.warp(readyAt);
        P.completeReplacement(address(diamond), acct);
        assertEq(vault.vaultOwner(), nominee, "carried after the replacement delay");
    }

    function test_theOwnersOwnProposalWaitsThePayoutDelay() public {
        _set(acct, 21 days);
        P.propose(address(diamond), acct, acct, nominee);
        (,, uint64 readyAt,,) = VaultProtectionReads(address(vault)).replacementProposal();
        assertEq(readyAt, block.timestamp + DELAY, "the owner's own proposal is unchanged");
    }

    function _applyLowering() internal {
        P.applyChange(address(diamond), acct, LibVaultProtectionStorage.CHANGE_REPLACE_DELAY, address(0));
    }

    /// A lowering waits the wait in force, then the owner applies it; setting
    /// the value in force withdraws it.
    function test_aLoweringWaits_andCanBeWithdrawn() public {
        _set(acct, 21 days);
        _set(acct, 7 days);
        (uint32 inForce, uint64 wait, uint32 pending, uint64 pendingAt) = _state();
        assertEq(inForce, 21 days, "the raise stays in force while the lowering waits");
        assertEq(wait, 21 days);
        assertEq(pending, 7 days);
        assertEq(pendingAt, block.timestamp + 21 days, "the lowering waits the replacement wait");

        _set(acct, 21 days); // the value in force withdraws the lowering
        (, , pending, pendingAt) = _state();
        assertEq(pendingAt, 0, "withdrawn");

        _set(acct, 0); // back to unset, also a lowering
        vm.warp(block.timestamp + 21 days);
        (inForce,,,) = _state();
        assertEq(inForce, 21 days, "it never counts by itself");
        _applyLowering();
        (inForce, wait, pending, pendingAt) = _state();
        assertEq(inForce, 0, "applied: unset again");
        assertEq(wait, DELAY, "the payout delay");
        assertEq(pendingAt, 0);
    }

    /// A lock ends a lowering and refuses any change while it holds.
    function test_aLockDropsAWaitingLowering_andRefusesChanges() public {
        _threeSigners();
        _set(acct, 28 days);
        _set(acct, 14 days);
        P.lock(address(diamond), acct, s1);
        (uint32 inForce,,, uint64 pendingAt) = _state();
        assertEq(inForce, 28 days, "the waiting lowering died with the lock");
        assertEq(pendingAt, 0);
        _expectSetRevert(acct, 7 days, abi.encodeWithSelector(VaultProtectionBase.Locked.selector));
        _expectSetRevert(acct, 0, abi.encodeWithSelector(VaultProtectionBase.Locked.selector));
    }

    /// One that has waited and is not applied ends with the lock too, and
    /// left alone it lapses one delay after its wait.
    function test_aLoweringThatHasWaited_endsWithALock_andLapses() public {
        _threeSigners();
        _set(acct, 28 days);
        _set(acct, 14 days);
        vm.warp(vm.getBlockTimestamp() + 28 days);
        uint256 snap = vm.snapshotState();
        P.lock(address(diamond), acct, s1);
        (uint32 inForce,,, uint64 pendingAt) = _state();
        assertEq(inForce, 28 days, "the lowering ended");
        assertEq(pendingAt, 0);

        vm.revertToState(snap);
        uint64 last = uint64(vm.getBlockTimestamp() + DELAY);
        vm.warp(last + 1);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, last));
        _applyLowering();
        (inForce,,, pendingAt) = _state();
        assertEq(inForce, 28 days);
        assertEq(pendingAt, 0, "lapsed");
    }

    /// A lowering that has waited is not applied while a replacement is
    /// proposed.
    function test_aLoweringIsNotAppliedWhileAReplacementIsProposed() public {
        _threeSigners();
        _set(acct, 28 days);
        _set(acct, 14 days);
        vm.warp(vm.getBlockTimestamp() + 28 days);
        P.propose(address(diamond), acct, s1, nominee);
        vm.expectRevert(VaultProtectionBase.ReplacementOpen.selector);
        _applyLowering();
    }

    /// An open replacement's wait never moves: the setting is refused while
    /// one is proposed, so a stolen owner key cannot slow a recovery.
    function test_refusedWhileAReplacementIsProposed() public {
        _threeSigners();
        P.propose(address(diamond), acct, s1, nominee);
        _expectSetRevert(acct, 28 days, abi.encodeWithSelector(VaultProtectionBase.ReplacementOpen.selector));
    }

    function test_switchingOffReturnsItToUnset() public {
        _set(acct, 14 days);
        P.requestDisable(address(diamond), acct, acct);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), acct);
        (uint32 inForce,,,) = _state();
        assertEq(inForce, 0, "unset after the switch-off");
    }

    /// The three changes each say so: a raise is set at once, a lowering is
    /// requested with its date, and setting the value in force drops the
    /// lowering still waiting.
    function test_eachChangeIsAnnounced() public {
        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultProtectionBase.ReplacementDelaySet(acct, 0, 21 days);
        _set(acct, 21 days);

        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultProtectionBase.ReplacementDelayRequested(acct, 7 days, uint64(block.timestamp + 21 days));
        _set(acct, 7 days);

        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultProtectionBase.ReplacementDelayLoweringDropped(acct, 7 days);
        _set(acct, 21 days);

        _set(acct, 14 days);
        vm.warp(block.timestamp + 21 days);
        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultProtectionBase.ReplacementDelaySet(acct, 21 days, 14 days);
        _applyLowering();
    }
}
