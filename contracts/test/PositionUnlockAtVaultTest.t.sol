// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {LibVaultWaiting} from "../src/vault/LibVaultWaiting.sol";
import {LibVaultProtectionStorage as S} from "../src/vault/LibVaultProtectionStorage.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaultProtectionReads} from "../src/vault/VaultProtectionReads.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";

/**
 * @title  PositionUnlockAtVaultTest
 * @notice A protected account's position tokens are unlocked at its vault: the
 *         owner asks there, waits the vault's delay and applies it, and the
 *         token contract takes the unlock from that vault alone. The waiting
 *         rules every change shares are in `VaultWaitingChangesTest`.
 */
contract PositionUnlockAtVaultTest is SetupTest {
    uint32 internal constant DELAY = 3 days;

    address internal acct = makeAddr("acct");
    address internal nominee = makeAddr("nominee");
    address internal s1 = makeAddr("s1");
    address internal stranger = makeAddr("stranger");
    VaipakamVaultImplementation internal vault;
    PositionNFT internal core;

    function setUp() public {
        setupHelper();
        vault = P.vaultOf(address(diamond), acct);
        core = LibTestPositionNFT.core(address(diamond));
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _protect() internal {
        P.enable(address(diamond), acct, DELAY);
        LibTestPositionNFT.lockHolder(address(diamond), acct);
    }

    function _askAtVault() internal {
        P.requestTokenUnlock(address(diamond), acct, acct);
    }

    function _asked() internal view returns (uint64) {
        return VaultProtectionReads(address(vault)).changeAskedAt(S.CHANGE_POSITION_UNLOCK, address(0));
    }

    function _wait(uint256 t) internal {
        vm.warp(vm.getBlockTimestamp() + t);
    }

    function _apply(address key) internal {
        bytes memory data = P.applyData(S.CHANGE_POSITION_UNLOCK, address(0), key);
        vm.prank(key);
        vault.protect(data);
    }

    function _refusedAtVault(address key, bytes memory data, bytes memory err) internal {
        vm.prank(key);
        vm.expectRevert(err);
        vault.protect(data);
    }

    function _protected() internal view returns (bytes memory) {
        return abi.encodeWithSelector(PositionNFT.HolderVaultDecides.selector, acct);
    }

    // ─── The vault's route ──────────────────────────────────────────────

    function test_theOwnerUnlocksThroughTheVault() public {
        _protect();
        assertTrue(core.vaultDecides(acct));
        _askAtVault();
        _wait(DELAY);
        bytes memory data = P.applyData(S.CHANGE_POSITION_UNLOCK, address(0), acct);
        vm.expectEmit(true, false, false, true, address(core));
        emit PositionNFT.HolderUnlocked(acct);
        vm.prank(acct);
        vault.protect(data);
        assertFalse(core.isLocked(acct));
        assertEq(_asked(), 0);
        (bool enabled, bool locked,,,) = vault.protectionCore();
        assertTrue(enabled, "protected mode is untouched");
        assertFalse(locked);
    }

    /// With protection on, the token contract takes neither an unlock nor a
    /// shorter delay; a lock, a raise and a cancel stay open.
    function test_theTokenContractRefusesTheWalletsLooseningSteps() public {
        _protect();
        (, uint256 delay,,,, , ) = core.lockOf(acct);
        vm.startPrank(acct);
        vm.expectRevert(_protected());
        core.requestUnlock();
        vm.expectRevert(_protected());
        core.setLockDelay(uint32(delay - 1));
        vm.expectRevert(_protected());
        core.executeUnlock(acct);
        vm.expectRevert(_protected());
        core.executeLockDelay(acct);
        core.setLockDelay(uint32(delay + 1));
        core.lock();
        vm.stopPrank();
        (, uint256 raised,,,, , ) = core.lockOf(acct);
        assertEq(raised, delay + 1);
    }

    /// What was asked at the token contract before protection is not finished
    /// there after it: the switch-on voids it, and the step itself refuses.
    function test_whatWasAskedBeforeProtectionIsNotFinishedAfterIt() public {
        vm.startPrank(acct);
        core.setLockDelay(10 days);
        core.lock();
        core.requestUnlock();
        core.setLockDelay(1 days);
        vm.stopPrank();
        P.enable(address(diamond), acct, DELAY);
        _wait(20 days);
        vm.expectRevert(_protected());
        core.executeUnlock(acct);
        vm.expectRevert(_protected());
        core.executeLockDelay(acct);
        assertTrue(core.isLocked(acct));
    }

    /// Without protection a finished wait may be applied by anyone, and a
    /// holder with no vault is not protected.
    function test_withoutProtectionTheTokenContractsOwnUnlockStands() public {
        address noVault = makeAddr("noVault");
        assertFalse(core.vaultDecides(noVault));
        address[2] memory who = [acct, noVault];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(who[i]);
            core.lock();
            core.requestUnlock();
            vm.stopPrank();
            (,, uint256 at,,, , ) = core.lockOf(who[i]);
            if (at != 0) {
                if (at > vm.getBlockTimestamp()) vm.warp(at);
                vm.prank(stranger);
                core.executeUnlock(who[i]);
            }
            assertFalse(core.isLocked(who[i]));
        }
    }

    /// The vault decides while it is locked, protected mode or not; the token
    /// contract asks it one question and lists no case itself.
    function test_aLockedVaultDecidesWithProtectedModeOff() public {
        vm.startPrank(acct);
        core.setLockDelay(2 days);
        core.lock();
        core.requestUnlock();
        core.setLockDelay(1 days);
        vm.stopPrank();
        assertFalse(core.vaultDecides(acct));
        // `enabled` and `locked` are the first two bytes of the record.
        uint256 record = uint256(vm.load(address(vault), S.SLOT));
        vm.store(address(vault), S.SLOT, bytes32(record | (1 << 8)));
        (bool enabled, bool locked,,,) = vault.protectionCore();
        assertFalse(enabled);
        assertTrue(locked);
        assertTrue(core.vaultDecides(acct));
        _wait(3 days);
        vm.startPrank(acct);
        vm.expectRevert(_protected());
        core.executeUnlock(acct);
        vm.expectRevert(_protected());
        core.executeLockDelay(acct);
        vm.expectRevert(_protected());
        core.requestUnlock();
        vm.expectRevert(_protected());
        core.setLockDelay(0);
        vm.stopPrank();
        // Unlocked, the token contract serves the wallet again.
        vm.store(address(vault), S.SLOT, bytes32(record));
        core.executeUnlock(acct);
        assertFalse(core.isLocked(acct));
    }

    function test_onlyTheHoldersOwnVaultUnlocks() public {
        _protect();
        address other = address(P.vaultOf(address(diamond), stranger));
        address[4] memory callers = [acct, stranger, other, address(diamond)];
        for (uint256 i; i < 4; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(PositionNFT.NotHolderVault.selector, acct, callers[i]));
            core.unlockByVault(acct);
        }
        // A holder with no vault has no caller at all.
        address noVault = makeAddr("noVault");
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.NotHolderVault.selector, noVault, address(this)));
        core.unlockByVault(noVault);
        assertTrue(core.isLocked(acct));
    }

    // ─── What ends a waiting request ────────────────────────────────────

    /// A lock taken at the token contract while the request waits ends it.
    function test_aLockAtTheTokenContractEndsTheRequest() public {
        _protect();
        _askAtVault();
        vm.prank(acct);
        core.lock();
        assertEq(_asked(), 0, "the read says none");
        _wait(DELAY);
        _refusedAtVault(
            acct,
            P.applyData(S.CHANGE_POSITION_UNLOCK, address(0), acct),
            abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0))
        );
        _refusedAtVault(
            acct,
            abi.encodeCall(VaultProtection.cancelSetting, (S.CHANGE_POSITION_UNLOCK, P.direct(acct))),
            abi.encodeWithSelector(S.NotRequested.selector)
        );
        _askAtVault();
        assertGt(_asked(), 0, "asked again under the new lock");
    }

    function test_theVaultsLock_theCooldown_andASwitchOffEndOrRefuseIt() public {
        _protect();
        P.addSigner(address(diamond), acct, acct, s1, DELAY);
        bytes memory ask = abi.encodeCall(VaultReplacement.requestPositionUnlock, (P.direct(acct)));
        // The vault's lock ends it and refuses a new one.
        _askAtVault();
        P.lock(address(diamond), acct, s1);
        assertEq(_asked(), 0);
        _refusedAtVault(acct, ask, abi.encodeWithSelector(VaultProtectionBase.Locked.selector));
        P.requestUnlock(address(diamond), acct, acct);
        _wait(DELAY);
        P.applyChange(address(diamond), acct, S.CHANGE_UNLOCK, address(0));
        assertTrue(core.isLocked(acct), "the vault's unlock leaves the tokens locked");
        // A switch-off ends it too.
        _askAtVault();
        P.requestDisable(address(diamond), acct, acct);
        _wait(DELAY);
        P.applyChange(address(diamond), acct, S.CHANGE_DISABLE, address(0));
        assertEq(_asked(), 0);
        assertTrue(core.isLocked(acct));
        _refusedAtVault(
            acct,
            P.applyData(S.CHANGE_POSITION_UNLOCK, address(0), acct),
            abi.encodeWithSelector(VaultProtectionBase.NotEnabled.selector)
        );
    }

    function test_unlockedTokensHaveNothingToAsk() public {
        _protect();
        _askAtVault();
        _wait(DELAY);
        _apply(acct);
        _refusedAtVault(
            acct,
            abi.encodeCall(VaultReplacement.requestPositionUnlock, (P.direct(acct))),
            abi.encodeWithSelector(VaultProtectionBase.NotLocked.selector)
        );
    }

    /// A replaced wallet's tokens are unlocked by no one: neither the wallet
    /// nor the account's new owner.
    function test_aReplacedAccountsTokensAreNotUnlocked() public {
        _protect();
        _askAtVault();
        P.propose(address(diamond), acct, acct, nominee);
        _wait(DELAY);
        P.completeReplacement(address(diamond), acct);
        assertEq(_asked(), 0, "the replacement ended the request");
        _wait(DELAY + 1);
        _refusedAtVault(
            nominee,
            abi.encodeCall(VaultReplacement.requestPositionUnlock, (P.direct(nominee))),
            abi.encodeWithSelector(VaultProtectionBase.RetiredAccount.selector)
        );
        vm.prank(address(vault));
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderRetired.selector, acct));
        core.unlockByVault(acct);
        assertTrue(core.isLocked(acct));
    }

    // ─── Failures ───────────────────────────────────────────────────────

    /// The token contract cannot read the vault: its loosening steps refuse.
    function test_aVaultThatCannotBeReadRefusesTheStep() public {
        _protect();
        vm.mockCallRevert(address(vault), abi.encodeWithSelector(vault.positionLockState.selector), "unread");
        bytes memory unread = abi.encodeWithSelector(PositionNFT.HolderVaultUnreadable.selector, acct);
        vm.prank(acct);
        vm.expectRevert(unread);
        core.requestUnlock();
        vm.expectRevert(unread);
        core.executeUnlock(acct);
        vm.expectRevert(unread);
        core.executeLockDelay(acct);
        vm.prank(acct);
        core.lock();
        vm.clearMockedCalls();
    }

    /// A failed step at the token contract undoes the vault's step.
    function test_aFailedTokenCallUndoesTheVaultsStep() public {
        _protect();
        _askAtVault();
        uint64 asked = _asked();
        _wait(DELAY);
        vm.mockCallRevert(address(core), abi.encodeWithSelector(PositionNFT.unlockByVault.selector), "no");
        _refusedAtVault(acct, P.applyData(S.CHANGE_POSITION_UNLOCK, address(0), acct), "no");
        vm.clearMockedCalls();
        assertEq(_asked(), asked, "still waiting");
        _apply(acct);
        assertFalse(core.isLocked(acct));
    }

    /// Of all the code a vault runs, only the applying step names the token
    /// contract's unlock.
    function test_onlyTheApplyingStepCallsTheUnlock() public view {
        bytes4 sel = PositionNFT.unlockByVault.selector;
        assertTrue(_has(vault.PROTECTION().code, sel), "the applying step carries it");
        string[9] memory others = [
            "VaipakamVaultImplementation.sol:VaipakamVaultImplementation",
            "VaultLedger.sol:VaultLedger",
            "VaultCommitments.sol:VaultCommitments",
            "VaultNftArrival.sol:VaultNftArrival",
            "VaultOutsideCalls.sol:VaultOutsideCalls",
            "VaultRecovery.sol:VaultRecovery",
            "VaultReplacement.sol:VaultReplacement",
            "VaultProtectionReads.sol:VaultProtectionReads",
            "ListingEscrow.sol:ListingEscrow"
        ];
        for (uint256 i; i < others.length; ++i) {
            assertFalse(_has(vm.getDeployedCode(others[i]), sel), others[i]);
        }
    }

    /// @dev Whether `code` names `sel`. The compiler may store a selector
    ///      without its trailing zero bits and shift it back, so both forms
    ///      are looked for.
    function _has(bytes memory code, bytes4 sel) private pure returns (bool) {
        uint32 v = uint32(sel);
        while (v & 1 == 0) v >>= 1;
        return _names(code, sel) || _names(code, bytes4(v));
    }

    function _names(bytes memory code, bytes4 sel) private pure returns (bool) {
        for (uint256 i; i + 4 <= code.length; ++i) {
            if (code[i] == sel[0] && code[i + 1] == sel[1] && code[i + 2] == sel[2] && code[i + 3] == sel[3]) return true;
        }
        return false;
    }
}
