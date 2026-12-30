// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title CancelAfterPartialFillTest
 * @notice Issue #188 — dedicated coverage for `OfferCancelFacet.cancelOffer`
 *         when invoked AFTER one or more partial matches landed on the
 *         offer. The implementation in `OfferCancelFacet` is already
 *         correct (verified during the #183 review; the borrower-side
 *         refund subtracts `collateralAmountFilled` per the Codex P0
 *         fix from #102 round-1). What's missing is the dedicated
 *         test that pins the math so a future refactor can't silently
 *         break it.
 *
 *         Coverage:
 *           - **Lender partial-fill → cancel** — `refund =
 *             effAmountMax - amountFilled`; loan from the prior match
 *             stays alive; offer.accepted flips to true.
 *           - **Borrower partial-fill → cancel** — `refund = collateralMax
 *             - collateralAmountFilled` (the Codex P0 fix). Loan's
 *             locked collateral stays intact (not double-withdrawn).
 *           - **Cancel cooldown bypassed when amountFilled > 0** — even
 *             within the MIN_OFFER_CANCEL_DELAY window, the partial-
 *             filled offer cancels cleanly (no `CancelCooldownActive`).
 *           - **Dust-close terminus → cancel reverts** — once the
 *             offer flipped `accepted = true` (multi-match dust-close
 *             scenario from #173's BorrowerPartialFillTest), subsequent
 *             cancel reverts `OfferAlreadyAccepted`.
 *
 *         Inherits `SetupTest` for the diamond setup and helpers;
 *         partial-fill master flag flipped on per the #173 / #102
 *         pattern.
 *
 *         All numbers use the SetupTest oracle convention: $1 per
 *         token, 18-decimal mock ERC20s, 8-decimal price feeds.
 */
contract CancelAfterPartialFillTest is SetupTest {
    address lender2;
    address lender3;

    function setUp() public {
        setupHelper();
        // #2419 — the fixtures lend thousands of wei against hundreds of wei
        // of collateral. On whole-unit values both legs read 0 and no
        // offer-time bound applied; at 1e18 precision they are valued, so
        // collateral is priced at $50 to keep every fixture inside the
        // offer-time HF / LTV bounds. No expected figure depends on the price.
        mockOraclePrice(mockCollateralERC20, 50e8, 8);

        // Range / partial-fill flags ON — the matchOffers path is the
        // ONLY way to land a partial fill (direct-accept consumes the
        // whole offer / single-fill semantic).
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.stopPrank();

        // Two extra lenders for multi-match scenarios. SetupTest's
        // `owner` is the test contract itself and gets no token
        // approvals — using it as a third lender would trip
        // `ERC20InsufficientAllowance` at createOffer's principal pull.
        lender2 = makeAddr("lender2");
        lender3 = makeAddr("lender3");
        ERC20Mock(mockERC20).mint(lender2, 100_000 ether);
        ERC20Mock(mockERC20).mint(lender3, 100_000 ether);
        vm.prank(lender2);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(lender3);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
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
    // Helpers — mirror the BorrowerPartialFillTest pattern so tests
    // read like assertion lists rather than 25-field struct literals.
    // ─────────────────────────────────────────────────────────────────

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

    function _postLenderOffer(
        address creator,
        uint256 amount,
        uint256 amountMax,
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
                amount: amount,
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
                amountMax: amountMax,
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

    /// @notice Protected account mode — a good-till-cancelled offer left
    ///         open by a wallet that a signer majority replaced is cancelled
    ///         by the new wallet (the controller), not the old one, and the
    ///         refund is released into the account's free vault balance
    ///         (payout rule): nothing is paid or queued.
    function test_controllerCancelsARetiredCreatorsOffer() public {
        uint256 offerId = _postLenderOffer({
            creator: lender2,
            amount: 1_000,
            amountMax: 1_000,
            rateMin: 500,
            rateMax: 500,
            collateralRequired: 500
        });
        address nominee = makeAddr("offerNominee");
        LibTestProtection.enableWithNfts(address(diamond), lender2, 2 days);
        address[3] memory signers = [makeAddr("os1"), makeAddr("os2"), makeAddr("os3")];
        for (uint256 i; i < 3; ++i) {
            LibTestProtection.addSigner(address(diamond), lender2, lender2, signers[i], 2 days);
        }
        LibTestProtection.propose(address(diamond), lender2, signers[0], nominee);
        LibTestProtection.approve(address(diamond), lender2, signers[1], nominee);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        LibTestProtection.completeReplacement(address(diamond), lender2);

        vm.prank(lender2);
        vm.expectRevert(
            abi.encodeWithSelector(OfferCancelFacet.NotCreatorOrNotExpired.selector, lender2, uint64(0))
        );
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);

        uint256 before = ERC20(mockERC20).balanceOf(nominee);
        uint256 free0 = _vaultFree(lender2, mockERC20);
        vm.prank(nominee);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(ERC20(mockERC20).balanceOf(nominee), before, "nothing paid to a wallet");
        assertEq(VaultPayoutFacet(address(diamond)).getPendingPayoutIds(lender2).length, 0, "nothing queued");
        assertEq(_vaultFree(lender2, mockERC20) - free0, 1_000, "escrow free in the account's vault");
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 1 — Lender partial-fill then cancel
    // ─────────────────────────────────────────────────────────────────

    /// @notice Lender posts a `[1k, 10k]` ranged offer. One matchOffers
    ///         consumes 5k. Lender cancels. Assert (a) the lender's
    ///         wallet receives only `10k - 5k = 5k` (the unfilled
    ///         remainder, NOT the full 10k), (b) the loan from the
    ///         earlier match is unaffected (its principal stays at the
    ///         matched amount on the loan struct), (c) the cancel
    ///         cooldown was bypassed (no `vm.warp` past the delay).
    /// @notice #3242 (Codex #3283 r1 P1) — a lender offer a match fills to
    ///         the end leaves the book: off the active index and out of its
    ///         creator's open-offer count, so it never holds a cap slot.
    function test_matchedLenderOfferLeavesTheOpenCount() public {
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 1_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        (, , uint256 openBefore) = OfferBookFacet(address(diamond)).getOfferBookBounds(lender);
        assertEq(openBefore, 1, "lender offer counted while open");

        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 5_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 500
        });
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);

        assertTrue(OfferCancelFacet(address(diamond)).getOffer(lenderOfferId).accepted, "lender offer closed");
        (, , uint256 lenderOpen) = OfferBookFacet(address(diamond)).getOfferBookBounds(lender);
        assertEq(lenderOpen, 0, "a filled lender offer holds no cap slot");
        (, , uint256 borrowerOpen) = OfferBookFacet(address(diamond)).getOfferBookBounds(borrower);
        assertEq(borrowerOpen, 0, "a filled borrower offer holds no cap slot");
    }

    function test_lenderPartialFillThenCancel() public {
        // Lender's pre-create wallet balance — establishes baseline.
        uint256 lenderWalletBefore = ERC20(mockERC20).balanceOf(lender);

        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        // createOffer pulled the full amountMax (10_000) from lender's
        // wallet into their vault as pre-funded pool.
        assertEq(
            ERC20(mockERC20).balanceOf(lender),
            lenderWalletBefore - 10_000,
            "post-create: lender wallet down by amountMax"
        );

        // Borrower posts the matching counterparty range. Pick a
        // range that overlaps lender's [1_000, 10_000] at the match
        // midpoint of 5_000 specifically.
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 5_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 500
        });

        // First (and only) partial match — consumes 5_000 of the
        // lender's 10_000 pool.
        uint256 loanId =
            OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);

        LibVaipakam.Offer memory L =
            OfferCancelFacet(address(diamond)).getOffer(lenderOfferId);
        assertEq(L.amountFilled, 5_000, "post-match: lender filled by 5k");
        assertFalse(L.accepted, "lender stays OPEN with 5k remaining");

        // Snapshot the live loan's principal/collateral/status BEFORE the
        // cancel so we can prove the cancel does NOT mutate the matched
        // loan's accounting. Without this snapshot the test only proves
        // the lender's wallet refund is correct — a regression that
        // computed the refund correctly but ALSO mistakenly debited the
        // loan's principal would slip past.
        //
        // The exact prorating math (loan.collateralAmount =
        // lender.collateralRequired × matched/amountMax = 500 × 5k/10k
        // = 250 here) is exercised by matchOffers' own dedicated tests
        // — this test asserts only the cancel-invariance shape: take
        // the snapshot, do the cancel, snapshot equals.
        LibVaipakam.Loan memory loanBefore =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loanBefore.principal, 5_000, "pre-cancel: loan principal = 5k");
        assertGt(loanBefore.collateralAmount, 0, "pre-cancel: loan has collateral locked");
        assertEq(
            uint8(loanBefore.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "pre-cancel: loan Active"
        );

        // Lender cancels. Cooldown is bypassed because amountFilled > 0
        // (per OfferCancelFacet line ~110-118).
        uint256 lenderFree0 = _vaultFree(lender, mockERC20);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(lenderOfferId);

        // Refund check: `amountMax - amountFilled = 10_000 - 5_000 =
        // 5_000` is released into the lender's free vault balance
        // (payout rule); the wallet stays down the whole 10_000.
        assertEq(
            ERC20(mockERC20).balanceOf(lender),
            lenderWalletBefore - 10_000,
            "post-cancel: wallet untouched by the refund"
        );
        assertEq(_vaultFree(lender, mockERC20) - lenderFree0, 5_000, "post-cancel: 5k free in the vault");

        // Storage row preserved with accepted = true (per the design;
        // partial-filled offers don't get the storage delete that
        // never-matched offers do).
        LibVaipakam.Offer memory lPost =
            OfferCancelFacet(address(diamond)).getOffer(lenderOfferId);
        assertTrue(lPost.accepted, "cancelled-after-partial offer: accepted=true");
        assertEq(lPost.amountFilled, 5_000, "amountFilled snapshot preserved");

        // Loan-invariant assertion (P2.3 Codex round-1 #189): the cancel
        // must touch the lender's residual vault and NOTHING ELSE.
        // The live loan's principal, collateral, and status are
        // identical to their pre-cancel snapshot.
        LibVaipakam.Loan memory loanAfter =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loanAfter.principal, loanBefore.principal, "loan principal untouched");
        assertEq(
            loanAfter.collateralAmount,
            loanBefore.collateralAmount,
            "loan collateral untouched"
        );
        assertEq(uint8(loanAfter.status), uint8(loanBefore.status), "loan still Active");
        assertEq(loanAfter.lender, lender, "loan lender unchanged");
        assertEq(loanAfter.borrower, borrower, "loan borrower unchanged");
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 2 — Borrower partial-fill then cancel (Codex P0 fix)
    // ─────────────────────────────────────────────────────────────────

    /// @notice Borrower posts a range `[1k, 10k]` lending with collateral
    ///         range `[500, 5_000]`. One match borrows 5k of the 10k, so it
    ///         locks half of the stated collateral, 2_500, though the lender
    ///         asks for only 500. Borrower cancels. Assert (a) borrower's wallet
    ///         receives only `5_000 - 2_500 = 2_500` collateral (NOT the
    ///         full 5_000 they pre-vaulted), (b) the live loan's 2_500
    ///         collateral backing is untouched, (c) cancel cooldown
    ///         bypassed.
    ///
    /// @dev This is the regression test for the Codex P0 fix from #102
    ///      round-1. Without the `- collateralAmountFilled` subtraction,
    ///      the borrower would withdraw 5_000 — including the 2_500
    ///      backing the live loan — and the loan would be
    ///      collateral-stripped. Real fund-lock vector for the lender's
    ///      repayment / liquidation claim.
    function test_borrowerPartialFillThenCancel_collateralAmountFilledSubtract() public {
        uint256 borrowerWalletBefore =
            ERC20(mockCollateralERC20).balanceOf(borrower);

        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });
        // createOffer pulled the full collateralAmountMax (5_000) from
        // borrower's wallet into their vault.
        assertEq(
            ERC20(mockCollateralERC20).balanceOf(borrower),
            borrowerWalletBefore - 5_000,
            "post-create: borrower wallet down by collateralAmountMax"
        );

        // Lender for one matchOffers — consumes 5k principal + locks
        // 2_500 collateral on the resulting loan (the borrower's own ratio).
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 5_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        uint256 loanId =
            OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);

        LibVaipakam.Offer memory B =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertEq(B.amountFilled, 5_000, "post-match: borrower amountFilled = 5k");
        assertEq(B.collateralAmountFilled, 2_500, "post-match: 2_500 collateral locked");
        assertFalse(B.accepted, "borrower stays OPEN with capacity remaining");

        // Snapshot the live loan's collateral/principal/status BEFORE
        // the cancel — see the lender-side test for the rationale.
        // Specifically for the borrower path this proves the cancel
        // does NOT unlock the 2_500-collateral backing the loan; the
        // Codex P0 fix from #102 round-1 is exactly the bug where it
        // DID get unlocked, so the loan-side assertion is the
        // direct regression oracle for that fix.
        LibVaipakam.Loan memory loanBefore =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loanBefore.principal, 5_000, "pre-cancel: loan principal = 5k");
        assertEq(loanBefore.collateralAmount, 2_500, "pre-cancel: loan collateral = 2_500");
        assertEq(
            uint8(loanBefore.status),
            uint8(LibVaipakam.LoanStatus.Active),
            "pre-cancel: loan Active"
        );

        // Borrower cancels. Refund = collateralAmountMax -
        // collateralAmountFilled = 5_000 - 2_500 = 2_500. The 2_500
        // backing the live loan stays in vault.
        uint256 borrowerFree0 = _vaultFree(borrower, mockCollateralERC20);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(borrowerOfferId);

        // The 2_500 refund is released into the borrower's free vault
        // balance (payout rule); the other 2_500 in the vault is the live loan's
        // collateral and the wallet stays down the whole 5_000.
        assertEq(
            ERC20(mockCollateralERC20).balanceOf(borrower),
            borrowerWalletBefore - 5_000,
            "post-cancel: wallet untouched by the refund"
        );
        assertEq(
            _vaultFree(borrower, mockCollateralERC20) - borrowerFree0,
            2_500,
            "post-cancel: 2_500 free in the vault"
        );

        // Loan-invariant assertion (P2.4 Codex round-1 #189): the live
        // loan's locked collateral, principal, and status are identical
        // to their pre-cancel snapshot. This is the direct regression
        // oracle for the Codex P0 fix from #102 round-1 — a refactor
        // that mistakenly unlocked the 2_500 collateral on cancel would
        // be caught here even if the wallet delta math happened to
        // line up.
        LibVaipakam.Loan memory loanAfter =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(
            loanAfter.collateralAmount,
            loanBefore.collateralAmount,
            "loan collateral untouched (the 2_500 still backs the loan)"
        );
        assertEq(loanAfter.principal, loanBefore.principal, "loan principal untouched");
        assertEq(uint8(loanAfter.status), uint8(loanBefore.status), "loan still Active");
        assertEq(loanAfter.lender, lender, "loan lender unchanged");
        assertEq(loanAfter.borrower, borrower, "loan borrower unchanged");
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 3 — Cancel cooldown bypassed when amountFilled > 0
    // ─────────────────────────────────────────────────────────────────

    /// @notice OfferCancelFacet line ~112-118 enforces a cooldown
    ///         (`MIN_OFFER_CANCEL_DELAY`) on never-matched offers only
    ///         when `partialFillEnabled` is on — to prevent front-run
    ///         attacks on the matching mempool. Partial-filled offers
    ///         (`amountFilled > 0`) bypass the cooldown
    ///         unconditionally because the creator already committed
    ///         value through prior matches; the front-run vector
    ///         doesn't apply.
    ///
    ///         This test exercises the bypass: a partially-filled
    ///         lender offer cancels successfully WITHIN the cooldown
    ///         window (no `vm.warp` past the delay) and the cancel
    ///         doesn't revert `CancelCooldownActive`.
    function test_cancelCooldownBypassedForPartiallyFilled() public {
        // The cooldown is MIN_OFFER_CANCEL_DELAY (5 seconds), as long as the
        // default wait before an offer can fill. The fill wait is set to its
        // shortest here, so an offer can be partly filled inside the
        // cooldown and the bypass is what lets its cancel through.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMinTermsAgeSec(1);

        // Control case (P2.1 Codex round-1 #189): post an unmatched
        // lender offer FIRST and assert that an immediate cancel
        // reverts with `CancelCooldownActive`. This proves the
        // cooldown is actually wired and would catch a regression
        // that broke the partial-fill bypass on the next assertion
        // by simply turning the cooldown off globally.
        uint256 unmatchedOfferId = _postLenderOffer({
            creator: lender2,
            amount: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        vm.prank(lender2);
        vm.expectRevert(OfferCancelFacet.CancelCooldownActive.selector);
        OfferCancelFacet(address(diamond)).cancelOffer(unmatchedOfferId);

        // Partial-filled offer — same shape, but a match lands.
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 5_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 500
        });
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
        assertLt(
            block.timestamp,
            uint256(OfferCancelFacet(address(diamond)).getOffer(lenderOfferId).createdAt)
                + LibVaipakam.MIN_OFFER_CANCEL_DELAY,
            "still inside the cooldown"
        );

        // Cancel immediately — no warp, partial-fill bypass active.
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(lenderOfferId);
        // Reach here ⇒ no `CancelCooldownActive` revert. The bypass
        // path is genuinely the one that fired (the control above
        // proved cooldown is active for amountFilled == 0).
    }

    // ─────────────────────────────────────────────────────────────────
    // Scenario 4 — Cancel after dust-close terminus reverts
    // ─────────────────────────────────────────────────────────────────

    /// @notice When matchOffers' multi-fill drains a borrower offer to
    ///         dust (`borrowerRemaining < B.amount`), `OfferMatchFacet`
    ///         flips `accepted = true` and refunds the residual
    ///         collateral. Subsequent `cancelOffer` should revert
    ///         `OfferAlreadyAccepted` — the offer is in its terminal
    ///         state. Verify that.
    function test_cancelAfterDustCloseReverts() public {
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 5_000
        });
        // Drain via three lender matches at 5_000 / 4_000 / 1_000
        // (same shape as #173's `test_multiFillDrainsBorrower_dustCloseFires`).
        uint256 lenderOfferId1 = _postLenderOffer({
            creator: lender,
            amount: 5_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        uint256 lenderOfferId2 = _postLenderOffer({
            creator: lender2,
            amount: 4_000,
            amountMax: 4_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        // The third match is the dust-close trigger.
        uint256 lenderOfferId3 = _postLenderOffer({
            creator: lender3,
            amount: 1_000,
            amountMax: 1_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });

        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId1, borrowerOfferId);
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId2, borrowerOfferId);
        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId3, borrowerOfferId);

        // Dust-close flipped accepted = true on the third match.
        LibVaipakam.Offer memory B =
            OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId);
        assertTrue(B.accepted, "dust-close terminus reached");

        // Cancel attempt should revert OfferAlreadyAccepted.
        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSignature("OfferAlreadyAccepted()")
        );
        OfferCancelFacet(address(diamond)).cancelOffer(borrowerOfferId);
    }
    // ─── #3413 transfer cooldown at an offer's end ───────────────────────

    /// @dev Move `tokenId` from its holder, expecting `revertData` (empty for
    ///      success).
    function _tryMove(uint256 tokenId, bytes memory revertData) internal {
        PositionNFT nft = LibTestPositionNFT.core(address(diamond));
        address holder = nft.ownerOf(tokenId);
        address buyer = makeAddr("buyer");
        if (revertData.length != 0) vm.expectRevert(revertData);
        vm.prank(holder);
        nft.transferFrom(holder, buyer, tokenId);
    }

    /// @notice A cancel refunds the offer's deposit, so its own token cools
    ///         down like any value-out: a buyer who priced the live offer
    ///         cannot receive the empty receipt in the cancel's block. The
    ///         loan a slice of that offer already made is not touched by the
    ///         cancel, so that loan's tokens, which also record the offer they
    ///         came from, move freely. The borrower offer the match filled
    ///         whole ends at the match, and the same holds for it.
    function test_cancelHoldsTheOfferTokenNotItsLoansTokens() public {
        uint256 lenderOfferId = _postLenderOffer({
            creator: lender,
            amount: 1_000,
            amountMax: 10_000,
            rateMin: 500,
            rateMax: 600,
            collateralRequired: 500
        });
        uint256 borrowerOfferId = _postBorrowerOffer({
            creator: borrower,
            amountMin: 5_000,
            amountMax: 5_000,
            rateMin: 500,
            rateMax: 600,
            collateralMin: 500,
            collateralMax: 500
        });
        uint256 lenderOfferToken = OfferCancelFacet(address(diamond)).getOffer(lenderOfferId).positionTokenId;
        uint256 borrowerOfferToken = OfferCancelFacet(address(diamond)).getOffer(borrowerOfferId).positionTokenId;
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
        uint64 matchBlock = uint64(vm.getBlockNumber());
        uint64 matchReady = uint64(vm.getBlockTimestamp()) + 60; // #3710: the short wait

        // The lender offer is still open, but the match drew 5k of its
        // deposit into the loan, so its own token cools down too.
        _tryMove(
            lenderOfferToken,
            abi.encodeWithSelector(
                VaipakamNFTFacet.PositionCoolingDown.selector, lenderOfferToken, matchBlock, matchReady
            )
        );
        // The filled borrower offer's own token ended at the match.
        _tryMove(
            borrowerOfferToken,
            abi.encodeWithSelector(
                VaipakamNFTFacet.PositionCoolingDown.selector, borrowerOfferToken, matchBlock, matchReady
            )
        );

        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(vm.getBlockTimestamp() + 10);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(lenderOfferId);
        uint64 atBlock = uint64(vm.getBlockNumber());
        // #3710 — the holder's own cancel: its token takes the long wait.
        uint64 readyAt = uint64(vm.getBlockTimestamp()) + 900;

        (, uint64 b, uint64 r) = VaipakamNFTFacet(address(diamond)).positionState(lenderOfferToken);
        assertEq(b, atBlock, "the cancel stamped the offer's token");
        assertEq(r, readyAt);
        _tryMove(
            lenderOfferToken,
            abi.encodeWithSelector(VaipakamNFTFacet.PositionCoolingDown.selector, lenderOfferToken, atBlock, readyAt)
        );

        // The loan the offer's slice made: its tokens wait from the loan's
        // own start only; the offer's cancel does not hold them.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        (, b, r) = VaipakamNFTFacet(address(diamond)).positionState(loan.lenderTokenId);
        assertEq(b, matchBlock, "the offer's cancel does not hold its loan's lender token");
        assertEq(r, matchReady);
        (, b, r) = VaipakamNFTFacet(address(diamond)).positionState(loan.borrowerTokenId);
        assertEq(b, matchBlock, "the filled offer's end does not hold its loan's borrower token");
        vm.warp(matchReady);
        _tryMove(loan.lenderTokenId, "");
        _tryMove(loan.borrowerTokenId, "");

        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(readyAt);
        _tryMove(lenderOfferToken, "");
    }
}
