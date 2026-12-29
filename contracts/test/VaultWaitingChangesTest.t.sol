// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaultWaiting} from "../src/vault/LibVaultWaiting.sol";
import {LibVaultProtectionStorage as S} from "../src/vault/LibVaultProtectionStorage.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaultProtectionReads} from "../src/vault/VaultProtectionReads.sol";
import {VaultRecovery} from "../src/vault/VaultRecovery.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";

/**
 * @title  VaultWaitingChangesTest
 * @notice The one rule for a change of a vault's protection that waits: the
 *         owner applies it (the new wallet a replacement), one further delay
 *         after its wait it lapses, a longer delay moves its dates, a pause
 *         refuses every loosening step but an unlock, and a cancel of nothing
 *         is refused.
 */
contract VaultWaitingChangesTest is SetupTest {
    uint32 internal constant DELAY = 3 days;
    uint256 internal constant OWNER_KEY = 0xA11CE;
    uint256 internal constant NOMINEE_KEY = 0x40413;

    address internal acct;
    address internal nominee;
    address internal s1 = makeAddr("s1");
    address internal s2 = makeAddr("s2");
    address internal dest = makeAddr("dest");
    address internal stranger = makeAddr("stranger");
    VaipakamVaultImplementation internal vault;
    VaultProtection internal code;

    function setUp() public {
        setupHelper();
        acct = vm.addr(OWNER_KEY);
        nominee = vm.addr(NOMINEE_KEY);
        vault = P.vaultOf(address(diamond), acct);
        code = VaultProtection(vault.PROTECTION());
        P.enable(address(diamond), acct, DELAY);
        P.addSigner(address(diamond), acct, acct, s1, DELAY);
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _do(address key, bytes memory data) internal {
        vm.prank(key);
        vault.protect(data);
    }

    function _refused(address key, bytes memory data, bytes memory err) internal {
        vm.prank(key);
        vm.expectRevert(err);
        vault.protect(data);
    }

    function _reads() internal view returns (VaultProtectionReads) {
        return VaultProtectionReads(address(vault));
    }

    function _now() internal view returns (uint64) {
        return uint64(vm.getBlockTimestamp());
    }

    function _add(address who) internal view returns (bytes memory) {
        return abi.encodeCall(VaultOwnLimits.addAllowlisted, (who, P.direct(acct)));
    }

    function _signer(uint8 action, address who, address key) internal pure returns (bytes memory) {
        return abi.encodeCall(VaultProtection.signerChange, (action, who, P.direct(key)));
    }

    function _complete(address key) internal pure returns (bytes memory) {
        return abi.encodeCall(VaultReplacement.completeReplacement, (P.direct(key)));
    }

    /// @dev The owner asks for the change `kind` (an unlock's lock with it).
    function _ask(uint8 kind) internal returns (address who) {
        if (kind == S.CHANGE_DELAY) {
            _do(acct, abi.encodeCall(VaultProtection.setDelay, (2 days, P.direct(acct))));
        } else if (kind == S.CHANGE_DISABLE) {
            _do(acct, abi.encodeCall(VaultProtection.requestDisable, (P.direct(acct))));
        } else if (kind == S.CHANGE_UNLOCK) {
            P.lock(address(diamond), acct, acct);
            _do(acct, abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))));
        } else if (kind == S.CHANGE_DESTINATION_ADD) {
            who = dest;
            _do(acct, _add(dest));
        } else if (kind == S.CHANGE_SIGNER_ADD) {
            who = s2;
            _do(acct, _signer(1, s2, acct));
            _do(s2, _signer(2, s2, s2));
        } else if (kind == S.CHANGE_SIGNER_REMOVE) {
            who = s1;
            _do(acct, _signer(3, s1, acct));
        } else if (kind == S.CHANGE_CLAIM) {
            _do(acct, abi.encodeCall(VaultRecovery.setRecoveryClaim, (true, 90 days, P.direct(acct))));
        } else if (kind == S.CHANGE_POSITION_UNLOCK) {
            LibTestPositionNFT.lockHolder(address(diamond), acct);
            _do(acct, abi.encodeCall(VaultReplacement.requestPositionUnlock, (P.direct(acct))));
        } else {
            revert("kind");
        }
    }

    function _kinds() internal pure returns (uint8[8] memory) {
        return [
            S.CHANGE_DELAY,
            S.CHANGE_DISABLE,
            S.CHANGE_UNLOCK,
            S.CHANGE_DESTINATION_ADD,
            S.CHANGE_SIGNER_ADD,
            S.CHANGE_SIGNER_REMOVE,
            S.CHANGE_CLAIM,
            S.CHANGE_POSITION_UNLOCK
        ];
    }

    // ─── The owner applies it, in its window ────────────────────────────

    /// Each kind: refused before its wait ends, refused to anyone but the
    /// owner, applied on the last moment of its window, and only once.
    function test_onlyTheOwnerApplies_insideTheWindow() public {
        uint8[8] memory kinds = _kinds();
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < kinds.length; ++i) {
            address who = _ask(kinds[i]);
            uint64 ready = _now() + DELAY;
            assertEq(_reads().changeAskedAt(kinds[i], who), _now(), "the read names the request");
            vm.warp(ready - 1);
            _refused(
                acct, P.applyData(kinds[i], who, acct), abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, ready)
            );
            vm.warp(ready);
            _refused(
                stranger,
                P.applyData(kinds[i], who, stranger),
                abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, stranger)
            );
            _refused(s1, P.applyData(kinds[i], who, s1), abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, s1));
            vm.warp(uint256(ready) + DELAY);
            _do(acct, P.applyData(kinds[i], who, acct));
            assertEq(_reads().changeAskedAt(kinds[i], who), 0, "nothing waits any more");
            vm.revertToState(snap);
            snap = vm.snapshotState();
        }
    }

    function test_eachKindLapses_andHasNoEffect() public {
        uint8[8] memory kinds = _kinds();
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < kinds.length; ++i) {
            address who = _ask(kinds[i]);
            uint64 last = _now() + 2 * DELAY;
            vm.warp(uint256(last) + 1);
            _refused(
                acct, P.applyData(kinds[i], who, acct), abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, last)
            );
            assertEq(_reads().changeAskedAt(kinds[i], who), 0, "the read says none");
            (bool enabled, bool locked, uint32 delay,,) = vault.protectionCore();
            assertTrue(enabled, "still on");
            assertEq(locked, kinds[i] == S.CHANGE_UNLOCK, "the lock as it was");
            assertEq(delay, DELAY, "the delay as it was");
            assertFalse(_reads().allowEntry(dest).active);
            assertFalse(_reads().signerEntry(s2).active);
            assertTrue(_reads().signerEntry(s1).active);
            // Asked again, it waits afresh.
            if (kinds[i] == S.CHANGE_UNLOCK) {
                _do(acct, abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))));
            } else {
                _ask(kinds[i]);
            }
            assertEq(_reads().changeAskedAt(kinds[i], who), _now(), "asked again");
            vm.revertToState(snap);
            snap = vm.snapshotState();
        }
    }

    /// The owner's signature applies it from any sender, and names the
    /// request: one signed for an earlier request applies no later one.
    function test_aSignedApply_isRelayedOnce_andNamesItsRequest() public {
        _ask(S.CHANGE_DESTINATION_ADD);
        bytes memory held = _signedApply(S.CHANGE_DESTINATION_ADD, dest);
        vm.warp(vm.getBlockTimestamp() + 1);
        _do(acct, _add(dest)); // asked again: a new request
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _refused(stranger, held, abi.encodeWithSelector(VaultProtectionBase.BadSignature.selector, acct));
        bytes memory right = _signedApply(S.CHANGE_DESTINATION_ADD, dest);
        _do(stranger, right);
        assertTrue(_reads().allowEntry(dest).active);
        _refused(stranger, right, abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0)));
    }

    function _signedApply(uint8 kind, address who) internal view returns (bytes memory) {
        uint64 expiry = _now() + 30 days;
        bytes32 h = keccak256(
            abi.encode(
                code.APPLY_CHANGE_TYPEHASH(),
                kind,
                who,
                _reads().changeAskedAt(kind, who),
                vault.protectionNonce(acct, code.PURPOSE_APPLY()),
                expiry
            )
        );
        return abi.encodeCall(VaultProtection.applyChange, (kind, who, _auth(OWNER_KEY, expiry, h)));
    }

    function _auth(uint256 pk, uint64 expiry, bytes32 h) internal view returns (VaultProtectionBase.Auth memory a) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(vault)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        a = VaultProtectionBase.Auth({key: vm.addr(pk), expiry: expiry, sig: abi.encodePacked(r, s, v)});
    }

    // ─── The dates follow a longer delay ────────────────────────────────

    /// A change waits at least the delay in force when it is applied.
    function test_aLongerDelayMovesTheDatesOfWhatWaits() public {
        uint64 asked = _now();
        _ask(S.CHANGE_DESTINATION_ADD);
        _do(acct, abi.encodeCall(VaultProtection.setDelay, (uint32(5 days), P.direct(acct))));
        S.EntryView memory e = _reads().allowEntry(dest);
        assertEq(e.readyAt, asked + 5 days);
        assertEq(e.lapsesAt, asked + 10 days);
        vm.warp(uint256(asked) + DELAY);
        _refused(
            acct,
            P.applyData(S.CHANGE_DESTINATION_ADD, dest, acct),
            abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, asked + 5 days)
        );
        vm.warp(uint256(asked) + 5 days);
        _do(acct, P.applyData(S.CHANGE_DESTINATION_ADD, dest, acct));
        assertTrue(_reads().allowEntry(dest).active);
    }

    /// A longer delay brings back no change that lapsed by the delay it
    /// replaces, of any kind; one still alive only waits longer.
    function test_aLongerDelayBringsNoLapsedChangeBack() public {
        uint8[8] memory kinds = _kinds();
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < kinds.length; ++i) {
            address who = _ask(kinds[i]);
            uint64 ready = _now() + DELAY;
            vm.warp(vm.getBlockTimestamp() + 2 * uint256(DELAY) + 1);
            vm.recordLogs();
            _raise(5 days);
            _assertEnded(kinds[i], who, ready, 1);
            _assertGone(kinds[i], who);
            vm.warp(vm.getBlockTimestamp() + 5 days);
            _assertGone(kinds[i], who);
            // Ended once: a later change of the delay has nothing left to end.
            vm.recordLogs();
            _raise(5 days);
            _assertEnded(kinds[i], who, ready, 0);
            vm.revertToState(snap);
            snap = vm.snapshotState();
        }
    }

    /// Every write of the delay ends what has lapsed by the delay it replaces:
    /// a lowering that is applied as well as a raise.
    function test_applyingALoweringEndsWhatHasLapsed() public {
        _ask(S.CHANGE_DESTINATION_ADD);
        uint64 ready = _now() + DELAY;
        vm.warp(vm.getBlockTimestamp() + 4 days);
        _ask(S.CHANGE_DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.recordLogs();
        _do(acct, P.applyData(S.CHANGE_DELAY, address(0), acct));
        _assertEnded(S.CHANGE_DESTINATION_ADD, dest, ready, 1);
        _assertGone(S.CHANGE_DESTINATION_ADD, dest);
    }

    /// The step that ends what has lapsed belongs to the vault's own writes of
    /// the delay: no caller reaches it.
    function test_noCallerRunsTheStepOfItsOwn() public {
        bytes memory step = abi.encodeCall(VaultReplacement.endLapsedChanges, ());
        bytes memory unknown =
            abi.encodeWithSelector(VaultProtection.UnknownProtectionSelector.selector, VaultReplacement.endLapsedChanges.selector);
        _refused(acct, step, unknown);
        _refused(stranger, step, unknown);
        VaultReplacement host = VaultReplacement(code.REPLACEMENT());
        vm.expectRevert(VaultProtectionBase.NotDelegateCall.selector);
        host.endLapsedChanges();
    }

    /// Switched off and on again, the account starts with nothing waiting,
    /// whatever its new delay.
    function test_switchingOnAgainStartsWithNothingWaiting() public {
        _ask(S.CHANGE_DESTINATION_ADD);
        vm.warp(vm.getBlockTimestamp() + 4 days);
        P.requestDisable(address(diamond), acct, acct);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _do(acct, P.applyData(S.CHANGE_DISABLE, address(0), acct));
        P.enable(address(diamond), acct, 5 days);
        assertEq(_reads().changeAskedAt(S.CHANGE_DESTINATION_ADD, dest), 0);
        _refused(
            acct,
            P.applyData(S.CHANGE_DESTINATION_ADD, dest, acct),
            abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0))
        );
    }

    /// A raise withdraws the lowering that waits, and the event names the key.
    function test_aRaiseWithdrawsTheLoweringThatWaits() public {
        _ask(S.CHANGE_DELAY);
        vm.expectEmit(true, true, true, true, address(vault));
        emit VaultProtectionBase.ProtectionSettingCancelled(acct, S.CHANGE_DELAY, acct);
        _raise(5 days);
        _assertGone(S.CHANGE_DELAY, address(0));
    }

    /// A lower replacement delay and a position move follow the same step.
    function test_aLongerDelayEndsALapsedReplacementDelayLowering() public {
        _do(acct, abi.encodeCall(VaultReplacement.setReplacementDelay, (uint32(20 days), P.direct(acct))));
        _do(acct, abi.encodeCall(VaultReplacement.setReplacementDelay, (uint32(10 days), P.direct(acct))));
        vm.warp(vm.getBlockTimestamp() + 40 days + 1);
        assertEq(_reads().changeAskedAt(S.CHANGE_REPLACE_DELAY, address(0)), 0, "lapsed");
        vm.expectEmit(true, true, true, true, address(vault));
        emit VaultProtectionBase.ReplacementDelayLoweringDropped(acct, 10 days);
        _raise(5 days);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _assertGone(S.CHANGE_REPLACE_DELAY, address(0));
    }

    function test_aLongerDelayEndsALapsedPositionMove() public {
        P.propose(address(diamond), acct, acct, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), acct);
        vm.warp(vm.getBlockTimestamp() + DELAY); // the cool-down
        P.requestPositionMove(address(diamond), acct, nominee);
        uint64 asked = _now();
        uint64 ready = asked + DELAY;
        vm.warp(uint256(asked) + 2 * uint256(DELAY) + 1);
        bytes memory raise = abi.encodeCall(VaultProtection.setDelay, (uint32(5 days), P.direct(nominee)));
        vm.expectEmit(true, true, true, true, address(vault));
        emit VaultProtectionBase.PositionMoveDropped(acct, ready);
        _do(nominee, raise);
        vm.warp(asked + 7 days);
        (bool open, uint64 readyAt) = vault.positionMoveState();
        assertFalse(open, "no move is open");
        assertEq(readyAt, 0, "none waits");
    }

    /// Measured by the delay in force just before the raise, a lowered one
    /// too.
    function test_aLoweringThenARaiseBringsNoLapsedChangeBack() public {
        _ask(S.CHANGE_DELAY); // down to 2 days
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _ask(S.CHANGE_DESTINATION_ADD); // waits 3 days, the delay in force
        _do(acct, P.applyData(S.CHANGE_DELAY, address(0), acct));
        // 3 days of wait, and 2 more by the lower delay.
        vm.warp(vm.getBlockTimestamp() + 5 days + 1);
        _raise(5 days);
        _assertGone(S.CHANGE_DESTINATION_ADD, dest);
    }

    function test_aLongerDelayBringsNoLapsedReplacementBack() public {
        P.propose(address(diamond), acct, acct, nominee);
        vm.warp(vm.getBlockTimestamp() + 2 * uint256(DELAY) + 1);
        vm.expectEmit(true, true, true, true, address(vault));
        emit VaultProtectionBase.ReplacementCancelled(acct, nominee, address(0));
        vm.expectEmit(true, true, true, true, address(vault));
        emit VaultProtectionBase.ProtectionRoleChanged(acct, 2, nominee, address(0));
        _raise(5 days);
        (address named,,,,) = _reads().replacementProposal();
        assertEq(named, address(0), "none is open");
        _refused(nominee, _complete(nominee), abi.encodeWithSelector(VaultProtectionBase.NoProposal.selector));
    }

    /// A longer delay never ends a replacement that is alive: it waits longer.
    function test_aLongerDelayLeavesAReplacementOpen() public {
        P.propose(address(diamond), acct, acct, nominee);
        uint256 asked = vm.getBlockTimestamp();
        vm.warp(asked + 2 * uint256(DELAY));
        _raise(5 days);
        vm.warp(asked + 10 days);
        _do(nominee, _complete(nominee));
        assertEq(vault.vaultOwner(), nominee);
    }

    /// The change the platform holds, the co-signature switched off, follows
    /// the same rule: lapsed is lapsed for good, and one alive waits longer.
    function test_aLongerDelayBringsNoLapsedCosignSwitchOffBack() public {
        ProtectedAccountFacet prot = ProtectedAccountFacet(address(diamond));
        vm.startPrank(acct);
        prot.setRequireCosign(acct, true);
        prot.setRequireCosign(acct, false);
        vm.stopPrank();
        uint256 asked = vm.getBlockTimestamp();
        uint256 snap = vm.snapshotState();
        vm.warp(asked + 2 * uint256(DELAY) + 1);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ProtectedAccountFacet.SettingChangeCancelled(acct, 4, address(0));
        _raise(5 days);
        (, bool on, uint64 pendingAt) = prot.getProtection(acct);
        assertTrue(on, "still asked of every payout");
        assertEq(pendingAt, 0, "nothing waits");
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0)));
        prot.finalizeSettingChanges(acct);

        vm.revertToState(snap);
        vm.warp(asked + 1 days);
        _raise(5 days);
        (,, pendingAt) = prot.getProtection(acct);
        assertEq(pendingAt, asked + 5 days, "one alive waits longer");
        vm.warp(asked + 5 days);
        vm.prank(acct);
        prot.finalizeSettingChanges(acct);
        (, on,) = prot.getProtection(acct);
        assertFalse(on);
    }

    /// The platform learns a lowered delay with the vault, so a raise after it
    /// measures the change it holds by the delay that raise replaces.
    function test_aLoweringThenARaiseBringsNoLapsedCosignSwitchOffBack() public {
        ProtectedAccountFacet prot = ProtectedAccountFacet(address(diamond));
        vm.prank(acct);
        prot.setRequireCosign(acct, true);
        _ask(S.CHANGE_DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.prank(acct);
        prot.setRequireCosign(acct, false);
        _do(acct, P.applyData(S.CHANGE_DELAY, address(0), acct));
        vm.warp(vm.getBlockTimestamp() + 5 days + 1);
        _raise(5 days);
        (, bool on, uint64 pendingAt) = prot.getProtection(acct);
        assertTrue(on);
        assertEq(pendingAt, 0, "nothing waits");
    }

    /// @dev The recorded logs hold `times` events of the end of `kind` of
    ///      `who`, with no key named.
    function _assertEnded(uint8 kind, address who, uint64 ready, uint256 times) internal {
        (bytes32 topic, bytes32 named, bytes memory data) = _endOf(kind, who, ready);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != topic) continue;
            _assertOneEnd(logs[i], named, data);
            ++found;
        }
        assertEq(found, times, "one event for each change ended");
    }

    /// @dev One end event: its account, its change (none for `named` 0), no key.
    function _assertOneEnd(Vm.Log memory log, bytes32 named, bytes memory data) private view {
        assertEq(log.topics[1], bytes32(uint256(uint160(acct))), "names the account");
        if (named != 0) assertEq(log.topics[2], named, "names the change");
        assertEq(log.data, data, "names no key");
    }

    /// @dev The event that ends `kind` of `who`: its topic, the change it
    ///      names (0 = the event names none) and its data with no key.
    function _endOf(uint8 kind, address who, uint64 ready)
        private
        pure
        returns (bytes32 topic, bytes32 named, bytes memory data)
    {
        topic = VaultProtectionBase.ProtectionSettingCancelled.selector;
        named = bytes32(uint256(kind));
        data = abi.encode(address(0));
        if (kind == S.CHANGE_DESTINATION_ADD) {
            topic = VaultProtectionBase.AllowlistAddCancelled.selector;
            named = bytes32(uint256(uint160(who)));
        } else if (kind == S.CHANGE_SIGNER_ADD || kind == S.CHANGE_SIGNER_REMOVE) {
            topic = VaultProtectionBase.SignerChangeCancelled.selector;
            named = bytes32(uint256(uint160(who)));
        } else if (kind == S.CHANGE_CLAIM) {
            topic = VaultProtectionBase.RecoveryClaimSettingCancelled.selector;
            data = abi.encode(ready, address(0));
            named = 0;
        }
    }

    function _raise(uint32 delay) internal {
        _do(acct, abi.encodeCall(VaultProtection.setDelay, (delay, P.direct(acct))));
    }

    function _assertGone(uint8 kind, address who) internal {
        assertEq(_reads().changeAskedAt(kind, who), 0, "none is alive");
        _refused(
            acct, P.applyData(kind, who, acct), abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0))
        );
    }

    // ─── A pause ────────────────────────────────────────────────────────

    function test_inAPauseEveryLooseningStepIsRefused() public {
        bytes memory paused = abi.encodeWithSelector(VaultProtectionBase.LooseningPaused.selector);
        _do(acct, _add(dest));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        AdminFacet(address(diamond)).pause();
        // Asking.
        _refused(acct, abi.encodeCall(VaultProtection.setDelay, (2 days, P.direct(acct))), paused);
        _refused(acct, abi.encodeCall(VaultProtection.requestDisable, (P.direct(acct))), paused);
        _refused(acct, _add(stranger), paused);
        _refused(acct, _signer(1, s2, acct), paused);
        _refused(acct, _signer(3, s1, acct), paused);
        _refused(acct, abi.encodeCall(VaultRecovery.setRecoveryClaim, (true, 90 days, P.direct(acct))), paused);
        _refused(acct, abi.encodeCall(VaultReplacement.requestPositionUnlock, (P.direct(acct))), paused);
        // Applying what has waited.
        _refused(acct, P.applyData(S.CHANGE_DESTINATION_ADD, dest, acct), paused);
        AdminFacet(address(diamond)).unpause();
        _do(acct, P.applyData(S.CHANGE_DESTINATION_ADD, dest, acct));
        assertTrue(_reads().allowEntry(dest).active, "applied once the pause ends");
    }

    /// A lock, a longer delay, a cancel, a removal of a destination and an
    /// unlock, asked and applied, stay open in a pause.
    function test_inAPauseTheTighteningStepsAndAnUnlockStayOpen() public {
        P.allow(address(diamond), acct, acct, dest, DELAY);
        _do(acct, _add(stranger));
        AdminFacet(address(diamond)).pause();
        _do(acct, abi.encodeCall(VaultProtection.setDelay, (uint32(4 days), P.direct(acct))));
        _do(s1, abi.encodeCall(VaultOwnLimits.cancelAllowlisted, (stranger, P.direct(s1))));
        _do(s1, abi.encodeCall(VaultOwnLimits.removeAllowlisted, (dest, P.direct(s1))));
        _do(s1, abi.encodeCall(VaultProtection.lock, (P.direct(s1))));
        _do(acct, abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))));
        vm.warp(vm.getBlockTimestamp() + 4 days);
        _do(acct, P.applyData(S.CHANGE_UNLOCK, address(0), acct));
        (, bool locked, uint32 delay,,) = vault.protectionCore();
        assertFalse(locked, "unlocked in the pause");
        assertEq(delay, 4 days);
    }

    // ─── A lock ────────────────────────────────────────────────────────

    /// A lock ends each kind of change that waits, and each that has waited
    /// and is not applied: nothing takes effect while locked, nor after the
    /// unlock. For an unlock it is the lock placed again that ends it.
    function test_aLockEndsEachKind_waitingOrReady() public {
        uint8[8] memory kinds = _kinds();
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 2 * kinds.length; ++i) {
            uint8 kind = kinds[i / 2];
            address who = _ask(kind);
            if (i % 2 == 1) vm.warp(vm.getBlockTimestamp() + DELAY);
            P.lock(address(diamond), acct, s1);
            _assertEnded(kind, who);

            _do(acct, abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))));
            vm.warp(vm.getBlockTimestamp() + DELAY);
            if (kind != S.CHANGE_UNLOCK) _assertEnded(kind, who);
            _do(acct, P.applyData(S.CHANGE_UNLOCK, address(0), acct));
            assertEq(_reads().changeAskedAt(kind, who), 0, "nothing returns with the unlock");
            _refused(
                acct, P.applyData(kind, who, acct), abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0))
            );
            _assertAsBefore(false);
            vm.revertToState(snap);
            snap = vm.snapshotState();
        }
    }

    /// @dev While locked: `kind` no longer waits, cannot be applied, and
    ///      changed nothing.
    function _assertEnded(uint8 kind, address who) internal {
        assertEq(_reads().changeAskedAt(kind, who), 0, "the lock ended it");
        _refused(
            acct,
            P.applyData(kind, who, acct),
            kind == S.CHANGE_UNLOCK
                ? abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0))
                : abi.encodeWithSelector(VaultProtectionBase.Locked.selector)
        );
        _assertAsBefore(true);
    }

    function _assertAsBefore(bool locked_) internal view {
        (bool enabled, bool locked, uint32 delay,,) = vault.protectionCore();
        assertTrue(enabled, "still on");
        assertEq(locked, locked_, "the lock");
        assertEq(delay, DELAY, "the delay as it was");
        assertFalse(_reads().allowEntry(dest).active, "no destination");
        assertFalse(_reads().signerEntry(s2).active, "no new signer");
        assertTrue(_reads().signerEntry(s1).active, "the signer stays");
        (bool allowed,,,,,,,,) = _reads().protectionRecoveryClaim();
        assertFalse(allowed, "the claim stays off");
    }

    /// Only the owner asks for the unlock; the owner or a signer cancels it;
    /// a lock stands however long nothing is asked.
    function test_anUnlockIsTheOwners_andALockNeverLapses() public {
        P.lock(address(diamond), acct, acct);
        _refused(
            s1,
            abi.encodeCall(VaultProtection.requestUnlock, (P.direct(s1))),
            abi.encodeWithSelector(VaultProtectionBase.NotOwner.selector, s1)
        );
        address[2] memory by = [s1, acct];
        for (uint256 i; i < 2; ++i) {
            _do(acct, abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))));
            _do(by[i], abi.encodeCall(VaultProtection.cancelSetting, (S.CHANGE_UNLOCK, P.direct(by[i]))));
            vm.warp(vm.getBlockTimestamp() + DELAY);
            _refused(
                acct,
                P.applyData(S.CHANGE_UNLOCK, address(0), acct),
                abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0))
            );
        }
        vm.warp(vm.getBlockTimestamp() + 400 days);
        (, bool locked,,,) = vault.protectionCore();
        assertTrue(locked, "a lock has no end of its own");
        _do(acct, abi.encodeCall(VaultProtection.requestUnlock, (P.direct(acct))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _do(acct, P.applyData(S.CHANGE_UNLOCK, address(0), acct));
        (, locked,,,) = vault.protectionCore();
        assertFalse(locked, "unlocked by its owner after the wait");
    }

    // ─── A replacement ──────────────────────────────────────────────────

    /// @custom:spec VLT-450 extra
    function test_onlyTheNewWalletCompletesAReplacement() public {
        P.propose(address(diamond), acct, acct, nominee);
        uint64 ready = _now() + DELAY;
        _refused(nominee, _complete(nominee), abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, ready));
        vm.warp(ready);
        address[3] memory others = [acct, s1, stranger];
        for (uint256 i; i < 3; ++i) {
            _refused(
                others[i],
                _complete(others[i]),
                abi.encodeWithSelector(VaultProtectionBase.BadNominee.selector, others[i])
            );
        }
        AdminFacet(address(diamond)).pause();
        _refused(nominee, _complete(nominee), abi.encodeWithSelector(VaultProtectionBase.LooseningPaused.selector));
        AdminFacet(address(diamond)).unpause();
        // Its signature completes it from any sender.
        uint64 expiry = _now() + 1 hours;
        (,,, uint32 round,) = _reads().replacementProposal();
        bytes32 h = keccak256(
            abi.encode(
                code.REPLACEMENT_TYPEHASH(),
                code.REPLACE_COMPLETE(),
                nominee,
                round,
                vault.protectionNonce(nominee, code.PURPOSE_REPLACEMENT()),
                expiry
            )
        );
        _do(stranger, abi.encodeCall(VaultReplacement.completeReplacement, (_auth(NOMINEE_KEY, expiry, h))));
        assertEq(vault.vaultOwner(), nominee);
    }

    function test_aReplacementLapses() public {
        P.propose(address(diamond), acct, acct, nominee);
        uint64 last = _now() + 2 * DELAY;
        vm.warp(uint256(last) + 1);
        _refused(nominee, _complete(nominee), abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, last));
        assertEq(vault.vaultOwner(), acct);
        P.propose(address(diamond), acct, acct, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _do(nominee, _complete(nominee));
        assertEq(vault.vaultOwner(), nominee, "asked again and completed");
    }

    /// A lock placed before or during the wait holds after the replacement;
    /// the new wallet leaves it by an unlock, asked once the cool-down ends.
    /// @custom:spec VLT-453 extra
    function test_aReplacementLeavesTheLockInPlace() public {
        P.addSigner(address(diamond), acct, acct, s2, DELAY);
        P.addSigner(address(diamond), acct, acct, makeAddr("s3"), DELAY);
        P.propose(address(diamond), acct, s1, nominee);
        P.approve(address(diamond), acct, s2, nominee);
        P.lock(address(diamond), acct, s1);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _do(nominee, _complete(nominee));
        (, bool locked,,,) = vault.protectionCore();
        assertTrue(locked, "still locked");
        bytes memory ask = abi.encodeCall(VaultProtection.requestUnlock, (P.direct(nominee)));
        _refused(nominee, ask, abi.encodeWithSelector(VaultProtectionBase.InCooldown.selector, _now() + DELAY));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _do(nominee, ask);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _do(nominee, P.applyData(S.CHANGE_UNLOCK, address(0), nominee));
        (, locked,,,) = vault.protectionCore();
        assertFalse(locked, "the new wallet's unlock");
    }

    // ─── Lapsed requests and cancels ────────────────────────────────────

    /// A request that lapsed holds no place in the bounded pending list.
    function test_aLapsedAdditionFreesItsPlace() public {
        uint256 max = code.MAX_ALLOWLIST();
        for (uint256 i; i < max; ++i) _do(acct, _add(address(uint160(0x1000 + i))));
        _refused(acct, _add(dest), abi.encodeWithSelector(VaultProtectionBase.TooMany.selector));
        vm.warp(vm.getBlockTimestamp() + 2 * uint256(DELAY) + 1);
        _do(acct, _add(dest));
        assertEq(_reads().changeAskedAt(S.CHANGE_DESTINATION_ADD, dest), _now());
    }

    function test_aCancelOfNothingIsRefused() public {
        bytes memory none = abi.encodeWithSelector(S.NotRequested.selector);
        for (uint8 k = S.CHANGE_DELAY; k <= S.CHANGE_REPLACE_DELAY; ++k) {
            _refused(s1, abi.encodeCall(VaultProtection.cancelSetting, (k, P.direct(s1))), none);
        }
        _refused(s1, abi.encodeCall(VaultProtection.cancelSetting, (S.CHANGE_POSITION_UNLOCK, P.direct(s1))), none);
        _refused(s1, abi.encodeCall(VaultOwnLimits.cancelAllowlisted, (dest, P.direct(s1))), none);
        _refused(s1, _signer(4, s2, s1), none);
        _refused(s1, abi.encodeCall(VaultRecovery.cancelRecoveryClaimSetting, (P.direct(s1))), none);
        // One that lapsed is nothing to cancel either.
        _ask(S.CHANGE_DISABLE);
        vm.warp(vm.getBlockTimestamp() + 2 * uint256(DELAY) + 1);
        _refused(s1, abi.encodeCall(VaultProtection.cancelSetting, (S.CHANGE_DISABLE, P.direct(s1))), none);
    }

    /// The owner and any signer each cancel a lowering of the replacement
    /// delay and an unlock of the position tokens.
    /// @custom:spec VLT-411 extra
    function test_theOwnerOrASignerCancelsAWaitingLoweringAndPositionUnlock() public {
        _do(acct, abi.encodeCall(VaultReplacement.setReplacementDelay, (uint32(10 days), P.direct(acct))));
        address[2] memory by = [acct, s1];
        for (uint256 i; i < 2; ++i) {
            _do(acct, abi.encodeCall(VaultReplacement.setReplacementDelay, (uint32(7 days), P.direct(acct))));
            _ask(S.CHANGE_POSITION_UNLOCK);
            _do(by[i], abi.encodeCall(VaultProtection.cancelSetting, (S.CHANGE_REPLACE_DELAY, P.direct(by[i]))));
            _do(by[i], abi.encodeCall(VaultProtection.cancelSetting, (S.CHANGE_POSITION_UNLOCK, P.direct(by[i]))));
            assertEq(_reads().changeAskedAt(S.CHANGE_REPLACE_DELAY, address(0)), 0);
            assertEq(_reads().changeAskedAt(S.CHANGE_POSITION_UNLOCK, address(0)), 0);
        }
    }

    /// The read of a waiting change's two dates.
    function test_theDatesReadFollowsTheRequest() public {
        _ask(S.CHANGE_POSITION_UNLOCK);
        (uint64 ready, uint64 last) = _reads().changeDates(S.CHANGE_POSITION_UNLOCK, address(0));
        assertEq(ready, _now() + DELAY);
        assertEq(last, _now() + 2 * DELAY);
        vm.warp(uint256(last) + 1);
        (ready, last) = _reads().changeDates(S.CHANGE_POSITION_UNLOCK, address(0));
        assertEq(ready, 0);
        assertEq(last, 0);
    }
}
