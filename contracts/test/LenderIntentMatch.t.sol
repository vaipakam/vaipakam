// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {LegalFacet} from "../src/facets/LegalFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {LibCarried} from "../src/libraries/LibCarried.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibTerms} from "../src/libraries/LibTerms.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibIntentFill} from "../src/libraries/LibIntentFill.sol";
import {LenderIntentViewFacet} from "../src/facets/LenderIntentViewFacet.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {ServiceCapacityFacet} from "../src/facets/ServiceCapacityFacet.sol";
import {LibOfferMatchExecute} from "../src/libraries/LibOfferMatchExecute.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {RiskAccessFacet} from "../src/facets/RiskAccessFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibOfferBounds} from "../src/libraries/LibOfferBounds.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {MarketLedgerFacet} from "../src/facets/MarketLedgerFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibRiskAccess} from "../src/libraries/LibRiskAccess.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {LibOfferAdmission} from "../src/libraries/LibOfferAdmission.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTiming} from "../src/libraries/LibTiming.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {LibIntegrator} from "../src/libraries/LibIntegrator.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibTestSlotFill} from "./helpers/LibTestSlotFill.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  LenderIntentMatchTest
 * @notice #393 v1-b — the `OfferMatchIntentFacet.matchIntent` fill path. A solver
 *         fills a lender's STANDING INTENT against an on-chain borrower
 *         counterparty: the materialized lender slice (creator = lender, terms
 *         from the intent's bounds) routes through the same `executeMatch` as
 *         `matchOffers`, so the lender stays lender-of-record
 *         (`loan.lender == lender`). Exposure is tracked in the full-intent-
 *         keyed `lenderIntentLivePrincipal` and released at terminal close.
 *
 * @dev    Mirrors `SignedOfferMatcherTest`'s setup posture: $1/token 18-dec
 *         oracle, partialFillEnabled ON, plus the new `lenderIntentEnabled`
 *         flag. The LTV-safe shape lets the intent's maxInitLtvBps=50%
 *         (collateral = 2x principal) clear the HF gate.
 */
contract LenderIntentMatchTest is SetupTest {
    // `lender` is the inherited SetupTest actor (User1); reused as the
    // standing-intent owner / lender-of-record.
    address internal solver;

    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant MAX_EXPOSURE = 10_000 ether;
    uint256 internal constant MIN_RATE_BPS = 500;
    uint16 internal constant MAX_INIT_LTV_BPS = 5000; // 50% ⇒ reqColl = 2x
    uint32 internal constant MAX_DURATION = 30;
    uint256 internal constant MIN_FILL = 100 ether;
    event CapacitySpent(uint8 indexed role, address indexed actor, uint256 cost, uint256 balanceAfter);

    /// @dev #1219 (S-4) — the direct solver route charges ONE fill at the solver's own
    ///      capacity: with the curve set and no deposit, the solver's unseen bucket is
    ///      empty, so the first fill is refused by name; once the free rate has accrued
    ///      one action the fill goes through and the spend names the solver.
    function test_matchIntent_ChargesTheSolversCapacity() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(3 * PRINCIPAL);
        uint256 cp1 = _postBorrower(_newBorrower("b-cap-1"), PRINCIPAL, 2 * PRINCIPAL);
        uint256 cp2 = _postBorrower(_newBorrower("b-cap-2"), PRINCIPAL, 2 * PRINCIPAL);
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacitySpent(role, solver, 1e18, 0); // the solver's one free action
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp1, PRINCIPAL);
        assertGt(loanId, 0, "filled on the free action");
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ServiceCapacityExhausted.selector, role, solver, 1e18, 0));
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp2, PRINCIPAL);
        vm.warp(block.timestamp + 100);
        vm.prank(solver);
        assertGt(OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp2, PRINCIPAL), 0, "filled once the free rate accrued one action");
    }

    function setUp() public {
        setupHelper();
        solver = makeAddr("intentSolver");

        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();
        // The #393 v1-b kill-switch — enabled here so matchIntent is reachable
        // (the kill-switch case re-disables it in its own scope).
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        // Intent fills run the calm-price check: two hourly checkpoints.
        LibTestCalmPair.checkpoint(address(diamond), mockCollateralERC20, mockERC20);
    }

    // ─── Setup helpers ──────────────────────────────────────────────────────

    function _setIntent(uint256 maxExposure) internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20,
            mockCollateralERC20,
            0,
            maxExposure,
            MIN_RATE_BPS,
            MAX_INIT_LTV_BPS,
            MAX_DURATION,
            MIN_FILL,
            false, // requiresKeeperAuth
            0, // lendUntil — none
            false, // acceptsProRata
            true, LibVaipakam.IntentRateTerms(0, 0, false), // riskAndTermsConsent
            type(uint64).max
        );
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20); // #3443
    }

    /// @dev Provision a borrower actor (KYC + country + approvals + balances).
    function _newBorrower(string memory name) internal returns (address b) {
        b = makeAddr(name);
        ERC20Mock(mockERC20).mint(b, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(b, 1_000_000 ether);
        vm.prank(b);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(b, LibVaipakam.KYCTier.Tier2);
    }

    /// @dev Post an on-chain BORROWER offer: `principal` size, `coll` collateral
    ///      (2x to clear the 50% LTV cap), rate band [500,600], 30-day term.
    function _postBorrower(address creator, uint256 principal, uint256 coll)
        internal
        returns (uint256 offerId)
    {
        return _postBorrower(creator, principal, coll, address(0));
    }

    /// @dev #3682 — the same borrower offer, naming `integrator`.
    function _postBorrower(address creator, uint256 principal, uint256 coll, address integrator)
        internal
        returns (uint256 offerId)
    {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: integrator,
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: principal,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: coll,
                durationDays: MAX_DURATION,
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
                amountMax: principal,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: coll,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    function _livePrincipal() internal view returns (uint256) {
        return LenderIntentViewFacet(address(diamond)).getLenderIntentLivePrincipal(
            lender, mockERC20, mockCollateralERC20, 0
        );
    }

    /// @dev #393 v1-d — fund the lender's (already-active) intent with working
    ///      capital via the on-ramp: mint wallet balance, approve the Diamond
    ///      for exactly `amount` (exact-amount approval convention), then
    ///      `fundLenderIntent` (wallet → vault + intent-capital lien). The
    ///      intent MUST be set first (fund follows set). This replaces the old
    ///      `_fundActorVault` free-balance seeding — `matchIntent` now draws
    ///      strictly from the intent-capital lien, not raw free balance.
    function _fundIntent(uint256 amount) internal {
        ERC20Mock(mockERC20).mint(lender, amount);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), amount);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalanceRenewing(address(diamond), mockERC20, amount);
    }

    function _intentCapital() internal view returns (uint256) {
        return LendingBalanceFacet(address(diamond)).getLendingBalance(lender, mockERC20);
    }

    // ─── #3443 — the intent's terms must stand the minimum age ─────────────

    /// @dev An intent set (or re-set) in this block cannot be filled yet: the
    ///      preview names it and the live fill refuses it, and both clear once
    ///      the minimum age has passed.
    function test_matchIntent_refusedWhileIntentTermsFresh() public {
        uint256 cp = _postBorrower(_newBorrower("b-age"), PRINCIPAL, 2 * PRINCIPAL);
        uint256 setAt = vm.getBlockTimestamp();
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
        _fundIntent(PRINCIPAL);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "fresh intent previews refused");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.TermsTooFresh),
            "preview names the fresh terms"
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                LibTiming.IntentTermsTooFresh.selector,
                lender,
                setAt + LibTiming.DEFAULT_MIN_TERMS_AGE_SEC
            )
        );
        vm.prank(solver);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        vm.warp(setAt + LibTiming.DEFAULT_MIN_TERMS_AGE_SEC);
        r = _preview(solver, PRINCIPAL, cp);
        assertTrue(r.ok, "aged intent previews fillable");
        vm.recordLogs();
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertGt(loanId, 0, "aged intent fills");
        assertEq(LibTestSlotFill.statedFor(vm.getRecordedLogs(), loanId), 1, "one fill, one waiting time");
    }

    /// @notice PLT-128 — a setting made before a pause fills only an hour
    ///         after the pause ended. Money added inside the hour, by its
    ///         owner, is not a look at its terms and does not end the wait;
    ///         setting it again does.
    function test_matchIntent_waitsTheHourAfterAPause() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        AdminFacet(address(diamond)).pause();
        (, bool pauseRunning) = _slotReadyAt();
        assertTrue(pauseRunning, "the view says a pause runs");
        // The prices of the last two hours before the hour's end: one written
        // while the pause runs, one as it ends.
        address[] memory pair = new address[](2);
        (pair[0], pair[1]) = (mockCollateralERC20, mockERC20);
        uint256 endedAt = vm.getBlockTimestamp() + 1 days;
        vm.warp(endedAt - 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(pair);
        vm.warp(endedAt);
        AdminFacet(address(diamond)).unpause();
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(pair);
        uint256 readyAt = endedAt + LibTiming.PAUSE_WAIT;

        // Both posted after the pause, so only the setting waits.
        uint256 cp = _postBorrower(_newBorrower("b-hour"), PRINCIPAL, 2 * PRINCIPAL);
        _fundIntent(PRINCIPAL);
        vm.warp(readyAt - 1);
        uint256 shownReadyAt;
        (shownReadyAt, pauseRunning) = _slotReadyAt();
        assertFalse(pauseRunning);
        assertEq(shownReadyAt, readyAt, "the view names the end of the hour");
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.TermsTooFresh));
        vm.expectRevert(abi.encodeWithSelector(LibTiming.PauseEndedRecently.selector, readyAt));
        vm.prank(solver);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        vm.warp(readyAt);
        vm.prank(solver);
        assertGt(
            OfferMatchIntentFacet(address(diamond)).matchIntent(
                lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
            ),
            0,
            "fills from the end of the hour"
        );
    }

    /// @notice PLT-128 — a setting its owner made again after the pause waits
    ///         only the short age.
    function test_matchIntent_settingMadeAfterThePauseDoesNotWaitTheHour() public {
        _setIntent(MAX_EXPOSURE);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        AdminFacet(address(diamond)).unpause();
        vm.warp(vm.getBlockTimestamp() + 10 minutes);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL, false, 0, false, true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
        (uint256 readyAt,) = _slotReadyAt();
        assertEq(readyAt, vm.getBlockTimestamp() + LibTiming.DEFAULT_MIN_TERMS_AGE_SEC);
    }

    function _slotReadyAt() internal view returns (uint256 readyAt, bool pauseRunning) {
        return OfferBookFacet(address(diamond)).getSlotReadyAt(lender, mockERC20, mockCollateralERC20, 0);
    }

    // ─── 1. Happy path — fill + lender-of-record + exposure increment ───────

    function test_matchIntent_fillsAndAttributesToLender() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        assertGt(loanId, 0, "loan initiated");
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        // The depositing lender is lender-of-record — NOT a vault contract.
        assertEq(loan.lender, lender, "loan.lender == intent owner");
        assertEq(loan.borrower, b, "borrower == counterparty creator");
        assertEq(loan.matcher, solver, "matcher == solver");
        assertEq(loan.principal, PRINCIPAL, "principal == fill");
        // Exposure counter tracks the live principal.
        assertEq(_livePrincipal(), PRINCIPAL, "live principal == fill");
        // #393 v1-d — the fill drew its slice from the intent-capital lien:
        // funded PRINCIPAL, lent PRINCIPAL ⇒ 0 un-lent capital remains.
        assertEq(_intentCapital(), 0, "intent capital drawn down by the fill");
        // #625 WI-3 — pin the passive-lender protection: an intent-filled loan is
        // ALWAYS full-term + no-partial. The matchIntent guards reject a pro-rata
        // (`LenderIntentFullTermRequired`) or partial-enabled
        // (`LenderIntentPartialRepayNotAllowed`) borrower offer, and the loan
        // inherits the borrower offer's flags. Asserting on the resulting LOAN (not
        // just the guard reverts) locks the guarantee against a future regression in
        // either the guard or the inheritance copy.
        assertTrue(loan.useFullTermInterest, "intent loan is full-term");
        assertFalse(loan.allowsPartialRepay, "intent loan disallows partial repay");
    }

    event IntegratorShareSettled(
        uint256 indexed loanId,
        address indexed integrator,
        address indexed asset,
        uint256 offerId,
        uint256 amount,
        bool delivered,
        LibIntegrator.Refusal refusal
    );

    /// @dev #3682 — an Auto-lend fill accepts the borrower's offer, so it
    ///      pays the integrator that offer names, and the settlement event
    ///      names the loan the fill opens.
    function test_matchIntent_integratorSettlementNamesTheLoan() public {
        address integ = makeAddr("integrator");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(makeAddr("integPayout"));
        IntegratorFacet(address(diamond)).setIntegrator(integ, makeAddr("integPayout"), 0, "Acme", new address[](0));
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b3682");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL, integ);

        (uint256 created,) = MetricsFacet(address(diamond)).getGlobalCounts();
        vm.recordLogs();
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertEq(loanId, created + 1, "the fill opened the next loan");
        _assertSettledFor(vm.getRecordedLogs(), loanId, integ);
    }

    function _assertSettledFor(Vm.Log[] memory logs, uint256 loanId, address integ) internal view {
        bytes32 topic = IntegratorShareSettled.selector;
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics[0] != topic) continue;
            ++seen;
            assertEq(uint256(logs[i].topics[1]), loanId, "the settlement names the loan opened");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), integ);
            (, , bool delivered,) = abi.decode(logs[i].data, (uint256, uint256, bool, LibIntegrator.Refusal));
            assertTrue(delivered, "the share was delivered");
        }
        assertEq(seen, 1, "one settlement");
    }

    /// @dev #625 WI-2a / #3811 — a fill that depletes the lending balance re-syncs
    ///      the keeper feed, so `getFundedBalances` stops advertising it (the keeper
    ///      can't fill from an empty balance). Pins the fill's sync site.
    function test_matchIntent_depletionDelistsFromDiscoveryFeed() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        (, uint256 listedBefore) =
            LenderIntentViewFacet(address(diamond)).getFundedBalances(0, 10);
        assertEq(listedBefore, 1, "funded balance is listed in the feed");

        address b = _newBorrower("bdep");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        assertEq(_intentCapital(), 0, "fill depleted the funded capital");
        (, uint256 listedAfter) =
            LenderIntentViewFacet(address(diamond)).getFundedBalances(0, 10);
        assertEq(listedAfter, 0, "depleted balance de-listed (fill re-sync)");
    }

    // ─── 2. Exposure cap across simultaneous fills ──────────────────────────

    function test_matchIntent_exposureCap_enforced() public {
        // Cap at 1.5x PRINCIPAL: one PRINCIPAL fill fits; a second would exceed.
        _setIntent(3 * PRINCIPAL / 2);
        _fundIntent(3 * PRINCIPAL);
        address b1 = _newBorrower("b1");
        address b2 = _newBorrower("b2");
        uint256 cp1 = _postBorrower(b1, PRINCIPAL, 2 * PRINCIPAL);
        uint256 cp2 = _postBorrower(b2, PRINCIPAL, 2 * PRINCIPAL);

        vm.prank(solver);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp1, PRINCIPAL
        );
        assertEq(_livePrincipal(), PRINCIPAL, "first fill counted");

        // Second fill: live (1000) + 1000 > cap (1500) → revert.
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentExposureExceeded.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp2, PRINCIPAL
        );
    }

    // ─── 3. Bounds reverts ──────────────────────────────────────────────────

    function test_matchIntent_inactiveIntent_reverts() public {
        // No intent set — and with no active intent the lender cannot even
        // fund capital (`fundLenderIntent` reverts), so there's nothing to
        // seed; `matchIntent` rejects on the inactive-intent gate first.
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentInactive.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function test_matchIntent_belowMinFill_reverts() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentFillBelowMin.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, MIN_FILL / 2
        );
    }

    function test_matchIntent_durationTooLong_reverts() public {
        // Intent caps duration at 30; post a 60-day borrower offer.
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        vm.prank(b);
        uint256 cp = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: 60, // > intent.maxDurationDays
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentDurationTooLong.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function test_matchIntent_fullTermNotHonoured_reverts() public {
        // A counterparty offer that disables the full-term floor can't fill an
        // intent (the lender's committed-interest election would be bypassed).
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        vm.prank(b);
        uint256 cp = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DURATION,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: false, // ← disables the floor
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentFullTermRequired.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function test_matchIntent_partialRepayNotAllowed_reverts() public {
        // A partial-repay counterparty can't fill an intent (it would let the
        // borrower escape the committed-interest economics via pro-rata repays).
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        vm.prank(b);
        uint256 cp = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: true, // ← disallowed for intent fills
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentPartialRepayNotAllowed.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ─── 4. Kill-switch ─────────────────────────────────────────────────────

    function test_matchIntent_killSwitchOff_reverts() public {
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(false);
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        vm.expectRevert(
            abi.encodeWithSignature("FunctionDisabled(uint8)", uint8(4))
        );
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ─── 5. Lender-claim releases exposure ──────────────────────────────────

    function test_matchIntent_lenderClaim_releasesExposure() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertEq(_livePrincipal(), PRINCIPAL, "live after fill");

        // Borrower repays in full → the loan leaves the active set and its
        // principal is no longer outstanding, so the slot's live principal
        // (#3714: exactly the outstanding principal of its open loans) falls
        // at once. The reserved capital is unchanged: the repaid principal
        // waits in the lender's claim, not in the slot.
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(_livePrincipal(), 0, "nothing outstanding after the full repay");

        // Lender (holds the loan lender-position NFT) claims → the origin is
        // released; nothing more leaves live. In v1-d.1 the repaid proceeds are withdrawn to the lender's
        // WALLET via the Position-NFT claim (NOT re-liened into the intent —
        // that zero-gap re-credit is v1-d.2). The intent-capital lien stays at
        // 0 (drawn down by the fill, not refilled by the claim).
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_livePrincipal(), 0, "exposure released on lender claim");
        assertEq(_intentCapital(), 0, "intent capital not auto-refilled (v1-d.1)");
    }

    // ─── 6. Permissioned-solver gate (#393 v1-c) ────────────────────────────

    function _setIntentKeeperGated() internal {
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS,
            MAX_INIT_LTV_BPS, MAX_DURATION, MIN_FILL,
            true, // requiresKeeperAuth
            0, // lendUntil — none
            false, // acceptsProRata
            true, LibVaipakam.IntentRateTerms(0, 0, false), // riskAndTermsConsent
            type(uint64).max
        );
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20); // #3443
    }

    function test_matchIntent_keeperGated_unauthorizedSolver_reverts() public {
        _setIntentKeeperGated();
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        // The solver isn't authorized for KEEPER_ACTION_SIGNED_FILL → rejected.
        vm.prank(solver);
        vm.expectRevert(IVaipakamErrors.KeeperAccessRequired.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function test_matchIntent_keeperGated_authorizedSolver_succeeds() public {
        _setIntentKeeperGated();
        _fundIntent(PRINCIPAL);
        // The lender opts the solver in for SIGNED_FILL.
        vm.prank(lender);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).approveKeeper(
            solver, LibVaipakam.KEEPER_ACTION_SIGNED_FILL
        );
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertGt(loanId, 0, "authorized solver fills keeper-gated intent");
    }

    function test_matchIntent_keeperGated_lenderSelf_succeeds() public {
        // The lender can always fill their own keeper-gated intent.
        _setIntentKeeperGated();
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(lender);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertGt(loanId, 0, "lender fills own keeper-gated intent");
    }

    // ═══════════════════════════════════════════════════════════════════════
    // #625 WI-2b — previewIntent ⟺ matchIntent agreement
    //
    // Binding guarantee of `RiskAccessFacet.previewIntent`: for identical
    // inputs, `preview.ok == true` IFF `matchIntent` would succeed, and each
    // `IntentError` maps to the precise revert the live path raises. Because
    // `previewIntent` is a pure view it is read FIRST without disturbing the
    // state the subsequent `matchIntent` runs against, so each test pairs the
    // two on one fresh state (foundry resets state per test fn — no snapshot).
    // ═══════════════════════════════════════════════════════════════════════

    function _preview(address solver_, uint256 fill, uint256 boId)
        internal
        view
        returns (LibOfferMatch.IntentPreviewResult memory)
    {
        // The solver sends its own transaction, so it is also the route's initiator.
        return IntentPreviewFacet(address(diamond)).previewIntent(
            solver_, solver_, lender, mockERC20, mockCollateralERC20, 0, boId, fill
        );
    }

    /// @dev Flexible borrower-offer builder for the guard cases (duration,
    ///      full-term, partial-repay, under-collateral all vary). Mirrors
    ///      `_postBorrower` otherwise.
    function _postBorrowerCustom(
        address creator,
        uint256 principal,
        uint256 coll,
        uint32 duration,
        bool fullTerm,
        bool partialRepay
    ) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: principal,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: coll,
                durationDays: duration,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: mockERC20,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: partialRepay,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: principal,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: coll,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: fullTerm,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }

    // ── Happy path: preview Ok, figures mirror the loan, fill succeeds ──
    function test_previewIntent_happyPath_agreesAndReportsFigures() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertTrue(r.ok, "preview Ok on a fillable intent");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.Ok),
            "intentError Ok"
        );
        assertEq(
            uint8(r.matchError),
            uint8(LibOfferMatch.MatchError.Ok),
            "matchError Ok"
        );
        assertEq(r.riskBlock, 0, "no risk block (gate off)");
        assertEq(r.matchAmount, PRINCIPAL, "matchAmount == fill");
        assertEq(r.reqCollateral, 2 * PRINCIPAL, "reqCollateral == 2x (50% LTV cap)");
        assertEq(r.lendingBalance, PRINCIPAL, "lendingBalance == funded");
        assertEq(r.matchRateBps, 550, "midpoint of [500,600]");

        // matchIntent succeeds for the same inputs ⇒ agrees with preview Ok.
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertGt(loanId, 0, "fill succeeds - agrees with preview Ok");
    }

    /// #3744 — the holder of the borrower offer's token owns the borrower
    /// side, so with KYC enforcement on the preview refuses a holder below
    /// the tier, as the fill does, and clears once the holder's tier does.
    function test_previewIntent_holderBelowKycTier_agreesWithTheFill() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("bKycHolder");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        address h = makeAddr("kycHolder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(h); // a payment never makes it
        LibTestPositionNFT.move(address(diamond), OfferCancelFacet(address(diamond)).getOffer(cp).positionTokenId, h);
        AdminFacet(address(diamond)).setKYCEnforcement(true);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "preview refuses the holder's tier");
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.AcceptGateBlocked), "accept gate");
        vm.prank(solver);
        vm.expectRevert();
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL);

        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(h, LibVaipakam.KYCTier.Tier2);
        r = _preview(solver, PRINCIPAL, cp);
        assertTrue(r.ok, "preview clears with the holder's tier");
    }

    // ── sale-vehicle counterparty (#951 v2, D3) — non-matchable via intent too ──
    /// @dev A borrower offer linked as a lender-sale vehicle (`saleOfferToLoanId`)
    ///      is fillable ONLY through direct `acceptOffer`; `matchIntent` reverts
    ///      `SaleVehicleNotMatchable` (via the shared `executeMatch` guard).
    ///      `previewIntent` asks the same check and reports it.
    function test_previewIntent_saleVehicleTagged_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("bSale");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        // Tag the otherwise-matchable borrower offer as a sale vehicle.
        TestMutatorFacet(address(diamond)).setSaleOfferToLoanIdRaw(cp, 4242);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "preview !ok for a sale-vehicle counterparty");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.RequestNotMatchable),
            "the request is not a match candidate"
        );
        // matchIntent reverts SaleVehicleNotMatchable ⇒ agrees with the preview.
        vm.prank(solver);
        vm.expectRevert(LibOfferMatchExecute.SaleVehicleNotMatchable.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #1104 / PRC-611 — the collateral loses its tier after the offer ──
    //
    // The borrower offer is posted while the collateral has a tier; the tier is
    // then lost, so the pair has the lowest cap and the plain health floor and
    // the slice falls short. The preview builds the lender side with the fill's
    // own step, so it reports the very refusal `matchIntent` reverts with.
    function test_previewIntent_collateralLostItsTier_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("bNoBorrow");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        // Take the collateral's tier away AFTER the borrower offer is posted:
        // depth-tiered LTV on, and the collateral measured at tier 0.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20
            ),
            abi.encode(uint8(0))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockCollateralERC20, 0);
        // #2747 — the switch needs a non-WETH quote; the tier is mocked above.
        address[] memory quotes = new address[](1);
        quotes[0] = mockERC20;
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPaaAssets(quotes);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "preview !ok once the tier is lost");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.LenderSideRefused),
            "the lender side is refused"
        );
        assertGt(r.refusal.length, 0, "the refusal is named");
        // matchIntent refuses at slice materialization, for the same reason.
        vm.prank(solver);
        vm.expectRevert(r.refusal);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #1115 P2 — risk gate precedes the collateral floor ──
    //
    // When the #671 risk-access gate is ON and a slice fails BOTH the risk gate
    // (under-tiered lender) AND the collateral floor, the live
    // `matchIntent` reverts with the RISK reason: `_createOfferSetup` runs
    // `assertActorMayTransact` BEFORE `assertOfferBounds`. The preview must
    // therefore report the risk block first, not the floor — otherwise #1104's
    // floor guard would diverge from the live revert for this combined case.
    function test_previewIntent_noBorrowCollateral_riskGateTakesPrecedence()
        public
    {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("bCombined");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        // Classify both legs at tier 1 (BroadLiquid) so the default-tier
        // (BlueChipOnly) lender is under-tiered => risk block code 1, and turn
        // the gate ON. Done AFTER the borrower offer is posted so its own create
        // isn't gated.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockERC20
            ),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockERC20, 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20
            ),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockCollateralERC20, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        // Also fail the collateral floor, so BOTH failures coincide: a 10%
        // per-asset ceiling puts the 50%-LTV slice below its floor.
        TestMutatorFacet(address(diamond)).setLoanInitMaxLtvBpsRaw(
            mockCollateralERC20, 1000
        );

        // Preview reports the risk refusal first, not the floor: the step that
        // builds the lender side asks the standing before the bounds.
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "combined risk+floor failure is not ok");
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.LenderSideRefused));
        assertEq(bytes4(r.refusal), LibRiskAccess.RiskTierTooLow.selector, "the standing, not the floor");

        // Live matchIntent reverts with the risk error, not MinCollateralBelowFloor
        // => the preview's risk-first report agrees with the live revert reason.
        vm.prank(solver);
        vm.expectPartialRevert(LibRiskAccess.RiskTierTooLow.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #1115 r2 — a BORROWER risk block must NOT override the slice floor ──
    //
    // Only the slice CREATOR's (lender's) risk gate runs before the floor bound
    // in `_createOfferSetup`; the borrower-side `assertMatchAllowed` is reached
    // only after the slice materializes. So when the lender PASSES risk, the
    // borrower is under-tiered, AND the slice fails the floor, the live fill
    // reverts on the FLOOR first — the preview must report the floor, not the
    // borrower's risk block.
    function test_previewIntent_borrowerRiskDoesNotOverrideFloor() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("bBorrowerRisk");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockERC20
            ),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockERC20, 1);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20
            ),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockCollateralERC20, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        // Arm the LENDER to BroadLiquid so its risk gate PASSES; the borrower
        // stays default-tier (under-tiered). Fail the floor too, with a 10%
        // ceiling (#2696: an unset ceiling, 0, is no ceiling, so it no longer
        // fails the floor).
        vm.prank(lender);
        RiskAccessFacet(address(diamond)).setVaultRiskTier(1); // BroadLiquid
        TestMutatorFacet(address(diamond)).setLoanInitMaxLtvBpsRaw(
            mockCollateralERC20, 1000
        );

        // Lender passes risk; the borrower gate is NOT consulted for a
        // pre-materialization floor failure => preview reports the floor.
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "floor failure is not ok");
        assertEq(r.riskBlock, 0, "borrower risk block must NOT be reported");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.LenderSideRefused),
            "floor is the reason (borrower risk is post-floor live)"
        );

        // Live reverts on the floor, not the borrower risk.
        vm.prank(solver);
        vm.expectPartialRevert(LibOfferBounds.MinCollateralBelowFloor.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #1115 r4 — sale-vehicle intent preview gates the lender on the SLICE ──
    //
    // For a lender-sale vehicle, live `matchIntent` materializes the slice
    // (gating the lender at 883 against the SLICE assets) and then reverts
    // `SaleVehicleNotMatchable` in `executeMatch` BEFORE `assertMatchAllowed`
    // ever gates the sold-loan pair. So a lender that passes the slice pair but
    // would fail the (riskier) sold-loan pair must still see that refusal,
    // not a risk block.
    function test_previewIntent_saleVehicleGatesLenderOnSlicePairNotSoldLoan()
        public
    {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("bSaleGate");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        // Seed a SOLD LOAN whose collateral is a riskier asset than the intent's,
        // and tag the borrower offer as its sale vehicle.
        uint256 saleLoanId = 7777;
        LibVaipakam.Loan memory soldLoan;
        soldLoan.principalAsset = mockERC20;
        soldLoan.assetType = LibVaipakam.AssetType.ERC20;
        soldLoan.collateralAsset = mockIlliquidERC20; // riskier sold-loan leg
        soldLoan.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).setLoan(saleLoanId, soldLoan);
        TestMutatorFacet(address(diamond)).setSaleOfferToLoanIdRaw(cp, saleLoanId);

        // Slice legs blue-chip (tier 3, lender passes); sold-loan collateral
        // tier 1 (would block the default lender if the gate used the sold-loan
        // pair).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockERC20
            ),
            abi.encode(uint8(3))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockERC20, 3);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20
            ),
            abi.encode(uint8(3))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockCollateralERC20, 3);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockIlliquidERC20
            ),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockIlliquidERC20, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);

        // Lender passes its slice-pair gate => the request's refusal stands, NOT a
        // risk block (which live never reaches for a sale vehicle).
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "sale vehicle is not ok");
        assertEq(r.riskBlock, 0, "lender passes SLICE-pair gate => no risk block");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.RequestNotMatchable),
            "the request's own refusal stands"
        );

        vm.prank(solver);
        vm.expectRevert(LibOfferMatchExecute.SaleVehicleNotMatchable.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #1115 r3 — lender pre-match gate uses the SLICE pair, not borrower's ──
    //
    // `_createOfferSetup`'s slice-creator (lender) risk gate is against the
    // MATERIALIZED SLICE's own assets, not the borrower offer's pair. For a
    // malformed counterparty (collateral asset mismatch => AssetMismatch match
    // error) the borrower pair differs and can be riskier; gating the lender
    // against THAT would report a spurious risk block for a fill that live
    // rejects at the match core. Here the lender passes its OWN (slice) pair, so
    // the preview must report the match error — not a risk block.
    function test_previewIntent_matchErrorGatesLenderOnSlicePairNotBorrower()
        public
    {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        // Borrower offer with a MISMATCHED collateral asset (mockIlliquidERC20 vs
        // the intent's mockCollateralERC20) => the match core flags AssetMismatch.
        // Posted while the gate is off so its own create isn't gated.
        address b = _newBorrower("bMismatch");
        // Borrower offers escrow their collateral at create — fund the mismatched
        // (illiquid) collateral leg the intent's actor set doesn't cover.
        ERC20Mock(mockIlliquidERC20).mint(b, 1_000_000 ether);
        vm.prank(b);
        ERC20(mockIlliquidERC20).approve(address(diamond), type(uint256).max);
        vm.prank(b);
        uint256 cp = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: MIN_RATE_BPS,
                collateralAsset: mockIlliquidERC20, // ← mismatch vs intent collateral
                collateralAmount: 2 * PRINCIPAL,
                durationDays: MAX_DURATION,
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
                amountMax: PRINCIPAL,
                interestRateBpsMax: MIN_RATE_BPS + 100,
                collateralAmountMax: 2 * PRINCIPAL,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );

        // Tier 3 == blue-chip (lowest required risk level). The intent's OWN legs
        // are blue-chip so the default-tier lender passes the slice-pair gate; the
        // mismatched borrower collateral is tier 1 (would block the default lender
        // if the gate wrongly used the BORROWER pair).
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockERC20
            ),
            abi.encode(uint8(3))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockERC20, 3);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockCollateralERC20
            ),
            abi.encode(uint8(3))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockCollateralERC20, 3);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(
                OracleFacet.getEffectiveLiquidityTier.selector, mockIlliquidERC20
            ),
            abi.encode(uint8(1))
        );
        LibTestAccessLevel.mockForTier(address(diamond), mockIlliquidERC20, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);

        // Lender passes its slice-pair gate => the match error stands, NOT a risk
        // block (which would falsely quote a fixable risk-access issue).
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "mismatched counterparty is not ok");
        assertEq(r.riskBlock, 0, "lender passes the SLICE-pair gate => no risk block");
        assertEq(
            uint8(r.matchError),
            uint8(LibOfferMatch.MatchError.AssetMismatch),
            "match error preserved (live reverts at the match core)"
        );

        vm.prank(solver);
        vm.expectRevert(); // the fill reverts at the match core
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── below-min fill ──
    /// @dev #1219 review — the fill takes its capacity charge LAST and the preview reports it last:
    ///      an exhausted solver previews `CapacityExhausted` on an otherwise fillable intent and the
    ///      fill is refused by name; before the first fill the same preview is Ok (straddle).
    function test_previewIntent_capacityExhausted_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(2 * PRINCIPAL);
        uint256 cp1 = _postBorrower(_newBorrower("b-pv-1"), PRINCIPAL, 2 * PRINCIPAL);
        uint256 cp2 = _postBorrower(_newBorrower("b-pv-2"), PRINCIPAL, 2 * PRINCIPAL);
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        assertTrue(_preview(solver, PRINCIPAL, cp1).ok, "straddle: the one free action covers the first fill");
        vm.prank(solver);
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp1, PRINCIPAL);
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp2);
        assertFalse(r.ok, "an exhausted solver previews not-ok");
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.CapacityExhausted));
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ServiceCapacityExhausted.selector, role, solver, 1e18, 0));
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp2, PRINCIPAL);
    }

    /// @dev #3358 (Codex r2) — a borrower offer whose maker's price-move guard
    ///      refuses the fill (here: no hourly checkpoints, so calm cannot be
    ///      shown) previews `PriceGuardRefused`, and `matchIntent` reverts at
    ///      loan creation. With the guard cleared, both agree on a fill.
    function test_previewIntent_priceGuardRefused_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b-guard");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(b);
        OfferPriceGuardFacet(address(diamond)).setOfferPriceGuard(cp, 500);
        // The borrower's own guard is what refuses here: the lender's slot
        // check is off, and the newest hour has no checkpoint.
        vm.prank(lender);
        OfferPriceGuardFacet(address(diamond)).setIntentCalmCheck(mockERC20, mockCollateralERC20, 0, false);
        vm.warp(vm.getBlockTimestamp() + 1 hours);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "a refusing guard previews not-ok");
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.Ok), "intent guards passed");
        assertEq(uint8(r.matchError), uint8(LibOfferMatch.MatchError.PriceGuardRefused), "named by the guard");
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(OfferPriceGuardFacet.OfferPairNoCheckpoint.selector, cp));
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL);

        vm.prank(b);
        OfferPriceGuardFacet(address(diamond)).setOfferPriceGuard(cp, 0);
        assertTrue(_preview(solver, PRINCIPAL, cp).ok, "guard cleared: preview Ok");
        vm.prank(solver);
        uint256 loanId =
            OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL);
        assertGt(loanId, 0, "guard cleared: the fill goes through");
    }

    function test_previewIntent_belowMinFill_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        uint256 tiny = MIN_FILL - 1;

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, tiny, cp);
        assertFalse(r.ok, "preview !ok below min fill");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.BelowMinFill)
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentFillBelowMin.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, tiny
        );
    }

    // ── exposure cap (checked BEFORE funded-capital) ──
    /// @dev #3242 — the slice an intent fill materializes is a signed offer,
    ///      so it must clear the offer-book value floor; the preview reports
    ///      the refusal the fill would raise instead of `Ok`.
    function test_previewIntent_sliceBelowMinOfferValue_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        // Raise the floor above the whole fill's value (the setter's ceiling).
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(1e24);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "preview !ok below the offer floor");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.LenderSideRefused)
        );
        vm.prank(solver);
        vm.expectPartialRevert(LibOfferAdmission.OfferBelowMinimumValue.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    function test_previewIntent_exposureExceeded_agrees() public {
        _setIntent(500 ether); // maxExposure below the fill
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, 600 ether, 1200 ether);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, 600 ether, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.ExposureExceeded)
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentExposureExceeded.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, 600 ether
        );
    }

    // ── funded-capital shortfall (within exposure, above min) ──
    function test_previewIntent_capitalInsufficient_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(MIN_FILL); // fund only the dust floor
        address b = _newBorrower("b1");
        uint256 fill = 2 * MIN_FILL; // > capital, < exposure, >= min
        uint256 cp = _postBorrower(b, fill, 2 * fill);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, fill, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.CapitalInsufficient)
        );
        assertEq(r.lendingBalance, MIN_FILL, "reports the lending balance");
        vm.prank(solver);
        // `LendingBalanceInsufficient` carries args, so match the full encoded
        // error (selector-only `expectRevert(bytes4)` wants exactly 4 bytes).
        vm.expectRevert(
            abi.encodeWithSelector(
                LibEncumbrance.LendingBalanceInsufficient.selector,
                lender,
                mockERC20,
                fill,
                MIN_FILL
            )
        );
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, fill
        );
    }

    // ── borrower term exceeds the lender's max (WI-3 guard family) ──
    function test_previewIntent_durationTooLong_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrowerCustom(
            b, PRINCIPAL, 2 * PRINCIPAL, MAX_DURATION + 1, true, false
        );
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.DurationTooLong)
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentDurationTooLong.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── borrower disables full-term interest (WI-3 protective guard) ──
    function test_previewIntent_fullTermRequired_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrowerCustom(
            b, PRINCIPAL, 2 * PRINCIPAL, MAX_DURATION, false, false
        );
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.FullTermRequired)
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentFullTermRequired.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #2727 — a borrower offer with a lifecycle term the intent never
    //    offered (here a periodic-interest cadence) is not filled from it ──
    function test_previewIntent_lifecycleTermsMismatch_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrowerCustom(
            b, PRINCIPAL, 2 * PRINCIPAL, MAX_DURATION, true, false
        );
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(cp);
        o.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        TestMutatorFacet(address(diamond)).setOffer(cp, o);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.Ok));
        assertEq(
            uint8(r.matchError),
            uint8(LibOfferMatch.MatchError.LifecycleTermsMismatch)
        );
        vm.prank(solver);
        vm.expectRevert(LibOfferMatchExecute.LifecycleTermsMismatch.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── borrower opts into partial-repay (WI-3 protective guard) ──
    function test_previewIntent_partialRepayNotAllowed_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrowerCustom(
            b, PRINCIPAL, 2 * PRINCIPAL, MAX_DURATION, true, true
        );
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.PartialRepayNotAllowed)
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentPartialRepayNotAllowed.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── inactive intent ──
    function test_previewIntent_inactiveIntent_agrees() public {
        // No `_setIntent` ⇒ intent.active == false.
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.Inactive)
        );
        vm.prank(solver);
        vm.expectRevert(LibIntentFill.LenderIntentInactive.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── matcher kill-switch OFF (checked before the intent switch) ──
    function test_previewIntent_matcherDisabled_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(false);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.MatcherDisabled)
        );
        vm.prank(solver);
        vm.expectRevert(
            abi.encodeWithSelector(LibOfferMatchExecute.FunctionDisabled.selector, 3)
        );
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── intent kill-switch OFF (matcher stays on) ──
    function test_previewIntent_intentDisabled_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(false);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.IntentDisabled)
        );
        vm.prank(solver);
        vm.expectRevert(
            abi.encodeWithSelector(LibOfferMatchExecute.FunctionDisabled.selector, 4)
        );
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── keeper-gated intent, unauthorized solver (the isKeeperForPrincipal path) ──
    function test_previewIntent_keeperUnauthorized_agrees() public {
        _setIntentKeeperGated();
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);

        // Unauthorized solver ⇒ preview reports KeeperUnauthorized.
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok);
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.KeeperUnauthorized)
        );
        vm.prank(solver);
        vm.expectRevert(IVaipakamErrors.KeeperAccessRequired.selector);
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        // Once the lender opts the solver in, preview flips to Ok.
        vm.prank(lender);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(lender);
        ProfileFacet(address(diamond)).approveKeeper(
            solver, LibVaipakam.KEEPER_ACTION_SIGNED_FILL
        );
        LibOfferMatch.IntentPreviewResult memory r2 = _preview(solver, PRINCIPAL, cp);
        assertTrue(r2.ok, "authorized solver -> preview Ok");
        // The lender themselves is always authorized.
        LibOfferMatch.IntentPreviewResult memory rSelf = _preview(lender, PRINCIPAL, cp);
        assertTrue(rSelf.ok, "lender self-fill -> preview Ok");
    }

    // ── match-core failure: borrower under-collateralizes the fill ──
    function test_previewIntent_matchCoreCollateralShortfall_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        // 1.8x collateral: ABOVE the ~1.765x the system create-time admission
        // floor requires (#998 S15 — else the borrower offer would be rejected
        // at posting with MaxLendingAboveCeiling, before the match), but BELOW
        // the 2x the lender intent's stricter 50% init-LTV cap requires ⇒ the
        // offer posts, and the match core rejects on CollateralBelowRequired
        // (an intent-guard-clean pair). This exercises the match-core shortfall
        // path for an offer that clears system admission but fails a specific
        // lender's tighter LTV preference.
        uint256 cp = _postBorrowerCustom(
            b, PRINCIPAL, 1800 ether, MAX_DURATION, true, false
        );
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "preview !ok on a match-core shortfall");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.Ok),
            "intent guards all cleared"
        );
        assertEq(
            uint8(r.matchError),
            uint8(LibOfferMatch.MatchError.CollateralBelowRequired),
            "match core flags the collateral shortfall"
        );
        vm.prank(solver);
        vm.expectRevert(); // the fill reverts (match-core classifier)
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ── #747 Codex r1/r2: a paused leg fails at the slice-MATERIALIZATION stage
    //    (createSignedOfferVault calls requireAssetNotPaused before the match),
    //    so preview reports the same refusal of the lender side.
    function test_previewIntent_slicePausedAsset_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        // Pause the lending asset AFTER the intent/offer exist.
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "preview !ok when a leg is paused");
        assertEq(
            uint8(r.intentError),
            uint8(LibOfferMatch.IntentError.LenderSideRefused)
        );
        vm.prank(solver);
        vm.expectRevert(); // live fill reverts at createSignedOfferVault's pause guard
        OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
    }

    // ═══════════════════════════════════════════════════════════════════════
    // The preview runs the fill's own checks: what one refuses, the other does
    // ═══════════════════════════════════════════════════════════════════════

    /// @dev The preview refuses with `code`, the fill reverts, and where the
    ///      preview carries the step's own error the fill reverts with exactly
    ///      those bytes. Returns the fill's error.
    function _refusedAlike(uint256 cp, uint256 fill, LibOfferMatch.IntentError code, string memory why)
        internal
        returns (bytes memory err)
    {
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, fill, cp);
        assertFalse(r.ok, why);
        assertEq(uint8(r.intentError), uint8(code), why);
        vm.prank(solver);
        try OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, fill) {
            fail(string.concat("filled what the preview refused: ", why));
        } catch (bytes memory e) {
            err = e;
        }
        if (r.refusal.length != 0) assertEq(err, r.refusal, string.concat("the fill's own error: ", why));
    }

    function _readyPair(string memory name) internal returns (uint256 cp) {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        cp = _postBorrower(_newBorrower(name), PRINCIPAL, 2 * PRINCIPAL);
    }

    function _lock(address account) internal {
        vm.mockCallRevert(
            address(diamond),
            abi.encodeCall(ProtectedAccountFacet.requireCanOpenFor, (account)),
            abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, account)
        );
    }

    /// @notice A lender whose account is locked has no fillable slot, and the
    ///         preview says so with the account rule's error.
    function test_previewIntent_lockedLender_agrees() public {
        uint256 cp = _readyPair("bLockL");
        _lock(lender);
        bytes memory err =
            _refusedAlike(cp, PRINCIPAL, LibOfferMatch.IntentError.LenderCannotOpen, "locked lender");
        assertEq(err, abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, lender));
    }

    /// @notice A request whose owner's account is locked opens no loan.
    function test_previewIntent_lockedBorrower_agrees() public {
        uint256 cp = _readyPair("bLockB");
        address b = OfferCancelFacet(address(diamond)).getOffer(cp).creator;
        _lock(b);
        bytes memory err =
            _refusedAlike(cp, PRINCIPAL, LibOfferMatch.IntentError.BorrowerCannotOpen, "locked borrower");
        assertEq(err, abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, b));
    }

    /// @notice The holder of the request's token owns its side, so the
    ///         holder's locked account refuses the fill too.
    function test_previewIntent_lockedHolder_agrees() public {
        uint256 cp = _readyPair("bLockH");
        address h = makeAddr("lockedHolder");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(h); // the lock is kept in the vault
        LibTestPositionNFT.move(address(diamond), OfferCancelFacet(address(diamond)).getOffer(cp).positionTokenId, h);
        _lock(h);
        bytes memory err =
            _refusedAlike(cp, PRINCIPAL, LibOfferMatch.IntentError.BorrowerCannotOpen, "locked holder");
        assertEq(err, abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, h));
    }

    /// @notice VLT-034 — the borrower offer's token went to a wallet without a
    ///         vault: the principal has nowhere to go, the preview says so, and
    ///         the fill refuses by name until that wallet has one.
    function test_previewIntent_holderWithoutVault_agrees() public {
        uint256 cp = _readyPair("bNoVault");
        address h = makeAddr("holderWithoutVault");
        LibTestPositionNFT.move(address(diamond), OfferCancelFacet(address(diamond)).getOffer(cp).positionTokenId, h);
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "nowhere to pay the principal");
        assertEq(uint8(r.matchError), uint8(LibOfferMatch.MatchError.PayeeHasNoVault));
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.PayeeHasNoVault.selector, h));
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL);

        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(h);
        assertTrue(_preview(solver, PRINCIPAL, cp).ok, "open once it has a vault");
    }

    /// @notice Id zero names no stored request.
    function test_previewIntent_requestIdZero_agrees() public {
        _readyPair("bZero");
        bytes memory err = _refusedAlike(0, PRINCIPAL, LibOfferMatch.IntentError.RequestNotStored, "id zero");
        assertEq(err, abi.encodeWithSelector(LibCarried.StoredOfferIdZero.selector));
    }

    /// @notice An id nobody posted reads as an empty request; the slot's own
    ///         terms refuse it, on both sides alike.
    function test_previewIntent_requestIdUnknown_agrees() public {
        _readyPair("bUnknown");
        bytes memory err =
            _refusedAlike(9_999_999, PRINCIPAL, LibOfferMatch.IntentError.FullTermRequired, "unknown id");
        assertEq(err, abi.encodeWithSelector(LibIntentFill.LenderIntentFullTermRequired.selector));
    }

    /// @notice A wallet that is not current on the Terms opens nothing: the
    ///         slot's owner is refused as its side is built, the request's
    ///         owner as the loan is created.
    function test_previewIntent_staleTerms_agrees() public {
        uint256 cp = _readyPair("bTerms");
        address b = OfferCancelFacet(address(diamond)).getOffer(cp).creator;
        bytes32 hash = keccak256("terms v1");
        LegalFacet(address(diamond)).announceTos(1, hash, uint64(vm.getBlockTimestamp()));
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "neither party accepted");
        // The slot's lender side is built first, and its own error is reported.
        assertEq(uint8(r.intentError), uint8(LibOfferMatch.IntentError.LenderSideRefused));
        assertEq(bytes4(r.refusal), LibTerms.TermsNotAccepted.selector);
        vm.prank(solver);
        vm.expectRevert(r.refusal);
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL);
        vm.prank(lender);
        LegalFacet(address(diamond)).acceptTerms(1, hash);
        vm.prank(b);
        LegalFacet(address(diamond)).acceptTerms(1, hash);
        assertTrue(_preview(solver, PRINCIPAL, cp).ok, "both current: fillable");
    }

    /// @notice Two refusals at once: the paused asset is asked as the lender
    ///         side is built, the balance only as it is drawn, so both name
    ///         the pause.
    function test_previewIntent_pausedAssetBeforeTheBalance_agrees() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(MIN_FILL);
        uint256 cp = _postBorrower(_newBorrower("bTwo"), PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        _refusedAlike(cp, PRINCIPAL, LibOfferMatch.IntentError.LenderSideRefused, "paused before short balance");
    }

    /// @notice A cancelled request is refused by both, and a clear preview
    ///         carries no error.
    function test_previewIntent_requestCancelled_agrees() public {
        uint256 cp = _readyPair("bCancel");
        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp);
        assertTrue(r.ok, "control");
        assertEq(r.refusal.length, 0, "a clear preview carries no error");
        address b = OfferCancelFacet(address(diamond)).getOffer(cp).creator;
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prank(b);
        OfferCancelFacet(address(diamond)).cancelOffer(cp);
        r = _preview(solver, PRINCIPAL, cp);
        assertFalse(r.ok, "a cancelled request is refused");
        vm.prank(solver);
        vm.expectRevert();
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL);
    }

    /// @notice A loan over a year: open while the periodic interest feature is
    ///         off, refused by the cadence rule once it is on. The preview
    ///         follows the rule both times.
    function test_previewIntent_overAYear_followsTheCadenceRule() public {
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).setLenderIntent(
            mockERC20, mockCollateralERC20, 0, MAX_EXPOSURE, MIN_RATE_BPS, MAX_INIT_LTV_BPS, 400, MIN_FILL,
            false, 0, false, true, LibVaipakam.IntentRateTerms(0, 0, false), type(uint64).max
        );
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, mockCollateralERC20);
        _fundIntent(2 * PRINCIPAL);
        uint256 cp1 = _postBorrowerCustom(_newBorrower("bYear1"), PRINCIPAL, 2 * PRINCIPAL, 400, true, false);
        uint256 cp2 = _postBorrowerCustom(_newBorrower("bYear2"), PRINCIPAL, 2 * PRINCIPAL, 400, true, false);

        LibOfferMatch.IntentPreviewResult memory r = _preview(solver, PRINCIPAL, cp1);
        assertTrue(r.ok, "off: a 400-day fill is open");
        vm.prank(solver);
        uint256 loanId =
            OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, cp1, PRINCIPAL);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.principal, r.matchAmount, "principal as previewed");
        assertEq(loan.interestRateBps, r.matchRateBps, "rate as previewed");
        assertEq(loan.collateralAmount, r.reqCollateral, "collateral as previewed");
        assertEq(loan.durationDays, 400);

        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
        _refusedAlike(cp2, PRINCIPAL, LibOfferMatch.IntentError.LenderSideRefused, "on: the cadence rule refuses");
    }

    // ═══════════════════════════════════════════════════════════════════════
    // #625 WI-2c — getRollableIntentLoans registry (roll-discovery surface)
    // ═══════════════════════════════════════════════════════════════════════

    function _rollable()
        internal
        view
        returns (LibMetricsTypes.RollableIntentLoan[] memory loans, uint256 total)
    {
        return LenderIntentViewFacet(address(diamond)).getRollableIntentLoans(0, 100);
    }

    // Active → (repay) Repaid surfaces as rollable → (normal claim) de-registers.
    function test_getRollableIntentLoans_repaidThenClaimedLifecycle() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        // Registered but Active → not yet a roll candidate.
        (LibMetricsTypes.RollableIntentLoan[] memory r0, uint256 t0) = _rollable();
        assertEq(t0, 1, "intent loan registered");
        assertEq(r0.length, 0, "an Active loan is not rollable");

        // Repay → Repaid → surfaces as rollable, keyed off intentOrigin.
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);
        (LibMetricsTypes.RollableIntentLoan[] memory r1, uint256 t1) = _rollable();
        assertEq(t1, 1, "still registered after repay");
        assertEq(r1.length, 1, "a Repaid intent loan is rollable");
        assertEq(r1[0].loanId, loanId, "loanId");
        assertEq(r1[0].owner, lender, "owner from intentOrigin");
        assertEq(r1[0].amount, PRINCIPAL, "original fill amount");

        // Normal claim (not roll) → de-registered via releaseIntentExposure.
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        (, uint256 t2) = _rollable();
        assertEq(t2, 0, "a normal claim de-registers the loan");
    }

    // A roll de-registers the loan AND re-liens its proceeds as intent capital.
    function test_getRollableIntentLoans_rollDeregisters() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("b1");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        vm.prank(b);
        RepayFacet(address(diamond)).repayLoan(loanId);

        (, uint256 tBefore) = _rollable();
        assertEq(tBefore, 1, "rollable before roll");

        // Owner auto-rolls → de-registered + proceeds re-liened.
        vm.prank(lender);
        LenderIntentFacet(address(diamond)).rollIntentLoan(loanId);
        (LibMetricsTypes.RollableIntentLoan[] memory rAfter, uint256 tAfter) =
            _rollable();
        assertEq(tAfter, 0, "roll de-registers the loan");
        assertEq(rAfter.length, 0, "no rollable loans after roll");
        assertGt(_intentCapital(), 0, "proceeds re-liened as intent capital");
    }

    // ─── #1503 item 17 — the DIRECT sale releases the seller's intent cap ────

    /// @dev The seller exits the loan at sale time: they take the proceeds and
    ///      hand the position to the buyer, so their standing-intent
    ///      live-principal cap must free NOW, not at the buyer's eventual claim
    ///      (the buyer might never claim, stranding the cap). The LISTED route
    ///      has released here since #393 v1-b; the direct route was the gap.
    ///      Unmocked flow on purpose — the sale really mints, so the buyer's
    ///      position is also asserted through the user-facing Metrics view,
    ///      which covers the item-25 rekey observably.
    function test_directSale_releasesIntentExposure() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("dsBorrower");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertEq(_livePrincipal(), PRINCIPAL, "fill counted against the cap");
        (, uint256 t0) = _rollable();
        assertEq(t0, 1, "registered in the roll-discovery set");

        // A third party posts a standing buy offer matching the loan's terms.
        address posBuyer = _newBorrower("dsPositionBuyer");
        LibVaipakam.Loan memory pre =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        vm.prank(posBuyer);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: pre.interestRateBps,
                collateralAsset: mockCollateralERC20,
                collateralAmount: pre.collateralAmount,
                durationDays: pre.durationDays,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: pre.prepayAsset,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: pre.interestRateBps,
                collateralAmountMax: pre.collateralAmount,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );

        // Pre-set the seller-paid notification flag: a GENUINE holder change
        // must clear it (each holder pays separately — Codex #1818 r2 P2).
        {
            LibVaipakam.Loan memory l0 =
                LoanFacet(address(diamond)).getLoanDetails(loanId);
            l0.lenderNotifBilled = true;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l0);
        }

        LibTestTiming.waitOutTermsAge(address(diamond), buyOfferId); // #3443
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            loanId, buyOfferId,
            0,
            type(uint256).max,
            type(uint64).max
        );

        assertEq(
            _livePrincipal(),
            0,
            "cap released at SALE time, not at the buyer's eventual claim"
        );
        {
            // #3714 — the loan left the slot's live principal and the
            // lent-from-slots figure with it, while it stays lent.
            (, , uint256 lentAll, uint256 fromSlots, ) =
                MarketLedgerFacet(address(diamond)).getMarketLedger(mockERC20);
            assertEq(fromSlots, 0, "no longer lent from a slot");
            assertEq(lentAll, PRINCIPAL, "still lent");
        }
        assertFalse(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lenderNotifBilled,
            "a genuine holder change resets the paid-notification flag"
        );
        (, uint256 t1) = _rollable();
        assertEq(t1, 0, "de-registered from the roll-discovery set");

        LibVaipakam.Loan memory post =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(post.lender, posBuyer, "sale completed to the buyer");

        // #1503 item 25, observable half — the buyer can FIND the position
        // they just paid for through the token-keyed reverse index.
        (uint256[] memory loanIds, uint256[] memory tokenIds) =
            MetricsFacet(address(diamond)).getUserPositionLoans(posBuyer);
        bool found;
        for (uint256 i = 0; i < loanIds.length; i++) {
            if (loanIds[i] == loanId && tokenIds[i] == post.lenderTokenId) {
                found = true;
            }
        }
        assertTrue(found, "buyer's new position token resolves to the loan");

        // #1503 item 25, list-view half (Codex #1818 r1 P2) — the dashboard and
        // history views walk `userLoanIds`, so the acquired REAL loan id must
        // appear in the buyer's index, not only behind their position token.
        assertEq(
            MetricsFacet(address(diamond)).getUserLoanCount(posBuyer),
            1,
            "acquired loan appended to the buyer's user-loan index"
        );
    }

    /// @dev Codex #1818 r1 P1 — a self-purchase must not free the exposure cap.
    ///      The origin owner posts their own standing buy offer and sells the
    ///      intent loan to themselves: they remain the lender of a live intent
    ///      fill, so releasing `lenderIntentLivePrincipal` would mint headroom
    ///      under MAX_EXPOSURE out of a trade that changed nothing real. The
    ///      marker and counter are retained; and the loan-index dedup means no
    ///      duplicate entry lands in their own history either.
    function test_directSale_selfBuybackRetainsExposure() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("sbBorrower");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );
        assertEq(_livePrincipal(), PRINCIPAL, "fill counted against the cap");
        uint256 loansBefore = MetricsFacet(address(diamond)).getUserLoanCount(lender);

        LibVaipakam.Loan memory pre =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        ERC20Mock(mockERC20).mint(lender, 2 * PRINCIPAL);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), 2 * PRINCIPAL);
        vm.prank(lender);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: pre.interestRateBps,
                collateralAsset: mockCollateralERC20,
                collateralAmount: pre.collateralAmount,
                durationDays: pre.durationDays,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: pre.prepayAsset,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: pre.interestRateBps,
                collateralAmountMax: pre.collateralAmount,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );

        {
            LibVaipakam.Loan memory l0 =
                LoanFacet(address(diamond)).getLoanDetails(loanId);
            l0.lenderNotifBilled = true;
            TestMutatorFacet(address(diamond)).setLoan(loanId, l0);
        }

        LibTestTiming.waitOutTermsAge(address(diamond), buyOfferId); // #3443
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            loanId, buyOfferId,
            0,
            type(uint256).max,
            type(uint64).max
        );

        assertEq(
            _livePrincipal(),
            PRINCIPAL,
            "a self-purchase must not free the exposure cap"
        );
        assertTrue(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lenderNotifBilled,
            "a self-purchase keeps the same holder's paid flag (Codex #1818 r2)"
        );
        (, uint256 t) = _rollable();
        assertEq(t, 1, "the origin marker is retained");
        assertEq(
            LoanFacet(address(diamond)).getLoanDetails(loanId).lender,
            lender,
            "still the origin owner's loan"
        );
        assertEq(
            MetricsFacet(address(diamond)).getUserLoanCount(lender),
            loansBefore,
            "no duplicate index entry from reacquiring an already-indexed loan"
        );
    }

    /// @dev A direct sale to a buyer with a long loan list lists the loan once
    ///      and costs what it costs any other buyer.
    function test_directSale_buyerWithALongList_listsTheLoanOnce() public {
        _setIntent(MAX_EXPOSURE);
        _fundIntent(PRINCIPAL);
        address b = _newBorrower("gbBorrower");
        uint256 cp = _postBorrower(b, PRINCIPAL, 2 * PRINCIPAL);
        vm.prank(solver);
        uint256 loanId = OfferMatchIntentFacet(address(diamond)).matchIntent(
            lender, mockERC20, mockCollateralERC20, 0, cp, PRINCIPAL
        );

        LibVaipakam.Loan memory pre =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        address posBuyer = _newBorrower("gbPositionBuyer");
        vm.prank(posBuyer);
        uint256 buyOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: pre.interestRateBps,
                collateralAsset: mockCollateralERC20,
                collateralAmount: pre.collateralAmount,
                durationDays: pre.durationDays,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: pre.prepayAsset,
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: PRINCIPAL,
                interestRateBpsMax: pre.interestRateBps,
                collateralAmountMax: pre.collateralAmount,
                periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
                expiresAt: 0,
                fillMode: LibVaipakam.FillMode.Partial,
                refinanceTargetLoanId: 0,
                useFullTermInterest: true,
                linkKind: 0,
                linkMarginBps: 0,
                rateFarFromAverageAcknowledged: false,
                minLiquidationLtvBps: 0,
                maxLiqDiscountBps: 10_000,
                dueBy: 0
            }),
            type(uint64).max
        );

        TestMutatorFacet(address(diamond)).pushUserLoanIdsRaw(posBuyer, 4_000, 10_000_000);
        assertEq(MetricsFacet(address(diamond)).getUserLoanCount(posBuyer), 4_000, "fixture: a long list");

        LibTestTiming.waitOutTermsAge(address(diamond), buyOfferId); // #3443
        vm.record();
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            loanId, buyOfferId,
            0,
            type(uint256).max,
            type(uint64).max
        );
        (bytes32[] memory reads,) = vm.accesses(address(diamond));
        assertLt(reads.length, 4_000, "the sale doesn't read the list through");

        assertTrue(
            TestMutatorFacet(address(diamond)).getUserLoanIndexedRaw(posBuyer, loanId),
            "the buyer's flag is set"
        );
        assertEq(
            MetricsFacet(address(diamond)).getUserLoanCount(posBuyer),
            4_001,
            "one entry more"
        );
    }
}
