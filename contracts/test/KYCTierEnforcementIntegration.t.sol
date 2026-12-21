// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title KYCTierEnforcementIntegration
 * @notice End-to-end integration coverage for the Phase-1 load-bearing
 *         compliance gate: with country-pair restrictions disabled (see
 *         {LibVaipakam.canTradeBetween}), the tiered KYC thresholds are
 *         the sole on-chain policy blocking high-value activity by
 *         unverified wallets.
 *
 *         Covers the full matrix:
 *           - Tier 0 (no KYC)  — allowed only below $1,000 USD notional.
 *           - Tier 1 (email)   — allowed in the $1,000 – $9,999 band.
 *           - Tier 2 (full)    — allowed at $10,000+.
 *
 *         Each rung is exercised via the full offer → accept path so the
 *         test doubles as a regression guard for `OfferAcceptFacet.acceptOffer`
 *         and `_calculateTransactionValueNumeraire`, not just the
 *         `ProfileFacet.meetsKYCRequirement` view (which has unit-level
 *         coverage).
 *
 *         Enforcement is toggled on in `setUp()` via
 *         `AdminFacet.setKYCEnforcement(true)` — mirrors the ops flip
 *         that will happen at production bring-up once the KYC admin
 *         role has onboarded its first cohort.
 *
 * @dev    #168 Track A — folded onto `SetupTest`. SetupTest's setupHelper()
 *         brings up the 28-facet production-mirroring diamond, mints +
 *         approves both actors against `mockERC20` (used here as the
 *         USDC-like $1 principal asset) and `mockCollateralERC20`, pins
 *         both at Tier-2, and unpauses. This file's setUp() then deviates
 *         in three KYC-specific ways:
 *
 *           1) Re-mock `mockCollateralERC20`'s price to $2,000 so the
 *              collateral leg is priced in a known ratio to the $1 principal
 *              leg. #998 S15 added a create-time admission floor (collateral
 *              >= ~1.765x the lending VALUE on liquid ERC-20 both-legs
 *              offers), so the collateral can no longer be $100 dust;
 *              `_lenderOffer` sets it to 2x the principal's value and the
 *              PRINCIPAL_* constants are chosen so valueNumeraire (principal +
 *              collateral == 3x principal value) still lands in the intended
 *              KYC band (see PRINCIPAL_* constants below).
 *           2) Downgrade `borrower` to Tier-0 so the threshold-blocked
 *              path is reachable; individual tests upgrade mid-flow.
 *              `lender` stays at Tier-2 so every revert below is
 *              attributable to borrower state.
 *           3) Flip `setKYCEnforcement(true)` — without this,
 *              `meetsKYCRequirement` returns true unconditionally and
 *              the assertions wouldn't bind.
 */
contract KYCTierEnforcementIntegration is SetupTest {
    uint256 constant DURATION = 30;
    uint256 constant RATE_BPS = 500;

    // valueNumeraire = principal + collateral (both in active numeraire,
    // USD post-deploy default). #998 S15 added a create-time admission floor
    // (collateral >= ~1.765x the lending VALUE on liquid ERC-20 both-legs
    // offers), so the collateral leg can no longer be a token-$100 dust.
    // Collateral is priced at $2,000, principal at $1, and `_lenderOffer` sets
    // collateral = principal / 1000 → collateral VALUE == 2x principal value
    // (comfortably above the floor). valueNumeraire is therefore 3x the
    // principal value; the PRINCIPAL_* constants are chosen so each still
    // lands in its intended KYC band:
    //   300   `mockERC20` principal → ~$900    (Tier-0 OK, below $1,000)
    //   1,000 `mockERC20` principal → ~$3,000  (Tier-1 required)
    //   5,000 `mockERC20` principal → ~$15,000 (Tier-2 required)
    // HF stays oracle-mocked to 2.0 inside `setupHelper()` so the collateral
    // leg doesn't trip the HF-floor at acceptOffer.
    uint256 constant PRINCIPAL_UNDER_TIER0 = 300 ether;
    uint256 constant PRINCIPAL_BETWEEN_TIER0_AND_TIER1 = 1_000 ether;
    uint256 constant PRINCIPAL_ABOVE_TIER1 = 5_000 ether;

    function setUp() public {
        setupHelper();

        // (1) Re-price the collateral leg to $2,000 — overrides the
        //     SetupTest default of $1 so the principal dominates the
        //     threshold math. Both classification + active-network
        //     liquidity remain as setupHelper() left them (Liquid).
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(uint256(2000e8), uint8(8))
        );

        // (2) Downgrade borrower to Tier-0. setupHelper() pins both
        //     sides at Tier-2; the threshold-blocked paths need the
        //     borrower below the gate's floor.
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(
            borrower,
            LibVaipakam.KYCTier.Tier0
        );

        // (3) Flip KYC enforcement on. Retail-deploy default is OFF (per
        //     CLAUDE.md retail-deploy policy); this file is the
        //     industrial-fork integration coverage that exercises the
        //     ON state.
        AdminFacet(address(diamond)).setKYCEnforcement(true);
    }

    // ─── Tier-0: blocked above $1k threshold ────────────────────────────

    /// @notice A Tier-0 borrower can accept a small (< $1k) offer — the
    ///         tiered-KYC gate is a no-op below the Tier-0 threshold.
    function test_Tier0_AllowedBelowTier0Threshold() public {
        uint256 offerId = _lenderOffer(PRINCIPAL_UNDER_TIER0);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        LibVaipakam.Loan memory L =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(L.status), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @notice A Tier-0 borrower attempting a $2.5k loan reverts
    ///         KYCRequired — Tier-1 is the minimum for the $1k–$10k band.
    function test_Tier0_BlockedAboveTier0Threshold() public {
        uint256 offerId = _lenderOffer(PRINCIPAL_BETWEEN_TIER0_AND_TIER1);
        LibAcceptTerms.AcceptTerms memory _t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory _sig = LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, _t, _sig);
    }

    // ─── Tier-1: passes the middle band, blocked above $10k ─────────────

    /// @notice After the borrower upgrades to Tier-1, the same $2.5k offer
    ///         now accepts cleanly. Guards against a regression where the
    ///         tier comparison inverts or the threshold math drifts.
    function test_Tier1_AllowedInMiddleBand() public {
        uint256 offerId = _lenderOffer(PRINCIPAL_BETWEEN_TIER0_AND_TIER1);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier1);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        LibVaipakam.Loan memory L =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(L.status), uint8(LibVaipakam.LoanStatus.Active));
    }

    /// @notice A Tier-1 borrower attempting a $15k loan reverts KYCRequired.
    ///         Tier-2 is the minimum above the $10k threshold.
    function test_Tier1_BlockedAboveTier1Threshold() public {
        uint256 offerId = _lenderOffer(PRINCIPAL_ABOVE_TIER1);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier1);
        LibAcceptTerms.AcceptTerms memory _t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory _sig = LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.expectRevert(IVaipakamErrors.KYCRequired.selector);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, _t, _sig);
    }

    // ─── Tier-2: unlimited ───────────────────────────────────────────────

    /// @notice Tier-2 borrower clears every threshold. End-to-end proof that
    ///         the full KYC gate chains through OfferAcceptFacet.acceptOffer.
    function test_Tier2_AllowedAboveTier1Threshold() public {
        uint256 offerId = _lenderOffer(PRINCIPAL_ABOVE_TIER1);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        LibVaipakam.Loan memory L =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(L.status), uint8(LibVaipakam.LoanStatus.Active));
    }

    // ─── Enforcement toggle — confirms the gate can be disabled ─────────

    /// @notice With KYC enforcement OFF, the same Tier-0 borrower can take
    ///         the $2.5k loan that previously reverted. Exercises the
    ///         global bypass flag at {AdminFacet.setKYCEnforcement}.
    function test_EnforcementOff_Tier0AllowedAboveThreshold() public {
        AdminFacet(address(diamond)).setKYCEnforcement(false);
        uint256 offerId = _lenderOffer(PRINCIPAL_BETWEEN_TIER0_AND_TIER1);
        uint256 loanId = _signAndAcceptOffer(borrower, borrowerPk, offerId);
        LibVaipakam.Loan memory L =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(uint8(L.status), uint8(LibVaipakam.LoanStatus.Active));
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    /// @dev Builds a Lender-side createOffer over (mockERC20 = $1 USDC-like
    ///      principal, mockCollateralERC20 = $2k WETH-like collateral). The
    ///      pricing was set in setUp(); SetupTest pre-approves both actors
    ///      against the diamond and their per-user vaults for both tokens.
    function _lenderOffer(uint256 principal) internal returns (uint256 offerId) {
        // #998 S15 floor: collateral value must be >= ~1.765x the lending
        // value. Collateral is priced at $2,000 vs the $1 principal, so
        // `principal / 1000` puts the collateral at 2x the principal's value.
        uint256 collateral = principal / 1000;
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: principal,
                interestRateBps: RATE_BPS,
                collateralAsset: mockCollateralERC20,
                collateralAmount: collateral,
                durationDays: DURATION,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                creatorRiskAndTermsConsent: true,
                prepayAsset: address(0),
                collateralAssetType: LibVaipakam.AssetType.ERC20,
                collateralTokenId: 0,
                collateralQuantity: 0,
                allowsPartialRepay: false,
                allowsPrepayListing: false,
                allowsParallelSale: false,
                amountMax: principal,
                interestRateBpsMax: RATE_BPS,
                collateralAmountMax: collateral,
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
        LibTestTiming.waitOutTermsAge(address(diamond), offerId); // #3443
    }
}
