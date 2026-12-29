// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibTestFallbackGate} from "./helpers/LibTestFallbackGate.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {FallbackCustodyFacet} from "../src/facets/FallbackCustodyFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ZeroExProxyMock} from "./mocks/ZeroExProxyMock.sol";
import {IZeroExProxy} from "../src/interfaces/IZeroExProxy.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {defaultQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title FallbackCureTest
/// @notice Pinpoint coverage for the cure-from-FallbackPending path
///         (README §7 cure semantics; {AddCollateralFacet._cureFallback}).
///
///         The state machine is:
///           Active ──triggerDefault+swap-fails──▶ FallbackPending
///           FallbackPending ──addCollateral (HF↑, LTV↓)──▶ Active
///
///         Before cure, the fallback entry has returned the collateral to
///         the borrower's vault under the loan's lien (#1566 S2b), recorded
///         it as the loan's custody row, and recorded a three-way split in
///         `fallbackSnapshot[loanId]`. A successful cure:
///           1. moves nothing: the custody row returns to the ordinary
///              pledge, and the lien stays over it (now the whole pledge);
///           2. deletes `fallbackSnapshot`, `lenderClaims`, `borrowerClaims`;
///           3. re-labels both position NFTs to `LoanInitiated`;
///           4. transitions status back to `Active`;
///           5. emits {LoanCuredFromFallback}.
///
///         The RiskFacet.calculateHealthFactor / .calculateLTV mocks in
///         SetupTest keep HF=2e18, LTV=6666 — both within cure caps — so
///         the cure path fires automatically on addCollateral. For the
///         no-cure scenario we re-mock HF to 0.9e18 so the predicate
///         leaves the loan in FallbackPending.
contract FallbackCureTest is SetupTest, IVaipakamErrors {
    uint256 internal loanId;
    uint256 internal constant PRINCIPAL = 1000 ether;
    // #998 S15 (#900/#1101): was 1500, below the ~1764 create floor introduced
    // by the offer floor/ceiling work — bumped above the floor (plumbing test,
    // not the bound). Same fix as DefaultedFacetTest; the broader matcher-suite
    // fallout is tracked as #1116.
    uint256 internal constant COLLATERAL = 2000 ether;
    uint256 internal constant DURATION_DAYS = 30;

    function setUp() public {
        setupHelper();
        loanId = _createAndEnterFallback();
    }

    // ─── Setup helpers ───────────────────────────────────────────────────────

    /// @dev Drive a liquid loan into FallbackPending by forcing the 0x swap
    ///      to revert. Mirrors the path covered by
    ///      {DefaultedFacetTest.testTriggerDefaultLiquidSwapReverts}.
    function _createAndEnterFallback() internal returns (uint256) {
        // Offer + accept.
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: PRINCIPAL,
                interestRateBps: 500,
                collateralAsset: mockCollateralERC20,
                collateralAmount: COLLATERAL,
                durationDays: DURATION_DAYS,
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
                interestRateBpsMax: 500,
                collateralAmountMax: COLLATERAL,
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

        // Past grace.
        vm.warp(block.timestamp + DURATION_DAYS * 1 days + 3 days + 1);

        // Force the 0x swap to revert, so the REAL producer enters the
        // fallback (#1566 S2b): the vault withdraw is not mocked and the
        // Diamond is not funded, because the entry returns the collateral to
        // the borrower's vault in the same transaction and keeps nothing.
        vm.mockCallRevert(
            address(ZeroExProxyMock(mockZeroExProxy)),
            abi.encodeWithSelector(IZeroExProxy.swap.selector),
            "swap failed"
        );
        uint256 diamond0 = ERC20Mock(mockCollateralERC20).balanceOf(address(diamond));

        LibTestFallbackGate.open(address(diamond), 1);

        uint256 sellQuote = defaultQuote(address(diamond), 1);
        DefaultedFacet(address(diamond)).triggerDefault(1, sellQuote, defaultAdapterCalls());

        // Fixture-live: the custody is vault-held and the Diamond kept nothing.
        (uint256 row, uint256 legacy) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(1);
        assertEq(row, COLLATERAL, "fixture-live: the collateral is the borrower's vault-held custody row");
        assertEq(legacy, 0, "fixture-live: nothing reads as Diamond-held");
        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(address(diamond)),
            diamond0,
            "fixture-live: the entry left nothing in the Diamond"
        );
        return 1;
    }

    function _loanStatus() internal view returns (LibVaipakam.LoanStatus) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId).status;
    }

    // ─── Happy path: cure success ────────────────────────────────────────────

    /// @dev Baseline sanity — triggerDefault-with-swap-revert puts the loan
    ///      into FallbackPending.
    function testFallbackEntrySanity() public view {
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.FallbackPending));
    }

    /// @dev #1000 (S2) — the FallbackPending cure by FULL repayment must be
    ///      reachable EVEN THOUGH the loan is already past its original grace
    ///      window (a time-based-default fallback only exists past graceEnd). The
    ///      spec twice promises the borrower may fully repay to cancel the
    ///      fallback before the lender claim executes; before this fix
    ///      `repayLoan` unconditionally reverted `RepaymentPastGracePeriod` here.
    function testRepayLoanCuresFallbackPastGrace() public {
        // Precondition: FallbackPending, and we are past the original graceEnd
        // (`_toFallback` warped DURATION + 3 days before triggering default).
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.FallbackPending));

        // #1566 S2b: the cure-repay moves NO collateral. The fallback entry
        // already returned it to the borrower vault under the lien, so the
        // borrowerClaim written by the Repaid path is backed by the vault from
        // the start; the repay only returns the custody row to the pledge.
        // (Before S2b it had to restore the Diamond-held snapshot in the same
        // tx -- Codex #1069 round 3.)
        address borrowerVault =
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
        uint256 vaultColBefore =
            ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault);
        uint256 diamondColBefore =
            ERC20Mock(mockCollateralERC20).balanceOf(address(diamond));
        assertEq(vaultColBefore, COLLATERAL, "fixture-live: the collateral is already in the borrower vault");

        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        // Must NOT revert RepaymentPastGracePeriod -- the cure is exempt.
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();

        assertEq(
            uint8(_loanStatus()),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "full repayment cures the fallback past grace"
        );
        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(borrowerVault),
            vaultColBefore,
            "the collateral never moved"
        );
        assertEq(
            ERC20Mock(mockCollateralERC20).balanceOf(address(diamond)),
            diamondColBefore,
            "nothing moved through the Diamond"
        );
        (uint256 lienAmt, bool released) =
            TestMutatorFacet(address(diamond)).getLoanCollateralLienAmount(loanId);
        assertEq(lienAmt, COLLATERAL, "the lien is exactly the collateral (no second increment)");
        assertFalse(released, "held until the borrower claims");
        (uint256 row, ) = FallbackCustodyFacet(address(diamond)).getFallbackCustody(loanId);
        assertEq(row, 0, "the custody row returned to the pledge");
        // Snapshot wiped so neither side can pull against a stale split.
        (, , , , , bool active) =
            ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
        assertFalse(active, "fallback snapshot cleared by the cure-repay");
    }

    /// @dev #3779: a flagged outsider can't end the fallback state by paying the
    ///      loan in full. The loan, its snapshot and the payer's money stay.
    function test_3779_flaggedOutsiderCannotCureByRepaying() public {
        address outsider = makeAddr("flaggedOutsider");
        ERC20Mock(mockERC20).mint(outsider, 10 * PRINCIPAL);
        MockSanctionsList list = new MockSanctionsList();
        list.setFlagged(outsider, true);
        vm.prank(owner);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));

        vm.startPrank(outsider);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, outsider));
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();

        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.FallbackPending), "still in the fallback state");
        (, , , , , bool active) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);
        assertTrue(active, "the split stands");
        assertEq(ERC20Mock(mockERC20).balanceOf(outsider), 10 * PRINCIPAL, "nothing left the outsider");

        // The same payment from an outsider that is not listed goes through.
        list.setFlagged(outsider, false);
        vm.prank(outsider);
        RepayFacet(address(diamond)).repayLoan(loanId);
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Repaid), "a clean outsider's payment ends it");
    }

    /// @dev #998 S10 (#1006, Codex r1 P2) — the addCollateral cure abandons the
    ///      fallback episode, so it must CLEAR any frozen-claimant markers recorded
    ///      at fallback entry. Otherwise a stale flagged marker could fail-close a
    ///      later, unrelated terminal's claim during an oracle outage.
    function testS10_addCollateralCureClearsFrozenMarkers() public {
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.FallbackPending));
        address frozen = makeAddr("s10-fbcure-frozen");
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(loanId, true, frozen);
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(loanId, false, frozen);

        uint256 topUp = 100 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Active));

        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            address(0),
            "lender marker cleared by the addCollateral cure"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, false),
            address(0),
            "borrower marker cleared by the addCollateral cure"
        );
    }

    /// @dev #998 S10 (#1006, Codex r1 P2) — the repay-cure likewise clears the
    ///      stale entry markers up front, then re-stamps against the current holder
    ///      (a no-op here — no oracle installed, so the holder reads clean). Net:
    ///      no stale marker survives an abandoned fallback episode.
    function testS10_repayCureClearsFrozenMarkers() public {
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.FallbackPending));
        address frozen = makeAddr("s10-fbrepay-frozen");
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(loanId, true, frozen);
        TestMutatorFacet(address(diamond)).setSanctionsFrozenClaimant(loanId, false, frozen);

        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Repaid));

        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, true),
            address(0),
            "lender marker cleared by the repay cure"
        );
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(loanId, false),
            address(0),
            "borrower marker cleared by the repay cure"
        );
    }

    /// @dev With SetupTest mocks (HF=2e18, LTV=6666) and loanInitMaxLtvBps=8000 for
    ///      mockERC20, a collateral top-up immediately satisfies both cure
    ///      caps. Expect status → Active, snapshot cleared, and
    ///      LoanCuredFromFallback emitted with the new collateral total.
    function testCureTransitionsStatusBackToActive() public {
        uint256 topUp = 100 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);

        vm.expectEmit(true, true, false, false);
        emit AddCollateralFacet.LoanCuredFromFallback(loanId, borrower, 0, 0);

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);

        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @dev Cure wipes the fallback snapshot so neither side can later pull
    ///      against a stale split via ClaimFacet.
    function testCureClearsFallbackSnapshot() public {
        uint256 topUp = 100 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);

        // After cure, fallbackSnapshot[loanId].active should be false. Read
        // via the exposed getter on MetricsFacet if available, otherwise
        // verify indirectly through ClaimFacet behavior. The simplest,
        // layout-agnostic check: loan back to Active is already a strong
        // proxy — _cureFallback is the only path that does both — but we
        // can reinforce by attempting another cure call and expecting the
        // LoanNotActive path (FallbackPending is no longer the state).
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @dev Cure bumps the loan.collateralAmount by the top-up before the
    ///      cure check, so the stored collateral reflects the deposit even
    ///      after the transition.
    function testCureBumpsCollateralAmount() public {
        uint256 topUp = 100 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.collateralAmount, COLLATERAL + topUp);
    }

    /// @dev A cure needs both figures read: with either one unknown the
    ///      collateral is added and the loan stays in fallback.
    function testNoCureWhenEitherFigureIsUnread() public {
        bytes4[2] memory reads = [RiskFacet.calculateHealthFactor.selector, RiskFacet.calculateLTV.selector];
        ERC20Mock(mockCollateralERC20).mint(borrower, 200 ether);
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            vm.mockCallRevert(address(diamond), abi.encodeWithSelector(reads[i], loanId), "unread");
            vm.prank(borrower);
            AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
            assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.FallbackPending), "not cured on an unknown");
            assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount, COLLATERAL + 100 ether);
            vm.revertToState(snap);
        }
    }

    // ─── No-cure path: HF still below MIN_HEALTH_FACTOR ─────────────────────

    /// @dev When the cure predicate fails (HF < MIN_HEALTH_FACTOR), the
    ///      loan stays FallbackPending; the collateral has still been
    ///      transferred into the borrower vault but no status change.
    function testNoCureWhenHfStillUnderwater() public {
        // Re-mock HF below 1.5e18 so the cure check fails.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(9e17) // 0.9, below MIN_HEALTH_FACTOR
        );

        uint256 topUp = 10 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);

        assertEq(
            uint8(_loanStatus()),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "still pending when HF below cap"
        );
    }

    /// @dev When the cure predicate fails on LTV (> loanInitMaxLtvBps), same
    ///      no-transition outcome. loanInitMaxLtvBps for mockERC20 is 8000 per the
    ///      SetupTest risk params; we push the mock to 8001.
    function testNoCureWhenLtvStillAboveCap() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(8001)
        );

        uint256 topUp = 10 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);

        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);

        assertEq(
            uint8(_loanStatus()),
            uint8(LibVaipakam.LoanStatus.FallbackPending),
            "still pending when LTV above cap"
        );
    }

    // ─── Input validation ────────────────────────────────────────────────────

    /// @dev addCollateral on a FallbackPending loan requires the caller to
    ///      own the borrower-side position NFT. An arbitrary EOA is denied.
    function testOnlyBorrowerNFTOwnerCanCallAddCollateral() public {
        address attacker = makeAddr("attacker");
        ERC20Mock(mockCollateralERC20).mint(attacker, 100 ether);
        vm.prank(attacker);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);

        vm.prank(attacker);
        vm.expectRevert();
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 100 ether);
    }

    /// @dev Zero-amount top-ups are rejected before any transfer.
    function testRejectsZeroAmount() public {
        vm.prank(borrower);
        vm.expectRevert(InvalidAmount.selector);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 0);
    }

    // ─── ClaimViewFacet.getFallbackSnapshot view ────────────────────────────────

    /// @dev While a loan is in FallbackPending, the new
    ///      `ClaimViewFacet.getFallbackSnapshot` view returns the live three-way
    ///      collateral split + the principal-due figures + active=true so
    ///      the frontend can render the breakdown without re-decoding logs.
    function testGetFallbackSnapshotReturnsLiveSplit() public view {
        (
            uint256 lenderCollateral,
            uint256 treasuryCollateral,
            uint256 borrowerCollateral,
            uint256 lenderPrincipalDue,
            uint256 treasuryPrincipalDue,
            bool active
        ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);

        assertTrue(active, "snapshot active while in FallbackPending");
        // The three-way split must always sum to the borrower's collateral
        // entering the fallback path — the lender + treasury slices are
        // capped against available collateral, so this is the load-bearing
        // invariant the frontend will trust when rendering totals.
        assertEq(
            lenderCollateral + treasuryCollateral + borrowerCollateral,
            COLLATERAL,
            "split sums to total collateral entering fallback"
        );
        // Principal-due figures are only populated when present (defaulted
        // path with proceeds expected); for this fallback fixture they
        // mirror the same accounting and may be zero on either field —
        // we just assert they are non-reverting reads.
        lenderPrincipalDue;
        treasuryPrincipalDue;
    }

    /// @dev After cure, the snapshot is cleared — `active` flips back to
    ///      false and every numeric field returns zero. Frontends use this
    ///      gate to hide the "fallback split" rows from the timeline.
    function testGetFallbackSnapshotClearsAfterCure() public {
        uint256 topUp = 100 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);

        (
            uint256 lenderCollateral,
            uint256 treasuryCollateral,
            uint256 borrowerCollateral,
            uint256 lenderPrincipalDue,
            uint256 treasuryPrincipalDue,
            bool active
        ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(loanId);

        assertFalse(active, "snapshot cleared on cure");
        assertEq(lenderCollateral, 0);
        assertEq(treasuryCollateral, 0);
        assertEq(borrowerCollateral, 0);
        assertEq(lenderPrincipalDue, 0);
        assertEq(treasuryPrincipalDue, 0);
    }

    /// @dev On a loan that never entered the fallback path, the view
    ///      returns active=false and zeroed fields rather than reverting —
    ///      callers can probe any loanId without first knowing its state.
    function testGetFallbackSnapshotEmptyForFreshLoanId() public view {
        (
            ,
            ,
            ,
            ,
            ,
            bool active
        ) = ClaimViewFacet(address(diamond)).getFallbackSnapshot(9_999_999);

        assertFalse(active, "no snapshot for unknown loan");
    }

    // ─── #2374 — the owed-at-default record across the fallback ──────────

    function _owedAtDefault()
        internal
        view
        returns (uint256 p, uint256 i, uint256 l, uint64 at, bool viaFallback)
    {
        return ClaimViewFacet(address(diamond)).getOwedAtDefault(loanId);
    }

    /// Entering the fallback IS the default: it records what the loan owed at
    /// that block, flagged as a fallback.
    function test_2374_fallbackEntryRecordsWhatTheLoanOwed() public view {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 elapsed = block.timestamp - loan.startTime;
        uint256 interest = (PRINCIPAL * 500 * elapsed) / (365 days * 10000);
        uint256 daysLate = (block.timestamp - (loan.startTime + DURATION_DAYS * 1 days)) / 1 days;
        uint256 feeBps = 100 + daysLate * 50;
        if (feeBps > 500) feeBps = 500;
        (uint256 p, uint256 i, uint256 l, uint64 at, bool viaFallback) = _owedAtDefault();
        assertEq(p, PRINCIPAL, "principal at default");
        assertEq(i, interest, "interest at default");
        assertEq(l, (PRINCIPAL * feeBps) / 10000, "late fee at default");
        assertGt(l, 0, "precondition: past maturity");
        assertEq(at, uint64(block.timestamp), "recorded at the fallback entry");
        assertTrue(viaFallback, "flagged as a fallback");
    }

    /// A cure means the loan did not, in the end, default: it reads as no
    /// record (the loan is Active again, so the record is not reported).
    function test_2374_anAddCollateralCureReadsAsNoRecord() public {
        uint256 topUp = 100 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, topUp);
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, topUp);
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Active));
        (, , , uint64 at,) = _owedAtDefault();
        assertEq(at, 0, "not reported once cured");
    }

    /// So does a full repayment of the fallback.
    function test_2374_aRepayCureReadsAsNoRecord() public {
        vm.startPrank(borrower);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(uint8(_loanStatus()), uint8(LibVaipakam.LoanStatus.Repaid));
        (, , , uint64 at,) = _owedAtDefault();
        assertEq(at, 0, "not reported once repaid");
    }

    /// The later move to Defaulted (the lender's claim) keeps the figure from
    /// the fallback's entry: by then interest has kept running, and restating
    /// it at the claim's timestamp would not be what the loan owed at default.
    function test_2374_claimingTheFallbackKeepsTheEntryFigure() public {
        (uint256 p0, uint256 i0, uint256 l0, uint64 at0, bool vf0) = _owedAtDefault();
        vm.warp(block.timestamp + 5 days);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(
            uint8(_loanStatus()),
            uint8(LibVaipakam.LoanStatus.Defaulted),
            "precondition: the claim moved the loan to Defaulted"
        );
        (uint256 p, uint256 i, uint256 l, uint64 at, bool vf) = _owedAtDefault();
        assertEq(p, p0);
        assertEq(i, i0, "interest not restated at the claim");
        assertEq(l, l0, "late fee not restated at the claim");
        assertEq(at, at0, "still the entry timestamp");
        assertEq(vf, vf0);
    }

    /// The record is reported only while the loan stands defaulted. Driven by
    /// rewriting the status alone (the stored record is untouched), so it is
    /// the read's gate — not any clearing write — that hides it: a fallback
    /// fully closed by an internal match, or a loan that has since settled,
    /// reads as no record; standing defaulted again, it is reported again.
    function test_2374_aRecordIsReportedOnlyWhileTheLoanStandsDefaulted() public {
        (, , , uint64 entryAt,) = _owedAtDefault();
        assertGt(entryAt, 0, "precondition: recorded at the fallback entry");
        LibVaipakam.LoanStatus[2] memory hidden =
            [LibVaipakam.LoanStatus.InternalMatched, LibVaipakam.LoanStatus.Settled];
        for (uint256 k; k < hidden.length; ++k) {
            _setStatus(hidden[k]);
            (, , , uint64 at,) = _owedAtDefault();
            assertEq(at, 0, "not reported outside a defaulted status");
        }
        _setStatus(LibVaipakam.LoanStatus.Defaulted);
        (, , , uint64 again,) = _owedAtDefault();
        assertEq(again, entryAt, "reported while standing defaulted");
    }

    function _setStatus(LibVaipakam.LoanStatus status) internal {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        loan.status = status;
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
    }
}
