// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {BasketLiveLoanBase} from "./helpers/BasketLiveLoanBase.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibLoanOnTime} from "../src/libraries/LibLoanOnTime.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOwnSpend} from "../src/libraries/LibOwnSpend.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../src/interfaces/IBasketHealth.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketLegMovesTest
/// @notice #4537 — adding to and releasing from a named leg of an open basket
///         loan, against the real basket lien. The leg's record, its lien and
///         the vault's balance always agree, no other leg moves, and a
///         release is judged on the whole loan at the legs left.
contract BasketLegMovesTest is BasketLiveLoanBase {
    AddCollateralFacet internal add;
    PartialWithdrawalFacet internal take;

    function setUp() public override {
        super.setUp();
        add = AddCollateralFacet(address(diamond));
        take = PartialWithdrawalFacet(address(diamond));
    }

    function _fund(address who, address asset, uint256 amount, bool intoVault) internal {
        ERC20Mock(asset).mint(who, amount);
        vm.startPrank(who);
        IERC20(asset).approve(address(diamond), type(uint256).max);
        if (intoVault) {
            VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), asset, 0, amount);
        }
        vm.stopPrank();
    }

    function _hf() internal view returns (uint256 hf) {
        (hf,,) = IBasketHealth(address(diamond)).basketHealthFactor(LOAN);
    }

    function _max(address asset) internal view returns (uint256) {
        return BasketFacet(address(diamond)).maxBasketWithdrawable(LOAN, asset);
    }

    /// @dev The record and the lien of both legs.
    function _assertLegs(uint256 a, uint256 b) internal view {
        (,,, uint256[3] memory liened) = CollateralLienFacet(address(diamond)).getBasketLien(LOAN);
        assertEq(_legs()[0].amount, a, "leg A record");
        assertEq(_legs()[1].amount, b, "leg B record");
        assertEq(liened[0], a, "leg A lien");
        assertEq(liened[1], b, "leg B lien");
    }

    // ─── Adding ───────────────────────────────────────────────────────────

    /// @notice From the wallet: the tokens reach the vault, the leg and its
    ///         lien grow by the same amount, the other leg does not move.
    function test_add_fromWallet() public {
        _fund(borrower, tokB, 700 ether, false);
        uint256 v0 = IERC20(tokB).balanceOf(_vaultOf(borrower));
        uint256 own0 = _own(borrower, tokB);
        uint256 hf0 = _hf();
        vm.expectEmit(true, true, true, false, address(diamond));
        emit AddCollateralFacet.BasketCollateralAdded(LOAN, borrower, tokB, 1, 700 ether, PLEDGED_B + 700 ether, 0, false, borrower);
        vm.prank(borrower);
        add.addBasketCollateral(LOAN, tokB, 700 ether);
        _assertLegs(PLEDGED_A, PLEDGED_B + 700 ether);
        assertEq(IERC20(tokB).balanceOf(_vaultOf(borrower)) - v0, 700 ether, "arrived in the vault");
        assertEq(_own(borrower, tokB), own0, "not the owner's free balance");
        assertGt(_hf(), hf0, "health rises");
    }

    /// @notice From the vault: the owner's free balance falls, no token moves.
    function test_add_fromVault() public {
        _fund(borrower, tokA, 300 ether, true);
        uint256 v0 = IERC20(tokA).balanceOf(_vaultOf(borrower));
        uint256 own0 = _own(borrower, tokA);
        vm.prank(borrower);
        add.addBasketCollateralFromVault(LOAN, tokA, 300 ether);
        _assertLegs(PLEDGED_A + 300 ether, PLEDGED_B);
        assertEq(IERC20(tokA).balanceOf(_vaultOf(borrower)), v0, "no token moved");
        assertEq(own0 - _own(borrower, tokA), 300 ether, "the owner's balance paid");

        uint256 own = _own(borrower, tokA);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, tokA, own, own + 1)
        );
        add.addBasketCollateralFromVault(LOAN, tokA, own + 1);
    }

    /// @notice A leg with no price, a paused leg and a paused platform never
    ///         stop an addition.
    function test_add_openWithoutPriceAndUnderPause() public {
        _fund(borrower, tokB, 20 ether, false);
        AdminFacet(address(diamond)).pauseAsset(tokB, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        _retireFeed(tokB);
        vm.prank(borrower);
        add.addBasketCollateral(LOAN, tokB, 10 ether);
        AdminFacet(address(diamond)).pause();
        vm.prank(borrower);
        add.addBasketCollateral(LOAN, tokB, 10 ether);
        _assertLegs(PLEDGED_A, PLEDGED_B + 20 ether);
    }

    /// @notice A new holder's addition moves the legs into their vault first,
    ///         so everything stays under one lien in one vault.
    function test_add_byNewHolder_legsMoveToTheirVault() public {
        address holder = makeAddr("basket-legs-holder");
        LibTestPositionNFT.move(address(diamond), _loan().borrowerTokenId, holder);
        _later(2 days);
        _fund(holder, tokB, 50 ether, false);
        vm.prank(holder);
        add.addBasketCollateral(LOAN, tokB, 50 ether);
        _assertLegs(PLEDGED_A, PLEDGED_B + 50 ether);
        (address user,,,) = CollateralLienFacet(address(diamond)).getBasketLien(LOAN);
        assertEq(user, holder, "the lien is in the holder's vault");
        assertGe(IERC20(tokB).balanceOf(_vaultOf(holder)), PLEDGED_B + 50 ether, "and so are the tokens");
    }

    /// @notice Who and what an addition refuses.
    function test_add_refusals() public {
        address stranger = makeAddr("basket-legs-stranger");
        vm.prank(stranger);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        add.addBasketCollateral(LOAN, tokB, 1);

        vm.startPrank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibLoanCollateral.BasketLegNotFound.selector, LOAN, mockERC20));
        add.addBasketCollateral(LOAN, mockERC20, 1);
        vm.expectRevert(IVaipakamErrors.InvalidAmount.selector);
        add.addBasketCollateral(LOAN, tokB, 0);
        vm.expectRevert(abi.encodeWithSelector(LibLoanCollateral.NotABasketLoan.selector, 0)); // no such loan, so no id
        add.addBasketCollateral(99, tokB, 1);
        // The entry that names no asset stays closed to a basket.
        vm.expectRevert(
            abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, AddCollateralFacet.addCollateral.selector)
        );
        add.addCollateral(LOAN, 1 ether);
        vm.stopPrank();

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        add.addBasketCollateral(LOAN, tokB, 1);
    }

    // ─── Releasing ────────────────────────────────────────────────────────

    /// @notice A release leaves the lien and lands as the holder's own vault
    ///         balance; the other leg does not move.
    function test_withdraw_releasesToTheHoldersVault() public {
        uint256 own0 = _own(borrower, tokB);
        uint256 v0 = IERC20(tokB).balanceOf(_vaultOf(borrower));
        vm.expectEmit(true, true, true, false, address(diamond));
        emit PartialWithdrawalFacet.BasketCollateralWithdrawn(LOAN, borrower, tokB, 1, 100 ether, 0, 0, 0, 0, borrower);
        vm.prank(borrower);
        take.withdrawBasketCollateral(LOAN, tokB, 100 ether);
        _assertLegs(PLEDGED_A, PLEDGED_B - 100 ether);
        assertEq(_own(borrower, tokB) - own0, 100 ether, "free in the holder's vault");
        assertEq(IERC20(tokB).balanceOf(_vaultOf(borrower)), v0, "still in the same vault");
    }

    /// @notice A held holder releases no leg, and the read says zero for each.
    function test_withdraw_heldHolder_refusedAndReadsZero() public {
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            LibTestProtection.hold(address(diamond), borrower, i == 1);
            assertEq(_max(tokA), 0, "leg A");
            assertEq(_max(tokB), 0, "leg B");
            vm.prank(borrower);
            // The refusal names the lock that holds: the vault's, or the tokens'.
            vm.expectRevert(
                abi.encodeWithSelector(
                    i == 1
                        ? LibProtectedAccount.ProtectedVaultLocked.selector
                        : LibProtectedAccount.PositionNftsLocked.selector,
                    borrower
                )
            );
            take.withdrawBasketCollateral(LOAN, tokB, 1 ether);
            _assertLegs(PLEDGED_A, PLEDGED_B);
            vm.revertToState(snap);
            if (i == 1) LibTestProtection.unmock(address(diamond), borrower);
        }
        assertGt(_max(tokB), 0, "free again");
        vm.prank(borrower);
        take.withdrawBasketCollateral(LOAN, tokB, 1 ether);
    }

    /// @notice The read gives the exact edge: that much leaves, one more unit
    ///         of the 18-decimal asset's smallest priced step does not.
    function test_withdraw_maxIsTheEdge() public {
        _edge(tokA);
        _prices(400 * 1e8);
        _edge(tokB);
    }

    function _edge(address asset) internal {
        uint256 snap = vm.snapshotState();
        uint256 most = _max(asset);
        uint256 held = asset == tokA ? PLEDGED_A : PLEDGED_B;
        assertGt(most, 0, "something may leave");
        if (most < held) {
            vm.prank(borrower);
            vm.expectRevert();
            take.withdrawBasketCollateral(LOAN, asset, most + 1);
        }
        vm.prank(borrower);
        take.withdrawBasketCollateral(LOAN, asset, most);
        assertGe(_hf(), LibVaipakam.effectiveLoanMinHealthFactor(_loan().minHealthFactorAtInit), "health kept");
        assertEq(_max(asset), 0, "nothing more may leave");
        vm.revertToState(snap);
    }

    /// @notice A fallen leg price counts against a release of the OTHER leg.
    function test_withdraw_readsTheWholeLoan() public {
        uint256 before = _max(tokB);
        _prices(300 * 1e8);
        assertLt(_max(tokB), before, "leg A's fall lowers what may leave leg B");
        _prices(150 * 1e8);
        assertEq(_max(tokB), 0, "nothing may leave");
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.HealthFactorTooLow.selector);
        take.withdrawBasketCollateral(LOAN, tokB, 1 ether);
    }

    /// @notice Any one leg paused, or not liquid, stops a release from every
    ///         leg, and the read says zero.
    function test_withdraw_anyLegPausedOrIlliquid_refused() public {
        AdminFacet(address(diamond)).pauseAsset(tokA, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        assertEq(_max(tokB), 0, "paused reads zero");
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, tokA));
        take.withdrawBasketCollateral(LOAN, tokB, 1 ether);
        AdminFacet(address(diamond)).unpauseAsset(tokA, keccak256("lift notice"));

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, tokA),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid)
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.liquidityAnswer.selector, tokA),
            abi.encode(LibVaipakam.LiquidityStatus.Illiquid, address(0))
        );
        assertEq(_max(tokB), 0, "illiquid reads zero");
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.IlliquidAsset.selector);
        take.withdrawBasketCollateral(LOAN, tokB, 1 ether);
    }

    /// @notice While the loan is late no leg gives anything back, and the read
    ///         says zero.
    function test_withdraw_lateLoan_refused() public {
        uint256 due = _loan().startTime + _loan().durationDays * 1 days;
        // Without interest payments along the way, so only the due date counts.
        LibVaipakam.Loan memory l = _loan();
        l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.None;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        vm.warp(due);
        assertGt(_max(tokB), 0, "open at the due date");
        vm.warp(due + 1);
        assertEq(_max(tokB), 0, "late reads zero");
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibLoanOnTime.LoanPastDue.selector, due));
        take.withdrawBasketCollateral(LOAN, tokB, 1);
    }

    /// @notice Who and what a release refuses.
    function test_withdraw_refusals() public {
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        take.withdrawBasketCollateral(LOAN, tokB, 1);

        vm.startPrank(borrower);
        vm.expectRevert(PartialWithdrawalFacet.AmountTooHigh.selector);
        take.withdrawBasketCollateral(LOAN, tokB, PLEDGED_B + 1);
        vm.expectRevert(PartialWithdrawalFacet.AmountTooHigh.selector);
        take.withdrawBasketCollateral(LOAN, tokB, 0);
        vm.expectRevert(abi.encodeWithSelector(LibLoanCollateral.BasketLegNotFound.selector, LOAN, mockERC20));
        take.withdrawBasketCollateral(LOAN, mockERC20, 1);
        vm.stopPrank();
    }
}
