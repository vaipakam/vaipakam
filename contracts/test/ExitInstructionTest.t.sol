// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {ExitInstructionSettingsFacet} from "../src/facets/ExitInstructionSettingsFacet.sol";
import {ExitInstructionFacet} from "../src/facets/ExitInstructionFacet.sol";
import {SwapToRepayFacet} from "../src/facets/SwapToRepayFacet.sol";
import {SwapToRepayPartialFacet} from "../src/facets/SwapToRepayPartialFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";

/// @title ExitInstructionTest
/// @notice #3752 — sell and repay before liquidation, the fourth standing
///         instruction. Design: docs/DesignsAndPlans/ExitBeforeLiquidationDesign.md
///         §6 (the test list this suite follows, numbered in the test names).
/// @dev    The loan is scaffolded as in `SwapToRepayFacetTest`: 1,000
///         principal against 2,000 collateral, both 18 decimals, priced 1:1,
///         an 85% liquidation threshold and an 80% opening cap, so the health
///         factor starts near 1.7. Dropping the collateral price to 0.68
///         puts it near 1.156, below a 1.2 level. The swap adapter delivers
///         `outputMultiplierBps` of the input, so 6800 is exactly the oracle
///         value at 0.68.
contract ExitInstructionTest is SetupTest {
    ERC20Mock internal principalAsset;
    ERC20Mock internal collateralAsset;
    MockSwapAdapter internal adapter1;
    MockSwapAdapter internal adapter2;

    address internal borrowerEoa = address(0xB0B);
    address internal lenderEoa = address(0x1ED4E2);
    address internal runner = address(0xCA11E2);
    address internal borrowerVault;
    address internal lenderVault;

    uint256 internal constant LOAN = 1;
    uint256 internal constant PRINCIPAL = 1_000 ether;
    uint256 internal constant COLLATERAL = 2_000 ether;
    uint64 internal constant LEVEL = 1.2e18;
    uint8 internal constant CLOSE = 1;
    uint8 internal constant REDUCE = 2;

    function setUp() public {
        setupHelper();
        // The shared setup mocks the health factor and the LTV at fixed
        // figures; this suite needs the real ones, read from the prices.
        vm.clearMockedCalls();
        vm.warp(100 days);
        principalAsset = new ERC20Mock("Principal", "PRIN", 18);
        collateralAsset = new ERC20Mock("Collateral", "COLL", 18);
        borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrowerEoa);
        lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lenderEoa);
        collateralAsset.mint(borrowerVault, COLLATERAL);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrowerEoa, address(collateralAsset), COLLATERAL
        );
        _price(address(principalAsset), 1e8);
        _price(address(collateralAsset), 1e8);
        adapter1 = new MockSwapAdapter("adapter1");
        adapter2 = new MockSwapAdapter("adapter2");
        principalAsset.mint(address(adapter1), 10_000 ether);
        principalAsset.mint(address(adapter2), 10_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter1));
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter2));
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _xs() internal view returns (ExitInstructionSettingsFacet) {
        return ExitInstructionSettingsFacet(address(diamond));
    }

    function _x() internal view returns (ExitInstructionFacet) {
        return ExitInstructionFacet(address(diamond));
    }

    function _price(address asset, uint256 price8) internal {
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, asset),
            abi.encode(price8, uint8(8))
        );
    }

    function _scaffold(bool allowsPartial) internal {
        // #4211: the borrower side has been held since the loan began (a
        // day ago), so the holder-step wait has passed.
        uint256 nowTs = vm.getBlockTimestamp();
        vm.warp(nowTs - 1 days);
        TestMutatorFacet(address(diamond)).mintNFTRaw(lenderEoa, LOAN * 2 - 1);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrowerEoa, LOAN * 2);
        vm.warp(nowTs);
        LibVaipakam.Loan memory loan;
        loan.id = LOAN;
        loan.principal = PRINCIPAL;
        loan.principalAsset = address(principalAsset);
        loan.collateralAmount = COLLATERAL;
        loan.collateralAsset = address(collateralAsset);
        loan.lender = lenderEoa;
        loan.borrower = borrowerEoa;
        loan.startTime = uint64(block.timestamp - 1 days);
        loan.durationDays = 30;
        loan.interestRateBps = 500;
        loan.lenderTokenId = uint128(LOAN * 2 - 1);
        loan.borrowerTokenId = uint128(LOAN * 2);
        loan.status = LibVaipakam.LoanStatus.Active;
        loan.assetType = LibVaipakam.AssetType.ERC20;
        loan.collateralAssetType = LibVaipakam.AssetType.ERC20;
        loan.allowsPartialRepay = allowsPartial;
        loan.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        loan.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        loan.initLtvCapBpsAtInit = 8000;
        loan.liquidationLtvBpsAtInit = 8500;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, loan);
    }

    function _set(uint8 form, uint64 level, uint64 target, uint16 tol, bool fast) internal {
        vm.prank(borrowerEoa);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(form, fast, tol, level, target));
    }

    /// @dev The borrowing the loan counts in (0 when none).
    function _b() internal view returns (uint256) {
        return BorrowingFacet(address(diamond)).borrowingOf(LOAN);
    }

    function _view() internal view returns (ExitInstructionSettingsFacet.ExitInstructionView memory) {
        return _xs().getExitInstruction(_b());
    }

    /// @dev Drop the collateral to 0.68 and write two calm checkpoints there.
    function _fall() internal {
        _price(address(collateralAsset), 0.68e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
    }

    function _routes(uint256 idx) internal pure returns (LibSwap.AdapterCall[] memory c) {
        c = new LibSwap.AdapterCall[](1);
        c[0] = LibSwap.AdapterCall({adapterIdx: idx, data: ""});
    }

    function _hf() internal view returns (uint256) {
        return RiskFacet(address(diamond)).calculateHealthFactor(LOAN);
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    // ─── 1, 14 — close: the loan ends Repaid, the caller gets nothing ──

    function test_1_close_repaysAndHoldsTheRest() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        assertLt(_hf(), LEVEL);
        adapter1.setOutputMultiplierBps(6800);
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertTrue(pv.due, "due");
        assertEq(pv.toleranceBps, 100, "default tolerance 1%");
        assertEq(pv.calm, 0, "calm");

        uint256 runnerBefore = principalAsset.balanceOf(runner);
        uint256 lenderBefore = principalAsset.balanceOf(lenderVault);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);

        LibVaipakam.Loan memory l = _loan();
        assertEq(uint256(l.status), uint256(LibVaipakam.LoanStatus.Repaid), "closed");
        assertEq(principalAsset.balanceOf(runner), runnerBefore, "caller receives nothing");
        assertEq(collateralAsset.balanceOf(runner), 0, "caller receives no collateral");
        assertGe(principalAsset.balanceOf(lenderVault) - lenderBefore, PRINCIPAL, "lender paid");
        // The unsold collateral is on the borrower claim, held for the position.
        (, uint256 held,,,,,,) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, false);
        assertEq(held, COLLATERAL - pv.collateralToSell, "rest of the collateral held for the borrower position");
    }

    /// @dev 14 — a route that delivers exactly the floor succeeds; the holder's
    ///      cost is the tolerance and no more.
    function test_14_routeAtExactlyTheFloorSucceeds() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 100, false);
        _fall();
        adapter1.setOutputMultiplierBps(6800 * 99 / 100);
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid));
        assertGe(pv.minProceeds, pv.debtToPay, "the floor covers the debt");
    }

    // ─── 16 — over random prices and tolerances ──────────────────────

    /// @dev A close never sells more than the preview said, never pays the
    ///      caller, and pays the lender at least the debt the manual route
    ///      would have repaid at the same moment.
    function testFuzz_16_closeMatchesItsPreview(uint256 price8, uint16 tol) public {
        price8 = bound(price8, 0.56e8, 0.70e8);
        tol = uint16(bound(tol, 50, 300));
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, tol, true);
        _price(address(collateralAsset), price8);
        if (_hf() >= LEVEL) return;
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        if (pv.skip != 0) return;
        (, , uint256 debtManual) = SwapToRepayFacet(address(diamond)).previewSwapToRepayFull(LOAN, COLLATERAL);
        adapter1.setOutputMultiplierBps(price8 * 10_000 / 1e8);
        uint256 lenderBefore = principalAsset.balanceOf(lenderVault);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(principalAsset.balanceOf(runner), 0, "caller paid nothing");
        assertEq(collateralAsset.balanceOf(runner), 0, "caller paid nothing");
        (, uint256 held,,,,,,) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, false);
        assertEq(held, COLLATERAL - pv.collateralToSell, "sold exactly the previewed amount");
        assertGe(principalAsset.balanceOf(lenderVault) - lenderBefore + _treasuryCut(debtManual), debtManual - 1);
    }

    /// @dev The debt includes the treasury's share of the interest, which does
    ///      not reach the lender's vault; bound it by the interest itself.
    function _treasuryCut(uint256 debt) internal pure returns (uint256) {
        return debt - PRINCIPAL;
    }

    // ─── 2 — the same figures as the manual full route ───────────────

    function test_2_sameFiguresAsTheManualRoute() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 300, false); // the manual cap
        _fall();
        adapter1.setOutputMultiplierBps(6800);
        (uint256 sellManual, uint256 floorManual, uint256 debtManual) =
            SwapToRepayFacet(address(diamond)).previewSwapToRepayFull(LOAN, COLLATERAL);
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.collateralToSell, sellManual, "sale size");
        assertEq(pv.minProceeds, floorManual, "floor");
        assertEq(pv.debtToPay, debtManual, "debt");
    }

    // ─── 3, 13 — not due ─────────────────────────────────────────────

    function test_3_healthAtOrAboveLevelReverts() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        vm.expectPartialRevert(ExitInstructionFacet.ExitHealthAtOrAboveLevel.selector);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertFalse(_x().previewExit(LOAN).due);
    }

    function test_13_pastGraceReverts() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _price(address(collateralAsset), 0.68e8);
        vm.warp(vm.getBlockTimestamp() + 120 days);
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionFacet.ExitWindowClosed.selector, LOAN));
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
    }

    // ─── 4 — tolerance ───────────────────────────────────────────────

    function test_4_routeBelowFloorFailsOverAndAllFailingReverts() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 100, false);
        _fall();
        adapter1.setOutputMultiplierBps(6700); // below 0.68 * 0.99
        adapter2.setOutputMultiplierBps(6800);
        LibSwap.AdapterCall[] memory two = new LibSwap.AdapterCall[](2);
        two[0] = LibSwap.AdapterCall({adapterIdx: 1, data: ""});
        two[1] = LibSwap.AdapterCall({adapterIdx: 2, data: ""});
        uint256 snap = vm.snapshotState();
        vm.prank(runner);
        _x().runExit(LOAN, two, type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "second route wins");
        vm.revertToState(snap);

        adapter2.setOutputMultiplierBps(6700);
        vm.expectRevert(SwapToRepayFacet.SwapAllAdaptersFailed.selector);
        vm.prank(runner);
        _x().runExit(LOAN, two, type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "nothing moved");
    }

    function test_4_toleranceBoundsAtSetting() public {
        _scaffold(false);
        vm.startPrank(borrowerEoa);
        vm.expectPartialRevert(ExitInstructionFacet.ExitToleranceOutOfBounds.selector);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 40, LEVEL, 0));
        vm.expectPartialRevert(ExitInstructionFacet.ExitToleranceOutOfBounds.selector);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 301, LEVEL, 0));
        vm.expectPartialRevert(ExitInstructionFacet.ExitLevelOutOfBounds.selector);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 0, 1.02e18, 0));
        vm.expectPartialRevert(ExitInstructionFacet.ExitLevelOutOfBounds.selector);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 0, 1.41e18, 0));
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 0, LEVEL, 0));
        vm.stopPrank();
        assertEq(_view().inForce.toleranceBps, 100, "default 1%");
    }

    // ─── 5, 17 — the calm wait ───────────────────────────────────────

    function test_5_notCalmAndMissingCheckpointSkip() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        // No checkpoint at all.
        _price(address(collateralAsset), 0.68e8);
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(
            LOAN, 4, LibStandingInstructions.SKIP_NO_CHECKPOINT, 0, runner
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);

        // Checkpoints at 0.70, then the price moves to 0.68 (2.86%, past 2%).
        _price(address(collateralAsset), 0.70e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        _price(address(collateralAsset), 0.68e8);
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(LOAN, 4, LibStandingInstructions.SKIP_NOT_CALM, 0, runner);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "nothing moved");

        // Once both checkpoints are at 0.68, it runs.
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid));
    }

    function test_17_waitOffRunsInAMovingMarketAndRecordsIt() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, true);
        _price(address(collateralAsset), 0.70e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        _price(address(collateralAsset), 0.68e8);
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertTrue(pv.waitOff);
        assertEq(pv.calm, 2, "moving, as read");
        assertTrue(pv.due);
        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid));
    }

    function test_17_waitOffWithNoCheckpointStatesNotKnown() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, true);
        _price(address(collateralAsset), 0.68e8);
        assertEq(_x().previewExit(LOAN).calm, 1, "a checkpoint missing, as read");
        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid));
    }

    function test_17_waitOffStillHoldsTheFloor() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 100, true);
        _price(address(collateralAsset), 0.68e8);
        adapter1.setOutputMultiplierBps(6700);
        vm.expectRevert(SwapToRepayFacet.SwapAllAdaptersFailed.selector);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
    }

    // ─── 6 — the collateral cannot cover the debt at the floor ───────

    function test_6_cannotCoverSkips() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, true);
        _price(address(collateralAsset), 0.40e8); // 800 of value against 1,000 debt
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(
            LOAN, 4, LibStandingInstructions.SKIP_CANNOT_COVER, 0, runner
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active));
    }

    // ─── 7 — reduce ──────────────────────────────────────────────────

    function test_7_reduceReachesTheTarget() public {
        _scaffold(true);
        _set(REDUCE, LEVEL, 1.25e18, 0, false);
        _fall();
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.targetUsed, 1.25e18, "the holder's target");
        assertEq(pv.form, REDUCE);
        adapter1.setOutputMultiplierBps(6800);
        uint256 hfBefore = _hf();
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        LibVaipakam.Loan memory l = _loan();
        assertEq(uint256(l.status), uint256(LibVaipakam.LoanStatus.Active), "stays open");
        assertEq(l.collateralAmount, COLLATERAL - pv.collateralToSell, "sold the planned amount");
        assertGe(_hf(), 1.25e18, "target reached");
        assertGt(_hf(), hfBefore);

        // The interval applies between two reductions.
        vm.expectPartialRevert(ExitInstructionFacet.ExitReduceTooSoon.selector);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
    }

    /// @dev A reduction aims at the holder's own target. With an opening
    ///      limit of 70% and a target of 1.15 (a loan-to-value of 73.9%), the
    ///      loan ends at its target and above the opening limit.
    function test_7_reduceAimsAtTheHoldersTargetAlone() public {
        _scaffold(true);
        TestMutatorFacet(address(diamond)).setLoan(LOAN, _withCap(7000));
        _set(REDUCE, 1.1e18, 1.15e18, 0, false);
        _price(address(collateralAsset), 0.64e8); // HF ~ 1.088
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.targetUsed, 1.15e18, "the holder's target");
        adapter1.setOutputMultiplierBps(6400);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.15e18, "target reached");
        assertGt(RiskFacet(address(diamond)).calculateLTV(LOAN), 7000, "the opening limit is not asked for");
    }

    /// @dev Whole-unit tokens: the route floors the oracle conversion and the
    ///      tolerance in token units, so the sale must be sized against those
    ///      rounded figures, not the continuous ones. A route that delivers
    ///      just its floor still reaches the target.
    /// @dev A loan of 1,000 principal against 2,000 collateral, opening limit
    ///      `cap`, in tokens with `pDec` and `cDec` decimals.
    function _unitLoan(uint8 pDec, uint8 cDec, uint16 cap) internal {
        _unitLoanOf(pDec, cDec, cap, 1_000, 2_000);
    }

    function _unitLoanOf(uint8 pDec, uint8 cDec, uint16 cap, uint256 principal, uint256 collateral) internal {
        principalAsset = new ERC20Mock("PrincipalU", "PRINU", pDec);
        collateralAsset = new ERC20Mock("CollateralU", "COLLU", cDec);
        uint256 coll = collateral * 10 ** cDec;
        collateralAsset.mint(borrowerVault, coll);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrowerEoa, address(collateralAsset), coll
        );
        _price(address(principalAsset), 1e8);
        _price(address(collateralAsset), 1e8);
        principalAsset.mint(address(adapter1), 10_000 * 10 ** pDec);
        _scaffold(true);
        LibVaipakam.Loan memory l = _withCap(cap);
        l.principal = principal * 10 ** pDec;
        l.collateralAmount = coll;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
    }

    function _wholeUnitLoan(uint16 cap) internal {
        _unitLoan(0, 0, cap);
    }

    /// @dev Collateral with 18 decimals against principal with none: the
    ///      least sale is found however far the closed form falls short in
    ///      collateral units.
    function test_7_reduceSizesAcrossDecimals() public {
        _unitLoan(0, 18, 7000);
        _set(REDUCE, 1.1e18, 1.15e18, 100, false);
        _price(address(collateralAsset), 0.64e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        // Pay 0.64 principal units per whole collateral token, less 1%.
        adapter1.setTokenPrice(address(collateralAsset), 64);
        adapter1.setTokenPrice(address(principalAsset), 100e18);
        adapter1.setOutputMultiplierBps(9900);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.15e18, "target reached");
    }

    /// @dev Whole units again, at a higher target: a route delivering about its floor still
    ///      reaches the target.
    function test_7_reduceReachesTheTargetInWholeUnits() public {
        _wholeUnitLoan(8000);
        _set(REDUCE, LEVEL, 1.25e18, 100, false);
        _fall();
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        adapter1.setOutputMultiplierBps(6732);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.25e18, "target reached");
    }

    /// @dev The rounded result is not monotone in the sale (here 12 reaches
    ///      the target, 13 does not, 14 does): the least is still found.
    function test_7_reduceFindsTheLeastSaleThoughRoundingIsNotMonotone() public {
        _unitLoanOf(0, 0, 8000, 11, 20);
        _set(REDUCE, LEVEL, 1.5e18, 100, false);
        _price(address(collateralAsset), 0.75e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        assertEq(pv.collateralToSell, 12, "the least sale");
        adapter1.setOutputMultiplierBps(7425);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.5e18, "target reached");
    }

    /// @dev Coarse units: the conservative bound asks for the whole debt, yet
    ///      a smaller sale reaches the target, so the loan stays open.
    function test_7_reduceStaysPartialWhenTheBoundAsksForAll() public {
        _unitLoanOf(0, 0, 8000, 7, 7);
        _price(address(collateralAsset), 2e8);
        _set(REDUCE, 1.4e18, 1.5e18, 100, false);
        _price(address(collateralAsset), 1.5e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE, "stays a reduction");
        assertEq(pv.collateralToSell, 4, "the least sale");
    }

    /// @dev No per-asset opening limit: the reduction runs to its target.
    function test_7_reduceRunsWithoutAnOpeningLimit() public {
        _unitLoan(18, 18, 10_000);
        _set(REDUCE, LEVEL, 1.3e18, 100, false);
        _fall();
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        adapter1.setTokenPrice(address(collateralAsset), 68);
        adapter1.setTokenPrice(address(principalAsset), 100);
        adapter1.setOutputMultiplierBps(9900);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.3e18, "target reached");
    }

    /// @dev One coarse collateral unit: no partial sale exists, so the
    ///      reduction closes the loan rather than skipping.
    function test_7_reduceClosesWhenNoPartialSaleExists() public {
        _unitLoanOf(0, 0, 8000, 1_000, 1);
        _price(address(collateralAsset), 1_600e8);
        _set(REDUCE, LEVEL, 1.3e18, 100, false);
        _price(address(collateralAsset), 1_400e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, CLOSE, "closes instead");
        adapter1.setTokenPrice(address(collateralAsset), 1_400);
        adapter1.setTokenPrice(address(principalAsset), 1);
        adapter1.setOutputMultiplierBps(9900);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "closed");
    }

    /// @dev Whole units, a 95% threshold, a 0.01 margin and a 10% tolerance:
    ///      the target sits close to what a sale can lift, so the gap between
    ///      the necessary and the safe sale is wide. Setting holds it within
    ///      the checks a run makes, so the least sale is still found.
    function _fineGovernance(uint256 collateral) internal {
        _unitLoanOf(0, 0, 10_000, 1_000, collateral);
        LibVaipakam.Loan memory l = _loan();
        l.liquidationLtvBpsAtInit = 9500;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        StandingInstructionFacet(address(diamond)).setStandingInstructionConfig(
            LibVaipakam.StandingInstructionConfig(0, 0, 0, 0.01e18, 0)
        );
        ConfigFacet(address(diamond)).setMaxSwapToRepaySlippageBps(1000);
    }

    function test_7_reduceFindsTheLeastSaleUnderFineSettings() public {
        _fineGovernance(11_210);
        _price(address(collateralAsset), 0.2e8);
        _set(REDUCE, 1.07e18, 1.08e18, 1000, false);
        _price(address(collateralAsset), 0.1e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        assertLe(pv.collateralToSell, 6_900, "not the conservative bound");
        adapter1.setTokenPrice(address(collateralAsset), 10);
        adapter1.setTokenPrice(address(principalAsset), 100);
        adapter1.setOutputMultiplierBps(9000);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.08e18, "target reached");
    }

    /// @dev Whole units, 155 principal against 215 collateral at 1.05, a 75%
    ///      threshold, no opening limit, target 1.96 and 1% tolerance: the
    ///      gap between the necessary and the safe sale is wider than the
    ///      bound's own estimate by its rounded endpoints, and the least sale
    ///      (at most 110, where the closed form asks for 112) is still found.
    function test_7_reduceFindsTheLeastSaleAcrossRoundedEndpoints() public {
        _unitLoanOf(0, 0, 10_000, 155, 215);
        LibVaipakam.Loan memory l = _loan();
        l.liquidationLtvBpsAtInit = 7500;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _price(address(collateralAsset), 1.2e8);
        _set(REDUCE, 1.1e18, 1.96e18, 100, false);
        _price(address(collateralAsset), 1.05e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        assertLe(pv.collateralToSell, 110, "the least sale, not the closed form's 112");
    }

    function test_7_reduceTooFineToSizeIsRefused() public {
        _fineGovernance(11_210);
        _price(address(collateralAsset), 0.2e8);
        vm.prank(borrowerEoa);
        vm.expectPartialRevert(ExitInstructionFacet.ExitReductionTooFine.selector);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(REDUCE, false, 1000, 1.06e18, 1.07e18));
        // The close form, a lower tolerance or a higher target is accepted.
        _set(CLOSE, 1.06e18, 0, 1000, false);
        _set(REDUCE, 1.06e18, 1.07e18, 300, false);
    }

    /// @dev A sale reaching the target exactly on the risk read's figures is
    ///      the least: whole units, 10 principal against 14 collateral at
    ///      par, target 1.7. Selling 8 leaves 3 against 6, exactly 1.7.
    function test_7_reduceTakesASaleReachingTheTargetExactly() public {
        _unitLoanOf(0, 0, 8000, 10, 14);
        _price(address(collateralAsset), 1.2e8);
        _set(REDUCE, LEVEL, 1.7e18, 100, false);
        _price(address(collateralAsset), 1e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        assertEq(pv.collateralToSell, 8, "the least sale");
    }

    function test_7_reduceReachesALowTargetInWholeUnits() public {
        _wholeUnitLoan(7000);
        _set(REDUCE, 1.1e18, 1.15e18, 100, false);
        _price(address(collateralAsset), 0.64e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE);
        // Deliver 0.64 x 0.99 per unit: the floor, give or take one unit.
        adapter1.setOutputMultiplierBps(6336);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertGe(_hf(), 1.15e18, "target reached");
    }

    /// @dev Past the due date, inside grace, the partial route takes the late
    ///      fee on the principal it retires out of the same proceeds, so the
    ///      sizing must count it: 1,000 principal against 1,280 collateral,
    ///      target 1.15, tolerance 1%, a route delivering its floor. The
    ///      loan still ends at its target.
    function _reduceAfterDueDate(uint256 lateBy) internal {
        _unitLoanOf(18, 18, 7000, 1_000, 1_280);
        // Set while healthy (collateral at 1.10), then the price falls to par.
        _price(address(collateralAsset), 1.1e8);
        _set(REDUCE, 1.1e18, 1.15e18, 100, false);
        LibVaipakam.Loan memory l = _loan();
        vm.warp(uint256(l.startTime) + uint256(l.durationDays) * 1 days + lateBy);
        _price(address(collateralAsset), 1e8);
        LibTestCalmPair.checkpoint(address(diamond), address(collateralAsset), address(principalAsset));
        uint256 feeBps = LibVaipakam.lateFeeBpsAt(uint256(l.startTime) + uint256(l.durationDays) * 1 days, block.timestamp);
        assertGt(feeBps, 0, "fixture: the late fee runs");

        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "due");
        assertEq(pv.form, REDUCE, "a partial sale carries it");
        adapter1.setOutputMultiplierBps(9900);
        vm.recordLogs();
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        LibVaipakam.Loan memory after_ = _loan();
        assertEq(uint256(after_.status), uint256(LibVaipakam.LoanStatus.Active), "stays open");
        assertEq(after_.collateralAmount, l.collateralAmount - pv.collateralToSell, "sold the planned amount");
        assertGe(_hf(), 1.15e18, "target reached");

        // The route charged the late fee on the principal it retired.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256("PartialRepayLateFee(uint256,uint256,uint256,uint256)");
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic) {
                (uint256 retired, uint256 fee,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
                assertEq(retired, l.principal - after_.principal, "the retired principal");
                assertEq(fee, (retired * feeBps) / 10_000, "fee on the retired principal");
                seen = true;
            }
        }
        assertTrue(seen, "late fee stated");
    }

    function test_7_reduceAfterDueDate_countsTheLateFee() public {
        _reduceAfterDueDate(1 hours); // 1% on the first day
    }

    function test_7_reduceAfterDueDate_secondDay() public {
        _reduceAfterDueDate(1 days + 1 hours);
    }

    function test_7_reduceRefusedWithoutPartialRepay() public {
        _scaffold(false);
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionFacet.ExitInstructionNotOffered.selector, LOAN));
        _set(REDUCE, LEVEL, 1.3e18, 0, false);
    }

    function test_7_reduceThatRetiresAllPrincipalCloses() public {
        _scaffold(true);
        // Smallest partial = 99% of the principal: the reduction would retire
        // all of it, so it closes instead.
        TestMutatorFacet(address(diamond)).setMinPartialBpsRaw(address(principalAsset), 9900);
        _set(REDUCE, LEVEL, 1.3e18, 0, false);
        _fall();
        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.form, CLOSE, "becomes a close");
        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid));
    }

    function _withCap(uint16 cap) internal view returns (LibVaipakam.Loan memory l) {
        l = _loan();
        l.initLtvCapBpsAtInit = cap;
    }

    // ─── 8 — with the collateral top-up ──────────────────────────────

    function test_8_levelMustSitBelowTheTopUp() public {
        _scaffold(false);
        vm.prank(borrowerEoa);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            0, LOAN, StandingInstructionFacet.InstructionInput(1.22e18, 1.5e18, false, false, 0)
        );
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ExitLevelNotBelowTopUp.selector, LEVEL, uint64(1.22e18))
        );
        _set(CLOSE, LEVEL, 0, 0, false);
        _set(CLOSE, 1.15e18, 0, 0, false);
        // And the other way: a top-up trigger too close above the exit level.
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ExitLevelNotBelowTopUp.selector, uint64(1.15e18), uint64(1.18e18))
        );
        vm.prank(borrowerEoa);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            0, LOAN, StandingInstructionFacet.InstructionInput(1.18e18, 1.5e18, false, false, 0)
        );
    }

    // ─── 9 — setting below the level ─────────────────────────────────

    function test_9_settingWhileBelowTheLevelIsRefused() public {
        _scaffold(false);
        _price(address(collateralAsset), 0.68e8);
        vm.expectPartialRevert(ExitInstructionFacet.ExitLevelAboveHealth.selector);
        _set(CLOSE, LEVEL, 0, 0, false);
    }

    // ─── 10 — the instruction follows the wallet ─────────────────────

    function test_10_positionTransferSkipsTheOldHoldersInstruction() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        uint256 b = _b();
        assertGt(b, 0, "the setting opened a borrowing");
        LibTestPositionNFT.move(address(diamond), LOAN * 2, address(0xD00D));
        assertEq(_b(), 0, "the moved loan no longer counts in it");
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionFacet.ExitInstructionNotSet.selector, LOAN, CLOSE));
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(_xs().getExitInstruction(b).owner, borrowerEoa, "the setting stays the old owner's borrowing's");
    }

    // ─── 11 — protected accounts: loosening waits, tightening does not ─

    /// @dev Protected mode as the borrower's vault reports it (the vault is
    ///      the only writer of that record), with a one-day delay.
    function _protect() internal {
        vm.mockCall(
            borrowerVault,
            abi.encodeWithSignature("protectionCore()"),
            abi.encode(true, false, uint32(1 days), borrowerEoa, false)
        );
        vm.mockCall(borrowerVault, abi.encodeWithSignature("protectionLockCount()"), abi.encode(uint64(0)));
    }

    function test_11_protectedLooseningWaitsTighteningIsImmediate() public {
        _scaffold(true);
        _protect();
        // Setting from nothing waits.
        _set(CLOSE, LEVEL, 0, 100, false);
        ExitInstructionSettingsFacet.ExitInstructionView memory v = _view();
        assertEq(v.inForce.form, 0, "nothing in force yet");
        assertEq(v.pendingAt, uint64(vm.getBlockTimestamp() + 1 days), "waits the delay");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        assertEq(_view().inForce.levelHf, LEVEL, "in force once the wait ends");

        // Each loosening waits, and the old settings stay in force meanwhile.
        ExitInstructionSettingsFacet.ExitInput[5] memory loosen = [
            ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 100, 1.25e18, 0), // higher level
            ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 200, LEVEL, 0), // looser tolerance
            ExitInstructionSettingsFacet.ExitInput(CLOSE, true, 100, LEVEL, 0), // fast market on
            ExitInstructionSettingsFacet.ExitInput(REDUCE, false, 100, LEVEL, 1.3e18), // another form
            ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 100, LEVEL, 0) // placeholder, replaced below
        ];
        for (uint256 i; i < 4; ++i) {
            vm.prank(borrowerEoa);
            _xs().setExitInstruction(0, LOAN, loosen[i]);
            v = _view();
            assertGt(v.pendingAt, 0, "loosening waits");
            assertEq(v.inForce.levelHf, LEVEL, "old level in force");
            assertEq(v.inForce.toleranceBps, 100, "old tolerance in force");
            assertFalse(v.inForce.actInFastMarket, "calm wait still in force");
            assertEq(v.inForce.form, CLOSE, "old form in force");
        }

        // A tightening is immediate and drops the waiting change.
        _set(CLOSE, 1.15e18, 0, 80, false);
        v = _view();
        assertEq(v.pendingAt, 0, "nothing waits");
        assertEq(v.inForce.levelHf, 1.15e18, "lower level now");
        assertEq(v.inForce.toleranceBps, 80, "tighter tolerance now");

        // Raising a reduction's target waits; lowering it does not.
        vm.warp(vm.getBlockTimestamp() + 1);
        _set(REDUCE, 1.15e18, 1.3e18, 80, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _set(REDUCE, 1.15e18, 1.4e18, 80, false);
        assertGt(_view().pendingAt, 0, "higher target waits");
        _set(REDUCE, 1.15e18, 1.25e18, 80, false);
        assertEq(_view().pendingAt, 0, "lower target is immediate");

        // Clearing is immediate.
        uint256 b = _b();
        vm.prank(borrowerEoa);
        _xs().clearExitInstruction(b);
        assertEq(_view().inForce.form, 0);
    }

    function test_11_lockedAccountFreezesIt() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        vm.mockCall(
            borrowerVault,
            abi.encodeWithSignature("protectionCore()"),
            abi.encode(true, true, uint32(1 days), borrowerEoa, false)
        );
        vm.mockCall(borrowerVault, abi.encodeWithSignature("protectionLockCount()"), abi.encode(uint64(1)));
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(
            LOAN, 4, LibStandingInstructions.SKIP_ACCOUNT_LOCKED, 0, runner
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
    }

    /// @dev The exit a replaced wallet set is skipped when anyone runs it,
    ///      with no lock on the account.
    /// @custom:spec VLT-455 extra
    function test_11_replacedAccount_exitOfTheOldWalletIsSkipped() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        LibTestProtection.mockReplaced(address(diamond), borrowerEoa, makeAddr("newController"));
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(
            LOAN, 4, LibStandingInstructions.SKIP_ACCOUNT_LOCKED, 0, runner
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "nothing sold");
    }

    /// @dev A lock of the position tokens alone holds the exit too: it is
    ///      skipped by name, no raise is taken, and it runs after the unlock.
    function test_11_tokensLockedAlone_skipped_thenRunsAfterTheUnlock() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        uint256 open = vm.snapshotState();
        vm.prank(borrowerEoa);
        LibTestPositionNFT.core(address(diamond)).lock();
        // No delay is set on this account; the raise is refused all the same.
        vm.prank(borrowerEoa);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrowerEoa));
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 0, LEVEL + 1, 0));
        _set(CLOSE, LEVEL - 1, 0, 0, false);
        vm.revertToState(open);

        _fall();
        adapter1.setOutputMultiplierBps(6800);
        open = vm.snapshotState();
        vm.prank(borrowerEoa);
        LibTestPositionNFT.core(address(diamond)).lock();
        assertEq(_x().previewExit(LOAN).skip, LibStandingInstructions.SKIP_ACCOUNT_LOCKED, "the view says why");
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(
            LOAN, 4, LibStandingInstructions.SKIP_ACCOUNT_LOCKED, 0, runner
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "nothing sold");

        // The sale itself refuses too, whatever the skip list says.
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrowerEoa));
        SwapToRepayFacet(address(diamond)).swapToRepayFullByInstruction(
            LOAN, borrowerEoa, _routes(1), 100, type(uint64).max
        );

        vm.revertToState(open);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "it runs with the account open");
    }

    /// @dev Under a lock a loan joins no borrowing that has an instruction
    ///      on, whether the account is protected or not; with none on it does.
    function test_11_gatherUnderTokensLock_onlyIntoABorrowingWithNothingOn() public {
        _scaffold(true);
        _set(CLOSE, LEVEL, 0, 100, false);
        _scaffoldSecond();
        uint256 b = _b();
        vm.prank(borrowerEoa);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrowerEoa);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrowerEoa));
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
        vm.prank(borrowerEoa);
        _xs().clearExitInstruction(b);
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN2), b, "joined a borrowing with nothing on");
    }

    /// @dev A standing instruction alone is enough to refuse the gather.
    function test_11_gatherUnderALock_countsTheStandingInstructions() public {
        _scaffold(true);
        vm.prank(borrowerEoa);
        uint256 b = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
        vm.prank(borrowerEoa);
        StandingInstructionFacet(address(diamond)).setStandingInstructions(
            b, 0, StandingInstructionFacet.InstructionInput(0, 0, false, true, 0)
        );
        _scaffoldSecond();
        _lockState(true, 1);
        _apply();
        vm.prank(borrowerEoa);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrowerEoa));
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
    }

    // ─── 11b — a lock holds what is waiting (protected accounts) ─────

    /// @dev The vault reports `locked` with lock number `count`, and the
    ///      platform applies it (the vault's lock does this in its own
    ///      transaction).
    function _lockState(bool locked, uint64 count) internal {
        vm.mockCall(
            borrowerVault,
            abi.encodeWithSignature("protectionCore()"),
            abi.encode(true, locked, uint32(1 days), borrowerEoa, false)
        );
        vm.mockCall(borrowerVault, abi.encodeWithSignature("protectionLockCount()"), abi.encode(count));
    }

    function _apply() internal {
        ProtectedAccountFacet(address(diamond)).applyProtection(borrowerEoa);
    }

    /// @dev A live CLOSE at LEVEL on a protected account, then a loosening
    ///      (a higher level) waiting the one-day delay.
    function _liveThenLoosen() internal returns (uint256 b) {
        _scaffold(true);
        _protect();
        _set(CLOSE, LEVEL, 0, 100, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _set(CLOSE, 1.25e18, 0, 100, false);
        b = _b();
        assertGt(_view().pendingAt, 0, "the loosening waits");
        assertEq(_view().inForce.levelHf, LEVEL, "old level in force");
    }

    function test_11b_lockBeforeDue_cancelsTheLoosening_unlockDoesNotRevive() public {
        uint256 b = _liveThenLoosen();
        _lockState(true, 1);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.ExitInstructionChangeCancelled(b, borrowerEoa, address(diamond), 0);
        _apply();
        ExitInstructionSettingsFacet.ExitInstructionView memory v = _view();
        assertEq(v.pendingAt, 0, "the waiting change is gone");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertEq(_view().inForce.levelHf, LEVEL, "the old instruction governs past the due time");
        _lockState(false, 1);
        _apply();
        v = _view();
        assertEq(v.pendingAt, 0, "an unlock revives nothing");
        assertEq(v.inForce.levelHf, LEVEL, "the old instruction still governs");
    }

    function test_11b_lockAfterDue_unappliedChangeIsCancelledToo() public {
        uint256 b = _liveThenLoosen();
        // The wait ends, but nothing writes the change before the lock.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _lockState(true, 1);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.ExitInstructionChangeCancelled(b, borrowerEoa, address(diamond), 0);
        _apply();
        ExitInstructionSettingsFacet.ExitInstructionView memory v = _view();
        assertEq(v.pendingAt, 0, "nothing waits");
        assertEq(v.live.levelHf, LEVEL, "a lock ends a change that waited but did not apply");
        _lockState(false, 1);
        _apply();
        assertEq(_view().inForce.levelHf, LEVEL, "and the unlock revives nothing");
    }

    function test_11b_changeAppliedBeforeTheLock_staysLive() public {
        uint256 b = _liveThenLoosen();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        // A tightening of another field writes the matured change first.
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.ExitInstructionChangeApplied(
            b, borrowerEoa, LibVaipakam.ExitSettings(CLOSE, false, 100, 1.25e18, 0), 0
        );
        _set(CLOSE, 1.25e18, 0, 80, false);
        _lockState(true, 1);
        _apply();
        assertEq(_view().live.levelHf, 1.25e18, "an applied change is the live setting, which a lock keeps");
    }

    /// @dev A replacement of the protected account (the owner record moves
    ///      to a new manager) settles the same index: the borrowing's owner
    ///      address is the account, which a replacement never changes.
    function test_11b_replacement_cancelsByTheSameOwnerKey() public {
        uint256 b = _liveThenLoosen();
        address newManager = address(0xBEEF2);
        vm.mockCall(
            borrowerVault,
            abi.encodeWithSignature("protectionCore()"),
            abi.encode(true, false, uint32(1 days), newManager, true)
        );
        vm.mockCall(borrowerVault, abi.encodeWithSignature("protectionLockCount()"), abi.encode(uint64(0)));
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.ExitInstructionChangeCancelled(b, borrowerEoa, address(diamond), 0);
        _apply();
        assertEq(_view().owner, borrowerEoa, "the owner address is unchanged");
        assertEq(_view().pendingAt, 0, "the outgoing manager's waiting change is gone");
    }

    function test_11b_lockedVault_neverPromotesOnRead() public {
        _liveThenLoosen();
        // The vault reports a lock the platform has not applied yet.
        _lockState(true, 1);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertEq(_view().inForce.levelHf, LEVEL, "a waiting change is not in force while locked");
    }

    function test_11b_queueWhileLocked_refused_tighteningStillApplies() public {
        _scaffold(true);
        _protect();
        _set(CLOSE, LEVEL, 0, 100, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        // A later tightening writes the matured setting live (a lock
        // cancels one that only waited).
        _set(CLOSE, LEVEL, 0, 90, false);
        _lockState(true, 1);
        _apply();
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrowerEoa));
        vm.prank(borrowerEoa);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 100, 1.25e18, 0));
        _set(CLOSE, 1.15e18, 0, 80, false);
        assertEq(_view().inForce.levelHf, 1.15e18, "a tightening applies at once under the lock");
    }

    // ─── gathers under a lock ──

    uint256 internal constant LOAN2 = 2;

    /// @dev A second loan of the borrower on the same pair.
    function _scaffoldSecond() internal {
        // #4211: held since LOAN2's start (copied from LOAN's), as above.
        uint256 nowTs = vm.getBlockTimestamp();
        vm.warp(LoanFacet(address(diamond)).getLoanDetails(LOAN).startTime);
        TestMutatorFacet(address(diamond)).mintNFTRaw(lenderEoa, LOAN2 * 2 - 1);
        TestMutatorFacet(address(diamond)).mintNFTRaw(borrowerEoa, LOAN2 * 2);
        vm.warp(nowTs);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        loan.id = LOAN2;
        loan.principal = PRINCIPAL / 4;
        loan.collateralAmount = COLLATERAL / 4;
        loan.lenderTokenId = uint128(LOAN2 * 2 - 1);
        loan.borrowerTokenId = uint128(LOAN2 * 2);
        TestMutatorFacet(address(diamond)).setLoan(LOAN2, loan);
    }

    /// @dev A live exit instruction on LOAN's borrowing, then a gather of
    ///      LOAN2 into it, which waits the delay.
    function _queueGather() internal returns (uint256 b) {
        _scaffold(true);
        _protect();
        _set(CLOSE, LEVEL, 0, 100, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _scaffoldSecond();
        b = _b();
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
        assertEq(BorrowingFacet(address(diamond)).getPendingGather(LOAN2).borrowingId, b, "the gather waits");
    }

    function test_11b_lockAfterQueue_cancelsTheGather_completionRefused() public {
        uint256 b = _queueGather();
        _lockState(true, 1);
        vm.expectEmit(address(diamond));
        emit LibBorrowing.BorrowingGatherCancelled(b, LOAN2, address(diamond));
        _apply();
        assertEq(BorrowingFacet(address(diamond)).getPendingGather(LOAN2).borrowingId, 0, "the entry is gone");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        // Past its due time it cannot complete: the lock cancelled it.
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GatherNotPending.selector, LOAN2));
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).completeGather(LOAN2);
        // The unlock revives nothing.
        _lockState(false, 1);
        _apply();
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GatherNotPending.selector, LOAN2));
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).completeGather(LOAN2);
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN2), 0, "the loan never joined");
    }

    function test_11b_unappliedLock_completionRefused() public {
        _queueGather();
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _lockState(true, 1);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrowerEoa));
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).completeGather(LOAN2);
    }

    function test_11b_gatherWhileLocked_refused() public {
        _scaffold(true);
        _protect();
        _set(CLOSE, LEVEL, 0, 100, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        // A later tightening writes the matured setting live (a lock
        // cancels one that only waited).
        _set(CLOSE, LEVEL, 0, 90, false);
        _scaffoldSecond();
        uint256 b = _b();
        _lockState(true, 1);
        _apply();
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrowerEoa));
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
    }

    function test_11b_regather_keepsOnePlace() public {
        _queueGather();
        // The same loan re-queued does not take a second place.
        uint256 b = _b();
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
        assertEq(BorrowingFacet(address(diamond)).getPendingGather(LOAN2).borrowingId, b);
    }

    // ─── 11c — a gather waits exactly when it loosens for that loan ──
    //
    // The loan gathered is compared with the settings it has now (its own
    // borrowing's, or none): any loosening a direct change would wait for
    // makes the gather wait, whether or not the destination carries an
    // exit instruction, and a gather that only tightens is immediate.

    /// @dev One last date for every set of limits: a later one would loosen.
    uint64 internal constant LAST_DATE = 4_000_000_000;

    /// @dev Renewal limits on `loanId`'s borrowing (opened at first use).
    function _caps(uint256 loanId, uint16 maxRateBps) internal {
        vm.prank(borrowerEoa);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendBorrowerCaps(
            0, loanId, true, 0, maxRateBps, LAST_DATE, 0
        );
    }

    /// @dev An exit instruction on `loanId`'s borrowing, in force once the
    ///      protected delay has passed.
    function _exitOn(uint256 loanId, uint16 tol) internal {
        vm.prank(borrowerEoa);
        _xs().setExitInstruction(0, loanId, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, tol, LEVEL, 0));
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    /// @dev Gather LOAN2 into LOAN's borrowing and report whether it waits.
    function _gatherWaits() internal returns (bool) {
        uint256 b = _b();
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).gather(b, LOAN2);
        uint256 pendingTo = BorrowingFacet(address(diamond)).getPendingGather(LOAN2).borrowingId;
        if (pendingTo == 0) assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN2), b, "joined at once");
        else assertEq(pendingTo, b, "waits to join this borrowing");
        return pendingTo != 0;
    }

    /// @dev Two loans of the borrower; settings are written before protected
    ///      mode is switched on, so they apply at once.
    function _twoLoans() internal {
        _scaffold(true);
        _scaffoldSecond();
    }

    function test_11c_gather_higherHighestRate_waits_noExitInstruction() public {
        _twoLoans();
        _caps(LOAN2, 500);
        uint256 own = BorrowingFacet(address(diamond)).borrowingOf(LOAN2);
        _caps(LOAN, 2000);
        _protect();
        assertEq(_view().live.form, 0, "the destination carries no exit instruction");
        assertTrue(_gatherWaits(), "5% to 20% highest rate waits");
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN2), own, "the loan keeps its old limits meanwhile");
    }

    function test_11c_gather_renewalSwitchedOn_waits() public {
        _twoLoans();
        _caps(LOAN, 500);
        _protect();
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN2), 0, "the loan counts in no borrowing");
        assertTrue(_gatherWaits(), "renewal limits switched on for the loan wait");
    }

    function test_11c_gather_looserExit_waits() public {
        _twoLoans();
        _exitOn(LOAN2, 90);
        _exitOn(LOAN, 100);
        _protect();
        assertTrue(_gatherWaits(), "a wider tolerance waits");
    }

    function test_11c_gather_waitingExitChangeThatLoosens_waits() public {
        _twoLoans();
        _exitOn(LOAN2, 100);
        _exitOn(LOAN, 100);
        _protect();
        // A loosening on the destination waits its own delay; the gathered
        // loan would come under it when it applies.
        vm.prank(borrowerEoa);
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(CLOSE, false, 200, LEVEL, 0));
        assertTrue(_view().pendingAt != 0, "the loosening waits");
        assertTrue(_gatherWaits(), "a gather under a waiting loosening waits");
    }

    function test_11c_gather_waitingRaiseOnDestination_waits() public {
        _twoLoans();
        _caps(LOAN2, 500);
        _caps(LOAN, 500);
        _protect();
        _caps(LOAN, 2000);
        assertTrue(BorrowingFacet(address(diamond)).getBorrowing(_b()).extendCapsPendingAt != 0, "the raise waits");
        assertTrue(_gatherWaits(), "a gather under a waiting raise waits");
    }

    function test_11c_gather_onlyTightens_immediate() public {
        _twoLoans();
        _caps(LOAN2, 2000);
        _exitOn(LOAN2, 100);
        _caps(LOAN, 500);
        _exitOn(LOAN, 90);
        _protect();
        assertFalse(_gatherWaits(), "a lower highest rate and a narrower tolerance apply at once");
    }

    function test_11c_gather_sameSettings_immediate() public {
        _twoLoans();
        _caps(LOAN2, 500);
        _exitOn(LOAN2, 100);
        _caps(LOAN, 500);
        _exitOn(LOAN, 100);
        _protect();
        assertFalse(_gatherWaits(), "nothing loosens");
    }

    function test_11c_gather_unprotected_loosening_immediate() public {
        _twoLoans();
        _caps(LOAN, 2000);
        assertFalse(_gatherWaits(), "no protected delay, no wait");
    }

    // ─── 11d — a direct raise of the renewal limits waits too ────────

    function _capsInForce() internal view returns (LibVaipakam.AutoExtendCaps memory) {
        return AutoLifecycleSettingsFacet(address(diamond)).getAutoExtendBorrowerCaps(LOAN);
    }

    function _pendingCapsAt() internal view returns (uint64) {
        return BorrowingFacet(address(diamond)).getBorrowing(_b()).extendCapsPendingAt;
    }

    function test_11d_higherHighestRate_waitsTheDelay() public {
        _scaffold(true);
        _caps(LOAN, 500);
        _protect();
        _caps(LOAN, 2000);
        assertEq(_capsInForce().maxRateBps, 500, "the old highest rate stays in force");
        assertEq(_pendingCapsAt(), uint64(vm.getBlockTimestamp() + 1 days), "the raise waits the delay");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        assertEq(_capsInForce().maxRateBps, 2000, "in force once the wait ends");
    }

    /// @dev #3828 — a waiting raise is stated when queued, and stated again
    ///      when the record catches up (the next write to the limits).
    function test_11d_raiseQueuedAndApplied_statedByEvent() public {
        _scaffold(true);
        _caps(LOAN, 500);
        _protect();
        uint256 b = _b();
        address owner = BorrowingFacet(address(diamond)).getBorrowing(b).owner;
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.AutoExtendBorrowerCapsChangeQueued(
            b, owner, address(0), _noLimits(), 0, 0
        );
        _caps(LOAN, 2000);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.AutoExtendBorrowerCapsChangeApplied(b, owner, _noLimits(), 0);
        _caps(LOAN, 2000);
    }

    /// @dev #3828 — an owner may have at most `MAX_PENDING_PER_OWNER`
    ///      borrowings with a change waiting; one more is refused by name.
    function test_11d_tooManyWaitingChanges_refused() public {
        _scaffold(true);
        _caps(LOAN, 500);
        _protect();
        address owner = BorrowingFacet(address(diamond)).getBorrowing(_b()).owner;
        // Fill the owner's waiting list (its array length) to the cap.
        bytes32 slot = LibTestStorageSlots.pendingExitChangesLength(owner);
        vm.store(address(diamond), slot, bytes32(LibBorrowing.MAX_PENDING_PER_OWNER));
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibBorrowing.TooManyPendingChanges.selector, owner, LibBorrowing.MAX_PENDING_PER_OWNER
            )
        );
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendBorrowerCaps(
            0, LOAN, true, 0, 2000, uint64(vm.getBlockTimestamp() + 365 days), 0
        );
    }

    function _noLimits() internal pure returns (LibVaipakam.BorrowerExtendLimits memory l) {}

    function test_11d_switchingOn_waitsTheDelay() public {
        _scaffold(true);
        _protect();
        _caps(LOAN, 500);
        assertFalse(_capsInForce().enabled, "nothing in force yet");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        assertTrue(_capsInForce().enabled, "in force once the wait ends");
        assertEq(_capsInForce().maxRateBps, 500);
    }

    function test_11d_lowering_isImmediate_andDropsAWaitingRaise() public {
        _scaffold(true);
        _caps(LOAN, 1000);
        _protect();
        _caps(LOAN, 2000);
        assertTrue(_pendingCapsAt() != 0, "the raise waits");
        _caps(LOAN, 500);
        assertEq(_capsInForce().maxRateBps, 500, "a lower highest rate applies at once");
        assertEq(_pendingCapsAt(), 0, "the waiting raise is gone");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        assertEq(_capsInForce().maxRateBps, 500, "nothing waiting applies later");
    }

    function test_11d_lockCancelsAWaitingRaise() public {
        _scaffold(true);
        _caps(LOAN, 500);
        _protect();
        _caps(LOAN, 2000);
        uint256 b = _b();
        _lockState(true, 1);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibStandingInstructions.AutoExtendBorrowerCapsChangeCancelled(b, borrowerEoa, address(diamond), 0);
        _apply();
        assertEq(_pendingCapsAt(), 0, "the waiting raise is cancelled");
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _lockState(false, 1);
        _apply();
        assertEq(_capsInForce().maxRateBps, 500, "an unlock revives nothing");
    }

    function test_11d_raiseWhileLocked_refused_loweringApplies() public {
        _scaffold(true);
        _caps(LOAN, 1000);
        _protect();
        _lockState(true, 1);
        _apply();
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrowerEoa));
        _caps(LOAN, 2000);
        _caps(LOAN, 500);
        assertEq(_capsInForce().maxRateBps, 500, "a lowering applies under the lock");
    }

    // ─── 12 — a flagged holder ───────────────────────────────────────

    function test_12_flaggedHolderCannotSetButASetOneRuns() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(borrowerEoa, true);
        vm.expectPartialRevert(LibVaipakam.SanctionedAddress.selector);
        _set(CLOSE, 1.15e18, 0, 0, false);
        _fall();
        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "the lender is made whole");
    }

    function test_12_flaggedHoldersReductionRuns() public {
        _scaffold(true);
        _set(REDUCE, LEVEL, 1.25e18, 0, false);
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(borrowerEoa, true);
        _fall();
        adapter1.setOutputMultiplierBps(6800);
        uint256 hfBefore = _hf();
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "stays open");
        assertGt(_hf(), hfBefore, "the reduction ran");
    }

    // ─── 12b — a flagged sender (PLT-065, PLT-066) ───────────────────

    /// @dev Set, below the level and under a list, with a route that pays.
    function _dueUnderList(uint8 form) private returns (MockSanctionsList list) {
        _scaffold(form == REDUCE);
        _set(form, LEVEL, form == REDUCE ? 1.25e18 : 0, 0, false);
        list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        _fall();
        adapter1.setOutputMultiplierBps(6800);
    }

    function _runAs(address who, uint8 form, bool refused) private {
        uint256 pledged = _loan().collateralAmount;
        vm.prank(who);
        if (refused) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, who));
        if (form == REDUCE) _x().runReduce(LOAN, _routes(1), type(uint64).max);
        else _x().runExit(LOAN, _routes(1), type(uint64).max);
        if (refused) {
            assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "still open");
            assertEq(_loan().collateralAmount, pledged, "nothing sold");
        }
    }

    function _flaggedSenders(uint8 form) private {
        MockSanctionsList list = _dueUnderList(form);
        address outsider = makeAddr("flaggedOutsider");
        list.setFlagged(outsider, true);
        _runAs(outsider, form, true);
        list.setFlagged(borrowerEoa, true);
        _runAs(borrowerEoa, form, true);
        _runAs(runner, form, false);
    }

    function _unreadableList(uint8 form) private {
        MockSanctionsList list = _dueUnderList(form);
        address confirmed = makeAddr("confirmedFlagged");
        list.setFlagged(confirmed, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(confirmed);
        list.setRevertOnRead(true);
        _runAs(confirmed, form, true);
        _runAs(runner, form, false);
    }

    function test_12b_exit_flaggedSenderRefused_cleanCallerRuns() public {
        _flaggedSenders(CLOSE);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "closed by a clean caller");
    }

    function test_12b_reduce_flaggedSenderRefused_cleanCallerRuns() public {
        _flaggedSenders(REDUCE);
        assertLt(_loan().collateralAmount, COLLATERAL, "reduced by a clean caller");
    }

    function test_12b_exit_listUnreadable_onlyConfirmedRefused() public {
        _unreadableList(CLOSE);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "open to everyone else");
    }

    function test_12b_reduce_listUnreadable_onlyConfirmedRefused() public {
        _unreadableList(REDUCE);
        assertLt(_loan().collateralAmount, COLLATERAL, "open to everyone else");
    }

    // ─── 15 — a busy loan ────────────────────────────────────────────

    function test_15_busyLoanSkips() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        TestMutatorFacet(address(diamond)).setLoanToOffsetOfferIdRaw(LOAN, 77);
        vm.expectEmit(address(diamond));
        emit ExitInstructionFacet.StandingInstructionSkipped(
            LOAN, 4, LibStandingInstructions.SKIP_LOAN_BUSY, 0, runner
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
    }

    // ─── The instruction entries are the Diamond's own ───────────────

    function test_instructionEntriesAreDiamondOnly() public {
        _scaffold(true);
        vm.expectRevert(SwapToRepayFacet.OnlyDiamondInternal.selector);
        SwapToRepayFacet(address(diamond)).swapToRepayFullByInstruction(
            LOAN, borrowerEoa, _routes(1), 100, type(uint64).max
        );
        vm.expectRevert(SwapToRepayPartialFacet.OnlyDiamondInternal.selector);
        SwapToRepayPartialFacet(address(diamond)).swapToRepayPartialByInstruction(
            LOAN, borrowerEoa, 1 ether, _routes(1), 100, type(uint64).max
        );
    }

    function test_clearIsImmediate() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        uint256 b = _b();
        vm.prank(borrowerEoa);
        _xs().clearExitInstruction(b);
        _fall();
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionFacet.ExitInstructionNotSet.selector, LOAN, CLOSE));
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
    }

    // ─── 18 — a closing network leaves the instruction whole (#3864) ──

    /// @dev The exit instruction asks the Terms part of the opening rule
    ///      alone, like the other standing instructions: its run helps a loan
    ///      end, so while the network is closing the holder can still set it,
    ///      clear it and set it again, and a keeper's run still sells and
    ///      repays. Extends #3864's "standing instructions stay settable while
    ///      closing" to the fourth instruction.
    function test_18_closingNetwork_setRunAndClearStayOpen() public {
        _scaffold(false);
        LegalFacet(address(diamond)).setNetworkClosing(true);
        (bool closing,) = LegalFacet(address(diamond)).getNetworkClosing();
        assertTrue(closing, "closing");

        _set(CLOSE, LEVEL, 0, 0, false);
        uint256 b = _b();
        vm.prank(borrowerEoa);
        _xs().clearExitInstruction(b);
        _set(CLOSE, LEVEL, 0, 0, false);

        _fall();
        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "run while closing");
        (closing,) = LegalFacet(address(diamond)).getNetworkClosing();
        assertTrue(closing, "still closing");
    }

    // ─── 19 — a per-asset pause does not stop the exit ───────────────

    /// @dev The exit is a pre-set repayment from collateral and opens
    ///      nothing, so it follows the manual swap-to-repay route, which a
    ///      per-asset pause leaves open (#3887): with both the lending and the
    ///      collateral asset paused, the preview reports no skip and a run
    ///      sells and repays.
    function test_19_assetPause_exitStillRuns() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        AdminFacet(address(diamond)).pauseAsset(address(principalAsset), LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        AdminFacet(address(diamond)).pauseAsset(address(collateralAsset), LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));

        ExitInstructionFacet.ExitPreview memory pv = _x().previewExit(LOAN);
        assertEq(pv.skip, 0, "no skip under a per-asset pause");
        assertTrue(pv.due, "due");

        adapter1.setOutputMultiplierBps(6800);
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "run under asset pause");
    }

    // ─── Named refusals and announcements (test gap report, #3752) ───

    /// @dev Only the two forms exist; anything else is refused by name.
    function test_settings_unknownFormRefused() public {
        _scaffold(true);
        vm.prank(borrowerEoa);
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionSettingsFacet.ExitFormInvalid.selector, uint8(3)));
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(3, false, 0, LEVEL, 0));
    }

    /// @dev A reduction's target sits between the level plus the margin and
    ///      the governed most; both sides are refused with the bounds.
    function test_settings_reduceTargetOutOfBoundsRefused() public {
        _scaffold(true);
        ExitInstructionSettingsFacet.ExitConfigView memory c = _xs().getExitInstructionConfig();
        uint64 tMin = LEVEL + c.minMarginHf;
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                ExitInstructionSettingsFacet.ExitTargetOutOfBounds.selector, tMin - 1, tMin, c.targetMaxHf
            )
        );
        _xs().setExitInstruction(0, LOAN, ExitInstructionSettingsFacet.ExitInput(REDUCE, false, 0, LEVEL, tMin - 1));
        vm.prank(borrowerEoa);
        vm.expectRevert(
            abi.encodeWithSelector(
                ExitInstructionSettingsFacet.ExitTargetOutOfBounds.selector, c.targetMaxHf + 1, tMin, c.targetMaxHf
            )
        );
        _xs().setExitInstruction(
            0, LOAN, ExitInstructionSettingsFacet.ExitInput(REDUCE, false, 0, LEVEL, c.targetMaxHf + 1)
        );
    }

    /// @dev A setting needs the loan's health factor to compare with the
    ///      level; a health read that fails refuses the setting by name
    ///      rather than letting it stand unchecked.
    function test_settings_unreadableHealthRefused() public {
        _scaffold(true);
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, LOAN), "no read"
        );
        vm.expectRevert(abi.encodeWithSelector(ExitInstructionFacet.ExitHealthUnreadable.selector, LOAN));
        _set(CLOSE, LEVEL, 0, 0, false);
    }

    /// @dev Setting and clearing each say so with the borrowing and owner;
    ///      a loosening on a protected account says it was queued instead.
    function test_settings_setQueuedAndClearedAreAnnounced() public {
        _scaffold(true);
        vm.expectEmit(false, true, false, false, address(diamond));
        emit ExitInstructionSettingsFacet.ExitInstructionSet(
            0, borrowerEoa, address(0), LibVaipakam.ExitSettings(0, false, 0, 0, 0), 0
        );
        _set(CLOSE, LEVEL, 0, 100, false);
        uint256 b = _b();

        _protect();
        vm.expectEmit(true, true, false, false, address(diamond));
        emit ExitInstructionSettingsFacet.ExitInstructionChangeQueued(
            b, borrowerEoa, address(0), LibVaipakam.ExitSettings(0, false, 0, 0, 0), 0, 0
        );
        _set(CLOSE, 1.25e18, 0, 100, false);

        vm.expectEmit(true, true, false, false, address(diamond));
        emit ExitInstructionSettingsFacet.ExitInstructionCleared(b, borrowerEoa, address(0), 0);
        vm.prank(borrowerEoa);
        _xs().clearExitInstruction(b);
    }

    /// @dev The governed bounds: a valid set is announced; a level floor at
    ///      or below 1.0, a ceiling above 2.0, a floor above the ceiling or a
    ///      least tolerance outside its range is refused.
    function test_config_boundsAndAnnouncement() public {
        LibVaipakam.ExitInstructionConfig memory c = LibVaipakam.ExitInstructionConfig(1.05e18, 1.5e18, 60);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ExitInstructionSettingsFacet.ExitInstructionConfigSet(1.05e18, 1.5e18, 60);
        _xs().setExitInstructionConfig(c);

        LibVaipakam.ExitInstructionConfig[4] memory bad = [
            LibVaipakam.ExitInstructionConfig(1e18, 1.5e18, 60),
            LibVaipakam.ExitInstructionConfig(1.05e18, 2e18 + 1, 60),
            LibVaipakam.ExitInstructionConfig(1.6e18, 1.5e18, 60),
            LibVaipakam.ExitInstructionConfig(1.05e18, 1.5e18, 9)
        ];
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(ExitInstructionSettingsFacet.ExitInstructionConfigInvalid.selector);
            _xs().setExitInstructionConfig(bad[i]);
        }
    }

    /// @dev The least tolerance never stands above the manual route's cap,
    ///      whichever of the two is set, and the default stated is the one a
    ///      holder gets: never above that cap.
    function test_config_leastToleranceStaysWithinTheCap() public {
        ConfigFacet cfg = ConfigFacet(address(diamond));
        cfg.setMaxSwapToRepaySlippageBps(80);
        ExitInstructionSettingsFacet.ExitConfigView memory v = _xs().getExitInstructionConfig();
        assertEq(v.toleranceMaxBps, 80);
        assertEq(v.toleranceDefaultBps, 80, "the default follows the cap down");

        vm.expectRevert(ExitInstructionSettingsFacet.ExitInstructionConfigInvalid.selector);
        _xs().setExitInstructionConfig(LibVaipakam.ExitInstructionConfig(1.05e18, 1.5e18, 81));
        _xs().setExitInstructionConfig(LibVaipakam.ExitInstructionConfig(1.05e18, 1.5e18, 80));

        vm.expectRevert(abi.encodeWithSelector(ConfigFacet.SlippageBelowExitTolerance.selector, 79, 80));
        cfg.setMaxSwapToRepaySlippageBps(79);
        cfg.setMaxSwapToRepaySlippageBps(0); // the default cap
        v = _xs().getExitInstructionConfig();
        assertEq(v.toleranceMinBps, 80);
        assertEq(v.toleranceDefaultBps, 100, "the coded default again");
    }

    /// @dev A close run is announced with the loan and its holder.
    function test_run_closeIsAnnounced() public {
        _scaffold(false);
        _set(CLOSE, LEVEL, 0, 0, false);
        _fall();
        adapter1.setOutputMultiplierBps(6800);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit ExitInstructionFacet.ExitInstructionRun(
            LOAN, borrowerEoa, 0, 0, 0, 0, 0, 0, 0, address(0), false, 0, false
        );
        vm.prank(runner);
        _x().runExit(LOAN, _routes(1), type(uint64).max);
    }

    /// @dev A reduction run is announced with the loan and its holder.
    function test_run_reductionIsAnnounced() public {
        _scaffold(true);
        _set(REDUCE, LEVEL, 1.25e18, 0, false);
        _fall();
        adapter1.setOutputMultiplierBps(6800);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit ExitInstructionFacet.ExitReductionRun(
            LOAN, borrowerEoa, 0, 0, 0, 0, 0, 0, 0, address(0), false, 0, false
        );
        vm.prank(runner);
        _x().runReduce(LOAN, _routes(1), type(uint64).max);
    }

    /// @dev The instruction-run sales never take a looser bound than the
    ///      manual route: a tolerance above the route's cap is refused by
    ///      name on both entries (the executor clamps before it calls, so
    ///      this is the entries' own guard).
    function test_instructionSales_refuseAToleranceAboveTheRouteCap() public {
        _scaffold(true);
        uint256 cap = ConfigFacet(address(diamond)).getMaxSwapToRepaySlippageBps();
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayFacet.SlippageAboveRouteCap.selector, cap + 1, cap));
        SwapToRepayFacet(address(diamond)).swapToRepayFullByInstruction(
            LOAN, borrowerEoa, _routes(1), cap + 1, type(uint64).max
        );
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(SwapToRepayPartialFacet.SlippageAboveRouteCap.selector, cap + 1, cap));
        SwapToRepayPartialFacet(address(diamond)).swapToRepayPartialByInstruction(
            LOAN, borrowerEoa, 1, _routes(1), cap + 1, type(uint64).max
        );
    }

    // ─── A waiting gather (#3808) ────────────────────────────────────

    /// @dev The queued gather is announced; completing it early is refused
    ///      with its due time; once due it completes.
    function test_gather_queuedAnnounced_notDueRefused_thenCompletes() public {
        _scaffold(true);
        _protect();
        _set(CLOSE, LEVEL, 0, 100, false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _scaffoldSecond();
        uint256 b = _b();
        uint64 at = uint64(vm.getBlockTimestamp() + 1 days);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit BorrowingFacet.BorrowingGatherQueued(b, LOAN2, borrowerEoa, at);
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).gather(b, LOAN2);

        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GatherNotDue.selector, LOAN2, at));
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).completeGather(LOAN2);

        vm.warp(at);
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).completeGather(LOAN2);
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN2), b, "joined once due");
    }

    /// @dev A waiting gather whose borrower token moved meanwhile is refused
    ///      by name: the gather was asked for by the old holder.
    function test_gather_tokenMovedWhileWaitingRefused() public {
        _queueGather();
        LibTestPositionNFT.move(address(diamond), LOAN2 * 2, address(0xD00D));
        LibTestPositionNFT.move(address(diamond), LOAN2 * 2, borrowerEoa);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.GatherTokenMoved.selector, LOAN2));
        vm.prank(borrowerEoa);
        BorrowingFacet(address(diamond)).completeGather(LOAN2);
    }
}
