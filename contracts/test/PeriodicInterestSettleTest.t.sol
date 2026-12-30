// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MisbehavingPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {periodicQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title PeriodicInterestSettleTest
/// @notice T-034 PR2 — coverage for the settle entry point (just-stamp +
///         not-due guard + kill-switch + sanctions-tier-1 gate) AND the
///         repay-fold's interest-first checkpoint advance. The auto-
///         liquidate path (which requires a working swap try-list) is
///         covered separately in PeriodicInterestAutoLiquidateTest.t.sol
///         once that's wired with the existing 4-DEX failover mock
///         infrastructure.
contract PeriodicInterestSettleTest is SetupTest {
    LibVaipakam.PeriodicInterestCadence constant MONTHLY =
        LibVaipakam.PeriodicInterestCadence.Monthly;

    uint256 internal loanId;
    uint256 internal startTs;

    function setUp() public {
        setupHelper();
        // Enable the feature.
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        // Bump the max offer duration so a 90-day loan with monthly
        // cadence fits without tripping the existing duration cap.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        // Price the lending asset so the loan crosses the threshold —
        // 1000 tokens × $1000 = $1M, well above the $100k default
        // threshold so monthly cadence is permitted.
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        loanId = _createMonthlyLoan(90);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        startTs = uint256(l.startTime);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    function _createMonthlyLoan(uint256 durationDays)
        internal
        returns (uint256 newLoanId)
    {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 1000 ether,
                interestRateBps: 1200, // 12% APR
                collateralAsset: mockCollateralERC20,
                collateralAmount: 5000 ether,
                durationDays: durationDays,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: 1000 ether,
                interestRateBpsMax: 1200,
                collateralAmountMax: 5000 ether,
                periodicInterestCadence: MONTHLY,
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
        return 1;
    }

    function _emptyAdapterCalls()
        internal
        pure
        returns (LibSwap.AdapterCall[] memory)
    {
        return new LibSwap.AdapterCall[](0);
    }

    // ─── Loan struct snapshot at acceptance ──────────────────────────────────

    function testCadenceSnapshottedAtAcceptance() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(l.periodicInterestCadence), uint8(MONTHLY));
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs));
        assertEq(l.interestAccrualStart, SafeCast.toUint64(startTs), "the accrual starts with the loan");
    }

    // ─── previewPeriodicSettle ───────────────────────────────────────────────

    function testPreview_BeforePeriodEnd() public view {
        (
            uint8 cadence,
            uint256 periodEndAt,
            uint256 graceEndsAt,
            uint256 expected,
            uint256 paid,
            uint256 shortfall,
            bool canSettleNow
        ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
        assertEq(cadence, uint8(MONTHLY));
        assertEq(periodEndAt, startTs + 30 days);
        // Monthly cadence → grace slot 1 (< 30d bucket → default 1 day).
        assertEq(graceEndsAt, startTs + 30 days + 1 days);
        // Expected: 1000e18 × 12% × 30/365 ≈ 9.86e18.
        // Computed exactly: 1000e18 * 1200 * 30 / (10000 * 365)
        uint256 expectedCalc = (uint256(1000 ether) * 1200 * 30) /
            (uint256(10_000) * 365);
        assertEq(expected, expectedCalc);
        assertEq(paid, 0);
        assertEq(shortfall, expected);
        assertFalse(canSettleNow);
    }

    function testPreview_AfterGrace() public {
        vm.warp(startTs + 30 days + 1 days + 1);
        (, , , , , , bool canSettleNow) =
            RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
        assertTrue(canSettleNow);
    }

    /// @dev The preview answers what the settlement would: not while the
    ///      platform is paused, nor while periodic settlement is switched off.
    function testPreview_PausedOrSwitchedOff_CannotSettle() public {
        vm.warp(startTs + 30 days + 1 days + 1);
        RepayPeriodicFacet f = RepayPeriodicFacet(address(diamond));
        AdminFacet(address(diamond)).pause();
        (,,,,,, bool can) = f.previewPeriodicSettle(loanId);
        assertFalse(can, "paused");
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        f.settlePeriodicInterest(loanId, 0, _emptyAdapterCalls());
        AdminFacet(address(diamond)).unpause();

        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(false);
        (,,,,,, can) = f.previewPeriodicSettle(loanId);
        assertFalse(can, "switched off");
        vm.expectRevert(IVaipakamErrors.PeriodicInterestDisabled.selector);
        f.settlePeriodicInterest(loanId, 0, _emptyAdapterCalls());

        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.warp(block.timestamp + 1 days);
        (,,,,,, can) = f.previewPeriodicSettle(loanId);
        assertTrue(can, "clear again");
    }

    function testPreview_NoneCadence() public {
        // Manufacture a None-cadence loan via a separate offer.
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 100 ether,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 500 ether,
                durationDays: 30,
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
                amountMax: 100 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 500 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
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
        uint256 noneLoanId = 2;
        (
            uint8 cadence,
            uint256 periodEndAt,
            uint256 graceEndsAt,
            uint256 expected,
            uint256 paid,
            uint256 shortfall,
            bool canSettleNow
        ) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(noneLoanId);
        assertEq(cadence, 0);
        assertEq(periodEndAt, 0);
        assertEq(graceEndsAt, 0);
        assertEq(expected, 0);
        assertEq(paid, 0);
        assertEq(shortfall, 0);
        assertFalse(canSettleNow);
    }

    // ─── nextPeriodCheckpoint ────────────────────────────────────────────────

    function testNextPeriodCheckpoint() public view {
        uint256 next = RepayPeriodicFacet(address(diamond)).nextPeriodCheckpoint(loanId);
        assertEq(next, startTs + 30 days);
    }

    // ─── settlePeriodicInterest revert paths ─────────────────────────────────

    function testSettle_RevertsWhenKillSwitchOff() public {
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(false);
        vm.warp(startTs + 30 days + 1 days + 1);
        uint256 sellQuote = periodicQuote(address(diamond), loanId);
        vm.expectRevert(IVaipakamErrors.PeriodicInterestDisabled.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, sellQuote, _emptyAdapterCalls());
    }

    function testSettle_RevertsBeforeGraceEnd() public {
        vm.warp(startTs + 30 days); // exactly at boundary, before grace
        uint256 sellQuote = periodicQuote(address(diamond), loanId);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleNotDue.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, sellQuote, _emptyAdapterCalls());
    }

    function testSettle_RevertsAtGraceBoundaryMinusOne() public {
        // One second BEFORE grace ends — still NotDue.
        vm.warp(startTs + 30 days + 1 days - 1);
        uint256 sellQuote = periodicQuote(address(diamond), loanId);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleNotDue.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, sellQuote, _emptyAdapterCalls());
    }

    function testSettle_AllowedAtGraceBoundaryExact() public {
        // At the exact grace boundary, settle is allowed (the gate uses
        // strictly-less-than). With empty calls + shortfall > 0 we land
        // on SwapPathRequired — proves the time gate cleared.
        vm.warp(startTs + 30 days + 1 days);
        uint256 sellQuote = periodicQuote(address(diamond), loanId);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleSwapPathRequired.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, sellQuote, _emptyAdapterCalls());
    }

    function testSettle_RevertsForNoneCadence() public {
        // A None-cadence loan can't be settled.
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: 100 ether,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 500 ether,
                durationDays: 30,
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
                amountMax: 100 ether,
                interestRateBpsMax: 500,
                collateralAmountMax: 500 ether,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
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
        uint256 noneLoanId = 2;
        vm.warp(block.timestamp + 30 days + 2 days);
        uint256 sellQuote = periodicQuote(address(diamond), noneLoanId);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleNotApplicable.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(noneLoanId, sellQuote, _emptyAdapterCalls());
    }

    function testSettle_RevertsWithEmptyAdapterCallsOnShortfall() public {
        vm.warp(startTs + 30 days + 1 days + 1);
        // Borrower hasn't paid → shortfall > 0 → empty calls list rejected.
        uint256 sellQuote = periodicQuote(address(diamond), loanId);
        vm.expectPartialRevert(IVaipakamErrors.PeriodicSettleSwapPathRequired.selector);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, sellQuote, _emptyAdapterCalls());
    }

    // ─── settlePeriodicInterest just-stamp path (shortfall == 0) ─────────────

    /// @dev The 12% APR fixture's interest on `principal` over `secs`.
    function _interest(uint256 principal, uint256 secs) internal pure returns (uint256) {
        return (principal * 1200 * secs) / (365 days * 10_000);
    }

    function _repayPartial(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(borrower, 100 ether);
        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), 100 ether);
        RepayFacet(address(diamond)).repayPartial(loanId, amount);
        vm.stopPrank();
    }

    function _preview() internal view returns (uint256 expected, uint256 paid, uint256 shortfall) {
        (,,, expected, paid, shortfall,) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
    }

    /// @dev #3779 — a part repayment pays all the interest so far and
    ///      restarts the accrual on the reduced principal, so a period that
    ///      straddles it owes only what the reduced principal accrued from the
    ///      repayment to the boundary. A part repayment after the boundary pays
    ///      that too, and the period closes inline. Kills: a per-period figure
    ///      priced on the whole period at the current principal, which read the
    ///      period short by 29 days of interest the repayment already paid.
    function testSettle_JustStamp_AfterRepayPartialFold() public {
        vm.warp(startTs + 29 days);
        _repayPartial(50 ether);

        vm.warp(startTs + 30 days + 1 days + 1);
        (uint256 expected, uint256 paid, uint256 shortfall) = _preview();
        assertEq(expected, _interest(950 ether, 1 days), "only the day after the repayment is owed");
        assertEq(paid, 0);
        assertEq(shortfall, expected);

        // A second part repayment after the boundary pays that day too, and
        // the period closes inline.
        _repayPartial(20 ether);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days));
        assertEq(l.interestAccrualStart, block.timestamp, "the accrual restarted at the repayment");
    }

    /// @dev #3779 — the interest so far, paid from a wallet in two parts,
    ///      counts toward the period, and the part at the period's end closes
    ///      it inline with no sale; the settlement then has nothing to sell.
    function testPayInterest_FromWalletClosesThePeriodWithoutASale() public {
        vm.warp(startTs + 20 days);
        uint256 first = _friendPays(100 ether);
        assertEq(first, _interest(1000 ether, 20 days), "the interest so far, no more");
        LibVaipakam.Loan memory mid = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(mid.interestSettled, first, "settled on the loan");
        assertEq(mid.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs), "period still open");
        assertEq(mid.principal, 1000 ether, "principal untouched");
        assertEq(mid.interestAccrualStart, SafeCast.toUint64(startTs), "the accrual is not restarted");

        vm.warp(startTs + 30 days);
        _friendPays(100 ether);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days), "closed inline");
        assertEq(l.interestSettled, _interest(1000 ether, 30 days), "the period's interest, settled once");
    }

    function _friendPays(uint256 maxAmount) internal returns (uint256) {
        address friend = makeAddr("friend");
        ERC20Mock(mockERC20).mint(friend, maxAmount);
        vm.startPrank(friend);
        ERC20Mock(mockERC20).approve(address(diamond), maxAmount);
        uint256 paid = RepayPeriodicFacet(address(diamond)).payInterest(loanId, maxAmount);
        vm.stopPrank();
        return paid;
    }

    /// @dev #3779 — a payment after a period's end pays the part day past it
    ///      too; nothing is carried, yet the next period reads only the 29.5
    ///      days still unpaid, because a period's shortfall is the accrual
    ///      through its boundary less everything settled.
    function testPayInterest_PartDayPaidAheadCountsTowardTheNextBoundary() public {
        vm.warp(startTs + 30 days + 12 hours);
        uint256 first = _friendPays(100 ether);
        assertEq(first, _interest(1000 ether, 30 days + 12 hours), "30.5 days");
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days), "first period closed");

        vm.warp(startTs + 61 days + 1);
        (uint256 expected, uint256 paid, uint256 shortfall) = _preview();
        // The preview shows the second period's own figures: its 30 days of
        // interest, and the half day paid ahead toward it. The 30 days paid
        // for the first period are not shown as paid toward this one.
        uint256 throughFirst = _interest(1000 ether, 30 days);
        assertEq(expected, _interest(1000 ether, 60 days) - throughFirst, "the second period's own interest");
        assertEq(paid, first - throughFirst, "the half day paid ahead");
        assertEq(shortfall, expected - paid, "29.5 days short, not 30");
        assertEq(shortfall, _interest(1000 ether, 60 days) - first, "the same as the segment's accrual less all settled");

        _friendPays(100 ether);
        l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 60 days), "second period closed");
    }

    function _pauseFor(uint256 secs) internal {
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + secs);
        AdminFacet(address(diamond)).unpause();
    }

    /// @dev #3779 — a pause inside the current period moves its end but not
    ///      its opening: the preview shows the whole period's interest and
    ///      every payment made toward it.
    function testPreview_PauseInsideThePeriodKeepsItsOpening() public {
        vm.warp(startTs + 10 days);
        uint256 first = _friendPays(100 ether);
        vm.warp(startTs + 15 days);
        _pauseFor(5 days);
        (, uint256 end_,,,,,) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
        assertEq(end_, startTs + 35 days, "the end moves by the pause");
        (uint256 expected, uint256 paid, uint256 shortfall) = _preview();
        assertEq(expected, _interest(1000 ether, 35 days), "the period accrues for its real length");
        assertEq(paid, first, "the whole payment counts toward it");
        assertEq(shortfall, expected - paid);
    }

    /// @dev #3779 — a pause in an earlier period moves the current period's
    ///      opening with it, so the earlier period's days are not read as
    ///      this period's.
    function testPreview_PauseInAnEarlierPeriodMovesTheOpening() public {
        vm.warp(startTs + 10 days);
        _pauseFor(5 days);
        vm.warp(startTs + 35 days);
        _friendPays(100 ether); // closes the first period (ends at 35 days)
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days), "first period closed");
        (uint256 expected, uint256 paid, uint256 shortfall) = _preview();
        assertEq(expected, _interest(1000 ether, 65 days) - _interest(1000 ether, 35 days), "30 days, from 35 to 65");
        assertEq(paid, 0, "nothing paid toward the second period yet");
        assertEq(shortfall, expected);
    }

    /// @dev #3779 review — a long pause that ends just before the boundary
    ///      moves the opening by its whole length: found exactly, not by a
    ///      fixed number of steps (stepping crossed this pause one day at a
    ///      time and stopped two days short).
    function testPreview_LongPauseBeforeTheBoundaryMovesTheOpeningExactly() public {
        vm.warp(startTs + 29 days);
        _pauseFor(10 days);
        vm.warp(startTs + 40 days);
        _friendPays(100 ether); // closes the first period (ends at 40 days)
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days), "first period closed");
        (uint256 expected, uint256 paid, uint256 shortfall) = _preview();
        assertEq(expected, _interest(1000 ether, 70 days) - _interest(1000 ether, 40 days), "30 days, from 40 to 70");
        assertEq(paid, 0, "nothing paid toward the second period yet");
        assertEq(shortfall, expected);
    }

    /// @dev #3779 review — several pauses before the opening all move it.
    function testPreview_SeveralEarlierPausesMoveTheOpening() public {
        for (uint256 i; i < 12; ++i) {
            // Absolute times: viaIR may read block.timestamp once per call.
            vm.warp(startTs + (2 * i + 1) * 1 days);
            AdminFacet(address(diamond)).pause();
            vm.warp(startTs + (2 * i + 2) * 1 days);
            AdminFacet(address(diamond)).unpause();
        }
        vm.warp(startTs + 42 days);
        _friendPays(100 ether); // the first period ends at 42 days
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days), "first period closed");
        (uint256 expected, uint256 paid,) = _preview();
        assertEq(expected, _interest(1000 ether, 72 days) - _interest(1000 ether, 42 days), "30 days, from 42 to 72");
        assertEq(paid, 0, "nothing paid toward the second period yet");
    }

    /// @dev #3779 — one payment covering two whole periods closes both.
    function testPayInterest_OnePaymentClosesTwoPeriods() public {
        vm.warp(startTs + 60 days);
        _friendPays(100 ether);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 60 days), "both closed");
    }

    /// @dev Interest already settled on the segment (seeded as a forced sale
    ///      would leave it) covers the period, so the settlement just stamps.
    function testSettle_JustStamp_DirectSettlerCall() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.interestSettled = _interest(1000 ether, 30 days);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);

        // Past the boundary + grace.
        vm.warp(startTs + 30 days + 1 days);

        address bot = makeAddr("bot");
        uint256 sellQuote = periodicQuote(address(diamond), loanId);
        vm.prank(bot);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, sellQuote, _emptyAdapterCalls());

        LibVaipakam.Loan memory after_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(after_.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs + 30 days));
        assertEq(after_.interestSettled, l.interestSettled, "a just-stamp moves nothing");
    }

    /// @dev A settlement that needs no sale reads the sequencer once, before
    ///      it is known whether one is needed: a good read records the end of
    ///      an unreadable episode, and a bad one refuses nothing.
    /// @custom:spec PRC-136 functional
    function testSettle_CoveredPeriod_RecordsTheRecovery_AndNeedsNoSequencer() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.interestSettled = _interest(1000 ether, 60 days);
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        MisbehavingPriceSource seq = new MisbehavingPriceSource(0, startTs, 0);
        seq.setRound(0, startTs);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.SequencerFeed, address(seq));
        PriceGuard g = PriceGuard(LibTestPriceGuard.guardOf(address(diamond)));

        // Unreadable from after the first period's grace.
        uint256 failed = startTs + 32 days;
        vm.warp(failed);
        seq.setModes(
            MisbehavingPriceSource.Mode.Revert, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good
        );
        g.recordSequencerState();
        vm.warp(failed + 2 hours);
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, 0, _emptyAdapterCalls());
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lastPeriodicInterestSettledAt,
            startTs + 30 days,
            "closed while the feed cannot be read"
        );
        assertEq(g.SEQUENCER_RECORD().state().recoveredAt, 0, "the episode is still open");

        // Readable again when the second period closes.
        seq.setModes(
            MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good, MisbehavingPriceSource.Mode.Good
        );
        uint256 at = startTs + 62 days;
        vm.warp(at);
        assertTrue(g.sequencerRecoveryPending());
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, 0, _emptyAdapterCalls());
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lastPeriodicInterestSettledAt, startTs + 60 days
        );
        assertEq(g.SEQUENCER_RECORD().state().failedAt, failed);
        assertEq(g.SEQUENCER_RECORD().state().recoveredAt, at, "the settlement recorded the recovery");
        assertFalse(g.sequencerHealthy(), "and prices wait the recovery grace out from then");
    }

    // ─── repayPartial and the period ─────────────────────────────────────────

    /// @dev #3779 — a part repayment inside a period restarts the accrual
    ///      through the one restart writer and leaves the period open; the
    ///      period then owes the reduced principal's accrual to its boundary.
    function testRepayPartial_RestartsTheAccrualAndLeavesThePeriodOpen() public {
        vm.warp(startTs + 10 days);
        _repayPartial(50 ether);

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.interestAccrualStart, block.timestamp);
        assertEq(l.interestSettled, 0);
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs));
        (uint256 expected,, uint256 shortfall) = _preview();
        assertEq(expected, _interest(950 ether, 20 days));
        assertEq(shortfall, expected);
    }

    /// @dev Pass-2 A3 (#1191, #1229) / #3779 — settled interest beyond what
    ///      the segment accrued (a forced sale can deliver more than has
    ///      accrued) is the borrower's, paid ahead: a part repayment charges no
    ///      interest out of it, carries the rest into the restarted segment,
    ///      and the carried interest counts toward the period once.
    function testRepayPartial_SettledAheadIsCarriedAndCountedOnce() public {
        uint256 seededCredit = 100 ether; // >> 10-day accrual → no interest charged
        LibVaipakam.Loan memory l0 = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l0.interestSettled = seededCredit;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l0);

        vm.warp(startTs + 10 days);
        _repayPartial(50 ether);

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 carried = seededCredit - _interest(1000 ether, 10 days);
        assertEq(l.interestSettled, carried, "the excess is carried into the restarted segment");
        assertEq(l.lastPeriodicInterestSettledAt, SafeCast.toUint64(startTs), "the boundary has not passed");
        (uint256 expected, uint256 paid, uint256 shortfall) = _preview();
        assertEq(expected, _interest(950 ether, 20 days));
        assertEq(paid, expected, "the carried interest covers the period");
        assertEq(shortfall, 0);
    }
}
