// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";

import {SetupTest} from "./SetupTest.t.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOwedAtInternalMatch} from "../src/libraries/LibOwedAtInternalMatch.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";

/**
 * @title  InternalMatchOwedRecordTest
 * @notice #2427 / #3819 — what internal matching charged a loan it closed,
 *         as `ClaimViewFacet.getOwedAtInternalMatch` reports it. Each step pays
 *         the lender interest first, then the late fee, then principal, with
 *         the matcher's fee on top; a step that leaves the loan with no
 *         collateral closes it and states the principal left unpaid. Every expected figure
 *         is computed here from the loan's terms and the step timestamps, not
 *         read back from the contract, so a wrong accumulation fails.
 */
contract InternalMatchOwedRecordTest is SetupTest {
    uint256 internal constant LOAN_A = 6001;
    uint256 internal constant LOAN_B = 6002;
    uint256 internal constant LOAN_C = 6003;
    uint256 internal constant RATE_BPS = 1_200; // 12% APR
    uint256 internal constant DURATION_DAYS = 90;
    uint256 internal constant T0 = 1_000_000;

    address internal matcher;
    address internal borrowerB;
    address internal lenderB;

    function setUp() public {
        setupHelper();
        matcher = makeAddr("matcher");
        borrowerB = makeAddr("borrowerB");
        lenderB = makeAddr("lenderB");
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        // These cells are sized at a 1% per-leg fee: pin it, so each figure
        // stays the rate it states. The 1.5% default (#4131) is pinned by
        // InternalMatchConfigTest and exercised by FallbackCustodyTest and
        // FallbackPartialLegCureTest.
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 100);
        vm.warp(T0);
    }

    // ── fixtures ─────────────────────────────────────────────────────────

    /// @dev A liquidatable Active ERC-20 loan started at `T0` at `RATE_BPS`
    ///      for `DURATION_DAYS`, its collateral funded in the borrower vault.
    function _seed(
        uint256 id,
        address lender_,
        address borrower_,
        address principalAsset,
        uint256 principal,
        address collateralAsset,
        uint256 collateral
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
        l.interestRateBps = RATE_BPS;
        l.startTime = uint64(T0);
        l.durationDays = DURATION_DAYS;
        l.borrowerTokenId = id * 2;
        l.lenderTokenId = id * 2 + 1;
        l.treasuryFeeBps = uint16(TREASURY_BPS);
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2, borrower_);
        LibTestPositionNFT.mockHolder(address(diamond), id * 2 + 1, lender_);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender_);
        address bVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower_);
        ERC20Mock(collateralAsset).mint(bVault, collateral);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(borrower_, collateralAsset, collateral);
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, id), abi.encode(9_000));
    }

    function _match(uint256 a, uint256 b, uint256 c) internal {
        vm.prank(matcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(a, b, c);
    }

    /// @dev Accrued interest on `principal` from `T0` to now, at `RATE_BPS`.
    function _interest(uint256 principal) internal view returns (uint256) {
        return (principal * RATE_BPS * (block.timestamp - T0)) / (365 days * 10_000);
    }

    uint256 internal constant FEE_BPS = 100; // matcher fee per leg (default)
    uint256 internal constant TREASURY_BPS = 100; // the platform's share of interest each seeded loan records

    struct Rec {
        uint256 principal;
        uint256 interest;
        uint256 lateFee;
        uint256 lenderProceeds;
        uint64 recordedAt;
        bool incomplete;
        uint256 matcherFee;
        uint256 principalUnpaid;
    }

    function _rec(uint256 loanId) internal view returns (Rec memory r) {
        (
            r.principal, r.interest, r.lateFee, r.lenderProceeds, r.recordedAt, r.incomplete,
            r.matcherFee, r.principalUnpaid
        ) = ClaimViewFacet(address(diamond)).getOwedAtInternalMatch(loanId);
    }

    function _assertNone(uint256 loanId, string memory why) internal view {
        Rec memory r = _rec(loanId);
        assertEq(r.recordedAt, 0, why);
        assertEq(r.principal + r.interest + r.lateFee + r.lenderProceeds + r.matcherFee + r.principalUnpaid, 0, why);
        assertFalse(r.incomplete, why);
    }

    function _assertIncomplete(uint256 loanId, string memory why) internal view {
        Rec memory r = _rec(loanId);
        assertTrue(r.incomplete, why);
        assertEq(r.recordedAt, 0, why);
        assertEq(r.principal + r.interest + r.lateFee + r.lenderProceeds, 0, why);
    }

    /// @dev What the lender side keeps of `interest`: the treasury's cut aside.
    function _net(uint256 interest) internal pure returns (uint256) {
        return interest - (interest * TREASURY_BPS) / 10_000;
    }

    // ─── Full close ─────────────────────────────────────────────────────

    function test_fullClose_recordsChargesProceedsAndFee() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_100e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 1_100e18);
        vm.warp(T0 + 30 days);
        uint256 i = _interest(1_000e18);
        assertGt(i, 0);
        uint256 debt = 1_000e18 + i;

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOwedAtInternalMatch.OwedAtInternalMatchRecorded(
            LOAN_A, mockERC20, 1_000e18, i, 0, 1_000e18 + _net(i), (debt * FEE_BPS) / 10_000, 0
        );
        _match(LOAN_A, LOAN_B, 0);

        Rec memory r = _rec(LOAN_A);
        assertEq(r.principal, 1_000e18, "principal cleared");
        assertEq(r.interest, i, "interest charged, first");
        assertEq(r.lateFee, 0, "inside the term");
        assertEq(r.lenderProceeds, 1_000e18 + _net(i), "principal plus interest net of the treasury cut");
        assertEq(r.matcherFee, (debt * FEE_BPS) / 10_000, "fee on top of the debt");
        assertEq(r.principalUnpaid, 0, "full match");
        assertEq(r.recordedAt, uint64(block.timestamp), "stamped at the closing step");
        assertFalse(r.incomplete);
        assertEq(_rec(LOAN_B).principal, 1_000e18, "B recorded too");
        (, , , uint64 defaultAt,) = ClaimViewFacet(address(diamond)).getOwedAtDefault(LOAN_A);
        assertEq(defaultAt, 0, "no default record");
    }

    function test_pastDue_chargesTheLateFee() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_100e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 1_100e18);
        vm.warp(T0 + DURATION_DAYS * 1 days + 3 days + 1);
        _match(LOAN_A, LOAN_B, 0);
        Rec memory r = _rec(LOAN_A);
        assertEq(r.lateFee, (1_000e18 * 250) / 10_000, "late fee on the principal cleared");
        assertEq(r.principalUnpaid, 0);
    }

    function test_settledInterest_isNetted() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_100e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 1_100e18);
        vm.warp(T0 + 60 days);
        uint256 gross = _interest(1_000e18);
        LibVaipakam.Loan memory l = _loanRaw(LOAN_A);
        l.interestSettled = gross / 4;
        TestMutatorFacet(address(diamond)).setLoan(LOAN_A, l);
        _match(LOAN_A, LOAN_B, 0);
        assertEq(_rec(LOAN_A).interest, gross - gross / 4, "only the unpaid interest is charged");
    }

    // ─── Several steps ──────────────────────────────────────────────────

    /// @notice A part step pays interest first and restarts the accrual on the
    ///         reduced principal; the closing step charges the residual's own
    ///         interest and late fee. The record is the sum of what each step
    ///         charged, and the cleared principal sums to the loan's principal.
    function test_twoSteps_sumWhatEachStepCharged() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_100e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 600e18, mockERC20, 700e18);

        vm.warp(T0 + 20 days);
        uint256 step1Interest = _interest(1_000e18);
        // B owes less than A: B closes in full and A clears debt of the same value.
        uint256 step1Debt = 600e18 + _interest(600e18);
        _match(LOAN_A, LOAN_B, 0);
        LibVaipakam.Loan memory a = _loanRaw(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.Active), "A partial");
        assertEq(a.principal, 1_000e18 - (step1Debt - step1Interest), "interest first, then principal");
        assertEq(a.interestSettled, 0, "accrual restarted on the reduced principal");
        _assertNone(LOAN_A, "partial step: still Active, not reported");

        address borrowerC = makeAddr("borrowerC");
        address lenderC = makeAddr("lenderC");
        _seed(LOAN_C, lenderC, borrowerC, mockCollateralERC20, 2_000e18, mockERC20, 2_200e18);
        // Times as constants: viaIR may read `block.timestamp` once across a warp.
        uint256 restartedAt = T0 + 20 days;
        uint256 lateAt = T0 + DURATION_DAYS * 1 days + 1 days + 1; // 1 whole day late → 150 bps
        vm.warp(lateAt);
        uint256 residual = a.principal;
        uint256 step2Interest = (residual * RATE_BPS * (lateAt - restartedAt)) / (365 days * 10_000);
        _match(LOAN_A, LOAN_C, 0);

        Rec memory r = _rec(LOAN_A);
        assertEq(r.principal, 1_000e18, "both steps' principal");
        assertEq(r.interest, step1Interest + step2Interest, "each step's own interest");
        assertEq(r.lateFee, (residual * 150) / 10_000, "late fee only on the principal the late step cleared");
        assertEq(r.principalUnpaid, 0);
        assertEq(r.recordedAt, uint64(lateAt));
    }

    function test_threeWay_eachLoanRecorded() public {
        address mockY = address(new ERC20Mock("ChainY", "CY", 18));
        mockOraclePrice(mockY, 1e8, 8);
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockY, 3_300e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 2_000e18, mockERC20, 2_200e18);
        _seed(LOAN_C, lender, borrowerB, mockY, 3_000e18, mockCollateralERC20, 3_300e18);
        vm.warp(T0 + 10 days);
        _match(LOAN_A, LOAN_B, LOAN_C);
        // A owes least: it closes in full; B and C clear debt of the same value.
        assertEq(_rec(LOAN_A).principal, 1_000e18, "A");
        assertEq(_rec(LOAN_A).interest, _interest(1_000e18), "A interest");
        assertEq(_rec(LOAN_A).lenderProceeds, 1_000e18 + _net(_interest(1_000e18)), "A proceeds");
        _assertNone(LOAN_B, "B partially matched, still Active");
        _assertNone(LOAN_C, "C partially matched, still Active");
    }

    // ─── A close with no collateral left ────────────────────────────────

    /// @notice A's own collateral limits the match and its debt is worth more:
    ///         the match takes all of it, A closes, the principal left is
    ///         stated, and nothing can act on A afterwards.
    function test_underWaterLeg_closesWithThePrincipalLeftStated() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_000e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 2_000e18);
        vm.warp(T0 + 30 days);
        uint256 i = _interest(1_000e18);
        // A's whole collateral is the match value (#4096 P2-a). The fee on
        // the leg A's collateral pays (clearing B) is capped at what it holds
        // beyond that slice, here nothing, so it never comes out of B's
        // lender's leg; the fee on A's own leg comes from B's surplus.
        uint256 v = 1_000e18;
        _match(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _loanRaw(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "closed in the match");
        assertEq(a.principal, 0, "the rest written off");
        assertEq(a.collateralAmount, 0, "no collateral left");
        Rec memory r = _rec(LOAN_A);
        assertEq(r.interest, i, "interest first");
        assertEq(r.principal, v - i, "then principal");
        assertEq(r.principalUnpaid, 1_000e18 - (v - i), "principal left unpaid, stated");
        assertEq(r.matcherFee, (v * FEE_BPS) / 10_000, "fee on top, from B's collateral");
        assertEq(_rec(LOAN_B).matcherFee, 0, "no fee from A's collateral: nothing beyond the slice");
        assertEq(r.lenderProceeds, (v - i) + _net(i), "lender paid what the match paid");
        assertGt(r.recordedAt, 0);

        // The whole collateral went to the lender's leg: no dust is left.
        (, uint256 dust,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, true);
        assertEq(dust, 0, "no collateral left behind");

        // Nothing can match, repay or liquidate A any more.
        address borrowerC = makeAddr("borrowerC");
        _seed(LOAN_C, makeAddr("lenderC"), borrowerC, mockCollateralERC20, 500e18, mockERC20, 550e18);
        vm.prank(matcher);
        vm.expectRevert(
            abi.encodeWithSelector(RiskMatchLiquidationFacet.InternalMatchLoanNotMatchable.selector, LOAN_A)
        );
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(LOAN_A, LOAN_C, 0);
        vm.prank(borrower);
        vm.expectRevert();
        RepayFacet(address(diamond)).repayLoan(LOAN_A);
        vm.prank(matcher);
        vm.expectRevert();
        RiskFacet(address(diamond)).triggerLiquidation(LOAN_A, 0, defaultAdapterCalls());
    }

    /// @notice Collateral worth more than the debt but less than the debt plus
    ///         the matcher's full fee (#4096 P2-a): the lender is paid in
    ///         full and the fee shrinks to the margin left over.
    function test_legWithinTheFeeOfUnderWater_lenderWholeFeeShrinks() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_005e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 2_000e18);
        vm.warp(T0 + 1 days);
        uint256 i = _interest(1_000e18);
        assertLt(1_000e18 + i, 1_005e18, "fixture: the collateral covers the debt");
        _match(LOAN_A, LOAN_B, 0);
        assertEq(uint8(_loanRaw(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        Rec memory r = _rec(LOAN_A);
        assertEq(r.principalUnpaid, 0, "the lender is whole");
        assertEq(r.principal, 1_000e18, "all principal cleared");
        assertEq(r.interest, i, "all interest cleared");
        assertEq(r.matcherFee, ((1_000e18 + i) * FEE_BPS) / 10_000, "A's leg: full fee, from B's surplus");
        // B's slice is paid from A's thin collateral: the fee there is only
        // the margin left beyond the slice, never the lender's money.
        assertEq(_rec(LOAN_B).matcherFee, 1_005e18 - (1_000e18 + i), "B's leg: the fee is only the margin");
        // Both loans owe the same, so B is cleared whole too: its lender is
        // paid in full and only the matcher's fee shrank.
        assertEq(uint8(_loanRaw(LOAN_B).status), uint8(LibVaipakam.LoanStatus.InternalMatched), "B closes");
        assertEq(_rec(LOAN_B).principalUnpaid, 0, "B's lender is whole");
    }

    // ─── Incomplete ─────────────────────────────────────────────────────

    function test_fallbackStep_reportsIncomplete() public {
        // A's custody covers its whole snapshot due plus the fee, and B owes
        // more, so the match clears A and A leaves the fallback matched.
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_300e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_500e18, mockERC20, 1_700e18);
        _enterFallbackViaProducer(LOAN_A);
        _match(LOAN_A, LOAN_B, 0);
        _assertIncomplete(LOAN_A, "matched out of the fallback");
    }

    function test_priorHeldProceeds_reportsIncomplete() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_100e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 1_100e18);
        TestMutatorFacet(address(diamond)).setHeldForLenderRaw(LOAN_A, 1);
        _match(LOAN_A, LOAN_B, 0);
        _assertIncomplete(LOAN_A, "lender paid in part before the record saw the loan");
        assertEq(_rec(LOAN_B).principal, 1_000e18, "B unaffected");
    }

    function test_notReportedOutsideInternalMatched() public {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 1_100e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_000e18, mockERC20, 1_100e18);
        _assertNone(LOAN_A, "Active, never matched");
        _match(LOAN_A, LOAN_B, 0);
        assertGt(_rec(LOAN_A).recordedAt, 0);
        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            LOAN_A, LibVaipakam.LoanStatus.InternalMatched, LibVaipakam.LoanStatus.Settled
        );
        _assertNone(LOAN_A, "settled");
    }

    // ─── A fallback-pending leg (#3819) ─────────────────────────────────

    /// @dev A's custody row bounds the match; B owes more and pays from a
    ///      large collateral. Enters A's fallback at `T0 + 30 days` with no
    ///      prior payment, so A's lender due is principal + interest + 3%.
    function _seedFallbackPair(uint256 aCollateral) internal returns (uint256 i) {
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, aCollateral);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 1_500e18, mockERC20, 1_700e18);
        vm.warp(T0 + 30 days);
        i = _interest(1_000e18);
        _enterFallbackViaProducer(LOAN_A);
        (,,, uint256 due,,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN_A);
        assertEq(due, 1_000e18 + i + 30e18, "fixture: due = principal + interest + 3% bonus");
    }

    /// @dev The shortfall states what a cure would still charge, never the
    ///      fallback bonus (design ruling 2026-12-01): the leg paid the
    ///      interest first, so only principal is left.
    function test_fallbackLeg_underWater_closesWithTheShortfallStated() public {
        uint256 i = _seedFallbackPair(1_000e18);
        uint256 v = 1_000e18; // the whole row; no fee beyond the debt

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOwedAtInternalMatch.FallbackShortfallAtInternalMatch(
            LOAN_A, mockERC20, 1_000e18 + i - v, 1_000e18 - (v - i)
        );
        _match(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _loanRaw(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "A closes in the match");
        assertEq(a.principal, 0, "the rest written off");
        assertEq(a.collateralAmount, 0, "nothing left under the lien");
        (, uint256 dust,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, true);
        assertEq(dust, 0, "the whole row went to the lender's leg");
        (,,,,, bool active) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN_A);
        assertFalse(active, "snapshot cleared");
        (, uint256 borrowerClaim,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, false);
        assertEq(borrowerClaim, 0, "no top-up, no borrower claim");
    }

    function test_fallbackLeg_underWaterWithATopUp_closesAndReturnsTheTopUp() public {
        uint256 i = _seedFallbackPair(1_000e18);
        _topUpFallbackViaAddCollateral(LOAN_A, 200e18);
        uint256 v = 1_000e18; // the row only: the top-up is never matched

        vm.expectEmit(true, true, false, true, address(diamond));
        emit LibOwedAtInternalMatch.FallbackShortfallAtInternalMatch(
            LOAN_A, mockERC20, 1_000e18 + i - v, 1_000e18 - (v - i)
        );
        _match(LOAN_A, LOAN_B, 0);

        assertEq(uint8(_loanRaw(LOAN_A).status), uint8(LibVaipakam.LoanStatus.InternalMatched));
        (, uint256 borrowerClaim,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, false);
        assertEq(borrowerClaim, 200e18, "the top-up is never matched: it is the borrower's");
    }

    /// @dev A row worth more than principal and interest but less than the
    ///      snapshot due (which carries the 3% bonus): the leg clears the
    ///      loan as a cure would, with no shortfall and no bonus, and the rest
    ///      of the row is the borrower's.
    function test_fallbackLeg_coversPrincipalAndInterest_endsAsACureWithNoBonus() public {
        uint256 i = _seedFallbackPair(1_035e18);
        assertLt(1_000e18 + i, 1_035e18, "fixture: the row covers principal and interest");
        assertLt(1_035e18, 1_000e18 + i + 30e18, "fixture: but not the whole snapshot due");

        vm.recordLogs();
        _match(LOAN_A, LOAN_B, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = LibOwedAtInternalMatch.FallbackShortfallAtInternalMatch.selector;
        for (uint256 k; k < logs.length; ++k) {
            assertTrue(logs[k].topics[0] != topic, "nothing is unpaid: no shortfall");
        }
        LibVaipakam.Loan memory a = _loanRaw(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.InternalMatched), "the leg ended the fallback");
        (,,,,, bool active) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN_A);
        assertFalse(active, "snapshot retired");
        (, uint256 lenderPrincipal,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, true);
        assertEq(lenderPrincipal, 1_000e18, "the lender claim is the principal; the interest is held, no bonus");
        (, uint256 borrowerClaim,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN_A, false);
        assertEq(borrowerClaim, a.collateralAmount, "the rest of the row is the borrower's");
        assertGt(borrowerClaim, 0, "fixture-live: some of the row is left");
    }

    function test_fallbackLeg_partialMatch_paysNoBonus() public {
        // A's row is large; B owes little, so A is matched only in part.
        _seed(LOAN_A, lender, borrower, mockERC20, 1_000e18, mockCollateralERC20, 2_000e18);
        _seed(LOAN_B, lenderB, borrowerB, mockCollateralERC20, 300e18, mockERC20, 400e18);
        vm.warp(T0 + 30 days);
        uint256 i = _interest(1_000e18);
        _enterFallbackViaProducer(LOAN_A);
        uint256 v = 300e18 + _interest(300e18); // B's whole debt sets the value

        _match(LOAN_A, LOAN_B, 0);

        LibVaipakam.Loan memory a = _loanRaw(LOAN_A);
        assertEq(uint8(a.status), uint8(LibVaipakam.LoanStatus.FallbackPending), "A stays in the fallback");
        assertEq(a.principal, 1_000e18 - (v - i), "interest first, then principal; no bonus");
        (,,, uint256 due,,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(LOAN_A);
        // The leg paid all the interest (entry and match at one time, so the
        // frozen figure); what is left is the principal and the bonus,
        // rescaled to the principal left (rounded up), for the close-out in
        // kind only.
        assertEq(due - a.principal, Math.ceilDiv(30e18 * a.principal, 1_000e18), "the bonus is rescaled, not paid");
    }

    function _loanRaw(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }
}
