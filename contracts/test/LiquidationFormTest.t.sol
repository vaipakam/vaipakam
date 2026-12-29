// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ForcedSaleLoanBase} from "./helpers/ForcedSaleLoanBase.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ILiquidationForm} from "../src/interfaces/ILiquidationForm.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LibDiscountedLiquidation} from "../src/libraries/LibDiscountedLiquidation.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LiquidationFormFacet} from "../src/facets/LiquidationFormFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskDiscountedLiquidationFacet} from "../src/facets/RiskDiscountedLiquidationFacet.sol";
import {RiskSplitLiquidationFacet} from "../src/facets/RiskSplitLiquidationFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/**
 * @title  LiquidationFormTest
 * @notice How much a Health Factor liquidation takes. A loan just below its
 *         line is brought back by a part sale; the whole loan is closed only
 *         for a stated reason, decided before anything is sold and shown by
 *         the preview. One asset here; `BasketLiquidationTest` holds the
 *         same for a basket.
 */
contract LiquidationFormTest is ForcedSaleLoanBase {
    ForcedSaleFacet.ForcedSaleKind private constant HF = ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation;

    function setUp() public override {
        super.setUp();
        _realHealth();
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _form() private view returns (ILiquidationForm.Verdict memory) {
        return ILiquidationForm(address(diamond)).liquidationForm(LOAN);
    }

    function _loan() private view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(LOAN);
    }

    function _maturity() private view returns (uint256) {
        LibVaipakam.Loan memory l = _loan();
        return uint256(l.startTime) + l.durationDays * 1 days;
    }

    function _held() private view returns (uint256 held) {
        (,,,,,, held,) = ClaimViewFacet(address(diamond)).getClaimable(LOAN, true);
    }

    function _assertForm(ILiquidationForm.Form form, ILiquidationForm.Why why) private view {
        ILiquidationForm.Verdict memory v = _form();
        assertEq(uint8(v.form), uint8(form), "form");
        assertEq(uint8(v.why), uint8(why), "why");
    }

    function _trigger() private {
        uint256 sell = _plan(HF);
        vm.prank(keeper);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
    }

    /// @dev What one part sale stated and paid.
    struct Run {
        uint256 slice;
        uint256 proceeds;
        uint256 principal;
        uint256 interest;
        uint256 lateFee;
        uint256 lenderPaid;
        uint256 treasuryCut;
        uint256 handlingFee;
        uint256 treasuryReceived;
        uint256 bonus;
        uint256 healthAfter;
    }

    /// @dev Liquidate, and check the one `PartSaleSettled` against the money:
    ///      its parts are the proceeds, the reward reached the keeper and the
    ///      lender's part is held for the lender position.
    function _partSale() private returns (Run memory r) {
        _assertForm(ILiquidationForm.Form.BringBack, ILiquidationForm.Why.PartSale);
        uint256 keeperBefore = IERC20(mockERC20).balanceOf(keeper);
        uint256 heldBefore = _held();
        vm.recordLogs();
        _trigger();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length == 0 || logs[i].topics[0] != LiquidationFormFacet.PartSaleSettled.selector) {
                continue;
            }
            uint256[12] memory f = abi.decode(logs[i].data, (uint256[12]));
            r = Run(f[0], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11]);
            ++seen;
        }
        assertEq(seen, 1, "one PartSaleSettled");
        assertEq(r.principal + r.interest + r.lateFee + r.handlingFee + r.bonus, r.proceeds, "the parts are the proceeds");
        assertEq(r.lenderPaid + r.treasuryCut, r.principal + r.interest + r.lateFee, "lender and treasury");
        assertEq(IERC20(mockERC20).balanceOf(keeper) - keeperBefore, r.bonus, "the reward paid");
        assertEq(_held() - heldBefore, r.lenderPaid, "held for the lender position");
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active), "the loan stays open");
    }

    // ─── Brought back ─────────────────────────────────────────────────────

    /// @dev At or above the closing line and below 1, only a part is sold and
    ///      the loan is at its target after it.
    function test_justBelowItsLine_isBroughtBack() public {
        _bringHealthTo(0.97e18);
        LibVaipakam.Loan memory before_ = _loan();
        Run memory r = _partSale();
        LibVaipakam.Loan memory after_ = _loan();
        assertGe(_health(), 1.05e18, "at its target");
        assertEq(r.healthAfter, _health(), "the health stated");
        assertEq(before_.principal - after_.principal, r.principal, "the principal retired");
        assertGt(after_.principal, 0);
        assertLt(after_.collateralAmount, before_.collateralAmount);
        assertGt(after_.collateralAmount, 0);
        assertLe(r.bonus, (r.proceeds * 300) / 10_000, "at most 3% of what was sold");
        assertEq(uint8(_form().form), uint8(ILiquidationForm.Form.None), "nothing more is due");
    }

    /// @dev Over the whole range the preview's plan is the sale that stands.
    function testFuzz_partSale_reachesTheTarget(uint256 health) public {
        _bringHealthTo(bound(health, 0.9501e18, 0.9999e18));
        if (_form().form != ILiquidationForm.Form.BringBack) return;
        ForcedSaleFacet.ForcedSalePlan memory p =
            ForcedSalePreviewFacet(address(diamond)).previewForcedSale(LOAN, HF);
        assertLt(p.sell, PLEDGED, "a part");
        Run memory r = _partSale();
        assertGe(r.healthAfter, 1.05e18);
    }

    /// @dev Not due at health 1 or above.
    function test_healthAtOne_nothingIsDue() public {
        _bringHealthTo(1.01e18);
        _assertForm(ILiquidationForm.Form.None, ILiquidationForm.Why.NotDue);
        vm.prank(keeper);
        vm.expectRevert(RiskFacet.HealthFactorNotLow.selector);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, 1 ether, _calls());
    }

    /// @dev The caller's quote cannot turn the part sale into another one: the
    ///      whole collateral is refused.
    function test_callerCannotChooseTheWhole() public {
        _bringHealthTo(0.97e18);
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.prank(keeper);
        vm.expectPartialRevert(ForcedSaleFacet.ForcedSaleQuoteOutOfRange.selector);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, PLEDGED, calls);
    }

    /// @dev A sale over several venues sells the same part.
    function test_splitRoute_bringsTheLoanBack() public {
        _bringHealthTo(0.97e18);
        uint256 sell = _plan(ForcedSaleFacet.ForcedSaleKind.HealthFactorSplitLiquidation);
        assertEq(sell, _plan(HF), "one plan");
        LibSwap.SplitCall[] memory splits = new LibSwap.SplitCall[](2);
        splits[0] = LibSwap.SplitCall({adapterIdx: ADAPTER_IDX, splitAmount: sell / 2, data: ""});
        splits[1] = LibSwap.SplitCall({adapterIdx: ADAPTER_IDX, splitAmount: sell - sell / 2, data: ""});
        vm.prank(keeper);
        RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(LOAN, splits);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
        assertGe(_health(), 1.05e18, "at its target");
    }

    /// @dev The discounted route closes a loan, so it waits; its preview says so.
    function test_discountedRoute_refusedWhileAPartSaleCan() public {
        TestMutatorFacet(address(diamond)).setDiscountPathEnabledRaw(true);
        _bringHealthTo(0.97e18);
        assertEq(
            uint8(ForcedSalePreviewFacet(address(diamond)).previewDiscountedLiquidation(LOAN).status),
            uint8(LibDiscountedLiquidation.Status.PartSaleDue)
        );
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(RiskDiscountedLiquidationFacet.PartSaleCanBringLoanBack.selector, LOAN)
        );
        RiskDiscountedLiquidationFacet(address(diamond)).triggerLiquidationDiscounted(LOAN, type(uint256).max, 0);
    }

    // ─── Closed whole ─────────────────────────────────────────────────────

    function test_belowTheClosingLine_closes() public {
        _bringHealthTo(0.94e18);
        _assertForm(ILiquidationForm.Form.Close, ILiquidationForm.Why.BelowClosingLine);
        _trigger();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    function test_pastGrace_closes() public {
        vm.warp(_maturity() + 200 days);
        _bringHealthTo(0.97e18);
        _assertForm(ILiquidationForm.Form.Close, ILiquidationForm.Why.GraceEnded);
    }

    /// @dev A loan that owes a very small amount, or could be left owing one,
    ///      is closed. Prices are scaled so the 1,000 borrowed are worth `$2`
    ///      each.
    function test_verySmallDebt_closes() public {
        mockOraclePrice(mockERC20, 2 * 1e8, 8);
        adapter.setTokenPrice(mockERC20, 2 * 1e8);
        _bringHealthTo(0.97e18);
        _assertForm(ILiquidationForm.Form.Close, ILiquidationForm.Why.LeavesVerySmallDebt);
        LoanFiguresFacet(address(diamond)).setClosingFigures(0, 0, 10_000);
        _assertForm(ILiquidationForm.Form.Close, ILiquidationForm.Why.VerySmallDebt);
        LoanFiguresFacet(address(diamond)).setClosingFigures(0, 0, 100);
        _assertForm(ILiquidationForm.Form.BringBack, ILiquidationForm.Why.PartSale);
    }

    /// @dev When a sale may lose so much that what it pays lowers the health,
    ///      no part sale reaches the target and the loan is closed.
    function test_partSaleCannotReachTheTarget_closes() public {
        _bringHealthTo(0.97e18);
        _assertForm(ILiquidationForm.Form.BringBack, ILiquidationForm.Why.PartSale);
        ConfigFacet(address(diamond)).setMaxLiquidationSlippageBps(2_500);
        _assertForm(ILiquidationForm.Form.Close, ILiquidationForm.Why.PartSaleFallsShort);
        _trigger();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @dev An open loan keeps the closing line and the target it opened with.
    function test_openLoanKeepsItsFigures() public {
        LoanFiguresFacet(address(diamond)).setClosingFigures(9_800, 11_500, 0);
        _bringHealthTo(0.97e18);
        ILiquidationForm.Verdict memory v = _form();
        assertEq(uint8(v.form), uint8(ILiquidationForm.Form.BringBack));
        assertEq(v.closingLine, 0.95e18);
        assertEq(v.target, 1.05e18);
    }

    // ─── What fails ───────────────────────────────────────────────────────

    /// @dev A part sale that finds no route is recorded and moves nothing, and
    ///      the loan does not go to the lender in kind however long that goes
    ///      on. Below the closing line the failures recorded before count.
    function test_failedPartSale_waits_thenCountsBelowTheLine() public {
        for (uint256 i = 1; i <= 3; ++i) {
            _bringHealthTo(0.97e18);
            uint256 sell = _plan(HF);
            adapter.setShouldRevert(true);
            vm.expectEmit(true, true, true, true, address(diamond));
            emit ForcedSaleFacet.ForcedSaleFallbackDeferred(LOAN, uint8(HF), i, 0, keeper);
            vm.prank(keeper);
            RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, _calls());
            adapter.setShouldRevert(false);
            assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
            assertEq(_vaultCollateral(), PLEDGED, "nothing moved");
            vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
        }
        _bringHealthTo(0.94e18);
        _failingLiquidation();
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.FallbackPending), "the earlier failures count");
    }

    /// @dev A part sale that stands ends the failure record.
    function test_partSale_endsTheFailureRecord() public {
        _bringHealthTo(0.97e18);
        _failingLiquidation();
        (uint256 fails,,) = _gate();
        assertEq(fails, 1);
        _partSale();
        (fails,,) = _gate();
        assertEq(fails, 0);
    }

    /// @dev A price that is not vouched for refuses the step; it never leads
    ///      to a whole close.
    function test_priceNotVouchedFor_refuses() public {
        _bringHealthTo(0.97e18);
        uint256 sell = _plan(HF);
        vm.mockCallRevert(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(OracleFacet.getAssetPrice.selector, mockCollateralERC20),
            abi.encodeWithSelector(OracleFacet.StalePriceData.selector)
        );
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.expectRevert();
        ILiquidationForm(address(diamond)).liquidationForm(LOAN);
        vm.prank(keeper);
        vm.expectRevert();
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, calls);
        assertEq(uint8(_status()), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @dev The health is read again after the sale. Below the target the step
    ///      is undone by name.
    function test_booking_belowTheTarget_undone() public {
        _bringHealthTo(0.97e18);
        mockERC20Mint(10 ether);
        LiquidationFormFacet.PartSale memory p = _bookable(10 ether);
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectPartialRevert(LiquidationFormFacet.PartSaleBelowTarget.selector);
        LiquidationFormFacet(address(diamond)).bookPartSale(p);
    }

    /// @dev What was raised must pay the interest due, or the step is undone:
    ///      the interest clock restarts, so the rest would be forgiven.
    function test_booking_interestNotCovered_undone() public {
        vm.warp(startTs + 10 days);
        _bringHealthTo(0.97e18);
        mockERC20Mint(1 ether);
        LiquidationFormFacet.PartSale memory p = _bookable(1 ether);
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectPartialRevert(LiquidationFormFacet.PartSaleNotBookable.selector);
        LiquidationFormFacet(address(diamond)).bookPartSale(p);
    }

    function test_booking_directCallRefused() public {
        LiquidationFormFacet.PartSale memory p = _bookable(1 ether);
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        LiquidationFormFacet(address(diamond)).bookPartSale(p);
    }

    function mockERC20Mint(uint256 amount) private {
        deal(mockERC20, address(diamond), IERC20(mockERC20).balanceOf(address(diamond)) + amount);
    }

    function _bookable(uint256 proceeds) private view returns (LiquidationFormFacet.PartSale memory p) {
        p.loanId = LOAN;
        p.slice = proceeds;
        p.need = proceeds;
        p.proceeds = proceeds;
        p.keeper = keeper;
    }

    /// @dev The part sale leaves the loan open and books the lender's part as
    ///      received in full, so a payout that arrives short is refused by
    ///      name.
    function test_lenderPayoutShort_refused() public {
        _bringHealthTo(0.97e18);
        uint256 snap = vm.snapshotState();
        uint256 paid = _partSale().lenderPaid;
        vm.revertToState(snap);

        uint256 sell = _plan(HF);
        LibSwap.AdapterCall[] memory calls = _calls();
        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        FeeOnTransferERC20Mock(mockERC20).setChargedSender(address(diamond));
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.TokenDeliveryShort.selector, mockERC20, paid, paid - (paid * 100) / 10_000
            )
        );
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, calls);
    }

    /// @dev A treasury that refuses its share stops nothing: the share parks.
    function test_treasuryRefuses_sharesPark() public {
        _bringHealthTo(0.97e18);
        RefuseTreasury.refuse(address(diamond));
        Run memory r = _partSale();
        assertEq(r.treasuryReceived, 0, "none arrived");
        assertEq(
            RefuseTreasury.parked(address(diamond), borrower, mockERC20), r.treasuryCut + r.handlingFee, "both parked"
        );
    }

    /// @dev While the network's sequencer isn't vouched for, neither entry
    ///      sells anything. The removed caller-sized entry had this case too.
    function test_sequencerDown_refused() public {
        _bringHealthTo(0.97e18);
        uint256 sell = _plan(HF);
        LibSwap.AdapterCall[] memory calls = _calls();
        LibSwap.SplitCall[] memory splits = new LibSwap.SplitCall[](1);
        splits[0] = LibSwap.SplitCall({adapterIdx: ADAPTER_IDX, splitAmount: sell, data: ""});
        bytes memory sel = abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector);
        vm.mockCall(address(diamond), sel, abi.encode(false));
        vm.prank(keeper);
        vm.expectRevert(RiskFacet.SequencerUnhealthy.selector);
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, calls);
        vm.prank(keeper);
        vm.expectRevert(RiskSplitLiquidationFacet.SequencerUnhealthy.selector);
        RiskSplitLiquidationFacet(address(diamond)).triggerLiquidationSplit(LOAN, splits);
        vm.mockCall(address(diamond), sel, abi.encode(true));
        _partSale();
    }

    /// @dev A flagged caller is refused before anything is read or sold.
    /// @custom:spec PLT-060 functional flagged-liquidator
    function test_flaggedCaller_refused() public {
        _bringHealthTo(0.97e18);
        uint256 sell = _plan(HF);
        LibSwap.AdapterCall[] memory calls = _calls();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(keeper, true);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, keeper));
        RiskFacet(address(diamond)).triggerLiquidation(LOAN, sell, calls);
        m.setFlagged(keeper, false);
        _partSale();
    }

    // ─── The term, the interest and the late fee ──────────────────────────

    /// @dev Part sales at sub-day moments leave the due date where it was;
    ///      only the interest clock restarts.
    function test_maturityStays_interestRestarts() public {
        uint256 due = _maturity();
        for (uint256 i = 1; i <= 2; ++i) {
            vm.warp(startTs + i * 10 days + 12 hours);
            _bringHealthTo(0.97e18);
            Run memory r = _partSale();
            assertGt(r.interest, 0, "the interest due is paid");
            assertEq(_maturity(), due, "the due date");
            assertEq(_loan().interestAccrualStart, vm.getBlockTimestamp(), "the interest clock");
        }
    }

    /// @dev Inside the term: no late fee.
    function test_insideTheTerm_noLateFee() public {
        vm.warp(_maturity() - 1);
        _bringHealthTo(0.97e18);
        assertEq(_partSale().lateFee, 0);
    }

    /// @dev Past the due date and inside grace the late fee is on the principal
    ///      retired, stated by the event every partial repayment shares, and
    ///      the caller's reward is on interest and principal only.
    function test_pastTheDueDate_lateFee_rewardExcludesIt() public {
        vm.warp(_maturity() + 1 hours);
        _bringHealthTo(0.97e18);
        uint256 snap = vm.snapshotState();
        Run memory r = _partSale();
        assertEq(r.lateFee, r.principal / 100, "1% on the first day");
        uint256 d = r.interest + r.principal;
        assertGt(r.bonus, 0, "fixture: a reward is paid");
        assertLe(r.bonus, (d * 300) / 10_000, "never on the late fee");

        vm.revertToState(snap);
        vm.warp(_maturity() + 1 days + 1);
        _bringHealthTo(0.97e18);
        r = _partSale();
        assertEq(r.lateFee, (r.principal * 150) / 10_000, "1.5% on the second");
    }

    /// @dev Two part sales past the due date and the rest never charge more
    ///      late fee than one settlement of the whole.
    function test_pastTheDueDate_twice_noDoubleCharge() public {
        uint256 whole = _loan().principal;
        vm.warp(_maturity() + 1 hours);
        _bringHealthTo(0.97e18);
        Run memory a = _partSale();
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _bringHealthTo(0.97e18);
        Run memory c = _partSale();
        uint256 rest = _loan().principal;
        assertEq(a.principal + c.principal + rest, whole, "the principal splits exactly");
        uint256 total = a.lateFee + c.lateFee + rest / 100;
        assertLe(total, whole / 100);
        assertGe(total + 2, whole / 100, "short by at most a unit per part");
    }

    /// @dev A loan that pays interest monthly.
    function _onCadence(uint256 settled) private {
        LibVaipakam.Loan memory l = _loan();
        l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        l.lastPeriodicInterestSettledAt = l.startTime;
        l.interestSettled = settled;
        TestMutatorFacet(address(diamond)).setLoan(LOAN, l);
        vm.warp(startTs + 10 days);
        _bringHealthTo(0.97e18);
    }

    /// @dev The interest a part sale pays leaves nothing of the period short;
    ///      the period is not over, so its checkpoint stays.
    function test_monthlyInterest_periodStays() public {
        _onCadence(0);
        _partSale();
        LibVaipakam.Loan memory l = _loan();
        assertEq(l.interestAccrualStart, vm.getBlockTimestamp());
        assertEq(l.lastPeriodicInterestSettledAt, startTs, "the checkpoint stays");
        assertEq(l.interestSettled, 0);
    }

    /// @dev Interest paid ahead stays the borrower's.
    function test_interestPaidAhead_carriesForward() public {
        _onCadence(50 ether);
        Run memory r = _partSale();
        assertEq(r.interest, 0, "none is due");
        assertEq(
            _loan().interestSettled, 50 ether - (uint256(1000 ether) * 500 * 10 days) / (365 days * 10_000), "the rest"
        );
    }

    // ─── Who is paid ──────────────────────────────────────────────────────

    /// @dev Move the lender position to another wallet, and make the step that
    ///      re-points the loan's record do nothing, so `loan.lender` is stale.
    function _moveLenderPosition() private returns (address holder) {
        holder = makeAddr("new-holder");
        LibVaipakam.Loan memory l = _loan();
        LibTestPositionNFT.waitOutCooldown(address(diamond), l.lenderTokenId);
        vm.prank(l.lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(l.lender, holder, l.lenderTokenId);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(ConsolidationFacet.eagerConsolidateBothSides.selector, LOAN),
            abi.encode()
        );
    }

    /// @dev The lender's part belongs to whoever holds the position now.
    function test_positionMoved_theHolderIsPaid() public {
        address holder = _moveLenderPosition();
        _bringHealthTo(0.97e18);
        Run memory r = _partSale();
        assertEq(_loan().lender, lender, "fixture: the stored lender is stale");
        vm.prank(lender);
        vm.expectRevert();
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit ClaimFacet.HeldForLenderClaimed(LOAN, holder, mockERC20, r.lenderPaid);
        vm.prank(holder);
        ClaimFacet(address(diamond)).claimHeldForLender(LOAN);
        assertEq(_held(), 0);
    }

    /// @dev A lender with the Full fee entitlement pays a lower interest fee
    ///      here too, and every unit the treasury gives up reaches the lender.
    function test_lenderFull_lowersTheInterestFee() public {
        address treasuryEoa = makeAddr("treasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryEoa);
        vm.warp(startTs + 10 days);
        _bringHealthTo(0.97e18);
        uint256 snap = vm.snapshotState();
        Run memory plain = _partSale();
        assertGt(plain.treasuryCut, 0);
        assertEq(IERC20(mockERC20).balanceOf(treasuryEoa), plain.treasuryReceived, "stated as received");
        vm.revertToState(snap);

        LibVaipakam.FeeEntitlement memory e;
        e.lenderMode = LibVaipakam.FeeEntitlementMode.Full;
        e.openDays = 90;
        TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(LOAN, e);
        Run memory full = _partSale();
        assertLt(full.treasuryCut, plain.treasuryCut);
        assertEq(plain.treasuryCut - full.treasuryCut, full.lenderPaid - plain.lenderPaid, "all of it to the lender");
    }
}
