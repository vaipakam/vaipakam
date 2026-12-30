// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {LoanClockProbeFacet} from "./mocks/LoanClockProbeFacet.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {periodicQuote} from "./helpers/ForcedSaleQuote.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {LibTestOfferPost, TestOfferPoster} from "./helpers/TestOfferPoster.sol";

/// @title SequencerOutageLoanClockTest
/// @notice #3410 (owner decision 2026-11-09): an L2 sequencer outage moves a
///         loan's grace end that falls inside the outage or its recovery
///         window to the window's end, and no late fee runs for time inside
///         that window. A periodic settlement's grace end inside the window
///         moves to its end too (#4455 / #3525, PLT-091). Read without a
///         recorded log, from the sequencer uptime feed the price guard
///         holds ({PriceGuard.sequencerOutageWindow}).
contract SequencerOutageLoanClockTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant COLLATERAL = 2000 ether;
    uint256 internal constant DURATION_DAYS = 30;
    /// @dev The compile-time grace for a 30-day loan (30 <= d < 90).
    uint256 internal constant GRACE = 3 days;
    uint256 internal constant RECOVERY = 1 hours;

    MockSequencerUptimeFeed internal seqFeed;
    PriceGuard internal guard;

    function setUp() public {
        setupHelper();
        guard = PriceGuard(LibTestPriceGuard.guardOf(address(diamond)));
        assertEq(guard.SEQUENCER_GRACE_PERIOD(), RECOVERY, "fixture-live: the recovery window");
        bytes4[] memory sels = new bytes4[](1);
        sels[0] = LoanClockProbeFacet.probeLateFee.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(new LoanClockProbeFacet()),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
        vm.prank(owner);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        // Up since long before any loan here starts.
        uint256 t0 = vm.getBlockTimestamp();
        seqFeed = new MockSequencerUptimeFeed(0, t0 > 10 days ? t0 - 10 days : 1);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    function _wireFeed() internal {
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.SequencerFeed, address(seqFeed));
    }

    function _params(LibVaipakam.PeriodicInterestCadence cadence, uint256 durationDays, uint256 collateral)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: collateral,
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
            amountMax: PRINCIPAL,
            interestRateBpsMax: 500,
            collateralAmountMax: collateral,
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
        });
    }

    function _openLoan() internal returns (uint256 loanId) {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.PeriodicInterestCadence.None, DURATION_DAYS, COLLATERAL), type(uint64).max
        );
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "fixture-live: the loan is active");
    }

    function _status(uint256 loanId) internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).status;
    }

    function _deadlines(uint256 loanId) internal view returns (uint256 maturity, uint256 graceEnd) {
        (,, maturity, graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
    }

    /// @dev Records one outage on the feed: down at `downAt`, up at `upAt`.
    function _outage(uint256 downAt, uint256 upAt) internal {
        seqFeed.setStatus(1, downAt);
        seqFeed.setStatus(0, upAt);
    }

    // ─── 1. The guard's outage read ──────────────────────────────────────────

    function test_window_noFeedIsZero() public view {
        (uint256 downAt, uint256 windowEnd) = guard.sequencerOutageWindow();
        assertEq(downAt, 0);
        assertEq(windowEnd, 0);
    }

    function test_window_upAfterAnOutageReadsThePreviousRound() public {
        _wireFeed();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint256 t = vm.getBlockTimestamp();
        _outage(t - 3 hours, t - 20 minutes);
        (uint256 downAt, uint256 windowEnd) = guard.sequencerOutageWindow();
        assertEq(downAt, t - 3 hours, "the outage began at the previous round");
        assertEq(windowEnd, t - 20 minutes + RECOVERY, "the recovery window ends an hour after recovery");
    }

    /// @custom:spec PLT-090 unit
    function test_window_downNowRunsToNowPlusTheRecovery() public {
        _wireFeed();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint256 t = vm.getBlockTimestamp();
        seqFeed.setStatus(1, t - 2 hours);
        (uint256 downAt, uint256 windowEnd) = guard.sequencerOutageWindow();
        assertEq(downAt, t - 2 hours);
        assertEq(windowEnd, t + RECOVERY, "still down: an hour past now at the least");
    }

    function test_window_upWithNoEarlierRoundCountsOnlyTheRecovery() public {
        _wireFeed();
        (uint256 downAt, uint256 windowEnd) = guard.sequencerOutageWindow();
        assertEq(downAt, seqFeed.startedAt_(), "no earlier round: the start is unknown");
        assertEq(windowEnd, seqFeed.startedAt_() + RECOVERY);
    }

    function test_window_brokenFeedReadsAsDownFromNow() public {
        _wireFeed();
        uint256 t = vm.getBlockTimestamp();
        seqFeed.setStatus(0, t + 1 days); // a start in the future
        (uint256 downAt, uint256 windowEnd) = guard.sequencerOutageWindow();
        assertEq(downAt, t);
        assertEq(windowEnd, t + RECOVERY);
    }

    // ─── 2. The grace end ────────────────────────────────────────────────────

    /// @custom:spec PLT-091 functional
    function test_graceEnd_unchangedWithoutAFeed() public {
        uint256 loanId = _openLoan();
        (uint256 maturity, uint256 graceEnd) = _deadlines(loanId);
        assertEq(graceEnd, maturity + GRACE);
    }

    /// @dev The grace end falls inside the outage: it moves to the end of the
    ///      recovery window, the loan cannot be defaulted before then, and the
    ///      borrower can repay in the window.
    /// @custom:spec PLT-090 functional
    /// @custom:spec PLT-041 functional outage-window
    function test_graceEnd_insideAnOutageMovesToTheWindowEnd_repayOpen() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 maturity, uint256 scheduledGraceEnd) = _deadlines(loanId);
        assertEq(scheduledGraceEnd, maturity + GRACE, "fixture-live: no outage yet");

        uint256 upAt = scheduledGraceEnd + 2 hours;
        _outage(scheduledGraceEnd - 1 hours, upAt);
        vm.warp(upAt + 10 minutes);

        (, uint256 graceEnd) = _deadlines(loanId);
        assertEq(graceEnd, upAt + RECOVERY, "moved to the end of the recovery window");
        assertFalse(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId), "not defaultable in the window");
        vm.expectRevert(DefaultedFacet.NotDefaultedYet.selector);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, defaultAdapterCalls());

        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "repaid after the scheduled grace end");
    }

    /// @notice A partial repayment stays open inside the recovery window too,
    ///         read through the price guard as deployed. Its health-factor gate
    ///         is defensive only (a partial can only raise the health factor)
    ///         and needs a price the window refuses, so it is skipped there.
    /// @custom:spec PLT-090 functional
    function test_graceEnd_partialRepayOpenInTheRecoveryWindow_realGuard() public {
        uint256 loanId = _openLoan();
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertTrue(
            loan.collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid
                && loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid,
            "fixture-live: both legs liquid, so the health-factor gate applies"
        );
        assertTrue(loan.allowsPartialRepay, "fixture-live: partial repayment allowed");
        _wireFeed();
        (, uint256 scheduledGraceEnd) = _deadlines(loanId);
        uint256 upAt = scheduledGraceEnd + 2 hours;
        _outage(scheduledGraceEnd - 1 hours, upAt);
        vm.warp(upAt + 10 minutes);

        // The suite's price mocks answer the guard's price read directly and so
        // skip its sequencer check; cleared, the read goes through the guard as
        // deployed and refuses inside the recovery window.
        vm.clearMockedCalls();
        vm.expectRevert(IPriceGuard.SequencerGracePeriod.selector);
        RiskFacet(address(diamond)).calculateHealthFactor(loanId);

        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayPartial(loanId, PRINCIPAL / 2);
        vm.stopPrank();
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).principal,
            PRINCIPAL - PRINCIPAL / 2,
            "the partial went through past the scheduled grace end, inside the window"
        );
        assertEq(uint8(_status(loanId)), uint8(LibVaipakam.LoanStatus.Active), "and the loan stays active");
    }

    /// @custom:spec PLT-090 functional
    function test_graceEnd_defaultableOnceTheWindowCloses() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (, uint256 scheduledGraceEnd) = _deadlines(loanId);
        uint256 upAt = scheduledGraceEnd + 2 hours;
        _outage(scheduledGraceEnd - 1 hours, upAt);

        vm.warp(upAt + RECOVERY);
        assertFalse(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId), "the window end itself is inside");
        vm.warp(upAt + RECOVERY + 1);
        assertTrue(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId), "past the window end");

        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        bytes memory late = abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
        assertEq(
            RepayPeriodicFacet(address(diamond)).previewPartialRepay(loanId, 1, address(this)).refusal, late, "closed in part"
        );
        // Row 68 — in full until a default lands.
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
    }

    /// @dev While the sequencer is still down, a grace end it has passed stays
    ///      an hour ahead of now.
    function test_graceEnd_whileDownStaysAheadOfNow() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (, uint256 scheduledGraceEnd) = _deadlines(loanId);
        seqFeed.setStatus(1, scheduledGraceEnd - 1 hours);
        vm.warp(scheduledGraceEnd + 5 hours);
        (, uint256 graceEnd) = _deadlines(loanId);
        assertEq(graceEnd, vm.getBlockTimestamp() + RECOVERY);
        assertFalse(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId));
    }

    /// @dev A grace end before the outage began is not moved: the borrower
    ///      had the whole grace window.
    /// @custom:spec PLT-090 functional
    function test_graceEnd_beforeTheOutageIsNotMoved() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (, uint256 scheduledGraceEnd) = _deadlines(loanId);
        _outage(scheduledGraceEnd + 1 hours, scheduledGraceEnd + 2 hours);
        vm.warp(scheduledGraceEnd + 4 hours);
        (, uint256 graceEnd) = _deadlines(loanId);
        assertEq(graceEnd, scheduledGraceEnd);
        assertTrue(DefaultedFacet(address(diamond)).isLoanDefaultable(loanId));
    }

    // ─── 3. The late fee ─────────────────────────────────────────────────────

    /// @dev The maturity falls inside the outage: no fee through the end of
    ///      the recovery window, then the schedule runs from there.
    /// @custom:spec PLT-090 functional
    /// @custom:spec PLT-091 functional
    function test_lateFee_noFeeForTheOutageAroundTheMaturity() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 maturity,) = _deadlines(loanId);
        uint256 upAt = maturity + 2 days;
        _outage(maturity - 1 hours, upAt);

        vm.warp(upAt + RECOVERY);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), 0, "no fee through the window");
        (uint256 m2,) = _deadlines(loanId);
        assertEq(m2, maturity, "the due date itself does not move");

        vm.warp(upAt + RECOVERY + 1);
        assertEq(
            LoanClockProbeFacet(address(diamond)).probeLateFee(loanId),
            (PRINCIPAL * 100) / 10_000,
            "the first-day rate, from the window end"
        );
        vm.warp(upAt + RECOVERY + 1 days + 1);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 150) / 10_000);
    }

    /// @dev An outage after the maturity: only the time inside the window is
    ///      taken out of the late time.
    /// @custom:spec PLT-090 functional
    function test_lateFee_outageAfterTheMaturityIsTakenOut() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 maturity,) = _deadlines(loanId);
        // 1 day late, then a 2-day outage + 1h recovery, then 1 more day.
        uint256 downAt = maturity + 1 days;
        uint256 upAt = downAt + 2 days;
        _outage(downAt, upAt);
        vm.warp(upAt + RECOVERY + 1 days - 1);
        // Late time counted: 1 day + (1 day - 1 s) < 2 days -> one whole day.
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 150) / 10_000);
        vm.warp(upAt + RECOVERY + 1 days);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 200) / 10_000);
    }

    /// @dev #4404: two outages after the maturity. The time inside BOTH
    ///      windows is taken out of the late time, not only the latest.
    /// @custom:spec PLT-090 functional
    /// @custom:spec PLT-091 functional
    function test_lateFee_everyOutageAfterTheMaturityIsTakenOut() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 maturity,) = _deadlines(loanId);
        // 1 day late, a 1-day outage + 1h recovery, 1 day late, another
        // 1-day outage + 1h recovery, then 1 more day late: 3 days counted.
        uint256 d1 = maturity + 1 days;
        uint256 up1 = d1 + 1 days;
        uint256 d2 = up1 + RECOVERY + 1 days;
        uint256 up2 = d2 + 1 days;
        _outage(d1, up1);
        _outage(d2, up2);
        uint256 end = up2 + RECOVERY + 1 days;

        vm.warp(end - 1);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 200) / 10_000, "2 whole days");
        vm.warp(end);
        assertEq(
            LoanClockProbeFacet(address(diamond)).probeLateFee(loanId),
            (PRINCIPAL * 250) / 10_000,
            "3 days late; with only the latest window counted it would be 4 days and 1 hour"
        );

        // The read the late fee takes, and the span it is bounded to.
        assertEq(guard.sequencerOutageBetween(maturity, end), 2 * (1 days + RECOVERY), "both windows");
        assertEq(guard.sequencerOutageBetween(maturity, up1), 1 days, "clipped to the end of the span");
        assertEq(guard.sequencerOutageBetween(maturity, end + 30 days), 2 * (1 days + RECOVERY), "never past now");
        assertEq(guard.sequencerOutageBetween(end, maturity), 0, "an empty span");
        assertEq(LoanClockFacet(address(diamond)).getSequencerOutageBetween(maturity, end), 2 * (1 days + RECOVERY));
    }

    /// @dev #4404: four outages after the maturity, more than the bounded
    ///      walk reads back. The time before the oldest round it reads,
    ///      from the maturity on, counts as outage: the fee is only lower.
    /// @custom:spec PLT-091 functional
    function test_lateFee_historyBeyondTheWalkCountsAsOutage() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 maturity,) = _deadlines(loanId);
        uint256[4] memory down;
        for (uint256 k; k < 4; ++k) {
            down[k] = maturity + 1 days + k * 2 days;
            _outage(down[k], down[k] + 1 minutes);
        }
        uint256 end = down[3] + 1 minutes + RECOVERY + 1 days;
        vm.warp(end);
        // The walk reads the last six rounds: back to the second outage's
        // down round. From the maturity through that outage's recovery
        // counts as outage, then the last two windows.
        uint256 counted = (down[1] + 1 minutes + RECOVERY - maturity) + 2 * (1 minutes + RECOVERY);
        assertEq(guard.sequencerOutageBetween(maturity, end), counted, "unread history counts as outage");
        // Late time: the two gaps between the last three outages and the
        // last day, 5 days less 2 minutes and 2 hours: 4 whole days.
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 300) / 10_000);
    }

    // ─── 3a. Pauses and outages after the due date, each second once ─────────

    function _pausedFor(uint256 from, uint256 to) internal {
        vm.warp(from);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.warp(to);
        vm.prank(owner);
        AdminFacet(address(diamond)).unpause();
    }

    function _start(uint256 loanId, uint256 asOf) internal view returns (uint256) {
        return LoanClockFacet(address(diamond)).getLateFeeStart(loanId, asOf);
    }

    /// @dev An outage after the due date keeps its credit when a pause comes
    ///      later: 3 late days counted, not 4.
    /// @custom:spec PLT-090 functional
    function test_lateFee_outageThenALaterPause_bothTakenOut() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 due,) = _deadlines(loanId);
        _outage(due + 1 days, due + 2 days - RECOVERY);
        _pausedFor(due + 3 days, due + 5 days);
        vm.warp(due + 6 days);
        // Late: the first, the third and the sixth day.
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 250) / 10_000);
        assertEq(_start(loanId, block.timestamp), due + 3 days);
    }

    /// @dev Time that was both paused and inside an outage is left out once:
    ///      a full overlap and a part overlap.
    /// @custom:spec PLT-090 functional
    function test_lateFee_pauseAndOutageAtOnce_leftOutOnce() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 due,) = _deadlines(loanId);
        _outage(due + 1 days, due + 2 days - RECOVERY);
        _pausedFor(due + 1 days, due + 2 days);
        _outage(due + 3 days, due + 4 days - RECOVERY);
        _pausedFor(due + 3 days + 12 hours, due + 5 days);
        vm.warp(due + 6 days);
        // Late: the first, the third and the sixth day.
        assertEq(_start(loanId, block.timestamp), due + 3 days);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 250) / 10_000);
    }

    /// @dev A pause before the due date and one running at it move the due
    ///      date itself; the fee starts there.
    /// @custom:spec PLT-090 functional
    function test_lateFee_pauseBeforeAndAcrossTheDueDate() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 due,) = _deadlines(loanId);
        _pausedFor(due - 10 days, due - 9 days);
        _outage(due + 2 days, due + 3 days - RECOVERY);
        _pausedFor(due + 12 hours, due + 4 days);
        // Half a day of the term was left when the second pause began.
        uint256 moved = due + 4 days + 12 hours;
        vm.warp(moved);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), 0, "due now");
        vm.warp(moved + 1);
        assertEq(_start(loanId, block.timestamp), moved, "an outage before the moved date moves nothing more");
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 100) / 10_000);
        assertEq(_start(loanId, 0), moved, "asked before the due date: the due date");
    }

    /// @dev While paused past the due date, the fee stands still.
    /// @custom:spec PLT-090 functional
    function test_lateFee_standsStillWhilePaused() public {
        uint256 loanId = _openLoan();
        (uint256 due,) = _deadlines(loanId);
        vm.warp(due + 1 days);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.warp(due + 9 days);
        assertEq(_start(loanId, block.timestamp), due + 8 days);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 150) / 10_000);
    }

    /// @dev Nine short pauses inside one outage: no failure, and the start is
    ///      never earlier than an exact count gives.
    /// @custom:spec PLT-090 functional
    function test_lateFee_ninePausesUnderOneOutage_neverLessThanExact() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 due,) = _deadlines(loanId);
        _outage(due + 1 days, due + 3 days - RECOVERY);
        for (uint256 i; i < 9; ++i) {
            _pausedFor(due + 1 days + i * 2 hours, due + 1 days + i * 2 hours + 1 hours);
        }
        vm.warp(due + 4 days);
        uint256 exact = due + 2 days;
        assertGe(_start(loanId, block.timestamp), exact, "never less than an exact count");
        assertEq(_start(loanId, block.timestamp), exact + 1 hours, "the oldest pause alone counts twice");
    }

    /// @dev A caller can't turn a low gas limit into a missing outage: the
    ///      fee is priced right or the call reverts by name.
    /// @custom:spec PLT-090 functional
    function test_lateFee_lowGasNeverDropsTheOutage() public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 due,) = _deadlines(loanId);
        _outage(due + 1 days, due + 2 days - RECOVERY);
        _pausedFor(due + 3 days, due + 5 days);
        vm.warp(due + 6 days);
        uint256 right = (PRINCIPAL * 250) / 10_000;
        uint256 refused;
        for (uint256 g = 100_000; g < 2_000_000; g += 20_000) {
            (bool ok, bytes memory ret) =
                address(diamond).staticcall{gas: g}(abi.encodeCall(LoanClockProbeFacet.probeLateFee, (loanId)));
            if (ok) assertEq(abi.decode(ret, (uint256)), right, "priced with the whole outage");
            else ++refused;
        }
        assertGt(refused, 0, "fixture-live: some limits are too low");
        assertLt(refused, 95, "fixture-live: some limits are enough");
    }

    /// @dev Random pauses and outages against a plain count, hour by hour.
    /// @custom:spec PLT-090 unit
    function testFuzz_lateFeeStart_matchesAPlainCount(uint256 seed) public {
        uint256 loanId = _openLoan();
        _wireFeed();
        (uint256 due0,) = _deadlines(loanId);
        uint256 origin = due0 - 5 days;
        uint256 span = 20 * 24;
        bool[] memory paused = new bool[](span);
        bool[] memory out = new bool[](span);

        // Two outages (the feed's walk reads both), then up to four pauses.
        uint256 at;
        for (uint256 i; i < 2; ++i) {
            uint256 down = at + 1 + uint256(keccak256(abi.encode(seed, "down", i))) % 180;
            uint256 up = down + 1 + uint256(keccak256(abi.encode(seed, "up", i))) % 40;
            _outage(origin + down * 1 hours, origin + up * 1 hours);
            for (uint256 h = down; h < up + 1; ++h) out[h] = true;
            at = up + 1;
        }
        at = 0;
        uint256 pauses = uint256(keccak256(abi.encode(seed, "pauses"))) % 5;
        for (uint256 i; i < pauses; ++i) {
            uint256 from = at + 1 + uint256(keccak256(abi.encode(seed, "from", i))) % 70;
            uint256 to = from + 1 + uint256(keccak256(abi.encode(seed, "to", i))) % 45;
            _pausedFor(origin + from * 1 hours, origin + to * 1 hours);
            for (uint256 h = from; h < to; ++h) paused[h] = true;
            at = to;
        }
        vm.warp(origin + span * 1 hours);

        // The plain count: five days of unpaused term left at `origin`, then
        // every hour neither paused nor out is a late hour.
        uint256 left = 5 * 24;
        uint256 late;
        for (uint256 h; h < span; ++h) {
            if (left != 0) {
                if (!paused[h]) --left;
            } else if (!paused[h] && !out[h]) {
                ++late;
            }
        }
        assertEq(block.timestamp - _start(loanId, block.timestamp), late * 1 hours, "each hour once");
    }

    /// @dev #4404: without a feed the late fee read is zero.
    function test_outageBetween_noFeedIsZero() public view {
        assertEq(guard.sequencerOutageBetween(0, block.timestamp), 0);
        assertEq(LoanClockFacet(address(diamond)).getSequencerOutageBetween(0, block.timestamp), 0);
    }

    function test_lateFee_unchangedWithoutAFeed() public {
        uint256 loanId = _openLoan();
        (uint256 maturity,) = _deadlines(loanId);
        vm.warp(maturity + 2 days + 1);
        assertEq(LoanClockProbeFacet(address(diamond)).probeLateFee(loanId), (PRINCIPAL * 200) / 10_000);
    }

    // ─── 4. Periodic settlement ──────────────────────────────────────────────

    /// @dev A 90-day Monthly loan with periodic interest on, opened before
    ///      the sequencer feed is wired.
    function _openPeriodicLoan() internal returns (uint256 loanId) {
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.PeriodicInterestCadence.Monthly, 90, 5 * PRINCIPAL), type(uint64).max
        );
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _settleGraceEnd(uint256 loanId) internal view returns (uint256 graceEndsAt) {
        (,, graceEndsAt,,,,) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
    }

    /// @dev #4455 / #3525 — with no sequencer feed, a period's grace end is
    ///      the boundary plus the cadence's grace, unmoved.
    /// @custom:spec PLT-091 functional
    function test_periodic_graceEndUnchangedWithoutAFeed() public {
        uint256 loanId = _openPeriodicLoan();
        uint256 scheduled = _settleGraceEnd(loanId);
        assertGt(scheduled, block.timestamp, "fixture-live: the period's grace end is ahead");
        vm.warp(scheduled - 1 hours);
        assertEq(_settleGraceEnd(loanId), scheduled, "no feed moves nothing");
    }

    /// @dev An outage that ended, recovery window included, before the
    ///      period's grace end leaves it where it was.
    /// @custom:spec PLT-091 functional
    function test_periodic_graceEndBeforeTheOutageWindowIsNotMoved() public {
        uint256 loanId = _openPeriodicLoan();
        uint256 scheduled = _settleGraceEnd(loanId);
        _wireFeed();
        vm.warp(scheduled + 1 hours);
        _outage(scheduled - 5 hours, scheduled - 2 hours);
        assertEq(_settleGraceEnd(loanId), scheduled, "an outage over before the grace end moves nothing");
    }

    /// @dev #4455 / #3525 (PLT-091) — a period's grace end inside the latest
    ///      outage window moves to the window's end, as the loan's own grace
    ///      end does. The preview reads the moved date, a settlement before it
    ///      is refused as not due, and the same settlement goes through once
    ///      the window closes.
    /// @custom:spec PLT-091 functional
    function test_periodic_graceEndInsideAnOutageMovesToTheWindowEnd() public {
        uint256 loanId = _openPeriodicLoan();
        // A refinance request needs the borrower's caps on the loan first.
        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            loanId, true, 600, type(uint64).max
        );
        uint256 scheduled = _settleGraceEnd(loanId);
        uint256 upAt = scheduled + 3 hours;
        uint256 windowEnd = upAt + RECOVERY;
        _wireFeed();
        vm.warp(scheduled + 1 hours);
        _outage(scheduled - 30 minutes, upAt);
        vm.warp(upAt + 5 minutes);

        assertEq(_settleGraceEnd(loanId), windowEnd, "the grace end moves to the window's end");
        (, uint256 periodEnd,,,,, bool canSettleNow) =
            RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
        assertFalse(canSettleNow, "the preview says not yet");
        vm.prank(makeAddr("settler"));
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.PeriodicSettleNotDue.selector,
                loanId,
                periodEnd,
                windowEnd
            )
        );
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, 0, defaultAdapterCalls());

        assertLt(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lastPeriodicInterestSettledAt,
            periodEnd,
            "the refused settlement closed no period"
        );

        // Control: once the window ends, the settlement goes through.
        vm.warp(windowEnd + 1);
        uint256 quoteAfter = periodicQuote(address(diamond), loanId);
        vm.prank(makeAddr("settler"));
        RepayPeriodicFacet(address(diamond)).settlePeriodicInterest(loanId, quoteAfter, defaultAdapterCalls());
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lastPeriodicInterestSettledAt,
            periodEnd,
            "the period settled after the window, up to its own end"
        );
    }

    /// @dev The borrower's refinance request on `loanId`, sent as a raw call
    ///      so a test can read which refusal, if any, it met.
    function _requestRefinance(uint256 loanId) internal returns (bool ok, bytes memory ret) {
        LibVaipakam.CreateOfferParams memory p =
            _params(LibVaipakam.PeriodicInterestCadence.Monthly, 90, 5 * PRINCIPAL);
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.interestRateBps = 400;
        p.interestRateBpsMax = 400;
        p.fillMode = LibVaipakam.FillMode.Aon;
        p.refinanceTargetLoanId = loanId;
        // Posted through the shared poster, which commits the vault first and
        // passes the Diamond's own refusal through.
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(borrower);
        (ok, ret) = address(poster).call(
            abi.encodeCall(TestOfferPoster.createOffer, (address(diamond), p, type(uint64).max))
        );
    }

    /// @dev #4455 / #3525 — a refinance request's settle-first check reads
    ///      the same moved grace end: inside the window it does not ask for a
    ///      settlement, and once the window closes it names the window's end.
    /// @custom:spec PLT-091 functional
    function test_periodic_refinanceSettleFirstReadsTheMovedGraceEnd() public {
        uint256 loanId = _openPeriodicLoan();
        // A refinance request needs the borrower's caps on the loan first.
        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            loanId, true, 600, type(uint64).max
        );
        (bool ok, bytes memory ret) = _requestRefinance(loanId);
        assertTrue(ok, "the request is recorded before the period falls due");
        uint256 requestId = abi.decode(ret, (uint256));

        uint256 scheduled = _settleGraceEnd(loanId);
        uint256 upAt = scheduled + 3 hours;
        uint256 windowEnd = upAt + RECOVERY;
        _wireFeed();
        vm.warp(scheduled + 1 hours);
        _outage(scheduled - 30 minutes, upAt);
        vm.warp(upAt + 5 minutes);

        (ok, ret) = address(diamond).staticcall(
            abi.encodeCall(RefinanceFacet.checkRefinanceRequest, (loanId, requestId))
        );
        assertTrue(
            ok || ret.length < 4 || bytes4(ret) != IVaipakamErrors.RefinanceRequiresPeriodSettle.selector,
            "inside the window the request is not sent to settle first"
        );

        vm.warp(windowEnd + 1);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.RefinanceRequiresPeriodSettle.selector, loanId, windowEnd)
        );
        RefinanceFacet(address(diamond)).checkRefinanceRequest(loanId, requestId);
    }

    /// @dev Row 69a: a payment whose own grace would end on or after the due
    ///      date is paid with the loan, so it never holds a refinance up.
    function test_periodic_lastPeriodDoesNotHoldARefinanceUp() public {
        uint256 loanId = _openPeriodicLoan();
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loan.lastPeriodicInterestSettledAt = uint64(loan.startTime + 60 days);
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        vm.warp(loan.startTime + 61 days);
        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(loanId, true, 600, type(uint64).max);
        (bool ok, bytes memory ret) = _requestRefinance(loanId);
        assertTrue(ok, "requested");
        uint256 requestId = abi.decode(ret, (uint256));

        uint256 graceEndsAt = _settleGraceEnd(loanId);
        assertGe(graceEndsAt, loan.startTime + 90 days, "fixture: this period ends with the loan");
        vm.warp(graceEndsAt);
        (,, uint256 at,,,, bool canSettleNow) = RepayPeriodicFacet(address(diamond)).previewPeriodicSettle(loanId);
        assertEq(at, graceEndsAt);
        assertFalse(canSettleNow, "no sale of its own");
        (ok, ret) = address(diamond).staticcall(
            abi.encodeCall(RefinanceFacet.checkRefinanceRequest, (loanId, requestId))
        );
        assertTrue(
            ok || bytes4(ret) != IVaipakamErrors.RefinanceRequiresPeriodSettle.selector, "nothing to settle first"
        );
    }
}
