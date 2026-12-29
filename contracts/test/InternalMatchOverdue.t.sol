// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {ForcedSalePreviewFacet} from "../src/facets/ForcedSalePreviewFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ILiquidationForm} from "../src/interfaces/ILiquidationForm.sol";
import {LibLiquidationForm} from "../src/libraries/LibLiquidationForm.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {defaultQuote, liquidationQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";

/**
 * @title  InternalMatchOverdueTest
 * @notice Which loans the internal match admits, and where it happens. A leg
 *         is due when it is unhealthy, past its grace end, or in the fallback
 *         state; an overdue leg is matched only where its close-out may sell
 *         and at trusted prices. A match happens only in the call that names
 *         the loans: a liquidation or default takes the loan's own route,
 *         whoever stands against it.
 */
contract InternalMatchOverdueTest is SetupTest {
    uint256 internal constant LOAN_A = 7101; // healthy, 30 days
    uint256 internal constant LOAN_B = 7102; // unhealthy, a year
    uint256 internal constant T0 = 1_000_000;

    address internal matcher;
    address internal borrowerB;
    address internal lenderB;

    function setUp() public {
        setupHelper();
        matcher = makeAddr("matcher");
        borrowerB = makeAddr("borrowerB");
        lenderB = makeAddr("lenderB");
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 100);
        vm.stopPrank();
        vm.warp(T0);
    }

    // ── fixtures ─────────────────────────────────────────────────────────

    function _seed(
        uint256 id,
        address lender_,
        address borrower_,
        address principalAsset,
        uint256 principal,
        address collateralAsset,
        uint256 collateral,
        uint256 durationDays,
        uint256 ltvBps
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = id;
        l.status = LibVaipakam.LoanStatus.Active;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principalAsset = principalAsset;
        l.principal = principal;
        l.collateralAsset = collateralAsset;
        l.collateralAmount = collateral;
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.collateralLiquidity = LibVaipakam.LiquidityStatus.Liquid;
        l.liquidationLtvBpsAtInit = 8_500;
        l.startTime = uint64(T0);
        l.durationDays = durationDays;
        l.borrowerTokenId = id * 2;
        l.lenderTokenId = id * 2 + 1;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2, borrower_);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2 + 1, lender_);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender_);
        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower_);
        ERC20Mock(collateralAsset).mint(bVault, collateral);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower_, collateralAsset, collateral);
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, id), abi.encode(ltvBps));
    }

    /// @dev A healthy 30-day loan and an unhealthy year-long one against it.
    function _pair() internal {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 2_000e18, 30, 5_000);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 2_000e18, mockERC20, 2_100e18, 365, 9_000);
    }

    function _match() internal {
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0);
    }

    function _graceEnd(uint256 loanId) internal view returns (uint256 graceEnd) {
        (,,, graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
    }

    function _loan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _mockHf(uint256 loanId, uint256 hf) internal {
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(hf));
    }

    // ── an overdue leg ───────────────────────────────────────────────────

    /// @notice A healthy loan is matched once it is past its grace end, by the
    ///         default's own clock: refused at that second, admitted after it.
    function test_overdueHealthyLoan_admittedPastItsGraceEnd() public {
        _pair();
        vm.warp(_graceEnd(LOAN_A));
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskMatchLiquidationFacet.InternalMatchLtvBelowFloor.selector, LOAN_A, uint256(5_000), uint256(8_500)
            )
        );
        _match();

        vm.warp(block.timestamp + 1);
        _match();
        assertEq(uint8(_loan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "the overdue loan closed");
        assertEq(uint8(_loan(LOAN_B).status), uint8(LibVaipakam.LoanStatus.Active), "the larger one is part paid");
    }

    /// @notice A loan opened without a market on one of its sides settles in
    ///         kind when overdue, so it is not matched.
    function test_overdueLoanOpenedWithoutAMarket_refused() public {
        _pair();
        LibVaipakam.Loan memory l = _loan(LOAN_A);
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, l);
        vm.warp(_graceEnd(LOAN_A) + 1);
        vm.expectRevert(
            abi.encodeWithSelector(RiskMatchLiquidationFacet.InternalMatchLegSettlesInKind.selector, LOAN_A)
        );
        _match();
    }

    /// @notice Without a trusted price for its debt an overdue loan is not
    ///         matched.
    function test_overdueLoanWithoutATrustedPrice_refused() public {
        _pair();
        vm.warp(_graceEnd(LOAN_A) + 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("tryGetAssetPrice(address)", mockERC20),
            abi.encode(false, uint256(0), uint8(0))
        );
        vm.expectRevert(
            abi.encodeWithSelector(RiskMatchLiquidationFacet.InternalMatchAssetUnpriceable.selector, mockERC20)
        );
        _match();
    }

    // ── the list of loans a match would take ─────────────────────────────

    function _eligible(uint16 minBps, uint16 maxBps) internal view returns (uint256[] memory ids) {
        (ids,) = MetricsFacet(address(diamond)).getMatchEligibleLoans(minBps, maxBps, 0, 50);
    }

    function _assertOnly(uint256[] memory ids, uint256 id) internal pure {
        assertEq(ids.length, 1, "one loan");
        assertEq(ids[0], id);
    }

    /// @notice The list asks the match's own test: a loan under its own
    ///         recorded line is not on it, whatever band the caller names, and
    ///         an overdue one is, whatever its loan-to-value.
    function test_list_followsTheMatchsTest() public {
        _pair();
        _assertOnly(_eligible(0, 10_000), LOAN_B);

        vm.warp(_graceEnd(LOAN_A));
        _assertOnly(_eligible(0, 10_000), LOAN_B);

        vm.warp(block.timestamp + 1);
        uint256[] memory ids = _eligible(0, 10_000);
        assertEq(ids.length, 2, "the overdue loan joins");
        assertEq(ids[0], LOAN_A);
        assertEq(ids[1], LOAN_B);

        // The band stays the caller's own filter on top of it.
        _assertOnly(_eligible(0, 6_000), LOAN_A);
        _assertOnly(_eligible(8_000, type(uint16).max), LOAN_B);
    }

    /// @notice An overdue loan that settles in kind is refused by the match,
    ///         so it is not on the list.
    function test_list_leavesOutALoanThatSettlesInKind() public {
        _pair();
        LibVaipakam.Loan memory l = _loan(LOAN_A);
        l.principalLiquidity = LibVaipakam.LiquidityStatus.Illiquid;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, l);
        vm.warp(_graceEnd(LOAN_A) + 1);
        _assertOnly(_eligible(0, 10_000), LOAN_B);
    }

    /// @notice Nor is an overdue loan one of whose assets has no trusted price.
    function test_list_leavesOutALoanWithoutATrustedPrice() public {
        _pair();
        vm.warp(_graceEnd(LOAN_A) + 1);
        assertEq(_eligible(0, 10_000).length, 2, "precondition");
        vm.mockCall(
            address(diamond),
            abi.encodeWithSignature("tryGetAssetPrice(address)", mockERC20),
            abi.encode(false, uint256(0), uint8(0))
        );
        // LOAN_B is not overdue: its test is its loan-to-value.
        _assertOnly(_eligible(0, 10_000), LOAN_B);
    }

    /// @notice A loan in the fallback state is on the list while its own
    ///         returned collateral is there to match, with or without a
    ///         loan-to-value figure, and off it once that is used up.
    function test_list_fallbackLoan_byWhatIsLeftToMatch() public {
        _pair();
        LibVaipakam.Loan memory l = _loan(LOAN_A);
        l.status = LibVaipakam.LoanStatus.FallbackPending;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, l);
        _assertOnly(_eligible(0, 10_000), LOAN_B);

        TestMutatorFacet(address(diamond)).setFallbackVaultCustodyRaw(LOAN_A, 2_000e18);
        assertEq(_eligible(0, 10_000).length, 2, "its collateral is there");
        vm.mockCallRevert(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, LOAN_A), "no figure");
        assertEq(_eligible(0, 10_000).length, 2, "no figure, no band");
    }

    /// @notice A closed loan and an unknown one refuse by the match's names.
    function test_leg_refusesLikeTheMatch() public {
        _pair();
        RiskMatchLiquidationFacet m = RiskMatchLiquidationFacet(address(diamond));
        m.requireInternalMatchLeg(LOAN_B);
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskMatchLiquidationFacet.InternalMatchLtvBelowFloor.selector, LOAN_A, uint256(5_000), uint256(8_500)
            )
        );
        m.requireInternalMatchLeg(LOAN_A);
        vm.expectRevert(
            abi.encodeWithSelector(RiskMatchLiquidationFacet.InternalMatchLoanNotMatchable.selector, uint256(999))
        );
        m.requireInternalMatchLeg(999);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(false);
        vm.expectRevert(RiskMatchLiquidationFacet.InternalMatchDisabled.selector);
        m.requireInternalMatchLeg(LOAN_B);
    }

    // ── the record of failed sales ───────────────────────────────────────

    /// @dev A match that leaves LOAN_A open: LOAN_B can clear only part of it.
    function _partOfA(uint256 hf) internal {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_500e18, 30, 9_000);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 400e18, mockERC20, 500e18, 365, 9_000);
        LibTestFallbackGate.open(address(diamond), LOAN_A);
        _mockHf(LOAN_A, hf);
        _match();
        assertEq(uint8(_loan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.Active), "still open");
        assertLt(_loan(LOAN_A).principal, 1_000e18, "part of its debt is paid");
    }

    function _fails(uint256 loanId) internal view returns (uint256 fails) {
        (fails,,) = ForcedSalePreviewFacet(address(diamond)).getFallbackGate(loanId);
    }

    /// @notice A match that makes a loan well again ends its record.
    function test_partMatch_wellAgain_endsTheRecord() public {
        _partOfA(1.2e18);
        assertEq(_fails(LOAN_A), 0, "the record ended");
    }

    /// @notice A loan still unhealthy after the match keeps its record.
    function test_partMatch_stillUnhealthy_keepsTheRecord() public {
        _partOfA(0.95e18);
        assertEq(_fails(LOAN_A), 1, "the record stands");
    }

    /// @notice An overdue loan keeps its record, whatever its health.
    function test_partMatch_overdue_keepsTheRecord() public {
        vm.warp(T0 + 40 days);
        _partOfA(1.2e18);
        assertEq(_fails(LOAN_A), 1, "the record stands");
    }

    // ── how much of a loan a match may clear ─────────────────────────────

    /// @dev LOAN_A at health `hf` on its 85% line, against a loan that could
    ///      clear all of it and is itself to be closed whole.
    function _limited(uint256 hf) internal {
        _seed(LOAN_A, lender, borrower, mockERC20, 100_000e18, mockCollateralERC20, (100_000e18 * hf) / 0.85e18 + 1, 365, 9_000);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 200_000e18, mockERC20, 210_000e18, 365, 9_600);
        _mockHf(LOAN_A, hf);
        _mockHf(LOAN_B, 0.8e18);
    }

    /// @notice A loan a part sale would bring back is matched only up to its
    ///         target, although the other loan could clear all of it.
    function test_match_stopsAtTheTarget() public {
        _limited(0.97e18);
        ILiquidationForm.Verdict memory v = ILiquidationForm(address(diamond)).liquidationForm(LOAN_A);
        assertEq(uint8(v.form), uint8(ILiquidationForm.Form.BringBack), "fixture: a part sale would do");
        _match();
        LibVaipakam.Loan memory a = _loan(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.Active), "it stays open");
        uint256 health = (a.collateralAmount * 8_500 * 1e18) / (a.principal * 10_000);
        assertGe(health, v.target, "at its target");
        assertApproxEqRel(health, v.target, 1e12, "and not beyond it");
    }

    /// @notice A loan below its closing line has no such limit.
    function test_match_belowTheClosingLine_clearsAll() public {
        _limited(0.94e18);
        _match();
        assertEq(uint8(_loan(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "closed whole");
    }

    /// @notice The limit is the least amount that brings the health to the
    ///         target, for any debt, health, line and match fee.
    function testFuzz_matchLimit_isTheLeastThatReachesTheTarget(uint256 debt, uint256 hf, uint256 line, uint256 fee)
        public
        pure
    {
        ILiquidationForm.Verdict memory v;
        v.form = ILiquidationForm.Form.BringBack;
        v.debt = bound(debt, 1e18, 1e30);
        v.healthFactor = bound(hf, 0.95e18, 1e18 - 1);
        v.target = 1.05e18;
        line = bound(line, 7_500, 8_500);
        fee = bound(fee, 0, 100);
        uint256 d = LibLiquidationForm.matchLimit(v, line, fee);
        assertLt(d, v.debt, "part of the debt");
        assertTrue(_reaches(v, line, fee, d), "it reaches the target");
        assertFalse(_reaches(v, line, fee, d - 1), "one unit less does not");
    }

    /// @dev Whether clearing `d` leaves the health at the target or above.
    function _reaches(ILiquidationForm.Verdict memory v, uint256 line, uint256 fee, uint256 d)
        private
        pure
        returns (bool)
    {
        uint256 side = v.healthFactor * v.debt * 1e8;
        return side - line * (10_000 + fee) * 1e18 * d >= v.target * (v.debt - d) * 1e8;
    }

    /// @notice No limit on a loan that is to be closed, nor where the fee
    ///         takes so much that no match would bring the loan back.
    function test_matchLimit_none() public pure {
        ILiquidationForm.Verdict memory v;
        (v.debt, v.healthFactor, v.target) = (1_000e18, 0.97e18, 1.05e18);
        v.form = ILiquidationForm.Form.Close;
        assertEq(LibLiquidationForm.matchLimit(v, 8_500, 100), type(uint256).max);
        v.form = ILiquidationForm.Form.BringBack;
        assertEq(LibLiquidationForm.matchLimit(v, 10_000, 500), type(uint256).max);
    }

    // ── nothing else matches ─────────────────────────────────────────────

    /// @notice A liquidation goes to the loan's own sale with a counterpart
    ///         standing against it and matching on: with no route named it is
    ///         refused at the sale, and the counterpart is untouched.
    function test_liquidation_neverMatches() public {
        _pair();
        vm.mockCall(address(diamond), abi.encodeWithSelector(OracleFacet.sequencerHealthyRecording.selector), abi.encode(true));
        _mockHf(LOAN_B, 0.9e18);
        uint256 quote = liquidationQuote(address(diamond), LOAN_B);
        vm.expectRevert(abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, LOAN_B));
        RiskFacet(address(diamond)).triggerLiquidation(LOAN_B, quote, new LibSwap.AdapterCall[](0));
    }

    /// @notice So does a time-based default.
    function test_default_neverMatches() public {
        _pair();
        vm.warp(_graceEnd(LOAN_A) + 1);
        uint256 quote = defaultQuote(address(diamond), LOAN_A);
        vm.expectRevert(abi.encodeWithSelector(LibSwap.NoEnabledSwapRoute.selector, LOAN_A));
        DefaultedFacet(address(diamond)).triggerDefault(LOAN_A, quote, new LibSwap.AdapterCall[](0));
    }

    // ── no loan is left open with nothing to match ───────────────────────

    /// @notice With the fee at zero and 6- and 18-decimal assets at uneven
    ///         prices, the two rounding paths can tie or miss by a unit.
    ///         Whatever the sizes, the match never leaves a loan open with debt
    ///         and collateral too small for any later match to size: such a
    ///         loan closes in it.
    function testFuzz_feeZero_mixedDecimals_noLoanLeftOpenWithoutCollateral(
        uint256 aCollateral,
        uint256 bCollateral,
        uint256 xPrice,
        uint256 yPrice
    ) public {
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 0);
        address x = address(new ERC20Mock("SixDec", "SIX", 6));
        address y = address(new ERC20Mock("EighteenDec", "EIG", 18));
        mockOraclePrice(x, bound(xPrice, 1e6, 1e10), 8);
        mockOraclePrice(y, bound(yPrice, 1e6, 1e10), 8);
        _seed(LOAN_A, lender, borrower, x, 1_000e6, y, bound(aCollateral, 1e12, 1e24), 30, 9_000);
        _seed(LOAN_B, lenderB, borrowerB, y, 1_000e18, x, bound(bCollateral, 1, 1e12), 30, 9_000);

        vm.prank(matcher);
        try RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_B, 0) {}
        catch {
            return;
        }
        uint256[2] memory ids = [LOAN_A, LOAN_B];
        for (uint256 i; i < 2; ++i) {
            LibVaipakam.Loan memory l = _loan(ids[i]);
            if (l.status == LibVaipakam.LoanStatus.InternalMatched) continue;
            uint256 value = l.collateralAmount == 0
                ? 0
                : NumeraireValueFacet(address(diamond)).getNumeraireValue(l.collateralAsset, l.collateralAmount, false);
            // A later match sizes debt as the amount this value buys back,
            // rounded down: an open loan keeps collateral that sizes a unit.
            uint256 sizable = value == 0
                ? 0
                : NumeraireValueFacet(address(diamond)).getAmountForNumeraireValue(l.collateralAsset, value, false);
            assertGt(sizable, 0, "an open loan keeps collateral a match can size debt from");
        }
    }
}
