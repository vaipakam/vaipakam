// test/PauseGatingTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibCarried} from "../src/libraries/LibCarried.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {EarlyWithdrawalSettleFacet} from "../src/facets/EarlyWithdrawalSettleFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RepayPeriodicFacet} from "../src/facets/RepayPeriodicFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {PartialWithdrawalFacet} from "../src/facets/PartialWithdrawalFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {defaultQuote, liquidationQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title PauseGatingTest
 * @notice Asserts that every loan-mutating external entry point reverts
 *         `LibPausable.EnforcedPause` when the diamond is paused, except
 *         repay and add-collateral, which owner decision D2 (#668 / #935)
 *         keeps open so a borrower can always lower their risk.
 * @dev Regression guard: if a future facet adds a mutating external without
 *      the `whenNotPaused` modifier, one of these tests will fail. The pause
 *      modifier fires before any role / validation / downstream logic, so we
 *      do not need real loan / offer / oracle state — zero-initialized args
 *      are sufficient. The test contract itself holds every AccessControl
 *      role (initializeAccessControl grants the deployer all roles), so
 *      role-gated entries still reach the `whenNotPaused` check first per
 *      modifier ordering.
 *
 *      #168 Track A — folded onto `SetupTest` to drop the duplicated
 *      diamond-cut bytecode from this test's compile unit. `SetupTest`
 *      cuts 28 facets in its cut[] list (a strict superset of the 18
 *      the original setUp cut, but still 9 facets short of the 36
 *      production facets `DiamondFacetNames.cutFacetNames()` lists —
 *      see #229) + does `initializeAccessControl` + the first
 *      `unpause`; this test just re-pauses inside its own `setUp` to
 *      exercise the gated semantics. Track A's same PR extended
 *      SetupTest from 24 → 28 facets so the preclose / refinance /
 *      early-withdrawal / partial-withdrawal selectors this file
 *      exercises actually route through the test diamond — the
 *      narrowest test-vs-prod drift fix needed to make this fold work.
 */
contract PauseGatingTest is SetupTest {
    function setUp() public {
        setupHelper();
        // `SetupTest.setupHelper()` unpauses the diamond as part of its
        // happy-path init (`whenNotPaused` paths in every other test
        // would otherwise revert). Re-pause here so every assertion
        // below exercises the `EnforcedPause` branch.
        AdminFacet(address(diamond)).pause();
        assertTrue(AdminFacet(address(diamond)).paused());
    }

    // ── OfferFacet ──────────────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_createOffer() public {
        LibVaipakam.CreateOfferParams memory p;
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
    }

    /// @custom:spec PLT-040 functional
    function test_pause_acceptOffer() public {
        // #662 — the typed-accept signature now carries an AcceptTerms + sig,
        // but the pause modifier runs before any term decode/validation, so an
        // empty struct + empty signature still trips the pause guard first.
        LibAcceptTerms.AcceptTerms memory t;
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        OfferAcceptFacet(address(diamond)).acceptOffer(0, t, "");
    }

    /// @custom:spec PLT-040 functional
    function test_pause_cancelOffer() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        OfferCancelFacet(address(diamond)).cancelOffer(0);
    }

    // ── LoanFacet ───────────────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_initiateLoan() public {
        LibVaipakam.Offer memory ov;
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        LoanFacet(address(diamond)).initiateLoan(ov, address(0), false, LibCarried.direct());
    }

    // ── RepayFacet ──────────────────────────────────────────────────────────

    // #668 / #935 (owner decision D2) — repay stays OPEN under a global
    // pause, so a borrower can always lower their risk. The zero-arg call
    // still reverts (there is no loan 0), but on its own validation, never
    // on the pause. The end-to-end repay under a pause is proven in
    // GlobalPauseLoanClockTest.

    /// @custom:spec PLT-041 functional paused
    function test_pause_repayLoan_staysOpen() public {
        _assertNotPauseGated(abi.encodeCall(RepayFacet.repayLoan, (0)));
    }

    /// @custom:spec PLT-041 functional paused
    function test_pause_repayPartial_staysOpen() public {
        _assertNotPauseGated(abi.encodeCall(RepayFacet.repayPartial, (0, 0)));
    }

    function test_pause_autoDeductDaily() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        RepayPeriodicFacet(address(diamond)).autoDeductDaily(0);
    }

    // ── PrecloseFacet ───────────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_precloseDirect() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        PrecloseFacet(address(diamond)).precloseDirect(0);
    }

    function test_pause_transferObligationViaOffer() public {
        LibTestTiming.waitOutTermsAge(address(diamond), 0); // #3443
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(0, 0, type(uint64).max);
    }

    function test_pause_offsetWithNewOffer() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        PrecloseOffsetFacet(address(diamond)).offsetWithNewOffer(
            0, 0, 0, address(0), 0, false, address(0),
            false,
            type(uint64).max
        );
    }

    function test_pause_completeOffsetInternal() public {
        vm.prank(address(diamond));
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        PrecloseOffsetFacet(address(diamond)).completeOffsetInternal(0);
    }

    // ── RefinanceFacet ──────────────────────────────────────────────────────

    /// @dev #3042 — the two atomic completions are the only refinance entries.
    ///      Each is Diamond-internal, so the pause is checked as the Diamond.
    function test_pause_refinanceLoanFromAccept() public {
        vm.prank(address(diamond));
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        RefinanceFacet(address(diamond)).refinanceLoanFromAccept(0, 0);
    }

    function test_pause_refinanceLoanFromMatch() public {
        vm.prank(address(diamond));
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        RefinanceFacet(address(diamond)).refinanceLoanFromMatch(0, 0);
    }

    // ── EarlyWithdrawalFacet ────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_sellLoanViaBuyOffer() public {
        LibTestTiming.waitOutTermsAge(address(diamond), 0); // #3443
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(0, 0, 0, type(uint256).max, type(uint64).max);
    }

    function test_pause_createLoanSaleOffer() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(0, 0, false, 7 days, 0, type(uint256).max, type(uint64).max);
    }

    function test_pause_completeLoanSale() public {
        vm.prank(address(diamond));
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        EarlyWithdrawalSettleFacet(address(diamond)).completeLoanSaleInternal(0);
    }

    // ── PartialWithdrawalFacet ──────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_partialWithdrawCollateral() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        PartialWithdrawalFacet(address(diamond)).partialWithdrawCollateral(0, 0);
    }

    // ── AddCollateralFacet ──────────────────────────────────────────────────

    /// @dev #668 / #935 (owner decision D2) — open under a global pause.
    /// @custom:spec PLT-041 functional paused
    function test_pause_addCollateral_staysOpen() public {
        _assertNotPauseGated(abi.encodeCall(AddCollateralFacet.addCollateral, (0, 0)));
    }

    /// @dev The call reverts (zero args name no loan) but NOT with
    ///      `EnforcedPause`: the global pause does not gate it.
    function _assertNotPauseGated(bytes memory data) internal {
        (bool ok, bytes memory ret) = address(diamond).call(data);
        assertFalse(ok, "zero-arg call reverts on its own validation");
        assertTrue(ret.length >= 4, "reverts with a selector");
        assertTrue(bytes4(ret) != LibPausable.EnforcedPause.selector, "not gated by the global pause");
    }

    // ── ClaimFacet ──────────────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_claimAsLender() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ClaimFacet(address(diamond)).claimAsLender(0);
    }

    /// @custom:spec PLT-040 functional
    function test_pause_claimAsBorrower() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ClaimFacet(address(diamond)).claimAsBorrower(0);
    }

    // ── RiskFacet ───────────────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_triggerLiquidation() public {
        uint256 sellQuote = liquidationQuote(address(diamond), 0);
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        RiskFacet(address(diamond)).triggerLiquidation(0, sellQuote, defaultAdapterCalls());
    }

    /// @dev The two risk setters are governance configuration, NOT
    ///      pause-gated (#945): a Diamond stays paused until launch, and its
    ///      risk limits must be set before then. Their role and range checks
    ///      still apply while paused.
    function test_paused_riskSettersStillConfigurable() public {
        vm.expectRevert(IVaipakamErrors.InvalidAsset.selector);
        RiskFacet(address(diamond)).updateRiskParams(address(0), 0, 0);
        RiskFacet(address(diamond)).setMinHealthFactor(LibVaipakam.MIN_HEALTH_FACTOR);
        assertTrue(AdminFacet(address(diamond)).paused());
    }

    // ── DefaultedFacet ──────────────────────────────────────────────────────

    /// @custom:spec PLT-040 functional
    function test_pause_triggerDefault() public {
        uint256 sellQuote = defaultQuote(address(diamond), 0);
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        DefaultedFacet(address(diamond)).triggerDefault(0, sellQuote, defaultAdapterCalls());
    }

    // ── ProfileFacet ────────────────────────────────────────────────────────

    function test_pause_setUserCountry() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).setUserCountry("US");
    }

    function test_pause_setTradeAllowance() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).setTradeAllowance("US", "FR", true);
    }

    function test_pause_updateKYCTier() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).updateKYCTier(address(0), LibVaipakam.KYCTier.Tier0);
    }

    function test_pause_updateKYCThresholds() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).updateKYCThresholds(0, 0);
    }

    function test_pause_setKeeperAccess() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
    }

    function test_pause_approveKeeper() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).approveKeeper(
            address(0),
            LibVaipakam.KEEPER_ACTION_ALL
        );
    }

    function test_pause_revokeKeeper() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        ProfileFacet(address(diamond)).revokeKeeper(address(0));
    }

    // ── TreasuryFacet ───────────────────────────────────────────────────────

    function test_pause_claimTreasuryFees() public {
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        TreasuryFacet(address(diamond)).claimTreasuryFees(address(0), address(0));
    }

    // ── Negative control: pause/unpause and reads remain callable ──────────

    function test_pause_unpauseStillWorks() public {
        AdminFacet(address(diamond)).unpause();
        assertFalse(AdminFacet(address(diamond)).paused());
    }
}
