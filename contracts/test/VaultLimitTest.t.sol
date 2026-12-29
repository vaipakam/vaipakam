// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowLimitBase} from "./helpers/OutflowLimitBase.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VaultBeacon} from "../src/VaultBeacon.sol";
import {PauseRecord} from "../src/governance/PauseRecord.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MockLimitSettings} from "./mocks/MockLimitSettings.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {LibVaultLimitStorage} from "../src/vault/LibVaultLimitStorage.sol";
import {VaultLimit} from "../src/vault/VaultLimit.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {IPauseRecord} from "../src/interfaces/IPauseRecord.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IOutflowLimitConfig} from "../src/interfaces/IOutflowLimitConfig.sol";
import {LibOutflowRule} from "../src/libraries/LibOutflowRule.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/**
 * @title  VaultLimitTest
 * @notice #4230 — the vault's own line of the withdrawal limit. Each test
 *         that calls the vault as the Diamond stands for a platform that asks
 *         for a payment its own line would not have let go: the vault decides
 *         on its own record alone.
 */
contract VaultLimitTest is OutflowLimitBase {
    VaipakamVaultImplementation vault;

    function setUp() public override {
        super.setUp();
        _deposit(user, token, 20_000 ether);
        vault = P.vaultOf(address(diamond), user);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    /// @dev The Diamond asks the vault for a payment, past its own limit.
    function _force(VaultOutflowTypes.OutflowClass c, address asset, uint256 amount, address to, uint256 id) internal {
        VaultOutflowTypes.Outflow memory o;
        o.class_ = c;
        o.kind = VaultOutflowTypes.AssetKind.ERC20;
        o.asset = asset;
        o.amount = amount;
        o.to = to;
        o.ref = id;
        vm.prank(address(diamond));
        vault.transferOut(o);
    }

    function _force(uint256 amount, uint256 id) internal {
        _force(VaultOutflowTypes.OutflowClass.Owner, address(token), amount, user, id);
    }

    function _read(bytes memory data) internal returns (bytes memory) {
        return vault.limit(data);
    }

    function _vaultRow(uint256 id) internal returns (LibVaultLimitStorage.Row memory r, uint256 readyAt, bool waiting) {
        return abi.decode(
            _read(abi.encodeCall(VaultLimit.limitRow, (id))), (LibVaultLimitStorage.Row, uint256, bool)
        );
    }

    function _window() internal returns (uint256 total, uint256 reserved, uint256 waiting) {
        (total, reserved, waiting,) =
            abi.decode(_read(abi.encodeCall(VaultLimit.limitWindow, ())), (uint256, uint256, uint256, uint256));
    }

    function _settings() internal view returns (MockLimitSettings) {
        return MockLimitSettings(VaultLimit(vault.LIMIT()).SETTINGS());
    }

    function _pauses() internal view returns (address) {
        return VaultLimit(vault.LIMIT()).PAUSES();
    }

    // ─── The payment ─────────────────────────────────────────────────────

    /// A payment over the threshold that names no waiting withdrawal is
    /// refused by the vault; within it, it is paid and counted there.
    /// @custom:spec VLT-730 unit
    function testThePaymentIsDecidedByTheVault() public {
        vm.expectRevert(
            abi.encodeWithSelector(VaultLimit.LimitMustWait.selector, LibOutflowRule.REASON_THRESHOLD, 5_000e18)
        );
        _force(5_000 ether, 0);

        assertEq(_withdraw(user, token, 600 ether), 0, "paid at once");
        (uint256 total,,) = _window();
        assertEq(total, 600, "counted in the vault");
        vm.expectRevert(
            abi.encodeWithSelector(VaultLimit.LimitMustWait.selector, LibOutflowRule.REASON_THRESHOLD, 500e18)
        );
        _force(500 ether, 0);
    }

    /// The vault names the payment that a waiting withdrawal allows: its time,
    /// asset, recipient and amount.
    /// @custom:spec VLT-730 functional
    function testAWaitingWithdrawalIsPaidOnlyAsItWasAsked() public {
        uint256 id = _withdraw(user, token, 5_000 ether);
        (, uint256 readyAt, bool waiting) = _vaultRow(id);
        assertTrue(waiting, "waits in the vault too");
        assertEq(readyAt, vm.getBlockTimestamp() + 24 hours);

        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitRowNotDue.selector, id, readyAt));
        _force(5_000 ether, id);
        vm.warp(readyAt);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitRowNotWaiting.selector, id + 7));
        _force(5_000 ether, id + 7);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitRowDiffers.selector, id));
        _force(5_000 ether + 1, id);

        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 5_000 ether);
        (uint256 total, uint256 reserved, uint256 open) = _window();
        assertEq(total, 5_000);
        assertEq(reserved, 0);
        assertEq(open, 0);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitRowNotWaiting.selector, id));
        _force(1 ether, id);
    }

    /// Another asset, or another listed recipient, is not the withdrawal that
    /// waits.
    function testAnotherAssetOrRecipientIsRefused() public {
        address listed = makeAddr("listed");
        P.enable(address(diamond), user, 2 days);
        P.allow(address(diamond), user, user, listed, 2 days);
        _deposit(user, bare, 100 ether);
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitRowDiffers.selector, id));
        _force(VaultOutflowTypes.OutflowClass.Owner, address(bare), 1 ether, user, id);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitRowDiffers.selector, id));
        _force(VaultOutflowTypes.OutflowClass.OwnerAllowlisted, address(token), 1 ether, listed, id);
    }

    /// The vault reads its own price: whatever the platform was told, one that
    /// isn't vouched for lets nothing go.
    function testTheVaultReadsThePriceItself() public {
        _price(address(token), IPriceGuard.PriceStatus.Divergent);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitMustWait.selector, LibOutflowRule.REASON_PRICE, 0));
        _force(1 ether, 0);
    }

    // ─── Either line holds ───────────────────────────────────────────────

    /// The withdrawal waits where only the vault's line holds it, and the
    /// payout says why.
    function testAWithdrawalOnlyTheVaultHoldsIsQueued() public {
        _tightVault(_limits(100e18, 500_000e18, 20));
        (uint8 r,, uint64 delay) = _lim().wouldWait(user, K20, address(token), 500 ether, user);
        assertEq(r, LibOutflowRule.REASON_VAULT_ROOM);
        assertEq(delay, 24 hours);
        assertEq(_lim().payableNow(user, address(token), 5_000 ether), 100 ether, "the tighter of the two");
        uint256 id = _withdraw(user, token, 500 ether);
        assertGt(id, 0, "queued, not refused");
        assertEq(_row(id).limitReason, LibOutflowRule.REASON_VAULT_ROOM);
        assertEq(_row(id).releaseAt, vm.getBlockTimestamp() + 24 hours);
    }

    /// A release pays the smaller part, and both records shrink by it.
    function testAPartIsTheSmallerOfTheTwoAndBothShrink() public {
        uint256 id = _withdraw(user, token, 5_000 ether);
        _tightVault(_limits(2_000e18, 500_000e18, 20));
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 2_000 ether, "the vault's room");
        (LibVaultLimitStorage.Row memory r,, bool waiting) = _vaultRow(id);
        assertTrue(waiting);
        assertEq(r.amount, 3_000 ether);
        assertEq(_row(id).amount, 3_000 ether);
        (uint256 total, uint256 reserved,) = _window();
        (uint256 pTotal, uint256 pReserved,,) = _lim().withdrawWindow(user);
        assertEq(total, 2_000);
        assertEq(total, pTotal);
        assertEq(reserved, 3_000);
        assertEq(reserved, pReserved);
    }

    // ─── Ended at the vault ──────────────────────────────────────────────

    /// The owner ends a waiting withdrawal at the vault itself, also in a
    /// pause; the vault's record wins and the platform's next release ends
    /// its own.
    function testARowEndedAtTheVaultIsEndedOnThePlatform() public {
        uint256 id = _withdraw(user, token, 5_000 ether);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitNotOwnerOrSigner.selector, other));
        vault.limit(abi.encodeCall(VaultLimit.limitEnd, (id)));

        AdminFacet(address(diamond)).pause();
        vm.prank(user);
        vault.limit(abi.encodeCall(VaultLimit.limitEnd, (id)));
        AdminFacet(address(diamond)).unpause();
        assertTrue(_pay().payoutReleaseCancels(id), "the platform reads it");
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        uint256 w0 = token.balanceOf(user);
        assertEq(_pay().releasePayout(id), 0);
        assertEq(token.balanceOf(user), w0, "nothing paid");
        assertEq(_row(id).state, LibProtectedAccount.ROW_CANCELLED);
        assertEq(_withdraw(user, token, 1_000 ether), 0, "free again");
    }

    /// A signer ends one there too; a cancel on the platform ends the vault's.
    function testASignerEndsOneAndAPlatformCancelEndsBoth() public {
        address signer = makeAddr("signer");
        P.enable(address(diamond), user, 2 days);
        P.addSigner(address(diamond), user, user, signer, 2 days);
        uint256 a = _withdraw(user, token, 5_000 ether);
        uint256 b = _withdraw(user, token, 1_000 ether);
        vm.prank(signer);
        vault.limit(abi.encodeCall(VaultLimit.limitEnd, (a)));
        vm.prank(user);
        _pay().cancelPayout(b);
        (, uint256 reserved, uint256 open) = _window();
        assertEq(open, 0);
        assertEq(reserved, 0);
    }

    /// A lock ends every waiting withdrawal in the vault at once.
    function testALockEndsWhatWaitsInTheVault() public {
        P.enable(address(diamond), user, 2 days);
        uint256 id = _withdraw(user, token, 5_000 ether);
        P.lock(address(diamond), user, user);
        (,, bool waiting) = _vaultRow(id);
        assertFalse(waiting);
        (, uint256 reserved, uint256 open) = _window();
        assertEq(open, 0);
        assertEq(reserved, 0);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        // The vault's destination rule refuses a locked vault's owner first; the
        // limit's own lock check stands behind it.
        vm.expectRevert(
            abi.encodeWithSelector(
                VaipakamVaultImplementation.OutflowDestinationRefused.selector, VaultOutflowTypes.OutflowClass.Owner, user
            )
        );
        _force(1 ether, id);
    }

    // ─── The escape ──────────────────────────────────────────────────────

    /// An escape is paid whatever its size once the pause is on record, and
    /// counted.
    function testAnEscapeOnRecordIsPaidAndCounted() public {
        AdminFacet(address(diamond)).pause();
        (uint64 seen,,,) = IPauseRecord(_pauses()).recorded();
        assertGt(seen, 0, "the platform told the record");
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        uint256 w0 = token.balanceOf(user);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10_000 ether, user);
        assertEq(token.balanceOf(user) - w0, 10_000 ether);
        (uint256 total,,) = _window();
        assertEq(total, 10_000);
    }

    /// Where the pause isn't on record long enough, the vault's ordinary line
    /// holds, whatever the platform says.
    function testAnEscapeNotOnRecordMeetsTheOrdinaryLine() public {
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        vm.mockCall(_pauses(), abi.encodeCall(IPauseRecord.pausedFor, ()), abi.encode(uint256(6 days)));
        vm.startPrank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 0.5 ether, user);
        vm.expectRevert(
            abi.encodeWithSelector(VaultLimit.LimitMustWait.selector, LibOutflowRule.REASON_THRESHOLD, 10_000e18)
        );
        _pay().escapeWithdraw(K20, address(token), 0, 10_000 ether, user);
        vm.stopPrank();
        assertGt(_withdraw(user, token, 10_000 ether), 0, "the ordinary withdrawal waits");
    }

    /// An open escape skips the limit alone: a protected account's payment that
    /// names no waiting withdrawal is refused, and one that waits keeps its
    /// own delay.
    function testAnEscapeNeverSkipsTheAccountsOwnDelay() public {
        P.enable(address(diamond), user, 5 days);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        // Without a row of its own, the vault pays only the recovery address
        // in force, whatever the Diamond asks.
        vm.expectRevert(VaultLimit.LimitDelayApplies.selector);
        _force(1 ether, 0);
        // And so does the platform (VLT-091).
        address recovery = vm.addr(P.recoveryKey(user));
        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(LibProtectedAccount.RecoveryAddressDiffers.selector, user, recovery)
        );
        _depo().withdrawFromVault(user, K20, address(token), 0, 5_000 ether, user, 5_000 ether);
        vm.prank(user);
        assertEq(_depo().withdrawFromVault(user, K20, address(token), 0, 5_000 ether, recovery, 5_000 ether), 0, "paid at once");
        assertEq(token.balanceOf(recovery), 5_000 ether);
    }

    /// Pausing again during a pause starts nothing anew.
    function testPausingAgainKeepsTheRecordedTime() public {
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 3 days);
        AdminFacet(address(diamond)).pause();
        assertEq(IPauseRecord(_pauses()).pausedFor(), 3 days);
    }

    /// Each manual pause has its own number: pausing again during one, or a
    /// manual pause within an automatic window, starts exactly one, and a
    /// pause right after an unpause in the same block is another.
    function testEachManualPauseIsNumberedOnce() public {
        AdminFacet a = AdminFacet(address(diamond));
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.WATCHER_ROLE, address(this));
        a.autoPause("watch");
        (uint256 opensAt, uint64 number) = _pay().escapePause();
        assertEq(opensAt, 0, "an automatic window opens no escape");
        vm.warp(vm.getBlockTimestamp() + 10 minutes);
        a.pause();
        (opensAt, number) = _pay().escapePause();
        assertGt(opensAt, 0);
        assertEq(IPauseRecord(_pauses()).pausedFor(), 0, "timed from the manual pause");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        a.pause();
        (uint256 again, uint64 same) = _pay().escapePause();
        assertEq(again, opensAt);
        assertEq(same, number);
        assertEq(IPauseRecord(_pauses()).pausedFor(), 1 days);
        a.unpause();
        a.pause();
        (, uint64 next) = _pay().escapePause();
        assertEq(next, number + 1);
        assertEq(IPauseRecord(_pauses()).pausedFor(), 0, "another pause");
    }

    /// The two lines open the escape at the same time for the shortest period
    /// and the longest automatic window that may come before it.
    function testTheRecordedEscapeFollowsThePlatformsBounds() public view {
        assertEq(
            VaultLimit(vault.LIMIT()).ESCAPE_ON_RECORD(),
            uint256(LibPausable.MIN_ESCAPE_GRACE) - uint256(LibVaipakam.MAX_AUTO_PAUSE_SECONDS)
        );
    }

    /// A payment called a recovery is counted like any other while the vault's
    /// own record does not say the account is recovered.
    function testARecoveryPaymentOfAnAccountNotRecoveredIsCounted() public {
        P.enable(address(diamond), user, 2 days);
        P.requestRecovery(address(diamond), user, user, P.recoveryKey(user));
        vm.warp(vm.getBlockTimestamp() + 30 days);
        P.apply_(address(diamond), user);
        address named = P.namedRecovery(vault);
        assertTrue(named != address(0), "in force");
        vm.expectRevert(
            abi.encodeWithSelector(VaultLimit.LimitMustWait.selector, LibOutflowRule.REASON_THRESHOLD, 5_000e18)
        );
        _force(VaultOutflowTypes.OutflowClass.Recovery, address(token), 5_000 ether, named, 0);
    }

    // ─── A change of the vault's code ────────────────────────────────────

    /// @dev Vault code as this vault's, its limit part counting by `pauses`.
    function _codeCountingBy(address pauses) internal returns (address) {
        VaultOutflowTypes.VaultEndpoints memory e = LibTestVaultBeacon.endpointsOf(address(diamond));
        e.limit = ArtifactDeploy.deploy(type(VaultLimit).name, abi.encode(e.priceGuard, address(_settings()), pauses));
        return ArtifactDeploy.deploy(
            type(VaipakamVaultImplementation).name,
            abi.encode(vault.POSITION_NFT(), e, LibTestVaultEndpoints.codeSet())
        );
    }

    /// New vault code counts by the record the present code counts by, so the
    /// dates of a withdrawal that waits keep their meaning.
    /// @custom:spec VLT-704 unit
    function testNewCodeKeepsThePauseRecord() public {
        VaultBeacon beacon = VaultBeacon(VaultFactoryFacet(address(diamond)).getVaultBeacon());
        address kept = _pauses();
        address fresh = ArtifactDeploy.deploy(type(PauseRecord).name, abi.encode(address(diamond)));
        address other_ = _codeCountingBy(fresh);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.PauseRecordChanged.selector, other_, kept, fresh));
        beacon.registerVersion(other_);
        address none = ArtifactDeploy.deploy(
            type(VaipakamVaultImplementation).name,
            abi.encode(vault.POSITION_NFT(), LibTestVaultEndpoints.treasuryOnly(), LibTestVaultEndpoints.codeSet())
        );
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.PauseRecordChanged.selector, none, kept, address(0)));
        beacon.registerVersion(none);
        assertEq(beacon.registerVersion(_codeCountingBy(kept)), 2, "the same record");
    }

    /// A record that shows less than it did when the withdrawal was asked adds
    /// nothing, and the withdrawal is still paid on its last date.
    /// @custom:spec VLT-704 functional
    function testARecordThatShowsLessHoldsNoWithdrawal() public {
        vm.mockCall(_pauses(), abi.encodeCall(IPauseRecord.pausedTotal, ()), abi.encode(uint256(30 days)));
        uint256 id = _withdraw(user, token, 5_000 ether);
        (LibVaultLimitStorage.Row memory r, uint256 readyAt,) = _vaultRow(id);
        assertEq(r.pausedTotal, 30 days);
        vm.mockCall(_pauses(), abi.encodeCall(IPauseRecord.pausedTotal, ()), abi.encode(uint256(0)));
        vm.warp(readyAt + r.lastWait);
        uint256 w0 = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - w0, 5_000 ether, "paid");
    }

    // ─── Who may ask ─────────────────────────────────────────────────────

    function testOnlyThePlatformAsksAndPays() public {
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitNotDiamond.selector, user));
        vault.limit(abi.encodeCall(VaultLimit.limitAsk, (9, true, address(token), 0, 1 ether, user)));
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(VaultLimit.LimitNotDiamond.selector, user));
        vault.limit(abi.encodeCall(VaultLimit.limitPay, (0, false, true, address(token), 0, 1 ether, user)));
        VaultLimit code = VaultLimit(vault.LIMIT());
        vm.expectRevert(VaultLimit.LimitNotDelegateCall.selector);
        code.limitEnd(1);
        assertEq(code.WITHDRAWAL_LIMIT_RULE(), 1);
    }

    /// @dev The vault's line on tighter figures than the platform's.
    function _tightVault(IOutflowLimitConfig.Limits memory l) internal {
        mockCfg.set(l);
        _settings().set(address(mockCfg));
    }
}
