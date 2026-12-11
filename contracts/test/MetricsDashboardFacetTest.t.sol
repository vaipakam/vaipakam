// test/MetricsDashboardFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

/**
 * @notice Tests the per-user dashboard surface
 *         (AnalyticalGettersDesign §3.1 / D1–D4): scalar snapshot
 *         + three paginated list views.
 *
 *         Uses TestMutatorFacet to scaffold loans / offers / claims
 *         straight into storage, so the bundled views are exercised
 *         without going through the full lifecycle.
 */
contract MetricsDashboardFacetTest is SetupTest {
    MetricsDashboardFacet internal dash;
    address internal lender2;
    address internal borrower2;

    function setUp() public {
        setupHelper();
        dash = MetricsDashboardFacet(address(diamond));
        lender2 = makeAddr("lender2");
        borrower2 = makeAddr("borrower2");
    }

    // ── scaffolding ────────────────────────────────────────────────────────

    function _seedActiveLoan(
        uint256 loanId,
        address l_,
        address b_
    ) internal {
        _seedLoanStatus(loanId, l_, b_, LibVaipakam.LoanStatus.Active);
    }

    /// @dev #940 — seed a loan in an arbitrary status (e.g. FallbackPending) so
    ///      the active-set dashboard views can be exercised across statuses. The
    ///      per-user loan index is registered by `scaffoldActiveLoan` regardless
    ///      of the stored status.
    function _seedLoanStatus(
        uint256 loanId,
        address l_,
        address b_,
        LibVaipakam.LoanStatus st
    ) internal {
        _seedLoanHeldBy(loanId, l_, b_, st, l_, b_);
    }

    /// @dev #3214 — the lender position token of loan `loanId` is
    ///      `1000 + 2 * loanId`, the borrower's the next id. The loan records
    ///      `l_` / `b_`; the tokens are minted to `lHolder` / `bHolder`, so a
    ///      position received by transfer is a holder unlike the record.
    function _seedLoanHeldBy(
        uint256 loanId,
        address l_,
        address b_,
        LibVaipakam.LoanStatus st,
        address lHolder,
        address bHolder
    ) internal {
        LibVaipakam.Loan memory l;
        l.id = loanId;
        l.lender = l_;
        l.borrower = b_;
        l.principal = 1000 ether;
        l.principalAsset = mockERC20;
        l.collateralAsset = mockERC20;
        l.collateralAmount = 1500 ether;
        l.interestRateBps = 500;
        l.durationDays = 30;
        l.status = st;
        l.assetType = LibVaipakam.AssetType.ERC20;
        l.collateralAssetType = LibVaipakam.AssetType.ERC20;
        l.startTime = uint64(block.timestamp);
        l.lenderTokenId = 1000 + 2 * loanId;
        l.borrowerTokenId = 1001 + 2 * loanId;
        TestMutatorFacet(address(diamond)).scaffoldActiveLoan(loanId, l);
        TestMutatorFacet(address(diamond)).mintNFTRaw(lHolder, l.lenderTokenId);
        TestMutatorFacet(address(diamond)).mintNFTRaw(bHolder, l.borrowerTokenId);
    }

    function _seedOpenOffer(uint256 offerId, address creator_) internal {
        LibVaipakam.Offer memory o;
        o.id = offerId;
        o.creator = creator_;
        o.lendingAsset = mockERC20;
        o.amount = 1000 ether;
        o.accepted = false;
        o.offerType = LibVaipakam.OfferType.Lender;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).scaffoldOpenOffer(offerId, o);
    }

    // ── snapshot scalar reads ──────────────────────────────────────────────

    /// @dev Empty state — every counter zero, every reward 0.
    function testSnapshot_emptyUser() public view {
        MetricsDashboardFacet.DashboardScalars memory snap = dash.getUserDashboardSnapshot(lender);
        assertEq(snap.lenderLoanCount, 0);
        assertEq(snap.borrowerLoanCount, 0);
        assertEq(snap.activeOfferCount, 0);
        assertEq(snap.filledOfferCount, 0);
        assertEq(snap.lenderClaimableCount, 0);
        assertEq(snap.borrowerClaimableCount, 0);
        assertEq(snap.vaultVpfiBalance, 0);
        assertEq(snap.vpfiTier, 0);
    }

    /// @dev User on lender side of one loan + borrower side of another
    ///      yields the expected per-side counts.
    function testSnapshot_countsLenderAndBorrowerSides() public {
        _seedActiveLoan(1, lender, borrower);
        _seedActiveLoan(2, borrower, lender); // role-swapped: lender is borrower here
        TestMutatorFacet(address(diamond)).setNextLoanId(3);

        MetricsDashboardFacet.DashboardScalars memory snap = dash.getUserDashboardSnapshot(lender);
        assertEq(snap.lenderLoanCount, 1);
        assertEq(snap.borrowerLoanCount, 1);
    }

    /// @dev Counts open vs filled offers separately (D4). Both states
    ///      live in the per-user `userOfferIds[creator]` index — only
    ///      the `accepted` flag distinguishes them. We scaffold both
    ///      to populate the per-user index, then flip offer #2's
    ///      accepted flag via `setOffer` to simulate a filled state.
    function testSnapshot_countsOpenAndFilledOffers() public {
        _seedOpenOffer(1, lender);
        _seedOpenOffer(2, lender);

        // Flip offer #2 to accepted=true (filled).
        LibVaipakam.Offer memory filled;
        filled.id = 2;
        filled.creator = lender;
        filled.lendingAsset = mockERC20;
        filled.amount = 1000 ether;
        filled.accepted = true;
        filled.offerType = LibVaipakam.OfferType.Lender;
        filled.assetType = LibVaipakam.AssetType.ERC20;
        filled.collateralAssetType = LibVaipakam.AssetType.ERC20;
        TestMutatorFacet(address(diamond)).setOffer(2, filled);

        MetricsDashboardFacet.DashboardScalars memory snap = dash.getUserDashboardSnapshot(lender);
        assertEq(snap.activeOfferCount, 1);
        assertEq(snap.filledOfferCount, 1);
    }

    // ── paginated loans ────────────────────────────────────────────────────

    function testLoans_lenderSide_returnsRowsWithRisk() public {
        _seedActiveLoan(1, lender, borrower);
        _seedActiveLoan(2, lender, borrower2);
        _seedActiveLoan(3, lender2, borrower); // not for `lender`
        TestMutatorFacet(address(diamond)).setNextLoanId(4);

        (MetricsDashboardFacet.LoanWithRisk[] memory rows, ) = dash.getUserDashboardLoans(
            lender, /* borrowerSide */ false, 0, 50
        );
        assertEq(rows.length, 2);
        // The lean LoanSummary DTO omits the `lender`/`borrower` address
        // fields (they're not needed by the dashboard table, which keys
        // off the connected user). Assert the filter via the loan ids
        // instead — loans 1 & 2 were seeded for `lender`, loan 3 for
        // `lender2`; loan 3 must not surface. Callers needing the
        // address read the single-struct {LoanFacet.getLoanDetails}.
        assertTrue(rows[0].loan.id == 1 || rows[0].loan.id == 2);
        assertTrue(rows[1].loan.id == 1 || rows[1].loan.id == 2);
        assertTrue(rows[0].loan.id != rows[1].loan.id);
    }

    /// @dev #2930 — the cursor is a position in the user's loan index and
    ///      each call reads at most `maxScan` rows of it: a page may be empty
    ///      mid-scan (rows that do not match), and the end is the cursor.
    function testLoans_pagination_cursorAndMaxScan() public {
        _seedActiveLoan(1, lender, borrower);
        _seedActiveLoan(2, borrower, lender2); // `lender` is not a party
        _seedActiveLoan(3, lender, borrower2);
        _seedActiveLoan(4, lender, borrower);
        TestMutatorFacet(address(diamond)).setNextLoanId(5);

        (MetricsDashboardFacet.LoanWithRisk[] memory page1, uint256 c1) =
            dash.getUserDashboardLoans(lender, false, 0, 2);
        assertEq(page1.length, 2, "rows 0-1 of lender's index are loans 1 and 3");
        assertEq(c1, 2);
        (MetricsDashboardFacet.LoanWithRisk[] memory page2, uint256 c2) =
            dash.getUserDashboardLoans(lender, false, c1, 2);
        assertEq(page2.length, 1);
        assertEq(page2[0].loan.id, 4);
        assertEq(c2, 3, "the end is the index length");
        (MetricsDashboardFacet.LoanWithRisk[] memory page3, uint256 c3) =
            dash.getUserDashboardLoans(lender, false, c2, 2);
        assertEq(page3.length, 0);
        assertEq(c3, c2, "a call at the end makes no progress");

        (MetricsDashboardFacet.LoanWithRisk[] memory borrowerPage, uint256 cb) =
            dash.getUserDashboardLoans(lender, true, 0, 2);
        assertEq(borrowerPage.length, 0, "lender holds no borrower side in rows 0-1");
        assertEq(cb, 2, "an empty page still advances the cursor");
    }

    function testLoans_revertsOnLimitTooLarge() public {
        vm.expectRevert(
            abi.encodeWithSelector(MetricsDashboardFacet.LimitTooLarge.selector, 101, 100)
        );
        dash.getUserDashboardLoans(lender, false, 0, 101);
    }

    // ── unified both-sides loans ───────────────────────────────────────────

    /// @dev User on both sides yields one merged page; the per-row
    ///      `borrowerSide` tag distinguishes which side they hold.
    /// @dev #940 — a FallbackPending loan is still borrower-curable (until the
    ///      lender claims), so it MUST appear in the active-set dashboard views
    ///      and counts. The old `status != Active` filter silently dropped it,
    ///      risking a borrower missing the cure window on the connected app.
    function testLoans_includeFallbackPending_940() public {
        _seedActiveLoan(1, lender, borrower);
        _seedLoanStatus(2, lender, borrower2, LibVaipakam.LoanStatus.FallbackPending);
        TestMutatorFacet(address(diamond)).setNextLoanId(3);

        // Lender-side paginated view surfaces BOTH loans.
        (MetricsDashboardFacet.LoanWithRisk[] memory rows, ) =
            dash.getUserDashboardLoans(lender, /* borrowerSide */ false, 0, 50);
        assertEq(rows.length, 2, "FallbackPending loan surfaces in dashboard loans");

        // Unified both-sides view surfaces BOTH.
        (MetricsDashboardFacet.LoanWithRiskAndSide[] memory both, ) =
            dash.getUserDashboardLoansBothSides(lender, 0, 50);
        assertEq(both.length, 2, "both-sides view surfaces FallbackPending");

        // Headline snapshot counts include the FallbackPending loan.
        MetricsDashboardFacet.DashboardScalars memory snap =
            dash.getUserDashboardSnapshot(lender);
        assertEq(snap.lenderLoanCount, 2, "lender count includes FallbackPending");
    }

    function testLoansBothSides_unifiedMergedPage() public {
        // 1 lender-side loan + 2 borrower-side loans (where `lender` is
        // actually the borrower); 1 unrelated loan that shouldn't surface.
        _seedActiveLoan(1, lender, borrower);
        _seedActiveLoan(2, borrower, lender);
        _seedActiveLoan(3, borrower2, lender);
        _seedActiveLoan(4, lender2, borrower2);
        TestMutatorFacet(address(diamond)).setNextLoanId(5);

        (MetricsDashboardFacet.LoanWithRiskAndSide[] memory rows, ) =
            dash.getUserDashboardLoansBothSides(lender, 0, 50);
        assertEq(rows.length, 3);

        // Locate the lender-side row + verify its tag is borrowerSide=false.
        bool foundLenderSide;
        uint256 borrowerSideCount;
        for (uint256 i = 0; i < rows.length; i++) {
            if (!rows[i].borrowerSide) foundLenderSide = true;
            else borrowerSideCount += 1;
        }
        assertTrue(foundLenderSide);
        assertEq(borrowerSideCount, 2);
    }

    function testLoansBothSides_revertsOnLimitTooLarge() public {
        vm.expectRevert(
            abi.encodeWithSelector(MetricsDashboardFacet.LimitTooLarge.selector, 101, 100)
        );
        dash.getUserDashboardLoansBothSides(lender, 0, 101);
    }

    // ── paginated offers ───────────────────────────────────────────────────

    function testOffers_openOnly() public {
        _seedOpenOffer(1, lender);
        _seedOpenOffer(2, lender);
        _seedOpenOffer(3, lender2); // not for `lender`
        TestMutatorFacet(address(diamond)).setNextOfferId(4);

        (LibMetricsTypes.OfferSummary[] memory openOffers, ) =
            dash.getUserDashboardOffers(lender, /* filledOnly */ false, 0, 50);
        assertEq(openOffers.length, 2);
        // The lean OfferSummary DTO omits the `creator` address; assert
        // the filter via the offer id instead (offers 1 & 2 seeded for
        // `lender`, offer 3 for `lender2`). Callers needing the creator
        // read the single-struct {OfferCancelFacet.getOffer}.
        assertTrue(openOffers[0].id == 1 || openOffers[0].id == 2);

        (LibMetricsTypes.OfferSummary[] memory filledOffers, ) =
            dash.getUserDashboardOffers(lender, true, 0, 50);
        assertEq(filledOffers.length, 0);
    }

    function testOffers_revertsOnLimitTooLarge() public {
        vm.expectRevert(
            abi.encodeWithSelector(MetricsDashboardFacet.LimitTooLarge.selector, 101, 100)
        );
        dash.getUserDashboardOffers(lender, false, 0, 101);
    }

    // ── paginated claimables ───────────────────────────────────────────────

    function testClaimables_lenderSide() public {
        // #941 — a claim is payable only on a terminal status, so the row is
        // seeded on a repaid loan.
        _seedLoanStatus(1, lender, borrower, LibVaipakam.LoanStatus.Repaid);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        // Populate the lender claim — Raw setters touch the
        // {asset, amount} fields independently; default `claimed`
        // boolean is false which is what we want.
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(1, mockERC20);
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(1, 200 ether);

        (uint256[] memory loanIds, LibVaipakam.ClaimInfo[] memory claims, ) =
            dash.getUserDashboardClaimables(lender, /* borrowerSide */ false, 0, 50);
        assertEq(loanIds.length, 1);
        assertEq(loanIds[0], 1);
        assertEq(claims[0].amount, 200 ether);
    }

    function testClaimables_revertsOnLimitTooLarge() public {
        vm.expectRevert(
            abi.encodeWithSelector(MetricsDashboardFacet.LimitTooLarge.selector, 101, 100)
        );
        dash.getUserDashboardClaimables(lender, false, 0, 101);
    }

    /// @dev #941 — an NFT return carries amount 0 and is still a claim: the
    ///      dashboard lists it on both sides, exactly as the claim would pay it.
    function testClaimables_nftRowsWithZeroAmountAreListed() public {
        _seedLoanStatus(1, lender, borrower, LibVaipakam.LoanStatus.Repaid);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(1, mockERC20);
        TestMutatorFacet(address(diamond)).setLenderClaimNFTFieldsRaw(
            1, LibVaipakam.AssetType.ERC721, 7, 1
        );
        TestMutatorFacet(address(diamond)).setBorrowerClaimAssetRaw(1, mockERC20);
        TestMutatorFacet(address(diamond)).setBorrowerClaimNFTFieldsRaw(
            1, LibVaipakam.AssetType.ERC721, 9, 1
        );

        (uint256[] memory lIds, LibVaipakam.ClaimInfo[] memory lClaims, ) =
            dash.getUserDashboardClaimables(lender, false, 0, 50);
        assertEq(lIds.length, 1, "lender NFT return listed");
        assertEq(lClaims[0].amount, 0);
        assertEq(lClaims[0].tokenId, 7);

        (uint256[] memory bIds, LibVaipakam.ClaimInfo[] memory bClaims, ) =
            dash.getUserDashboardClaimables(borrower, true, 0, 50);
        assertEq(bIds.length, 1, "borrower NFT collateral return listed");
        assertEq(bClaims[0].tokenId, 9);

        MetricsDashboardFacet.DashboardScalars memory snapL = dash.getUserDashboardSnapshot(lender);
        assertEq(snapL.lenderClaimableCount, 1, "lender count matches the list");
        MetricsDashboardFacet.DashboardScalars memory snapB = dash.getUserDashboardSnapshot(borrower);
        assertEq(snapB.borrowerClaimableCount, 1, "borrower count matches the list");
    }

    /// @dev #941 — a row on a loan the claim refuses (still Active) is not
    ///      listed, whatever it holds.
    function testClaimables_nonTerminalLoanNotListed() public {
        _seedActiveLoan(1, lender, borrower);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(1, mockERC20);
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(1, 200 ether);
        (uint256[] memory loanIds, , ) = dash.getUserDashboardClaimables(lender, false, 0, 50);
        assertEq(loanIds.length, 0);
    }

    // ── #3214: keyed on the holder; offers by the one state rule ──────────

    /// @dev A position received by transfer shows for its holder and not for
    ///      the wallet the loan first recorded, in the loan views and the
    ///      snapshot counts.
    function testLoans_keyOnTheHolderNotTheRecordedParty() public {
        _seedLoanHeldBy(1, lender, borrower, LibVaipakam.LoanStatus.Active, lender2, borrower);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);

        (MetricsDashboardFacet.LoanWithRisk[] memory sender, ) = dash.getUserDashboardLoans(lender, false, 0, 50);
        assertEq(sender.length, 0, "the sender no longer sees the loan");
        (MetricsDashboardFacet.LoanWithRisk[] memory holder, ) = dash.getUserDashboardLoans(lender2, false, 0, 50);
        assertEq(holder.length, 1, "the holder sees it");
        assertEq(holder[0].loan.id, 1);

        (MetricsDashboardFacet.LoanWithRiskAndSide[] memory both, ) =
            dash.getUserDashboardLoansBothSides(lender2, 0, 50);
        assertEq(both.length, 1);
        assertFalse(both[0].borrowerSide, "held as the lender side");

        assertEq(dash.getUserDashboardSnapshot(lender).lenderLoanCount, 0);
        assertEq(dash.getUserDashboardSnapshot(lender2).lenderLoanCount, 1);
    }

    /// @dev A claim is listed for the wallet it pays (the holder), never for
    ///      the recorded party that gave the position away.
    function testClaimables_keyOnTheHolderNotTheRecordedParty() public {
        _seedLoanHeldBy(1, lender, borrower, LibVaipakam.LoanStatus.Repaid, lender2, borrower);
        TestMutatorFacet(address(diamond)).setNextLoanId(2);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(1, mockERC20);
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(1, 200 ether);

        (uint256[] memory senderIds, , ) = dash.getUserDashboardClaimables(lender, false, 0, 50);
        assertEq(senderIds.length, 0, "no payout listed for the sender");
        (uint256[] memory holderIds, LibVaipakam.ClaimInfo[] memory claims, ) =
            dash.getUserDashboardClaimables(lender2, false, 0, 50);
        assertEq(holderIds.length, 1, "the payout is listed for the holder");
        assertEq(claims[0].amount, 200 ether);

        assertEq(dash.getUserDashboardSnapshot(lender).lenderClaimableCount, 0);
        assertEq(dash.getUserDashboardSnapshot(lender2).lenderClaimableCount, 1);
    }

    /// @dev The per-position claim-pending rule, positional, and its guards.
    function testClaimPendingBatch_perPosition() public {
        _seedLoanStatus(1, lender, borrower, LibVaipakam.LoanStatus.Repaid);
        _seedActiveLoan(2, lender, borrower);
        TestMutatorFacet(address(diamond)).setNextLoanId(3);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(1, mockERC20);
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(1, 200 ether);
        TestMutatorFacet(address(diamond)).setLenderClaimAssetRaw(2, mockERC20);
        TestMutatorFacet(address(diamond)).setLenderClaimAmountRaw(2, 200 ether);

        uint256[] memory ids = new uint256[](4);
        bool[] memory sides = new bool[](4);
        ids[0] = 1; // repaid, lender row
        ids[1] = 1; sides[1] = true; // repaid, nothing on the borrower side
        ids[2] = 2; // still active: the claim refuses it
        ids[3] = 99; // unknown
        bool[] memory pending = dash.getClaimPendingBatch(ids, sides);
        assertTrue(pending[0]);
        assertFalse(pending[1]);
        assertFalse(pending[2]);
        assertFalse(pending[3]);

        vm.expectRevert(abi.encodeWithSelector(MetricsDashboardFacet.BatchLengthMismatch.selector, 4, 3));
        dash.getClaimPendingBatch(ids, new bool[](3));
        vm.expectRevert(abi.encodeWithSelector(MetricsDashboardFacet.BatchTooLarge.selector, 251, 250));
        dash.getClaimPendingBatch(new uint256[](251), new bool[](251));
    }

    /// @dev A cancelled offer (deleted, its id still indexed) and an expired
    ///      one are neither open nor filled, in the list and the snapshot.
    function testOffers_cancelledAndExpiredAreNotOpen() public {
        _seedOpenOffer(1, lender);
        _seedOpenOffer(2, lender);
        _seedOpenOffer(3, lender);
        TestMutatorFacet(address(diamond)).setNextOfferId(4);
        // Offer 2: cancelled (the record is deleted).
        LibVaipakam.Offer memory gone;
        TestMutatorFacet(address(diamond)).setOffer(2, gone);
        // Offer 3: expired.
        LibVaipakam.Offer memory lapsed;
        lapsed.id = 3;
        lapsed.creator = lender;
        lapsed.lendingAsset = mockERC20;
        lapsed.amount = 1000 ether;
        lapsed.offerType = LibVaipakam.OfferType.Lender;
        lapsed.assetType = LibVaipakam.AssetType.ERC20;
        lapsed.collateralAssetType = LibVaipakam.AssetType.ERC20;
        lapsed.expiresAt = uint64(block.timestamp + 1);
        TestMutatorFacet(address(diamond)).setOffer(3, lapsed);
        vm.warp(block.timestamp + 2);

        (LibMetricsTypes.OfferSummary[] memory open, ) = dash.getUserDashboardOffers(lender, false, 0, 50);
        assertEq(open.length, 1, "only the live offer is open");
        assertEq(open[0].id, 1);
        (LibMetricsTypes.OfferSummary[] memory filled, ) = dash.getUserDashboardOffers(lender, true, 0, 50);
        assertEq(filled.length, 0);
        MetricsDashboardFacet.DashboardScalars memory snap = dash.getUserDashboardSnapshot(lender);
        assertEq(snap.activeOfferCount, 1);
        assertEq(snap.filledOfferCount, 0);
    }
}
