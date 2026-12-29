// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibReadyBalance} from "../src/libraries/LibReadyBalance.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {OwnRecordProbeFacet} from "./mocks/OwnRecordProbeFacet.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";

/**
 * @title ReadyBalanceTest
 * @notice #3344 — a protected account's Ready balance: the instant
 *         wallet deposit, the delayed top-up and its cancel, the instant
 *         release, the spend host, the withdraw bound, the lock voiding it,
 *         and the optional idle expiry.
 */
contract ReadyBalanceTest is Test {
    VaipakamDiamond diamond;
    HelperTest helperTest;
    ERC20Mock token;

    address user = makeAddr("user");
    address plain = makeAddr("plain");
    address thief = makeAddr("thief");

    uint32 constant DELAY = 2 days;
    uint8 constant K20 = uint8(LibVaipakam.AssetType.ERC20);

    function setUp() public {
        helperTest = new HelperTest();
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](11);
        cuts[0] = _cut(type(VaultFactoryFacet).name, helperTest.getVaultFactoryFacetSelectorsExtended());
        cuts[1] = _cut(type(AdminFacet).name, helperTest.getAdminFacetSelectors());
        cuts[2] = _cut(type(ProfileFacet).name, helperTest.getProfileFacetSelectors());
        cuts[3] = _cut(type(AccessControlFacet).name, helperTest.getAccessControlFacetSelectors());
        cuts[4] = _cut(type(VaipakamNFTFacet).name, helperTest.getVaipakamNFTFacetSelectors());
        cuts[5] = _cut(type(ProtectedAccountFacet).name, helperTest.getProtectedAccountFacetSelectors());
        cuts[6] = _cut(type(VaultPayoutFacet).name, helperTest.getVaultPayoutFacetSelectors());
        cuts[7] = _cut(type(VaultDepositoryFacet).name, helperTest.getVaultDepositoryFacetSelectors());
        cuts[8] = _cut(type(ReadyBalanceFacet).name, helperTest.getReadyBalanceFacetSelectors());
        cuts[9] = _cut(
            type(OwnRecordProbeFacet).name,
            OwnRecordProbeFacet(ArtifactDeploy.deploy(type(OwnRecordProbeFacet).name)).selectors()
        );
        cuts[10] = _cut(type(MulticallFacet).name, helperTest.getMulticallFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestPositionNFT.install(address(diamond), address(this));
        ProfileFacet(address(diamond)).setSanctionsOracle(address(new MockSanctionsList()));

        token = new ERC20Mock("Token", "TKN", 18);
        address[2] memory who = [user, plain];
        for (uint256 i; i < 2; ++i) {
            token.mint(who[i], 1_000 ether);
            vm.prank(who[i]);
            token.approve(address(diamond), type(uint256).max);
        }
    }

    function _cut(string memory name, bytes4[] memory sels) internal returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
    }

    function _r() internal view returns (ReadyBalanceFacet) {
        return ReadyBalanceFacet(address(diamond));
    }

    function _depo() internal view returns (VaultDepositoryFacet) {
        return VaultDepositoryFacet(address(diamond));
    }

    /// @dev `who` deposits `amount` into its vault (Protected balance).
    function _deposit(address who, uint256 amount) internal {
        LibTestSettingsVersion.deposit(address(diamond), who, K20, address(token), 0, amount);
    }

    function _enable() internal {
        P.enable(address(diamond), user, DELAY);
    }

    /// @dev The spend host, called as the Diamond (its only caller).
    function _spend(address who, uint256 amount) internal {
        vm.prank(address(diamond));
        _r().spendReady(who, address(token), amount);
    }

    function _spendable(address who) internal view returns (uint256) {
        return _r().readySpendable(who, address(token));
    }

    // ─── Accounts not in protected mode ──────────────────────────────────

    function test_NotProtected_AllFreeIsSpendable_AndSpendIsANoOp() public {
        _deposit(plain, 100 ether);
        assertEq(_spendable(plain), 100 ether);
        _spend(plain, 100 ether); // no Ready rule applies: no revert
        vm.prank(plain);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedModeOff.selector, plain));
        _r().depositToReady(address(token), 1 ether);
    }

    function test_SpendHost_OnlyTheDiamond() public {
        vm.prank(thief);
        vm.expectRevert(LibReadyBalance.ReadyHostInternalOnly.selector);
        _r().spendReady(user, address(token), 1);
    }

    // ─── Protected: the Protected balance is not spendable at once ───────

    function test_Protected_VaultBalanceIsNotSpendableWithoutReady() public {
        _deposit(user, 100 ether);
        _enable();
        assertEq(_spendable(user), 0);
        vm.expectRevert(
            abi.encodeWithSelector(LibReadyBalance.ReadyBalanceShort.selector, user, address(token), 0, 1 ether)
        );
        _spend(user, 1 ether);
    }

    function test_WalletToReady_IsInstant_AndSpendDrawsIt() public {
        _enable();
        vm.prank(user);
        _r().depositToReady(address(token), 40 ether);
        assertEq(_spendable(user), 40 ether);
        assertEq(token.balanceOf(address(P.vaultOf(address(diamond), user))), 40 ether);

        _spend(user, 15 ether);
        assertEq(_spendable(user), 25 ether);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyBalanceShort.selector, user, address(token), 25 ether, 26 ether
            )
        );
        _spend(user, 26 ether);
    }

    function test_ReadyNeverPaysAWallet_WithdrawExcludesIt() public {
        _deposit(user, 100 ether);
        _enable();
        vm.prank(user);
        _r().depositToReady(address(token), 30 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 100 ether);

        // Released back to Protected, it is withdrawable (through the delay).
        vm.prank(user);
        _r().releaseReady(user, address(token), 10 ether);
        assertEq(_spendable(user), 20 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 110 ether);
    }

    // ─── Protected → Ready waits the delay ───────────────────────────────

    function test_TopUp_CountsOnlyAfterTheDelay() public {
        _deposit(user, 100 ether);
        _enable();
        vm.prank(user);
        _r().requestReadyTopUp(address(token), 60 ether);
        assertEq(_spendable(user), 0);
        ReadyBalanceFacet.ReadyView memory v = _r().getReadyBalance(user, address(token));
        assertEq(v.pending, 60 ether);
        assertEq(v.pendingAt, block.timestamp + DELAY);

        vm.warp(vm.getBlockTimestamp() + DELAY);
        assertEq(_spendable(user), 60 ether);
        _spend(user, 60 ether);
        assertEq(_spendable(user), 0);
    }

    function test_TopUp_BoundedByFreeLessReady() public {
        _deposit(user, 100 ether);
        _enable();
        vm.prank(user);
        _r().depositToReady(address(token), 20 ether);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(ReadyBalanceFacet.ReadyExceedsFree.selector, 101 ether, 100 ether));
        _r().requestReadyTopUp(address(token), 101 ether);
    }

    function test_TopUp_CancelledByTheOwner_NotByAStranger() public {
        _deposit(user, 100 ether);
        _enable();
        vm.prank(user);
        _r().requestReadyTopUp(address(token), 60 ether);

        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(ReadyBalanceFacet.ReadyNotOwnerOrSigner.selector, user, thief));
        _r().cancelReadyTopUp(user, address(token));

        vm.prank(user);
        _r().cancelReadyTopUp(user, address(token));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        assertEq(_spendable(user), 0);
    }

    // ─── Lock voids Ready ────────────────────────────────────────────────

    function test_Lock_VoidsReadyAndThePendingTopUp_ForGood() public {
        _deposit(user, 100 ether);
        _enable();
        vm.startPrank(user);
        _r().depositToReady(address(token), 30 ether);
        _r().requestReadyTopUp(address(token), 20 ether);
        vm.stopPrank();

        P.lock(address(diamond), user, user);
        assertEq(_spendable(user), 0);
        assertEq(uint8(_r().getReadyBalance(user, address(token)).status), uint8(LibReadyBalance.Status.Locked));

        P.requestUnlock(address(diamond), user, user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1);
        P.applySettings(address(diamond), user);
        assertEq(_spendable(user), 0, "neither Ready nor the pending top-up survives the lock");
    }

    // ─── Idle expiry ─────────────────────────────────────────────────────

    function test_IdleExpiry_ReadyStopsCountingAtTheDeadline() public {
        _enable();
        vm.startPrank(user);
        _r().setReadyIdlePeriod(1 days);
        _r().depositToReady(address(token), 30 ether);
        vm.stopPrank();
        assertEq(_r().getReadyBalance(user, address(token)).readyUntil, block.timestamp + 1 days);

        vm.warp(vm.getBlockTimestamp() + 1 days - 1);
        assertEq(_spendable(user), 30 ether);
        // From the stated second on it no longer counts, read or spent.
        vm.warp(vm.getBlockTimestamp() + 1);
        assertEq(_spendable(user), 0);
        _expectShort(0, 1);
        _spend(user, 1);
        assertEq(uint8(_r().getReadyBalance(user, address(token)).status), uint8(LibReadyBalance.Status.Expired));
        // Expired Ready is Protected balance again: withdrawable (delayed).
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 30 ether);
    }

    function test_IdleExpiry_ExtendKeepsItCounting() public {
        _enable();
        vm.startPrank(user);
        _r().setReadyIdlePeriod(1 days);
        _r().depositToReady(address(token), 30 ether);
        _r().extendReadyUntil(address(token), uint64(block.timestamp + 10 days));
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + 10 days - 1);
        assertEq(_spendable(user), 30 ether);
        vm.warp(vm.getBlockTimestamp() + 1);
        assertEq(_spendable(user), 0);

        uint256 nowTs = vm.getBlockTimestamp();
        vm.startPrank(user);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibReadyBalance.ReadyUntilOutOfRange.selector, nowTs + 31 days, nowTs, nowTs + 30 days
            )
        );
        _r().extendReadyUntil(address(token), uint64(nowTs + 31 days));
        vm.expectRevert(abi.encodeWithSelector(ReadyBalanceFacet.ReadyNothingCounts.selector, address(token)));
        _r().extendReadyUntil(address(token), uint64(nowTs + 1 days));
        vm.stopPrank();
    }

    function test_IdlePeriod_ShorteningInstant_LengtheningWaitsTheDelay() public {
        _enable();
        vm.startPrank(user);
        _r().setReadyIdlePeriod(10 days);
        _r().setReadyIdlePeriod(3 days); // shorter: at once
        (uint32 idle,,,) = _r().getReadySettings(user);
        assertEq(idle, 3 days);

        _r().setReadyIdlePeriod(0); // off is a lengthening: waits
        vm.stopPrank();
        (uint32 idle2, uint32 pend, uint64 at, bool set) = _r().getReadySettings(user);
        assertEq(idle2, 3 days);
        assertEq(pend, 0);
        assertTrue(set);
        assertEq(at, block.timestamp + DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        (uint32 idle3,,,) = _r().getReadySettings(user);
        assertEq(idle3, 0);

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibReadyBalance.ReadyIdleOutOfRange.selector, 31 days, 1 days, 30 days));
        _r().setReadyIdlePeriod(31 days);
    }

    function test_ReleaseByAStrangerRefused() public {
        _enable();
        vm.prank(user);
        _r().depositToReady(address(token), 30 ether);
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(ReadyBalanceFacet.ReadyNotOwnerOrSigner.selector, user, thief));
        _r().releaseReady(user, address(token), 1 ether);
    }

    // ─── What has lapsed stays gone ──────────────────────────────────────

    event ReadyMoved(
        address indexed account, address indexed asset, ReadyBalanceFacet.Direction direction, uint256 amount, uint64 at
    );
    event ReadyIdlePeriodChangeCancelled(address indexed account, uint32 idle, address by, uint64 at);
    event ReadyIdlePeriodSet(address indexed account, uint32 idle, uint64 at);
    event ReadyTopUpCancelled(
        address indexed account, address indexed asset, uint256 amount, address by, uint64 at
    );

    function _p() internal view returns (OwnRecordProbeFacet) {
        return OwnRecordProbeFacet(address(diamond));
    }

    function _skip(uint256 t) internal {
        vm.warp(vm.getBlockTimestamp() + t);
    }

    function _idle(uint32 idle) internal {
        vm.prank(user);
        _r().setReadyIdlePeriod(idle);
    }

    function _toReady(uint256 amount) internal {
        vm.prank(user);
        _r().depositToReady(address(token), amount);
    }

    function _ask(uint256 amount) internal {
        vm.prank(user);
        _r().requestReadyTopUp(address(token), amount);
    }

    function _status() internal view returns (LibReadyBalance.Status) {
        return _r().getReadyBalance(user, address(token)).status;
    }

    function _expectShort(uint256 has, uint256 wants) internal {
        vm.expectRevert(
            abi.encodeWithSelector(LibReadyBalance.ReadyBalanceShort.selector, user, address(token), has, wants)
        );
    }

    /// The period is taken away after the amount lapsed under it: the amount
    /// stays Protected, in the read and in a spend.
    function test_Lapsed_StaysGoneWhenThePeriodIsRemoved() public {
        _enable();
        _idle(7 days);
        _toReady(40 ether);
        _skip(8 days);
        _idle(0);
        _skip(DELAY);
        assertEq(_spendable(user), 0, "read");
        assertEq(uint8(_status()), uint8(LibReadyBalance.Status.Expired));
        _expectShort(0, 1 ether);
        _spend(user, 1 ether);

        // Also after the change is stored by an unrelated step.
        _idle(20 days);
        assertEq(_spendable(user), 0, "after a step");
        _toReady(5 ether);
        assertEq(_spendable(user), 5 ether, "only the new money");
    }

    /// Two changes after each other, the first never stored by a step.
    function test_Lapsed_StaysGoneAcrossTwoChanges() public {
        _enable();
        _idle(3 days);
        _toReady(40 ether);
        _skip(4 days);
        _idle(10 days);
        _skip(DELAY + 1 days); // counts, with no step
        assertEq(_spendable(user), 0);
        _idle(0);
        _skip(DELAY);
        assertEq(_spendable(user), 0);
        _expectShort(0, 1);
        _spend(user, 1);
    }

    /// An amount that still counted when the longer period began goes on.
    function test_NotLapsed_GoesOnUnderALongerPeriod() public {
        _enable();
        _idle(3 days);
        _toReady(40 ether);
        _idle(10 days); // counts after two days
        _skip(9 days);
        assertEq(_spendable(user), 40 ether);
        _skip(1 days - 1);
        assertEq(_spendable(user), 40 ether);
        _skip(1);
        assertEq(_spendable(user), 0);
    }

    function test_Lapsed_ReleaseSucceedsAndRecordsTheEndOnce() public {
        _enable();
        _idle(1 days);
        _toReady(30 ether);
        _skip(2 days);
        vm.expectEmit(address(diamond));
        emit ReadyMoved(
            user, address(token), ReadyBalanceFacet.Direction.ReadyToProtected, 30 ether, uint64(block.timestamp - 1 days)
        );
        vm.prank(user);
        _r().releaseReady(user, address(token), type(uint256).max);
        assertEq(_r().getReadyBalance(user, address(token)).stored, 0);

        vm.prank(user);
        vm.expectRevert(ReadyBalanceFacet.ReadyAmountZero.selector);
        _r().releaseReady(user, address(token), type(uint256).max);
    }

    // ─── A waiting change of the period can be cancelled ─────────────────

    function test_IdleChange_ASignerCancelsIt_AlsoWhilePaused() public {
        address signer = makeAddr("signer");
        _enable();
        P.addSigner(address(diamond), user, user, signer, DELAY);
        _idle(3 days);

        vm.prank(signer);
        vm.expectRevert(ReadyBalanceFacet.ReadyNoPendingIdleChange.selector);
        _r().cancelReadyIdleChange(user);

        _idle(0);
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(ReadyBalanceFacet.ReadyNotOwnerOrSigner.selector, user, thief));
        _r().cancelReadyIdleChange(user);

        AdminFacet(address(diamond)).pause();
        vm.expectEmit(address(diamond));
        emit ReadyIdlePeriodChangeCancelled(user, 0, signer, uint64(block.timestamp));
        vm.prank(signer);
        _r().cancelReadyIdleChange(user);
        _skip(DELAY + 1);
        (uint32 idle,,, bool waits) = _r().getReadySettings(user);
        assertEq(idle, 3 days);
        assertFalse(waits);
    }

    function test_IdleChange_CannotBeCancelledOnceItCounts() public {
        _enable();
        _idle(3 days);
        _idle(10 days);
        _skip(DELAY);
        vm.prank(user);
        vm.expectRevert(ReadyBalanceFacet.ReadyNoPendingIdleChange.selector);
        _r().cancelReadyIdleChange(user);
    }

    function test_IdleChange_ReplacedByANewOne_RecordsTheEnd() public {
        _enable();
        _idle(3 days);
        _idle(10 days);
        vm.expectEmit(address(diamond));
        emit ReadyIdlePeriodChangeCancelled(user, 10 days, user, uint64(block.timestamp));
        _idle(20 days);
        vm.expectEmit(address(diamond));
        emit ReadyIdlePeriodChangeCancelled(user, 20 days, user, uint64(block.timestamp));
        _idle(2 days);
    }

    // ─── A move that comes to count starts the period again ──────────────

    /// 40 untouched since day 0 and 60 that come to count on day 6 are one
    /// amount until day 13, with or without a step in between.
    function test_Ripening_RestartsThePeriodForTheOlderPart() public {
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            _deposit(user, 60 ether);
            _enable();
            _idle(7 days);
            _toReady(40 ether);
            _skip(4 days);
            _ask(60 ether); // counts on day 6
            if (i == 1) {
                _skip(2 days + 12 hours);
                vm.prank(user);
                _r().releaseReady(user, address(token), 1);
                _p().probeArrival(user, address(token), 0);
                _skip(1 days + 12 hours);
            } else {
                _skip(4 days);
            }
            uint256 all = i == 1 ? 100 ether - 1 : 100 ether;
            assertEq(_spendable(user), all, "day 8");
            _skip(5 days - 1);
            assertEq(_spendable(user), all, "before day 13");
            _skip(1);
            assertEq(_spendable(user), 0, "day 13");
            vm.revertToState(snap);
        }
    }

    /// The older part had lapsed when the move came to count: only the move.
    function test_Ripening_DoesNotReviveALapsedPart() public {
        _deposit(user, 60 ether);
        _enable();
        _idle(3 days);
        _toReady(40 ether);
        _skip(2 days);
        _ask(60 ether); // counts on day 4, the 40 end on day 3
        _skip(2 days);
        assertEq(_spendable(user), 60 ether);
        _spend(user, 10 ether);
        assertEq(_spendable(user), 50 ether);
    }

    // ─── A changed delay ─────────────────────────────────────────────────

    /// @dev The owner asks for another delay: a raise is in force at once, a
    ///      lowering after the delay until then.
    function _setDelay(uint32 delay) internal {
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.setDelay, (delay, P.direct(user))));
    }

    function _until() internal view returns (uint256) {
        return _r().getReadyBalance(user, address(token)).readyUntil;
    }

    function test_Delay_RaisedWhileAMoveWaits_LengthensIt() public {
        _deposit(user, 60 ether);
        _enable();
        uint256 asked = vm.getBlockTimestamp();
        _ask(60 ether);
        _skip(1 days);
        _setDelay(5 days);
        assertEq(_r().getReadyBalance(user, address(token)).pendingAt, asked + 5 days);
        _skip(4 days - 1);
        assertEq(_spendable(user), 0, "before");
        _expectShort(0, 1);
        _spend(user, 1);
        _skip(1);
        assertEq(_spendable(user), 60 ether, "five days from asking");
    }

    function test_Delay_RaisedWhileAPeriodChangeWaits_LengthensIt() public {
        _enable();
        _idle(3 days);
        uint256 asked = vm.getBlockTimestamp();
        _idle(10 days);
        _skip(1 days);
        _setDelay(5 days);
        _skip(4 days - 1);
        (uint32 idle,, uint64 at, bool waits) = _r().getReadySettings(user);
        assertEq(idle, 3 days);
        assertTrue(waits);
        assertEq(at, asked + 5 days);
        _skip(1);
        (idle,,, waits) = _r().getReadySettings(user);
        assertEq(idle, 10 days);
        assertFalse(waits);
    }

    /// What had waited before a raise counts on, from when it did.
    function test_Delay_RaisedAfterAMoveCounted_ChangesNothing() public {
        _deposit(user, 60 ether);
        _enable();
        _idle(10 days);
        uint256 asked = vm.getBlockTimestamp();
        _ask(60 ether);
        _skip(3 days);
        _setDelay(5 days);
        assertEq(_spendable(user), 60 ether);
        assertEq(_until(), asked + 2 days + 10 days);
        _skip(1 days);
        _spend(user, 10 ether);
        assertEq(_spendable(user), 50 ether);
    }

    function test_Delay_LoweredAfterAsking_ShortensNothing() public {
        P.enable(address(diamond), user, 5 days);
        _toReady(1 ether);
        _setDelay(2 days);
        _skip(3 days);
        _deposit(user, 60 ether);
        uint256 asked = vm.getBlockTimestamp();
        _ask(60 ether);
        _skip(2 days);
        P.applySettings(address(diamond), user);
        assertEq(_r().getReadyBalance(user, address(token)).pendingAt, asked + 5 days);
        _skip(3 days - 1);
        assertEq(_spendable(user), 1 ether);
        _skip(1);
        assertEq(_spendable(user), 61 ether);
    }

    /// The older 40 lapse on day 4. The move asked on day 0 counts on day 5,
    /// under the raised delay. A lowering in force on day 6 doesn't slide that
    /// back to day 2, where it would have carried the 40 on.
    function test_Delay_LoweredAfterAMoveCounted_RevivesNothing() public {
        _deposit(user, 60 ether);
        _enable();
        _idle(30 days);
        _toReady(40 ether);
        _skip(26 days);
        uint256 asked = vm.getBlockTimestamp();
        _ask(60 ether);
        _skip(1 days);
        _setDelay(5 days);
        _setDelay(2 days);
        _skip(5 days);
        P.applySettings(address(diamond), user);
        for (uint256 i; i < 2; ++i) {
            assertEq(_spendable(user), 60 ether - i, i == 0 ? "read" : "after a step");
            assertEq(_until(), asked + 5 days + 30 days);
            vm.prank(user);
            _r().releaseReady(user, address(token), 1);
        }
    }

    /// The vault's own delay counts, also where the platform's record of it is
    /// behind.
    function test_Delay_ReadFromTheVault() public {
        _deposit(user, 60 ether);
        _enable();
        _ask(60 ether);
        _setDelay(5 days);
        _p().probeForgetTheRaise(user, DELAY);
        _skip(DELAY);
        assertEq(_spendable(user), 0);
        _skip(3 days);
        assertEq(_spendable(user), 60 ether);
    }

    /// Asked a second too late, or just in time, to have waited when
    /// protection ended: the money stays Protected either way. The change of
    /// the period holds only if it had waited.
    function test_Delay_ProtectionOffAndOn_NothingAskedBeforeCounts() public {
        _deposit(user, 60 ether);
        _enable();
        _idle(3 days);
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            P.requestDisable(address(diamond), user, user);
            if (i == 0) _skip(1);
            _ask(60 ether);
            _idle(10 days);
            _skip(i == 0 ? DELAY - 1 : DELAY);
            P.applySettings(address(diamond), user);
            P.enable(address(diamond), user, 5 days);
            assertEq(_spendable(user), 0, "at once");
            _skip(10 days);
            assertEq(_spendable(user), 0, "later");
            (uint32 idle,,, bool waits) = _r().getReadySettings(user);
            assertFalse(waits);
            assertEq(idle, i == 0 ? 3 days : 10 days);
            vm.revertToState(snap);
        }
    }

    // ─── Small gaps ──────────────────────────────────────────────────────

    /// Both directions that only tighten go through in a pause.
    function test_IdlePeriod_InAPause_OnlyTightens() public {
        _enable();
        AdminFacet(address(diamond)).pause();
        _idle(10 days);
        _idle(3 days);
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        _idle(5 days);
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        _idle(0);
        (uint32 idle,,, bool waits) = _r().getReadySettings(user);
        assertEq(idle, 3 days);
        assertFalse(waits);
    }

    function test_Release_MoreThanIsReadyIsRefused_TheMaximumTakesAll() public {
        _enable();
        _toReady(30 ether);
        vm.startPrank(user);
        vm.expectRevert(
            abi.encodeWithSelector(ReadyBalanceFacet.ReadyReleaseTooLarge.selector, 31 ether, 30 ether)
        );
        _r().releaseReady(user, address(token), 31 ether);
        _r().releaseReady(user, address(token), type(uint256).max);
        vm.stopPrank();
        assertEq(_spendable(user), 0);
    }

    /// @dev How many events of the Ready facet the logs hold, apart from the
    ///      deadline's.
    function _records() private returns (uint256 n) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            // The test's own {vm.expectEmit} lines are in the logs too.
            if (logs[i].emitter != address(diamond)) continue;
            bytes32 t = logs[i].topics[0];
            if (
                t == ReadyMoved.selector || t == ReadyIdlePeriodChangeCancelled.selector
                    || t == ReadyIdlePeriodSet.selector || t == ReadyTopUpCancelled.selector
            ) ++n;
        }
    }

    /// A change of the period, a move that came to count and its end, with no
    /// step for weeks: each is recorded once, with its own time.
    function test_Records_WhatHappenedWithNoStep_OnceWithItsTime() public {
        address d = address(diamond);
        _deposit(user, 60 ether);
        _enable();
        _idle(3 days);
        uint64 t = uint64(vm.getBlockTimestamp());
        _toReady(40 ether);
        _idle(4 days); // counts on day 2
        _skip(3 days);
        _ask(60 ether); // counts on day 5, the 40 end on day 4
        _skip(20 days);

        vm.recordLogs();
        vm.expectEmit(d);
        emit ReadyMoved(user, address(token), ReadyBalanceFacet.Direction.ReadyToProtected, 40 ether, t + 4 days);
        vm.expectEmit(d);
        emit ReadyMoved(user, address(token), ReadyBalanceFacet.Direction.ProtectedToReady, 60 ether, t + 5 days);
        vm.expectEmit(d);
        emit ReadyMoved(user, address(token), ReadyBalanceFacet.Direction.ReadyToProtected, 60 ether, t + 9 days);
        vm.prank(user);
        _r().releaseReady(user, address(token), type(uint256).max);
        assertEq(_records(), 3);

        vm.recordLogs();
        _p().probeArrival(user, address(token), 1 ether);
        assertEq(_records(), 0, "never twice");
    }

    function test_Records_APeriodThatCameToCount() public {
        _enable();
        _idle(3 days);
        uint64 t = uint64(vm.getBlockTimestamp());
        _idle(10 days);
        _skip(6 days);
        vm.recordLogs();
        vm.expectEmit(address(diamond));
        emit ReadyIdlePeriodSet(user, 10 days, t + 2 days);
        _toReady(1 ether);
        assertEq(_records(), 2, "that and the deposit");
        vm.recordLogs();
        _toReady(1 ether);
        assertEq(_records(), 1);
    }

    /// A lock ends what counted and what waited, at the time of the lock.
    function test_Records_WhatALockEnded() public {
        address d = address(diamond);
        _deposit(user, 60 ether);
        _enable();
        _idle(3 days);
        _toReady(40 ether);
        _ask(60 ether);
        _idle(10 days);
        _skip(1 days);
        P.lock(d, user, user);
        uint64 t = uint64(vm.getBlockTimestamp());
        P.requestUnlock(d, user, user);
        _skip(DELAY + 1);
        P.applySettings(d, user);
        assertEq(uint8(_status()), uint8(LibReadyBalance.Status.Voided));

        vm.recordLogs();
        vm.expectEmit(d);
        emit ReadyIdlePeriodChangeCancelled(user, 10 days, address(0), t);
        vm.expectEmit(d);
        emit ReadyMoved(user, address(token), ReadyBalanceFacet.Direction.ReadyToProtected, 40 ether, t);
        vm.expectEmit(d);
        emit ReadyTopUpCancelled(user, address(token), 60 ether, address(0), t);
        _toReady(1 ether);
        assertEq(_records(), 4, "those and the deposit");
        vm.recordLogs();
        _toReady(1 ether);
        assertEq(_records(), 1);
    }

    /// What a lock ended can't be cancelled any more.
    function test_Lock_NothingLeftToCancel() public {
        address d = address(diamond);
        _deposit(user, 60 ether);
        _enable();
        _idle(3 days);
        _ask(60 ether);
        _idle(10 days);
        P.lock(d, user, user);
        vm.startPrank(user);
        vm.expectRevert(ReadyBalanceFacet.ReadyNoPendingTopUp.selector);
        _r().cancelReadyTopUp(user, address(token));
        vm.expectRevert(ReadyBalanceFacet.ReadyNoPendingIdleChange.selector);
        _r().cancelReadyIdleChange(user);
        vm.stopPrank();
    }

    // ─── A withdrawal leaves Ready alone ─────────────────────────────────

    function test_Withdrawable_NeverReachesReady() public {
        _enable();
        _toReady(100 ether);
        _p().probeForAnother(user, address(token), 100 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 0);
    }

    // ─── What once fell away does not come back ──────────────────────────

    function test_Fee_LowersTheOwnRecord_AndNoFurtherThanItMust() public {
        _deposit(user, 100 ether);
        _p().probeFee(user, address(token), 40 ether);
        assertEq(_p().probeOwn(user, address(token)), 60 ether);

        _deposit(plain, 30 ether);
        _p().probeForAnother(plain, address(token), 70 ether);
        _p().probeFee(plain, address(token), 40 ether);
        assertEq(_p().probeOwn(plain, address(token)), 30 ether);
    }

    function test_Fee_BeforeTheMoveCounts_LaterMoneyDoesNotFillItUp() public {
        _deposit(user, 100 ether);
        _enable();
        _ask(100 ether);
        _p().probeFee(user, address(token), 40 ether);
        _skip(DELAY);
        assertEq(_spendable(user), 60 ether);
        _p().probeArrival(user, address(token), 40 ether);
        assertEq(_spendable(user), 60 ether, "after the arrival");
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 40 ether);
        _toReady(30 ether);
        assertEq(_spendable(user), 90 ether);
    }

    function test_Fee_AfterTheMoveCounts_LaterMoneyDoesNotFillItUp() public {
        _deposit(user, 100 ether);
        _enable();
        _ask(100 ether);
        _skip(DELAY);
        _p().probeFee(user, address(token), 40 ether);
        assertEq(_spendable(user), 60 ether);
        vm.expectEmit(address(diamond));
        emit ReadyMoved(
            user, address(token), ReadyBalanceFacet.Direction.ReadyToProtected, 40 ether, uint64(block.timestamp)
        );
        _p().probeArrival(user, address(token), 40 ether);
        assertEq(_spendable(user), 60 ether);
    }

    /// New money put straight into Ready is Ready at once, whatever was
    /// missing before it.
    function test_Fee_ThenADepositStraightIntoReady() public {
        _deposit(user, 100 ether);
        _enable();
        _ask(100 ether);
        _skip(DELAY);
        _p().probeFee(user, address(token), 40 ether);
        _toReady(30 ether);
        assertEq(_spendable(user), 90 ether);
    }

    /// A release comes off what the account is shown, not off an amount the
    /// vault no longer covers.
    function test_Fee_ThenARelease_LowersWhatIsShown() public {
        _enable();
        _toReady(100 ether);
        _p().probeFee(user, address(token), 40 ether);
        assertEq(_spendable(user), 60 ether);
        vm.prank(user);
        _r().releaseReady(user, address(token), 10 ether);
        assertEq(_spendable(user), 50 ether);
    }

    /// A move that still waits is left alone by an arrival.
    function test_Arrival_LeavesAWaitingMoveAlone() public {
        _deposit(user, 100 ether);
        _enable();
        _ask(100 ether);
        _p().probeFee(user, address(token), 40 ether);
        _p().probeArrival(user, address(token), 40 ether);
        _skip(DELAY);
        assertEq(_spendable(user), 100 ether);
    }

    function test_Arrival_NeverRefusedByTheAccountsState() public {
        _enable();
        _toReady(50 ether);
        _p().probeFee(user, address(token), 20 ether);
        uint256 snap = vm.snapshotState();

        P.lock(address(diamond), user, user);
        _p().probeArrival(user, address(token), 5 ether);
        assertEq(_p().probeOwn(user, address(token)), 35 ether, "locked");
        vm.revertToState(snap);

        P.requestDisable(address(diamond), user, user);
        _skip(DELAY + 1);
        P.applySettings(address(diamond), user);
        _p().probeArrival(user, address(token), 5 ether);
        assertEq(_p().probeOwn(user, address(token)), 35 ether, "protection off");
        vm.revertToState(snap);

        address nominee = makeAddr("replacementWallet");
        P.propose(address(diamond), user, user, nominee);
        _skip(DELAY + 1);
        P.completeReplacement(address(diamond), user);
        _p().probeArrival(user, address(token), 5 ether);
        assertEq(_p().probeOwn(user, address(token)), 35 ether, "moved to a new wallet");
    }

    function test_TrimHost_OnlyTheDiamond() public {
        vm.prank(thief);
        vm.expectRevert(LibReadyBalance.ReadyHostInternalOnly.selector);
        _r().trimReady(user, address(token));
    }

    /// An arrival for an account that never used Ready asks nothing of it.
    function test_Arrival_AsksNothingWhereReadyWasNeverUsed() public {
        _deposit(plain, 1 ether);
        vm.expectCall(address(diamond), abi.encodeWithSelector(ReadyBalanceFacet.trimReady.selector), 0);
        uint256 g = gasleft();
        _p().probeArrival(plain, address(token), 1 ether);
        emit log_named_uint("gas of an ordinary arrival", g - gasleft());
    }

    // ─── Many random steps against the rules, in time order ──────────────

    /// @dev The rules of the Ready balance played strictly in time order:
    ///      what the contract answers from its stored record must agree.
    struct Model {
        uint256 own;
        uint256 ready;
        uint256 pending;
        uint256 pendingAsked;
        uint256 pendingAt;
        uint256 touched;
        uint256 named;
        uint256 idle;
        uint256 nextIdle;
        uint256 nextIdleAsked;
        uint256 nextIdleAt;
        uint256 delay;
        uint256 delayStep; // 1 = raised, 2 = a lowering asked, 3 = in force
        uint256 lowerAt;
        bool idleWaits;
        bool idleChanged; // a new period came to count over an amount
    }

    Model private m;

    function _end() private view returns (uint256 e) {
        if (m.idle == 0) return type(uint256).max;
        e = m.touched + m.idle;
        if (m.named > e) e = m.named;
    }

    /// @dev Play every event up to now, the earliest first.
    function _play() private {
        uint256 nowTs = vm.getBlockTimestamp();
        while (true) {
            uint256 a = m.pending != 0 ? m.pendingAt : type(uint256).max;
            uint256 b = m.idleWaits ? m.nextIdleAt : type(uint256).max;
            uint256 t = a < b ? a : b;
            uint256 e = _end();
            if (m.ready != 0 && e <= nowTs && (e < t || (e == t && a < b))) {
                m.ready = 0;
                continue;
            }
            if (t > nowTs) return;
            if (a < b) {
                m.ready += m.pending;
                m.pending = 0;
                m.touched = a;
                if (m.ready > m.own) m.ready = m.own;
            } else {
                m.idle = m.nextIdle;
                m.idleWaits = false;
                m.idleChanged = true;
            }
        }
    }

    function testFuzz_RandomSteps_AgreeWithTheRules(uint256 seed, bool periodMayChange) public {
        _enable();
        _deposit(user, 200 ether);
        m.own = 200 ether;
        m.delay = DELAY;
        if (!periodMayChange) {
            uint32 fixed_ = uint32(1 days + (seed % 6) * 1 days);
            _idle(fixed_);
            m.idle = fixed_;
        }
        for (uint256 i; i < 24; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            _skip((seed >> 16) % 5 == 0 ? 0 : (seed >> 32) % 3 days);
            _play();
            _step(uint256(uint8(seed)) % 10, seed >> 96, periodMayChange);
            _agree();
        }
    }

    function _step(uint256 op, uint256 r, bool periodMayChange) private {
        uint256 nowTs = vm.getBlockTimestamp();
        uint256 amount = 1 + r % 30 ether;
        address t = address(token);
        if (op == 0) {
            // A lowered delay is a loosened setting: the deposit names it.
            LibTestSettingsVersion.send(
                address(diamond), user, abi.encodeCall(ReadyBalanceFacet.depositToReady, (t, amount))
            );
            m.own += amount;
            m.ready += amount;
            m.touched = nowTs;
        } else if (op == 1) {
            uint256 room = m.own - m.ready;
            if (room == 0) return;
            amount = 1 + r % room;
            // The contract may count less than the rules after a new period,
            // never more, so this much always fits.
            _ask(amount);
            m.pending = amount;
            m.pendingAsked = nowTs;
            m.pendingAt = nowTs + m.delay;
        } else if (op == 2) {
            if (m.pending == 0) return;
            vm.prank(user);
            _r().cancelReadyTopUp(user, t);
            m.pending = 0;
        } else if (op == 3) {
            uint256 shown = _spendable(user);
            if (shown == 0) return;
            amount = 1 + r % shown;
            vm.prank(user);
            _r().releaseReady(user, t, amount);
            m.ready -= amount;
        } else if (op == 4) {
            uint256 shown = _spendable(user);
            if (shown == 0) return;
            amount = 1 + r % shown;
            _p().probeSpend(user, t, amount);
            m.own -= amount;
            m.ready -= amount;
            m.touched = nowTs;
        } else if (op == 5) {
            if (m.own == 0) return;
            amount = 1 + r % m.own;
            _p().probeFee(user, t, amount);
            m.own -= amount;
            if (m.ready > m.own) m.ready = m.own;
        } else if (op == 6 || op == 7) {
            _p().probeArrival(user, t, amount);
            m.own += amount;
        } else if (op == 8) {
            if (!periodMayChange) return _name(r);
            _change(r);
        } else if (r % 4 == 0) {
            _lockAndOpen();
        } else if (r % 4 != 1) {
            _changeDelay(uint32(3 days + (r >> 8) % 2 days));
        }
    }

    /// @dev One raise, then one lowering: asked, and in force once it waited.
    ///      A raise lengthens what still waits, a lowering moves nothing.
    function _changeDelay(uint32 raised) private {
        uint256 nowTs = vm.getBlockTimestamp();
        if (m.delayStep == 0) {
            _setDelay(raised);
            m.delay = raised;
            if (m.pendingAsked + raised > m.pendingAt) m.pendingAt = m.pendingAsked + raised;
            if (m.nextIdleAsked + raised > m.nextIdleAt) m.nextIdleAt = m.nextIdleAsked + raised;
        } else if (m.delayStep == 1) {
            _setDelay(DELAY);
            m.lowerAt = nowTs + m.delay;
        } else if (m.delayStep == 2 && nowTs >= m.lowerAt) {
            (, uint64 delayAt,,,) =
                P.reads(address(P.vaultOf(address(diamond), user))).protectionPending();
            if (delayAt == 0) {
                m.delayStep = 1; // left too long, it lapsed: ask again
                return;
            }
            P.applySettings(address(diamond), user);
            m.delay = DELAY;
        } else {
            return;
        }
        ++m.delayStep;
    }

    function _name(uint256 r) private {
        if (_spendable(user) == 0) return;
        uint256 until = vm.getBlockTimestamp() + 1 + r % 10 days;
        vm.prank(user);
        _r().extendReadyUntil(address(token), uint64(until));
        if (until > m.named) m.named = until;
    }

    function _change(uint256 r) private {
        uint256 nowTs = vm.getBlockTimestamp();
        uint256 idle = r % 4 == 0 ? 0 : 1 days + (r >> 8) % 9 days;
        _idle(uint32(idle));
        if (idle != 0 && (m.idle == 0 || idle <= m.idle)) {
            m.idle = idle;
            m.idleWaits = false;
            m.idleChanged = true;
        } else {
            m.nextIdle = idle;
            m.nextIdleAsked = nowTs;
            m.nextIdleAt = nowTs + m.delay;
            m.idleWaits = true;
        }
    }

    function _lockAndOpen() private {
        P.lock(address(diamond), user, user);
        P.requestUnlock(address(diamond), user, user);
        assertEq(_spendable(user), 0, "locked");
        _skip(m.delay + 1);
        P.applySettings(address(diamond), user);
        // A lowering that waited came into force with the unlock, or ended
        // with the lock.
        (,, uint32 delay,,,,) = P.vaultOf(address(diamond), user).protectionState();
        m.delay = delay;
        if (m.delayStep == 2) m.delayStep = delay == DELAY ? 3 : 1;
        m.ready = 0;
        m.pending = 0;
        m.named = 0;
        m.idleWaits = false;
        m.idleChanged = false;
    }

    function _agree() private {
        _play();
        uint256 shown = _spendable(user);
        uint256 own = _p().probeOwn(user, address(token));
        assertEq(own, m.own, "own record");
        assertLe(shown, m.ready, "never more than the rules give");
        if (!m.idleChanged) assertEq(shown, m.ready, "the rules, exactly");
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), own - shown, "the rest may leave");
        // Where a new period made the answer smaller, go on from there.
        m.ready = shown;
        if (shown == 0) m.idleChanged = false;
    }
}
