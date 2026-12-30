// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibInterestPayment, IInterestPaymentHost} from "../src/libraries/LibInterestPayment.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {TreasuryParkFacet} from "../src/facets/TreasuryParkFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {periodicQuote, liquidationQuote, defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibStandingInstructions} from "../src/libraries/LibStandingInstructions.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultRecovery} from "../src/vault/VaultRecovery.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RecoveryClawbackFacet} from "../src/facets/RecoveryClawbackFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

/// @title StandingInstructionTest
/// @notice #3681 — the borrowing reserve and the three standing
///         instructions (keep my loan healthy, pay my interest, repay at the
///         due date), set on the borrowing the loan counts in (Borrowing A).
///         Designs: docs/DesignsAndPlans/StandingInstructionsDesign.md §8 and
///         BorrowingDesign.md.
contract StandingInstructionTest is SetupTest {
    uint256 internal constant LOAN = 1;
    uint256 internal constant ADAPTER_IDX = 1;
    uint256 internal constant TREASURY_BPS = LibVaipakam.TREASURY_FEE_BPS;
    uint8 internal constant PAYMENT = 0;
    uint8 internal constant COLLATERAL = 1;

    MockSwapAdapter internal adapter;
    address internal runner = makeAddr("anyone");
    uint256 internal startTs;
    /// @dev The borrowing the loan counts in, opened in setUp.
    uint256 internal B;

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        adapter = new MockSwapAdapter("periodic");
        ERC20Mock(mockERC20).mint(address(adapter), 1_000_000 ether);
        AdminFacet(address(diamond)).addSwapAdapter(address(adapter));
        _createMonthlyLoan();
        startTs = uint256(_loan().startTime);
        vm.prank(borrower);
        B = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _plan() internal view returns (StandingInstructionPlanFacet) {
        return StandingInstructionPlanFacet(address(diamond));
    }

    function _si() internal view returns (StandingInstructionFacet) {
        return StandingInstructionFacet(address(diamond));
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    function _createMonthlyLoan() internal {
        _createLoan(LibVaipakam.PeriodicInterestCadence.Monthly);
    }

    function _createLoan(LibVaipakam.PeriodicInterestCadence cadence) internal {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: 90,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
                periodicInterestCadence: cadence,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _fund(address who, uint8 kind, uint256 amount) internal {
        address asset = kind == PAYMENT ? mockERC20 : mockCollateralERC20;
        ERC20Mock(asset).mint(who, amount);
        vm.startPrank(who);
        IERC20(asset).approve(address(diamond), amount);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, 0, kind, amount);
        vm.stopPrank();
    }

    function _set(uint64 trigger, uint64 target, bool payInterest, bool repayAtDue, uint32 lead) internal {
        vm.prank(borrower);
        _si().setStandingInstructions(
            B, 0, StandingInstructionFacet.InstructionInput(trigger, target, payInterest, repayAtDue, lead)
        );
    }

    /// @dev A flagged holder may set only the top-up (nothing leaves the
    ///      vault); an interest payment or a repayment at the due date is
    ///      refused. Clearing stays open.
    function test_flaggedHolder_mayOnlySetTheTopUp() public {
        MockSanctionsList list = new MockSanctionsList();
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(borrower, true);

        vm.expectPartialRevert(LibVaipakam.SanctionedAddress.selector);
        _set(0, 0, true, false, 0);
        vm.expectPartialRevert(LibVaipakam.SanctionedAddress.selector);
        _set(0, 0, false, true, 0);
        vm.expectPartialRevert(LibVaipakam.SanctionedAddress.selector);
        _set(1.3e18, 1.5e18, true, false, 0);

        _set(1.3e18, 1.5e18, false, false, 0);
        vm.prank(borrower);
        _si().clearStandingInstructions(B);
    }

    function _view() internal view returns (StandingInstructionPlanFacet.ReserveView memory) {
        return _plan().getBorrowingReserve(B, borrower);
    }

    /// @dev What a full repayment of the loan charges now, read from the
    ///      payment step's own sizing with a reserve large enough to cover it
    ///      (funded and rolled back inside the probe).
    function _repayDue() internal returns (uint256 due) {
        uint256 snap = vm.snapshotState();
        _fund(borrower, PAYMENT, 1e30);
        (StandingInstructionPlanFacet.PaymentItem[] memory items,) = _plan().previewPayments(B);
        for (uint256 i; i < items.length; ++i) {
            if (items[i].loanId == LOAN && items[i].kind == 3) due = items[i].amount;
        }
        vm.revertToState(snap);
        require(due != 0, "no repayment is due now");
    }

    /// @dev Run the one payment step over the borrowing.
    function _pay() internal {
        vm.prank(runner);
        _si().runPayments(B);
    }

    /// @dev The shared setup pins every health-factor read at 2.0 by a
    ///      selector-wide mock; an exact-argument mock for this loan outranks
    ///      it. The top-up is linear in the health factor it reads, so the
    ///      tests assert the collateral it moves, not a re-read figure.
    function _mockHf(uint256 hf) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, LOAN), abi.encode(hf)
        );
    }

    function _lenderHeld() internal view returns (uint256 amount) {
        (, , , , , , amount, ) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, true);
    }

    // ─── 1. The reserve ───────────────────────────────────────────────

    function test_reserve_fundAndWithdrawBothKinds() public {
        (,, uint256 free0,,,) = AutoLifecycleSettingsFacet(address(diamond)).getExtendFunding(LOAN, borrower);
        _fund(borrower, PAYMENT, 30 ether);
        _fund(borrower, COLLATERAL, 400 ether);
        StandingInstructionPlanFacet.ReserveView memory v = _view();
        assertEq(v.paymentReserve, 30 ether);
        assertEq(v.collateralReserve, 400 ether);
        (,, uint256 otherFree,,,) = AutoLifecycleSettingsFacet(address(diamond)).getExtendFunding(LOAN, borrower);
        assertEq(otherFree, free0, "the funded amount is reserved, not added to the free balance");

        // Payout rule (2026-11-19): the reserve becomes free balance in the
        // depositor's own vault; the wallet is untouched.
        uint256 wallet0 = IERC20(mockCollateralERC20).balanceOf(borrower);
        uint256 dep0 = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.BorrowingReserveWithdrawn(B, borrower, COLLATERAL, mockCollateralERC20, 150 ether, 250 ether);
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, B, COLLATERAL, 150 ether);
        assertEq(IERC20(mockCollateralERC20).balanceOf(borrower), wallet0, "wallet untouched");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0) - dep0,
            150 ether,
            "free in the depositor's vault"
        );

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LoanReserveInsufficient.selector, B, borrower, PAYMENT, 31 ether, 30 ether
            )
        );
        _si().withdrawBorrowingReserve(borrower, B, PAYMENT, 31 ether);
    }

    function test_reserve_fundRefusals() public {
        ERC20Mock(mockERC20).mint(lender, 1 ether);
        vm.startPrank(lender);
        IERC20(mockERC20).approve(address(diamond), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingNotOwner.selector, B, lender));
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, 0, PAYMENT, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingNotOwner.selector, B, lender));
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, LOAN, PAYMENT, 1 ether);
        vm.stopPrank();
        vm.prank(borrower);
        vm.expectRevert(StandingInstructionFacet.LoanReserveZeroAmount.selector);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, 0, PAYMENT, 0);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.LoanReserveKindUnknown.selector, uint8(7)));
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, 0, 7, 1 ether);
        vm.prank(borrower);
        vm.expectRevert(LibBorrowing.BorrowingOrLoanRequired.selector);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), B, LOAN, PAYMENT, 1 ether);
    }

    function test_reserve_isNotCollateral_andSurvivesRepayment() public {
        _fund(borrower, COLLATERAL, 500 ether);
        assertEq(_loan().collateralAmount, 5000 ether, "the reserve is not in the loan, so not in its health factor");
        uint256 pledged = CollateralConcentrationFacet(address(diamond)).getConcentration(mockCollateralERC20).pledged;
        assertEq(pledged, 5000 ether, "nor in the pledged total");

        vm.warp(startTs + 20 days);
        ERC20Mock(mockERC20).mint(borrower, 2000 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        vm.stopPrank();
        assertEq(_view().collateralReserve, 500 ether, "the repayment took none of it");
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, B, COLLATERAL, 500 ether);
    }

    // ─── 2. Keep my loan healthy ──────────────────────────────────────

    function test_topUp_bounds() public {
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.TopUpBoundsInvalid.selector, uint64(1.0e18), uint64(1.5e18))
        );
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(1.0e18, 1.5e18, false, false, 0));
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.TopUpBoundsInvalid.selector, uint64(1.3e18), uint64(1.32e18))
        );
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(1.3e18, 1.32e18, false, false, 0));
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.TopUpBoundsInvalid.selector, uint64(1.3e18), uint64(2.1e18))
        );
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(1.3e18, 2.1e18, false, false, 0));
    }

    function test_topUp_movesTheLeastToTarget_thenWaitsTheInterval() public {
        _fund(borrower, COLLATERAL, 3000 ether);
        _set(1.3e18, 1.6e18, false, false, 0);
        uint256 hf0 = 1.2e18;
        _mockHf(hf0);
        uint256 want = (5000 ether * (1.6e18 - hf0) + hf0 - 1) / hf0;

        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertEq(_loan().collateralAmount, 5000 ether + want, "moved the least to the target");
        assertEq(_view().collateralReserve, 3000 ether - want);
        assertGe(((5000 ether + want) * hf0) / 5000 ether, 1.6e18, "back at the target");
        assertLt(((5000 ether + want - 1) * hf0) / 5000 ether, 1.6e18, "and no more than needed");
        assertEq(
            CollateralConcentrationFacet(address(diamond)).getConcentration(mockCollateralERC20).pledged,
            5000 ether + want,
            "now pledged"
        );

        vm.prank(runner);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, B, uint8(1)));
        _si().runCollateralTopUp(B);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertEq(_view().collateralReserve, 0, "clamped by the reserve");
    }

    /// @dev #3887 — funding a reserve and the top-up add backing, so the
    ///      per-asset pause leaves them open whichever of the loan's assets is
    ///      paused; only the protocol-wide pause skips the instruction.
    function test_assetPause_leavesReservesAndTopUpOpen_protocolPauseSkips() public {
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        AdminFacet(address(diamond)).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        _fund(borrower, COLLATERAL, 3000 ether);
        _fund(borrower, PAYMENT, 10 ether);
        assertEq(_view().paymentReserve, 10 ether, "the payment reserve was funded under the pause");
        _set(1.3e18, 1.6e18, false, false, 0);
        _mockHf(1.2e18);
        (StandingInstructionPlanFacet.TopUpItem[] memory ups, StandingInstructionPlanFacet.WalkSkip[] memory skips) =
            _plan().previewCollateralTopUp(B);
        assertEq(skips.length, 0, "the view states no skip under the asset pause");
        assertEq(ups.length, 1, "the top-up is due");

        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertGt(_loan().collateralAmount, 5000 ether, "the top-up ran under the asset pause");

        uint256 coll = _loan().collateralAmount;
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        AdminFacet(address(diamond)).pause();
        (, skips) = _plan().previewCollateralTopUp(B);
        assertEq(skips.length, 1, "the view states the skip");
        assertEq(skips[0].reason, 6, "the protocol pause still skips");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionSkipped(LOAN, 1, 6, 0, runner);
        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertEq(_loan().collateralAmount, coll, "nothing moved while the protocol is paused");
    }

    function test_topUp_refusedAboveTrigger_andOffWhenUnset() public {
        vm.prank(runner);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.StandingInstructionNotSet.selector, B, uint8(1))
        );
        _si().runCollateralTopUp(B);
        _fund(borrower, COLLATERAL, 10 ether);
        _set(1.3e18, 1.6e18, false, false, 0);
        vm.prank(runner);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, B, uint8(1)));
        _si().runCollateralTopUp(B);
    }

    /// @dev While the list cannot be read, the top-up is skipped for an owner
    ///      confirmed flagged earlier and runs for any other.
    function test_topUp_outage_skippedOnlyForAConfirmedOwner() public {
        _fund(borrower, COLLATERAL, 3000 ether);
        _set(1.3e18, 1.6e18, false, false, 0);
        _mockHf(1.2e18);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet p = ProfileFacet(address(diamond));
        p.setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        p.refreshSanctionsFlag(borrower);
        m.setRevertOnRead(true);
        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertEq(_loan().collateralAmount, 5000 ether, "nothing moved");

        m.setRevertOnRead(false);
        m.setFlagged(borrower, false);
        p.refreshSanctionsFlag(borrower);
        m.setRevertOnRead(true);
        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertGt(_loan().collateralAmount, 5000 ether, "the top-up ran");
    }

    /// @dev The top-up stands in for adding collateral, which a flagged
    ///      holder may not do: it is skipped by name and moves nothing.
    function test_topUp_skippedWhileTheOwnerIsSanctioned() public {
        _fund(borrower, COLLATERAL, 3000 ether);
        _set(1.3e18, 1.6e18, false, false, 0);
        _mockHf(1.2e18);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);

        (StandingInstructionPlanFacet.TopUpItem[] memory ups, StandingInstructionPlanFacet.WalkSkip[] memory skips) =
            _plan().previewCollateralTopUp(B);
        assertEq(ups.length, 0, "no top-up while flagged");
        assertEq(skips.length, 1, "the view states the skip");
        assertEq(skips[0].reason, 10, "by name");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionSkipped(LOAN, 1, 10, 0, runner);
        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertEq(_loan().collateralAmount, 5000 ether, "nothing moved");
        assertEq(_view().collateralReserve, 3000 ether, "the reserve is intact");

        m.setFlagged(borrower, false);
        vm.prank(runner);
        _si().runCollateralTopUp(B);
        assertGt(_loan().collateralAmount, 5000 ether, "runs once cleared");
    }

    // ─── 3. Pay my interest ───────────────────────────────────────────

    function test_interest_notBeforePeriodEnd() public {
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        vm.prank(runner);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, B, uint8(2)));
        _si().runPayments(B);
    }

    function test_interest_fullPayment_closesPeriodOnce_andBooksLikeAnyInterest() public {
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        vm.warp(startTs + 30 days);
        (, , , , , uint256 shortfall, ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        uint256 cut = (shortfall * TREASURY_BPS) / 10_000;
        uint256 treasury0 = IERC20(mockERC20).balanceOf(address(diamond));
        uint64 checkpoint0 = _loan().lastPeriodicInterestSettledAt;
        uint256 reservePart0 = TreasuryFeeFacet(address(diamond)).getReservePartHeldByTreasury(mockERC20);
        // The treasury share is an interest fee: split at the interest floor
        // (rounded up, capped at half the loan's share), the rest the reserve's.
        uint256 floor = (shortfall * LibVaipakam.FEE_FLOOR_INTEREST_BPS_DEFAULT + 9_999) / 10_000;
        uint256 halfShare = (shortfall * TREASURY_BPS) / 20_000;
        if (halfShare < floor) floor = halfShare;

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibInterestPayment.InterestPaymentBooked(
            LOAN, LibInterestPayment.SOURCE_PAYMENT_RESERVE, mockERC20, shortfall, shortfall, shortfall - cut, cut, shortfall
        );
        _pay();

        LibVaipakam.Loan memory l = _loan();
        assertEq(l.lastPeriodicInterestSettledAt, checkpoint0 + 30 days, "the period closed, once");
        assertEq(l.interestSettled, shortfall, "the gross counts as settled");
        assertEq(_lenderHeld(), shortfall - cut, "the lender's net, held");
        assertEq(IERC20(mockERC20).balanceOf(address(diamond)) - treasury0, cut, "the treasury share");
        assertEq(
            TreasuryFeeFacet(address(diamond)).getReservePartHeldByTreasury(mockERC20) - reservePart0,
            cut - floor,
            "the share is split at the interest floor"
        );
        assertGt(cut - floor, 0);
        assertEq(_view().paymentReserve, 50 ether - shortfall);
        assertEq(l.principal, 1000 ether, "no principal moved");

        // The periodic settlement after grace now has nothing to do in this
        // period: the next period is not yet due.
        vm.warp(startTs + 31 days + 1);
        vm.prank(runner);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleNotDue.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, 0, new LibSwap.AdapterCall[](0));
        assertEq(_loan().lastPeriodicInterestSettledAt, checkpoint0 + 30 days, "not advanced twice");
    }

    /// @dev Paying interest stays open to a flagged owner, as repaying does.
    function test_interest_paidWhileTheOwnerIsSanctioned() public {
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        vm.warp(startTs + 30 days);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        uint64 checkpoint0 = _loan().lastPeriodicInterestSettledAt;
        _pay();
        assertEq(_loan().lastPeriodicInterestSettledAt, checkpoint0 + 30 days, "the period closed");
    }

    function test_interest_partialPayment_saleSellsOnlyTheRest() public {
        _fund(borrower, PAYMENT, 3 ether);
        _set(0, 0, true, false, 0);
        vm.warp(startTs + 30 days);
        (, , , , , uint256 shortfall, ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        _pay();
        assertEq(_view().paymentReserve, 0);
        uint64 checkpoint0 = _loan().lastPeriodicInterestSettledAt;
        assertEq(checkpoint0, uint64(startTs), "a part payment leaves the period open");

        vm.warp(startTs + 31 days + 1);
        ForcedSaleFacet.ForcedSalePlan memory p = ForcedSalePreviewFacet(address(diamond)).previewForcedSale(
            LOAN, ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement
        );
        assertEq(p.debt, shortfall - 3 ether, "the sale is sized for the rest only");
        uint256 sellQuote = periodicQuote(address(diamond), LOAN);
        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        vm.prank(runner);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, sellQuote, calls);
        LibVaipakam.Loan memory l = _loan();
        assertEq(l.lastPeriodicInterestSettledAt, checkpoint0 + 30 days, "the sale closed the period once");
        assertEq(l.interestSettled, shortfall, "reserve part and sale part both settled");
        // Lender and treasury are split the same way whichever source paid.
        uint256 netA = 3 ether - (3 ether * TREASURY_BPS) / 10_000;
        uint256 restGross = shortfall - 3 ether;
        uint256 netB = restGross - (restGross * TREASURY_BPS) / 10_000;
        assertEq(_lenderHeld(), netA + netB, "both sources book the lender's net alike");
    }

    function test_interest_skipsWhenReserveEmpty() public {
        _set(0, 0, true, false, 0);
        vm.warp(startTs + 30 days);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionSkipped(LOAN, 2, 2, 0, runner);
        _pay();
        assertEq(_loan().interestSettled, 0, "nothing changed");
    }

    // ─── 4. Repay at the due date ─────────────────────────────────────

    function test_repay_shortReserveDoesNothing_thenRepaysInFull() public {
        _set(0, 0, false, true, 1 hours);
        uint256 maturity = startTs + 90 days;
        vm.warp(maturity - 2 hours);
        vm.prank(runner);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, B, uint8(2)));
        _si().runPayments(B);

        vm.warp(maturity - 1 hours);
        uint256 due = _repayDue();
        _fund(borrower, PAYMENT, 100 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionSkipped(LOAN, 3, 3, due - 100 ether, runner);
        _pay();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "short: nothing changed");
        assertEq(_view().paymentReserve, 100 ether);

        _fund(borrower, PAYMENT, due - 100 ether);
        _pay();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "repaid in full");
        assertEq(_view().paymentReserve, 0, "drew exactly what it charged");
    }

    /// @dev Repaying from the reserve stays open to a flagged owner, and both
    ///      legs are delivered, not set aside.
    function test_repay_paidWhileTheOwnerIsSanctioned() public {
        _set(0, 0, false, true, 1 hours);
        vm.warp(startTs + 90 days - 1 hours);
        _fund(borrower, PAYMENT, _repayDue());
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(borrower, true);
        _pay();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "repaid in full");
        RepayEnd memory e = _end();
        assertEq(e.parkedLender, 0, "the lender's due was delivered");
        assertEq(e.parkedTreasury, 0, "the treasury share was delivered");
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower));
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
    }

    function test_repay_onePlanForTheDueDate() public {
        // Only a loan that pays its interest at the end can be extended.
        _createLoan(LibVaipakam.PeriodicInterestCadence.None);
        vm.prank(borrower);
        B = BorrowingFacet(address(diamond)).openBorrowing(LOAN + 1);
        _set(0, 0, false, true, 0);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(AutoLifecycleSettingsFacet.DueDatePlanExists.selector, 0));
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendBorrowerCaps(
            B, 0, true, 0, 1000, uint64(startTs + 400 days), type(uint256).max
        );
        vm.prank(borrower);
        _si().clearStandingInstructions(B);
        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoExtendBorrowerCaps(
            B, 0, true, 0, 1000, uint64(startTs + 400 days), type(uint256).max
        );
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.DueDatePlanExists.selector, 0));
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(0, 0, false, true, 0));
    }

    // ─── 4b. A refused leg (#3669) ────────────────────────────────────

    struct RepayEnd {
        uint8 status;
        uint256 parkedLender;
        address parkedPayer;
        uint256 parkedTreasury;
        uint256 treasuryBal;
        uint256 lenderClaim;
        uint256 borrowerClaim;
    }

    function _end() internal view returns (RepayEnd memory e) {
        e.status = uint8(_loan().status);
        LibVaipakam.ParkedLeg memory leg = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN);
        e.parkedLender = leg.amount;
        e.parkedPayer = leg.payer;
        (e.parkedTreasury,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(borrower, mockERC20);
        e.treasuryBal = IERC20(mockERC20).balanceOf(address(diamond));
        (, , , , , , e.lenderClaim, ) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, true);
        (, , , , , , e.borrowerClaim, ) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, false);
    }

    /// @dev The reserve repayment and a hand repayment, from the same state,
    ///      with the same leg refused; returns both end states.
    function _reserveVsHand(bool lenderFrozen) internal returns (RepayEnd memory viaReserve, RepayEnd memory byHand) {
        _set(0, 0, false, true, 1 hours);
        vm.warp(startTs + 90 days - 1 hours);
        uint256 due = _repayDue();
        uint256 snap = vm.snapshotState();

        _fund(borrower, PAYMENT, due);
        if (lenderFrozen) {
            vm.mockCallRevert(
                address(diamond),
                abi.encodeWithSelector(SettlementLegFacet.vaultLegToStoredLender.selector),
                "frozen lender vault"
            );
        } else {
            vm.mockCallRevert(
                address(diamond),
                abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromVault.selector),
                "frozen treasury"
            );
        }
        _pay();
        vm.clearMockedCalls();
        viaReserve = _end();
        assertEq(_view().paymentReserve, 0, "the reserve is reduced by the full amount");

        vm.revertToState(snap);
        ERC20Mock(mockERC20).mint(borrower, due);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), due);
        if (lenderFrozen) {
            vm.mockCallRevert(
                address(diamond),
                abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20From.selector),
                "frozen lender vault"
            );
        } else {
            vm.mockCallRevert(
                address(diamond),
                abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromPayer.selector),
                "frozen treasury"
            );
        }
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        vm.clearMockedCalls();
        byHand = _end();
    }

    function _assertSame(RepayEnd memory a, RepayEnd memory b) internal pure {
        assertEq(a.status, b.status, "loan status");
        assertEq(a.parkedLender, b.parkedLender, "parked lender leg");
        assertEq(a.parkedPayer, b.parkedPayer, "parked in the same vault");
        assertEq(a.parkedTreasury, b.parkedTreasury, "parked treasury share");
        assertEq(a.treasuryBal, b.treasuryBal, "treasury accrual");
        assertEq(a.lenderClaim, b.lenderClaim, "lender claim");
        assertEq(a.borrowerClaim, b.borrowerClaim, "collateral back to the borrower side");
    }

    function test_repay_frozenLenderVault_parksAsAHandRepaymentWould() public {
        (RepayEnd memory r, RepayEnd memory h) = _reserveVsHand(true);
        assertEq(r.status, uint8(LibVaipakam.LoanStatus.Repaid), "the loan closes");
        assertGt(r.parkedLender, 0, "the lender's due parked");
        assertEq(r.parkedPayer, borrower, "in the holder's own vault");
        _assertSame(r, h);
    }

    function test_repay_frozenTreasury_parksAsAHandRepaymentWould() public {
        (RepayEnd memory r, RepayEnd memory h) = _reserveVsHand(false);
        assertEq(r.status, uint8(LibVaipakam.LoanStatus.Repaid), "the loan closes");
        assertGt(r.parkedTreasury, 0, "the treasury share parked");
        assertEq(r.parkedLender, 0, "the lender leg delivered");
        _assertSame(r, h);
    }

    function test_repay_parkedLeg_isNotReserve_andTheLenderClaimPaysIt() public {
        _set(0, 0, false, true, 1 hours);
        vm.warp(startTs + 90 days - 1 hours);
        uint256 due = _repayDue();
        _fund(borrower, PAYMENT, due);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(SettlementLegFacet.vaultLegToStoredLender.selector),
            "frozen lender vault"
        );
        _pay();
        vm.clearMockedCalls();
        uint256 parked = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount;
        assertGt(parked, 0);

        // The depositor's reserve withdrawal cannot reach the parked amount.
        vm.prank(borrower);
        vm.expectRevert();
        _si().withdrawBorrowingReserve(borrower, B, PAYMENT, 1);

        // The lender's later claim pays it, into the lender's vault (#3629).
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        uint256 before = IERC20(mockERC20).balanceOf(lenderVault);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(IERC20(mockERC20).balanceOf(lenderVault) - before, parked, "the claim paid the parked due");
        assertEq(SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).payer, address(0), "released");
    }

    function test_interest_refusedTreasuryShareParks_andThePreviewSizesIt() public {
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        vm.warp(startTs + 30 days);
        (, , , , , uint256 shortfall, ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);

        // The payment step's sizing read names the payment it would make.
        (StandingInstructionPlanFacet.PaymentItem[] memory items, StandingInstructionPlanFacet.WalkSkip[] memory skips) =
            _plan().previewPayments(B);
        assertEq(items.length, 1, "one payment");
        assertEq(skips.length, 0, "no skip");
        assertEq(items[0].loanId, LOAN);
        assertEq(items[0].kind, 2, "interest");
        assertEq(items[0].amount, shortfall, "the period's shortfall");
        assertEq(_plan().paymentSetAside(B), shortfall, "set aside from an extension's charge");

        // #3396 treasury-legs ruling — a treasury that refuses its share no
        // longer stops the payment: the share waits in the stored borrower's
        // vault for the treasury, and the period is paid.
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromDiamond.selector),
            "frozen treasury"
        );
        _pay();
        vm.clearMockedCalls();
        assertEq(_loan().interestSettled, shortfall, "paid with the treasury share parked");
        (uint256 parked,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(_loan().borrower, _loan().principalAsset);
        assertGt(parked, 0, "the treasury share parked");
        assertEq(_plan().paymentSetAside(B), 0, "nothing left to set aside");
    }

    /// A booking that settles less than the payment (a lender delivery that
    /// arrived short) undoes the attempt and is skipped by name: the period is
    /// not credited with interest that never arrived.
    function test_interest_shortBooking_skipsAndCreditsNothing() public {
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        vm.warp(startTs + 30 days);
        (, , , , , uint256 shortfall, ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(LOAN);
        uint64 checkpoint0 = _loan().lastPeriodicInterestSettledAt;

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(IInterestPaymentHost.bookInterestPayment.selector),
            abi.encode(uint256(0), shortfall - 1)
        );
        vm.expectEmit(true, false, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionAttemptFailed(
            LOAN, 2, IVaipakamErrors.TokenDeliveryShort.selector
        );
        _pay();
        vm.clearMockedCalls();

        assertEq(_loan().lastPeriodicInterestSettledAt, checkpoint0, "the period is not credited");
        assertEq(_view().paymentReserve, 50 ether, "nothing drawn");
    }

    // ─── 5. Position transfer ─────────────────────────────────────────

    /// @dev A transferred loan stops counting in its borrowing, so the old
    ///      owner's instructions stop applying to it; the reserve stays the
    ///      depositor's to withdraw.
    function test_transfer_loanLeavesTheBorrowing_andTheReserveStaysTheDepositors() public {
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        address newHolder = makeAddr("newHolder");
        uint256 tokenId = _loan().borrowerTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, newHolder, tokenId);
        vm.warp(startTs + 30 days);
        assertEq(BorrowingFacet(address(diamond)).borrowingOf(LOAN), 0, "the loan no longer counts");
        StandingInstructionPlanFacet.ReserveView memory v = _view();
        assertEq(v.paymentsNow.length, 0, "nothing to pay, seen from the view");
        vm.prank(runner);
        vm.expectRevert(abi.encodeWithSelector(StandingInstructionFacet.NothingToRun.selector, B, uint8(2)));
        _si().runPayments(B);
        // The seller's own lock does not hold a reserve that pays none of
        // its loans any more.
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        _si().clearStandingInstructions(B);
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, B, PAYMENT, 50 ether);
    }

    // ─── The owner's account is locked, replaced or recovered ─────────

    uint32 internal constant DELAY = 2 days;

    /// @dev How the account comes to be held. Open: protected, not locked.
    enum Hold {
        Open,
        OwnerLock,
        SignerLock,
        KeeperLock,
        TokensOnly,
        VaultNotApplied,
        Replaced,
        Recovered
    }

    struct StepEnd {
        uint256 status;
        uint256 principal;
        uint256 collateral;
        uint256 paymentReserve;
        uint256 collateralReserve;
        uint256 interestSettled;
        uint64 checkpoint;
        uint256 lenderHeld;
        uint256 treasury;
        uint256 parkedTreasury;
        uint256 borrowerFree;
    }

    function _pa() internal view returns (ProtectedAccountFacet) {
        return ProtectedAccountFacet(address(diamond));
    }

    /// @dev Protect the borrower's account with one signer in force and a
    ///      keeper that may only lock it.
    function _protectBorrower() internal {
        LibTestProtection.enableWithNfts(address(diamond), borrower, DELAY);
        LibTestProtection.addSigner(address(diamond), borrower, borrower, makeAddr("signer"), DELAY);
        vm.startPrank(borrower);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(makeAddr("lockKeeper"), LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
        vm.stopPrank();
    }

    function _hold(Hold how) internal {
        if (how == Hold.OwnerLock) {
            LibTestProtection.lock(address(diamond), borrower, borrower);
        } else if (how == Hold.SignerLock) {
            LibTestProtection.lock(address(diamond), borrower, makeAddr("signer"));
        } else if (how == Hold.KeeperLock) {
            vm.prank(makeAddr("lockKeeper"));
            _pa().lockVaultFor(borrower);
        } else if (how == Hold.TokensOnly) {
            vm.prank(borrower);
            LibTestPositionNFT.core(address(diamond)).lock();
        } else if (how == Hold.VaultNotApplied) {
            // The vault is locked; nobody has applied it on the platform side.
            LibTestProtection.call(
                address(diamond),
                borrower,
                borrower,
                abi.encodeCall(VaultProtection.lock, (LibTestProtection.direct(borrower)))
            );
        } else if (how == Hold.Replaced) {
            LibTestProtection.propose(address(diamond), borrower, borrower, makeAddr("newWallet"));
            vm.warp(vm.getBlockTimestamp() + DELAY);
            LibTestProtection.completeReplacement(address(diamond), borrower);
        } else if (how == Hold.Recovered) {
            VaipakamVaultImplementation v = LibTestProtection.vaultOf(address(diamond), borrower);
            address named = LibTestProtection.namedRecovery(v);
            vm.prank(borrower);
            v.protect(abi.encodeCall(VaultRecovery.clawback, (named, _twoAssets(), LibTestProtection.direct(borrower))));
        }
    }

    function _twoAssets() internal view returns (VaultOutflowTypes.ClawbackAsset[] memory a) {
        a = new VaultOutflowTypes.ClawbackAsset[](2);
        a[0] = VaultOutflowTypes.ClawbackAsset({kind: VaultOutflowTypes.AssetKind.ERC20, asset: mockERC20, tokenId: 0});
        a[1] = VaultOutflowTypes.ClawbackAsset({
            kind: VaultOutflowTypes.AssetKind.ERC20, asset: mockCollateralERC20, tokenId: 0
        });
    }

    function _stepEnd() internal view returns (StepEnd memory e) {
        LibVaipakam.Loan memory l = _loan();
        e.status = uint256(l.status);
        e.principal = l.principal;
        e.collateral = l.collateralAmount;
        e.paymentReserve = _view().paymentReserve;
        e.collateralReserve = _view().collateralReserve;
        e.interestSettled = l.interestSettled;
        e.checkpoint = l.lastPeriodicInterestSettledAt;
        e.lenderHeld = _lenderHeld();
        e.treasury = IERC20(mockERC20).balanceOf(address(diamond));
        (e.parkedTreasury,) = TreasuryParkFacet(address(diamond)).getParkedTreasury(borrower, mockERC20);
        e.borrowerFree = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockERC20, 0);
    }

    /// @dev Run the step numbered `step` once it is due, reserves funded and
    ///      the instruction set before the account came to be held.
    function _runDueStep(uint8 step) internal returns (StepEnd memory) {
        if (step == 1) {
            vm.warp(startTs + 20 days);
            _mockHf(1.2e18);
            vm.prank(runner);
            _si().runCollateralTopUp(B);
        } else {
            vm.warp(step == 2 ? startTs + 30 days : startTs + 90 days - 1 hours);
            _pay();
        }
        return _stepEnd();
    }

    /// @dev Each of the three steps that only apply the borrowing's own
    ///      reserve, with the account held in the way `how`, ends exactly
    ///      where it ends with the account open.
    function _assertStepsRun(Hold how) internal {
        for (uint8 step = 1; step <= 3; ++step) {
            uint256 clean = vm.snapshotState();
            if (how != Hold.TokensOnly) _protectBorrower();
            _fund(borrower, PAYMENT, 1_100 ether);
            _fund(borrower, COLLATERAL, 3_000 ether);
            if (step == 1) _set(1.3e18, 1.6e18, false, false, 0);
            else if (step == 2) _set(0, 0, true, false, 0);
            else _set(0, 0, false, true, 1 hours);

            StepEnd memory before = _stepEnd();
            uint256 ready = vm.snapshotState();
            StepEnd memory open = _runDueStep(step);
            assertTrue(keccak256(abi.encode(open)) != keccak256(abi.encode(before)), "the step moves something");
            vm.revertToState(ready);
            _hold(how);
            StepEnd memory held = _runDueStep(step);
            // A clawback takes what was free; a step takes none of it.
            if (how == Hold.Recovered) (open.borrowerFree, held.borrowerFree) = (0, 0);
            assertEq(keccak256(abi.encode(held)), keccak256(abi.encode(open)), "the same end as with the account open");
            vm.revertToState(clean);
        }
    }

    function test_held_ownerLock_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.OwnerLock);
    }

    function test_held_signerLock_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.SignerLock);
    }

    function test_held_lockKeeper_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.KeeperLock);
    }

    function test_held_tokensOnly_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.TokensOnly);
    }

    function test_held_vaultLockNotApplied_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.VaultNotApplied);
    }

    function _exitOf(address who) internal view returns (uint8 e) {
        (bool ok, bytes memory ret) =
            address(diamond).staticcall(abi.encodeWithSignature("positionExitOf(address)", who));
        require(ok, "positionExitOf");
        e = abi.decode(ret, (uint8));
    }

    /// @dev The vault's own lock counts at once, and its unlock ends it from
    ///      the same record: nothing stays held after it.
    function test_held_vaultLockNotApplied_isHeld_andTheUnlockEndsIt() public {
        uint8 held = uint8(LibProtectedAccount.PositionExit.Held);
        LibTestProtection.enable(address(diamond), borrower, DELAY);
        uint8 open = _exitOf(borrower);
        assertTrue(open != held, "open before the lock");
        _hold(Hold.VaultNotApplied);
        assertEq(_exitOf(borrower), held, "held from the lock on");
        assertEq(_view().accountSkipNow, 7, "and the view says so");
        LibTestProtection.requestUnlock(address(diamond), borrower, borrower);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        LibTestProtection.applySettings(address(diamond), borrower);
        assertEq(_exitOf(borrower), open, "open again");
        assertEq(_view().accountSkipNow, 0);
    }

    /// @dev What keeps a loan safe or ends it never asks about a lock: the
    ///      holder's repayment and top-up from a wallet, and every forced
    ///      close.
    function test_held_vaultLockNotApplied_repayTopUpAndForcedClosesStayOpen() public {
        _protectBorrower();
        _hold(Hold.VaultNotApplied);
        LibSwap.AdapterCall[] memory calls = new LibSwap.AdapterCall[](1);
        calls[0] = LibSwap.AdapterCall({adapterIdx: ADAPTER_IDX, data: ""});
        uint256 held = vm.snapshotState();

        ERC20Mock(mockCollateralERC20).mint(borrower, 10 ether);
        ERC20Mock(mockERC20).mint(borrower, 2_000 ether);
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), 10 ether);
        vm.stopPrank();
        LibTestSettingsVersion.send(
            address(diamond), borrower, abi.encodeCall(AddCollateralFacet.addCollateral, (LOAN, 10 ether))
        );
        vm.startPrank(borrower);
        assertEq(_loan().collateralAmount, 5_010 ether, "collateral added");
        IERC20(mockERC20).approve(address(diamond), 2_000 ether);
        RepayFacet(address(diamond)).repayLoan(LOAN);
        vm.stopPrank();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "repaid by hand");
        vm.revertToState(held);

        vm.warp(startTs + 31 days + 1);
        uint256 quote = periodicQuote(address(diamond), LOAN);
        vm.prank(runner);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(LOAN, quote, calls);
        assertGt(_loan().interestSettled, 0, "the periodic settlement ran");
        vm.revertToState(held);

        _mockHf(0.9e18);
        quote = liquidationQuote(address(diamond), LOAN);
        vm.prank(runner);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, quote, calls);
        assertTrue(_loan().status != LibVaipakam.LoanStatus.Active, "liquidated");
        vm.revertToState(held);
        _mockHf(2e18);

        vm.warp(startTs + 90 days + 31 days);
        quote = defaultQuote(address(diamond), LOAN);
        vm.prank(runner);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, quote, calls);
        assertTrue(_loan().status != LibVaipakam.LoanStatus.Active, "defaulted");
    }

    function test_held_replaced_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.Replaced);
    }

    function test_held_recovered_theThreeStepsRunAsOpen() public {
        _assertStepsRun(Hold.Recovered);
    }

    /// @dev A short reserve is never made up from the free balance.
    function test_held_shortReserve_leavesTheFreeBalance() public {
        _protectBorrower();
        ERC20Mock(mockERC20).mint(borrower, 2_000 ether);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), 2_000 ether);
        LibTestSettingsVersion.deposit(
            address(diamond), borrower, uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 2_000 ether
        );
        _fund(borrower, PAYMENT, 3 ether);
        _set(0, 0, true, true, 1 hours);
        _hold(Hold.OwnerLock);
        uint256 free = VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockERC20, 0);

        vm.warp(startTs + 30 days);
        _pay();
        assertEq(_loan().interestSettled, 3 ether, "the interest is paid in part");
        assertEq(_view().paymentReserve, 0);

        vm.warp(startTs + 90 days - 1 hours);
        _pay();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Active), "the repayment waits");
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockERC20, 0),
            free,
            "the free balance is untouched"
        );
    }

    /// @dev A treasury share that cannot be delivered parks, as it does with
    ///      the account open.
    function test_held_aRefusedShareParks_asOpen() public {
        _protectBorrower();
        _fund(borrower, PAYMENT, 50 ether);
        _set(0, 0, true, false, 0);
        uint256 ready = vm.snapshotState();
        StepEnd[2] memory ends;
        for (uint256 i; i < 2; ++i) {
            if (i == 1) _hold(Hold.OwnerLock);
            vm.warp(startTs + 30 days);
            vm.mockCallRevert(
                address(diamond), abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromDiamond.selector), "refused"
            );
            _pay();
            vm.clearMockedCalls();
            ends[i] = _stepEnd();
            if (i == 0) vm.revertToState(ready);
        }
        assertGt(ends[0].parkedTreasury, 0, "the share parked");
        assertEq(keccak256(abi.encode(ends[1])), keccak256(abi.encode(ends[0])), "and the same under the lock");
    }

    /// @dev The stored borrower is an earlier holder: the new holder's
    ///      borrowing runs under its own lock as it does open.
    function test_held_newHolderOfAMovedPosition_runsAsOpen() public {
        address holder = makeAddr("holder2");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        uint256 tokenId = _loan().borrowerTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, holder, tokenId);
        vm.prank(holder);
        B = BorrowingFacet(address(diamond)).openBorrowing(LOAN);
        _fund(holder, PAYMENT, 50 ether);
        vm.prank(holder);
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(0, 0, true, false, 0));
        uint256 ready = vm.snapshotState();
        uint256[2] memory settled;
        for (uint256 i; i < 2; ++i) {
            if (i == 1) {
                vm.prank(holder);
                LibTestPositionNFT.core(address(diamond)).lock();
            }
            vm.warp(startTs + 30 days);
            _pay();
            settled[i] = _loan().interestSettled;
            if (i == 0) vm.revertToState(ready);
        }
        assertGt(settled[0], 0, "the interest is paid");
        assertEq(settled[1], settled[0], "and the same under the lock");
    }

    /// @dev The list of steps that go on is closed.
    function test_held_onlyTheThreeStepsAreOnTheList() public pure {
        for (uint256 i; i < 256; ++i) {
            assertEq(LibStandingInstructions.runsFromReserve(uint8(i)), i >= 1 && i <= 3);
        }
    }

    function _expectSetRefused(address who, bytes memory why, uint64 trigger, uint64 target, bool pay, bool repay, uint32 lead)
        internal
    {
        vm.prank(who);
        vm.expectRevert(why);
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(trigger, target, pay, repay, lead));
    }

    /// @dev While held and the loan open: the reserve stays, no instruction
    ///      that pays from it is lowered or cleared, and the loan stays in the
    ///      borrowing, whoever asks.
    function _assertReserveStays() internal {
        address[3] memory who = [borrower, makeAddr("signer"), runner];
        for (uint256 i; i < who.length; ++i) {
            for (uint8 kind; kind < 2; ++kind) {
                vm.prank(who[i]);
                vm.expectRevert(abi.encodeWithSelector(LibBorrowing.LockedReservePaysOpenLoan.selector, borrower, B));
                _si().withdrawBorrowingReserve(borrower, B, kind, 1 ether);
            }
            bytes memory why = i == 0
                ? abi.encodeWithSelector(LibBorrowing.LockedReservePaysOpenLoan.selector, borrower, B)
                : abi.encodeWithSelector(LibBorrowing.BorrowingNotOwner.selector, B, who[i]);
            vm.prank(who[i]);
            vm.expectRevert(why);
            _si().clearStandingInstructions(B);
            vm.prank(who[i]);
            vm.expectRevert(why);
            BorrowingFacet(address(diamond)).separate(LOAN);
            _expectSetRefused(who[i], why, 1.25e18, 1.5e18, true, true, 1 hours);
            _expectSetRefused(who[i], why, 1.3e18, 1.45e18, true, true, 1 hours);
            _expectSetRefused(who[i], why, 1.3e18, 1.5e18, false, true, 1 hours);
            _expectSetRefused(who[i], why, 1.3e18, 1.5e18, true, false, 0);
            _expectSetRefused(who[i], why, 1.3e18, 1.5e18, true, true, 1 hours - 1);
        }
    }

    /// @dev With no loan counting any more: the owner lowers, clears and
    ///      takes the reserve back into the vault, the account still held.
    function _assertReserveFree(bytes memory why) internal {
        _set(1.25e18, 1.45e18, false, false, 0);
        LibVaipakam.BorrowerInstructions memory now_ = _view().instructions;
        assertEq(now_.topUpTriggerHf, 1.25e18, "lowered");
        assertFalse(now_.payInterest || now_.repayAtDue, "switched off");
        _expectSetRefused(borrower, why, 1.25e18, 1.45e18, true, false, 0);
        vm.prank(borrower);
        _si().clearStandingInstructions(B);
        _expectSetRefused(borrower, why, 1.25e18, 1.45e18, false, false, 0);
        uint256 rest = _view().paymentReserve;
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, B, PAYMENT, rest);
        assertEq(_view().paymentReserve, 0, "the reserve is back in the vault");
    }

    /// @dev While held, no part of the instructions may stand higher than it
    ///      did, and none lower while the reserve pays an open loan. The
    ///      reserve then repays that loan, and what is left is the owner's.
    function _assertNoRaise(bytes memory why) internal {
        _expectSetRefused(borrower, why, 1.31e18, 1.5e18, true, true, 1 hours);
        _expectSetRefused(borrower, why, 1.3e18, 1.51e18, true, true, 1 hours);
        _expectSetRefused(borrower, why, 1.3e18, 1.5e18, true, true, 1 hours + 1);
        // One part lower does not pay for another that is higher.
        _expectSetRefused(borrower, why, 1.2e18, 1.51e18, false, true, 1 hours);
        // The same again changes nothing and is accepted.
        _set(1.3e18, 1.5e18, true, true, 1 hours);
        _assertReserveStays();

        // A loan whose failed sale is still being settled is open.
        uint256 snap = vm.snapshotState();
        LibVaipakam.Loan memory l = _loan();
        l.status = LibVaipakam.LoanStatus.FallbackPending;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _assertReserveStays();
        vm.revertToState(snap);

        // More may be put in from the wallet, and the reserve pays the loan.
        if (_view().paymentReserve == 0) _fund(borrower, PAYMENT, 1_200 ether);
        vm.warp(startTs + 90 days - 1 hours);
        _pay();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "the reserve repaid the loan");
        assertGt(_view().paymentReserve, 0);
        _assertReserveFree(why);
    }

    function test_held_vaultLock_settingsAndReserveStay_untilTheLoanEnds() public {
        _protectBorrower();
        _set(1.3e18, 1.5e18, true, true, 1 hours);
        _hold(Hold.OwnerLock);
        _assertNoRaise(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrower));
    }

    function test_held_tokensOnly_settingsAndReserveStay_untilTheLoanEnds() public {
        _set(1.3e18, 1.5e18, true, true, 1 hours);
        _hold(Hold.TokensOnly);
        _assertNoRaise(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
    }

    function test_held_recovered_settingsAndReserveStay_untilTheLoanEnds() public {
        _protectBorrower();
        _fund(borrower, PAYMENT, 1_200 ether);
        _set(1.3e18, 1.5e18, true, true, 1 hours);
        _hold(Hold.Recovered);
        _assertNoRaise(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrower));
    }

    /// @dev The wallet that replaced the owner manages the settings, and the
    ///      steps then run on them.
    function test_held_replaced_theNewWalletRaises_andTheStepRuns() public {
        _protectBorrower();
        _fund(borrower, PAYMENT, 50 ether);
        _hold(Hold.Replaced);
        vm.prank(makeAddr("newWallet"));
        _si().setStandingInstructions(B, 0, StandingInstructionFacet.InstructionInput(0, 0, true, false, 0));
        vm.warp(startTs + 30 days);
        _pay();
        assertGt(_loan().interestSettled, 0, "the interest is paid on the new settings");
        assertEq(_view().accountSkipNow, 7, "the steps outside the list stay stopped");
    }

    function _expectStrangerRefused() internal {
        vm.prank(runner);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.LockedReservePaysOpenLoan.selector, borrower, B));
        _si().withdrawBorrowingReserve(borrower, B, PAYMENT, 1 ether);
    }

    /// @dev While a loan of a recovered account counts, the fallback state
    ///      included, nobody releases the reserve; after the
    ///      last one anyone may, and the sweep moves it on.
    function test_held_recovered_reserveServesTheLoanFirst_thenAnyoneReleasesIt() public {
        _protectBorrower();
        _fund(borrower, PAYMENT, 1_200 ether);
        _set(0, 0, false, true, 1 hours);
        _hold(Hold.Recovered);
        _expectStrangerRefused();

        LibVaipakam.Loan memory l = _loan();
        l.status = LibVaipakam.LoanStatus.FallbackPending;
        uint256 snap = vm.snapshotState();
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        _expectStrangerRefused();
        vm.revertToState(snap);

        vm.warp(startTs + 90 days - 1 hours);
        _pay();
        assertEq(uint256(_loan().status), uint256(LibVaipakam.LoanStatus.Repaid), "the reserve repaid the loan");
        uint256 rest = _view().paymentReserve;
        assertGt(rest, 0);
        vm.prank(runner);
        _si().withdrawBorrowingReserve(borrower, B, PAYMENT, rest);
        address rec = LibTestProtection.recoveryOf(borrower);
        uint256 rec0 = IERC20(mockERC20).balanceOf(rec);
        vm.prank(runner);
        RecoveryClawbackFacet(address(diamond)).sweepRecovered(borrower, _twoAssets());
        assertEq(IERC20(mockERC20).balanceOf(rec) - rec0, rest, "and the rest reaches the recovery address");
    }
}
