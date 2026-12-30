// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowLimitConfig} from "../src/governance/OutflowLimitConfig.sol";
import {LibOutflowLimitBounds} from "../src/governance/LibOutflowLimitBounds.sol";
import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {LibTestProtection as T} from "./helpers/LibTestProtection.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {LibVaultProtectionStorage} from "../src/vault/LibVaultProtectionStorage.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {LibOutflowBounds} from "../src/libraries/LibOutflowBounds.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {LibOwnLimits} from "../src/libraries/LibOwnLimits.sol";

/**
 * @title  VaultOwnLimitTest
 * @notice #4230 — an owner's own withdrawal threshold, delay and room, and
 *         trusted addresses: the vault keeps them, the platform keeps its own
 *         clock for what loosens, and either line alone still holds.
 */
contract VaultOwnLimitTest is OutflowLimitBase {
    uint8 constant THRESHOLD = 0;
    uint8 constant DELAY = 1;
    uint8 constant ROOM = 2;
    uint8 constant TRUST = 3;

    VaipakamVaultImplementation vault;

    function setUp() public override {
        super.setUp();
        _deposit(user, token, 400_000 ether);
        vault = T.vaultOf(address(diamond), user);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _set(uint8 kind, uint256 value) internal {
        vm.prank(user);
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (kind, value, T.direct(user))));
    }

    function _setRefused(uint8 kind, uint256 value, bytes memory err) internal {
        vm.prank(user);
        vm.expectRevert(err);
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (kind, value, T.direct(user))));
    }

    function _trust(address who) internal {
        vm.prank(user);
        vault.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (who, T.direct(user))));
    }

    function _trustRefused(address who, bytes memory err) internal {
        vm.prank(user);
        vm.expectRevert(err);
        vault.protect(abi.encodeCall(VaultOwnLimits.trustAddress, (who, T.direct(user))));
    }

    /// @dev The vault's own answer.
    function _vaultValue(uint8 kind) internal returns (uint256 inForce, uint256 waiting, uint64 from) {
        return abi.decode(
            vault.limit(abi.encodeCall(VaultLimit.limitOwnValue, (kind))), (uint256, uint256, uint64)
        );
    }

    function _vaultInForce(uint8 kind) internal returns (uint256 v) {
        (v,,) = _vaultValue(kind);
    }

    /// @dev The platform's own line alone: its threshold and delay for `user`.
    function _platform(uint8 kind) internal view returns (uint256) {
        (,, uint256 threshold, uint256 delay) = _lim().withdrawWindow(user);
        return kind == THRESHOLD ? threshold : delay;
    }

    /// @dev Whether a withdrawal of `amount` to `to` waits, by both lines.
    function _reason(uint256 amount, address to) internal returns (uint8 r) {
        (r,,) = _lim().wouldWait(user, K20, address(token), amount, to);
    }

    function _pass(uint256 t) internal {
        vm.warp(vm.getBlockTimestamp() + t);
    }

    // ─── The three values ────────────────────────────────────────────────

    /// A tighter value applies at once on both lines.
    /// @custom:spec VLT-094 unit
    function testATighterValueAppliesAtOnce() public {
        _set(THRESHOLD, 500e18);
        assertEq(_vaultInForce(THRESHOLD), 500e18);
        assertEq(_platform(THRESHOLD), 500e18);
        assertEq(_reason(501 ether, user), LibOutflowRule.REASON_THRESHOLD);
        assertEq(_reason(500 ether, user), 0);
        _set(DELAY, 48 hours);
        assertEq(_vaultInForce(DELAY), 48 hours);
        assertEq(_platform(DELAY), 48 hours);
        _set(ROOM, 100_000e18);
        assertEq(_vaultInForce(ROOM), 100_000e18);
        assertEq(_lim().payableNow(user, address(token), 400_000 ether), 500 ether, "the threshold first");
        uint256 id = _withdraw(user, token, 501 ether);
        assertEq(_row(id).releaseAt, vm.getBlockTimestamp() + 48 hours, "the owner's own delay");
    }

    /// A looser value waits the longest delay in force, on each line by its
    /// own clock.
    /// @custom:spec VLT-094 functional
    function testALooserValueWaitsOnBothLines() public {
        uint256 t0 = vm.getBlockTimestamp();
        _set(THRESHOLD, 5_000e18);
        (uint256 now_, uint256 waiting, uint64 from) = _vaultValue(THRESHOLD);
        assertEq(now_, 1_000e18);
        assertEq(waiting, 5_000e18);
        assertEq(from, t0 + 24 hours);
        assertEq(_lim().ownLimitNotedFrom(user, THRESHOLD, address(0), 1), t0 + 24 hours, "the platform's own date");
        vm.warp(t0 + 24 hours - 1);
        assertEq(_reason(4_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        vm.warp(t0 + 24 hours);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 5_000e18);
        assertEq(_withdraw(user, token, 4_000 ether), 0, "paid at once");
    }

    /// A shorter delay asked while a longer one is in force waits the longer.
    function testAShorterDelayWaitsTheLongestInForce() public {
        _set(DELAY, 72 hours);
        uint256 t0 = vm.getBlockTimestamp();
        _set(DELAY, 0);
        (,, uint64 from) = _vaultValue(DELAY);
        assertEq(from, t0 + 72 hours);
        vm.warp(t0 + 72 hours);
        assertEq(_vaultInForce(DELAY), 24 hours);
        assertEq(_platform(DELAY), 24 hours, "back to the platform's own needs no clock there");
    }

    /// Shortening the delay later moves no date that is set.
    /// @custom:spec VLT-096 extra
    function testALaterShorterDelayMovesNoDate() public {
        _set(DELAY, 72 hours);
        uint256 t0 = vm.getBlockTimestamp();
        _set(THRESHOLD, 5_000e18);
        vm.warp(t0 + 1 hours);
        _set(DELAY, 0);
        (,, uint64 from) = _vaultValue(THRESHOLD);
        assertEq(from, t0 + 72 hours);
        assertEq(_lim().ownLimitNotedFrom(user, THRESHOLD, address(0), 1), t0 + 72 hours);
    }

    /// Another looser one asked keeps the one that counts in force.
    function testASecondLooserOneKeepsTheFirstInForce() public {
        _set(THRESHOLD, 5_000e18);
        _pass(24 hours);
        _set(THRESHOLD, 9_000e18);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 5_000e18);
        _pass(24 hours);
        assertEq(_vaultInForce(THRESHOLD), 9_000e18);
        assertEq(_platform(THRESHOLD), 9_000e18);
    }

    /// Asked again before it counts, the wait starts anew.
    function testAskingAgainRestartsTheWait() public {
        _set(THRESHOLD, 5_000e18);
        _pass(23 hours);
        _set(THRESHOLD, 5_000e18);
        _pass(2 hours);
        assertEq(_vaultInForce(THRESHOLD), 1_000e18);
        assertEq(_platform(THRESHOLD), 1_000e18);
    }

    /// A tighter one ends the looser that waits.
    function testATighterOneEndsWhatWaits() public {
        _set(THRESHOLD, 5_000e18);
        _set(THRESHOLD, 600e18);
        _pass(30 days);
        assertEq(_vaultInForce(THRESHOLD), 600e18);
        assertEq(_platform(THRESHOLD), 600e18);
    }

    /// Values outside the bounds, an unknown kind and the value in force.
    function testOutOfBoundsAndUnchangedAreRefused() public {
        _setRefused(3, 1, abi.encodeWithSelector(VaultOwnLimits.OwnLimitUnknown.selector, 3));
        _setRefused(
            DELAY,
            LibOutflowBounds.MIN_DELAY - 1,
            abi.encodeWithSelector(
                VaultOwnLimits.OwnLimitOutOfBounds.selector,
                DELAY,
                LibOutflowBounds.MIN_DELAY - 1,
                LibOutflowBounds.MIN_DELAY,
                LibOutflowBounds.MAX_DELAY
            )
        );
        _setRefused(
            ROOM,
            250_001e18,
            abi.encodeWithSelector(
                VaultOwnLimits.OwnLimitOutOfBounds.selector, ROOM, 250_001e18, LibOutflowBounds.MIN_VAULT_CAP, 250_000e18
            )
        );
        _setRefused(THRESHOLD, 1_000e18, abi.encodeWithSelector(VaultOwnLimits.OwnLimitUnchanged.selector, THRESHOLD));
    }

    /// Only the owner sets; nobody else, whoever they name.
    function testOnlyTheOwnerSets() public {
        vm.prank(other);
        vm.expectRevert();
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, 500e18, T.direct(other))));
        vm.prank(other);
        vm.expectRevert();
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, 500e18, T.direct(user))));
    }

    /// The owner cancels one that waits, and a signer may too; after its date
    /// there is nothing to cancel.
    function testTheOwnerOrASignerCancels() public {
        address signer = makeAddr("signer");
        T.enable(address(diamond), user, 2 days);
        T.addSigner(address(diamond), user, user, signer, 2 days);
        _set(THRESHOLD, 5_000e18);
        vm.prank(other);
        vm.expectRevert();
        vault.protect(abi.encodeCall(VaultOwnLimits.cancelOwnLimit, (THRESHOLD, T.direct(other))));
        vm.prank(signer);
        vault.protect(abi.encodeCall(VaultOwnLimits.cancelOwnLimit, (THRESHOLD, T.direct(signer))));
        _pass(30 days);
        assertEq(_vaultInForce(THRESHOLD), 1_000e18);
        assertEq(_platform(THRESHOLD), 1_000e18);
        vm.prank(user);
        vm.expectRevert(LibVaultProtectionStorage.NotRequested.selector);
        vault.protect(abi.encodeCall(VaultOwnLimits.cancelOwnLimit, (THRESHOLD, T.direct(user))));
    }

    /// A protected account's own longer delay is the wait.
    function testAProtectedAccountsDelayIsTheWait() public {
        T.enable(address(diamond), user, 5 days);
        uint256 t0 = vm.getBlockTimestamp();
        _set(THRESHOLD, 5_000e18);
        (,, uint64 from) = _vaultValue(THRESHOLD);
        assertEq(from, t0 + 5 days);
        assertEq(_lim().ownLimitNotedFrom(user, THRESHOLD, address(0), 1), t0 + 5 days);
    }

    // ─── Locks, pauses, replacements ─────────────────────────────────────

    /// Locked or in a pause a looser value can't be asked; a tighter one and a
    /// cancel can.
    function testWhileLockedOrPausedOnlyTighter() public {
        _set(THRESHOLD, 5_000e18);
        AdminFacet(address(diamond)).pause();
        vm.prank(user);
        vm.expectRevert();
        vault.protect(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, 9_000e18, T.direct(user))));
        vm.prank(user);
        vault.protect(abi.encodeCall(VaultOwnLimits.cancelOwnLimit, (THRESHOLD, T.direct(user))));
        _set(THRESHOLD, 700e18);
        assertEq(_platform(THRESHOLD), 700e18);
        AdminFacet(address(diamond)).unpause();

        T.enable(address(diamond), user, 2 days);
        T.lock(address(diamond), user, user);
        _setRefused(THRESHOLD, 5_000e18, abi.encodeWithSelector(VaultProtectionBase.Locked.selector));
        _trustRefused(user, abi.encodeWithSelector(VaultProtectionBase.Locked.selector));
        _set(THRESHOLD, 600e18);
        assertEq(_vaultInForce(THRESHOLD), 600e18);
        assertEq(_platform(THRESHOLD), 600e18);
    }

    /// A value in force outlives a lock and the unlock, on both sides.
    function testAValueInForceOutlivesALock() public {
        T.enable(address(diamond), user, 2 days);
        _set(THRESHOLD, 5_000e18);
        _pass(2 days + 1);
        T.lock(address(diamond), user, user);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 5_000e18);
        T.requestUnlock(address(diamond), user, user);
        _pass(2 days);
        T.applySettings(address(diamond), user);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 5_000e18);
    }

    /// A lock in the very second of the date ends the value; one second later
    /// it doesn't.
    function testALockAtTheDateWins() public {
        T.enable(address(diamond), user, 2 days);
        uint256 t0 = vm.getBlockTimestamp();
        _set(THRESHOLD, 5_000e18);
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 3; ++i) {
            vm.warp(t0 + 2 days - 1 + i);
            T.lock(address(diamond), user, user);
            _pass(1 days);
            uint256 want = i == 2 ? 5_000e18 : 1_000e18;
            assertEq(_vaultInForce(THRESHOLD), want, "vault");
            assertEq(_platform(THRESHOLD), want, "platform");
            vm.revertToState(snap);
            snap = vm.snapshotState();
        }
    }

    /// The platform learned of it later: a lock between the two dates ends the
    /// platform's, and the vault's value then counts there alone.
    function testALockBetweenTheTwoDates() public {
        T.enable(address(diamond), user, 2 days);
        uint256 t0 = vm.getBlockTimestamp();
        _setUntold(THRESHOLD, 5_000e18);
        assertEq(_lim().ownLimitNotedFrom(user, THRESHOLD, address(0), 1), 0);
        vm.warp(t0 + 1 days);
        assertEq(_limHost().noteOwnLimit(user, THRESHOLD, address(0)), t0 + 3 days);
        vm.warp(t0 + 2 days + 1);
        assertEq(_platform(THRESHOLD), 1_000e18, "the platform's clock still runs");
        T.lock(address(diamond), user, user);
        vm.warp(t0 + 30 days);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 1_000e18);
        vm.expectRevert(abi.encodeWithSelector(LibOwnLimits.OwnLimitWhileLocked.selector, user));
        _limHost().noteOwnLimit(user, THRESHOLD, address(0));
    }

    // ─── The platform's own clock ────────────────────────────────────────

    /// The owner's step stands when the platform can't be told, its line keeps
    /// its own figure, and anyone may tell it later.
    function testAFailedNoteOnlyDelaysThePlatform() public {
        _setUntold(THRESHOLD, 5_000e18);
        _pass(10 days);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 1_000e18);
        assertEq(_reason(4_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        vm.prank(other);
        uint256 from = _limHost().noteOwnLimit(user, THRESHOLD, address(0));
        assertEq(from, vm.getBlockTimestamp() + 24 hours);
        assertEq(_limHost().noteOwnLimit(user, THRESHOLD, address(0)), from, "told again moves nothing");
        vm.warp(from);
        assertEq(_platform(THRESHOLD), 5_000e18);
    }

    /// Tightened with a failed note, the platform is on the tighter figure.
    function testATighterValueNeedsNoNote() public {
        _set(THRESHOLD, 9_000e18);
        _pass(24 hours);
        assertEq(_platform(THRESHOLD), 9_000e18);
        _setUntold(THRESHOLD, 600e18);
        assertEq(_platform(THRESHOLD), 600e18);
        // Still looser than the platform's own: it never keeps the older one.
        _set(THRESHOLD, 9_000e18);
        _pass(24 hours);
        assertEq(_platform(THRESHOLD), 9_000e18);
        _setUntold(THRESHOLD, 5_000e18);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 1_000e18);
    }

    /// The same figure, tightened away and loosened again untold, is another
    /// change: the older date doesn't stand for it.
    function testTheSameFigureAgainIsAnotherChange() public {
        _set(THRESHOLD, 5_000e18);
        _pass(24 hours);
        _set(THRESHOLD, 600e18);
        _setUntold(THRESHOLD, 5_000e18);
        _pass(24 hours);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
        assertEq(_platform(THRESHOLD), 600e18, "never told of this one: the tighter one stands");
    }

    /// A vault that states a value it never let wait gains nothing on the
    /// platform's line, and one that can't be read leaves its own values.
    function testAFaultyVaultLoosensNothingOnThePlatform() public {
        uint256[11] memory w;
        w[0] = uint256(1_000_000e18) | (uint256(7) << 128) | (1 << 192) | (1 << 193);
        w[9] = (uint256(3) << 128) | (1 << 192) | (1 << 193);
        bytes memory asked = abi.encodeWithSignature("limit(bytes)", abi.encodeCall(VaultLimit.limitOwn, (address(0))));
        vm.mockCall(address(vault), asked, abi.encode(abi.encode(w)));
        assertEq(_platform(THRESHOLD), 1_000e18);
        vm.mockCall(address(vault), asked, abi.encode(new bytes(3)));
        assertEq(_platform(THRESHOLD), 1_000e18);
        vm.mockCallRevert(address(vault), asked, "");
        assertEq(_platform(THRESHOLD), 1_000e18);
        vm.expectRevert(abi.encodeWithSelector(LibOwnLimits.OwnLimitUnread.selector, user));
        _limHost().noteOwnLimit(user, THRESHOLD, address(0));
    }

    /// A lock whose end the vault can't state ends nothing for the vault, and
    /// leaves the platform on its own figure.
    function testAnUnreadableLockLeavesThePlatformsValue() public {
        T.enable(address(diamond), user, 2 days);
        _set(THRESHOLD, 5_000e18);
        _pass(2 days + 1);
        T.lock(address(diamond), user, user);
        assertEq(_platform(THRESHOLD), 5_000e18, "in force before the lock");
        vm.mockCallRevert(
            address(vault),
            // Any question for an epoch's end.
            abi.encodePacked(
                bytes4(keccak256("limit(bytes)")), uint256(32), uint256(36), VaultLimit.limitEpochEnd.selector
            ),
            ""
        );
        assertEq(_platform(THRESHOLD), 1_000e18);
        assertEq(_vaultInForce(THRESHOLD), 5_000e18);
    }

    /// A step sent with too little gas for the platform's note stands, and the
    /// platform keeps its own figure until it is told: no amount of gas gives
    /// it an earlier date or none at all.
    function testTooLittleGasForTheNoteOnlyDelays() public {
        uint256 t0 = vm.getBlockTimestamp();
        uint256 untold;
        for (uint256 g = 150_000; g <= 900_000; g += 25_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(user);
            try vault.protect{gas: g}(abi.encodeCall(VaultOwnLimits.setOwnLimit, (THRESHOLD, 5_000e18, T.direct(user)))) {
                uint64 noted = _lim().ownLimitNotedFrom(user, THRESHOLD, address(0), 1);
                if (noted == 0) ++untold;
                else assertEq(noted, t0 + 24 hours);
                vm.warp(t0 + 24 hours);
                assertEq(_vaultInForce(THRESHOLD), 5_000e18, "the owner's step stands");
                assertEq(_platform(THRESHOLD), noted == 0 ? 1_000e18 : 5_000e18);
            } catch {}
            vm.revertToState(snap);
        }
        assertGt(untold, 0, "some step was too short of gas for the note");
    }

    /// A room the platform lowers binds at once, whatever the owner set.
    function testALoweredPlatformRoomBindsAtOnce() public {
        _set(ROOM, 200_000e18);
        mockCfg.set(_limits(50_000e18, 500_000e18, 20));
        _point(address(mockCfg));
        assertEq(_vaultInForce(ROOM), 50_000e18);
        (uint256 room,,,) = _lim().vaultWithdrawRoom(user, address(token));
        assertEq(room, 50_000e18);
    }

    // ─── Trusted addresses ───────────────────────────────────────────────

    /// The owner's own wallet, trusted, skips the threshold and nothing else.
    /// @custom:spec VLT-095 unit
    function testATrustedWalletSkipsOnlyTheThreshold() public {
        uint256 t0 = vm.getBlockTimestamp();
        _trust(user);
        vm.warp(t0 + 24 hours - 1);
        assertEq(_reason(5_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        vm.warp(t0 + 24 hours);
        assertEq(_withdraw(user, token, 5_000 ether), 0, "paid at once");
        assertEq(_platform(THRESHOLD), 1_000e18, "the platform's threshold is as it was");
        assertEq(_reason(250_000 ether, user), LibOutflowRule.REASON_VAULT_ROOM, "the vault's room binds");
        mockCfg.set(_limits(250_000e18, 100_000e18, 20));
        _point(address(mockCfg));
        assertEq(_reason(150_000 ether, user), LibOutflowRule.REASON_PLATFORM_ROOM, "and the platform's");
    }

    /// A protected account's own delay still applies to a trusted address.
    function testAProtectedAccountStillWaits() public {
        T.enable(address(diamond), user, 2 days);
        _trust(user);
        _pass(2 days);
        assertGt(_withdraw(user, token, 5_000 ether), 0, "its own delay");
    }

    /// Only the wallet or a destination in force may be named; one taken off
    /// the list and put back is trusted no more.
    /// @custom:spec VLT-095 functional
    function testADestinationTakenOffAndPutBackIsNotTrusted() public {
        address dest = makeAddr("dest");
        _trustRefused(dest, abi.encodeWithSelector(VaultOwnLimits.TrustNotPayable.selector, dest));
        T.enable(address(diamond), user, 2 days);
        T.allow(address(diamond), user, user, dest, 2 days);
        _trust(dest);
        _trustRefused(dest, abi.encodeWithSelector(VaultOwnLimits.AlreadyTrusted.selector, dest));
        _pass(2 days);
        assertEq(_reason(5_000 ether, dest), 0);
        T.removeAllowed(address(diamond), user, user, dest);
        T.allow(address(diamond), user, user, dest, 2 days);
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD);
        _trust(dest);
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD, "it waits again");
    }

    /// Protected mode off and on again brings no trusted destination back.
    function testProtectedModeOffAndOnRevivesNoDestination() public {
        address dest = makeAddr("dest");
        T.enable(address(diamond), user, 2 days);
        T.allow(address(diamond), user, user, dest, 2 days);
        _trust(dest);
        _pass(2 days);
        assertEq(_reason(5_000 ether, dest), 0);
        T.requestDisable(address(diamond), user, user);
        _pass(2 days);
        T.applySettings(address(diamond), user);
        (bool enabled,,,,) = vault.protectionCore();
        assertFalse(enabled);
        T.enable(address(diamond), user, 2 days);
        T.allow(address(diamond), user, user, dest, 2 days);
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD);
        _pass(30 days);
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD, "time alone brings nothing back");
    }

    /// An address the vault alone says is trusted is not on the platform.
    function testATrustThePlatformWasNotToldOfWaits() public {
        bytes4 sel = OutflowLimitFacet.noteOwnLimit.selector;
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(sel), "");
        _trust(user);
        vm.clearMockedCalls();
        _repriced();
        _pass(24 hours);
        (, uint64[] memory from) =
            abi.decode(vault.limit(abi.encodeCall(VaultLimit.limitTrusted, ())), (address[], uint64[]));
        assertEq(from[0], vm.getBlockTimestamp(), "it counts in the vault");
        assertEq(_reason(5_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        uint64 at = _limHost().noteOwnLimit(user, TRUST, user);
        assertEq(at, vm.getBlockTimestamp() + 24 hours);
        vm.warp(at);
        assertEq(_reason(5_000 ether, user), 0);
    }

    /// The number is kept within 1 and 10. A lowered one ends no trust, and
    /// lets none in until the vault is below it.
    /// @custom:spec VLT-098 extra
    function testALoweredNumberEndsNoTrust() public {
        address dest = makeAddr("dest");
        address third = makeAddr("third");
        T.enable(address(diamond), user, 2 days);
        T.allow(address(diamond), user, user, dest, 2 days);
        T.allow(address(diamond), user, user, third, 2 days);
        _trust(user);
        _trust(dest);
        LibOutflowLimitBounds.Param p = LibOutflowLimitBounds.Param.TrustedMost;
        vm.expectRevert(abi.encodeWithSelector(LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(p), 0, 1, 10));
        cfg.propose(p, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(LibOutflowLimitBounds.LimitOutOfBounds.selector, uint8(p), 11, 1, 10));
        cfg.propose(p, 11, 0);
        cfg.propose(p, 1, 0);
        assertEq(cfg.trustedMost(), 1, "at once");
        _pass(2 days);
        assertEq(_reason(5_000 ether, user), 0);
        assertEq(_reason(5_000 ether, dest), 0);
        _trustRefused(third, abi.encodeWithSelector(VaultOwnLimits.TooManyTrusted.selector, 1));
        cfg.propose(p, 10, 0);
        assertEq(cfg.trustedMost(), 1, "more waits");
        _pass(3 days);
        cfg.execute(p);
        _trust(third);
    }

    /// Removed at once by the owner or a signer; named again it waits again,
    /// on both sides.
    function testRemovedAndNamedAgainWaits() public {
        _trust(user);
        _pass(24 hours);
        assertEq(_reason(5_000 ether, user), 0);
        vm.prank(user);
        vault.protect(abi.encodeCall(VaultOwnLimits.removeTrusted, (user, T.direct(user))));
        assertEq(_reason(5_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        uint256 t0 = vm.getBlockTimestamp();
        _trust(user);
        assertEq(_lim().ownLimitNotedFrom(user, TRUST, user, 2), t0 + 24 hours);
        _pass(1 hours);
        assertEq(_reason(5_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        vm.prank(user);
        vault.protect(abi.encodeCall(VaultOwnLimits.removeTrusted, (user, T.direct(user))));
        _pass(30 days);
        assertEq(_reason(5_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        vm.prank(user);
        vm.expectRevert(LibVaultProtectionStorage.NotRequested.selector);
        vault.protect(abi.encodeCall(VaultOwnLimits.removeTrusted, (user, T.direct(user))));
    }

    /// As many as the platform's number and no more; one that a lock ended
    /// takes no place.
    function testTheNumberOfTrustedAddresses() public {
        T.enable(address(diamond), user, 2 days);
        address[] memory d = new address[](6);
        // Five destinations at most, and the owner's own wallet.
        d[5] = user;
        for (uint256 i; i < 5; ++i) {
            d[i] = makeAddr(string(abi.encodePacked("d", i)));
            T.allow(address(diamond), user, user, d[i], 2 days);
        }
        for (uint256 i; i < 5; ++i) _trust(d[i]);
        _trustRefused(d[5], abi.encodeWithSelector(VaultOwnLimits.TooManyTrusted.selector, 5));
        T.lock(address(diamond), user, user);
        T.requestUnlock(address(diamond), user, user);
        _pass(2 days);
        T.applySettings(address(diamond), user);
        _trust(d[5]);
        (address[] memory who, uint64[] memory from) =
            abi.decode(vault.limit(abi.encodeCall(VaultLimit.limitTrusted, ())), (address[], uint64[]));
        assertEq(who.length, 1);
        assertEq(who[0], d[5]);
        assertGt(from[0], 0);
    }

    /// A replacement ends every looser value and every trusted address, in
    /// force too; a tighter value stays.
    function testAReplacementEndsWhatLoosens() public {
        address signer = makeAddr("signer");
        address signer2 = makeAddr("signer2");
        address nominee = makeAddr("nominee");
        T.enable(address(diamond), user, 2 days);
        T.addSigner(address(diamond), user, user, signer, 2 days);
        T.addSigner(address(diamond), user, user, signer2, 2 days);
        // A replacement asks for three signers named.
        T.addSigner(address(diamond), user, user, makeAddr("signer3"), 2 days);
        _set(THRESHOLD, 5_000e18);
        _set(ROOM, 100_000e18);
        _trust(user);
        _pass(2 days);
        assertEq(_platform(THRESHOLD), 5_000e18);
        T.propose(address(diamond), user, signer, nominee);
        T.approve(address(diamond), user, signer2, nominee);
        _pass(2 days);
        T.completeReplacement(address(diamond), user);
        assertEq(_vaultInForce(THRESHOLD), 1_000e18);
        assertEq(_platform(THRESHOLD), 1_000e18);
        assertEq(_vaultInForce(ROOM), 100_000e18, "the tighter one stays");
        assertEq(_reason(5_000 ether, user), LibOutflowRule.REASON_THRESHOLD);
        assertEq(_reason(5_000 ether, nominee), LibOutflowRule.REASON_THRESHOLD);
    }

    // ─── A statement's whole row ─────────────────────────────────────────

    /// Each of the three values stricter and looser, a looser one cancelled,
    /// one outside each bound, and a room above the platform's.
    /// @custom:spec VLT-094 extra
    function testEachValueBothWaysAndItsBounds() public {
        uint256[3] memory strict = [uint256(500e18), 48 hours, 100_000e18];
        uint256[3] memory loose = [uint256(5_000e18), 12 hours, 200_000e18];
        for (uint8 k; k < 3; ++k) {
            _set(k, strict[k]);
            assertEq(_vaultInForce(k), strict[k], "stricter at once");
            _set(k, loose[k]);
            assertEq(_vaultInForce(k), strict[k], "looser waits");
            vm.prank(user);
            vault.protect(abi.encodeCall(VaultOwnLimits.cancelOwnLimit, (k, T.direct(user))));
            _pass(72 hours);
            assertEq(_vaultInForce(k), strict[k], "cancelled");
            _set(k, loose[k]);
            _pass(72 hours);
            assertEq(_vaultInForce(k), loose[k], "looser after the wait");
        }
        uint256[3] memory min = [uint256(LibOutflowBounds.MIN_THRESHOLD), LibOutflowBounds.MIN_DELAY, LibOutflowBounds.MIN_VAULT_CAP];
        uint256[3] memory max = [uint256(LibOutflowBounds.MAX_THRESHOLD), LibOutflowBounds.MAX_DELAY, 250_000e18];
        for (uint8 k; k < 3; ++k) {
            bytes4 e = VaultOwnLimits.OwnLimitOutOfBounds.selector;
            _setRefused(k, min[k] - 1, abi.encodeWithSelector(e, k, min[k] - 1, min[k], max[k]));
            _setRefused(k, max[k] + 1, abi.encodeWithSelector(e, k, max[k] + 1, min[k], max[k]));
        }
    }

    /// A withdrawal to an address before and after it is trusted, past each
    /// room, after its removal, and with the set number reached.
    /// @custom:spec VLT-095 extra
    function testATrustedAddressFromItsNamingToItsRemoval() public {
        address dest = makeAddr("dest");
        T.enable(address(diamond), user, 2 days);
        T.allow(address(diamond), user, user, dest, 2 days);
        cfg.propose(LibOutflowLimitBounds.Param.TrustedMost, 1, 0);
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD, "before");
        _trust(dest);
        _trustRefused(user, abi.encodeWithSelector(VaultOwnLimits.TooManyTrusted.selector, 1));
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD, "while it waits");
        _pass(2 days);
        assertEq(_reason(5_000 ether, dest), 0, "after");
        assertEq(_reason(250_001 ether, dest), LibOutflowRule.REASON_VAULT_ROOM);
        mockCfg.set(_limits(250_000e18, 100_000e18, 20));
        _point(address(mockCfg));
        assertEq(_reason(100_001 ether, dest), LibOutflowRule.REASON_PLATFORM_ROOM);
        vm.prank(user);
        vault.protect(abi.encodeCall(VaultOwnLimits.removeTrusted, (dest, T.direct(user))));
        assertEq(_reason(5_000 ether, dest), LibOutflowRule.REASON_THRESHOLD, "removed");
    }

    /// A lock before the wait ends drops a looser value and a trusted address
    /// for good; one after it finds nothing that waits.
    /// @custom:spec VLT-097 extra
    function testALockBeforeAndAfterTheWaitEnds() public {
        T.enable(address(diamond), user, 2 days);
        uint256 t0 = vm.getBlockTimestamp();
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 2; ++i) {
            _set(THRESHOLD, 5_000e18);
            _trust(user);
            vm.warp(i == 0 ? t0 + 1 days : t0 + 3 days);
            T.lock(address(diamond), user, user);
            _pass(5 days);
            T.requestUnlock(address(diamond), user, user);
            _pass(2 days);
            T.applySettings(address(diamond), user);
            (, bool locked,,,) = vault.protectionCore();
            assertFalse(locked);
            assertEq(_vaultInForce(THRESHOLD), i == 0 ? 1_000e18 : 5_000e18);
            assertEq(_platform(THRESHOLD), i == 0 ? 1_000e18 : 5_000e18);
            assertEq(_reason(20_000 ether, user), i == 0 ? LibOutflowRule.REASON_THRESHOLD : 0);
            vm.revertToState(snap);
        }
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The owner's step with a platform that can't be told.
    function _setUntold(uint8 kind, uint256 value) internal {
        bytes4 sel = OutflowLimitFacet.noteOwnLimit.selector;
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(sel), "");
        _set(kind, value);
        // The later call of the same test is a real one.
        vm.clearMockedCalls();
        _repriced();
    }

    function _repriced() internal {
        _price(address(token), IPriceGuard.PriceStatus.Priced);
        _price(address(bare), IPriceGuard.PriceStatus.Unavailable);
    }
}
