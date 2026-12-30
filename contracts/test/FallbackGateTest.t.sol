// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {ForcedSaleLoanBase} from "./helpers/ForcedSaleLoanBase.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";

/// @title FallbackGateTest
/// @notice #3538 — a terminal forced sale (HF liquidation, time-based
///         default) whose listed routes all fail moves the loan into the
///         in-kind fallback only when an earlier failed sale of the same loan
///         is at least `LibFallbackGate.MIN_SPAN` old. Before that the failed
///         sale is undone and only recorded, so one caller-built try-list
///         cannot push a loan with a working market into in-kind custody, and
///         anyone with a working route can still sell in between.
contract FallbackGateTest is ForcedSaleLoanBase {
    // ─── HF liquidation ───────────────────────────────────────────────────

    /// @dev One failing sale changes nothing but the record.
    function test_firstFailedSale_isUndoneAndRecorded() public {
        _liquidatable();
        uint256 vault0 = _vaultCollateral();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        adapter.setShouldRevert(true);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit ForcedSaleFacet.ForcedSaleFallbackDeferred(
            LOAN,
            uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation),
            1,
            block.timestamp + LibFallbackGate.MIN_SPAN,
            griefer
        );
        vm.prank(griefer);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());

        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "the loan stays Active");
        assertEq(_vaultCollateral(), vault0, "no collateral left the borrower's vault");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).collateralAmount, PLEDGED, "collateral unchanged");
        (uint256 fails, uint256 first, uint256 opensAt) = _gate();
        assertEq(fails, 1);
        assertEq(first, block.timestamp);
        assertEq(opensAt, block.timestamp + LibFallbackGate.MIN_SPAN);
    }

    /// @dev Repeating the failure inside the span still changes nothing.
    function test_repeatedFailure_insideTheSpan_staysActive() public {
        _liquidatable();
        _failingLiquidation();
        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN - 1);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "still Active");
        (uint256 fails,,) = _gate();
        assertEq(fails, 2);
    }

    /// @dev A failure at least the span after the first opens the fallback.
    function test_failureAfterTheSpan_entersTheFallback() public {
        _liquidatable();
        _failingLiquidation();
        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        _failingLiquidation();
        assertEq(
            uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "the fallback opened"
        );
    }

    /// @dev Between failures, anyone with a working route sells at market.
    function test_workingRouteBetweenFailures_liquidates() public {
        _liquidatable();
        _failingLiquidation();
        vm.warp(block.timestamp + 1 minutes);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Defaulted), "liquidated at market");
    }

    /// @dev A record whose last failure is stale starts again.
    function test_staleRecord_startsAgain() public {
        _liquidatable();
        _failingLiquidation();
        vm.warp(block.timestamp + LibFallbackGate.STALE_AFTER + 1);
        _price((11_500 * 200 * 1e8) / 10_000); // refresh the oracle reads
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "a new record, not the old one");
        (uint256 fails, uint256 first,) = _gate();
        assertEq(fails, 1, "the new record counts one failure");
        assertEq(first, block.timestamp);
    }

    /// @dev A record lives six hours: at that instant it still counts, one
    ///      second later it is gone.
    function test_recordLivesSixHours() public {
        assertEq(LibFallbackGate.STALE_AFTER, 6 hours);
        _liquidatable();
        _failingLiquidation();
        uint256 at = vm.getBlockTimestamp();
        vm.warp(at + 6 hours);
        (uint256 fails,,) = _gate();
        assertEq(fails, 1, "still counts at six hours");
        vm.warp(at + 6 hours + 1);
        (fails,,) = _gate();
        assertEq(fails, 0, "gone after");
    }

    /// @dev Any other refusal of the sale reverts as before and records
    ///      nothing.
    function test_otherRefusal_revertsAndRecordsNothing() public {
        _liquidatable();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(griefer);
        vm.expectRevert();
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell / 2, _calls());
        (uint256 fails,,) = _gate();
        assertEq(fails, 0);
    }

    // ─── A partial that restores health ends the record ───────────────────

    /// @dev A failure, then a part sale that brings health back to
    ///      1: the record ends. Health below 1 again starts a new one, so one
    ///      more failure is only recorded.
    function test_partialThatRestoresHealth_endsTheRecord() public {
        _realHealth();
        _bringHealthTo(0.98e18);
        _failingLiquidation();
        (uint256 fails,,) = _gate();
        assertEq(fails, 1, "recorded");
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(
            LOAN, _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation), _calls()
        );
        assertGe(_health(), LibVaipakam.HF_SCALE, "the sale itself restored health");
        (fails,,) = _gate();
        assertEq(fails, 0, "the record ended");

        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        _bringHealthTo(0.98e18);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "one failure is only recorded");
        uint256 first;
        (fails, first,) = _gate();
        assertEq(fails, 1, "a new record");
        assertEq(first, block.timestamp);
    }

    /// @dev The borrower's own part repayment does not end the record.
    function test_partRepayment_keepsTheRecord() public {
        _liquidatable();
        _failingLiquidation();
        (, uint256 first0,) = _gate();
        ERC20Mock(mockERC20).mint(borrower, 100 ether);
        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayPartial(LOAN, 100 ether);
        vm.stopPrank();
        (uint256 fails, uint256 first,) = _gate();
        assertEq(fails, 1, "the record stays");
        assertEq(first, first0);
    }

    // ─── More collateral that restores health ends the record ─────────────

    function _topUp(uint256 amount) internal {
        ERC20Mock(mockCollateralERC20).mint(borrower, amount);
        vm.startPrank(borrower);
        ERC20Mock(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        AddCollateralFacet(address(diamond)).addCollateral(LOAN, amount);
        vm.stopPrank();
    }

    /// @dev One failed liquidation at a real health just under 1.
    function _failOnceBelowOne() internal {
        _realHealth();
        _bringHealthTo(0.98e18);
        _failingLiquidation();
        (uint256 fails,,) = _gate();
        assertEq(fails, 1, "recorded");
    }

    /// @dev A top-up that brings health to 1 or more ends the record and says
    ///      so; the next fall starts a new one.
    function test_topUpThatRestoresHealth_endsTheRecord() public {
        _failOnceBelowOne();
        vm.recordLogs();
        _topUp(PLEDGED / 10);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 ended;
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].topics[0] == DefaultedFacet.FailedSaleRecordEnded.selector
                    && logs[i].topics[1] == bytes32(LOAN)
            ) ++ended;
        }
        assertEq(ended, 1, "said once");
        assertGe(_health(), LibVaipakam.HF_SCALE, "healthy again");
        (uint256 fails,,) = _gate();
        assertEq(fails, 0, "the record ended");

        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        _bringHealthTo(0.98e18);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "one failure is only recorded");
        (fails,,) = _gate();
        assertEq(fails, 1, "a new record");
    }

    /// @dev A top-up that leaves health below 1 keeps the record.
    function test_topUpThatLeavesHealthLow_keepsTheRecord() public {
        _failOnceBelowOne();
        _topUp(1 ether);
        assertLt(_health(), LibVaipakam.HF_SCALE, "still below 1");
        (uint256 fails,,) = _gate();
        assertEq(fails, 1, "the record stays");
    }

    /// @dev A loan taken out of the fallback starts without a record, so one
    ///      failed sale in a later fall is only recorded.
    function test_cureThenFall_oneFailureIsOnlyRecorded() public {
        _failOnceBelowOne();
        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        // Below the closing line, so the whole close is due.
        _bringHealthTo(0.9e18);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "in the fallback");

        _topUp(PLEDGED * 3);
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "cured");
        (uint256 fails,,) = _gate();
        assertEq(fails, 0, "the record ended");

        _bringHealthTo(0.9e18);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "one failure is only recorded");
    }

    /// @dev An overdue loan is closed out whatever its health, so a top-up
    ///      between two failed sales leaves the record and the second opens
    ///      the fallback.
    function test_overdueLoanToppedUp_keepsTheRecord() public {
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        _realHealth();
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        adapter.setShouldRevert(true);
        vm.prank(griefer);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());

        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN - 1);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _topUp(1 ether);
        assertGe(_health(), LibVaipakam.HF_SCALE, "healthy, but overdue");
        (uint256 fails,,) = _gate();
        assertEq(fails, 1, "the record stays");

        vm.warp(block.timestamp + 1);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.prank(griefer);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "opened");
    }

    /// @dev Only the Diamond asks whether the record ends.
    function test_endFailedSaleRecord_refusesOutsiders() public {
        vm.prank(borrower);
        vm.expectRevert(FallbackCustodyFacet.OnlyDiamondInternal.selector);
        DefaultedFacet(address(diamond)).endFailedSaleRecord(LOAN);
    }

    // ─── Time in which no sale can run does not count ─────────────────────

    /// @dev A pause between the failures moves the opening by its length.
    function test_pausedTime_doesNotCount() public {
        _liquidatable();
        _failingLiquidation();
        (,, uint256 opens0) = _gate();
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
        AdminFacet(address(diamond)).unpause();
        (,, uint256 opens1) = _gate();
        assertEq(opens1, opens0 + LibFallbackGate.MIN_SPAN, "moved by the pause");

        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "not open yet");
        vm.warp(opens1);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "opened");
    }

    /// @dev So does an outage of the sequencer with its recovery window.
    function test_outageTime_doesNotCount() public {
        _liquidatable();
        _failingLiquidation();
        (, uint256 first, uint256 opens0) = _gate();
        vm.warp(opens0);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(LoanClockFacet.getSequencerOutageBetween.selector),
            abi.encode(uint256(5 minutes))
        );
        (,, uint256 opens1) = _gate();
        assertEq(opens1, first + LibFallbackGate.MIN_SPAN + 5 minutes, "moved by the outage");
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "not open yet");
        vm.warp(opens1);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "opened");
    }

    /// @dev A pause and an outage that overlap are counted at least once and
    ///      never less: the opening never comes sooner than the time a sale
    ///      could really have run.
    function test_pauseAndOutageTogether_neverCountLess() public {
        _liquidatable();
        _failingLiquidation();
        (,, uint256 opens0) = _gate();
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 8 minutes);
        AdminFacet(address(diamond)).unpause();
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(LoanClockFacet.getSequencerOutageBetween.selector),
            abi.encode(uint256(5 minutes))
        );
        (,, uint256 opens1) = _gate();
        assertGe(opens1, opens0 + 8 minutes, "the longer of the two, at least");
        vm.warp(opens0 + 8 minutes - 1);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "never sooner");
        vm.warp(opens1 - 1);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "one second before");
        vm.warp(opens1);
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "at the opening");
    }

    // ─── Time-based default ───────────────────────────────────────────────

    function test_default_failedSaleIsDeferredThenOpens() public {
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        adapter.setShouldRevert(true);

        vm.prank(griefer);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "deferred");

        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.prank(griefer);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "opened");
    }

    // ─── The wait counts only time in which a sale could be sent ──────────

    /// @dev Fresh prices at the present time, the loan still liquidatable.
    function _refreshPrices() internal {
        _liquidatable();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
    }

    /// @dev A feed that has been up since before the loan opened, for longer
    ///      than the recovery grace: prices are vouched for.
    function _sequencer() internal returns (MockSequencerUptimeFeed feed, uint256 recovery) {
        feed = new MockSequencerUptimeFeed(0, 1);
        LibTestPriceGuard.setAddress(address(diamond), PriceGuardState.Kind.SequencerFeed, address(feed));
        recovery = PriceGuard(LibTestPriceGuard.guardOf(address(diamond))).SEQUENCER_GRACE_PERIOD();
        vm.warp(1 + recovery);
    }

    /// @dev One second before `opens` a failure is only recorded; at `opens`
    ///      it moves the loan.
    function _assertOpensExactlyAt(uint256 opens) internal {
        (,, uint256 stated) = _gate();
        assertEq(stated, opens, "the opening time as stated");
        vm.warp(opens - 1);
        _refreshPrices();
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "one second before: recorded only");
        vm.warp(opens);
        _refreshPrices();
        _failingLiquidation();
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "at the time: opened");
    }

    /// @dev Without a pause or an outage the wait is the span to the second.
    function test_theWait_isTheSpanToTheSecond() public {
        _refreshPrices();
        uint256 first = vm.getBlockTimestamp();
        _failingLiquidation();
        _assertOpensExactlyAt(first + LibFallbackGate.MIN_SPAN);
    }

    /// @dev A pause that ended before the first failure changes nothing.
    function test_aPauseBeforeTheFirstFailure_changesNothing() public {
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 3 hours);
        AdminFacet(address(diamond)).unpause();
        _refreshPrices();
        uint256 first = vm.getBlockTimestamp();
        _failingLiquidation();
        _assertOpensExactlyAt(first + LibFallbackGate.MIN_SPAN);
    }

    /// @dev An outage after the first failure isn't counted, its recovery
    ///      window included, also when it is not the latest one.
    function test_outagesBetweenFailures_areNotCounted() public {
        (MockSequencerUptimeFeed feed, uint256 recovery) = _sequencer();
        _refreshPrices();
        uint256 first = vm.getBlockTimestamp();
        _failingLiquidation();
        feed.setStatus(1, first + 1 minutes);
        feed.setStatus(0, first + 31 minutes);
        uint256 again = first + 31 minutes + recovery + 1 minutes;
        feed.setStatus(1, again);
        feed.setStatus(0, again + 20 minutes);
        vm.warp(again + 20 minutes + recovery);
        _assertOpensExactlyAt(first + LibFallbackGate.MIN_SPAN + 50 minutes + 2 * recovery);
    }

    /// @dev The event states the same opening time as the read.
    function test_theEventStatesTheOpeningTimeAsRead() public {
        _refreshPrices();
        uint256 first = vm.getBlockTimestamp();
        _failingLiquidation();
        AdminFacet(address(diamond)).pause();
        vm.warp(first + 1 hours);
        AdminFacet(address(diamond)).unpause();
        vm.warp(first + 1 hours + 1 minutes);
        _refreshPrices();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        adapter.setShouldRevert(true);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit ForcedSaleFacet.ForcedSaleFallbackDeferred(
            LOAN,
            uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation),
            2,
            first + LibFallbackGate.MIN_SPAN + 1 hours,
            griefer
        );
        vm.prank(griefer);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
    }

    // ─── A token that refuses to move ─────────────────────────────────────

    function _refuse(bool on) internal {
        if (on) {
            vm.mockCallRevert(
                mockCollateralERC20, abi.encodeWithSelector(IERC20.transfer.selector), "paused token"
            );
        } else {
            // The token's own code again. It runs from a copy: a mocked
            // refusal is keyed on the code's address, so naming the token
            // itself would leave the refusal in force.
            address copy = makeAddr("collateralTokenCode");
            vm.etch(copy, mockCollateralERC20.code);
            vm.mockFunction(mockCollateralERC20, copy, abi.encodeWithSelector(IERC20.transfer.selector));
        }
    }

    function _lien() internal view returns (uint256 amount) {
        (amount,) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(LOAN);
    }

    /// @dev The loan is in the fallback, and its collateral never moved.
    function _assertFallbackInPlace() internal view {
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.FallbackPending), "in the fallback");
        assertEq(_vaultCollateral(), PLEDGED, "the collateral stands in the borrower's vault");
        assertEq(_lien(), PLEDGED, "under the loan's lien");
        (uint256 row,) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(LOAN);
        assertEq(row, PLEDGED, "and in the custody row");
        assertEq(ERC20Mock(mockCollateralERC20).balanceOf(address(diamond)), 0, "the Diamond holds none");
    }

    /// @dev A liquidation the token refuses is a failed sale: it waits like
    ///      any other, then the loan ends without the token's help. The dated
    ///      end keeps the lender's part for it where it stands.
    function test_refusingToken_liquidation_waitsThenFallsBackInPlace() public {
        _liquidatable();
        _refuse(true);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "one refusal is only recorded");
        assertEq(_vaultCollateral(), PLEDGED);
        assertEq(_lien(), PLEDGED);

        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation); // interest ran: quoted again
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        _assertFallbackInPlace();

        // The lender's claim moves the lender's part now, so it waits for the
        // token; the dated end does not.
        vm.prank(lender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        (,, uint256 endAt,) = FallbackCustodyFacet(address(diamond)).getFallbackEnd(LOAN);
        vm.warp(endAt + 1);
        FallbackCustodyFacet(address(diamond)).finishFallbackInKind(LOAN);
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Defaulted), "ended in kind");
        assertEq(_vaultCollateral(), PLEDGED, "every part waits in the vault");
    }

    /// @dev While the token refuses, the borrower can still cure by repaying,
    ///      and a token that moves again is sold as usual.
    function test_refusingToken_movesAgain_sells() public {
        _liquidatable();
        _refuse(true);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        _refuse(false);
        vm.warp(block.timestamp + 1 minutes);
        sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation); // interest ran: quoted again
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Defaulted), "sold at market");
    }

    /// @dev The time-based default follows the same rule.
    function test_refusingToken_default_waitsThenFallsBackInPlace() public {
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        _refuse(true);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.prank(keeper);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Active), "deferred");
        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault); // interest ran: quoted again
        vm.prank(keeper);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());
        _assertFallbackInPlace();
    }

    /// @dev A borrower position that moved: the collateral can't follow it, so
    ///      the close goes on from the stored borrower's vault.
    function test_refusingToken_movedPosition_closesFromTheStoredVault() public {
        address holder = makeAddr("holder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder); // a close never makes it
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(LOAN);
        vm.roll(block.number + 1);
        LibTestPositionNFT.move(address(diamond), l.borrowerTokenId, holder);
        _liquidatable();
        _refuse(true);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        vm.warp(block.timestamp + LibFallbackGate.MIN_SPAN);
        sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation); // interest ran: quoted again
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).borrower, borrower, "the side stayed where it was");
        _assertFallbackInPlace();
    }

    /// @dev Hands the borrower side to a wallet whose loan list is long, and
    ///      forgets which storage this test already touched, so that reading
    ///      the list through would be paid for in full.
    function _moveToLongList() private returns (address holder) {
        holder = makeAddr("holderOfALongList");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder); // a close never makes it
        TestMutatorFacet(address(diamond)).pushUserLoanIdsRaw(holder, 10_000, 10_000_000);
        uint256 token = LoanFacet(address(diamond)).getLoanDetails(LOAN).borrowerTokenId;
        vm.roll(block.number + 1);
        LibTestPositionNFT.move(address(diamond), token, holder);
        vm.cool(address(diamond));
    }

    /// @dev What a forced close may cost in {_moveToLongList}'s case. Reading
    ///      10,000 entries alone costs over 20 million.
    uint256 private constant CLOSE_GAS_CEILING = 12_000_000;

    function _assertListedOnce(address holder) private view {
        assertEq(MetricsFacet(address(diamond)).getUserLoanCount(holder), 10_001, "one entry more");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(LOAN).borrower, holder, "the side moved to its holder");
    }

    /// @notice A liquidation costs the same whoever holds the borrower side.
    function test_liquidation_costDoesNotFollowTheHoldersList() public {
        address holder = _moveToLongList();
        _liquidatable();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.cool(address(diamond));
        vm.prank(keeper);
        uint256 left = gasleft();
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, calls);
        assertLt(left - gasleft(), CLOSE_GAS_CEILING);
        _assertListedOnce(holder);
    }

    /// @notice So does a time-based default.
    function test_default_costDoesNotFollowTheHoldersList() public {
        address holder = _moveToLongList();
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.cool(address(diamond));
        vm.prank(keeper);
        uint256 left = gasleft();
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, calls);
        assertLt(left - gasleft(), CLOSE_GAS_CEILING);
        _assertListedOnce(holder);
    }

    /// @dev Hands the borrower side to a wallet whose vault the collateral
    ///      token refuses. The stored borrower's vault still works.
    function _moveToRefusedVault() private returns (address holder, address vault) {
        holder = makeAddr("holderWithARefusedVault");
        vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        uint256 token = LoanFacet(address(diamond)).getLoanDetails(LOAN).borrowerTokenId;
        vm.roll(block.number + 1);
        LibTestPositionNFT.move(address(diamond), token, holder);
        vm.mockCallRevert(mockCollateralERC20, abi.encodeWithSelector(IERC20.transfer.selector, vault), "refused");
    }

    /// @notice A refused vault of the holder's stops no liquidation: the
    ///         collateral is sold from the vault it stands in.
    function test_refusedHoldersVault_liquidationSells() public {
        (address holder,) = _moveToRefusedVault();
        _liquidatable();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.expectEmit(true, true, true, false, address(diamond));
        emit ConsolidationFacet.PositionSideStayed(LOAN, false, borrower, holder, bytes4(0));
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Defaulted), "sold at market");
    }

    /// @notice And no time-based default.
    function test_refusedHoldersVault_defaultSells() public {
        _moveToRefusedVault();
        vm.warp(startTs + 90 days + LibGraceSchedule.period(90, 0) + 1);
        _price(1_000 * 1e8);
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault);
        vm.prank(keeper);
        DefaultedFacet(address(diamond)).triggerDefault(LOAN, sell, _calls());
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Defaulted), "sold at market");
    }

    /// @notice Nor the split route.
    function test_refusedHoldersVault_splitLiquidationSells() public {
        _moveToRefusedVault();
        _liquidatable();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        LibSwap.SplitCall[] memory legs = new LibSwap.SplitCall[](2);
        legs[0] = LibSwap.SplitCall({adapterIdx: ADAPTER_IDX, splitAmount: sell / 2, data: ""});
        legs[1] = LibSwap.SplitCall({adapterIdx: ADAPTER_IDX, splitAmount: sell - sell / 2, data: ""});
        vm.prank(keeper);
        RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(LOAN, legs);
        assertEq(uint256(_status()), uint256(LibVaipakam.LoanStatus.Defaulted), "sold at market");
    }

    /// @notice What such a sale leaves for the borrower side is the token
    ///         holder's, and reaches the holder's vault once the collateral
    ///         token accepts it again.
    function test_refusedHoldersVault_restIsClaimedByTheHolder() public {
        (address holder, address vault) = _moveToRefusedVault();
        _liquidatable();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
        (address asset, uint256 rest,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN, false);
        assertEq(asset, mockCollateralERC20, "the rest is collateral");
        assertGt(rest, 0, "something is left");

        vm.clearMockedCalls(); // the token accepts the vault again
        uint256 had = IERC20(asset).balanceOf(vault);
        vm.roll(block.number + 1);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimAsBorrower(LOAN);
        assertEq(IERC20(asset).balanceOf(vault) - had, rest, "all of it reached the holder's vault");
    }

    /// @dev Too little gas is no refusal: the step reverts and nothing is
    ///      recorded.
    function test_refusingToken_tooLittleGas_recordsNothing() public {
        _liquidatable();
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation);
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.prank(keeper);
        (bool ok,) = address(diamond).call{gas: 1_900_000}(
            abi.encodeCall(RiskFacet.triggerLiquidation, (LOAN, sell, calls))
        );
        assertFalse(ok);
        (uint256 fails,,) = _gate();
        assertEq(fails, 0);
    }

    /// @dev The entry takes only collateral the vault really holds under the
    ///      loan's lien.
    function test_entry_refusesCollateralThatIsNotThere() public {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        deal(mockCollateralERC20, v, PLEDGED - 1);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                FallbackCustodyFacet.FallbackCollateralMissing.selector, LOAN, PLEDGED, PLEDGED - 1, PLEDGED
            )
        );
        FallbackCustodyFacet(address(diamond)).enterFallback(LOAN);
    }
}
