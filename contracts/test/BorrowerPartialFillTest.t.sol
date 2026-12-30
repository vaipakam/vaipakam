// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ServiceCapacityFacet} from "../src/facets/ServiceCapacityFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title BorrowerPartialFillTest
 * @notice Issue #173 — the seven-scenario coverage half. Rides on the
 *         scaffolding `MatchOffersScaffoldTest` ships:
 *           - SetupTest now cuts `OfferMatchFacet` into the test diamond
 *             (closes the test-vs-prod drift);
 *           - the `partialFillEnabled` + range flags pre-enabled.
 *
 *         Scenarios covered (card §3 verbatim):
 *
 *           - **Happy-path partial fill** — borrower offer
 *             `[1k, 10k]` with collateral max 2 ETH; lender at 5k
 *             matches; assert B.amountFilled == 5k,
 *             B.collateralAmountFilled == picked, B.accepted == false,
 *             collateral STILL in vault.
 *           - **Multi-fill consuming one borrower offer** — three
 *             sequential lender matches drain the borrower offer; the
 *             third triggers dust-close; assert B.accepted == true,
 *             residual collateral refunded.
 *           - **Dust-close pre-condition** — assert OfferClosed event
 *             fires + accepted flips when remaining < B.amount.
 *           - **Single-fill fallback when partialFillEnabled = false**
 *             — same borrower offer; one lender; assert legacy
 *             behaviour (B.accepted flips immediately, full excess
 *             collateral refunded on the single match).
 *           - **Borrower amountMax = 0 derivation** — borrower ships
 *             amountMax = 0; assert match honours the LTV-derived
 *             ceiling via `maxLendingForLtvCap(collateralMax,
 *             init-LTV cap)`. Requires effective-tier mocking.
 *           - **Borrower advanced-mode override** — borrower ships
 *             amountMax = X literal; assert match honours X (not the
 *             derived ceiling).
 *           - **MatchError paths** — AmountNoOverlap and RateNoOverlap
 *             reverts.
 *
 *         Both legs carry 18 decimals and an 8-decimal price. The
 *         lending leg (`mockERC20`) is the SetupTest $1; the collateral
 *         leg (`mockCollateralERC20`) is priced at $100 in `setUp`, so
 *         the wei-scale fixtures below (as little as 500 collateral wei
 *         against 5,000 lent) are properly collateralised under the
 *         1e18 numeraire valuation (#2419). The partial-fill arithmetic
 *         under test is in amounts, not prices, so the price changes no
 *         expected figure.
 */
contract BorrowerPartialFillTest is SetupTest {
    event CapacitySpent(uint8 indexed role, address indexed actor, uint256 cost, uint256 balanceAfter);
    event CapacityFreeTierSpent(uint8 indexed role, address indexed initiator, uint256 cost, uint256 balanceAfter);
    // ── Test users — one borrower posting the range, three lenders so
    //    multi-fill scenarios drain a single borrower offer across
    //    independent matches. The base `lender` / `borrower` from
    //    SetupTest carries pre-existing oracle / KYC / funding wired up
    //    in `setupHelper()`; we reuse it as the canonical borrower so
    //    we don't re-do that setup here.
    address lender2;
    address lender3;

    // ── Loan-init LTV cap pinned on the collateral asset by SetupTest.
    //    Mirrored here so the derivation-path test (`#5`) reads the
    //    same number and the math stays self-checking — if SetupTest
    //    ever changes its default, both this file and the math
    //    intent below must be updated in lockstep.
    uint16 constant LOAN_INIT_MAX_LTV_BPS = 8000;

    /// @dev Mirror constants from `LibVaipakam` so the in-test
    ///      assertions read in plain numbers (1e18 / 10_000 etc.)
    ///      rather than via the library indirection.
    uint256 constant ONE_TOKEN = 1 ether; // 18-decimal scaling

    function setUp() public {
        setupHelper();
        // See the contract header: $100 collateral keeps every fixture
        // inside the offer-time HF / LTV bounds.
        mockOraclePrice(mockCollateralERC20, 100e8, 8);

        // ── Phase 1 + #102 master kill-switches: every flag flipped
        //    on so the partial-fill code paths the card targets are
        //    reachable. The single-fill-fallback scenario re-disables
        //    `partialFillEnabled` in its own scope.
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();

        // ── Fund + approve two extra lenders for the multi-fill
        //    scenarios. The base `lender` user from SetupTest is
        //    already funded + approved.
        lender2 = makeAddr("lender2");
        lender3 = makeAddr("lender3");
        ERC20Mock(mockERC20).mint(lender2, 100_000 ether);
        ERC20Mock(mockERC20).mint(lender3, 100_000 ether);
        vm.prank(lender2);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender3);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);

        // ── Country / KYC for the new lenders so the sanctions +
        //    trade-allowance gates pass during `acceptOffer`.
        vm.prank(lender2);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(lender3);
        ProfileFacet(address(diamond)).setUserCountry("US");
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender2, LibVaipakam.KYCTier.Tier2);
        vm.prank(owner);
        ProfileFacet(address(diamond)).updateKYCTier(lender3, LibVaipakam.KYCTier.Tier2);
    }

    // ─────────────────────────────────────────────────────────────────
    // Helpers — keep the per-test bodies focused on assertions instead
    // of dozens of CreateOfferParams lines repeated identically.
    // ─────────────────────────────────────────────────────────────────

    /// @dev Post a borrower offer with the canonical 30-day,
    ///      mockERC20-lending-leg / mockCollateralERC20-collateral-leg
    ///      shape used across every scenario below. `amount` is the
    ///      MIN, `amountMax` the MAX, `collateralAmount` the MIN,
    ///      `collateralAmountMax` the MAX. Rate range `[rateMin,
    ///      rateMax]` mirrors the lending range.
    function _postBorrowerOffer(
        address creator,
        uint256 amountMin,
        uint256 amountMax,
        uint256 rateMin,
        uint256 rateMax,
        uint256 collateralMin,
        uint256 collateralMax
    ) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Borrower,
                lendingAsset: mockERC20,
                amount: amountMin,
                interestRateBps: rateMin,
                collateralAsset: mockCollateralERC20,
                collateralAmount: collateralMin,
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
                amountMax: amountMax,
                interestRateBpsMax: rateMax,
                collateralAmountMax: collateralMax,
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

    /// @dev Post a lender offer. Lender side is single-value per the
    ///      Range Orders Phase 1 design — `amountMax` collapses to
    ///      `amount` via auto-collapse, but we set them explicitly
    ///      here for clarity. Lender collateral is the DERIVED
    ///      requirement (the borrower's collateral leg the matcher
    ///      pulls), so the lender's `collateralAmount` is the floor
    ///      they accept.
    function _postLenderOffer(
        address creator,
        uint256 amount,
        uint256 rateMin,
        uint256 rateMax,
        uint256 collateralRequired
    ) internal returns (uint256 offerId) {
        return _postRangedLenderOffer(creator, amount, amount, rateMin, rateMax, collateralRequired);
    }

    /// @dev A lender offer with a principal RANGE `[amountMin, amountMax]`;
    ///      `collateralRequired` is the requirement at `amountMax`, pro-rated
    ///      per match (#3326).
    function _postRangedLenderOffer(
        address creator,
        uint256 amountMin,
        uint256 amount,
        uint256 rateMin,
        uint256 rateMax,
        uint256 collateralRequired
    ) internal returns (uint256 offerId) {
        vm.prank(creator);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            LibVaipakam.CreateOfferParams({
                integrator: address(0),
                lifecycleFlex: 0,
                offerType: LibVaipakam.OfferType.Lender,
                lendingAsset: mockERC20,
                amount: amountMin,
                interestRateBps: rateMin,
                collateralAsset: mockCollateralERC20,
                collateralAmount: collateralRequired,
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
                amountMax: amount,
                interestRateBpsMax: rateMax,
                collateralAmountMax: collateralRequired,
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

    // ─────────────────────────────────────────────────────────────────
    // Scenario 1 — Happy-path partial fill
    // ─────────────────────────────────────────────────────────────────

    /// @notice Borrower posts `[1_000, 10_000]` lending range at
    ///         `[500, 600]` BPS rate, with `[1500, 2000]` collateral
    ///         range. A single lender at `5_000` matches; the borrower
    ///         offer should stay OPEN (not accepted), with
    ///         `amountFilled = 5_000` and `collateralAmountFilled`
    ///         equal to the clamped collateral pick. The borrower's
    ///         residual collateral stays in vault (no refund this
    ///         match — only on dust-close).
    function test_happyPathPartialFill() public {
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 1_500,
            collateralMax: 2_000
        });
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 1_500
        });

        // Snapshot the borrower's vault collateral balance pre-match
        // — partial-fill should NOT refund here (only dust-close
        // refunds), so the post-match balance must equal pre-match.
        address borrowerVault =
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        uint256 vaultCollPre = ERC20(mockCollateralERC20).balanceOf(borrowerVault);

        // Match — kickback paid to `address(this)` as the matcher.
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);

        // ── Assertions on borrower-side state.
        LibVaipakam.Offer memory B =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(B.amountFilled, 5_000, "B.amountFilled tracks the match");
        // The range's line: 1_500 goes with 1_000 and 2_000 with 10_000, so
        // 5_000 locks 1_500 + 500 * 4_000 / 9_000, rounded up. The lender
        // asks for less.
        assertEq(B.collateralAmountFilled, 1_723, "the line's figure for the amount");
        assertFalse(B.accepted, "borrower offer stays OPEN post-partial-fill");

        // Vault balance: under partial-fill, the borrower's
        // pre-deposited `collateralAmountMax` STAYS in vault custody
        // across matches (the collateral becomes loan collateral
        // accounted to the new Loan, but the ERC20 balance the vault
        // physically holds doesn't change tick-to-tick). Only the
        // dust-close branch refunds residual collateral to the
        // borrower's wallet — the multi-fill scenario below covers
        // that transition.
        uint256 vaultCollPost = ERC20(mockCollateralERC20).balanceOf(borrowerVault);
        assertEq(
            vaultCollPost,
            vaultCollPre,
            "partial-fill keeps all collateral in vault custody"
        );
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 2 — Multi-fill draining one borrower offer + dust-close
    // ─────────────────────────────────────────────────────────────────

    /// @notice Three sequential lenders drain a single borrower offer.
    ///         The third match takes the lender remainder ⇒
    ///         `borrowerRemaining = 0 < B.amount` ⇒ dust-close fires:
    ///         `B.accepted` flips to true, residual collateral refunds
    ///         to the borrower's wallet. Covers the "multi-fill
    ///         consuming one borrower offer" + the dust-close
    ///         pre-condition assertions from card §3 together — they
    ///         exercise the same code path and splitting them would
    ///         just re-run the same setup twice.
    /// @dev #1219 review — `matchOffers` charges ONE fill at the matcher's own capacity, LAST (a
    ///      refused charge reverts the match whole), and `previewMatch` names the refusal as its last
    ///      check. This suite's matcher is the test contract.
    function test_matchOffers_ChargesTheMatchersCapacity_AndThePreviewAgrees() public {
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: 500, collateralMax: 5_000
        });
        uint256 lo1 = _postLenderOffer({creator: lender, amount: 5_000, rateMin: 500, rateMax: 600, collateralRequired: 500});
        uint256 lo2 = _postLenderOffer({creator: lender2, amount: 4_000, rateMin: 500, rateMax: 600, collateralRequired: 500});
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(lo1, bo, address(this), address(this)).errorCode),
            uint8(LibOfferMatch.MatchError.Ok),
            "straddle: the one free action covers the first match"
        );
        OfferMatchFacet(address(diamond)).matchOffers(lo1, bo);
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(lo2, bo, address(this), address(this)).errorCode),
            uint8(LibOfferMatch.MatchError.CapacityExhausted),
            "an exhausted matcher previews the refusal"
        );
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(lo2, bo, makeAddr("fresh-matcher"), makeAddr("fresh-matcher")).errorCode),
            uint8(LibOfferMatch.MatchError.Ok),
            "#2459 r2: the preview reads the NAMED matcher's bucket, not its caller's"
        );
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.ServiceCapacityExhausted.selector, role, address(this), 1e18, 0));
        OfferMatchFacet(address(diamond)).matchOffers(lo2, bo);
        vm.warp(block.timestamp + 100);
        assertGt(OfferMatchFacet(address(diamond)).matchOffers(lo2, bo), 0, "refilled: it matches");
    }

    /// @dev #2459 r4 — `matchOffers` charges through the SAME route rule its preview
    ///      reads: an aggregator adapter's match is charged to the operator bound to it
    ///      (rule 2), never the adapter contract — it charged its caller directly before,
    ///      while the preview routed — and an UNBOUND adapter's match to the
    ///      transaction's originator at the free tier (rule 4), the preview's named initiator.
    function test_matchOffers_ByAnAdapter_ChargesTheRoute_AndThePreviewAgrees() public {
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: 500, collateralMax: 5_000
        });
        uint256 lo1 = _postLenderOffer({creator: lender, amount: 5_000, rateMin: 500, rateMax: 600, collateralRequired: 500});
        uint256 lo2 = _postLenderOffer({creator: lender2, amount: 4_000, rateMin: 500, rateMax: 600, collateralRequired: 500});
        uint8 role = uint8(LibVaipakam.ServiceCapacityRole.Solver);
        ServiceCapacityFacet(address(diamond)).setCapacityCurve(role, 1e18, 1e16, 100e18, 1e18);
        address adapter = makeAddr("adapter-matcher");
        address operator = makeAddr("adapter-operator");
        TestMutatorFacet(address(diamond)).setAggregatorAdapterRaw(adapter, operator);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacitySpent(role, operator, 1e18, 0); // the bound operator's one free action
        vm.prank(adapter);
        OfferMatchFacet(address(diamond)).matchOffers(lo1, bo);
        assertFalse(
            ServiceCapacityFacet(address(diamond)).getCapacityBucket(role, adapter).seen, "the adapter is never charged"
        );
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(lo2, bo, adapter, makeAddr("any-origin")).errorCode),
            uint8(LibOfferMatch.MatchError.CapacityExhausted),
            "the preview reads the bound operator's bucket too"
        );
        // Unbound: the originator's free tier, which the preview names.
        TestMutatorFacet(address(diamond)).setAggregatorAdapterRaw(adapter, address(0));
        address origin = makeAddr("match-origin");
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(lo2, bo, adapter, origin).errorCode),
            uint8(LibOfferMatch.MatchError.Ok),
            "straddle: a fresh originator's free action covers it"
        );
        vm.expectEmit(true, true, false, true, address(diamond));
        emit CapacityFreeTierSpent(role, origin, 1e18, 0);
        vm.prank(adapter, origin);
        OfferMatchFacet(address(diamond)).matchOffers(lo2, bo);
    }

    function test_multiFillDrainsBorrower_dustCloseFires() public {
        // Borrower with a wide lending range so three small lender
        // amounts can sum to it, and a wide collateral range so each
        // match locks the borrower's floor (500) without depleting
        // the deposit prematurely.
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });

        // Three lenders, each at a different lending size — combined
        // they exhaust the borrower's `amountMax` to the wei.
        uint256 lenderOfferId1 = _postLenderOffer({
            creator: lender,
            amount: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        uint256 lenderOfferId2 = _postLenderOffer({
            creator: lender2,
            amount: 4_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        uint256 lenderOfferId3 = _postLenderOffer({
            creator: lender3,
            amount: 1_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });

        // Capture the pre-match free balance and wallet for the dust-refund
        // check (#3744: an offer's refund goes to its holder's vault).
        uint256 borrowerFreePre =
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0);
        uint256 borrowerWalletPre =
            ERC20(mockCollateralERC20).balanceOf(borrower);

        // ── Match 1: B.amountFilled = 5_000; remaining 5_000 ≥
        //    B.amount=1_000 → no dust close yet.
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId1, borrowerOfferId);
        LibVaipakam.Offer memory b1 =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(b1.amountFilled, 5_000, "match 1: amountFilled = 5_000");
        assertFalse(b1.accepted, "match 1: borrower still OPEN");

        // ── Match 2: B.amountFilled = 9_000; remaining 1_000 == B.amount
        //    → NOT strictly less than the per-match minimum, so no
        //    dust close. Borrower stays open by the design's exact
        //    inequality (`borrowerRemaining < B.amount`).
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId2, borrowerOfferId);
        LibVaipakam.Offer memory b2 =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(b2.amountFilled, 9_000, "match 2: amountFilled = 9_000");
        assertFalse(b2.accepted, "match 2: remaining == amount, no dust yet");

        // ── Match 3: B.amountFilled = 10_000; remaining 0 < 1_000 →
        //    dust close (`FullyFilled` branch).
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId3, borrowerOfferId);
        LibVaipakam.Offer memory b3 =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(b3.amountFilled, 10_000, "match 3: amountFilled = max");
        assertTrue(b3.accepted, "match 3: dust-close flips accepted");
        // On the range's line (500 with 1_000, 5_000 with 10_000) the three
        // amounts lock 2_500, 2_000 and 500: all that was stated.
        assertEq(b3.collateralAmountFilled, 5_000, "2_500 + 2_000 + 500");

        // Nothing is left to free, and nothing is paid to the wallet
        // (#3744, the payout rule).
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(borrower, mockCollateralERC20, 0)
                - borrowerFreePre,
            0,
            "the whole statement is locked"
        );
        assertEq(ERC20(mockCollateralERC20).balanceOf(borrower), borrowerWalletPre, "no wallet payment");
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 3 — Single-fill fallback when partialFillEnabled = false
    // ─────────────────────────────────────────────────────────────────

    /// @notice With the master kill-switch OFF, a borrower offer is
    ///         single-fill — the first match flips `B.accepted = true`
    ///         and the full excess collateral (`collateralAmountMax -
    ///         pick`) refunds to the borrower's wallet in the SAME
    ///         match. This is the legacy #164 / #167 path the kill-
    ///         switch fell back to before #102 lifted the deferral.
    function test_singleFillFallbackWhenPartialFillDisabled() public {
        // Re-disable the master flag within this test's scope.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(false);

        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });

        uint256 borrowerWalletPre =
            ERC20(mockCollateralERC20).balanceOf(borrower);

        // Note: matchOffers itself is gated on `partialFillEnabled`
        // (master kill-switch reverts FunctionDisabled(3) when OFF).
        // The "single-fill fallback when off" the card scopes is the
        // *behaviour matchOffers would exhibit if it ran* — which
        // can't be exercised through `matchOffers` while the
        // kill-switch is the gate. Re-enable just to drive one match
        // through, then assert the fallback shape works.
        //
        // The single-fill fallback that actually lives in the code
        // post-#102 is the `if (!s.protocolCfg.partialFillEnabled)`
        // branch inside `matchOffers` AFTER the kill-switch check.
        // Today's `matchOffers` reverts before that branch fires
        // (the kill-switch is the OUTER gate). The legacy single-fill
        // path is what `acceptOffer` exercises directly without going
        // through `matchOffers`. Re-flip to OFF the test verifies
        // matchOffers itself stays gated.
        vm.expectRevert(
            abi.encodeWithSignature("FunctionDisabled(uint8)", uint8(3))
        );
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);

        // Wallet balance is unchanged because the reverted call
        // doesn't move funds.
        uint256 borrowerWalletPost =
            ERC20(mockCollateralERC20).balanceOf(borrower);
        assertEq(borrowerWalletPost, borrowerWalletPre, "no fund movement on revert");
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 4 — Borrower advanced-mode override (explicit amountMax)
    // ─────────────────────────────────────────────────────────────────

    /// @notice Borrower ships `amountMax = 8_000` literal (not 0).
    ///         The matcher honours the explicit ceiling — the LTV-
    ///         derived `maxLendingForLtvCap` value never runs because
    ///         the `amountMax = 0` fallback branch is gated on the
    ///         storage slot being zero. Asserted indirectly by
    ///         checking the storage slot post-create.
    function test_borrowerAdvancedModeOverride() public {
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 8_000,         // explicit, not auto-derived
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });

        LibVaipakam.Offer memory B =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(B.amountMax, 8_000, "explicit amountMax stored verbatim");
        assertEq(B.amount, 1_000, "amount (min) stored verbatim");

        // A matching lender at 7_000 (within the [min=1_000,
        // max=8_000] range) should succeed.
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 7_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
        LibVaipakam.Offer memory bPost =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(bPost.amountFilled, 7_000, "match landed at lender amount");
        assertFalse(bPost.accepted, "1_000 remaining >= B.amount; still open");
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 5 — Borrower amountMax = 0 derivation
    // ─────────────────────────────────────────────────────────────────

    /// @notice **Permanent skip post-#183** (Canonical Limit-Order
    ///         Phase 2 — design doc §5). The borrower `amountMax = 0`
    ///         GTC derivation path was REJECTED as a design direction.
    ///         Phase 2 chose the alternate path: storage always holds
    ///         explicit non-zero values (the new
    ///         `AmountMaxMustBePositive` invariant enforces this at
    ///         create time), and the borrower's effective ceiling is
    ///         computed by the FRONTEND at offer-create time (oracle
    ///         × tier-LTV) rather than on-chain at match time.
    ///
    ///         Concrete changes that lock this in:
    ///         - `OfferCreateFacet._writeOfferPrincipalFields` rejects
    ///           `params.amountMax == 0` with `AmountMaxMustBePositive`.
    ///         - `LibOfferMatch._effBorrowerAmountMax` was DELETED
    ///           (the derivation that was the test's target).
    ///         - `OfferMatchFacet.matchOffers` post-block reads
    ///           `bm.amountMax` directly — no GTC sentinel path.
    ///
    ///         The test stays as a future-proofing assertion that the
    ///         derivation path remains deleted. If a future PR re-adds
    ///         on-chain derivation (e.g., a Phase 3 rethink), this
    ///         test should be updated to assert the new path's
    ///         behaviour rather than just skip.
    ///
    ///         See `docs/DesignsAndPlans/CanonicalLimitOrderPhase2Design.md`
    ///         §5 (the dropped derivation) for the full rationale.
    function test_borrowerAmountMaxZeroDerivation() public {
        vm.skip(
            true,
            "Permanent skip: #183 deleted the derivation path. Storage now always holds amountMax > 0 (enforced via AmountMaxMustBePositive); frontend derives the ceiling client-side. See test docstring + design doc Section 5."
        );
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 6 — MatchError: AmountNoOverlap
    // ─────────────────────────────────────────────────────────────────

    /// @notice Lender amount sits OUTSIDE the borrower's lending
    ///         range — preview returns `AmountNoOverlap`,
    ///         `matchOffers` reverts the typed facet error.
    function test_matchErrorAmountNoOverlap() public {
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });
        // Lender wants to lend MORE than the borrower can take —
        // outside [1_000, 5_000].
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });

        // previewMatch surfaces the structured error.
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lenderOfferId, borrowerOfferId, address(this), address(this));
        assertEq(
            uint8(r.errorCode),
            uint8(LibOfferMatch.MatchError.AmountNoOverlap),
            "preview reports AmountNoOverlap"
        );

        // matchOffers maps it to a typed revert.
        vm.expectRevert(abi.encodeWithSignature("AmountNoOverlap()"));
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 7 — MatchError: RateNoOverlap
    // ─────────────────────────────────────────────────────────────────

    /// @notice Borrower's rate ceiling sits BELOW the lender's rate
    ///         floor — no rate the matcher can pick satisfies both
    ///         sides. Preview returns `RateNoOverlap`, matchOffers
    ///         reverts.
    function test_matchErrorRateNoOverlap() public {
        // Borrower will accept rates in [400, 500] BPS — wants
        // cheap money.
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 5_000,
            rateMin: 400,
            rateMax: 500,
            collateralMin: 500,
            collateralMax: 5_000
        });
        // Lender wants at least 600 BPS — above borrower's max.
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 2_000,
            rateMin: 600,
            rateMax: 700,
            collateralRequired: 500
        });

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lenderOfferId, borrowerOfferId, address(this), address(this));
        assertEq(
            uint8(r.errorCode),
            uint8(LibOfferMatch.MatchError.RateNoOverlap),
            "preview reports RateNoOverlap"
        );

        vm.expectRevert(abi.encodeWithSignature("RateNoOverlap()"));
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
    }

    // ─────────────────────────────────────────────────────────────────
    // #2727 — a match binds both parties to the loan's lifecycle terms
    // ─────────────────────────────────────────────────────────────────

    /// @dev Rewrite one stored offer's lifecycle terms, so each case varies
    ///      exactly one term against otherwise identical offers.
    function _setTerms(uint256 offerId, bool fullTerm, bool partialRepay) internal {
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(offerId);
        o.useFullTermInterest = fullTerm;
        o.allowsPartialRepay = partialRepay;
        TestMutatorFacet(address(diamond)).setOffer(offerId, o);
    }

    function _pairForTerms() internal returns (uint256 lenderOfferId, uint256 borrowerOfferId) {
        borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });
        lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 2_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
    }

    function _assertTermsMismatch(uint256 lenderOfferId, uint256 borrowerOfferId) internal {
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lenderOfferId, borrowerOfferId, address(this), address(this));
        assertEq(
            uint8(r.errorCode),
            uint8(LibOfferMatch.MatchError.LifecycleTermsMismatch),
            "preview reports LifecycleTermsMismatch"
        );
        vm.expectRevert(abi.encodeWithSignature("LifecycleTermsMismatch()"));
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
    }

    function test_matchErrorLifecycleTerms_interestModeDiffers() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setTerms(bo, true, false); // borrower full-term, lender pro-rata
        _assertTermsMismatch(lo, bo);
    }

    function test_matchErrorLifecycleTerms_partialRepayDiffers() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setTerms(bo, false, true); // borrower allows partial repay, lender does not
        _assertTermsMismatch(lo, bo);
    }

    function test_matchErrorLifecycleTerms_prepayListingDiffers() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(bo);
        o.allowsPrepayListing = !o.allowsPrepayListing;
        TestMutatorFacet(address(diamond)).setOffer(bo, o);
        _assertTermsMismatch(lo, bo);
    }

    function test_matchErrorLifecycleTerms_cadenceDiffers() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(bo);
        o.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        TestMutatorFacet(address(diamond)).setOffer(bo, o);
        _assertTermsMismatch(lo, bo);
    }

    /// @dev An ERC-20 loan never reads `prepayAsset`, so a differing
    ///      placeholder there must not block the match.
    function test_matchLifecycleTerms_erc20IgnoresPrepayAsset() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(bo);
        o.prepayAsset = address(0xBEEF);
        TestMutatorFacet(address(diamond)).setOffer(bo, o);
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "ERC-20 match ignores prepayAsset");
    }

    function test_matchLifecycleTerms_agreeingTermsMatchAndReachTheLoan() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setTerms(bo, true, true);
        _setTerms(lo, true, true);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertTrue(loan.useFullTermInterest, "loan carries the agreed interest model");
        assertTrue(loan.allowsPartialRepay, "loan carries the agreed partial-repay term");
    }

    // ─────────────────────────────────────────────────────────────────
    // #3621 — a lender may take partial repay and the prepay listing
    // "either way" (`Offer.lifecycleFlex`); the loan then takes the
    // borrower's choice. Interest mode and cadence stay exact.
    // ─────────────────────────────────────────────────────────────────

    /// @dev The canonical lender offer of `_pairForTerms`, posted through
    ///      `createOffer` with `flex` and the given asset type / side, so the
    ///      admission rule runs for real.
    function _flexParams(uint8 flex, LibVaipakam.OfferType side)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p = LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: flex,
            offerType: side,
            lendingAsset: mockERC20,
            amount: 2_000,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 500,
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
            amountMax: 2_000,
            interestRateBpsMax: 600,
            collateralAmountMax: side == LibVaipakam.OfferType.Lender ? 500 : 5_000,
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
        });
    }

    function _pairWithFlex(uint8 flex) internal returns (uint256 lo, uint256 bo) {
        bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 5_000, rateMin: 500, rateMax: 600,
            collateralMin: 500, collateralMax: 5_000
        });
        vm.prank(lender);
        lo = LibTestOfferPost.poster().createOffer(address(diamond), 
            _flexParams(flex, LibVaipakam.OfferType.Lender), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), lo);
    }

    function _setPrepay(uint256 offerId, bool allows) internal {
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(offerId);
        o.allowsPrepayListing = allows;
        TestMutatorFacet(address(diamond)).setOffer(offerId, o);
    }

    function test_3621_flexIsStoredOnTheLenderOffer() public {
        (uint256 lo,) = _pairWithFlex(3);
        assertEq(OfferCancelFacet(address(diamond)).getOffer(lo).lifecycleFlex, 3, "stored");
    }

    function test_3621_eitherPartialRepayTakesTheBorrowersYes() public {
        (uint256 lo, uint256 bo) = _pairWithFlex(LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY);
        _setTerms(bo, false, true); // borrower asks for partial repay; lender offer says no, but either
        assertEq(uint8(_preview(lo, bo).errorCode), uint8(LibOfferMatch.MatchError.Ok), "preview agrees");
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertTrue(LoanFacet(address(diamond)).getLoanDetails(loanId).allowsPartialRepay, "loan takes the borrower's yes");
    }

    function test_3621_eitherPartialRepayTakesTheBorrowersNo() public {
        (uint256 lo, uint256 bo) = _pairWithFlex(LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY);
        _setTerms(lo, false, true); // the lender's own value is yes; the borrower's is no
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertFalse(LoanFacet(address(diamond)).getLoanDetails(loanId).allowsPartialRepay, "loan takes the borrower's no");
    }

    function test_3621_eitherPrepayListingTakesTheBorrowersChoice() public {
        (uint256 lo, uint256 bo) = _pairWithFlex(LibVaipakam.LIFECYCLE_FLEX_PREPAY_LISTING);
        _setPrepay(bo, true);
        assertEq(uint8(_preview(lo, bo).errorCode), uint8(LibOfferMatch.MatchError.Ok), "preview agrees");
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertTrue(LoanFacet(address(diamond)).getLoanDetails(loanId).allowsPrepayListing, "loan takes the borrower's choice");
    }

    /// @dev Each bit covers only its own option.
    function test_3621_eachBitCoversOnlyItsOption() public {
        (uint256 lo, uint256 bo) = _pairWithFlex(LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY);
        _setPrepay(bo, true);
        _assertTermsMismatch(lo, bo);
        (lo, bo) = _pairWithFlex(LibVaipakam.LIFECYCLE_FLEX_PREPAY_LISTING);
        _setTerms(bo, false, true);
        _assertTermsMismatch(lo, bo);
    }

    /// @dev Interest mode and cadence stay exact whatever the lender marks.
    function test_3621_flexLeavesInterestModeAndCadenceExact() public {
        uint8 both = LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY | LibVaipakam.LIFECYCLE_FLEX_PREPAY_LISTING;
        (uint256 lo, uint256 bo) = _pairWithFlex(both);
        _setTerms(bo, true, false);
        _assertTermsMismatch(lo, bo);
        (lo, bo) = _pairWithFlex(both);
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(bo);
        o.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.Monthly;
        TestMutatorFacet(address(diamond)).setOffer(bo, o);
        _assertTermsMismatch(lo, bo);
    }

    /// @dev The marks are the lender's alone: on the borrower's side they
    ///      would decide nothing, so a matcher reading them must not.
    function test_3621_borrowerFlexIsIgnoredByTheMatch() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(bo);
        o.lifecycleFlex = LibVaipakam.LIFECYCLE_FLEX_MASK;
        o.allowsPartialRepay = true;
        TestMutatorFacet(address(diamond)).setOffer(bo, o);
        _assertTermsMismatch(lo, bo);
    }

    function test_3621_borrowerOfferCannotCarryFlex() public {
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSignature("LifecycleFlexNotAllowed()"));
        LibTestOfferPost.poster().createOffer(address(diamond), 
            _flexParams(LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY, LibVaipakam.OfferType.Borrower), type(uint64).max
        );
    }

    function test_3621_unknownBitsAreRefused() public {
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSignature("LifecycleFlexUnknownBits(uint8)", uint8(8)));
        LibTestOfferPost.poster().createOffer(address(diamond), _flexParams(8, LibVaipakam.OfferType.Lender), type(uint64).max);
    }

    // ─────────────────────────────────────────────────────────────────
    // #3326 — the match lends the largest amount both offers accept
    // ─────────────────────────────────────────────────────────────────

    function _preview(uint256 lo, uint256 bo) internal view returns (LibOfferMatch.MatchResult memory) {
        return MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
    }

    /// @notice Two overlapping ranges with ample collateral fill the top of
    ///         the window in one match: 8,000 here, where the midpoint rule
    ///         lent 4,500 and left the rest to further matches.
    function test_3326_matchFillsTheLargestAmountBothAccept() public {
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 8_000, rateMin: 500, rateMax: 600,
            collateralMin: 500, collateralMax: 5_000
        });
        uint256 lo = _postRangedLenderOffer(lender, 1_000, 10_000, 500, 600, 3_000);

        LibOfferMatch.MatchResult memory r = _preview(lo, bo);
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "matchable");
        assertEq(r.matchAmount, 8_000, "the borrower's whole remaining request");
        assertEq(r.matchRateBps, 550, "the rate stays at the midpoint");

        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).principal, r.matchAmount, "executed as previewed");
        assertTrue(OfferCancelFacet(address(diamond)).getOffer(bo).accepted, "borrower offer filled in one match");
        assertEq(OfferCancelFacet(address(diamond)).getOffer(lo).amountFilled, 8_000, "lender keeps 2,000 open");
    }

    /// @notice The lender takes an amount only with its pro-rated collateral
    ///         covered, so the top of the window is capped at the most the
    ///         borrower's collateral covers: 3,000 at 5,000-per-10,000 covers
    ///         6,001 (requirement 3,000, rounded down), not the 10,000 window top.
    function test_3326_matchCapsTheAmountAtTheBorrowersCollateral() public {
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: 1_500, collateralMax: 3_000
        });
        uint256 lo = _postRangedLenderOffer(lender, 1_000, 10_000, 500, 600, 5_000);

        LibOfferMatch.MatchResult memory r = _preview(lo, bo);
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "matchable");
        assertEq(r.matchAmount, 6_001, "largest amount the collateral covers");
        assertEq(r.reqCollateral, 3_000, "the borrower's whole collateral ceiling");

        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.principal, 6_001, "executed as previewed");
        assertEq(loan.collateralAmount, 3_000, "locks what the requirement asks");
    }

    /// @notice A borrower whose collateral cannot cover even the larger
    ///         minimum is refused for collateral, never matched below a
    ///         minimum.
    function test_3326_collateralShortOfTheMinimumIsRefused() public {
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: 1_500, collateralMax: 3_000
        });
        uint256 lo = _postRangedLenderOffer(lender, 8_000, 10_000, 500, 600, 5_000);

        assertEq(
            uint8(_preview(lo, bo).errorCode),
            uint8(LibOfferMatch.MatchError.CollateralBelowRequired),
            "6,001 coverable is below the lender's 8,000 minimum"
        );
        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    /// @notice Codex #3591 r1 — the largest amount must also pass the
    ///         initiation risk gate. A lender whose requirement sits exactly
    ///         at the gate's floor rounds DOWN (pro-rated) while the gate
    ///         rounds UP, so the top amount the borrower's collateral covers
    ///         for the lender can sit one step above what the gate admits.
    ///         The match now also caps the amount at what that collateral
    ///         supports under the gate, and locks at least the gate's floor,
    ///         so every collateral level that covers the minimum matches —
    ///         where an uncapped pick was refused for HF.
    function test_3326_largestAmountAlsoPassesTheInitRiskGate() public {
        (uint256 reqAtMax,,) = RiskPreviewFacet(address(diamond)).initRiskBounds(
            mockERC20, mockCollateralERC20, 10_000, 0
        );
        (uint256 reqAtMin,,) = RiskPreviewFacet(address(diamond)).initRiskBounds(
            mockERC20, mockCollateralERC20, 1_000, 0
        );
        assertGt(reqAtMax, 2 * reqAtMin, "room for two fills");
        // The borrower posts the whole window backed at the gate's floor.
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: reqAtMin, collateralMax: reqAtMax
        });
        // A lender whose requirement sits exactly at the gate's ratio: its
        // pro-rated requirement rounds DOWN, the gate's floor rounds UP.
        uint256 lo = _postRangedLenderOffer(lender, 1_000, 10_000, 500, 600, reqAtMax);

        uint256 boundByRisk;
        uint256 matched;
        uint256 stride = (reqAtMax - 2 * reqAtMin) / 97 + 1;
        for (uint256 r1 = reqAtMin; r1 + reqAtMin <= reqAtMax; r1 += stride) {
            uint256 snap = vm.snapshotState();
            // A first fill of 1,000 against a greedier requirement leaves the
            // borrower less collateral per remaining unit than the gate's ratio.
            uint256 greedy = _postRangedLenderOffer(lender, 1_000, 1_000, 500, 600, r1);
            OfferMatchFacet(address(diamond)).matchOffers(greedy, bo);
            uint256 avail = reqAtMax - OfferCancelFacet(address(diamond)).getOffer(bo).collateralAmountFilled;

            LibOfferMatch.MatchResult memory r = _preview(lo, bo);
            assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "every covering collateral level matches");
            (uint256 floorAt,,) = RiskPreviewFacet(address(diamond)).initRiskBounds(
                mockERC20, mockCollateralERC20, r.matchAmount, 0
            );
            assertGe(r.reqCollateral, floorAt, "locks at least the gate's floor");
            assertLe(r.reqCollateral, avail, "within the borrower's remaining collateral");
            // The largest amount the lender's rounded-down requirement covers.
            uint256 lenderCovers = ((avail + 1) * 10_000 - 1) / reqAtMax;
            if (r.matchAmount < lenderCovers && r.matchAmount < 9_000) boundByRisk++;
            uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
            assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).principal, r.matchAmount, "executed as previewed");
            matched++;
            vm.revertToState(snap);
        }
        assertGt(matched, 0, "the sweep covered at least one level");
        assertGt(boundByRisk, 0, "the gate's bound, not the lender's, set the amount somewhere");
    }


    // ─────────────────────────────────────────────────────────────────
    // What a part of a request locks: what the borrower stated
    // ─────────────────────────────────────────────────────────────────

    /// @dev A request for 1,000 to 10,000 that states one collateral figure.
    function _oneFigureRequest(uint256 collateral) internal returns (uint256) {
        return _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: collateral, collateralMax: collateral
        });
    }

    function _matchedCollateral(uint256 lo, uint256 bo) internal returns (uint256) {
        LibOfferMatch.MatchResult memory r = _preview(lo, bo);
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "matchable");
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        uint256 locked = LoanFacet(address(diamond)).getLoanDetails(loanId).collateralAmount;
        assertEq(locked, r.reqCollateral, "locked as previewed");
        return locked;
    }

    /// @notice Each part locks its share of what is left, rounded up, and the
    ///         last part takes the rest, whatever smaller figure each lender
    ///         asked. The parts add up to exactly what was stated.
    function test_oneFigure_eachPartLocksItsShareAndTheLastTheRest() public {
        uint256 bo = _oneFigureRequest(3_001);
        assertEq(_matchedCollateral(_postLenderOffer(lender, 4_000, 500, 600, 500), bo), 1_201, "3,001 * 4/10, up");
        assertEq(_matchedCollateral(_postLenderOffer(lender2, 5_000, 500, 600, 500), bo), 1_500, "1,800 * 5/6");
        assertEq(_matchedCollateral(_postLenderOffer(lender3, 1_000, 500, 600, 100), bo), 300, "all that is left");
        LibVaipakam.Offer memory b = OfferCancelFacet(address(diamond)).getOffer(bo);
        assertTrue(b.accepted, "filled");
        assertEq(b.collateralAmountFilled, 3_001, "the whole statement");
    }

    /// @notice A part that leaves less than the request's own least amount
    ///         ends the request, so it is the last part and takes everything.
    function test_oneFigure_thePartThatEndsTheRequestTakesTheRest() public {
        uint256 bo = _oneFigureRequest(3_001);
        assertEq(_matchedCollateral(_postLenderOffer(lender, 9_500, 500, 600, 500), bo), 3_001, "500 left is no part");
        assertTrue(OfferCancelFacet(address(diamond)).getOffer(bo).accepted, "ended");
    }

    /// @notice A lender who asks more than the part's share is refused, though
    ///         the whole request holds enough: the rest belongs to the parts
    ///         still to come.
    function test_oneFigure_shareUnderTheLendersAskIsRefused() public {
        uint256 bo = _oneFigureRequest(3_001);
        uint256 lo = _postLenderOffer(lender, 4_000, 500, 600, 1_202);
        assertEq(uint8(_preview(lo, bo).errorCode), uint8(LibOfferMatch.MatchError.CollateralBelowRequired));
        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertEq(_matchedCollateral(_postLenderOffer(lender2, 4_000, 500, 600, 1_201), bo), 1_201, "the share itself");
    }

    /// @notice An edit after a part filled changes only the parts to come: they
    ///         share what the new figures leave.
    function test_oneFigure_editAfterAPartSharesWhatIsLeftNow() public {
        uint256 bo = _oneFigureRequest(3_000);
        assertEq(_matchedCollateral(_postLenderOffer(lender, 4_000, 500, 600, 500), bo), 1_200);
        vm.prank(borrower);
        OfferMutateFacet(address(diamond)).setOfferCollateral(bo, 4_200, 4_200, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), bo);
        assertEq(_matchedCollateral(_postLenderOffer(lender2, 2_000, 500, 600, 500), bo), 1_000, "3,000 left, 2/6 of it");
        vm.prank(borrower);
        OfferMutateFacet(address(diamond)).setOfferAmount(bo, 1_000, 8_000, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), bo);
        assertEq(_matchedCollateral(_postLenderOffer(lender3, 1_000, 500, 600, 500), bo), 1_000, "2,000 left, half of it");
    }

    /// @notice A stated range: a lender who asks more than the line gets it up
    ///         to the range's higher figure, and none above it.
    function test_range_lendersAskIsMetUpToTheHigherFigure() public {
        uint256 bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 10_000, rateMin: 500, rateMax: 600,
            collateralMin: 1_500, collateralMax: 2_000
        });
        assertEq(
            uint8(_preview(_postLenderOffer(lender2, 5_000, 500, 600, 2_001), bo).errorCode),
            uint8(LibOfferMatch.MatchError.CollateralBelowRequired),
            "more than the range allows"
        );
        assertEq(_matchedCollateral(_postLenderOffer(lender, 5_000, 500, 600, 1_900), bo), 1_900, "over the 1,723 line");
    }

    // ─────────────────────────────────────────────────────────────────
    // A match held to the figures on the screen ("take the rest")
    // ─────────────────────────────────────────────────────────────────

    /// @dev A request partly filled, and the offer a lender posts for its rest
    ///      with the loan their screen showed.
    function _restOfARequest()
        internal
        returns (uint256 bo, uint256 lo, OfferMatchFacet.ShownLoan memory shown)
    {
        bo = _oneFigureRequest(3_000);
        OfferMatchFacet(address(diamond)).matchOffers(_postLenderOffer(lender, 4_000, 500, 600, 500), bo);
        lo = _postRangedLenderOffer(lender2, 1_000, 6_000, 500, 600, 1_800);
        shown = OfferMatchFacet.ShownLoan({principal: 6_000, rateBps: 550, collateral: 1_800, durationDays: 30});
    }

    function test_matchAsShown_opensTheLoanShown() public {
        (uint256 bo, uint256 lo, OfferMatchFacet.ShownLoan memory shown) = _restOfARequest();
        vm.prank(lender2);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffersAsShown(lo, bo, shown);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.principal, 6_000);
        assertEq(loan.interestRateBps, 550);
        assertEq(loan.collateralAmount, 1_800);
        assertTrue(OfferCancelFacet(address(diamond)).getOffer(bo).accepted, "the rest is taken");
    }

    /// @notice Somebody took a part in between: the match does not run and the
    ///         posted offer stays open and whole.
    function test_matchAsShown_refusedWhenSomebodyTookAPartFirst() public {
        (uint256 bo, uint256 lo, OfferMatchFacet.ShownLoan memory shown) = _restOfARequest();
        OfferMatchFacet(address(diamond)).matchOffers(_postLenderOffer(lender3, 2_000, 500, 600, 600), bo);

        OfferMatchFacet.ShownLoan memory actual =
            OfferMatchFacet.ShownLoan({principal: 4_000, rateBps: 550, collateral: 1_200, durationDays: 30});
        vm.expectRevert(abi.encodeWithSelector(OfferMatchFacet.MatchDiffersFromShown.selector, shown, actual));
        vm.prank(lender2);
        OfferMatchFacet(address(diamond)).matchOffersAsShown(lo, bo, shown);

        LibVaipakam.Offer memory posted = OfferCancelFacet(address(diamond)).getOffer(lo);
        assertFalse(posted.accepted, "still open");
        assertEq(posted.amountFilled, 0, "nothing of it filled");
        vm.prank(lender2);
        OfferCancelFacet(address(diamond)).cancelOffer(lo);
    }

    /// @notice Each figure alone refuses the match.
    function test_matchAsShown_everyFigureIsHeld() public {
        (uint256 bo, uint256 lo, OfferMatchFacet.ShownLoan memory actual) = _restOfARequest();
        for (uint256 i; i < 4; ++i) {
            OfferMatchFacet.ShownLoan memory shown = OfferMatchFacet.ShownLoan({
                principal: actual.principal + (i == 0 ? 1 : 0),
                rateBps: actual.rateBps + (i == 1 ? 1 : 0),
                collateral: actual.collateral + (i == 2 ? 1 : 0),
                durationDays: actual.durationDays + (i == 3 ? 1 : 0)
            });
            vm.expectRevert(abi.encodeWithSelector(OfferMatchFacet.MatchDiffersFromShown.selector, shown, actual));
            OfferMatchFacet(address(diamond)).matchOffersAsShown(lo, bo, shown);
        }
    }

    // ─────────────────────────────────────────────────────────────────
    // #3615 — a pro-rata pair admits a borrower term inside the lender's
    // ─────────────────────────────────────────────────────────────────

    function _setDuration(uint256 offerId, uint256 days_) internal {
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(offerId);
        o.durationDays = days_;
        TestMutatorFacet(address(diamond)).setOffer(offerId, o);
    }

    function _assertDurationMismatch(uint256 lo, uint256 bo) internal {
        assertEq(
            uint8(_preview(lo, bo).errorCode),
            uint8(LibOfferMatch.MatchError.DurationMismatch),
            "preview reports DurationMismatch"
        );
        vm.expectRevert(abi.encodeWithSignature("DurationMismatch()"));
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    /// @notice Both pro-rata (the fixture's default): a 20-day request
    ///         matches a 30-day lender and the loan runs the borrower's 20.
    function test_3615_proRataShorterBorrowerTermMatches() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setDuration(bo, 20);
        assertEq(uint8(_preview(lo, bo).errorCode), uint8(LibOfferMatch.MatchError.Ok), "matchable");
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.durationDays, 20, "the loan runs the borrower's term");
        assertFalse(loan.useFullTermInterest, "pro-rata loan");
    }

    /// @notice A borrower is never given a shorter term than it asked for.
    function test_3615_proRataLongerBorrowerTermRefused() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setDuration(bo, 31);
        _assertDurationMismatch(lo, bo);
    }

    /// @notice On full-term interest the term is a price term: equal or refused.
    function test_3615_fullTermStillNeedsEqualTerms() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setTerms(lo, true, false);
        _setTerms(bo, true, false);
        _setDuration(bo, 20);
        _assertDurationMismatch(lo, bo);
    }

    /// @notice A mixed-mode pair with different terms keeps the duration refusal.
    function test_3615_mixedModeDifferentTermsRefused() public {
        (uint256 lo, uint256 bo) = _pairForTerms();
        _setTerms(lo, true, false);
        _setDuration(bo, 20);
        _assertDurationMismatch(lo, bo);
    }

    /// @notice One ranged pro-rata lender offer filled by two requests with
    ///         different shorter terms: two loans, each on its own term.
    function test_3615_rangedLenderFilledAcrossShorterTerms() public {
        uint256 lo = _postRangedLenderOffer(lender, 1_000, 10_000, 500, 600, 3_000);
        uint256 b20 = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 3_000, rateMin: 500, rateMax: 600,
            collateralMin: 900, collateralMax: 5_000
        });
        uint256 b10 = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 3_000, rateMin: 500, rateMax: 600,
            collateralMin: 900, collateralMax: 5_000
        });
        _setDuration(b20, 20);
        _setDuration(b10, 10);
        uint256 loanA = OfferMatchFacet(address(diamond)).matchOffers(lo, b20);
        uint256 loanB = OfferMatchFacet(address(diamond)).matchOffers(lo, b10);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanA).durationDays, 20, "first loan on its term");
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanB).durationDays, 10, "second loan on its term");
        assertEq(OfferCancelFacet(address(diamond)).getOffer(lo).durationDays, 30, "the lender offer keeps its term");
    }

    // ─────────────────────────────────────────────────────────────────
    // "This term or shorter" — a full-term lender offer's opt-in
    // ─────────────────────────────────────────────────────────────────

    /// @dev A full-term-interest lender offer marked "this term or shorter",
    ///      posted through `createOffer` so the admission rule runs, and a
    ///      full-term borrower request of `borrowerDays`.
    function _shorterTermPair(uint256 borrowerDays) internal returns (uint256 lo, uint256 bo) {
        bo = _postBorrowerOffer({
            creator: borrower, amountMin: 1_000, amountMax: 5_000, rateMin: 500, rateMax: 600,
            collateralMin: 500, collateralMax: 5_000
        });
        _setTerms(bo, true, false);
        _setDuration(bo, borrowerDays);
        LibVaipakam.CreateOfferParams memory p =
            _flexParams(LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM, LibVaipakam.OfferType.Lender);
        p.useFullTermInterest = true;
        vm.prank(lender);
        lo = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), lo);
    }

    /// @notice A 20-day full-term request matches a 30-day full-term lender
    ///         offer that opted in; the loan runs 20 days on full-term interest.
    function test_shorterTerm_fullTermShorterRequestMatches() public {
        (uint256 lo, uint256 bo) = _shorterTermPair(20);
        assertEq(uint8(_preview(lo, bo).errorCode), uint8(LibOfferMatch.MatchError.Ok), "preview agrees");
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.durationDays, 20, "the loan runs the borrower's term");
        assertTrue(loan.useFullTermInterest, "full-term loan");
        assertEq(OfferCancelFacet(address(diamond)).getOffer(lo).durationDays, 30, "the lender offer keeps its term");
    }

    /// @notice The same term still matches; a longer request never does.
    function test_shorterTerm_equalMatchesLongerRefused() public {
        (uint256 lo, uint256 bo) = _shorterTermPair(30);
        assertEq(uint8(_preview(lo, bo).errorCode), uint8(LibOfferMatch.MatchError.Ok), "equal term");
        (lo, bo) = _shorterTermPair(31);
        _assertDurationMismatch(lo, bo);
    }

    /// @notice The mark does not bridge interest modes: a pro-rata request
    ///         with a shorter term is refused by the term rule.
    function test_shorterTerm_proRataRequestRefused() public {
        (uint256 lo, uint256 bo) = _shorterTermPair(20);
        _setTerms(bo, false, false);
        _assertDurationMismatch(lo, bo);
    }

    /// @notice The mark belongs only on a full-term-interest offer.
    function test_shorterTerm_proRataOfferCannotCarryTheMark() public {
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSignature("ShorterTermNeedsFullTermInterest()"));
        LibTestOfferPost.poster().createOffer(address(diamond),
            _flexParams(LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM, LibVaipakam.OfferType.Lender),
            type(uint64).max
        );
    }

    /// @notice Without the mark, full-term terms stay equal (#3615).
    function test_shorterTerm_unmarkedFullTermStillEqual() public {
        (uint256 lo, uint256 bo) = _shorterTermPair(20);
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(lo);
        o.lifecycleFlex = 0;
        TestMutatorFacet(address(diamond)).setOffer(lo, o);
        _assertDurationMismatch(lo, bo);
    }
}
