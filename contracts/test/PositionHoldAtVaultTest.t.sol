// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {LibVaultProtectionStorage as S} from "../src/vault/LibVaultProtectionStorage.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";

/**
 * @title  PositionHoldAtVaultTest
 * @notice The token contract asks the holder's own vault, at each plain move
 *         and approval, whether the account holds its position tokens: a
 *         locked, replaced or recovered account's stay, whatever the wallet's
 *         own lock here says and whether or not the platform's side of the
 *         lock ran. A vault that does not answer holds them too, and no
 *         answer stands in the way of a tightening step.
 */
contract PositionHoldAtVaultTest is SetupTest {
    uint32 internal constant DELAY = 2 days;
    uint256 internal constant ID = 901;

    address internal acct = makeAddr("account");
    address internal friend = makeAddr("friend");
    address internal operator = makeAddr("operator");
    VaipakamVaultImplementation internal vault;
    PositionNFT internal core;

    function setUp() public {
        setupHelper();
        vault = P.vaultOf(address(diamond), acct);
        core = LibTestPositionNFT.core(address(diamond));
        _mint(acct, ID);
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _mint(address to, uint256 id) internal {
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            to, id, id, 0, true, LibVaipakam.LoanPositionStatus.OfferCreated
        );
        LibTestPositionNFT.waitOutCooldown(address(diamond), id);
    }

    /// @dev The account's own lock at its vault alone: the platform's side of
    ///      the step is never run.
    function _lockAtVaultOnly() internal {
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultProtection.lock, (P.direct(acct))));
    }

    function _unlockAtVault() internal {
        P.requestUnlock(address(diamond), acct, acct);
        _applyAtVaultOnly(S.CHANGE_UNLOCK);
    }

    /// @dev A change whose wait is over, applied at the vault alone.
    function _applyAtVaultOnly(uint8 kind) internal {
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.call(address(diamond), acct, acct, P.applyData(kind, address(0), acct));
    }

    function _heldByVault() internal view returns (bytes memory) {
        return abi.encodeWithSelector(PositionNFT.HolderHeldByVault.selector, acct);
    }

    function _unread() internal view returns (bytes memory) {
        return abi.encodeWithSelector(PositionNFT.HolderVaultUnreadable.selector, acct);
    }

    function _moveRefused(address by, bytes memory why) internal {
        vm.prank(by);
        vm.expectRevert(why);
        core.transferFrom(acct, friend, ID);
    }

    function _assertHold(bool held, bool own, bool byVault, bool unread) internal view {
        (bool h, bool o, bool v, bool u) = core.holdOf(acct);
        assertEq(h, held, "held");
        assertEq(o, own, "own lock");
        assertEq(v, byVault, "the vault holds");
        assertEq(u, unread, "unread");
    }

    // ─── The account's lock ─────────────────────────────────────────────

    /// The account's lock holds the tokens from the moment it is taken, with
    /// the wallet's own lock here never set; its unlock opens them at once.
    function test_theAccountsLockHoldsTheTokens_andItsUnlockOpensThem() public {
        P.enable(address(diamond), acct, DELAY);
        _assertHold(false, false, false, false);
        vm.prank(acct);
        core.approve(operator, ID);
        assertEq(core.getApproved(ID), operator);

        _lockAtVaultOnly();
        _assertHold(true, false, true, false);
        assertFalse(core.isLocked(acct), "the wallet's own lock is untouched");
        _moveRefused(acct, _heldByVault());
        assertEq(core.getApproved(ID), address(0), "no approval counts while held");
        vm.prank(operator);
        vm.expectRevert();
        core.transferFrom(acct, friend, ID);
        vm.prank(acct);
        vm.expectRevert(_heldByVault());
        core.approve(operator, ID);
        // Taking an approval back is always open.
        vm.prank(acct);
        core.approve(address(0), ID);

        _unlockAtVault();
        _assertHold(false, false, false, false);
        vm.prank(acct);
        core.transferFrom(acct, friend, ID);
        assertEq(core.ownerOf(ID), friend);
    }

    /// An approval given before a lock of the account is dead after it, also
    /// once the account is unlocked again.
    function test_anApprovalFromBeforeTheAccountsLockIsDead() public {
        P.enable(address(diamond), acct, DELAY);
        vm.prank(acct);
        core.approve(operator, ID);
        _lockAtVaultOnly();
        _unlockAtVault();
        assertEq(core.getApproved(ID), address(0));
        vm.prank(operator);
        vm.expectRevert();
        core.transferFrom(acct, friend, ID);
        vm.prank(acct);
        core.approve(operator, ID);
        vm.prank(operator);
        core.transferFrom(acct, friend, ID);
        assertEq(core.ownerOf(ID), friend);
    }

    /// The wallet's own lock stays its own: the account's unlock lifts nothing.
    function test_theWalletsOwnLockOutlastsTheAccountsUnlock() public {
        P.enable(address(diamond), acct, DELAY);
        LibTestPositionNFT.lockHolder(address(diamond), acct);
        P.lock(address(diamond), acct, acct);
        _assertHold(true, true, true, false);
        _moveRefused(acct, abi.encodeWithSelector(PositionNFT.HolderIsLocked.selector, acct));
        _unlockAtVault();
        _assertHold(true, true, false, false);
        _moveRefused(acct, abi.encodeWithSelector(PositionNFT.HolderIsLocked.selector, acct));
    }

    /// @dev The account's wallet is replaced, and the new one unlocks the
    ///      vault it now owns.
    function _replaceAndUnlock(address heir) internal {
        P.lock(address(diamond), acct, acct);
        P.propose(address(diamond), acct, acct, heir);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), acct);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.requestUnlock(address(diamond), acct, heir);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySettings(address(diamond), acct);
        (, bool locked,,, bool retired) = vault.protectionCore();
        assertFalse(locked, "the vault is unlocked");
        assertTrue(retired, "its first wallet stays replaced");
    }

    /// An approval the wallet gave before it was replaced never counts again,
    /// also once the new owner has unlocked the vault.
    function test_anApprovalFromBeforeAReplacementStaysDead() public {
        P.enable(address(diamond), acct, DELAY);
        vm.prank(acct);
        core.approve(operator, ID);
        _replaceAndUnlock(makeAddr("heir"));
        assertEq(core.getApproved(ID), address(0));
        _assertHold(true, core.isLocked(acct), true, false);
        vm.prank(operator);
        vm.expectRevert();
        core.transferFrom(acct, friend, ID);
        assertEq(core.ownerOf(ID), acct);
    }

    /// Nor does an unlock the wallet asked for here before it was replaced.
    function test_anUnlockFromBeforeAReplacementNeverApplies() public {
        vm.startPrank(acct);
        core.lock();
        core.setLockDelay(DELAY);
        core.requestUnlock();
        vm.stopPrank();
        P.enable(address(diamond), acct, DELAY);
        _replaceAndUnlock(makeAddr("heir"));
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderVaultDecides.selector, acct));
        core.executeUnlock(acct);
        assertTrue(core.isLocked(acct));
        (,, uint256 at,,,,) = core.lockOf(acct);
        assertEq(at, 0, "the read says none");
    }

    /// Switching protection off is no lock: an approval outlives it.
    function test_aSwitchOffKeepsAnApproval() public {
        P.enable(address(diamond), acct, DELAY);
        vm.prank(acct);
        core.approve(operator, ID);
        P.requestDisable(address(diamond), acct, acct);
        _applyAtVaultOnly(S.CHANGE_DISABLE);
        assertEq(core.getApproved(ID), operator);
        assertEq(core.ACCOUNT_LOCK_RULE(), 1);
    }

    /// An unlock or a shorter delay the wallet asked for here is ended by the
    /// account's lock, even where the platform never told the token contract.
    function test_whatWaitsHereEndsWithTheAccountsLock() public {
        vm.startPrank(acct);
        core.setLockDelay(20 days);
        core.lock();
        core.requestUnlock();
        core.setLockDelay(1 days);
        vm.stopPrank();
        assertEq(core.pendingUnlockCount(), 1);
        (,, uint256 at,, uint256 lowerAt,,) = core.lockOf(acct);
        assertTrue(at != 0 && lowerAt != 0);

        // The account is locked and unlocked and protection goes off again,
        // with the platform's side of none of it run.
        P.requestRecovery(address(diamond), acct, acct, P.recoveryKey(acct));
        P.call(address(diamond), acct, acct, abi.encodeCall(VaultProtection.enable, (DELAY, P.direct(acct))));
        _lockAtVaultOnly();
        (,, at,, lowerAt,,) = core.lockOf(acct);
        assertEq(at, 0, "the read says none");
        assertEq(lowerAt, 0);
        _unlockAtVault();
        P.requestDisable(address(diamond), acct, acct);
        _applyAtVaultOnly(S.CHANGE_DISABLE);
        assertFalse(core.vaultDecides(acct));

        vm.warp(vm.getBlockTimestamp() + 17 days);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.NoUnlockPending.selector, acct));
        core.executeUnlock(acct);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.NoDelayChange.selector, acct));
        core.executeLockDelay(acct);
        // Asked again, it waits in full.
        vm.prank(acct);
        core.requestUnlock();
        (, uint256 delay, uint256 again,,,,) = core.lockOf(acct);
        assertEq(again, vm.getBlockTimestamp() + delay);
    }

    // ─── No vault, and a vault that does not answer ─────────────────────

    function test_aHolderWithNoVaultIsHeldByItsOwnLockAlone() public {
        address plain = makeAddr("noVault");
        _mint(plain, ID + 1);
        assertEq(core.vaultOf(plain).code.length, 0);
        (bool held, bool own, bool byVault, bool unread) = core.holdOf(plain);
        assertTrue(!held && !own && !byVault && !unread);
        vm.prank(plain);
        core.lock();
        (held, own, byVault, unread) = core.holdOf(plain);
        assertTrue(held && own && !byVault && !unread);
        vm.prank(plain);
        core.requestUnlock();
        vm.prank(plain);
        core.transferFrom(plain, friend, ID + 1);
        assertEq(core.ownerOf(ID + 1), friend);
    }

    /// A vault whose answer is missing, cut short, malformed, or about
    /// another Diamond or another account holds the tokens by name; the reads
    /// still answer, and tightening is never in the way.
    function test_aVaultThatDoesNotAnswerHolds() public {
        vm.prank(acct);
        core.approve(operator, ID);
        bytes memory q = abi.encodeCall(vault.positionLockState, ());
        address d = address(diamond);
        bytes[8] memory answers = [
            bytes(""),
            abi.encode(d, acct, false, false),
            abi.encode(friend, acct, false, false, uint64(0)),
            abi.encode(d, friend, false, false, uint64(0)),
            abi.encode(d, acct, uint256(2), false, uint64(0)),
            abi.encode(d, acct, false, uint256(2), uint64(0)),
            abi.encode(d, acct, false, false, uint256(type(uint64).max) + 1),
            abi.encode(uint256(uint160(d)) | (1 << 200), acct, false, false, uint64(0))
        ];
        for (uint256 i; i < answers.length; ++i) {
            vm.mockCall(address(vault), q, answers[i]);
            _assertUnread();
        }
        vm.mockCallRevert(address(vault), q, "no");
        _assertUnread();
        uint256 snap = vm.snapshotState();
        vm.startPrank(acct);
        core.setLockDelay(3 days);
        core.lock();
        vm.expectRevert(_unread());
        core.requestUnlock();
        vm.expectRevert(_unread());
        core.setLockDelay(1 days);
        vm.expectRevert(_unread());
        core.executeUnlock(acct);
        vm.stopPrank();
        (bool locked,,,,,,) = core.lockOf(acct);
        assertTrue(locked, "locking needs no answer");
        vm.revertToState(snap);
        vm.clearMockedCalls();
        _assertHold(false, false, false, false);
        vm.prank(operator);
        core.transferFrom(acct, friend, ID);
        assertEq(core.ownerOf(ID), friend);
    }

    function _assertUnread() internal {
        _assertHold(true, false, false, true);
        assertEq(core.getApproved(ID), address(0));
        _moveRefused(acct, _unread());
        vm.prank(acct);
        vm.expectRevert(_unread());
        core.approve(operator, ID);
    }

    // ─── Cost ───────────────────────────────────────────────────────────

    /// What the question adds to one plain move, as a bound.
    function test_theQuestionIsCheap() public {
        vm.cool(address(vault));
        vm.cool(address(core));
        uint256 g = gasleft();
        core.holdOf(acct);
        g -= gasleft();
        emit log_named_uint("holdOf, cold", g);
        assertLt(g, 45_000);
    }
}
