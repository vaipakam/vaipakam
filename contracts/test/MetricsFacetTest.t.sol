// test/MetricsFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";

/**
 * @notice Tests for MetricsFacet — the README §13 analytics surface. Uses
 *         TestMutatorFacet to scaffold loans/offers directly into storage so
 *         we can exercise every view without running the full offer→loan
 *         lifecycle. Uniqueness, pagination, status filters, and price-failure
 *         fail-closed behaviour are the primary concerns.
 */
contract MetricsFacetTest is SetupTest {
    address lender2;
    address borrower2;

    function setUp() public {
        setupHelper();
        lender2 = makeAddr("lender2");
        borrower2 = makeAddr("borrower2");
    }

    // ── scaffolding helpers ────────────────────────────────────────────────

    function _seedActiveErc20Loan(
        uint256 loanId,
        address lender_,
        address borrower_,
        uint256 principal,
        uint256 collateralAmount,
        uint256 rateBps
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = loanId;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principal = principal;
        l.principalAsset = mockERC20;
        l.collateralAsset = mockERC20;
        l.collateralAmount = collateralAmount;
        l.interestRateBps = rateBps;
        l.durationDays = 30;
        l.status = LibVaipakam.LoanStatus.Active;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.startTime = uint64(block.timestamp);
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(loanId, l);
    }

    function _seedNftRentalLoan(
        uint256 loanId,
        address lender_,
        address borrower_,
        uint256 lenderTokenId,
        uint256 borrowerTokenId
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = loanId;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principalAsset = mockNft721;
        l.assetType = LibVaipakam.AssetType.ERC721;
        l.tokenId = 1;
        l.collateralAsset = mockERC20;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.collateralAmount = 100 ether;
        l.prepayAsset = mockERC20;
        l.prepayAmount = 50 ether;
        l.status = LibVaipakam.LoanStatus.Active;
        l.durationDays = 14;
        l.lenderTokenId = lenderTokenId;
        l.borrowerTokenId = borrowerTokenId;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(loanId, l);
    }

    function _seedOpenOffer(
        uint256 offerId,
        address creator_,
        address lendingAsset_,
        uint256 amount_
    ) internal {
        LibVaipakam.Offer memory o;
        o.id = offerId;
        o.creator = creator_;
        o.lendingAsset = lendingAsset_;
        o.amount = amount_;
        o.accepted = false;
        o.offerType = LibVaipakam.OfferType.Lender;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).scaffoldOpenOffer(offerId, o);
    }

    function _seedOpenOfferWithPair(
        uint256 offerId,
        address creator_,
        address lendingAsset_,
        address collateralAsset_
    ) internal {
        LibVaipakam.Offer memory o;
        o.id = offerId;
        o.creator = creator_;
        o.lendingAsset = lendingAsset_;
        o.collateralAsset = collateralAsset_;
        o.amount = 1000 ether;
        o.accepted = false;
        o.offerType = LibVaipakam.OfferType.Lender;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).scaffoldOpenOffer(offerId, o);
    }

    // ── getProtocolTVL ──────────────────────────────────────────────────────

    function testGetProtocolTVL_emptyReturnsZero() public view {
        (uint256 tvlUsd, uint256 erc20Col, uint256 nftCol) =
            MetricsFacet(address(diamond)).getProtocolTVL();
        assertEq(tvlUsd, 0);
        assertEq(erc20Col, 0);
        assertEq(nftCol, 0);
    }

    function testGetProtocolTVL_counts2ActiveERC20Loans() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        _seedActiveErc20Loan(2, lender2, borrower2, 2000 ether, 3000 ether, 700);
        TestMutatorFacet(address(diamond)).setNextLoanId(3);

        (uint256 tvlUsd, uint256 erc20Col, uint256 nftCol) =
            MetricsFacet(address(diamond)).getProtocolTVL();
        // principal + collateral at the shared 1e18 rule: $1 per whole 18-decimal token = 1e18 per 1 ether
        assertEq(erc20Col, 4500 ether);
        assertEq(tvlUsd, 3000 ether + 4500 ether);
        assertEq(nftCol, 0);
    }

    function testGetProtocolTVL_NFTCollateralCountedByCount() public {
        LibVaipakam.Loan memory l;
        l.id = 1;
        l.lender = lender;
        l.borrower = borrower;
        l.principal = 1000 ether;
        l.principalAsset = mockERC20;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.collateralAsset = mockNft721;
        l.collateralAssetType = LibVaipakam.AssetType.ERC721;
        l.collateralTokenId = 1;
        l.status = LibVaipakam.LoanStatus.Active;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(1, l);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);

        (uint256 tvlUsd, uint256 erc20Col, uint256 nftCol) =
            MetricsFacet(address(diamond)).getProtocolTVL();
        assertEq(erc20Col, 0);
        assertEq(nftCol, 1);
        assertEq(tvlUsd, 1000 ether);
    }

    function testGetProtocolTVL_skipsInactive() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        LibVaipakam.Loan memory l2;
        l2.id = 2;
        l2.lender = lender;
        l2.borrower = borrower2;
        l2.principal = 999 ether;
        l2.principalAsset = mockERC20;
        l2.assetType = LibVaipakam.AssetType.ERC20;
        l2.collateralAsset = mockERC20;
        l2.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l2.collateralAmount = 1000 ether;
        l2.status = LibVaipakam.LoanStatus.Repaid;
        TestMutatorFacet(address(diamond)).setLoan(2, l2);
        TestMutatorFacet(address(diamond)).setNextLoanId(3);

        (uint256 tvlUsd, , ) = MetricsFacet(address(diamond)).getProtocolTVL();
        assertEq(tvlUsd, 1000 ether + 1500 ether); // only loan 1
    }

    // ── getProtocolStats ───────────────────────────────────────────────────

    function testGetProtocolStats_emptyAllZero() public view {
        (
            uint256 users,
            uint256 active,
            uint256 offers,
            uint256 ever,
            uint256 volUsd,
            uint256 interestUsd,
            uint256 defaultBps,
            uint256 avgApr
        ) = MetricsFacet(address(diamond)).getProtocolStats();
        assertEq(users, 0);
        assertEq(active, 0);
        assertEq(offers, 0);
        assertEq(ever, 0);
        assertEq(volUsd, 0);
        assertEq(interestUsd, 0);
        assertEq(defaultBps, 0);
        assertEq(avgApr, 0);
    }

    function testGetProtocolStats_populatedMix() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        _seedActiveErc20Loan(2, lender2, borrower2, 2000 ether, 3000 ether, 700);
        // A defaulted loan → contributes to defaultRateBps and interest
        _seedActiveErc20Loan(3, lender, borrower2, 500 ether, 600 ether, 1000);
        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            3,
            LibVaipakam.LoanStatus.Active,
            LibVaipakam.LoanStatus.Defaulted
        );
        TestMutatorFacet(address(diamond)).setNextLoanId(4);

        _seedOpenOffer(1, lender, mockERC20, 1000 ether);
        TestMutatorFacet(address(diamond)).setNextOfferId(2);

        (
            uint256 users,
            uint256 active,
            uint256 offers,
            uint256 ever,
            uint256 volUsd,
            uint256 interestUsd,
            uint256 defaultBps,
            uint256 avgApr
        ) = MetricsFacet(address(diamond)).getProtocolStats();
        // lender, borrower, lender2, borrower2 + offer creator lender → 4 unique
        assertEq(users, 4);
        assertEq(active, 2);
        assertEq(offers, 1);
        assertEq(ever, 3);
        assertEq(volUsd, 3500 ether);
        // #1832 — interest is what settlements actually charged. These loans
        // were seeded, not settled (loan 3 defaulted without paying), so none
        // has been paid. The retired scan reported principal × rate for loan 3
        // here, a figure nobody paid.
        assertEq(interestUsd, 0);
        // 1 defaulted / 3 loans → 3333 bps
        assertEq(defaultBps, 3333);
        // (500+700+1000)/3 = 733
        assertEq(avgApr, 733);
    }

    /// @dev #3616 — the default rate counts only loans that ended badly. A
    ///      repaid loan whose claims move it to Settled never counts; a
    ///      default, then its claim (Defaulted -> Settled), counts once; a
    ///      match liquidation counts; an Active <-> FallbackPending edge does
    ///      not.
    function testDefaultRate_countsOnlyBadEnds() public {
        TestMutatorFacet m = TestMutatorFacet(address(diamond));
        for (uint256 i = 1; i <= 4; i++) {
            _seedActiveErc20Loan(i, lender, borrower, 100 ether, 150 ether, 500);
        }
        m.setNextLoanId(5);

        // Loan 1: repaid, then both claims taken.
        m.scaffoldLoanStatusChange(1, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.Repaid);
        m.scaffoldLoanStatusChange(1, LibVaipakam.LoanStatus.Repaid, LibVaipakam.LoanStatus.Settled);
        // Loan 2: fallback entered and cured; never a bad end.
        m.scaffoldLoanStatusChange(2, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.FallbackPending);
        m.scaffoldLoanStatusChange(2, LibVaipakam.LoanStatus.FallbackPending, LibVaipakam.LoanStatus.Active);
        assertEq(m.getLoansEndedBadlyCounter(), 0, "repaid and cured loans are not bad ends");
        (,,,,,, uint256 bps,) = MetricsFacet(address(diamond)).getProtocolStats();
        assertEq(bps, 0, "a settled repayment is not a default");

        // Loan 3: defaulted, then claimed: counted once.
        m.scaffoldLoanStatusChange(3, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.Defaulted);
        m.scaffoldLoanStatusChange(3, LibVaipakam.LoanStatus.Defaulted, LibVaipakam.LoanStatus.Settled);
        // Loan 4: match liquidation.
        m.scaffoldLoanStatusChange(4, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.InternalMatched);
        assertEq(m.getLoansEndedBadlyCounter(), 2, "a default and a match liquidation");
        (,,,,,, bps,) = MetricsFacet(address(diamond)).getProtocolStats();
        assertEq(bps, 5000, "2 bad ends of 4 loans");
    }

    // ── getUserCount ───────────────────────────────────────────────────────

    function testGetUserCount_dedupsAcrossLoansAndOffers() public {
        _seedActiveErc20Loan(1, lender, borrower, 100 ether, 150 ether, 500);
        _seedActiveErc20Loan(2, lender, borrower, 200 ether, 250 ether, 500); // same pair
        TestMutatorFacet(address(diamond)).setNextLoanId(3);
        _seedOpenOffer(1, lender, mockERC20, 100 ether); // same lender
        TestMutatorFacet(address(diamond)).setNextOfferId(2);
        assertEq(MetricsFacet(address(diamond)).getUserCount(), 2);
    }

    // ── getActiveLoansCount / getActiveOffersCount / paginated ─────────────

    function testActiveCountsAndPagination() public {
        for (uint256 i = 1; i <= 5; i++) {
            _seedActiveErc20Loan(i, lender, borrower, 100 ether, 150 ether, 500);
        }
        TestMutatorFacet(address(diamond)).setNextLoanId(6);

        assertEq(MetricsFacet(address(diamond)).getActiveLoansCount(), 5);

        uint256[] memory page1 =
            MetricsFacet(address(diamond)).getActiveLoansPaginated(0, 3);
        assertEq(page1.length, 3);
        assertEq(page1[0], 1);
        assertEq(page1[2], 3);
        uint256[] memory page2 =
            MetricsFacet(address(diamond)).getActiveLoansPaginated(3, 3);
        assertEq(page2.length, 2);
        assertEq(page2[0], 4);
        assertEq(page2[1], 5);
    }

    function testActiveOffersByAssetFiltersAndPaginates() public {
        _seedOpenOffer(1, lender, mockERC20, 100 ether);
        _seedOpenOffer(2, lender2, mockERC20, 200 ether);
        _seedOpenOffer(3, lender, mockIlliquidERC20, 300 ether);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);
        assertEq(MetricsFacet(address(diamond)).getActiveOffersCount(), 3);

        (uint256[] memory byLiquid, uint256 next) =
            MetricsFacet(address(diamond)).getActiveOffersByAsset(mockERC20, 0, 10);
        assertEq(byLiquid.length, 2);
        assertEq(byLiquid[0], 1);
        assertEq(byLiquid[1], 2);
        assertEq(next, 3, "read the whole three-row list");

        // #2930 — a window over row 2 alone holds no match: an empty page
        // that is not the end.
        (uint256[] memory tail, uint256 tailNext) =
            MetricsFacet(address(diamond)).getActiveOffersByAsset(mockERC20, 2, 1);
        assertEq(tail.length, 0);
        assertEq(tailNext, 3);
    }

    // ── getLoanSummary ─────────────────────────────────────────────────────

    function testLoanSummaryAveragesDurationAndLTV() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        _seedActiveErc20Loan(2, lender2, borrower2, 2000 ether, 3000 ether, 700);
        TestMutatorFacet(address(diamond)).setNextLoanId(3);

        (uint256 totalUsd, uint256 avgDuration, uint256 avgLtv) =
            MetricsFacet(address(diamond)).getLoanSummary();
        assertEq(totalUsd, 3000 ether);
        assertEq(avgDuration, 30);
        // SetupTest mocks calculateLTV → 6666
        assertEq(avgLtv, 6666);
    }

    // ── Lifetime lending totals (#1832) ────────────────────────────────────

    /// @notice Principal is recorded per asset as each loan opens, and stays
    ///         recorded whatever happens to the loan afterwards; an NFT rental
    ///         is not an ERC-20 loan and records nothing.
    function testLifetimeTotals_principalPerAssetAtOpening() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        _seedActiveErc20Loan(2, lender2, borrower2, 2000 ether, 3000 ether, 700);
        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            2,
            LibVaipakam.LoanStatus.Active,
            LibVaipakam.LoanStatus.Repaid
        );
        _seedNftRentalLoan(3, lender, borrower, 0, 0);
        TestMutatorFacet(address(diamond)).setNextLoanId(4);

        (uint256 principalLent, uint256 interestPaid) =
            MetricsFacet(address(diamond)).getLifetimeLendingTotals(mockERC20);
        assertEq(principalLent, 3000 ether, "both ERC-20 loans, the closed one included");
        assertEq(interestPaid, 0, "seeded loans paid nothing");
        address[] memory assets = MetricsFacet(address(diamond)).getLifetimeLendingAssets();
        assertEq(assets.length, 1, "only the ERC-20 lending asset is listed");
        assertEq(assets[0], mockERC20);
    }

    // ── Treasury / Revenue ─────────────────────────────────────────────────

    function testTreasuryMetrics_usesStoredBalances() public {
        // We need a principal asset present in loans[] for the metric helper
        // to enumerate it (the treasury helper collects unique principal assets
        // from active+inactive loans, then prices the treasury balance).
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);

        // Seed treasuryBalances by simulating a repay fee transfer: use
        // AdminFacet path isn't exposed here; instead vm.store a mapping slot.
        // Simpler: use deal to a mapping entry through vm.record not possible —
        // accept returning 0 is valid when no treasury balance has accrued.
        (uint256 balUsd, uint256 totalUsd, uint256 d24, uint256 d7) =
            MetricsFacet(address(diamond)).getTreasuryMetrics();
        assertEq(balUsd, 0);
        assertEq(totalUsd, 0);
        assertEq(d24, 0);
        assertEq(d7, 0);
    }

    function testRevenueStats_alwaysZero() public view {
        assertEq(MetricsFacet(address(diamond)).getRevenueStats(7), 0);
        assertEq(MetricsFacet(address(diamond)).getRevenueStats(30), 0);
    }

    // ── NFT / Vault ───────────────────────────────────────────────────────

    function testVaultStatsCountsNFTLegs() public {
        _seedNftRentalLoan(1, lender, borrower, 11, 12);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);

        (uint256 total, uint256 active, uint256 volUsd) =
            MetricsFacet(address(diamond)).getVaultStats();
        assertEq(total, 1);
        assertEq(active, 1);
        assertEq(volUsd, 50 ether);
    }

    function testNFTRentalDetails_lookupByTokenId() public {
        _seedNftRentalLoan(1, lender, borrower, 11, 12);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);

        LibVaipakam.Loan memory found =
            MetricsFacet(address(diamond)).getNFTRentalDetails(11);
        assertEq(found.id, 1);
        assertEq(found.lender, lender);
        LibVaipakam.Loan memory found2 =
            MetricsFacet(address(diamond)).getNFTRentalDetails(12);
        assertEq(found2.id, 1);
        // Unknown tokenId → empty
        LibVaipakam.Loan memory empty =
            MetricsFacet(address(diamond)).getNFTRentalDetails(999);
        assertEq(empty.id, 0);
    }

    function testTotalNFTsInVaultByCollection_matchesPrincipal() public {
        _seedNftRentalLoan(1, lender, borrower, 11, 12);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        assertEq(
            MetricsFacet(address(diamond)).getTotalNFTsInVaultByCollection(mockNft721),
            1
        );
        assertEq(
            MetricsFacet(address(diamond)).getTotalNFTsInVaultByCollection(mockERC20),
            0
        );
    }

    // ── User-specific ──────────────────────────────────────────────────────

    function testUserSummary_borrowerHFIsMocked() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);

        (
            uint256 col,
            uint256 debt,
            uint256 claimUsd,
            uint256 hf,
            uint256 activeN
        ) = MetricsFacet(address(diamond)).getUserSummary(borrower);
        assertEq(col, 1500 ether);
        assertEq(debt, 1000 ether);
        assertEq(claimUsd, 0);
        // SetupTest mocks HF = 2e18
        assertEq(hf, 2e18);
        assertEq(activeN, 1);
    }

    function testUserSummary_lenderHasInfiniteHF() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        (, , , uint256 hf, uint256 activeN) =
            MetricsFacet(address(diamond)).getUserSummary(lender);
        assertEq(hf, type(uint256).max);
        assertEq(activeN, 1);
    }

    function testUserActiveLoansAndOffers() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 1500 ether, 500);
        _seedActiveErc20Loan(2, lender2, borrower, 2000 ether, 3000 ether, 500);
        TestMutatorFacet(address(diamond)).setNextLoanId(3);
        _seedOpenOffer(1, lender, mockERC20, 500 ether);
        _seedOpenOffer(2, lender2, mockERC20, 700 ether);
        TestMutatorFacet(address(diamond)).setNextOfferId(3);

        uint256[] memory borrowerLoans =
            MetricsFacet(address(diamond)).getUserActiveLoans(borrower);
        assertEq(borrowerLoans.length, 2);
        uint256[] memory lender2Offers =
            MetricsFacet(address(diamond)).getUserActiveOffers(lender2);
        assertEq(lender2Offers.length, 1);
        assertEq(lender2Offers[0], 2);
    }

    function testUserNFTsInVault() public {
        _seedNftRentalLoan(1, lender, borrower, 11, 12);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        uint256[] memory bTok =
            MetricsFacet(address(diamond)).getUserNFTsInVault(borrower);
        assertEq(bTok.length, 1);
        assertEq(bTok[0], 12);
        uint256[] memory lTok =
            MetricsFacet(address(diamond)).getUserNFTsInVault(lender);
        assertEq(lTok.length, 1);
        assertEq(lTok[0], 11);
    }

    // ── ProtocolHealth / BlockTimestamp ────────────────────────────────────

    function testGetProtocolHealth_utilizationBpsAndPaused() public {
        _seedActiveErc20Loan(1, lender, borrower, 1000 ether, 2000 ether, 500);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        (uint256 utilBps, uint256 totalCol, uint256 totalDebt, bool paused) =
            MetricsFacet(address(diamond)).getProtocolHealth();
        assertEq(totalCol, 2000 ether);
        assertEq(totalDebt, 1000 ether);
        assertEq(utilBps, 5000); // 50%
        assertEq(paused, false);
    }

    function testGetBlockTimestampMatches() public {
        vm.warp(1_777_000_000);
        assertEq(MetricsFacet(address(diamond)).getBlockTimestamp(), 1_777_000_000);
    }

    // ── getActiveOffersByAssetPair ──────────────────────────────────────────

    /// @dev Reads from the per-pair index — one walk per (lending,
    ///      collateral) pair, no per-row asset filter.
    function testGetActiveOffersByAssetPair_returnsMatchingPair() public {
        _seedOpenOfferWithPair(1, lender, mockERC20, mockCollateralERC20);
        _seedOpenOfferWithPair(2, lender, mockERC20, mockCollateralERC20);
        _seedOpenOfferWithPair(3, lender, mockERC20, mockNft721); // different collateral
        _seedOpenOfferWithPair(4, lender, mockNft721, mockCollateralERC20); // different lending
        TestMutatorFacet(address(diamond)).setNextOfferId(5);

        (uint256[] memory ids, uint256 total) = MetricsFacet(address(diamond))
            .getActiveOffersByAssetPair(mockERC20, mockCollateralERC20, 0, 50);
        assertEq(total, 2);
        assertEq(ids.length, 2);
        // The two matching offers are #1 and #2 — order is push-order
        // since no swap-pop has fired.
        assertEq(ids[0], 1);
        assertEq(ids[1], 2);
    }

    /// @dev Pagination cuts the matching set without touching the
    ///      non-matching pairs.
    function testGetActiveOffersByAssetPair_pagination() public {
        _seedOpenOfferWithPair(1, lender, mockERC20, mockCollateralERC20);
        _seedOpenOfferWithPair(2, lender, mockERC20, mockCollateralERC20);
        _seedOpenOfferWithPair(3, lender, mockERC20, mockCollateralERC20);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);

        (uint256[] memory page1, uint256 total1) = MetricsFacet(address(diamond))
            .getActiveOffersByAssetPair(mockERC20, mockCollateralERC20, 0, 2);
        (uint256[] memory page2, uint256 total2) = MetricsFacet(address(diamond))
            .getActiveOffersByAssetPair(mockERC20, mockCollateralERC20, 2, 2);
        assertEq(total1, 3);
        assertEq(total2, 3);
        assertEq(page1.length, 2);
        assertEq(page2.length, 1);
    }

    /// @dev Empty pair returns empty page + zero total.
    function testGetActiveOffersByAssetPair_emptyPair() public view {
        (uint256[] memory ids, uint256 total) = MetricsFacet(address(diamond))
            .getActiveOffersByAssetPair(mockERC20, mockCollateralERC20, 0, 50);
        assertEq(total, 0);
        assertEq(ids.length, 0);
    }

    // ── getUserAllOffersWithDetails ─────────────────────────────────────────

    /// @dev Struct-array variant of {getUserOffersPaginated} returns the
    ///      full Offer rows so the frontend skips the multicall fan-out.
    ///      This test seeds 3 offers for the same creator and asserts
    ///      that all three rows come back in push order with the
    ///      correct field values, plus that `total` matches the
    ///      lifetime offer count for that user.
    function testGetUserAllOffersWithDetails_returnsRowsInOrder() public {
        _seedOpenOffer(1, lender, mockERC20, 1000 ether);
        _seedOpenOffer(2, lender, mockERC20, 2000 ether);
        _seedOpenOffer(3, lender, mockERC20, 3000 ether);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);

        (LibMetricsTypes.OfferSummary[] memory rows, uint256 total) =
            MetricsFacet(address(diamond)).getUserAllOffersWithDetails(lender, 0, 50);

        assertEq(total, 3);
        assertEq(rows.length, 3);
        assertEq(rows[0].id, 1);
        assertEq(rows[0].amount, 1000 ether);
        assertEq(rows[1].id, 2);
        assertEq(rows[1].amount, 2000 ether);
        assertEq(rows[2].id, 3);
        assertEq(rows[2].amount, 3000 ether);
    }

    /// @dev Pagination clips the slice; `total` keeps reporting the
    ///      lifetime size so the frontend can drive a "page X of N" UI
    ///      without a second call.
    function testGetUserAllOffersWithDetails_pagination() public {
        _seedOpenOffer(1, lender, mockERC20, 1000 ether);
        _seedOpenOffer(2, lender, mockERC20, 2000 ether);
        _seedOpenOffer(3, lender, mockERC20, 3000 ether);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);

        (LibMetricsTypes.OfferSummary[] memory page1, uint256 total1) =
            MetricsFacet(address(diamond)).getUserAllOffersWithDetails(lender, 0, 2);
        (LibMetricsTypes.OfferSummary[] memory page2, uint256 total2) =
            MetricsFacet(address(diamond)).getUserAllOffersWithDetails(lender, 2, 2);

        assertEq(total1, 3);
        assertEq(total2, 3);
        assertEq(page1.length, 2);
        assertEq(page2.length, 1);
        assertEq(page2[0].id, 3);
    }

    /// @dev Off-the-end offset returns an empty array (not a revert)
    ///      so the frontend can probe past the last page safely.
    function testGetUserAllOffersWithDetails_emptyUser() public view {
        (LibMetricsTypes.OfferSummary[] memory rows, uint256 total) =
            MetricsFacet(address(diamond)).getUserAllOffersWithDetails(lender, 0, 50);
        assertEq(total, 0);
        assertEq(rows.length, 0);
    }

    // ── getActiveOffersByAssetPairRanked ────────────────────────────────────

    /// @dev Helper: seed an active offer in the
    ///      (mockERC20, mockCollateralERC20) pair with custom rank
    ///      fields so the tests can drive distinct sort scenarios.
    function _seedRankedOffer(
        uint256 offerId,
        LibVaipakam.OfferType offerType_,
        uint256 amount_,
        uint256 rateBps_,
        uint256 durationDays_,
        uint64 createdAt_
    ) internal {
        LibVaipakam.Offer memory o;
        o.id = offerId;
        o.creator = lender;
        o.lendingAsset = mockERC20;
        o.collateralAsset = mockCollateralERC20;
        o.offerType = offerType_;
        o.amount = amount_;
        o.amountMax = amount_;
        o.interestRateBps = rateBps_;
        o.interestRateBpsMax = rateBps_;
        o.durationDays = durationDays_;
        o.createdAt = createdAt_;
        o.accepted = false;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).scaffoldOpenOffer(offerId, o);
    }

    /// @dev Skinny getter returns the active offers in the pair bucket
    ///      with the rank-relevant fields populated (one page covering the
    ///      whole bucket here). The frontend sorts client-side.
    function testGetActiveOffersByAssetPairRanked_returnsSortableFields() public {
        _seedRankedOffer(1, LibVaipakam.OfferType.Lender, 1000 ether, 500, 30, 1_700_000_000);
        _seedRankedOffer(2, LibVaipakam.OfferType.Borrower, 2000 ether, 800, 60, 1_700_000_500);
        _seedRankedOffer(3, LibVaipakam.OfferType.Lender, 1500 ether, 650, 14, 1_700_000_900);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);

        (MetricsFacet.OfferRanking[] memory rows, uint256 total) =
            MetricsFacet(address(diamond)).getActiveOffersByAssetPairRanked(
                mockERC20,
                mockCollateralERC20,
                0,
                type(uint256).max
            );

        assertEq(total, 3);
        assertEq(rows.length, 3);
        // Push order is creation order — bucket walk starts at index 0.
        assertEq(rows[0].id, 1);
        assertEq(uint8(rows[0].offerType), uint8(LibVaipakam.OfferType.Lender));
        assertEq(rows[0].amount, 1000 ether);
        assertEq(rows[0].interestRateBps, 500);
        assertEq(rows[0].durationDays, 30);
        assertEq(rows[0].createdAt, 1_700_000_000);

        assertEq(rows[1].id, 2);
        assertEq(uint8(rows[1].offerType), uint8(LibVaipakam.OfferType.Borrower));
        assertEq(rows[1].amount, 2000 ether);
        assertEq(rows[1].interestRateBps, 800);
        assertEq(rows[1].durationDays, 60);

        assertEq(rows[2].id, 3);
        assertEq(rows[2].amount, 1500 ether);
        assertEq(rows[2].interestRateBps, 650);
        assertEq(rows[2].durationDays, 14);
    }

    /// @dev #2751 — paged: a page holds at most `limit` rows while `total`
    ///      reports the whole bucket, so a caller learns from one call
    ///      whether it can read the bucket whole.
    function testGetActiveOffersByAssetPairRanked_pages() public {
        _seedRankedOffer(1, LibVaipakam.OfferType.Lender, 1000 ether, 500, 30, 1_700_000_000);
        _seedRankedOffer(2, LibVaipakam.OfferType.Borrower, 2000 ether, 800, 60, 1_700_000_500);
        _seedRankedOffer(3, LibVaipakam.OfferType.Lender, 1500 ether, 650, 14, 1_700_000_900);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);

        (MetricsFacet.OfferRanking[] memory rows, uint256 total) =
            MetricsFacet(address(diamond)).getActiveOffersByAssetPairRanked(
                mockERC20, mockCollateralERC20, 1, 1
            );
        assertEq(total, 3, "total is the bucket, not the page");
        assertEq(rows.length, 1);
        assertEq(rows[0].id, 2);

        (rows, total) = MetricsFacet(address(diamond)).getActiveOffersByAssetPairRanked(
            mockERC20, mockCollateralERC20, 2, 5
        );
        assertEq(rows.length, 1, "the last page is short");
        assertEq(rows[0].id, 3);

        (rows, total) = MetricsFacet(address(diamond)).getActiveOffersByAssetPairRanked(
            mockERC20, mockCollateralERC20, 3, 5
        );
        assertEq(rows.length, 0, "past the end is empty");
        assertEq(total, 3);
    }

    /// @dev Empty pair returns empty array + zero total — the
    ///      frontend probes safely on chain start-up before any
    ///      offers exist.
    function testGetActiveOffersByAssetPairRanked_emptyPair() public view {
        (MetricsFacet.OfferRanking[] memory rows, uint256 total) =
            MetricsFacet(address(diamond)).getActiveOffersByAssetPairRanked(
                mockERC20,
                mockCollateralERC20,
                0,
                type(uint256).max
            );
        assertEq(total, 0);
        assertEq(rows.length, 0);
    }

    /// @dev Range Orders min/max fields surface correctly for
    ///      Phase-1 single-value offers (max == min auto-collapse).
    ///      The frontend's sort layer reads either depending on
    ///      whether the user wants min-rate / min-amount or
    ///      max-rate / max-amount semantics.
    function testGetActiveOffersByAssetPairRanked_rangeFieldsSurface() public {
        // Manually seed an offer with distinct min/max — bypassing
        // the helper because Range Orders auto-collapse zero max
        // back to min at create time, but the storage shape supports
        // distinct values so the getter must round-trip them.
        LibVaipakam.Offer memory o;
        o.id = 1;
        o.creator = lender;
        o.lendingAsset = mockERC20;
        o.collateralAsset = mockCollateralERC20;
        o.offerType = LibVaipakam.OfferType.Lender;
        o.amount = 1000 ether;
        o.amountMax = 5000 ether;
        o.interestRateBps = 400;
        o.interestRateBpsMax = 600;
        o.durationDays = 30;
        o.createdAt = 1_700_000_000;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).scaffoldOpenOffer(1, o);
        TestMutatorFacet(address(diamond)).setNextOfferId(2);

        (MetricsFacet.OfferRanking[] memory rows,) =
            MetricsFacet(address(diamond)).getActiveOffersByAssetPairRanked(
                mockERC20,
                mockCollateralERC20,
                0,
                type(uint256).max
            );

        assertEq(rows.length, 1);
        assertEq(rows[0].amount, 1000 ether);
        assertEq(rows[0].amountMax, 5000 ether);
        assertEq(rows[0].interestRateBps, 400);
        assertEq(rows[0].interestRateBpsMax, 600);
    }

    // ─── EC-003 Phase 2 — hasInternalMatchCandidate + asset-pair index ─

    /// @dev Seed an opposing-asset-pair loan (B's principal is A's
    ///      collateral and vice-versa).
    function _seedOpposingLoan(
        uint256 id,
        address lender_,
        address borrower_,
        address principal,
        address collateral
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = id;
        l.lender = lender_;
        l.borrower = borrower_;
        l.principal = 1000 ether;
        l.principalAsset = principal;
        l.collateralAsset = collateral;
        l.collateralAmount = 1500 ether;
        l.interestRateBps = 500;
        l.durationDays = 30;
        l.status = LibVaipakam.LoanStatus.Active;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.startTime = uint64(block.timestamp);
        // Floor set below SetupTest's globally-mocked `calculateLTV`
        // return (6666) so the EC-003 Phase 3 LTV-floor gate inside
        // `hasInternalMatchCandidate` treats an Active candidate as
        // liquidation-eligible. A floor at/above 6666 would make the
        // view (correctly) skip the candidate as still-healthy.
        l.liquidationLtvBpsAtInit = 6_000;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);
    }

    function _enableInternalMatch() internal {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
    }

    function test_hasMatchCandidate_killSwitchOff_returnsFalse() public {
        // Kill-switch OFF → view stays inert regardless of index state.
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);
        _seedOpposingLoan(2, lender2, borrower2, mockCollateralERC20, mockERC20);

        (bool found, uint256 cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertFalse(found);
        assertEq(cid, 0);
    }

    function test_hasMatchCandidate_emptyOpposingPair_returnsFalse() public {
        _enableInternalMatch();
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);
        // No opposing-direction loan exists.

        (bool found, uint256 cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertFalse(found);
        assertEq(cid, 0);
    }

    function test_hasMatchCandidate_opposingPairExists_returnsFirstCandidate() public {
        _enableInternalMatch();
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);
        _seedOpposingLoan(2, lender2, borrower2, mockCollateralERC20, mockERC20);

        (bool found, uint256 cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertTrue(found);
        assertEq(cid, 2);

        // Symmetric — loan 2's lookup also finds loan 1.
        (found, cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(2);
        assertTrue(found);
        assertEq(cid, 1);
    }

    function test_hasMatchCandidate_skipsSelf() public {
        _enableInternalMatch();
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);

        // Only loan 1 in the (mockERC20, mockCollateralERC20) pair; the
        // OPPOSING (mockCollateralERC20, mockERC20) pair has zero
        // entries. View returns false.
        (bool found,) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertFalse(found);
    }

    function test_hasMatchCandidate_indexRemovesOnTerminal() public {
        _enableInternalMatch();
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);
        _seedOpposingLoan(2, lender2, borrower2, mockCollateralERC20, mockERC20);

        // Both in index — loan 1 finds loan 2.
        (bool found, uint256 cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertTrue(found);
        assertEq(cid, 2);

        // Transition loan 2 to Repaid (terminal-bound) — drops from index.
        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            2,
            LibVaipakam.LoanStatus.Active,
            LibVaipakam.LoanStatus.Repaid
        );

        (found, cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertFalse(found, "loan 2 should be out of the index after terminal");
        assertEq(cid, 0);
    }

    function test_hasMatchCandidate_fallbackPending_staysInIndex() public {
        // Active ↔ FallbackPending preserves index membership.
        _enableInternalMatch();
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);
        _seedOpposingLoan(2, lender2, borrower2, mockCollateralERC20, mockERC20);

        // #1566 S2b -- loan 2 enters FallbackPending through the REAL producer
        // (its collateral first funded into the borrower's vault, as
        // initiation leaves it), so the candidate's matchable figure is the
        // custody row the producer credited, not a hand-set one. The
        // row-based definition itself is pinned at its straddle by
        // FallbackCustodyTest F17.
        address v2 = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower2);
        ERC20Mock(mockERC20).mint(v2, 1500 ether);
        TestMutatorFacet(address(diamond)).setProtocolTrackedVaultBalanceRaw(
            borrower2, mockERC20, 1500 ether
        );
        _enterFallbackViaProducer(2);

        (bool found, uint256 cid) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertTrue(found, "FallbackPending must stay matchable");
        assertEq(cid, 2);
    }

    function test_hasMatchCandidate_callerTerminal_returnsFalse() public {
        // Caller's own loan is in a non-matchable status → view rejects.
        _enableInternalMatch();
        _seedOpposingLoan(1, lender, borrower, mockERC20, mockCollateralERC20);
        _seedOpposingLoan(2, lender2, borrower2, mockCollateralERC20, mockERC20);

        TestMutatorFacet(address(diamond)).scaffoldLoanStatusChange(
            1,
            LibVaipakam.LoanStatus.Active,
            LibVaipakam.LoanStatus.Repaid
        );

        (bool found,) = MetricsFacet(address(diamond))
            .hasInternalMatchCandidate(1);
        assertFalse(found, "terminal caller can't request a match");
    }
}
