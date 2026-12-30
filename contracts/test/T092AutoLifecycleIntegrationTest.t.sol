// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanTerms} from "../src/libraries/LibLoanTerms.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {LibTestLienRecord} from "./helpers/LibTestLienRecord.sol";
import {LibHolderStepGuard} from "../src/libraries/LibHolderStepGuard.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {RefuseTreasury} from "./helpers/RefuseTreasury.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {Vm} from "forge-std/Vm.sol";
import {TreasuryParkFacet} from "../src/facets/TreasuryParkFacet.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {AutoLifecycleFacet} from "../src/facets/AutoLifecycleFacet.sol";
import {StandingInstructionPlanFacet} from "../src/facets/StandingInstructionPlanFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {AutoExtendChargeFacet} from "../src/facets/AutoExtendChargeFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {LibOfferMatchExecute} from "../src/libraries/LibOfferMatchExecute.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {FeeEntitlementFacet} from "../src/facets/FeeEntitlementFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibTestGrace} from "./helpers/LibTestGrace.sol";
import {LibGraceSchedule} from "../src/libraries/LibGraceSchedule.sol";
import {LibAutoRefinanceCheck} from "../src/libraries/LibAutoRefinanceCheck.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {RefinancePayoffPermitHelper} from "./helpers/RefinancePayoffPermitHelper.sol";
import {LibTestPayout} from "./helpers/LibTestPayout.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibBorrowing} from "../src/libraries/LibBorrowing.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {ITreasuryFeeHost} from "../src/interfaces/ITreasuryFeeHost.sol";
import {LibTiming} from "../src/libraries/LibTiming.sol";

/**
 * @title  T092AutoLifecycleIntegrationTest
 * @notice T-092 follow-up (#514) — end-to-end integration tests for
 *         the auto-lifecycle surface. Verifies the kill switches +
 *         consent + cap + tagged-offer binding all wire together
 *         correctly against a real Active loan, not just isolated
 *         per-facet unit tests.
 *
 *         Coverage:
 *           - Kill switches default false; admin enables in setUp.
 *           - Kill-switch flips block the relevant entry points
 *             (AutoRefinanceDisabled / AutoExtendDisabled).
 *           - Refinance-tagged offer creation enforces
 *             `LibAutoRefinanceCheck.validate` at create-time.
 *           - A refinance completes only inside the accept or match
 *             of its tagged offer (#3042 retired the standalone completion).
 *           - Extend-in-place rejects when both-side consent is
 *             missing (BothSideAutoExtendRequired).
 *
 *         Happy-path fund-flow assertions (the netted payoff, #3042)
 *         live in RefinanceFacetTest. This file's
 *         scope is the NEW T-092 surface (kill switches + tagged-
 *         offer binding + consent gates) bound to a real loan.
 */
contract T092AutoLifecycleIntegrationTest is SetupTest {
    function setUp() public {
        setupHelper();
        // Enable the three kill switches so the consent + executor
        // surface is reachable in tests. Per-test overrides flip
        // individual switches back to false to exercise the kill
        // paths.
        AdminFacet(address(diamond)).setAutoRefinanceEnabled(true);
        AdminFacet(address(diamond)).setAutoExtendEnabled(true);
    }

    function _f() internal view returns (AutoLifecycleFacet) {
        return AutoLifecycleFacet(address(diamond));
    }

    /// @dev #3681 — the loan reserve's fund / withdraw entries.
    function _plan() internal view returns (StandingInstructionPlanFacet) {
        return StandingInstructionPlanFacet(address(diamond));
    }

    function _si() internal view returns (StandingInstructionFacet) {
        return StandingInstructionFacet(address(diamond));
    }

    /// @dev The consent and caps surface (#3410: AutoLifecycleSettingsFacet).
    function _s() internal view returns (AutoLifecycleSettingsFacet) {
        return AutoLifecycleSettingsFacet(address(diamond));
    }

    function _admin() internal view returns (AdminFacet) {
        return AdminFacet(address(diamond));
    }

    // ─── Kill-switch coverage ────────────────────────────────────────

    /// @notice #3175 (owner decision 2026-11-05, "Free borrower") — the
    ///         auto-extend switch stops the keeper-driven extension only. A
    ///         keeper acting for the borrower is refused while it is off and
    ///         goes through once it is back on.
    function test_3175_KillSwitch_AutoExtend_BlocksTheKeeper() public {
        uint256 loanId = _setupExtendableLoan();
        address keeper = makeAddr("extendKeeper");
        vm.startPrank(borrower);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
        vm.stopPrank();

        _admin().setAutoExtendEnabled(false);
        vm.prank(keeper);
        vm.expectRevert(AutoLifecycleFacet.AutoExtendDisabled.selector);
        _f().extendLoanInPlace(loanId);

        _admin().setAutoExtendEnabled(true);
        vm.prank(keeper);
        _f().extendLoanInPlace(loanId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 30, "the default term after continuing");
    }

    // ─── #3934 (K3) — the extension by rule ──────────────────────────

    /// @notice Outside both limits the rate is the midpoint of the range both
    ///         sides allow, rounded down; the preview states it first.
    function test_3934_RateIsTheMidpointWhenTheLoansRateIsOutside() public {
        uint256 loanId = _setupExtendableLoan();
        uint64 far = uint64(block.timestamp + 400 days);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 601, 1000, far);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 800, far, type(uint256).max);
        (uint16 rate, uint256 termDays, bytes memory refusal) = _f().previewExtension(loanId, makeAddr("anyone"));
        assertEq(refusal.length, 0, "would run");
        assertEq(rate, 700, "(601 + 800) / 2, rounded down");
        assertEq(termDays, 30, "the default term after continuing");
        vm.prank(makeAddr("anyone"));
        _f().extendLoanInPlace(loanId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).interestRateBps, 700, "the preview's rate");
        LibTestLienRecord.follows(address(diamond), loanId); // The vault's record runs on the new term.
    }

    /// @notice With no rate in common there is no extension, and the preview
    ///         names the refusal.
    function test_3934_NoRateInCommon_NoExtension() public {
        uint256 loanId = _setupExtendableLoan();
        uint64 far = uint64(block.timestamp + 400 days);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 900, 1000, far);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 800, far, type(uint256).max);
        (,, bytes memory refusal) = _f().previewExtension(loanId, borrower);
        assertEq(refusal, abi.encodeWithSelector(AutoLifecycleFacet.AutoExtendRateOutOfBand.selector), "named");
        vm.prank(borrower);
        vm.expectRevert(AutoLifecycleFacet.AutoExtendRateOutOfBand.selector);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice The term is the borrower's term after continuing, cut to the
    ///         earlier latest date either side allows.
    function test_3934_TermIsTheBaseTermCutToTheEarlierLatestDate() public {
        uint256 loanId = _setupExtendableLoan();
        vm.prank(borrower);
        uint256 b = _s().setTermAfterContinuing(0, loanId, 7);
        (uint16 termDays, bool isDefault) = _s().getTermAfterContinuing(b);
        assertEq(termDays, 7);
        assertFalse(isDefault, "chosen");
        (, uint256 previewDays,) = _f().previewExtension(loanId, borrower);
        assertEq(previewDays, 7, "the chosen base term");

        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, uint64(block.timestamp + 6 days + 1 hours));
        (, previewDays,) = _f().previewExtension(loanId, borrower);
        assertEq(previewDays, 6, "cut to the lender's latest date, in whole days");
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 6, "the term the preview stated");
    }

    /// @notice Only a base term may be chosen; 0 returns to the default.
    function test_3934_TermAfterContinuing_OnlyABaseTerm() public {
        uint256 loanId = _setupExtendableLoan();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(AutoLifecycleSettingsFacet.TermNotABaseTerm.selector, uint16(14)));
        _s().setTermAfterContinuing(0, loanId, 14);
        vm.prank(lender);
        vm.expectPartialRevert(LibBorrowing.BorrowingNotOwner.selector);
        _s().setTermAfterContinuing(0, loanId, 7);
        vm.prank(borrower);
        uint256 b = _s().setTermAfterContinuing(0, loanId, 7);
        vm.prank(borrower);
        vm.expectEmit(true, true, false, false, address(diamond));
        emit AutoLifecycleSettingsFacet.TermAfterContinuingSet(b, borrower, borrower, 30, true, 0);
        vm.recordLogs();
        _s().setTermAfterContinuing(b, 0, 0);
        _assertTermAfterContinuingSet(b, 30, true);
        (uint16 termDays, bool isDefault) = _s().getTermAfterContinuing(b);
        assertEq(termDays, 30, "the default");
        assertTrue(isDefault, "said to be the default");
    }

    /// @notice Wave 8 — the term after continuing is a setting (PLT-065 O
    ///         rows): while the sanctions screen cannot be read, the owner may
    ///         still shorten it or return it to the default's length or less,
    ///         but a longer term than the one in effect asks the strict gate.
    function test_3934_TermAfterContinuing_LongerTermAsksTheStrictScreen() public {
        uint256 loanId = _setupExtendableLoan();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setRevertOnRead(true);

        vm.prank(borrower);
        uint256 b = _s().setTermAfterContinuing(0, loanId, 7); // 30 -> 7: shorter, fail-open
        (uint16 termDays,) = _s().getTermAfterContinuing(b);
        assertEq(termDays, 7, "a shorter term is set while the screen is unreadable");

        vm.prank(borrower);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _s().setTermAfterContinuing(b, 0, 0); // 7 -> default 30: longer, strict

        m.setRevertOnRead(false);
        vm.prank(borrower);
        _s().setTermAfterContinuing(b, 0, 0);
        (termDays,) = _s().getTermAfterContinuing(b);
        assertEq(termDays, 30, "the longer term is set once the screen reads clean");
    }

    /// @notice One TermAfterContinuingSet per change, naming who set it, the
    ///         term in effect and whether it is the default.
    function test_3934_TermAfterContinuingSet_StatesTheTermInEffect() public {
        uint256 loanId = _setupExtendableLoan();
        vm.recordLogs();
        vm.prank(borrower);
        uint256 b = _s().setTermAfterContinuing(0, loanId, 7);
        _assertTermAfterContinuingSet(b, 7, false);
    }

    function _assertTermAfterContinuingSet(uint256 b, uint16 termDays, bool isDefault) internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = AutoLifecycleSettingsFacet.TermAfterContinuingSet.selector;
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(diamond) || logs[i].topics[0] != topic) continue;
            found++;
            assertEq(uint256(logs[i].topics[1]), b, "the borrowing");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), borrower, "the owner");
            (address setBy, uint16 t, bool d,) = abi.decode(logs[i].data, (address, uint16, bool, uint64));
            assertEq(setBy, borrower, "set by");
            assertEq(t, termDays, "the term in effect");
            assertEq(d, isDefault, "default or chosen");
        }
        assertEq(found, 1, "one event per change");
    }

    /// @notice #3887 — the in-place extension opens a new term, so it is
    ///         refused while the loan's collateral asset is paused, for the
    ///         holder in person; the window read names the paused asset and
    ///         moves neither bound; nothing ends (both sides' caps stay); and
    ///         the same extension runs once the pause lifts inside the window.
    function test_3887_Extend_RefusedWhileCollateralPaused_thenRunsAfterUnpause() public {
        uint256 loanId = _setupExtendableLoan();
        (uint64 o0, uint64 c0, address p0) = _f().getAutoExtendWindow(loanId);
        assertEq(p0, address(0), "no pause, no blocker");

        _admin().pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        (uint64 o1, uint64 c1, address p1) = _f().getAutoExtendWindow(loanId);
        assertEq(p1, mockCollateralERC20, "the window read names the paused asset");
        assertEq(o1, o0, "the pause moves no bound (opens)");
        assertEq(c1, c0, "the pause moves no bound (grace end)");

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockCollateralERC20));
        _f().extendLoanInPlace(loanId);
        assertTrue(_s().getAutoExtendBorrowerCaps(loanId).enabled, "the borrower's caps stay");
        assertTrue(_s().getAutoExtendLenderCaps(loanId).enabled, "the lender's caps stay");

        _admin().unpauseAsset(mockCollateralERC20, keccak256("lift notice"));
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 30, "runs after the unpause");
    }

    /// @notice #3887 — the debt side counts too, and a keeper acting for the
    ///         borrower is refused the same way.
    function test_3887_Extend_KeeperRefusedWhilePrincipalPaused() public {
        uint256 loanId = _setupExtendableLoan();
        address keeper = makeAddr("extendKeeper3887");
        vm.startPrank(borrower);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
        ProfileFacet(address(diamond)).setLoanKeeperEnabled(loanId, keeper, true);
        vm.stopPrank();

        _admin().pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        (,, address paused) = _f().getAutoExtendWindow(loanId);
        assertEq(paused, mockERC20, "the window read names the paused principal asset");
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockERC20));
        _f().extendLoanInPlace(loanId);
    }

    /// @notice #3175 — with the switch off, the borrower-position holder
    ///         still extends directly within both sides' caps.
    function test_3175_KillSwitch_AutoExtend_LeavesTheBorrowerFree() public {
        uint256 loanId = _setupExtendableLoan();
        _admin().setAutoExtendEnabled(false);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 30, "the default term after continuing");
    }

    /// @notice #3396 second treasury-legs ruling — a frozen treasury does
    ///         not stop the borrower's extension: its treasury shares go back
    ///         into the holder's vault under a lien for the treasury.
    function test_3396_Extend_TreasuryShareParks() public {
        uint256 loanId = _setupExtendableLoan();
        RefuseTreasury.refuse(address(diamond));
        vm.recordLogs();
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.clearMockedCalls();
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 30, "extended by rule");
        uint256 parked = RefuseTreasury.parked(address(diamond), borrower, mockERC20);
        assertGt(parked, 0, "the treasury share parked");
        uint256 named;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == TreasuryParkFacet.TreasuryShareParked.selector) {
                assertEq(uint256(logs[i].topics[3]), loanId, "the parking names the loan");
                (ITreasuryFeeHost.FeeKind kind, uint256 amount) =
                    abi.decode(logs[i].data, (ITreasuryFeeHost.FeeKind, uint256));
                assertTrue(
                    kind == ITreasuryFeeHost.FeeKind.Interest || kind == ITreasuryFeeHost.FeeKind.Extension,
                    "the parking names the fee"
                );
                named += amount;
            }
        }
        assertEq(named, parked, "the events name the waiting amount");
    }

    /// @notice #3934 (K3) — the extension is open to anyone, so with the
    ///         switch off a stranger's run is an automated one and refused;
    ///         with it on, the stranger runs it and chooses nothing.
    function test_3934_StrangerExtendsOnlyWhileTheSwitchIsOn() public {
        uint256 loanId = _setupExtendableLoan();
        address stranger = makeAddr("stranger");
        _admin().setAutoExtendEnabled(false);
        vm.prank(stranger);
        vm.expectRevert(AutoLifecycleFacet.AutoExtendDisabled.selector);
        _f().extendLoanInPlace(loanId);

        _admin().setAutoExtendEnabled(true);
        vm.prank(stranger);
        _f().extendLoanInPlace(loanId);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.durationDays, 30, "the borrower's term after continuing");
        assertEq(l.interestRateBps, 500, "the loan's own rate, inside both limits");
    }

    function test_KillSwitch_GettersExposeState() public {
        // Set + assert via getter; flip + re-assert.
        assertTrue(_admin().getAutoRefinanceEnabled());
        assertTrue(_admin().getAutoExtendEnabled());
        _admin().setAutoRefinanceEnabled(false);
        assertFalse(_admin().getAutoRefinanceEnabled());
    }

    function test_KillSwitch_OnlyAdminCanFlip() public {
        address randoUser = makeAddr("randoUser");
        vm.prank(randoUser);
        // The exact error selector depends on the AccessControl
        // library; just assert the call reverts. Admin-only is the
        // semantic; the modifier-driven revert message varies.
        vm.expectRevert();
        _admin().setAutoRefinanceEnabled(false);
    }

    // ─── Cap-setter integration ──────────────────────────────────────

    function test_SetDefaultAutoRefinanceCaps_AcceptsZeroRate() public {
        address user = makeAddr("zeroRateUser");
        vm.prank(user);
        _s().setDefaultAutoRefinanceCaps(true, 0, uint64(block.timestamp + 90 days));
        LibVaipakam.AutoRefinanceCaps memory caps =
            _s().getDefaultAutoRefinanceCaps(user);
        assertTrue(caps.enabled);
        assertEq(caps.maxRateBps, 0);
    }

    function test_AutoOptInOnNewLoan_PopulatesPerLoanCaps() public {
        // The convenience flag is the per-user toggle that auto-
        // populates per-loan caps at loan-init. This integration
        // test exercises the toggle setter + the read-back; the
        // per-loan populate-on-init wire is unit-tested in
        // LoanFacet's existing suite.
        address user = makeAddr("optInUser");
        vm.prank(user);
        _s().setAutoOptInOnNewLoan(true);
        assertTrue(_s().getAutoOptInOnNewLoan(user));
    }

    // ─── LibAutoRefinanceCheck error-selector guardrails ─────────────

    function test_LibAutoRefinanceCheck_ErrorSelectorsExist() public {
        // Compile-time guardrail — the new error selectors are part
        // of the public ABI surface that the dapp + indexer must
        // decode. A rename in `LibAutoRefinanceCheck` would break
        // consumers silently if the selector check isn't here.
        assertTrue(
            LibAutoRefinanceCheck.RefinanceTargetNotActive.selector !=
                bytes4(0)
        );
        assertTrue(
            LibAutoRefinanceCheck.RefinanceTargetNotBorrower.selector !=
                bytes4(0)
        );
        assertTrue(
            LibAutoRefinanceCheck.RefinanceCapsRequired.selector != bytes4(0)
        );
        assertTrue(
            LibAutoRefinanceCheck.RefinanceRateExceedsCap.selector !=
                bytes4(0)
        );
        assertTrue(
            LibAutoRefinanceCheck.RefinanceExpiryExceedsCap.selector !=
                bytes4(0)
        );
        assertTrue(
            LibAutoRefinanceCheck.RefinanceTargetIncompatible.selector !=
                bytes4(0)
        );
        // Pass-2 A1/D5 (#1189) — post-grace target fail-fast selector.
        assertTrue(
            LibAutoRefinanceCheck.RefinanceTargetPastGrace.selector != bytes4(0)
        );
    }

    // ─── RefinanceFacet new-error guardrails ─────────────────────────

    function test_RefinanceFacet_ErrorSelectorsExist() public {
        assertTrue(
            RefinanceFacet.AutoRefinanceDisabled.selector != bytes4(0)
        );
    }

    // ─── OfferCreateFacet new-error guardrails ───────────────────────

    function test_OfferCreateFacet_InvalidRefinanceTargetSelectorExists()
        public
    {
        assertTrue(
            OfferCreateFacet.InvalidRefinanceTarget.selector != bytes4(0)
        );
    }

    // ─── Active-loan-backed scenarios (Codex round-1 P2 follow-up) ────
    //
    // The selector / kill-switch tests above cover the consent +
    // admin surface. The tests below exercise the NEW T-092 surface
    // (refinance-tagged offer validation, extend gating) against a
    // real Active loan so the wire-up between consent storage,
    // capped offer creation, and extend executor is actually
    // exercised end-to-end.

    uint256 internal constant LOAN_PRINCIPAL = 100 ether;
    uint256 internal constant LOAN_COLLATERAL = 1800 ether;
    uint256 internal activeLoanIdForIntegration;

    /// @dev One-time helper to mint an Active ERC20 loan between
    ///      SetupTest's `lender` and `borrower`. Returns the loan id.
    ///      Pattern copied from {RefinanceFacetTest}'s constructor —
    ///      lender opens a single-value offer, borrower accepts.
    function _buildActiveLoan() internal returns (uint256 loanId) {
        return _buildActiveLoanWith(LibVaipakam.LiquidityStatus.Liquid);
    }

    /// @dev `_buildActiveLoan` with the collateral's liquidity chosen. The
    ///      mock stays in force afterwards, so a refinance built on the loan
    ///      admits its replacement under the same liquidity.
    function _buildActiveLoanWith(LibVaipakam.LiquidityStatus collateralLiquidity)
        internal
        returns (uint256 loanId)
    {
        return _buildActiveLoanFor(collateralLiquidity, 30);
    }

    /// @dev `_buildActiveLoanWith` for a term of `termDays` (#4424).
    function _buildActiveLoanFor(LibVaipakam.LiquidityStatus collateralLiquidity, uint256 termDays)
        internal
        returns (uint256 loanId)
    {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(mockCollateralERC20, collateralLiquidity);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);

        address lenderVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.prank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);

        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: LOAN_PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: LOAN_COLLATERAL,
                durationDays: termDays,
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
                amountMax: LOAN_PRINCIPAL,
                interestRateBpsMax: 500,
                collateralAmountMax: LOAN_COLLATERAL,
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
        loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    /// @dev Build a refinance-tagged Borrower offer template.
    ///      `rateBps` is the offer's `interestRateBps` (collapsed to
    ///      `interestRateBpsMax` via amountMax=0).
    function _refinanceTaggedOfferParams(
        uint256 targetLoanId,
        uint256 rateBps
    ) internal view returns (LibVaipakam.CreateOfferParams memory) {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Borrower,
            lendingAsset: mockERC20,
            amount: LOAN_PRINCIPAL,
            interestRateBps: rateBps,
            collateralAsset: mockCollateralERC20,
            collateralAmount: LOAN_COLLATERAL,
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
            amountMax: LOAN_PRINCIPAL,
            interestRateBpsMax: rateBps,
            collateralAmountMax: LOAN_COLLATERAL,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            // T-092 Phase 2b — refinance-tagged offers MUST be Aon.
            fillMode: LibVaipakam.FillMode.Aon,
            refinanceTargetLoanId: targetLoanId,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    function test_RefinanceTaggedOffer_RequiresCapsAtCreate() public {
        // No caps set → LibAutoRefinanceCheck.validate reverts
        // RefinanceCapsRequired at create.
        uint256 loanId = _buildActiveLoan();
        vm.expectRevert(
            LibAutoRefinanceCheck.RefinanceCapsRequired.selector
        );
        vm.prank(borrower);
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _refinanceTaggedOfferParams(loanId, 400),
            type(uint64).max
        );
    }

    function test_RefinanceTaggedOffer_RejectsRateAboveCap() public {
        // Caps set with maxRate = 300; offer with rate 400 fails
        // create-time `RefinanceRateExceedsCap`.
        uint256 loanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            loanId,
            true,
            300, // maxRate
            uint64(block.timestamp + 365 days)
        );
        vm.expectRevert(
            LibAutoRefinanceCheck.RefinanceRateExceedsCap.selector
        );
        vm.prank(borrower);
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _refinanceTaggedOfferParams(loanId, 400),
            type(uint64).max
        );
    }

    /// @dev Pass-2 A1/D5 (#1189) — a refinance-tagged offer against a target
    ///      loan that is Active but PAST its grace window fails fast at create
    ///      (`RefinanceTargetPastGrace`), mirroring RefinanceFacet's execution
    ///      gate — so a post-grace target can't attract a lender to an offer the
    ///      refinance path would then reject.
    function test_RefinanceTaggedOffer_RejectsPastGraceTarget() public {
        uint256 loanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            loanId,
            true,
            600,
            uint64(block.timestamp + 365 days)
        );

        // Warp the target strictly past its grace window.
        LibVaipakam.Loan memory l =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 endTime = uint256(l.startTime) + uint256(l.durationDays) * 1 days;
        vm.warp(endTime + LibGraceSchedule.period(l.durationDays, 0) + 1);

        vm.expectRevert(
            LibAutoRefinanceCheck.RefinanceTargetPastGrace.selector
        );
        vm.prank(borrower);
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _refinanceTaggedOfferParams(loanId, 400),
            type(uint64).max
        );
    }

    /// @dev Pass-2 A1/D5 (#1189, Codex #1233 r2 P2) — a refinance-tagged offer's
    ///      expiry is clamped to the target loan's grace deadline at create, so
    ///      it can't linger unfillable (and lock a non-carry-over pledge) once
    ///      the target passes grace. `_refinanceTaggedOfferParams` uses an
    ///      open-ended `expiresAt: 0`, which is stamped to the grace deadline.
    function test_RefinanceTaggedOffer_ExpiryClampedToGraceDeadline() public {
        uint256 loanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            loanId,
            true,
            600,
            uint64(block.timestamp + 365 days)
        );

        LibVaipakam.Loan memory l =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 graceEnd = uint256(l.startTime) +
            uint256(l.durationDays) * 1 days +
            LibGraceSchedule.period(l.durationDays, 0);

        vm.prank(borrower);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _refinanceTaggedOfferParams(loanId, 400),
            type(uint64).max
        );

        assertEq(
            uint256(
                OfferCancelFacet(address(diamond))
                    .getOfferDetails(offerId)
                    .expiresAt
            ),
            graceEnd + 1,
            "open-ended tagged offer expiry clamped to grace deadline + 1 (fillable through graceEnd, #1233 r2/r3)"
        );
    }

    function test_RefinanceTaggedOffer_AcceptsWithinCaps() public {
        // Caps satisfied → create succeeds; the offer becomes
        // accessible to a lender accept, which completes the
        // refinance in the same transaction (#3042).
        uint256 loanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            loanId,
            true,
            600, // maxRate above offer's 400
            uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        uint256 refinanceOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(loanId, 400), type(uint64).max);
        // Offer has the tag persisted.
        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOfferDetails(refinanceOfferId);
        assertEq(o.refinanceTargetLoanId, loanId);
    }

    function test_ExtendInPlace_RealLoan_RequiresBothSideConsent() public {
        // Active loan with neither side's extend consent set →
        // extendLoanInPlace reverts BothSideAutoExtendRequired.
        // Warp into the extension window (#2738) so the executor reaches
        // the auth + consent stage.
        uint256 loanId = _buildActiveLoan();
        _warpToExtendWindow(loanId);
        vm.expectRevert(
            AutoLifecycleFacet.BothSideAutoExtendRequired.selector
        );
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice Limits that could never run are refused where they are set, by
    ///         the reason the extension itself would give; switching them off
    ///         always works.
    function test_extendCaps_refusedOnALoanThatIsNeverExtended() public {
        uint256 loanId = _buildActiveLoan();
        uint64 far = uint64(block.timestamp + 400 days);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.prank(lender);
        vm.expectRevert(LibLoanTerms.PeriodicCadenceMustSettleFirst.selector);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, far);
        vm.prank(borrower);
        vm.expectRevert(LibLoanTerms.PeriodicCadenceMustSettleFirst.selector);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, far, type(uint256).max);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, false, 0, 0, 0);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, false, 0, 0, 0, 0);

        l.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.None;
        l.assetType = LibVaipakam.AssetType.ERC721;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        vm.prank(lender);
        vm.expectRevert(LibLoanTerms.UnsupportedAssetTypeForExtend.selector);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, far);
    }

    // ─── #1384 — fee-entitlement reprice on in-place extension ───────

    /// @dev Build an active ERC20 loan with both-side auto-extend caps set and
    ///      the borrower vault pre-funded to cover accrued interest, so a
    ///      subsequent {extendLoanInPlace} succeeds. Warps to the opening of
    ///      the loan's extension window (#2738). Caller stamps the fee
    ///      entitlement as needed before extending.
    function _setupExtendableLoan() internal returns (uint256 loanId) {
        loanId = _buildActiveLoan();
        // #3205 part 2 — the net principal landed in the borrower's vault as
        // free money; the borrower withdraws it, as the app does, so the
        // extension reserve is the only principal asset the vault holds.
        LibTestPayout.withdrawAllFree(address(diamond), borrower);

        // Both sides opt into auto-extend within a wide rate / expiry band.
        uint64 farExpiry = uint64(block.timestamp + 400 days);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, farExpiry);

        // #2814 — the borrower reserves principal asset for the loan's
        // extensions through the one deployed route, so the extension's
        // per-term interest settlement (`_routeInterest` → vault withdraw)
        // clears.
        _fundReserve(loanId, borrower, EXTEND_RESERVE);

        _warpToExtendWindow(loanId);
    }

    uint256 internal constant EXTEND_RESERVE = 10 ether;

    /// @dev #2814 — `who` deposits `amount` of the principal asset from their
    ///      wallet into the extension reserve for `loanId`.
    function _fundReserve(uint256 loanId, address who, uint256 amount) internal returns (uint256 b) {
        ERC20Mock(mockERC20).mint(who, amount);
        vm.startPrank(who);
        ERC20(mockERC20).approve(address(diamond), amount);
        b = LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 0, amount);
        vm.stopPrank();
    }

    /// @dev What `holder` has in borrowing `b`'s payment reserve.
    function _rsv(uint256 b, address holder) internal view returns (uint256) {
        return _plan().getBorrowingReserve(b, holder).paymentReserve;
    }

    /// @dev Warp to the moment the loan's extension window opens (#2738).
    function _warpToExtendWindow(uint256 loanId) internal {
        (uint64 opensAt,, ) = _f().getAutoExtendWindow(loanId);
        vm.warp(opensAt);
    }

    // ─── #2738 — the extension window and the grace invariant ────────

    /// @notice #2738 — the window opens three days before the effective
    ///         maturity and closes at the grace end.
    function test_2738_ExtendWindow_OpensThreeDaysBeforeMaturity() public {
        uint256 loanId = _buildActiveLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 maturity = uint256(l.startTime) + uint256(l.durationDays) * 1 days;
        (uint64 opensAt, uint64 closesAt, ) = _f().getAutoExtendWindow(loanId);
        assertEq(uint256(opensAt), maturity - 3 days, "opens 3 days before maturity");
        assertEq(uint256(closesAt), maturity + LibGraceSchedule.period(l.durationDays, 0), "closes at grace end");
    }

    /// @notice #4424 — on a short loan the window is term-scaled: a 4-day
    ///         loan's continuation window opens half its term (2 days) before
    ///         the due date, and the due-window view says the same.
    function test_4424_ShortLoan_WindowOpensHalfTheTermBeforeTheDueDate() public {
        uint256 loanId = _buildActiveLoanFor(LibVaipakam.LiquidityStatus.Liquid, 4);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 maturity = uint256(l.startTime) + 4 days;
        (uint64 opensAt, uint64 closesAt, ) = _f().getAutoExtendWindow(loanId);
        assertEq(uint256(opensAt), maturity - 2 days, "opens half the term before the due date");
        (uint256 cOpens, uint256 rOpens, uint256 m, uint256 closes, uint256 lead) =
            LoanClockFacet(address(diamond)).getDueWindow(loanId);
        assertEq(cOpens, uint256(opensAt), "the view and the extension agree");
        assertEq(closes, uint256(closesAt), "both close at the grace end");
        assertEq(m, maturity, "due date");
        assertEq(lead, 2 days, "lead is half the term");
        assertEq(rOpens, maturity, "no repay-at-due instruction: no repayment lead");
    }

    /// @notice #4424 — the first-day floor is gone: a 1-day loan's window
    ///         opens 12 hours in, never at its start.
    function test_4424_OneDayLoan_WindowOpensAtHalfTerm() public {
        uint256 loanId = _buildActiveLoanFor(LibVaipakam.LiquidityStatus.Liquid, 1);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        (uint64 opensAt,, ) = _f().getAutoExtendWindow(loanId);
        assertEq(uint256(opensAt), uint256(l.startTime) + 12 hours, "opens at half the term");
    }

    /// @notice #4424 — the repayment lead is the borrower's own lead cut to a
    ///         third of the term-scaled lead: on a 30-day loan a 1-day lead
    ///         stands; on a 2-day loan (lead 1 day) it is cut to 8 hours.
    function test_4424_RepaymentLead_CutToAThirdOfTheLead() public {
        uint256 longLoan = _buildActiveLoanFor(LibVaipakam.LiquidityStatus.Liquid, 30);
        vm.prank(borrower);
        _si().setStandingInstructions(
            0, longLoan, StandingInstructionFacet.InstructionInput(0, 0, false, true, uint32(1 days))
        );
        (, uint256 rOpens, uint256 m, , ) = LoanClockFacet(address(diamond)).getDueWindow(longLoan);
        assertEq(rOpens, m - 1 days, "30-day loan: the borrower's 1-day lead stands");

        uint256 shortLoan = _buildActiveLoanFor(LibVaipakam.LiquidityStatus.Liquid, 2);
        vm.prank(borrower);
        _si().setStandingInstructions(
            0, shortLoan, StandingInstructionFacet.InstructionInput(0, 0, false, true, uint32(1 days))
        );
        (, uint256 rOpens2, uint256 m2, , uint256 lead2) = LoanClockFacet(address(diamond)).getDueWindow(shortLoan);
        assertEq(lead2, 1 days, "2-day loan: lead is half the term");
        assertEq(rOpens2, m2 - 8 hours, "the repayment lead is a third of it");
    }

    /// @notice #4424 — the due-window view refuses a loan that is not active.
    function test_4424_DueWindow_RefusedForAnUnknownLoan() public {
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        LoanClockFacet(address(diamond)).getDueWindow(999_999);
    }

    /// @notice #2738 — an extension before the window opens is refused, so a
    ///         loan is never re-termed early in its term.
    function test_2738_Extend_RefusedBeforeTheWindowOpens() public {
        uint256 loanId = _setupExtendableLoan();
        (uint64 opensAt,, ) = _f().getAutoExtendWindow(loanId);
        vm.warp(uint256(opensAt) - 1);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(AutoLifecycleFacet.AutoExtendWindowNotOpen.selector, uint256(opensAt))
        );
        _f().extendLoanInPlace(loanId);
        vm.warp(opensAt);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice #2738 — a later end that lands in a smaller grace bucket would
    ///         make the loan defaultable sooner: refused. The 30-day loan has
    ///         a 3-day grace; a borrower latest date 4 days from the window
    ///         opening cuts the term to 4 days (#3934 K3), which ends a day
    ///         after maturity but earns only a 1-hour grace.
    function test_2738_Extend_RefusedWhenItShortensGrace() public {
        uint256 loanId = _setupExtendableLoan();
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, uint64(block.timestamp + 4 days), type(uint256).max);
        (, uint64 closesAt, ) = _f().getAutoExtendWindow(loanId);
        uint256 newGraceEnd = block.timestamp + 4 days + LibGraceSchedule.period(4, 0);
        assertLt(newGraceEnd, uint256(closesAt), "precondition: the short term ends grace sooner");
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                AutoLifecycleFacet.ExtensionShortensGrace.selector, newGraceEnd, uint256(closesAt)
            )
        );
        _f().extendLoanInPlace(loanId);
        // A term whose grace end is no sooner goes through.
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, uint64(block.timestamp + 400 days), type(uint256).max);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice #2738 — a pause moves the window with the loan's deadlines
    ///         (LibLoanClock), so time spent paused never eats into it.
    function test_2738_ExtendWindow_MovesWithAPause() public {
        uint256 loanId = _buildActiveLoan();
        (uint64 opensBefore, uint64 closesBefore, ) = _f().getAutoExtendWindow(loanId);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 2 days);
        AdminFacet(address(diamond)).unpause();
        (uint64 opensAfter, uint64 closesAfter, ) = _f().getAutoExtendWindow(loanId);
        assertEq(uint256(opensAfter), uint256(opensBefore) + 2 days, "opens two paused days later");
        assertEq(uint256(closesAfter), uint256(closesBefore) + 2 days, "closes two paused days later");
    }

    /// @notice #2738 — the window read refuses a loan that is not active.
    function test_2738_ExtendWindow_RefusedForAnUnknownLoan() public {
        vm.expectRevert(IVaipakamErrors.LoanNotActive.selector);
        _f().getAutoExtendWindow(999_999);
    }

    /// @notice An offset the borrower posted holds the loan's terms while it
    ///         can still be taken; past its last date the loan extends.
    function test_ExtendInPlace_RefusedWhileAnOffsetCanBeTaken() public {
        uint256 loanId = _setupExtendableLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        ERC20Mock(l.principalAsset).mint(borrower, l.principal);
        vm.prank(borrower);
        ERC20(l.principalAsset).approve(address(diamond), type(uint256).max);
        vm.prank(borrower);
        uint256 offsetId = PrecloseOffsetFacet(address(diamond)).offsetWithNewOffer(
            loanId, l.interestRateBps, 1, l.collateralAsset, l.collateralAmount, true, l.prepayAsset, true, type(uint64).max
        );
        uint64 until = OfferCancelFacet(address(diamond)).getOffer(offsetId).expiresAt;
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibLoanTerms.ExtensionBlockedByOffset.selector, loanId, offsetId, until)
        );
        _f().extendLoanInPlace(loanId);
        vm.warp(until);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice #2407 — an in-place extension rewrites the rate, term and
    ///         accrual clock a standing refinance request was priced against,
    ///         so it is refused while a live request targets the loan.
    function test_2407_ExtendInPlace_RefusedWhileARefinanceRequestIsLive() public {
        uint256 loanId = _setupExtendableLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(loanId, true, 600, uint64(block.timestamp + 365 days));
        vm.prank(borrower);
        uint256 taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(loanId, 400), type(uint64).max);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.RefinanceRequestOpen.selector, loanId, taggedOfferId)
        );
        _f().extendLoanInPlace(loanId);

        // Once the request is cancelled the extension goes through.
        // #664 — the cancel cooldown applies to every fresh offer.
        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(taggedOfferId);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice #1384 — an in-place extension downgrades a lender Full stamp so
    ///         the un-tariffed added term earns no `+10%` (#1354), while leaving
    ///         the per-loanId LIFETIME loan-side reward-cap budget (#1353) and
    ///         the borrower stamp intact (resetting the cap would wipe the
    ///         unclaimed original-term reward budget — Codex #1386 P1).
    function test_1384_ExtendReprice_LenderFullDowngraded_RewardCapPreserved()
        public
    {
        uint256 loanId = _setupExtendableLoan();

        // Stamp the Full/Full record the #1347 charger would write at open.
        TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
            loanId,
            LibVaipakam.FeeEntitlement({
                borrowerMode: LibVaipakam.FeeEntitlementMode.Full,
                lenderMode: LibVaipakam.FeeEntitlementMode.Full,
                openDays: 30,
                rewardHaircutBpsAtOpen: 2000,
                borrowerTariffPaid: 7 ether,
                lenderTariffPaid: 5 ether,
                cStarOpen: 10 ether,
                loanSideRewardCapOpen: 4 ether,
                keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                keptFeeNumeraire18: 0
            })
        );

        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);

        LibVaipakam.FeeEntitlement memory fe =
            FeeEntitlementFacet(address(diamond)).getFeeEntitlement(loanId);

        // Lender Full downgraded → no unpriced +10% on the added term. The
        // paid-tariff record is cleared to hold the struct invariant.
        assertEq(
            uint8(fe.lenderMode),
            uint8(LibVaipakam.FeeEntitlementMode.None),
            "lender Full downgraded on extension"
        );
        assertEq(fe.lenderTariffPaid, 0, "lender tariff record cleared");
        // Loan-side reward-cap budget PRESERVED (lifetime per-loanId; resetting
        // would wipe the unclaimed original-term reward). openDays + haircut
        // snapshot untouched — the proration base stays the origination term.
        assertEq(fe.cStarOpen, 10 ether, "cStarOpen preserved");
        assertEq(uint256(fe.loanSideRewardCapOpen), 4 ether, "reward cap preserved");
        assertEq(uint256(fe.openDays), 30, "openDays unchanged");
        assertEq(uint256(fe.rewardHaircutBpsAtOpen), 2000, "haircut snapshot unchanged");
        // Borrower stamp untouched (nothing reads borrowerMode; it is a record).
        assertEq(
            uint8(fe.borrowerMode),
            uint8(LibVaipakam.FeeEntitlementMode.Full),
            "borrower stamp preserved across extension"
        );
        assertEq(fe.borrowerTariffPaid, 7 ether, "borrower tariff preserved");
    }

    /// @notice #1384 — a HoldOnly/None-lender loan is not modified on extension
    ///         (only a Full lender stamp is downgraded).
    function test_1384_ExtendReprice_NonFullLenderUntouched() public {
        uint256 loanId = _setupExtendableLoan();
        TestMutatorFacet(address(diamond)).setFeeEntitlementRaw(
            loanId,
            LibVaipakam.FeeEntitlement({
                borrowerMode: LibVaipakam.FeeEntitlementMode.Full,
                lenderMode: LibVaipakam.FeeEntitlementMode.None,
                openDays: 30,
                rewardHaircutBpsAtOpen: 2000,
                borrowerTariffPaid: 7 ether,
                lenderTariffPaid: 0,
                cStarOpen: 10 ether,
                loanSideRewardCapOpen: 4 ether,
                keptFeeOpen: 0, // raw fixture: the reward path reads the cached cap
                keptFeeNumeraire18: 0
            })
        );

        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);

        LibVaipakam.FeeEntitlement memory fe =
            FeeEntitlementFacet(address(diamond)).getFeeEntitlement(loanId);
        assertEq(uint256(fe.openDays), 30, "non-Full lender loan untouched");
        assertEq(fe.cStarOpen, 10 ether, "cStarOpen untouched");
        assertEq(
            uint8(fe.borrowerMode),
            uint8(LibVaipakam.FeeEntitlementMode.Full),
            "borrower stamp untouched"
        );
    }

    /// @notice #1384 / #3360 — a plain (no Full) loan is stamped at origination
    ///         since #3360, so it carries its loan-side reward cap; the reprice
    ///         on extension leaves that record exactly as it was (no Full stamp
    ///         to downgrade, and the cap fields are never reset).
    /// @dev #3779 — interest already settled on the segment (a forced sale
    ///      or the reserve instruction) is charged once: the extension draws
    ///      the accrued interest less it, and the new segment starts with no
    ///      old credit, so its first period is not covered by interest that
    ///      paid the old one. Kills: the extension charging the gross accrual,
    ///      which took the settled interest a second time and then left it
    ///      standing against the new segment.
    function test_3779_ExtendChargesSettledInterestOnce() public {
        uint256 loanId = _setupExtendableLoan();
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 settledMidTerm = 1e15;

        uint256 snap = vm.snapshotState();
        uint256 before = ERC20(mockERC20).balanceOf(vault);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        uint256 drawnPlain = before - ERC20(mockERC20).balanceOf(vault);
        vm.revertToState(snap);

        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.interestSettled = settledMidTerm;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        before = ERC20(mockERC20).balanceOf(vault);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        uint256 drawnSettled = before - ERC20(mockERC20).balanceOf(vault);

        assertEq(drawnPlain - drawnSettled, settledMidTerm, "the settled interest is not charged again");
        LibVaipakam.Loan memory after_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(after_.interestSettled, 0, "no old credit stands against the new segment");
        assertEq(after_.interestAccrualStart, block.timestamp, "the accrual restarts with the new term");
    }

    /// @notice #5079 — a loan with a full-term interest minimum pays, at an
    ///         extension, for the days that have passed and no more: the same
    ///         charge as a loan without the minimum, before its due date, at it
    ///         and past it. The view and the charge agree, and the minimum then
    ///         runs from the extension to the new due date at the new rate.
    function test_5079_extendWithFullTermMinimum_chargesEachDayOnce() public {
        uint256 loanId = _setupExtendableLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 due = l.startTime + l.durationDays * 1 days;
        uint256[5] memory at = [due - 3 days, due - 2 days, due - 1 days, due, due + 1 days];
        for (uint256 i; i < at.length; ++i) {
            uint256 snap = vm.snapshotState();
            vm.warp(at[i]);
            _setFullTerm(loanId, false);
            (,,,,, uint256 plainCharge) = _s().getExtendFunding(loanId, borrower);
            _setFullTerm(loanId, true);
            (,,,, uint256 chargeAtEnd, uint256 charge) = _s().getExtendFunding(loanId, borrower);
            assertEq(charge, plainCharge, "the minimum adds nothing to an extension");
            assertGe(chargeAtEnd, charge);

            uint256 elapsed = l.principal * l.interestRateBps * (at[i] - l.startTime) / (365 days * 10_000);
            uint256 lateFee = RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
            lateFee = at[i] > due ? lateFee - l.principal - elapsed : 0;
            assertApproxEqAbs(charge - _extensionFeeBound(loanId), elapsed + lateFee, 1, "the days that have passed");

            vm.prank(borrower);
            _f().extendLoanInPlace(loanId);
            LibVaipakam.Loan memory after_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
            assertEq(after_.interestAccrualStart, at[i], "the next day is the new term's first");
            assertApproxEqAbs(
                RepayFacet(address(diamond)).calculateRepaymentAmount(loanId) - after_.principal,
                after_.principal * after_.interestRateBps * after_.durationDays / (365 * 10_000),
                1,
                "the minimum is the whole new term"
            );
            vm.revertToState(snap);
        }
    }

    /// @dev An extendable loan listed for sale, and a buyer with money.
    function _listedLoan() internal returns (uint256 loanId, uint256 offerId, address buyer, uint256 pk) {
        loanId = _setupExtendableLoan();
        vm.prank(lender);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(
            loanId, 500, true, 1 days, 0, type(uint256).max, type(uint64).max
        );
        offerId = SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(loanId);
        (buyer, pk) = makeAddrAndKey("listedLoanBuyer");
        ERC20Mock(mockERC20).mint(buyer, 1_000_000 ether);
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(buyer);
        vm.startPrank(buyer);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        ERC20(mockERC20).approve(vault, type(uint256).max);
        vm.stopPrank();
    }

    /// @notice The buyer of a listed loan signs its due date: once the loan is
    ///         extended the old signature is refused with both dates. A
    ///         signature on the new date passes that check and meets the
    ///         seller's own bound: the extension paid interest that waits for
    ///         the lender side, which this listing never offered to a buyer.
    function test_listedLoan_buyerSignsTheDueDate() public {
        (uint256 loanId, uint256 offerId, address buyer, uint256 pk) = _listedLoan();
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildSaleTerms(address(diamond), buyer, offerId, true, loanId);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, pk);
        uint256 dueBefore = SaleAdmissionFacet(address(diamond)).previewListedLoan(offerId).dueAt;
        assertEq(t.dueBy, dueBefore, "the listing states the date to sign");
        assertEq(SaleAdmissionFacet(address(diamond)).previewListedLoan(offerId).completion.length, 0, "clear at first");

        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        uint256 dueNow = SaleAdmissionFacet(address(diamond)).previewListedLoan(offerId).dueAt;
        assertGt(dueNow, dueBefore, "fixture-live: the loan ends later now");
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.SaleLoanDueDateDiffers.selector, loanId, dueBefore, dueNow)
        );
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);

        t = LibAcceptTestSigner.buildSaleTerms(address(diamond), buyer, offerId, true, loanId);
        assertEq(t.dueBy, dueNow, "the listing states the new date");
        assertEq(
            bytes4(SaleAdmissionFacet(address(diamond)).previewListedLoan(offerId).completion),
            IVaipakamErrors.SaleAboveHeldCeiling.selector,
            "the listing says why it cannot complete"
        );
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, buyer).errorCode),
            uint8(OfferAcceptFacet.AcceptError.SaleCannotComplete),
            "and so does the buyer's preview"
        );
        sig = LibAcceptTestSigner.sign(address(diamond), t, pk);
        vm.prank(buyer);
        vm.expectPartialRevert(IVaipakamErrors.SaleAboveHeldCeiling.selector);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    /// @notice Paused time moves a loan's due date, so a signature from before
    ///         the pause is refused and the buyer signs the new date, once the
    ///         hour after the pause has passed.
    function test_listedLoan_pauseMovesTheDateTheBuyerSigns() public {
        (uint256 loanId, uint256 offerId, address buyer, uint256 pk) = _listedLoan();
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildSaleTerms(address(diamond), buyer, offerId, true, loanId);
        t.deadline = vm.getBlockTimestamp() + 1 days;
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, pk);

        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        AdminFacet(address(diamond)).unpause();
        vm.warp(vm.getBlockTimestamp() + LibTiming.PAUSE_WAIT);

        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.SaleLoanDueDateDiffers.selector, loanId, uint256(t.dueBy), uint256(t.dueBy) + 1 hours
            )
        );
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);

        t = LibAcceptTestSigner.buildSaleTerms(address(diamond), buyer, offerId, true, loanId);
        sig = LibAcceptTestSigner.sign(address(diamond), t, pk);
        vm.prank(buyer);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).lender, buyer, "bought on the new date");
    }

    /// @notice #5079 — an extension doesn't start the wait before a holder may
    ///         pay from the vault again: it counts from the loan's opening, or
    ///         from the day the holder received the position.
    function test_5079_extend_leavesTheVaultPaymentWaitAlone() public {
        uint256 loanId = _setupExtendableLoan();
        (uint8 code,) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, borrower);
        assertEq(code, LibHolderStepGuard.OPEN, "held for the whole first term");
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        uint256 opensAt;
        (code, opensAt) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, borrower);
        assertEq(code, LibHolderStepGuard.OPEN, "still open right after the extension");
        assertLt(opensAt, block.timestamp);

        address next = makeAddr("nextBorrowerHolder");
        LibTestPositionNFT.move(
            address(diamond), LoanFacet(address(diamond)).getLoanDetails(loanId).borrowerTokenId, next
        );
        (code, opensAt) = VaultOutflowFacet(address(diamond)).holderStepBlocker(loanId, next);
        assertEq(code, LibHolderStepGuard.NEWLY_HELD, "a new holder waits from the day of receipt");
        assertGt(opensAt, block.timestamp);
    }

    function _setFullTerm(uint256 loanId, bool on) internal {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.useFullTermInterest = on;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
    }

    /// @dev #3779 — settled interest beyond the closing segment's accrual was
    ///      paid ahead: the extension charges no interest and carries the rest
    ///      into the new segment.
    function test_3779_ExtendCarriesInterestPaidAhead() public {
        uint256 loanId = _setupExtendableLoan();
        uint256 paidAhead = 1_000 ether;
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.interestSettled = paidAhead;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        (,,, uint256 chargeSettled,,) = _s().getExtendFunding(loanId, borrower);
        l.interestSettled = 0;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        (,,, uint256 chargePlain,,) = _s().getExtendFunding(loanId, borrower);
        uint256 accrued = chargePlain - chargeSettled; // the closing segment's interest
        assertGt(accrued, 0);
        l.interestSettled = paidAhead;
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);

        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        LibVaipakam.Loan memory after_ = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(after_.interestSettled, paidAhead - accrued, "the rest is carried into the new segment");
    }

    function test_1384_ExtendReprice_PlainLoanStampUnchanged() public {
        uint256 loanId = _setupExtendableLoan();

        LibVaipakam.FeeEntitlement memory before =
            FeeEntitlementFacet(address(diamond)).getFeeEntitlement(loanId);
        assertGt(uint256(before.openDays), 0, "#3360: a plain loan is stamped at origination");
        assertEq(uint8(before.lenderMode), uint8(LibVaipakam.FeeEntitlementMode.None), "precondition: no Full");

        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);

        LibVaipakam.FeeEntitlement memory fe =
            FeeEntitlementFacet(address(diamond)).getFeeEntitlement(loanId);
        assertEq(uint256(fe.openDays), uint256(before.openDays), "open term kept");
        assertEq(fe.cStarOpen, before.cStarOpen, "cap base kept");
        assertEq(uint256(fe.loanSideRewardCapOpen), uint256(before.loanSideRewardCapOpen), "cap kept");
        assertEq(
            uint8(fe.lenderMode),
            uint8(LibVaipakam.FeeEntitlementMode.None),
            "no mode fabricated"
        );
    }

    function test_T092B_AutoOptInGate_PopulatesOnLiquidCollateral() public {
        // T-092-B (#531) — borrower with autoOptInOnNewLoan + valid
        // default caps initiates a loan whose collateral is liquid.
        // The per-loan caps slot should be populated from the
        // defaults (existing behaviour, retained).
        vm.prank(borrower);
        _s().setAutoOptInOnNewLoan(true);
        vm.prank(borrower);
        _s().setDefaultAutoRefinanceCaps(
            true,
            600,
            uint64(block.timestamp + 365 days)
        );
        uint256 loanId = _buildActiveLoan(); // ERC20 + liquid collateral

        LibVaipakam.AutoRefinanceCaps memory caps =
            _s().getAutoRefinanceCaps(loanId);
        assertTrue(
            caps.enabled,
            "auto-opt-in should populate caps on liquid-collateral loan"
        );
        assertEq(caps.maxRateBps, 600);
    }

    function test_T092B_AutoOptInGate_SkipsOnIlliquidCollateral() public {
        // T-092-B (#531) — borrower with autoOptInOnNewLoan + valid
        // default caps initiates a loan whose collateral is ILLIQUID.
        // The per-loan caps slot must STAY UNPOPULATED. Borrower
        // would need an explicit `setAutoRefinanceCaps` call to
        // enroll this loan in the keeper-driven refinance path.
        //
        // Asymmetric default-loss risk: illiquid collateral on a
        // defaulted loan goes WHOLE to the lender (no swap) — the
        // borrower must consciously consent, not be silently
        // enrolled via the convenience flag.
        vm.prank(borrower);
        _s().setAutoOptInOnNewLoan(true);
        vm.prank(borrower);
        _s().setDefaultAutoRefinanceCaps(
            true,
            600,
            uint64(block.timestamp + 365 days)
        );
        // Re-mock so the collateral is now Illiquid for this loan.
        mockOracleLiquidity(
            mockCollateralERC20,
            LibVaipakam.LiquidityStatus.Illiquid
        );
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        mockOracleLiquidity(
            mockERC20,
            LibVaipakam.LiquidityStatus.Liquid
        );
        mockOraclePrice(mockERC20, 1e8, 8);

        // Build the loan inline so we control the mocked liquidity.
        address lenderVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.prank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);

        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: LOAN_PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: LOAN_COLLATERAL,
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
                amountMax: LOAN_PRINCIPAL,
                interestRateBpsMax: 500,
                collateralAmountMax: LOAN_COLLATERAL,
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
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);

        // The gate skipped the populate — caps stay default-empty.
        LibVaipakam.AutoRefinanceCaps memory caps =
            _s().getAutoRefinanceCaps(loanId);
        assertFalse(
            caps.enabled,
            "auto-opt-in must NOT populate caps on illiquid-collateral loan"
        );
    }

    function test_RefinanceTaggedOffer_RejectsPartialFillMode() public {
        // Refinance-tagged offer with Partial fill mode → revert
        // InvalidRefinanceTarget (Codex Phase 2b round-2 P2). The
        // borrower's caps are satisfied so the only reason for the
        // revert is the fillMode gate.
        uint256 loanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            loanId,
            true,
            600,
            uint64(block.timestamp + 365 days)
        );
        LibVaipakam.CreateOfferParams memory params =
            _refinanceTaggedOfferParams(loanId, 400);
        params.fillMode = LibVaipakam.FillMode.Partial;
        vm.expectRevert(
            OfferCreateFacet.InvalidRefinanceTarget.selector
        );
        vm.prank(borrower);
        LibTestOfferPost.poster().createOffer(address(diamond), params, type(uint64).max);
    }

    // ─── T-092 #548 — fixture helpers smoke test ────────────────────────

    function test_T092Fixture_NewLenderProvisioning() public {
        // Smoke-test the new SetupTest fixture helpers. Verifies the
        // actor provisioning shape that the upcoming #539 atomic-accept-
        // and-refinance integration test will build on.
        address newLender = _provisionFundedActorWithVault(
            "smokeNewLender",
            mockERC20,
            200 ether
        );

        // Wallet got HALF the funds.
        assertEq(
            ERC20(mockERC20).balanceOf(newLender),
            100 ether,
            "actor wallet should hold half of totalAmount"
        );

        // Vault proxy got the other half.
        address proxy = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(newLender);
        assertEq(
            ERC20(mockERC20).balanceOf(proxy),
            100 ether,
            "actor vault proxy should hold half of totalAmount"
        );

        // Diamond approval is at max.
        assertEq(
            ERC20(mockERC20).allowance(newLender, address(diamond)),
            type(uint256).max,
            "standing diamond approval should be max"
        );
    }

    function test_T092Fixture_GrantStandingApproval() public {
        // A fresh actor (not one of the standard fixture's prebuilt
        // borrower/lender) starts with NO diamond approval. After
        // _grantStandingApprovalToDiamond they have a max allowance —
        // the same shape the dapp sets at consent time.
        address freshUser = makeAddr("fixtureFreshUser");
        assertEq(
            ERC20(mockERC20).allowance(freshUser, address(diamond)),
            0,
            "fresh user should start without diamond approval"
        );
        _grantStandingApprovalToDiamond(freshUser, mockERC20);
        assertEq(
            ERC20(mockERC20).allowance(freshUser, address(diamond)),
            type(uint256).max,
            "after grantStandingApproval, allowance should be max"
        );
    }

    // ─── T-092-H (#539) Atomic accept-and-refinance happy path ─────────

    function test_T092H_AtomicAccept_DirectPath_ChainsInSameTx() public {
        // T-092-H happy path. A new lender accepts a refinance-tagged
        // Borrower offer via OfferAcceptFacet.acceptOffer; the chain
        // inside _acceptOffer fires RefinanceFacet.refinanceLoanFromAccept
        // in the same tx. Asserts both loans transitioned atomically.

        // Step 1: build the active OLD loan via the standard fixture.
        uint256 oldLoanId = _buildActiveLoan();

        // Step 2: borrower sets refinance caps that the refinance
        // attempt will satisfy.
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId,
            true,
            600,
            uint64(block.timestamp + 365 days)
        );

        // Step 3: borrower creates the refinance-tagged offer.
        vm.prank(borrower);
        uint256 refinanceOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);

        // Step 4: provision a new lender with wallet + vault funded
        // via the #548 fixture helpers.
        address newLender = _provisionFundedActorWithVault(
            "atomicNewLender",
            mockERC20,
            LOAN_PRINCIPAL * 4
        );

        // Step 5: the borrower attaches a payoff permit to the request so
        // the chained refinance can pull the old payoff from their wallet
        // (#1558: a single-use Permit2 permit, no standing allowance).
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, refinanceOfferId);

        // Step 6: SINGLE TX — accept fires the chain. `makeAddrAndKey` yields
        // the SAME address `_provisionFundedActorWithVault` derived via
        // `makeAddr`, so this just recovers the key for the typed-terms sign.
        (, uint256 newLenderPk) = makeAddrAndKey("atomicNewLender");
        uint256 newLoanId =
            _signAndAcceptOffer(newLender, newLenderPk, refinanceOfferId);

        // Step 7: assert both loans transitioned atomically.
        LibVaipakam.Loan memory oldLoan = LoanFacet(address(diamond))
            .getLoanDetails(oldLoanId);
        assertEq(
            uint8(oldLoan.status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan must be Repaid after atomic accept-and-refinance"
        );
        LibVaipakam.Loan memory newLoan = LoanFacet(address(diamond))
            .getLoanDetails(newLoanId);
        assertEq(
            uint8(newLoan.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "new loan must remain Active"
        );
    }

    /// @notice #576 — a refinance-TAGGED atomic refinance carries the old
    ///         loan's collateral over IN PLACE: the encumbrance lien retags
    ///         old→new (no second collateral lock), the collateral never
    ///         leaves the borrower's vault, and the new loan is keyed to the
    ///         original custody address. Proves the carry-over mechanism, not
    ///         just that the flow completes.
    function test_576_atomicRefinance_carriesCollateralOverViaLienRetag() public {
        uint256 oldLoanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(oldLoanId, true, 600, uint64(block.timestamp + 365 days));
        vm.prank(borrower);
        uint256 refinanceOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);
        // #576 — the persisted carry-over decision is stamped true at create
        // for this clean original-borrower / single-value / live-lien /
        // matching-identity offer.
        assertTrue(
            OfferCancelFacet(address(diamond))
                .getOfferDetails(refinanceOfferId).refinanceCarryOver,
            "carry-over flag persisted true at create"
        );
        address newLender = _provisionFundedActorWithVault(
            "carryoverNewLender", mockERC20, LOAN_PRINCIPAL * 4
        );
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, refinanceOfferId);

        // Pre-state: the OLD loan's collateral is liened exactly once.
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0),
            LOAN_COLLATERAL,
            "pre: single collateral lock"
        );

        // SINGLE TX — accept fires the atomic accept-and-refinance chain.
        // Recover the funded actor's key (same address as the `makeAddr` it
        // was provisioned with) for the typed-terms sign.
        (, uint256 newLenderPk) = makeAddrAndKey("carryoverNewLender");
        uint256 newLoanId =
            _signAndAcceptOffer(newLender, newLenderPk, refinanceOfferId);

        // #576 — the lien RETAGGED old→new: still exactly one lock (NOT
        // doubled by a fresh pledge), the old lien released, the new lien
        // carries the same identity under the original borrower custody.
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0),
            LOAN_COLLATERAL,
            "post: still a single lock (retagged, not doubled)"
        );
        LibVaipakam.Encumbrance memory oldLien =
            MetricsFacet(address(diamond)).getLoanCollateralLien(oldLoanId);
        assertTrue(oldLien.released, "old lien retagged away (released)");
        // #576 Codex P3 — the released old-loan tombstone must read amount 0
        // so old-loan readers (e.g. getLoanCollateralLien) can't stale-report
        // the full collateral as still liened against the refinanced-away loan.
        assertEq(oldLien.amount, 0, "released old lien amount zeroed on retag");
        LibVaipakam.Encumbrance memory newLien =
            MetricsFacet(address(diamond)).getLoanCollateralLien(newLoanId);
        assertEq(newLien.user, borrower, "carried lien.user = original borrower custody");
        assertEq(newLien.asset, mockCollateralERC20, "carried lien.asset");
        assertEq(newLien.amount, LOAN_COLLATERAL, "carried lien.amount = collateral");
        assertFalse(newLien.released, "carried lien is active");

        // The new loan is keyed to the original custody address + carries the
        // old collateral identity (structurally a transferred position).
        LibVaipakam.Loan memory newLoan =
            LoanFacet(address(diamond)).getLoanDetails(newLoanId);
        assertEq(newLoan.borrower, borrower, "new loan.borrower = original custody address");
        assertEq(newLoan.collateralAmount, LOAN_COLLATERAL, "new loan carries the old collateral amount");
        assertEq(uint8(newLoan.status), uint8(LibVaipakam.LoanStatus.Active), "new loan Active");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan Repaid"
        );
    }

    function test_576_refinanceTaggedOffer_mismatchedCollateral_isNotCarryOver()
        public
    {
        // #576 Codex P3 — a refinance-tagged offer whose carried collateral
        // identity does NOT match the targeted loan's is NOT eligible for
        // carry-over: the persisted `refinanceCarryOver` flag resolves to
        // false, so it takes the legacy fresh-pledge path (a fresh batch IS
        // deposited) instead of skipping a deposit it could never satisfy at
        // refinance. The offer is created normally — no revert.
        uint256 oldLoanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );

        LibVaipakam.CreateOfferParams memory params =
            _refinanceTaggedOfferParams(oldLoanId, 400);
        // Mismatch the carried collateral amount vs the old loan's
        // (LOAN_COLLATERAL); keep the single-value invariant intact.
        params.collateralAmount = LOAN_COLLATERAL + 1 ether;
        params.collateralAmountMax = LOAN_COLLATERAL + 1 ether;

        vm.prank(borrower);
        uint256 offerId =
            LibTestOfferPost.poster().createOffer(address(diamond), params, type(uint64).max);

        LibVaipakam.Offer memory o =
            OfferCancelFacet(address(diamond)).getOfferDetails(offerId);
        assertFalse(
            o.refinanceCarryOver,
            "mismatched-collateral tagged offer is not carry-over"
        );
    }

    function test_576_refinanceTaggedOffer_collateralMutationBlocked() public {
        // #576 Codex P2 — a refinance-tagged carry-over offer vaults NO
        // collateral batch at create (the deposit is skipped). Mutating its
        // collateral post-create would desync the create-time carry-over
        // decision from the physical vault, so both mutation entry points must
        // reject a tagged offer's collateral cluster.
        uint256 oldLoanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        uint256 taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);

        // setOfferCollateral on a tagged offer reverts.
        vm.prank(borrower);
        vm.expectRevert(
            OfferMutateFacet.CollateralMutationUnsupportedForShape.selector
        );
        OfferMutateFacet(address(diamond)).setOfferCollateral(
            taggedOfferId, LOAN_COLLATERAL, LOAN_COLLATERAL,
            type(uint64).max
        );

        // modifyOffer's collateral cluster on a tagged offer reverts too.
        vm.prank(borrower);
        vm.expectRevert(
            OfferMutateFacet.CollateralMutationUnsupportedForShape.selector
        );
        OfferMutateFacet(address(diamond)).modifyOffer(
            taggedOfferId,
            LibVaipakam.OfferModifyParams({
                amount: LOAN_PRINCIPAL,
                amountMax: LOAN_PRINCIPAL,
                interestRateBps: 400,
                interestRateBpsMax: 400,
                collateralAmount: LOAN_COLLATERAL + 1 ether,
                collateralAmountMax: LOAN_COLLATERAL + 1 ether,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );
    }

    function test_595_nonAdmissibleTaggedOffer_notMatchable() public {
        // #595 — a refinance-tagged offer that FAILS the admission mirror is
        // still rejected by matchOffers (RefinanceTaggedOfferNotMatchable),
        // before previewMatch. Here the auto-refinance kill-switch is OFF, so
        // the keeper-driven matched-refinance completion path is gated →
        // `LibAutoRefinanceCheck.matchAdmissible` returns false. (Pre-#595 ALL
        // tagged offers were rejected; now only non-admissible ones are.)
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 oldLoanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        uint256 taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);

        // A real lender offer: since #3851 the match loads each stored side
        // once and refuses an id that names no offer (InvalidOfferType) before
        // any tag check, so a made-up id no longer reaches the refusal tested.
        uint256 lenderOfferId = _refiLenderOfferId(400, LOAN_COLLATERAL);

        // Kill-switch OFF ⇒ the matched-refinance completion path is gated.
        _admin().setAutoRefinanceEnabled(false);
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId); // #3443
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId); // #3443

        vm.expectRevert(
            LibOfferMatchExecute.RefinanceTaggedOfferNotMatchable.selector
        );
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);
    }

    /// @dev A fresh Partial lender offer that funds a refinance, matching the
    ///      carry-over offer's terms. `collateralReq` lets a test make the
    ///      lender demand MORE collateral than the carried amount.
    function _refiLenderOfferId(uint256 rateBps, uint256 collateralReq)
        internal
        returns (uint256)
    {
        deal(mockERC20, lender, LOAN_PRINCIPAL * 4);
        address lenderVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        vm.prank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(lender);
        return LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: LOAN_PRINCIPAL,
                interestRateBps: rateBps,
                collateralAsset: mockCollateralERC20,
                collateralAmount: collateralReq,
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
                amountMax: LOAN_PRINCIPAL,
                interestRateBpsMax: rateBps,
                collateralAmountMax: collateralReq,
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
    }

    function _carryOverMatchFixture()
        internal
        returns (uint256 oldLoanId, uint256 taggedOfferId)
    {
        return _carryOverMatchFixtureWith(LibVaipakam.LiquidityStatus.Liquid);
    }

    function _carryOverMatchFixtureWith(LibVaipakam.LiquidityStatus collateralLiquidity)
        internal
        returns (uint256 oldLoanId, uint256 taggedOfferId)
    {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        oldLoanId = _buildActiveLoanWith(collateralLiquidity);
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, taggedOfferId);
    }

    function test_595_matchedCarryOver_admitsRetagsAndRepaysOld() public {
        (uint256 oldLoanId, uint256 taggedOfferId) = _carryOverMatchFixture();
        uint256 lenderOfferId = _refiLenderOfferId(400, LOAN_COLLATERAL);
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId); // #3443
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId); // #3443

        // §3.1-3.3 — previewMatch admits with the forced/pinned values.
        LibOfferMatch.MatchResult memory mr = MatchPreviewFacet(address(diamond))
            .previewMatch(lenderOfferId, taggedOfferId, address(this), address(this));
        assertEq(uint8(mr.errorCode), uint8(LibOfferMatch.MatchError.Ok), "admitted");
        assertEq(mr.matchAmount, LOAN_PRINCIPAL, "matchAmount = borrower full amount");
        assertEq(mr.reqCollateral, LOAN_COLLATERAL, "reqCollateral pinned to carried");

        // §2/§3.6 — the atomic carry-over refinance executes in the match tx.
        // A successful matchOffers IMPLIES the strict same-key retag succeeded
        // (a failed retag reverts the whole tx), so there is no uncollateralized
        // window.
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);

        assertTrue(
            LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status
                != LibVaipakam.LoanStatus.Active,
            "old loan refinanced away (terminal)"
        );
    }

    /// @dev A loan whose collateral has no liquid market is refinanced by a
    ///      match like any other: both sides consented to it, as every loan
    ///      asks, and the refinance itself has no liquidity condition.
    function test_matchedCarryOver_illiquidCollateral_isAdmitted() public {
        (uint256 oldLoanId, uint256 taggedOfferId) =
            _carryOverMatchFixtureWith(LibVaipakam.LiquidityStatus.Illiquid);
        uint256 lenderOfferId = _refiLenderOfferId(400, LOAN_COLLATERAL);
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId);
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId);

        assertEq(
            uint8(
                MatchPreviewFacet(address(diamond)).previewMatch(
                    lenderOfferId, taggedOfferId, address(this), address(this)
                ).errorCode
            ),
            uint8(LibOfferMatch.MatchError.Ok),
            "admitted"
        );
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);
        assertTrue(
            LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status != LibVaipakam.LoanStatus.Active,
            "old loan refinanced away"
        );
    }

    /// @dev The borrower's own caps still decide: a rate above them refuses,
    ///      whatever the collateral's market.
    function test_matchedCarryOver_illiquidCollateral_rateOverTheCap_isRefused() public {
        (uint256 oldLoanId, uint256 taggedOfferId) =
            _carryOverMatchFixtureWith(LibVaipakam.LiquidityStatus.Illiquid);
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(oldLoanId, true, 399, uint64(block.timestamp + 365 days));
        uint256 lenderOfferId = _refiLenderOfferId(400, LOAN_COLLATERAL);
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId);
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId);
        vm.expectRevert(LibOfferMatchExecute.RefinanceTaggedOfferNotMatchable.selector);
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);
    }

    function test_595_matchedCarryOver_lenderWantsMoreCollateral_shortfall()
        public
    {
        (uint256 oldLoanId, uint256 taggedOfferId) = _carryOverMatchFixture();
        oldLoanId; // silence unused
        // Lender demands MORE collateral than the carried amount — carry-over
        // can't top up with fresh collateral ⇒ shortfall.
        uint256 lenderOfferId =
            _refiLenderOfferId(400, LOAN_COLLATERAL + 100 ether);

        LibOfferMatch.MatchResult memory mr = MatchPreviewFacet(address(diamond))
            .previewMatch(lenderOfferId, taggedOfferId, address(this), address(this));
        assertEq(
            uint8(mr.errorCode),
            uint8(LibOfferMatch.MatchError.RefinanceCarryOverCollateralShortfall),
            "shortfall surfaced in preview"
        );
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId); // #3443
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId); // #3443
        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);
    }

    function test_595_carryOverOffer_amountMutationFrozen() public {
        (, uint256 taggedOfferId) = _carryOverMatchFixture();

        // setOfferAmount on a refinance-tagged offer reverts (§3.5 freeze).
        vm.prank(borrower);
        vm.expectRevert(
            OfferMutateFacet.AmountMutationUnsupportedForShape.selector
        );
        OfferMutateFacet(address(diamond)).setOfferAmount(
            taggedOfferId, LOAN_PRINCIPAL + 1 ether, LOAN_PRINCIPAL + 1 ether,
            type(uint64).max
        );

        // modifyOffer's amount cluster on a tagged offer reverts too.
        vm.prank(borrower);
        vm.expectRevert(
            OfferMutateFacet.AmountMutationUnsupportedForShape.selector
        );
        OfferMutateFacet(address(diamond)).modifyOffer(
            taggedOfferId,
            LibVaipakam.OfferModifyParams({
                amount: LOAN_PRINCIPAL + 1 ether,
                amountMax: LOAN_PRINCIPAL + 1 ether,
                interestRateBps: 400,
                interestRateBpsMax: 400,
                collateralAmount: LOAN_COLLATERAL,
                collateralAmountMax: LOAN_COLLATERAL,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false
            }),
            type(uint64).max
        );
    }

    function test_595_matchedCarryOver_killSwitchOff_rejected() public {
        (uint256 oldLoanId, uint256 taggedOfferId) = _carryOverMatchFixture();
        oldLoanId;
        uint256 lenderOfferId = _refiLenderOfferId(400, LOAN_COLLATERAL);
        // Disable the auto-refinance kill-switch ⇒ admission fails.
        _admin().setAutoRefinanceEnabled(false);

        LibOfferMatch.MatchResult memory mr = MatchPreviewFacet(address(diamond))
            .previewMatch(lenderOfferId, taggedOfferId, address(this), address(this));
        assertEq(
            uint8(mr.errorCode),
            uint8(LibOfferMatch.MatchError.RefinanceTagged),
            "gated kill-switch -> not admissible"
        );
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId); // #3443
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId); // #3443
        vm.expectRevert(
            LibOfferMatchExecute.RefinanceTaggedOfferNotMatchable.selector
        );
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);
    }

    function test_576_refinanceTaggedOffer_cannotOptIntoParallelSale() public {
        // #576 Codex P1 — a refinance-tagged offer is single-purpose. It must
        // not also opt into the pre-loan parallel sale (#358 borrow-OR-sell):
        // on a carry-over offer the listed collateral is the target loan's
        // already-encumbered NFT, so a sale fill before the refinance accept
        // would transfer it out while the old loan stays Active. Reject the
        // combination at create.
        uint256 oldLoanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        LibVaipakam.CreateOfferParams memory params =
            _refinanceTaggedOfferParams(oldLoanId, 400);
        params.allowsParallelSale = true;

        vm.prank(borrower);
        vm.expectRevert(OfferCreateFacet.InvalidRefinanceTarget.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), params, type(uint64).max);
    }

    function test_576_refinanceTaggedOffer_notTransferableViaObligation()
        public
    {
        // #576 Codex P1 — a refinance-tagged offer must not be consumable by
        // the unrelated obligation-transfer path. On a carry-over offer the
        // collateral was never deposited (it's the target loan's, already
        // liened), so transferObligation would double-lien the same NFT and
        // corrupt settlement. Reject before any state change.
        //
        // #2407 — offered against ITS OWN target loan, the tagged offer is that
        // loan's live refinance request, so the refinance-request guard refuses
        // the handover first. The #576 rejection is what still stands between
        // a tagged offer and a DIFFERENT loan, so that is the case pinned here.
        uint256 oldLoanId = _buildActiveLoan();
        uint256 otherLoanId = _buildActiveLoan();
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        uint256 taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), taggedOfferId); // #3443

        // #3844 — a refinance request does not name the loan as one to take
        // over, so the handover refuses it at the takeover check, ahead of the
        // #576 refusal (which stays as defence in depth).
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.TakeoverOfferNotForLoan.selector, otherLoanId, taggedOfferId)
        );
        PrecloseFacet(address(diamond)).transferObligationViaOffer(
            otherLoanId, taggedOfferId,
            type(uint64).max
        );
    }

    function test_T092H_RefinanceLoanFromAccept_RejectsExternalEOA() public {
        // T-092-H — the new external entry is `onlyDiamondInternal`
        // gated. A direct external EOA call must revert
        // OnlyDiamondInternal — not bubble through to the refinance
        // logic. Structural guardrail against accidentally exposing
        // the no-nonReentrant entry to arbitrary callers.
        address randoUser = makeAddr("randoExternalCaller");
        vm.prank(randoUser);
        vm.expectRevert(RefinanceFacet.OnlyDiamondInternal.selector);
        RefinanceFacet(address(diamond)).refinanceLoanFromAccept(1, 1);
    }

    // ─── #2349 — the auto-refinance switch gates the AUTOMATED routes only ──

    /// @dev Old loan + caps + a refinance-tagged request from the holder, a
    ///      funded replacement lender, and the holder's standing approval for
    ///      the old-lender payoff. Returns the ids and the lender's key.
    function _taggedRefinanceRequest(string memory lenderLabel)
        internal
        returns (
            uint256 oldLoanId,
            uint256 taggedOfferId,
            address newLender,
            uint256 newLenderPk
        )
    {
        return _taggedRefinanceRequestWith(lenderLabel, LibVaipakam.LiquidityStatus.Liquid);
    }

    function _taggedRefinanceRequestWith(
        string memory lenderLabel,
        LibVaipakam.LiquidityStatus collateralLiquidity
    )
        internal
        returns (
            uint256 oldLoanId,
            uint256 taggedOfferId,
            address newLender,
            uint256 newLenderPk
        )
    {
        oldLoanId = _buildActiveLoanWith(collateralLiquidity);
        vm.prank(borrower);
        _s().setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), _refinanceTaggedOfferParams(oldLoanId, 400), type(uint64).max);
        newLender = _provisionFundedActorWithVault(
            lenderLabel, mockERC20, LOAN_PRINCIPAL * 4
        );
        (, newLenderPk) = makeAddrAndKey(lenderLabel);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, taggedOfferId);
    }

    function test_2349_lenderAccept_killSwitchOff_refinanceCompletes() public {
        // The spec's standard refinance process: the holder posts a tagged
        // request, a lender accepts it. Neither is a keeper or the matcher,
        // so the switch — OFF by default on a fresh deployment — must not
        // block it. Pre-#2349 this reverted AutoRefinanceDisabled because the
        // atomic entry inferred "keeper" from msg.sender == Diamond.
        (
            uint256 oldLoanId,
            uint256 taggedOfferId,
            address newLender,
            uint256 newLenderPk
        ) = _taggedRefinanceRequest("killSwitchOffLender");
        _admin().setAutoRefinanceEnabled(false);

        uint256 newLoanId =
            _signAndAcceptOffer(newLender, newLenderPk, taggedOfferId);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan closed by the lender's accept with the switch off"
        );
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(newLoanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "replacement loan open"
        );
    }

    /// @notice #2380 — a loan backed by ILLIQUID collateral refinances when
    ///         both parties consented to the illiquid terms. Acceptance admits
    ///         the replacement under that consent, the same as any new loan:
    ///         an illiquid leg is valued at zero, so there is no LTV or health
    ///         factor to compute. The post-rollover gate used to ask for them
    ///         anyway and revert `IlliquidLoanNoRiskMath` after the payoff.
    ///         Owner decision 2026-10-04: illiquid refinance is allowed when
    ///         the new party accepts the illiquid terms.
    function test_2380_consentedIlliquidCollateral_refinanceCompletes() public {
        (
            uint256 oldLoanId,
            uint256 taggedOfferId,
            address newLender,
            uint256 newLenderPk
        ) = _taggedRefinanceRequestWith("illiquidRefiLender", LibVaipakam.LiquidityStatus.Illiquid);
        LibVaipakam.Loan memory oldLoan = LoanFacet(address(diamond)).getLoanDetails(oldLoanId);
        assertEq(
            uint8(oldLoan.collateralLiquidity),
            uint8(LibVaipakam.LiquidityStatus.Illiquid),
            "the loan being refinanced is backed by illiquid collateral"
        );
        uint256 lockedBefore = MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0);

        // SetupTest mocks the LTV and health-factor reads to pass for every
        // loan. For an illiquid loan the real RiskFacet refuses both with
        // `IlliquidLoanNoRiskMath`, and that refusal IS the #2380 defect, so
        // restore it here: a gate that still asks for risk math on this
        // replacement must revert, as it did on the live Diamond.
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encodeWithSelector(IVaipakamErrors.IlliquidLoanNoRiskMath.selector)
        );
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encodeWithSelector(IVaipakamErrors.IlliquidLoanNoRiskMath.selector)
        );

        uint256 newLoanId = _signAndAcceptOffer(newLender, newLenderPk, taggedOfferId);

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan closed by the refinance"
        );
        LibVaipakam.Loan memory replacement = LoanFacet(address(diamond)).getLoanDetails(newLoanId);
        assertEq(uint8(replacement.status), uint8(LibVaipakam.LoanStatus.Active), "replacement loan open");
        assertEq(
            uint8(replacement.collateralLiquidity),
            uint8(LibVaipakam.LiquidityStatus.Illiquid),
            "replacement admitted on illiquid collateral"
        );
        assertTrue(replacement.riskAndTermsConsentFromBoth, "replacement carries both parties' consent");
        assertEq(replacement.borrower, borrower, "same borrower");
        assertEq(replacement.lender, newLender, "the accepting lender funds it");
        assertEq(replacement.collateralAmount, oldLoan.collateralAmount, "collateral carried over");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0),
            lockedBefore,
            "collateral stays locked once, for the replacement"
        );
        (, uint256 owedToOldLender, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(oldLoanId, true);
        assertGe(owedToOldLender, oldLoan.principal, "the exiting lender is paid out at least the principal");
    }

    function test_2349_lenderAccept_switchMovesNoFunds() public {
        // The switch decides WHO may complete a refinance, never HOW MUCH
        // moves. Run the identical lender accept with the switch on and off
        // from the same state and require every fund outcome to match: the
        // exiting lender's claim, the holder's wallet payoff, and the
        // collateral lock.
        (
            uint256 oldLoanId,
            uint256 taggedOfferId,
            address newLender,
            uint256 newLenderPk
        ) = _taggedRefinanceRequest("fundParityLender");
        uint256 snap = vm.snapshotState();

        uint256[3] memory on_ = _acceptAndMeasure(
            true, oldLoanId, taggedOfferId, newLender, newLenderPk
        );
        vm.revertToState(snap);
        uint256[3] memory off_ = _acceptAndMeasure(
            false, oldLoanId, taggedOfferId, newLender, newLenderPk
        );

        assertGt(on_[0], 0, "exiting lender is owed a payoff");
        assertEq(off_[0], on_[0], "old lender claim identical either way");
        assertEq(off_[1], on_[1], "holder wallet payoff identical either way");
        assertEq(off_[2], on_[2], "collateral lock identical either way");
    }

    /// @return m [old-lender claim amount, holder wallet spend (principal
    ///           asset), holder collateral encumbered after]
    function _acceptAndMeasure(
        bool switchOn,
        uint256 oldLoanId,
        uint256 taggedOfferId,
        address newLender,
        uint256 newLenderPk
    ) internal returns (uint256[3] memory m) {
        _admin().setAutoRefinanceEnabled(switchOn);
        uint256 walletBefore = ERC20(mockERC20).balanceOf(borrower);
        _signAndAcceptOffer(newLender, newLenderPk, taggedOfferId);
        (, m[0], ) = ClaimViewFacet(address(diamond))
            .getClaimableAmount(oldLoanId, true);
        uint256 walletAfter = ERC20(mockERC20).balanceOf(borrower);
        m[1] = walletBefore > walletAfter ? walletBefore - walletAfter : 0;
        m[2] = MetricsFacet(address(diamond))
            .getEncumbered(borrower, mockCollateralERC20, 0);
    }

    function test_2349_atomicEntries_stateTheirRoute() public {
        // The two atomic entries differ ONLY in the route they state. Driven
        // as the Diamond (their sole permitted caller) with the switch off:
        // the matcher entry stops at the switch, the lender-accept entry
        // clears it and stops at the next check.
        (uint256 oldLoanId, uint256 taggedOfferId, , ) =
            _taggedRefinanceRequest("atomicRouteLender");
        _admin().setAutoRefinanceEnabled(false);

        vm.prank(address(diamond));
        vm.expectRevert(RefinanceFacet.AutoRefinanceDisabled.selector);
        RefinanceFacet(address(diamond))
            .refinanceLoanFromMatch(oldLoanId, taggedOfferId);

        vm.prank(address(diamond));
        vm.expectRevert(RefinanceFacet.OfferNotAccepted.selector);
        RefinanceFacet(address(diamond))
            .refinanceLoanFromAccept(oldLoanId, taggedOfferId);
    }

    function test_2349_frozenHolder_blockedOnLenderAcceptRoute() public {
        // The lender-accept route does not stop at the switch, so the
        // fail-closed frozen-holder block is what keeps a registry-confirmed
        // sanctioned holder from receiving the old collateral during an oracle
        // outage — when every fail-open screen reads "clean". Pins S10 #1006
        // on that ungated route, with the switch off. (#3042 retired the
        // other ungated route, the standalone completion.)
        (uint256 oldLoanId, uint256 taggedOfferId, , ) =
            _taggedRefinanceRequest("frozenHolderLender");
        _admin().setAutoRefinanceEnabled(false);

        MockSanctionsList oracle = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
        oracle.setFlagged(borrower, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(borrower);
        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(borrower),
            "holder confirmed-flagged"
        );
        oracle.setRevertFor(borrower, true); // outage for the holder only

        // Since the strict opening screen (#3929, PLT-065) a refinance is an
        // opening step, so an unreadable screen refuses it before the
        // frozen-holder block is reached. Either way the holder is refused.
        vm.prank(address(diamond));
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        RefinanceFacet(address(diamond))
            .refinanceLoanFromAccept(oldLoanId, taggedOfferId);
    }

    function test_2349_refinanceLoanFromMatch_rejectsExternalEOA() public {
        vm.prank(makeAddr("randoMatchCaller"));
        vm.expectRevert(RefinanceFacet.OnlyDiamondInternal.selector);
        RefinanceFacet(address(diamond)).refinanceLoanFromMatch(1, 1);
    }

    // ─── #407 Vault encumbrance sub-ledger — collateral lien ──────────

    function test_407_LoanInitCreatesCollateralLien() public {
        // Build an active loan via the existing fixture
        // (ERC20-principal + ERC20-collateral). Then assert the
        // collateral lien was created at loan-init with the right
        // shape, and that the borrower's `encumbered` aggregate
        // ticked up by the collateral amount.
        uint256 loanId = _buildActiveLoan();

        // Aggregate ticked up.
        uint256 enc = MetricsFacet(address(diamond))
            .getEncumbered(borrower, mockCollateralERC20, 0);
        assertEq(
            enc,
            LOAN_COLLATERAL,
            "encumbered aggregate must equal the loan's collateral amount"
        );

        // Per-loan lien row populated.
        LibVaipakam.Encumbrance memory lien =
            MetricsFacet(address(diamond)).getLoanCollateralLien(loanId);
        assertEq(lien.user, borrower, "lien.user = borrower");
        assertEq(lien.asset, mockCollateralERC20, "lien.asset = collateral");
        assertEq(lien.tokenId, 0, "lien.tokenId = 0 for ERC20");
        assertEq(lien.amount, LOAN_COLLATERAL, "lien.amount = collateral");
        assertFalse(lien.released, "fresh lien is not released");

        // Free-balance helper: a synthetic raw balance reports
        // `raw − encumbered` as available.
        uint256 free = MetricsFacet(address(diamond)).getFreeBalance(
            borrower,
            mockCollateralERC20,
            0,
            LOAN_COLLATERAL + 100 ether
        );
        assertEq(
            free,
            100 ether,
            "freeBalance = raw - sum(liens)"
        );
    }

    // ─── #2814 — the extension reserve ───────────────────────────────

    /// @notice #2814 — the extension's charge comes out of the holder's reserve
    ///         first, equals what the funding view said it would be, and the
    ///         draw is stated in the event.
    function test_2814_extension_drawsTheReserveFirst_atTheViewsCharge() public {
        uint256 loanId = _setupExtendableLoan();
        (address asset, uint256 reserved, uint256 otherFree, uint256 planned,, uint256 quoted) =
            _s().getExtendFunding(loanId, borrower);
        assertEq(asset, mockERC20, "the principal asset");
        assertEq(reserved, EXTEND_RESERVE, "the deposit is reserved");
        assertEq(otherFree, 0, "the reserve is not free balance");
        // #3649 — the quote includes the largest added initiation fee the
        // caps admit; the interest charge is the rest.
        uint256 chargeNow = quoted - _extensionFeeBound(loanId);
        assertGt(chargeNow, 0, "interest is owed");
        // What this step charges is its own fee, not the most the caps admit.
        (, uint256 fee_) = _chargeOf(loanId);
        assertEq(planned, chargeNow + fee_, "the charge of the planned extension");
        assertLt(planned, quoted, "below the most the caps admit");
        vm.expectEmit(true, true, false, true, address(diamond));
        emit AutoExtendChargeFacet.ExtendChargeDrawn(
            loanId, borrower, mockERC20, chargeNow, 0, EXTEND_RESERVE - chargeNow
        );
        // #3649 — the added term's initiation fee is drawn next, from what is
        // left of the reserve.
        (, uint256 fee, , ) = FeeLevelsFacet(address(diamond)).quoteExtensionFee(loanId, block.timestamp + 30 days);
        assertGt(fee, 0, "the extension adds term");
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        uint256 left = _rsv(_bOf(loanId), borrower);
        assertEq(left, EXTEND_RESERVE - chargeNow - fee, "the charge and the fee left the reserve");
    }

    /// @notice #2814 — a reserve short of the charge, with nothing else free,
    ///         refuses the extension rather than paying out of other balance.
    function test_2814_extension_refusedWhenTheReserveFallsShort() public {
        uint256 loanId = _buildActiveLoan();
        // #3205 part 2 — the delivered principal sits in the borrower's vault
        // as free money, which an extension charge may draw on; the borrower
        // withdraws it, as the app does, so the 1-wei reserve is all there is.
        LibTestPayout.withdrawAllFree(address(diamond), borrower);
        uint64 farExpiry = uint64(block.timestamp + 400 days);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, farExpiry);
        _fundReserve(loanId, borrower, 1);
        _warpToExtendWindow(loanId);
        _assertUnderfunded(loanId, 1);
        (, uint256 reserved,,,,) = _s().getExtendFunding(loanId, borrower);
        assertEq(reserved, 1, "a refused extension takes nothing");
    }

    /// @dev The preview and the run name the same shortfall, and what they
    ///      call available is what the funding view states.
    function _assertUnderfunded(uint256 loanId, uint256 available) private {
        (, uint256 reserved, uint256 otherFree,,,) = _s().getExtendFunding(loanId, borrower);
        assertEq(reserved + otherFree, available, "view");
        (, , bytes memory refusal) = _f().previewExtension(loanId, borrower);
        (uint256 interest, uint256 fee) = _chargeOf(loanId);
        assertEq(
            refusal,
            abi.encodeWithSelector(AutoExtendChargeFacet.ExtensionUnderfunded.selector, interest + fee, available),
            "preview"
        );
        vm.prank(borrower);
        vm.expectRevert(refusal);
        _f().extendLoanInPlace(loanId);
    }

    /// @dev What an extension by 30 days charges now: interest, added fee.
    function _chargeOf(uint256 loanId) private view returns (uint256 interest, uint256 fee) {
        (,,,,, uint256 quoted) = _s().getExtendFunding(loanId, borrower);
        interest = quoted - _extensionFeeBound(loanId);
        (, fee, , ) = FeeLevelsFacet(address(diamond)).quoteExtensionFee(loanId, block.timestamp + 30 days);
    }

    /// @notice Balance in the holder's vault that the holder may not withdraw
    ///         pays for no extension: the view leaves it out, and the preview
    ///         and the run refuse alike. Once it is the holder's to withdraw,
    ///         all three agree again.
    function test_extension_onlyWhatTheHolderMayWithdrawPays() public {
        uint256 loanId = _buildActiveLoan();
        LibTestPayout.withdrawAllFree(address(diamond), borrower);
        uint64 farExpiry = uint64(block.timestamp + 400 days);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, type(uint256).max);
        vm.prank(lender);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, farExpiry);
        _warpToExtendWindow(loanId);
        // In the vault and tracked, but not in the holder's own figure.
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        ERC20Mock(mockERC20).mint(vault, 50 ether);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrower, mockERC20, ERC20(mockERC20).balanceOf(vault)
        );
        _assertUnderfunded(loanId, 0);

        ERC20Mock(mockERC20).mint(borrower, 50 ether);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), 50 ether);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 50 ether);
        vm.stopPrank();
        (, , uint256 otherFree, , , ) = _s().getExtendFunding(loanId, borrower);
        assertEq(otherFree, 50 ether);
        (, , bytes memory refusal) = _f().previewExtension(loanId, borrower);
        assertEq(refusal, "");
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice An extension opens a new term, so none starts while either
    ///         side's account is locked, whoever runs it and even where the
    ///         reserve covers the whole charge. Raising a limit under the
    ///         lock is refused; lowering it and switching off stay open.
    function test_lockedSide_noExtension_andNoRaisedLimit() public {
        uint256 loanId = _setupExtendableLoan();
        uint256 open = vm.snapshotState();
        for (uint256 side; side < 2; ++side) {
            vm.prank(side == 0 ? borrower : lender);
            LibTestPositionNFT.core(address(diamond)).lock();
            address[3] memory callers = [borrower, lender, address(this)];
            for (uint256 i; i < 3; ++i) {
                vm.prank(callers[i]);
                vm.expectRevert(AutoLifecycleFacet.BothSideAutoExtendRequired.selector);
                _f().extendLoanInPlace(loanId);
            }
            if (side == 0) vm.revertToState(open);
        }
        vm.revertToState(open);

        // The borrower's limits under the borrower's lock. The last date is
        // earlier than the one that stands: a later one is a raise by itself.
        uint64 farExpiry = uint64(block.timestamp + 300 days);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1001, farExpiry, type(uint256).max);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 900, farExpiry, type(uint256).max);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, false, 0, 0, 0, 0);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower));
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 900, farExpiry, type(uint256).max);

        // Unlocked, with limits set again, it runs.
        vm.revertToState(open);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @notice #2814 — the charge at the end of the window is the most an
    ///         extension of this term can cost, and an extension at that
    ///         moment charges exactly it.
    function test_2814_chargeAtGraceEnd_isWhatAnExtensionThenCharges() public {
        uint256 loanId = _setupExtendableLoan();
        (, , , , uint256 chargeAtEnd, uint256 chargeNow) = _s().getExtendFunding(loanId, borrower);
        assertGt(chargeAtEnd, chargeNow, "later costs more (interest and late fee)");
        uint256 bound = _extensionFeeBound(loanId);
        (, uint64 closesAt, ) = _f().getAutoExtendWindow(loanId);
        vm.warp(closesAt);
        (, , , , , uint256 chargeThen) = _s().getExtendFunding(loanId, borrower);
        assertEq(chargeThen, chargeAtEnd, "the view's ceiling is the charge at the grace end");
        chargeAtEnd -= bound;
        vm.expectEmit(true, true, false, true, address(diamond));
        emit AutoExtendChargeFacet.ExtendChargeDrawn(
            loanId, borrower, mockERC20, chargeAtEnd, 0, EXTEND_RESERVE - chargeAtEnd
        );
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
    }

    /// @dev #3649 — the largest added initiation fee the caps admit: the fee
    ///      at the latest end both sides allow, within the borrower's fee cap.
    function _extensionFeeBound(uint256 loanId) internal view returns (uint256) {
        LibVaipakam.AutoExtendCaps memory b = _s().getAutoExtendBorrowerCaps(loanId);
        LibVaipakam.AutoExtendCaps memory l = _s().getAutoExtendLenderCaps(loanId);
        uint256 end = l.maxNewExpiry < b.maxNewExpiry ? l.maxNewExpiry : b.maxNewExpiry;
        (, uint256 fee, , ) = FeeLevelsFacet(address(diamond)).quoteExtensionFee(loanId, end);
        return fee < b.maxExtensionFee ? fee : b.maxExtensionFee;
    }

    /// @notice #3649 — the funding quote includes the largest added fee the
    ///         caps admit, and never more than the borrower's fee cap.
    function test_3649_fundingQuote_includesTheAddedFeeWithinTheCap() public {
        uint256 loanId = _setupExtendableLoan();
        uint256 bound = _extensionFeeBound(loanId);
        assertGt(bound, 0, "the caps admit added term");
        (, , , , , uint256 withFee) = _s().getExtendFunding(loanId, borrower);
        LibVaipakam.AutoExtendCaps memory b = _s().getAutoExtendBorrowerCaps(loanId);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, b.minRateBps, b.maxRateBps, b.maxNewExpiry, 1);
        (, , , , , uint256 capped) = _s().getExtendFunding(loanId, borrower);
        assertEq(withFee - capped, bound - 1, "the bound is held to the borrower's fee cap");
    }

    /// @notice #3344 — a protected holder may spend only its Ready balance on
    ///         an extension, so the funding view counts no more of its free
    ///         balance than that: free funds outside Ready do not read as
    ///         extension cover the execution would then refuse.
    function test_3344_fundingQuote_countsOnlyReadyForAProtectedHolder() public {
        uint256 loanId = _buildActiveLoan();
        ERC20Mock(mockERC20).mint(borrower, 5 ether);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), 5 ether);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), mockERC20, 0, 5 ether);
        vm.stopPrank();
        (, , uint256 freeBefore, , , ) = _s().getExtendFunding(loanId, borrower);
        assertGe(freeBefore, 5 ether, "fixture: free balance counts while unprotected");

        LibTestProtection.enable(address(diamond), borrower, 2 days);
        (, , uint256 freeAfter, , , ) = _s().getExtendFunding(loanId, borrower);
        assertEq(freeAfter, 0, "no Ready balance, so nothing beyond the reserve can fund it");
    }

    /// @notice #2814 — unused reserve goes back to the depositor's wallet, and
    ///         no more than is reserved.
    function test_2814_withdraw_returnsUnusedReserveToTheWallet() public {
        uint256 loanId = _buildActiveLoan();
        uint256 b = _fundReserve(loanId, borrower, 3 ether);
        uint256 walletBefore = _freeOf(borrower);
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LoanReserveInsufficient.selector, b, borrower, uint8(0), 4 ether, 3 ether
            )
        );
        _si().withdrawBorrowingReserve(borrower, b, 0, 4 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit StandingInstructionFacet.BorrowingReserveWithdrawn(b, borrower, 0, mockERC20, 3 ether, 0);
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, b, 0, 3 ether);
        assertEq(_freeOf(borrower), walletBefore + 3 ether, "free in the depositor's vault");
        (, uint256 reserved,,,,) = _s().getExtendFunding(loanId, borrower);
        assertEq(reserved, 0, "nothing left reserved");
    }

    /// @notice Only the depositor's account manager (its own wallet, or its
    ///         controller after a protected-account replacement) can take a
    ///         reserve out.
    function test_2814_withdraw_refusesAnyoneButTheManager() public {
        uint256 loanId = _buildActiveLoan();
        uint256 b = _fundReserve(loanId, borrower, 3 ether);
        address stranger = makeAddr("reserveStranger");
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, borrower, stranger)
        );
        _si().withdrawBorrowingReserve(borrower, b, 0, 3 ether);
    }

    /// @notice #2814 — a repayment leaves the reserve alone, and the depositor
    ///         withdraws it after the loan has closed.
    function test_2814_reserve_survivesRepayment_andIsWithdrawnAfter() public {
        uint256 loanId = _buildActiveLoan();
        uint256 b = _fundReserve(loanId, borrower, 2 ether);
        vm.warp(vm.getBlockTimestamp() + 5 days);
        ERC20Mock(mockERC20).mint(borrower, LOAN_PRINCIPAL);
        vm.startPrank(borrower);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        (, , , uint256 chargeNow, , uint256 mostNow) = _s().getExtendFunding(loanId, borrower);
        assertEq(_rsv(b, borrower), 2 ether, "the repayment took none of it");
        assertEq(chargeNow + mostNow, 0, "a closed loan cannot be extended");
        uint256 walletBefore = _freeOf(borrower);
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, b, 0, 2 ether);
        assertEq(_freeOf(borrower), walletBefore + 2 ether, "released after the close");
    }

    /// @notice #2814 — only the current borrower-position holder funds, and
    ///         only a non-zero amount. #3175 — the auto-extend switch does not
    ///         stop funding: the reserve also pays the borrower's own direct
    ///         extension, which the switch leaves open.
    function test_2814_fund_refusals() public {
        uint256 loanId = _buildActiveLoan();
        ERC20Mock(mockERC20).mint(lender, 1 ether);
        vm.startPrank(lender);
        ERC20(mockERC20).approve(address(diamond), 1 ether);
        vm.expectPartialRevert(LibBorrowing.BorrowingNotOwner.selector);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 0, 1 ether);
        vm.stopPrank();
        vm.prank(borrower);
        vm.expectRevert(StandingInstructionFacet.LoanReserveZeroAmount.selector);
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 0, 0);
        _admin().setAutoExtendEnabled(false);
        uint256 b = _fundReserve(loanId, borrower, 1 ether);
        assertEq(_rsv(b, borrower), 1 ether, "funded with the switch off");
    }

    /// @notice #2814 — an extension draws only the CURRENT holder's reserve: a
    ///         reserve left by a holder who transferred the position pays
    ///         nothing, and stays theirs to withdraw.
    function test_2814_reserve_staysWithTheDepositorAfterATransfer() public {
        uint256 loanId = _buildActiveLoan();
        uint256 b = _fundReserve(loanId, borrower, 2 ether);
        address newHolder = makeAddr("newBorrowerHolder");
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        LibTestPositionNFT.waitOutCooldown(address(diamond), l.borrowerTokenId);
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).transferFrom(borrower, newHolder, l.borrowerTokenId);
        (, uint256 forNew, , , , ) = _s().getExtendFunding(loanId, newHolder);
        assertEq(forNew, 0, "the new holder has no reserve");
        vm.prank(newHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LoanReserveInsufficient.selector, b, newHolder, uint8(0), 1, 0
            )
        );
        _si().withdrawBorrowingReserve(newHolder, b, 0, 1);
        vm.prank(borrower);
        _si().withdrawBorrowingReserve(borrower, b, 0, 2 ether);
    }

    /// @notice #2814 Codex r1 — a rental loan's principal is the NFT contract,
    ///         so the view must not read an ERC-20 balance of it: it answers
    ///         with zeros, and funding refuses the loan by name.
    function test_2814_view_answersForARentalLoan() public {
        uint256 loanId = _buildActiveLoan();
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        l.assetType = LibVaipakam.AssetType.ERC1155;
        l.principalAsset = address(new ERC1155Mock());
        TestMutatorFacet(address(diamond)).setLoan(loanId, l);
        (address asset, uint256 reserved, uint256 otherFree, uint256 chargeNow, uint256 chargeEnd, uint256 most) =
            _s().getExtendFunding(loanId, borrower);
        assertEq(asset, l.principalAsset, "the asset is still stated");
        assertEq(reserved + otherFree + chargeNow + chargeEnd + most, 0, "nothing to fund or charge");
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(LibBorrowing.BorrowingLoanNotEligible.selector, loanId)
        );
        LibTestOfferPost.fundBorrowingReserve(address(diamond), 0, loanId, 0, 1 ether);
    }

    // ─── #3649 — an extension pays the initiation fee for the added term ──

    function _fees() internal view returns (FeeLevelsFacet) {
        return FeeLevelsFacet(address(diamond));
    }

    function _paidDays(uint256 loanId) internal view returns (uint256) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).lifPaidDays;
    }

    /// @notice A 30-day loan extended by its 30-day term after continuing at its window pays the fee at
    ///         the new total term less the fee already paid, out of the
    ///         holder's reserve, and records the new term paid for.
    function test_3649_ExtensionChargesTheAddedTerm() public {
        uint256 loanId = _setupExtendableLoan();
        assertEq(_paidDays(loanId), 30, "origination pays for its own term");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).lifTermOrigin, block.timestamp - 27 days);

        uint256 newEnd = block.timestamp + 30 days;
        (uint256 gross, uint256 fee, uint256 paid, uint256 newPaid) = _fees().quoteExtensionFee(loanId, newEnd);
        assertEq(paid, 30);
        assertEq(newPaid, 57, "27 days used plus 30 new");
        (uint256 at57,,) = _fees().quoteLoanInitiationFee(LOAN_PRINCIPAL, 57);
        (uint256 at30,,) = _fees().quoteLoanInitiationFee(LOAN_PRINCIPAL, 30);
        assertEq(gross, at57 - at30, "the difference of the two fees");
        assertEq(fee, gross, "no discount without consent");
        assertGt(fee, 0);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit AutoExtendChargeFacet.ExtensionFeeCharged(loanId, borrower, mockERC20, fee, 30, 57);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(_paidDays(loanId), 57);
    }

    /// @notice Above the borrower's limit the extension is refused and
    ///         nothing changes; at the exact fee it goes through.
    function test_3649_ExtensionFeeAboveTheBorrowerLimitIsRefused() public {
        uint256 loanId = _setupExtendableLoan();
        (, uint256 fee,,) = _fees().quoteExtensionFee(loanId, block.timestamp + 30 days);
        uint64 farExpiry = uint64(block.timestamp + 400 days);
        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, fee - 1);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(AutoExtendChargeFacet.ExtensionFeeAboveCap.selector, fee, fee - 1));
        _f().extendLoanInPlace(loanId);
        assertEq(_paidDays(loanId), 30, "unchanged");

        vm.prank(borrower);
        _s().setAutoExtendBorrowerCaps(0, loanId, true, 0, 1000, farExpiry, fee);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(_paidDays(loanId), 57);
    }

    /// @notice Two extensions together pay what one loan of the same total
    ///         term pays: the fee depends only on the total term.
    function test_3649_ExtensionsSumToOneLoanOfTheTotalTerm() public {
        uint256 loanId = _setupExtendableLoan();
        (, uint256 fee1,,) = _fees().quoteExtensionFee(loanId, block.timestamp + 30 days);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        _warpToExtendWindow(loanId);
        (, uint256 fee2,, uint256 total) = _fees().quoteExtensionFee(loanId, vm.getBlockTimestamp() + 30 days);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(_paidDays(loanId), total);
        (uint256 atTotal,,) = _fees().quoteLoanInitiationFee(LOAN_PRINCIPAL, total);
        (uint256 at30,,) = _fees().quoteLoanInitiationFee(LOAN_PRINCIPAL, 30);
        assertEq(fee1 + fee2, atTotal - at30, "telescopes to the single-loan fee");
        assertEq(total, 84, "27 + 27 days used, plus 30 new");
    }

    /// @notice An extension that does not take the total term past the term
    ///         already paid for charges nothing.
    function test_3649_NoFeeWhenTheTotalTermDoesNotGrow() public {
        uint256 loanId = _setupExtendableLoan();
        // 27 days used; ending 3 days on keeps the total at 30.
        (uint256 gross, uint256 fee, uint256 paid, uint256 newPaid) =
            _fees().quoteExtensionFee(loanId, block.timestamp + 3 days);
        assertEq(gross, 0);
        assertEq(fee, 0);
        assertEq(paid, newPaid);
    }

    /// @dev Payout rule (2026-11-19): a released reserve is free balance in
    ///      the depositor's own vault.
    function _freeOf(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, mockERC20, 0);
    }

    // ─── A longer term's interest is held for the lender position ───
    //
    // The lender share goes into the stored lender's vault, held for the
    // position until its holder collects it, as every other open-loan lender
    // payment is. No vault is created for the holder.

    function _moveLenderToken(uint256 loanId, address to) internal {
        uint256 tokenId = LoanFacet(address(diamond)).getLoanDetails(loanId).lenderTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), tokenId);
        vm.prank(lender);
        LibTestPositionNFT.core(address(diamond)).transferFrom(lender, to, tokenId);
    }

    /// @notice A lender token moved to a vault-less address that is then
    ///         flagged: the extension is refused and creates no vault.
    function test_extend_flaggedVaultlessLenderHolder_refusedNoVault() public {
        uint256 loanId = _setupExtendableLoan();
        address holder = makeAddr("flaggedNewLenderHolder");
        _moveLenderToken(loanId, holder);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(holder, true);

        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, holder));
        _f().extendLoanInPlace(loanId);
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "no vault created");
    }

    /// @notice A lender token moved to a clean holder that set no caps of its
    ///         own: the previous holder's caps do not carry, so it is refused.
    function test_extend_newLenderHolderWithoutOwnCaps_refused() public {
        uint256 loanId = _setupExtendableLoan();
        address holder = makeAddr("capslessNewLenderHolder");
        _moveLenderToken(loanId, holder);

        vm.prank(borrower);
        vm.expectRevert(AutoLifecycleFacet.BothSideAutoExtendRequired.selector);
        _f().extendLoanInPlace(loanId);
        assertEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "no vault created");
    }

    /// @notice The new holder's own caps make their vault, never the extension.
    ///         The term is extended and the lender share waits in the stored
    ///         lender's vault until they collect it.
    function test_extend_newLenderHolderSetsCaps_heldForThePosition() public {
        uint256 loanId = _setupExtendableLoan();
        address holder = makeAddr("consentingNewLenderHolder");
        _moveLenderToken(loanId, holder);
        vm.prank(holder);
        _s().setAutoExtendLenderCaps(loanId, true, 0, 1000, uint64(block.timestamp + 400 days));
        assertNotEq(VaultFactoryFacet(address(diamond)).getUserVaultAddress(holder), address(0), "their own step");
        uint256 lenderFree = _freeOf(lender);

        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 30, "extended");
        (, uint256 held,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertGt(held, 0, "the lender share is held for the position");
        assertEq(_freeOf(lender), lenderFree, "never the stored lender's to spend");

        vm.prank(holder);
        ClaimFacet(address(diamond)).claimHeldForLender(loanId);
        (, uint256 left,,) = ClaimViewFacet(address(diamond)).getHeldForLender(loanId);
        assertEq(left, 0, "collected");
        assertEq(_freeOf(holder), held, "in the holder's own vault");
    }

    /// @notice An extension made under another schedule keeps the loan's own:
    ///         the new term's grace is looked up where the loan opened.
    function test_graceSchedule_extension_keepsTheLoansOwn() public {
        uint256 loanId = _setupExtendableLoan();
        LibTestGrace.set(address(diamond), owner, true);
        vm.prank(borrower);
        _f().extendLoanInPlace(loanId);
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(l.graceSchedule, 0);
        (,, uint256 due, uint256 end) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        assertEq(end, due + LibGraceSchedule.period(l.durationDays, 0));
    }
}
