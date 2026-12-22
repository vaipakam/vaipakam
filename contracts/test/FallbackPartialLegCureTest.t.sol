// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibInterestPayment} from "../src/libraries/LibInterestPayment.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {CustodyInvariantBase} from "./invariants/CustodyInvariantBase.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {RiskMatchLiquidationFacet} from "../src/facets/RiskMatchLiquidationFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {defaultQuote, liquidationQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  FallbackPartialLegCureTest
 * @notice #2448 -- a FallbackPending loan that took a PARTIAL internal-match
 *         leg must stay exactly collateralised in its borrower's vault, so
 *         every later consumer of it works: the cure by top-up, the curing
 *         repayment, the borrower's claim, and a fresh liquidation or default
 *         of the cured loan.
 *
 *         The S0 custody harness (#2141) found the failure on the pre-S2b
 *         code. A partial leg rescaled the fallback snapshot by flooring each
 *         of its three slices independently, so the snapshot fell up to 2
 *         units short of the custody it described. The cure and the curing
 *         repayment then rebuilt the lien from that short sum while
 *         `collateralAmount` still counted the lost units, after which
 *         `triggerLiquidation` (both venues), `triggerDefault` and
 *         `claimAsBorrower` reverted `WithdrawWouldUnderflowLien`: each of
 *         them withdraws `collateralAmount` from a vault that tracked less.
 *
 *         S2b removes both halves. The partial rescale gives the floor
 *         remainder to the borrower slice, so the snapshot totals the custody
 *         row exactly (K5). The cure and the curing repayment move nothing:
 *         they return the row to the pledge (`ReturnedToPledge`) under a lien
 *         that already equals `collateralAmount`, because every partial leg
 *         debits the row, the lien and `collateralAmount` by the same amount
 *         and every top-up credits the lien and `collateralAmount` together.
 *         These cells pin the observable result end to end.
 *
 * @dev    Every cell drives the REAL producers on the {CustodyInvariantBase}
 *         harness (SetupTest's full production cut, an external treasury, one
 *         always-reverting and one paying swap venue, internal matching on).
 *         The loan enters FallbackPending through `triggerLiquidation` with
 *         the reverting venue, so `FallbackCustodyFacet.enterFallback` itself
 *         writes the custody; the partial leg is the real
 *         `triggerInternalMatchLiquidation` against a reverse-pair counter-loan
 *         (WETH principal `p`, USDC collateral `2p`) sized so the leg is
 *         partial for the fallback loan and full for the counter-loan. Under
 *         #3819 the leg consumes `m = p` plus the matcher's fee on top from
 *         the fallback loan's row; `p` is chosen from the live snapshot so
 *         that `m` is the first consumption at which
 *         flooring the three slices independently would strand units, and the
 *         fixture asserts that stranded remainder is non-zero before the leg
 *         runs: at a ratio where independent flooring happens to be exact, no
 *         cell could tell K5 from its mutant. Nothing here writes raw state.
 *
 *         Mutation every cell kills -- K5 reverted to independent flooring of
 *         all three slices (`RiskMatchLiquidationFacet`, the FallbackPending
 *         partial branch of `_settleFallbackOrTransitionPostMatch`): the
 *         rescaled snapshot totals less than the row, so the custody
 *         discriminator (`LibFallbackCustody.isLegacy`, snapshot total != row)
 *         misreads the loan as a Diamond-held legacy row. The cure and the
 *         curing repayment then refuse it by name
 *         (`FallbackCustodyNotVaultHeld`), and the attribution cell reads a
 *         non-zero legacy amount and a snapshot that no longer totals the row.
 */
contract FallbackPartialLegCureTest is CustodyInvariantBase {
    uint256 internal constant PL_HF_HEALTHY = 2e18;
    uint256 internal constant PL_HF_LIQUIDATABLE = 0.9e18;
    /// @dev Inside every admission cap the harness's loans are born under, so a
    ///      top-up at this reading cures a FallbackPending loan.
    uint256 internal constant PL_LTV_HEALTHY = 5_000;
    /// @dev Above the 8500 tier floor plus the widest external-liquidation
    ///      priority window (the external swap path is open), below the 11000
    ///      value-collapse threshold.
    uint256 internal constant PL_LTV_LIQUIDATABLE = 9_600;
    uint256 internal constant PL_LOAN_DAYS = 30;
    /// @dev Past every default-schedule grace bucket for a 30-day term.
    uint256 internal constant PL_PAST_EVERY_GRACE = 8 days;
    uint256 internal constant PL_RATE_BPS = 1_000;
    uint256 internal constant PL_PRINCIPAL = 1_000e18;
    uint256 internal constant PL_COLLATERAL = 2_000e18;
    /// @dev Where the search for the counter-loan's debt `p` starts. The leg
    ///      clears `p` (about 300) of the fallback loan's lender due of about
    ///      1030 (frozen interest first, then principal, the fallback bonus
    ///      last), so that loan keeps most of its principal (a PARTIAL
    ///      leg) while the counter-loan's `p` of principal clears (a full leg,
    ///      #3819: the same value on both sides).
    uint256 internal constant PL_FIRST_LEG_FROM = 300e18;
    /// @dev Cell (c)'s second leg: `p` of about 100 stays below the roughly
    ///      700 of principal the first leg left, so it is partial too.
    uint256 internal constant PL_SECOND_LEG_FROM = 100e18;
    uint256 internal constant PL_TOP_UP = 50e18;
    /// @dev #3819 — the default per-leg matcher fee, on top of the debt a leg
    ///      clears, out of the paying loan's collateral.
    uint256 internal constant PL_MATCH_FEE_BPS = LibVaipakam.DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG;

    /// @notice One fallback loan after its first partial leg.
    struct PlLeg {
        uint256 a; // the FallbackPending loan, partially rescued
        uint256 b; // the counter-loan the leg matched in full
        uint256 m; // collateral the leg consumed from a's custody row (debt + fee)
        uint256 n; // a's custody row after the leg
        uint256 stranded; // units independent flooring would have left in no slice
        uint256 diamondWeth0; // the Diamond's WETH before the leg
    }

    address internal plLender;
    address internal plLender2;
    address internal plBorrower;
    uint256 internal plBorrowerPk;
    address internal plBorrower2;
    uint256 internal plBorrower2Pk;
    address internal plBorrower3;
    uint256 internal plBorrower3Pk;
    address internal plMatcher;
    address internal plLiquidator;

    function setUp() public {
        _deployCustodyHarness();
        plLender = custodyLenders[0];
        plLender2 = custodyLenders[1];
        plBorrower = custodyBorrowers[0];
        plBorrowerPk = custodyBorrowerPks[0];
        plBorrower2 = custodyBorrowers[1];
        plBorrower2Pk = custodyBorrowerPks[1];
        plBorrower3 = custodyBorrowers[2];
        plBorrower3Pk = custodyBorrowerPks[2];
        plMatcher = makeAddr("partialLegMatcher");
        plLiquidator = makeAddr("partialLegLiquidator");
        // Fixture-live: the harness leaves no WETH in the Diamond, so every
        // Diamond balance below starts from a known zero.
        assertEq(IERC20(weth).balanceOf(address(diamond)), 0, "genesis: no WETH in the Diamond");
    }

    // =====================================================================
    //  (a) partial leg, then a cure by top-up, then a fresh forced close
    // =====================================================================

    /// @notice (a) Partial leg, then a cure by top-up: the loan is Active with
    ///         lien == collateralAmount == the vault's encumbrance aggregate
    ///         and tracked balance; a later HF drop then liquidates it through
    ///         the paying venue, which receives exactly the amount the plan sells.
    /// @dev    WHY: this is the #2448 sequence. Before S2b the cure re-liened
    ///         the short snapshot sum, and the liquidation's withdraw of
    ///         `collateralAmount` reverted `WithdrawWouldUnderflowLien`.
    ///         Kills: K5 reverted to independent flooring (the cure refuses the
    ///         loan as legacy, `FallbackCustodyNotVaultHeld`); a cure that
    ///         re-adds the custody to the lien or re-deposits it (the exact
    ///         pledge checks in {_plCureByTopUp}).
    function test_K5a_partialLegThenTopUpCure_swapLiquidationSucceeds() public {
        PlLeg memory f = _plPartialLegOnFallback();
        uint256 c = _plCureByTopUp(f);

        _plSetRisk(f.a, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        LibTestFallbackGate.open(address(diamond), f.a);
        uint256 sellQuote = liquidationQuote(address(diamond), f.a);
        vm.prank(plLiquidator);
        RiskFacet(address(diamond)).triggerLiquidation(f.a, sellQuote, _plRoute(false));

        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the swap liquidation closed the cured loan"
        );
        _plAssertSoldExactly(f.a, c, sellQuote, f.diamondWeth0);
    }

    /// @notice (a2) The same cured loan liquidated through the REVERTING
    ///         venue re-enters FallbackPending, and the new episode's custody
    ///         is exactly the cured collateralAmount, liened in the vault.
    /// @dev    WHY: #2448 named both venues. The failed-swap leg withdraws
    ///         `collateralAmount` first, exactly like the paying one, and the
    ///         producer then credits back what it withdrew; a vault short of
    ///         `collateralAmount` reverted it before any swap ran.
    ///         Kills: K5 reverted to independent flooring (the cure refuses the
    ///         loan); a second entry that does not re-lien what it returns.
    function test_K5a2_partialLegThenTopUpCure_failedVenueReentersExactly() public {
        PlLeg memory f = _plPartialLegOnFallback();
        uint256 c = _plCureByTopUp(f);

        _plSetRisk(f.a, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        LibTestFallbackGate.open(address(diamond), f.a);
        uint256 sellQuote = liquidationQuote(address(diamond), f.a);
        vm.prank(plLiquidator);
        RiskFacet(address(diamond)).triggerLiquidation(f.a, sellQuote, _plRoute(true));

        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "the reverting venue re-entered FallbackPending"
        );
        _plAssertReentered(f.a, c, f.diamondWeth0);
    }

    /// @notice (a3) The cured loan defaults at grace end through the paying
    ///         venue, which receives exactly the amount the plan sells.
    /// @dev    WHY: #2448's `triggerDefault` revert. The time-based default
    ///         releases the lien and withdraws `collateralAmount` like the HF
    ///         liquidation, through its own facet, so it is pinned on its own.
    ///         Kills: K5 reverted to independent flooring (the cure refuses the
    ///         loan as legacy).
    function test_K5a3_partialLegThenTopUpCure_defaultAtGraceEndSucceeds() public {
        PlLeg memory f = _plPartialLegOnFallback();
        uint256 c = _plCureByTopUp(f);

        LibVaipakam.Loan memory l = _plLoan(f.a);
        vm.warp(uint256(l.startTime) + l.durationDays * 1 days + PL_PAST_EVERY_GRACE);
        LibTestFallbackGate.open(address(diamond), f.a);
        uint256 sellQuote = defaultQuote(address(diamond), f.a);
        vm.prank(plLiquidator);
        DefaultedFacet(address(diamond)).triggerDefault(f.a, sellQuote, _plRoute(false));

        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "the time-based default closed the cured loan"
        );
        _plAssertSoldExactly(f.a, c, sellQuote, f.diamondWeth0);
    }

    /// @notice (a4) The cured loan's default through the REVERTING venue
    ///         re-enters FallbackPending with custody of exactly
    ///         collateralAmount.
    /// @dev    WHY: the DefaultedFacet producer path of (a2); the two forced
    ///         closes share one fallback host but withdraw through their own
    ///         code. Kills: K5 reverted to independent flooring (the cure
    ///         refuses the loan as legacy).
    function test_K5a4_partialLegThenTopUpCure_defaultThroughFailedVenueReentersExactly() public {
        PlLeg memory f = _plPartialLegOnFallback();
        uint256 c = _plCureByTopUp(f);

        LibVaipakam.Loan memory l = _plLoan(f.a);
        vm.warp(uint256(l.startTime) + l.durationDays * 1 days + PL_PAST_EVERY_GRACE);
        LibTestFallbackGate.open(address(diamond), f.a);
        uint256 sellQuote = defaultQuote(address(diamond), f.a);
        vm.prank(plLiquidator);
        DefaultedFacet(address(diamond)).triggerDefault(f.a, sellQuote, _plRoute(true));

        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "the reverting venue re-entered FallbackPending"
        );
        _plAssertReentered(f.a, c, f.diamondWeth0);
    }

    // =====================================================================
    //  (b) partial leg, then a curing full repayment, then the claim
    // =====================================================================

    /// @notice (b) Partial leg, then a full repayment that cures: the loan is
    ///         Repaid with its lien equal to collateralAmount, and
    ///         `claimAsBorrower` pays exactly collateralAmount and releases it.
    /// @dev    WHY: #2448's `claimAsBorrower` revert. The curing repayment
    ///         records `collateralAmount` as the borrower's claim, so the vault
    ///         must hold and lien exactly that; before S2b it held the short
    ///         snapshot sum and the claim's withdraw underflowed.
    ///         Kills: K5 reverted to independent flooring (the curing
    ///         repayment refuses the loan as legacy,
    ///         `FallbackCustodyNotVaultHeld`); a curing repayment that
    ///         re-deposits or re-liens the custody (the pledge checks).
    function test_K5b_partialLegThenRepayCure_claimAsBorrowerPaysExactlyTheCollateral() public {
        PlLeg memory f = _plPartialLegOnFallback();
        uint256 c = _plLoan(f.a).collateralAmount;
        assertEq(c, f.n, "fixture-live: the collateral is the surviving custody row");
        _plFund(plBorrower, usdc, 2 * PL_PRINCIPAL);

        vm.prank(plBorrower);
        RepayFacet(address(diamond)).repayLoan(f.a);
        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "fixture-live: the full repayment cured and closed the partially rescued loan"
        );

        assertEq(_plRow(f.a), 0, "the custody returned to the pledge");
        _plAssertPledge(f.a, c);
        (, uint256 owed, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(f.a, false);
        assertEq(owed, c, "the borrower is owed exactly collateralAmount");
        assertFalse(claimed, "and has not claimed it yet");
        assertEq(_plBal(weth, address(diamond)), f.diamondWeth0, "the curing repayment moved nothing through the Diamond");

        uint256 owned0 = _owned(plBorrower, weth); // #3387: the claim credits the vault
        vm.prank(plBorrower);
        ClaimFacet(address(diamond)).claimAsBorrower(f.a);

        assertEq(_owned(plBorrower, weth) - owned0, c, "the claim pays exactly collateralAmount");
        assertEq(_plLien(f.a), 0, "and releases the lien");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(plBorrower, weth, 0),
            0,
            "nothing stays encumbered"
        );
        // #3387: the claim leaves the collateral in the borrower's own vault as
        // free money, so the vault's whole balance is the borrower's free credit.
        assertEq(
            _plBal(weth, _plVault(plBorrower)),
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(plBorrower, weth, 0),
            "the vault keeps none of the loan's collateral: all of it is the borrower's free money"
        );
        assertEq(_plBal(weth, address(diamond)), f.diamondWeth0, "the Diamond was never a waypoint");
    }

    // =====================================================================
    //  (c) the Diamond never holds the loan's collateral after a leg
    // =====================================================================

    /// @notice (c) Across two lossy partial legs, a non-curing top-up, the
    ///         curing repayment and the claim, the Diamond's WETH never moves
    ///         and the borrower's vault holds, liens and tracks exactly
    ///         collateralAmount, which is the custody row plus the top-up with
    ///         every unit of the row in a snapshot slice. The claim then pays
    ///         out all of it.
    /// @dev    WHY: no user asset rests in protocol custody across
    ///         transactions (#2141, Option F), and no unit of a fallback
    ///         loan's collateral is owned by nobody. Two legs, because K5 is an
    ///         induction (each leg's rescale assumes the previous one left the
    ///         snapshot equal to the row); a single leg would not reach the
    ///         second step.
    ///         Kills: K5 reverted to independent flooring (after the first leg
    ///         the legacy reading is the short snapshot total, not 0, and the
    ///         snapshot no longer totals the row); any leg or top-up that
    ///         routes collateral through the Diamond (the balance delta).
    function test_K5c_partialLegs_diamondNeverHoldsTheCollateral() public {
        PlLeg memory f = _plPartialLegOnFallback();
        _plAssertAttributed(f.a, 0, f.diamondWeth0);

        (,, uint256 n2,) =
            _plLossyPartialLeg(f.a, plLender2, plBorrower3, plBorrower3Pk, PL_SECOND_LEG_FROM);
        assertLt(n2, f.n, "fixture-live: the second leg consumed more of the row");
        _plAssertAttributed(f.a, 0, f.diamondWeth0);

        // The risk readings are still liquidatable (set by the producer
        // fixture), so this top-up lands under the lien without curing.
        _plTopUp(f.a, PL_TOP_UP);
        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "fixture-live: the top-up did not cure"
        );
        _plAssertAttributed(f.a, PL_TOP_UP, f.diamondWeth0);

        uint256 c = _plLoan(f.a).collateralAmount;
        _plFund(plBorrower, usdc, 2 * PL_PRINCIPAL);
        vm.prank(plBorrower);
        RepayFacet(address(diamond)).repayLoan(f.a);
        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "fixture-live: the full repayment cured and closed the loan"
        );
        assertEq(_plBal(weth, address(diamond)), f.diamondWeth0, "the curing repayment moved nothing through the Diamond");
        _plAssertPledge(f.a, c);

        uint256 owned0 = _owned(plBorrower, weth); // #3387: the claim credits the vault
        vm.prank(plBorrower);
        ClaimFacet(address(diamond)).claimAsBorrower(f.a);
        assertEq(
            _owned(plBorrower, weth) - owned0,
            c,
            "the claim pays out every unit: the two lossy legs stranded none"
        );
        assertEq(_plBal(weth, address(diamond)), f.diamondWeth0, "and none of it ever rested in the Diamond");
    }

    // =====================================================================
    //  (d) interest a partial leg paid is not charged again by a cure
    // =====================================================================

    /// @dev Days before the fallback entry, in the fallback before the leg,
    ///      and between the leg and the cure. All inside the 30-day term, so
    ///      the cure owes no late fee and every figure below is interest.
    uint256 internal constant PL_D_BEFORE_ENTRY = 20 days;
    uint256 internal constant PL_D_IN_FALLBACK = 3 days;
    uint256 internal constant PL_D_TO_CURE = 1 days;

    /// @notice One fallback loan after a partial leg that paid interest.
    struct PlInterestLeg {
        uint256 a;
        uint256 start; // the loan's accrual start (its start time)
        uint256 frozen; // the snapshot's frozen interest before the leg
        uint256 paid; // the interest the leg paid
        uint256 matchedAt; // the leg's timestamp
        uint256 principalAfter; // the loan's principal after the leg
        uint256 treasuryPaid; // the treasury's share of `paid`, taken at the leg
    }

    /// @notice (d1) A leg that clears only part of the interest due, then a
    ///         curing repayment: the repayment charges the loan's interest less
    ///         what the leg paid, so the lender side is paid each unit once.
    /// @dev    WHY: the cure prices interest from the loan's own clock, so the
    ///         leg must book its interest there (design ruling 2026-12-01: a
    ///         leg pays what a cure of that part would pay). Kills: a leg that
    ///         pays its interest outside the interest booking (the cure
    ///         charges `paid` again).
    function test_K5d1_interestOnlyLegThenRepayCure_chargesTheRestOnce() public {
        PlInterestLeg memory f = _plInterestLeg(2e18);
        assertLt(f.paid, f.frozen, "fixture-live: the leg paid part of the frozen interest");
        assertEq(f.principalAfter, PL_PRINCIPAL, "fixture-live: and no principal");

        vm.warp(block.timestamp + PL_D_TO_CURE);
        uint256 interest = _plProRata(PL_PRINCIPAL, block.timestamp - f.start) - f.paid;
        _plAssertRepayCharges(f.a, PL_PRINCIPAL + interest, 0);
    }

    /// @notice (d2) A leg that clears all the interest due (the frozen figure
    ///         and the waiting period since entry) and part of the principal,
    ///         then a curing repayment: the repayment charges only the interest
    ///         the principal left has earned since the leg.
    /// @dev    Kills: a leg paying the frozen interest only (the waiting
    ///         period is then owed and the leg is short of it); the leg not
    ///         booking its interest (the cure charges it again); a principal
    ///         cut without closing the segment (the cure prices the whole
    ///         segment on the lower principal).
    function test_K5d2_principalLegThenRepayCure_chargesTheRestOnce() public {
        PlInterestLeg memory f = _plInterestLeg(PL_FIRST_LEG_FROM);
        assertGt(f.paid, f.frozen, "fixture-live: the leg paid all the interest due, past the frozen figure");
        assertLt(f.principalAfter, PL_PRINCIPAL, "fixture-live: and part of the principal");

        vm.warp(block.timestamp + PL_D_TO_CURE);
        _plAssertRepayCharges(f.a, f.principalAfter + _plExpectedAfterPrincipalLeg(f), 0);
    }

    /// @notice (d3) The same leg, then a cure by top-up and a later
    ///         repayment of the now Active loan: the repayment charges the same
    ///         interest as the curing repayment would, so neither cure route
    ///         charges the leg's interest twice.
    /// @dev    Kills: as (d2), through `AddCollateralFacet`'s cure, which
    ///         leaves the settled interest and the accrual clock as the leg
    ///         left them.
    function test_K5d3_principalLegThenTopUpCureThenRepay_chargesTheRestOnce() public {
        PlInterestLeg memory f = _plInterestLeg(PL_FIRST_LEG_FROM);
        _plSetRisk(f.a, PL_HF_HEALTHY, PL_LTV_HEALTHY);
        _plTopUp(f.a, PL_TOP_UP);
        assertEq(
            uint8(_plStatus(f.a)), uint8(LibVaipakam.LoanStatus.Active), "fixture-live: the top-up cured the loan"
        );

        vm.warp(block.timestamp + PL_D_TO_CURE);
        _plAssertRepayCharges(f.a, f.principalAfter + _plExpectedAfterPrincipalLeg(f), 0);
    }

    /// @notice (d4) The same top-up cure after an interest-only leg.
    function test_K5d4_interestOnlyLegThenTopUpCureThenRepay_chargesTheRestOnce() public {
        PlInterestLeg memory f = _plInterestLeg(2e18);
        _plSetRisk(f.a, PL_HF_HEALTHY, PL_LTV_HEALTHY);
        _plTopUp(f.a, PL_TOP_UP);
        assertEq(
            uint8(_plStatus(f.a)), uint8(LibVaipakam.LoanStatus.Active), "fixture-live: the top-up cured the loan"
        );

        vm.warp(block.timestamp + PL_D_TO_CURE);
        uint256 interest = _plProRata(PL_PRINCIPAL, block.timestamp - f.start) - f.paid;
        _plAssertRepayCharges(f.a, PL_PRINCIPAL + interest, 0);
    }

    // =====================================================================
    //  (e) a leg ends a fallback the way a cure ends it (ruling 2026-12-01)
    // =====================================================================

    /// @dev The counter-loan's debt for a FULL leg on the fallback loan: more
    ///      than the fallback loan owes, so its leg clears all of it, while
    ///      the counter-loan's own leg stays partial.
    uint256 internal constant PL_FULL_LEG_P = 1_100e18;

    /// @notice (e1) A leg that clears the interest and the principal ends the
    ///         fallback as a cure would: the snapshot retired, the custody row
    ///         returned to the pledge, the lender paid principal and the
    ///         clock's interest less the treasury's share, no fallback bonus,
    ///         and the rest of the collateral the borrower position's claim.
    /// @dev    Kills: a leg that pays the bonus (the lender total exceeds
    ///         principal plus interest); a leg sized on the snapshot due (the
    ///         leg is not full at the cure's figure); a full leg that keeps
    ///         the snapshot or the custody row.
    function test_K5e1_fullLegOnFallback_endsAsACureWithNoBonus() public {
        (uint256 a,,) = _plFallbackLoan();
        vm.warp(block.timestamp + PL_D_IN_FALLBACK);
        uint256 diamond0 = _plBal(weth, address(diamond));
        uint256 b = _plOpen(plLender2, plBorrower2, plBorrower2Pk, weth, PL_FULL_LEG_P, usdc, 2 * PL_FULL_LEG_P);
        _plSetRisk(b, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        uint256 interest = RepayFacet(address(diamond)).calculateRepaymentAmount(a) - PL_PRINCIPAL;
        assertGt(interest, 0, "fixture-live: the loan owes interest");
        assertLt(
            PL_PRINCIPAL + interest, _plDue(a), "fixture-live: the cure's figure is below the snapshot due (the bonus)"
        );
        uint256 held0 = TestMutatorFacet(address(diamond)).getHeldForLenderRaw(a);
        address owner_ = _plLoan(a).borrower;

        vm.recordLogs();
        vm.prank(plMatcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(a, b, 0);
        (uint256 paid, uint256 lenderPaid, uint256 treasuryPaid) = _plBooked(a);

        assertEq(
            uint8(_plStatus(a)), uint8(LibVaipakam.LoanStatus.InternalMatched), "the leg cleared the fallback loan"
        );
        assertEq(
            uint8(_plStatus(b)), uint8(LibVaipakam.LoanStatus.Active), "fixture-live: and part of the counter-loan"
        );
        assertEq(paid, interest, "the leg paid the cure's interest");
        assertEq(_plLoan(a).principal, 0, "and all the principal");
        (,,,,, bool active,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(a);
        assertFalse(active, "the snapshot is retired");
        (uint256 row, uint256 legacy) = _plCustody(a);
        assertEq(row, 0, "the custody row returned to the pledge");
        assertEq(legacy, 0, "nothing reads as Diamond-held");

        (address claimAsset, uint256 claimPrincipal,) = ClaimViewFacet(address(diamond)).getClaimableAmount(a, true);
        assertEq(claimAsset, usdc, "the lender claim is in the lending asset");
        uint256 lenderTotal = claimPrincipal + TestMutatorFacet(address(diamond)).getHeldForLenderRaw(a) - held0;
        assertEq(
            lenderTotal,
            PL_PRINCIPAL + interest - treasuryPaid,
            "the lender is paid principal and interest less the treasury's share, and no bonus"
        );
        assertEq(lenderPaid, interest - treasuryPaid, "the lender's share of the interest");

        uint256 left = _plLoan(a).collateralAmount;
        assertGt(left, 0, "fixture-live: collateral is left after the leg");
        (address keptAsset, uint256 kept,) = ClaimViewFacet(address(diamond)).getClaimableAmount(a, false);
        assertEq(keptAsset, weth, "the borrower claim is the collateral");
        assertEq(kept, left, "the borrower claim is the rest of the collateral");
        assertEq(_plBal(weth, _plVault(owner_)), left, "and it rests in the borrower's vault");
        assertEq(_plLien(a), left, "pledged exactly");
        assertEq(_plBal(weth, address(diamond)), diamond0, "the Diamond holds none of it");
    }

    /// @notice (e2) The treasury's take on a loan's interest is the same
    ///         whether a part leg ran before the cure or not: the leg takes
    ///         its share of the interest it pays, and the cure the share of the
    ///         rest.
    /// @dev    Interest-only leg, so the principal (and the clock's total
    ///         interest at the cure) is the same on both routes; each share
    ///         rounds down once, so the two routes may differ by one unit.
    ///         Kills: a leg that pays the lender the treasury's share (the
    ///         treasury is short on the leg route).
    function test_K5e2_partLegThenCure_treasuryTakesTheSameAsACureAlone() public {
        uint256 s0 = vm.snapshotState();
        PlInterestLeg memory f = _plInterestLeg(2e18);
        assertEq(f.principalAfter, PL_PRINCIPAL, "fixture-live: an interest-only leg");
        uint256 cureAt = block.timestamp + PL_D_TO_CURE;
        vm.warp(cureAt);
        uint256 t0 = _plBal(usdc, treasuryEOA);
        _plAssertRepayCharges(f.a, PL_PRINCIPAL + _plProRata(PL_PRINCIPAL, cureAt - f.start) - f.paid, 0);
        uint256 withLeg = f.treasuryPaid + (_plBal(usdc, treasuryEOA) - t0);

        vm.revertToState(s0);
        // Mocked calls survive the revert, and the loan reopens under the same
        // id: give it the healthy readings it opens with again.
        _plSetRisk(f.a, PL_HF_HEALTHY, PL_LTV_HEALTHY);
        (uint256 a, uint256 start,) = _plFallbackLoan();
        assertEq(a, f.a, "fixture-live: the loan reopened under the same id");
        assertEq(start, f.start, "fixture-live: the same loan on both routes");
        vm.warp(cureAt);
        t0 = _plBal(usdc, treasuryEOA);
        _plAssertRepayCharges(a, PL_PRINCIPAL + _plProRata(PL_PRINCIPAL, cureAt - start), 0);
        uint256 cureAlone = _plBal(usdc, treasuryEOA) - t0;

        assertGt(cureAlone, 0, "fixture-live: the cure pays the treasury a share");
        assertApproxEqAbs(withLeg, cureAlone, 1, "the treasury takes the same with or without the leg");
    }

    /// @notice (e3) A part leg, then the close-out in kind: the treasury keeps
    ///         both fees, the cut of the interest it took at the leg and its
    ///         fallback due scaled to what is left, paid from the collateral.
    /// @dev    Design correction 2026-12-01: the two are different fees with
    ///         different payers (the cut is out of the lender's interest, the
    ///         fallback due is the borrower's), so they are never netted. The
    ///         part-leg assertions ({_plAssertPartLegSnapshot}) pin the slice
    ///         and the due to the scaled figures; this cell follows them to
    ///         the in-kind claim. Kills: netting the cut against the treasury
    ///         due (the slice the treasury receives falls and the borrower's
    ///         rises by it).
    function test_K5e3_partLegThenInKindClose_treasuryKeepsTheCutAndTheScaledDue() public {
        PlInterestLeg memory f = _plInterestLeg(PL_FIRST_LEG_FROM);
        assertLt(f.principalAfter, PL_PRINCIPAL, "fixture-live: a leg that cleared principal");
        assertGt(f.treasuryPaid, 0, "fixture-live: the treasury took a cut at the leg");
        (uint256 l, uint256 t, uint256 b) = _plSlices(f.a);
        assertGt(t, 0, "fixture-live: a treasury slice is left");

        uint256 treasuryWeth0 = _plBal(weth, treasuryEOA);
        uint256 lenderWeth0 = _plBal(weth, _plVault(plLender));
        vm.prank(plLender);
        ClaimFacet(address(diamond)).claimAsLender(f.a);

        assertEq(_plBal(weth, treasuryEOA) - treasuryWeth0, t, "the treasury receives its whole scaled slice in kind");
        assertEq(_plBal(weth, _plVault(plLender)) - lenderWeth0, l, "the lender's vault receives its slice");
        (, uint256 kept,) = ClaimViewFacet(address(diamond)).getClaimableAmount(f.a, false);
        assertEq(kept, b, "the borrower keeps the rest, which gained nothing from the cut");
    }

    // =====================================================================
    //  (f) a loan with the full-term interest flag: a leg charges the clock
    // =====================================================================

    /// @notice (f1) A FULL leg on a full-term fallback loan charges the
    ///         interest on the loan's clock, not the full-term minimum a
    ///         borrower's own repayment would pay.
    /// @dev    Reading 2 of the ruling: the minimum prices the borrower's own
    ///         early repayment; a match is not the borrower's choice. Kills: a
    ///         leg sized on the repayment quote (the full-term figure).
    function test_K5f1_fullTermFlag_fullLegChargesClockInterest() public {
        plFullTerm = true;
        (uint256 a, uint256 start,) = _plFallbackLoan();
        assertTrue(_plLoan(a).useFullTermInterest, "fixture-live: the loan carries the full-term flag");
        vm.warp(block.timestamp + PL_D_IN_FALLBACK);
        plFullTerm = false;
        uint256 b = _plOpen(plLender2, plBorrower2, plBorrower2Pk, weth, PL_FULL_LEG_P, usdc, 2 * PL_FULL_LEG_P);
        _plSetRisk(b, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        // Read after opening the counter-loan, which may move the clock.
        uint256 clock = _plProRata(PL_PRINCIPAL, block.timestamp - start);
        assertGt(
            RepayFacet(address(diamond)).calculateRepaymentAmount(a) - PL_PRINCIPAL,
            clock,
            "fixture-live: a repayment now would charge the full-term minimum, above the clock"
        );

        vm.recordLogs();
        vm.prank(plMatcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(a, b, 0);
        (uint256 paid,,) = _plBooked(a);

        assertEq(
            uint8(_plStatus(a)), uint8(LibVaipakam.LoanStatus.InternalMatched), "fixture-live: the leg was full"
        );
        assertEq(paid, clock, "the full leg charged the clock's interest, not the full-term minimum");
    }

    /// @notice (f2) A PART leg on a full-term fallback loan charges the
    ///         clock's interest too, and a cure afterwards charges the
    ///         full-term minimum on the principal left only.
    /// @dev    The leg restarts the accrual on the principal left, so the
    ///         minimum the cure applies runs from the leg to the term's end on
    ///         that principal. Kills: a leg charging the full-term figure; a
    ///         cure charging the minimum on the principal before the leg.
    function test_K5f2_fullTermFlag_partLegChargesClock_cureMinimumOnPrincipalLeft() public {
        plFullTerm = true;
        PlInterestLeg memory f = _plInterestLeg(PL_FIRST_LEG_FROM);
        assertTrue(_plLoan(f.a).useFullTermInterest, "fixture-live: the loan carries the full-term flag");
        assertLt(f.principalAfter, PL_PRINCIPAL, "fixture-live: the leg cleared principal");
        // {_plInterestLeg} already pins the leg's interest to the clock's.
        assertEq(f.paid, _plProRata(PL_PRINCIPAL, f.matchedAt - f.start), "the part leg charged the clock's interest");

        vm.warp(block.timestamp + PL_D_TO_CURE);
        uint256 termEnd = f.start + PL_LOAN_DAYS * 1 days;
        assertLt(block.timestamp, termEnd, "fixture-live: the cure comes inside the term, so the minimum binds");
        _plAssertRepayCharges(
            f.a, f.principalAfter + _plProRata(f.principalAfter, termEnd - f.matchedAt), 2
        );
    }

    // =====================================================================
    //  (g) a part leg never leaves a loan with no principal
    // =====================================================================

    /// @notice (g1) Whatever the counter-loan's size and however late the
    ///         match (inside or past the term, so with and without a late
    ///         fee), a leg that does not clear a loan leaves it principal.
    /// @dev    The split rounds a part leg's principal down from `rest x BPS /
    ///         (BPS + lateFeeBps)`; this pins the rule that a FallbackPending
    ///         (or Active) loan with zero principal cannot exist after a leg.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_K5g1_partLegAlwaysLeavesPrincipal(uint256 p, uint256 late) public {
        p = bound(p, 1e15, 1_200e18);
        late = bound(late, 0, 20 days);
        (uint256 a,,) = _plFallbackLoan();
        vm.warp(block.timestamp + late);
        uint256 b = _plOpen(plLender2, plBorrower2, plBorrower2Pk, weth, p, usdc, 2 * p);
        _plSetRisk(b, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        vm.prank(plMatcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(a, b, 0);
        uint256[2] memory ids = [a, b];
        for (uint256 i; i < 2; ++i) {
            LibVaipakam.Loan memory l = _plLoan(ids[i]);
            if (l.status == LibVaipakam.LoanStatus.FallbackPending || l.status == LibVaipakam.LoanStatus.Active) {
                assertGt(l.principal, 0, "a loan the leg did not clear keeps principal");
            }
        }
    }

    /// @dev Interest on the old principal up to the leg, less what the leg
    ///      paid, plus interest on the principal left since the leg.
    function _plExpectedAfterPrincipalLeg(PlInterestLeg memory f) internal view returns (uint256) {
        return _plProRata(PL_PRINCIPAL, f.matchedAt - f.start) - f.paid
            + _plProRata(f.principalAfter, block.timestamp - f.matchedAt);
    }

    /// @dev The loan at `PL_PRINCIPAL`, entered into FallbackPending after
    ///      {PL_D_BEFORE_ENTRY} so it has frozen interest, then one partial leg
    ///      {PL_D_IN_FALLBACK} later at the first lossy debt from `from`.
    ///      Reads the leg's own interest booking: it states the interest the
    ///      leg paid and the treasury's share of it.
    function _plInterestLeg(uint256 from) internal returns (PlInterestLeg memory f) {
        (f.a, f.start, f.frozen) = _plFallbackLoan();
        vm.warp(block.timestamp + PL_D_IN_FALLBACK);

        _plLossyPartialLeg(f.a, plLender2, plBorrower2, plBorrower2Pk, from);
        // Read after the leg: opening the counter-loan may move the clock.
        f.matchedAt = block.timestamp;
        (f.paid, f.treasuryPaid) = (plLastPaid, plLastTreasuryPaid);
        f.principalAfter = _plLoan(f.a).principal;
        if (f.principalAfter < PL_PRINCIPAL) {
            assertEq(
                f.paid,
                _plProRata(PL_PRINCIPAL, f.matchedAt - f.start),
                "interest first: all the clock's interest before any principal"
            );
            assertGt(f.paid, f.frozen, "which covers the waiting period too, not only the frozen figure");
        }
    }

    /// @dev The loan at `PL_PRINCIPAL`, entered into FallbackPending by the
    ///      real producer after {PL_D_BEFORE_ENTRY}. Fixture-live: the
    ///      snapshot's frozen interest is the clock's interest at entry.
    function _plFallbackLoan() internal returns (uint256 a, uint256 start, uint256 frozen) {
        a = _plOpen(plLender, plBorrower, plBorrowerPk, usdc, PL_PRINCIPAL, weth, PL_COLLATERAL);
        start = _plLoan(a).startTime;
        vm.warp(block.timestamp + PL_D_BEFORE_ENTRY);
        _plLiquidateToFallback(a);
        frozen = _plDue(a) - PL_PRINCIPAL - (PL_PRINCIPAL * _plBonusBps(a)) / 10_000;
        assertEq(
            frozen,
            _plProRata(PL_PRINCIPAL, block.timestamp - start),
            "fixture-live: the frozen interest is the clock's interest at entry"
        );
    }

    /// @dev The fallback bonus in bps the loan snapshotted (3% default).
    function _plBonusBps(uint256 a) internal view returns (uint256) {
        uint256 bps = _plLoan(a).fallbackLenderBonusBpsAtInit;
        return bps == 0 ? 300 : bps;
    }

    /// @dev The one interest booking a leg made on loan `a`, from the logs
    ///      recorded since `vm.recordLogs()`: the interest it paid, the
    ///      lender's share and the treasury's share. Asserts the booking is
    ///      the internal-match source, arrived in full, settled once on the
    ///      loan's clock, and that the treasury took its share at the leg.
    function _plBooked(uint256 a) internal returns (uint256 gross, uint256 lenderPaid, uint256 treasuryPaid) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = LibInterestPayment.InterestPaymentBooked.selector;
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != topic || uint256(logs[i].topics[1]) != a) continue;
            assertEq(
                uint256(logs[i].topics[2]), LibInterestPayment.SOURCE_INTERNAL_MATCH, "booked as a match payment"
            );
            uint256 recovered;
            uint256 settled;
            (, gross, recovered, lenderPaid, treasuryPaid, settled) =
                abi.decode(logs[i].data, (address, uint256, uint256, uint256, uint256, uint256));
            assertEq(recovered, gross, "the leg's interest arrived in full");
            assertEq(settled, gross, "and is settled on the loan's clock once");
            assertEq(lenderPaid + treasuryPaid, gross, "split between the lender and the treasury");
            assertGt(treasuryPaid, 0, "the treasury took its share at the leg (#4127)");
            ++seen;
        }
        assertEq(seen, 1, "the leg booked its interest once, through the one interest booking");
    }

    /// @dev The repayment's quote and the stored borrower's actual payment
    ///      both equal `expected`, within `tolerance` above it (never below:
    ///      the lender is never short).
    function _plAssertRepayCharges(uint256 loanId, uint256 expected, uint256 tolerance) internal {
        uint256 quote = RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
        assertGe(quote, expected, "the cure charges no less than the interest still owed");
        assertLe(quote, expected + tolerance, "and does not charge the leg's interest again");
        _plFund(plBorrower, usdc, quote);
        uint256 before = _plBal(usdc, plBorrower);
        vm.prank(plBorrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(
            uint8(_plStatus(loanId)), uint8(LibVaipakam.LoanStatus.Repaid), "fixture-live: the repayment closed the loan"
        );
        assertEq(before - _plBal(usdc, plBorrower), quote, "the borrower paid exactly the quote");
    }

    function _plProRata(uint256 principal, uint256 secs) internal pure returns (uint256) {
        return (principal * PL_RATE_BPS * secs) / (365 days * 10_000);
    }

    // =====================================================================
    //  Fixtures
    // =====================================================================

    /// @dev A forward loan (USDC principal, WETH collateral at twice that)
    ///      entered into FallbackPending by the real HF producer, then one
    ///      lossy partial leg through the real explicit match.
    function _plPartialLegOnFallback() internal returns (PlLeg memory f) {
        f.a = _plOpen(plLender, plBorrower, plBorrowerPk, usdc, PL_PRINCIPAL, weth, PL_COLLATERAL);
        _plLiquidateToFallback(f.a);
        (uint256 row, uint256 legacy) = _plCustody(f.a);
        assertEq(row, PL_COLLATERAL, "fixture-live: the custody row is the whole collateral");
        assertEq(legacy, 0, "fixture-live: nothing reads as Diamond-held");
        f.diamondWeth0 = _plBal(weth, address(diamond));
        (f.b, f.m, f.n, f.stranded) =
            _plLossyPartialLeg(f.a, plLender2, plBorrower2, plBorrower2Pk, PL_FIRST_LEG_FROM);
    }

    /// @dev One partial leg on the FallbackPending loan `a`, at the first
    ///      counter-loan debt `p >= from` whose consumption `m` (`p` plus the
    ///      matcher's fee on top, #3819) would strand units if the CURRENT
    ///      snapshot's three slices were floored independently
    ///      ({_plPickLossyConsumption}). The counter-loan lends `p` WETH against
    ///      `2p` USDC, so leg Y takes exactly `m` of a's row and leg X clears
    ///      `p` of a's lender due, its interest-and-bonus part first and then
    ///      principal. Fixture-live: the leg is partial for `a` and full for
    ///      the counter-loan, and the row dropped by exactly `m`.
    function _plLossyPartialLeg(
        uint256 a,
        address lender_,
        address borrower_,
        uint256 borrowerPk_,
        uint256 from
    ) internal returns (uint256 b, uint256 m, uint256 n, uint256 stranded) {
        uint256 p;
        (p, m, n, stranded) = _plPickLossyConsumption(a, from);
        b = _plOpen(lender_, borrower_, borrowerPk_, weth, p, usdc, 2 * p);
        _plSetRisk(b, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        PlBefore memory w = _plBefore(a, p, n);
        vm.recordLogs();
        vm.prank(plMatcher);
        RiskMatchLiquidationFacet(address(diamond)).triggerInternalMatchLiquidation(a, b, 0);
        (plLastPaid,, plLastTreasuryPaid) = _plBooked(a);

        assertEq(
            uint8(_plStatus(a)),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "fixture-live: the leg was PARTIAL for the fallback loan"
        );
        assertEq(
            uint8(_plStatus(b)),
            uint8(LibVaipakam.LoanStatus.InternalMatched),
            "fixture-live: and full for the counter-loan"
        );
        assertEq(_plRow(a), n, "fixture-live: the leg consumed exactly m of the custody row");
        _plAssertPartLegSnapshot(a, w);
    }

    /// @notice A fallback loan's figures just before a part leg.
    struct PlBefore {
        uint256 p; // the debt the leg clears on the fallback loan
        uint256 n; // the custody row the leg leaves
        uint256 principal0;
        uint256 due0;
        uint256 interestNow; // what a cure would charge now, less the principal
        uint256 treasuryDue0;
        uint256 treasurySlice0;
        uint256 row0;
    }

    function _plBefore(uint256 a, uint256 p, uint256 n) internal view returns (PlBefore memory w) {
        w.p = p;
        w.n = n;
        w.principal0 = _plLoan(a).principal;
        w.due0 = _plDue(a);
        // The interest the leg pays first (no late fee inside the term): what a
        // cure would charge, read from the loan's clock where the full-term
        // minimum would make the repayment quote larger (a leg never charges
        // the minimum; one leg in, the clock still starts at the loan's start).
        w.interestNow = _plLoan(a).useFullTermInterest
            ? _plProRata(w.principal0, block.timestamp - _plLoan(a).startTime)
            : RepayFacet(address(diamond)).calculateRepaymentAmount(a) - w.principal0;
        (, w.treasurySlice0,,, w.treasuryDue0,,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(a);
        w.row0 = _plRow(a);
    }

    /// @dev After a part leg (design ruling 2026-12-01): the leg paid the
    ///      cure's interest, then principal, and no fallback bonus; the loan
    ///      keeps principal; the snapshot's due is the principal left, the
    ///      frozen interest the leg did not pay and the bonus rescaled; and the
    ///      treasury's due and slice scale with what is left only (#4127).
    function _plAssertPartLegSnapshot(uint256 a, PlBefore memory w) internal view {
        uint256 principal1 = w.principal0 - (w.p > w.interestNow ? w.p - w.interestNow : 0);
        assertEq(_plLoan(a).principal, principal1, "fixture-live: the cure's interest first, then principal");
        assertGt(principal1, 0, "a part leg never leaves a fallback loan with no principal");
        // The bonus is sized on the principal at entry (`LibFallback.lenderBonus`,
        // the snapshotted bps, 3% default); a rescale rounds up, so a second
        // leg's reading of it is within a unit.
        uint256 bonus0 = Math.ceilDiv((PL_PRINCIPAL * _plBonusBps(a)) / 10_000 * w.principal0, PL_PRINCIPAL);
        uint256 frozen1 = w.due0 - w.principal0 - bonus0;
        uint256 paidInterest = w.p < w.interestNow ? w.p : w.interestNow;
        frozen1 = frozen1 > paidInterest ? frozen1 - paidInterest : 0;
        uint256 due1 = _plDue(a);
        assertApproxEqAbs(
            due1,
            principal1 + frozen1 + Math.ceilDiv(bonus0 * principal1, w.principal0),
            2,
            "the due left: principal left, unpaid frozen interest, bonus rescaled"
        );
        // The treasury's at-fallback due and slice scale with the snapshot (by
        // the smaller of the row and the due fractions) and nothing else: the
        // cut the treasury took of the leg's interest is the lender's, never
        // netted against the borrower's due (#4127, design correction
        // 2026-12-01). So the borrower's slice gains nothing from the cut.
        (uint256 l1, uint256 t1, uint256 b1) = _plSlices(a);
        (,,,, uint256 treasuryDue1,,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(a);
        assertEq(
            treasuryDue1,
            Math.min((w.treasuryDue0 * w.n) / w.row0, (w.treasuryDue0 * due1) / w.due0),
            "the treasury's due scales with what is left, never netted by its interest cut"
        );
        uint256 tExp = Math.min((w.treasurySlice0 * w.n) / w.row0, (w.treasurySlice0 * due1) / w.due0);
        if (tExp > w.n - l1) tExp = w.n - l1;
        assertEq(t1, tExp, "the treasury's slice scales with what is left, never netted by its interest cut");
        assertEq(b1, w.n - l1 - t1, "the borrower's slice is the rest, unchanged by the cut");
    }

    /// @dev The interest the last {_plLossyPartialLeg} booked and the
    ///      treasury's share of it.
    uint256 internal plLastPaid;
    uint256 internal plLastTreasuryPaid;

    /// @dev Opens every {_plOpen} loan with the full-term interest flag.
    bool internal plFullTerm;

    /// @dev Reads the live snapshot of `a` and picks the first counter-loan
    ///      debt `p >= from` whose consumption `m` (`p` plus the fee on top)
    ///      leaves a surviving row `n` that the three independently floored
    ///      slices would total less than. Fixture-live: the snapshot
    ///      totals the row before the leg (the entry made it so, or K5 kept it
    ///      so), and the stranded remainder is 1 or 2 units -- non-zero, so the
    ///      cell can tell K5 from independent flooring, and at most one unit
    ///      per floored slice.
    function _plPickLossyConsumption(uint256 a, uint256 from)
        internal
        view
        returns (uint256 p, uint256 m, uint256 n, uint256 stranded)
    {
        (uint256 lc, uint256 tc, uint256 bc) = _plSlices(a);
        uint256 o = lc + tc + bc;
        assertEq(o, _plRow(a), "fixture-live: the snapshot totals the custody row before the leg");
        p = _plLossyLeg(lc, tc, bc, from);
        m = p + (p * PL_MATCH_FEE_BPS) / 10_000;
        n = o - m;
        stranded = n - ((lc * n) / o + (tc * n) / o + (bc * n) / o);
        assertGt(stranded, 0, "fixture-live: independent flooring would strand units at this ratio");
        assertLe(stranded, 2, "fixture-live: at most one unit per floored slice");
    }

    /// @dev The cure by top-up through the real `addCollateral`, at healthy
    ///      risk readings, and the exact pledge it must leave: the custody row
    ///      returned, nothing reads as Diamond-held, and the lien, the
    ///      encumbrance aggregate, the tracked balance and the vault balance
    ///      all equal `collateralAmount`, which is the surviving row plus the
    ///      top-up. Returns that `collateralAmount`.
    function _plCureByTopUp(PlLeg memory f) internal returns (uint256 c) {
        _plSetRisk(f.a, PL_HF_HEALTHY, PL_LTV_HEALTHY);
        _plTopUp(f.a, PL_TOP_UP);
        assertEq(
            uint8(_plStatus(f.a)),
            uint8(LibVaipakam.LoanStatus.Active),
            "fixture-live: the top-up cured the partially rescued loan"
        );
        c = _plLoan(f.a).collateralAmount;
        assertEq(c, f.n + PL_TOP_UP, "the cured collateral is the surviving row plus the top-up");
        (uint256 row, uint256 legacy) = _plCustody(f.a);
        assertEq(row, 0, "the custody returned to the pledge");
        assertEq(legacy, 0, "nothing reads as Diamond-held");
        _plAssertPledge(f.a, c);
        assertEq(_plBal(weth, address(diamond)), f.diamondWeth0, "the cure moved nothing through the Diamond");
    }

    /// @dev The real producer: an HF liquidation through the always-reverting
    ///      venue. Leaves the loan's risk readings liquidatable, so a later
    ///      top-up does not cure it unless the cell restores them.
    function _plLiquidateToFallback(uint256 loanId) internal {
        _plSetRisk(loanId, PL_HF_LIQUIDATABLE, PL_LTV_LIQUIDATABLE);
        LibTestFallbackGate.open(address(diamond), loanId);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, _plRoute(true));
        assertEq(
            uint8(_plStatus(loanId)),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "fixture-live: the failed liquidation entered FallbackPending"
        );
    }

    /// @dev Opens a loan through the real lender offer and the borrower's
    ///      signed accept, then gives it healthy per-loan risk readings
    ///      (SetupTest mocks HF and LTV globally; a per-loan mock is how a
    ///      loan becomes liquidatable later).
    function _plOpen(
        address lender_,
        address borrower_,
        uint256 borrowerPk_,
        address lending,
        uint256 principal,
        address collateral,
        uint256 collateralAmount
    ) internal returns (uint256 loanId) {
        _plFund(lender_, lending, principal);
        _plFund(borrower_, collateral, collateralAmount);
        LibVaipakam.CreateOfferParams memory p = LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: lending,
            amount: principal,
            interestRateBps: PL_RATE_BPS,
            collateralAsset: collateral,
            collateralAmount: collateralAmount,
            durationDays: PL_LOAN_DAYS,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(0),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: true,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: principal,
            interestRateBpsMax: PL_RATE_BPS,
            collateralAmountMax: collateralAmount,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: plFullTerm,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
        vm.prank(lender_);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        loanId = LibAcceptTestSigner.signAndAccept(address(diamond), borrower_, borrowerPk_, offerId);
        _plSetRisk(loanId, PL_HF_HEALTHY, PL_LTV_HEALTHY);
        assertEq(uint8(_plStatus(loanId)), uint8(LibVaipakam.LoanStatus.Active), "fixture-live: the loan opened Active");
    }

    /// @dev A top-up through the real entry point, paid by the stored borrower.
    function _plTopUp(uint256 loanId, uint256 amount) internal {
        LibVaipakam.Loan memory l = _plLoan(loanId);
        _plFund(l.borrower, l.collateralAsset, amount);
        vm.prank(l.borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, amount);
    }

    /// @dev The first counter-loan debt >= `start` whose consumption (the debt
    ///      plus the matcher's fee on top, #3819) leaves a surviving row that
    ///      flooring the three slices independently would lose units of.
    function _plLossyLeg(uint256 l, uint256 t, uint256 b, uint256 start) internal pure returns (uint256) {
        uint256 o = l + t + b;
        for (uint256 k; k < 512; ++k) {
            uint256 p = start + k;
            uint256 n = o - (p + (p * PL_MATCH_FEE_BPS) / 10_000);
            if ((l * n) / o + (t * n) / o + (b * n) / o < n) return p;
        }
        revert("FallbackPartialLegCureTest: no lossy ratio in range");
    }

    // =====================================================================
    //  Shared property checks
    // =====================================================================

    /// @dev The loan's pledge is exactly `c` everywhere it is recorded: the
    ///      per-loan lien, the owner's encumbrance aggregate (this owner has
    ///      no other WETH lien), the vault's tracked balance and the vault's
    ///      token balance.
    function _plAssertPledge(uint256 loanId, uint256 c) internal view {
        address owner_ = _plLoan(loanId).borrower;
        assertEq(_plLien(loanId), c, "the lien is exactly collateralAmount");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(owner_, weth, 0),
            c,
            "the vault's encumbrance aggregate is exactly collateralAmount"
        );
        assertEq(_plTracked(owner_, weth), c, "the vault tracks exactly collateralAmount");
        assertEq(_plBal(weth, _plVault(owner_)), c, "the vault holds exactly collateralAmount");
    }

    /// @dev A FallbackPending loan's collateral is fully attributed: the
    ///      Diamond holds none of it, nothing reads as Diamond-held, every
    ///      unit of the custody row is in a snapshot slice (K5), and
    ///      `collateralAmount` is the row plus the top-up, pledged exactly.
    function _plAssertAttributed(uint256 loanId, uint256 topUp, uint256 diamond0) internal view {
        LibVaipakam.Loan memory l = _plLoan(loanId);
        (uint256 row, uint256 legacy) = _plCustody(loanId);
        assertEq(_plBal(weth, address(diamond)), diamond0, "the Diamond holds none of the loan's collateral");
        assertEq(legacy, 0, "nothing reads as Diamond-held");
        assertEq(_plSnapshotTotal(loanId), row, "every unit of the custody row is in a snapshot slice");
        assertEq(l.collateralAmount, row + topUp, "collateralAmount is the custody row plus the top-up");
        assertEq(_plLien(loanId), row + topUp, "the lien is the custody row plus the top-up");
        _plAssertPledge(loanId, l.collateralAmount);
    }

    /// @dev After a forced close through the paying venue: the venue received
    ///      exactly `sold` of WETH (since #2796 the amount the plan sells, not
    ///      the whole pledge), the borrower's vault released exactly that, the
    ///      unsold `c - sold` stays there pledged under the loan's lien for the
    ///      borrower's claim (lien, encumbrance and tracked balance all equal
    ///      it), and the Diamond kept none.
    function _plAssertSoldExactly(uint256 loanId, uint256 c, uint256 sold, uint256 diamond0)
        internal
        view
    {
        address owner_ = _plLoan(loanId).borrower;
        assertGt(sold, 0, "fixture: the sale sold something");
        assertLe(sold, c, "fixture: the sale sold at most the pledge");
        assertEq(
            _plBal(weth, address(workingAdapter)),
            VENUE_FLOAT + sold,
            "the paying venue received exactly the amount sold"
        );
        assertEq(_plBal(weth, _plVault(owner_)), c - sold, "the vault released exactly the amount sold");
        assertEq(_plTracked(owner_, weth), c - sold, "and tracks only the unsold collateral");
        assertEq(_plLien(loanId), c - sold, "the lien is exactly the unsold collateral");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(owner_, weth, 0),
            c - sold,
            "only the unsold collateral stays encumbered"
        );
        (address keptAsset, uint256 kept, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, false);
        assertEq(keptAsset, weth, "the borrower claim is the unsold collateral");
        assertEq(kept, c - sold, "the borrower claim is exactly the unsold collateral");
        assertEq(_plBal(weth, address(diamond)), diamond0, "the Diamond kept none of it");
    }

    /// @dev After a cured loan re-entered FallbackPending: the new episode's
    ///      custody row and snapshot are exactly `c`, pledged exactly, and the
    ///      Diamond holds none of it.
    function _plAssertReentered(uint256 loanId, uint256 c, uint256 diamond0) internal view {
        (uint256 row, uint256 legacy) = _plCustody(loanId);
        assertEq(row, c, "the new episode's custody row is the whole cured collateral");
        assertEq(legacy, 0, "nothing reads as Diamond-held");
        assertEq(_plSnapshotTotal(loanId), c, "and its snapshot splits exactly that");
        _plAssertPledge(loanId, c);
        assertEq(_plBal(weth, address(diamond)), diamond0, "the Diamond holds none of it");
    }

    // =====================================================================
    //  Reads
    // =====================================================================

    function _plCustody(uint256 loanId) internal view returns (uint256 row, uint256 legacy) {
        return FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
    }

    function _plRow(uint256 loanId) internal view returns (uint256 row) {
        (row,) = _plCustody(loanId);
    }

    function _plLien(uint256 loanId) internal view returns (uint256 amount) {
        (amount,) = TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(loanId);
    }

    function _plSlices(uint256 loanId) internal view returns (uint256 l, uint256 t, uint256 b) {
        (l, t, b,,,,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
    }

    function _plDue(uint256 loanId) internal view returns (uint256 due) {
        (,,, due,,,) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
    }

    function _plSnapshotTotal(uint256 loanId) internal view returns (uint256) {
        (uint256 l, uint256 t, uint256 b) = _plSlices(loanId);
        return l + t + b;
    }

    function _plTracked(address who, address token) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(who, token, 0);
    }

    function _plVault(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    function _plBal(address token, address who) internal view returns (uint256) {
        return IERC20(token).balanceOf(who);
    }

    function _plLoan(uint256 loanId) internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _plStatus(uint256 loanId) internal view returns (LibVaipakam.LoanStatus) {
        return _plLoan(loanId).status;
    }

    function _plSetRisk(uint256 loanId, uint256 hf, uint256 ltv) internal {
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId), abi.encode(hf)
        );
        vm.mockCall(address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId), abi.encode(ltv));
    }

    function _plRoute(bool fails) internal view returns (LibSwap.AdapterCall[] memory route) {
        route = new LibSwap.AdapterCall[](1);
        route[0] = LibSwap.AdapterCall({adapterIdx: fails ? failingAdapterIdx : workingAdapterIdx, data: bytes("")});
    }

    /// @dev Both harness tokens here (USDC, WETH) are ERC20Mock and minted.
    function _plFund(address who, address token, uint256 amount) internal {
        if (amount == 0) return;
        ERC20Mock(token).mint(who, amount);
    }
}
