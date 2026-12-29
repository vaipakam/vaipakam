// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title BorrowingFacetTest
/// @notice Borrowing A: a borrower's loans on one pair grouped under one set
///         of settings. Opening at first use, gather, separate, prune, the
///         list cap, and the one payment step walking the loans in the order
///         their payments fell due. Design: docs/DesignsAndPlans/BorrowingDesign.md.
contract BorrowingFacetTest is SetupTest {
    uint8 internal constant PAYMENT = 0;

    address internal runner = makeAddr("anyone");
    uint256 internal loanA;
    uint256 internal loanB;

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        loanA = _openLoan(90, LibVaipakam.PeriodicInterestCadence.Monthly);
        loanB = _openLoan(90, LibVaipakam.PeriodicInterestCadence.Monthly);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _bf() internal view returns (BorrowingFacet) {
        return BorrowingFacet(address(diamond));
    }

    function _si() internal view returns (StandingInstructionFacet) {
        return StandingInstructionFacet(address(diamond));
    }

    function _openLoan(uint256 days_, LibVaipakam.PeriodicInterestCadence cadence) internal returns (uint256 loanId) {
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
                durationDays: days_,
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _open(uint256 loanId) internal returns (uint256 b) {
        vm.prank(borrower);
        b = _bf().openBorrowing(loanId);
    }

    function _fund(uint256 b, uint256 amount) internal {
        ERC20Mock(mockERC20).mint(borrower, amount);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), amount);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, PAYMENT, amount);
        vm.stopPrank();
    }

    function _payInterest(uint256 b) internal {
        vm.prank(borrower);
        _si().setStandingInstructions(b, 0, StandingInstructionFacet.InstructionInput(0, 0, true, false, 0));
    }

    function _status(uint256 loanId) internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).status;
    }

    // ─── Opening ──────────────────────────────────────────────────────

    function test_open_atFirstUse_ownedByTheHolder() public {
        assertEq(_bf().borrowingOf(loanA), 0, "an accept opens no borrowing");
        uint256 b = _open(loanA);
        BorrowingFacet.BorrowingView memory v = _bf().getBorrowing(b);
        assertEq(v.owner, borrower);
        assertEq(v.lendingAsset, mockERC20);
        assertEq(v.collateralAsset, mockCollateralERC20);
        assertEq(v.countedLoans.length, 1);
        assertEq(v.countedLoans[0], loanA);
        assertEq(_bf().borrowingOf(loanA), b);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.LoanAlreadyInBorrowing.selector, loanA, b));
        _bf().openBorrowing(loanA);
    }

    function test_open_refusedToAnyoneButTheHolder() public {
        vm.prank(lender);
        vm.expectRevert();
        _bf().openBorrowing(loanA);
        assertEq(_bf().borrowingOf(loanA), 0);
    }

    /// @dev The opening step the settings facets share is the Diamond's own:
    ///      nobody reaches it from outside, the holder included.
    function test_openFor_onlyTheDiamond() public {
        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        _bf().openBorrowingFor(loanA);
        assertEq(_bf().borrowingOf(loanA), 0);
    }

    /// @dev A settings call naming only a loan acts on its borrowing, and
    ///      opens one for a loan in none.
    function test_settingByLoan_opensOrActsOnItsBorrowing() public {
        vm.prank(borrower);
        uint256 b = _si().setStandingInstructions(0, loanA, StandingInstructionFacet.InstructionInput(0, 0, true, false, 0));
        assertEq(_bf().borrowingOf(loanA), b, "opened at first use");
        vm.prank(borrower);
        uint256 again =
            _si().setStandingInstructions(0, loanA, StandingInstructionFacet.InstructionInput(0, 0, false, false, 0));
        assertEq(again, b, "the same borrowing");
    }

    // ─── Gather, separate, prune ──────────────────────────────────────

    function test_gather_thenSeparate() public {
        uint256 b = _open(loanA);
        vm.prank(borrower);
        _bf().gather(b, loanB);
        assertEq(_bf().getBorrowingLoans(b).length, 2, "both count");
        assertEq(_bf().borrowingOf(loanB), b);

        vm.prank(lender);
        vm.expectRevert();
        _bf().separate(loanB);

        vm.prank(borrower);
        _bf().separate(loanB);
        assertEq(_bf().borrowingOf(loanB), 0, "out at once");
        assertEq(_bf().getBorrowingLoans(b).length, 1);
        assertEq(_bf().borrowingDropReason(b, loanB), 3, "never here, now");
    }

    /// @dev While the owner's account is locked, a loan stays in the
    ///      borrowing whose reserve pays it: it is not taken out, and not
    ///      gathered into another, one with no instruction included. One loan
    ///      still open holds the reserve; after the last the owner takes it.
    function test_lockedAccount_loansStay_andTheReserveServesThemToTheLast() public {
        uint256 b = _open(loanA);
        vm.prank(borrower);
        _bf().gather(b, loanB);
        _fund(b, 50 ether);
        uint256 loanC = _openLoan(90, LibVaipakam.PeriodicInterestCadence.Monthly);
        uint256 other = _open(loanC);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        bytes memory stays = abi.encodeWithSelector(LibBorrowing.LockedReservePaysOpenLoan.selector, borrower, b);

        vm.prank(borrower);
        vm.expectRevert(stays);
        _bf().separate(loanA);
        vm.prank(borrower);
        vm.expectRevert(stays);
        _bf().gather(other, loanA);
        assertEq(_bf().getBorrowingLoans(b).length, 2, "both still count");

        ERC20Mock(mockERC20).mint(borrower, 3000 ether);
        vm.prank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanA);
        vm.prank(borrower);
        vm.expectRevert(stays);
        _si().withdrawBorrowingReserve(borrower, b, PAYMENT, 1 ether);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanB);
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, b, PAYMENT, 50 ether);
        assertEq(_paymentReserve(b), 0, "the owner took the reserve back, still locked");
    }

    function _paymentReserve(uint256 b) internal view returns (uint256) {
        return StandingInstructionPlanFacet(address(diamond)).getBorrowingReserve(b, borrower).paymentReserve;
    }

    /// @dev A loan the borrowing's settings cannot run on does not join.
    function test_gather_refusesALoanTheSettingsCannotCarry() public {
        uint256 loanC = _openLoan(90, LibVaipakam.PeriodicInterestCadence.None);
        uint256 b = _open(loanA);
        _payInterest(b);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(StandingInstructionFacet.StandingInstructionNotOffered.selector, loanC, uint8(2))
        );
        _bf().gather(b, loanC);
    }

    function test_prune_dropsAClosedLoan_andAMovedOne() public {
        uint256 b = _open(loanA);
        vm.prank(borrower);
        _bf().gather(b, loanB);

        vm.warp(vm.getBlockTimestamp() + 10 days);
        ERC20Mock(mockERC20).mint(borrower, 2000 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanA);
        vm.stopPrank();
        assertEq(_bf().borrowingDropReason(b, loanA), 1, "closed");

        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(loanB).borrowerTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, makeAddr("buyer"), tokenId);
        assertEq(_bf().borrowingDropReason(b, loanB), 2, "its token moved");

        assertEq(_bf().getBorrowing(b).storedLoans.length, 2, "still stored");
        assertEq(_bf().getBorrowingLoans(b).length, 0, "none counts");
        vm.prank(runner);
        _bf().prune(b);
        assertEq(_bf().getBorrowing(b).storedLoans.length, 0, "anyone prunes");
    }

    // ─── The list cap ─────────────────────────────────────────────────

    function test_cap_isGoverned_andRefusesNewEntriesOnly() public {
        (uint256 cap, uint256 lo, uint256 hi) = _bf().getBorrowingConfig();
        assertEq(cap, 8, "default");
        assertEq(lo, 1);
        assertEq(hi, 16);
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.BorrowingConfigInvalid.selector, uint8(17)));
        _bf().setBorrowingConfig(17);
        vm.prank(lender);
        vm.expectRevert();
        _bf().setBorrowingConfig(2);

        uint256 b = _open(loanA);
        _bf().setBorrowingConfig(1);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingFull.selector, b, uint256(1)));
        _bf().gather(b, loanB);
        assertEq(_bf().getBorrowingLoans(b).length, 1, "lowering never cuts a list");
    }

    // ─── The one payment step over several loans ──────────────────────

    /// @dev Both loans' interest has fallen due: the step pays the one that
    ///      fell due first and skips the next by name once the reserve is
    ///      spent.
    function test_payments_inDueOrder_untilTheReserveRunsOut() public {
        uint256 b = _open(loanA);
        vm.prank(borrower);
        _bf().gather(b, loanB);
        _payInterest(b);
        // The second loan opened a few seconds after the first, so its period
        // ends later; by then both are due.
        vm.warp(LoanFacet(address(diamond)).getLoanDetails(loanB).startTime + 30 days);
        (, , , , , uint256 shortA, ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanA);
        _fund(b, shortA);

        (StandingInstructionPlanFacet.PaymentItem[] memory items, StandingInstructionPlanFacet.WalkSkip[] memory skips) =
            StandingInstructionPlanFacet(address(diamond)).previewPayments(b);
        assertEq(items.length, 1, "one payment the reserve covers");
        assertEq(items[0].loanId, loanA, "the earlier-due payment first");
        assertEq(skips.length, 1);
        assertEq(skips[0].loanId, loanB);
        assertEq(skips[0].reason, 2, "reserve empty");

        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.StandingInstructionSkipped(loanB, 2, 2, 0, runner);
        vm.prank(runner);
        _si().runPayments(b);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanA).interestSettled, shortA, "first paid");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanB).interestSettled, 0, "second skipped");
        assertEq(uint256(_status(loanA)), uint256(LibVaipakam.LoanStatus.Active));
    }

    // ─── Named refusals and announcements (test gap report, #3808) ────

    /// @dev Opening a borrowing announces it and its first loan.
    function test_open_isAnnouncedWithItsFirstLoan() public {
        vm.expectEmit(false, true, false, true, address(diamond));
        emit LibBorrowing.BorrowingOpened(0, borrower, mockERC20, mockCollateralERC20);
        vm.expectEmit(false, true, false, true, address(diamond));
        emit LibBorrowing.BorrowingLoanAdded(0, loanA);
        _open(loanA);
    }

    /// @dev Separating is announced; separating a loan in no borrowing is
    ///      refused by name.
    function test_separate_announced_andALooseLoanRefused() public {
        uint256 b = _open(loanA);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(BorrowingFacet.LoanNotInBorrowing.selector, loanB));
        _bf().separate(loanB);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit BorrowingFacet.BorrowingLoanSeparated(b, loanA, borrower);
        vm.prank(borrower);
        _bf().separate(loanA);
    }

    /// @dev Pruning announces each loan it drops with the reason (1 closed),
    ///      and a borrowing that does not exist is refused by name.
    function test_prune_announcesEachDrop_andAnUnknownBorrowingRefused() public {
        uint256 b = _open(loanA);
        vm.warp(vm.getBlockTimestamp() + 10 days);
        ERC20Mock(mockERC20).mint(borrower, 2000 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanA);
        vm.stopPrank();

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibBorrowing.BorrowingLoanDropped(b, loanA, 1);
        vm.prank(runner);
        _bf().prune(b);

        vm.expectRevert(abi.encodeWithSelector(LibBorrowing.BorrowingUnknown.selector, b + 1));
        _bf().prune(b + 1);
    }

    /// @dev The list cap's setting is announced.
    function test_cap_setIsAnnounced() public {
        vm.expectEmit(true, true, true, true, address(diamond));
        emit BorrowingFacet.BorrowingConfigSet(4);
        _bf().setBorrowingConfig(4);
    }

    /// @dev Funding a reserve is announced with the holder, the kind, the
    ///      asset, the amount and the reserve after it.
    function test_reserveFunding_isAnnounced() public {
        uint256 b = _open(loanA);
        ERC20Mock(mockERC20).mint(borrower, 7 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), 7 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.BorrowingReserveFunded(b, borrower, PAYMENT, mockERC20, 7 ether, 7 ether);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), b, 0, PAYMENT, 7 ether);
        vm.stopPrank();
    }
}
