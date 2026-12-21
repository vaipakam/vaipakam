// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LoanOpenRecordFacet} from "../src/facets/LoanOpenRecordFacet.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibDueBy} from "../src/libraries/LibDueBy.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";

/**
 * @title DueByRequestTest
 * @notice #4734 — a borrower request may name the date its loan must be
 *         repaid by in place of a term. The loan's term is the whole days
 *         left to that date at the moment it fills (rounded down), so every
 *         part of a borrowing filled on different days is due on or before
 *         the same date, and the loan clock itself is unchanged.
 *
 *         Covered: the creation rule (term and date stored; refused with a
 *         term, on a lender offer, too close, with no end or an end too
 *         late), the match (term at fill, a pro-rata lender with a longer
 *         term fills it, a shorter lender is refused, the preview agrees)
 *         and the direct accept (the signed term must be the term at fill).
 */
contract DueByRequestTest is SetupTest {
    uint256 internal t0;

    function setUp() public {
        setupHelper();
        // Collateral at $100 keeps every fixture inside the opening bounds
        // (same fixture as BorrowerPartialFillTest).
        mockOraclePrice(mockCollateralERC20, 100e8, 8);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        t0 = block.timestamp;
    }

    // ── Helpers ──────────────────────────────────────────────────────

    function _request(uint256 durationDays, uint64 dueBy, uint64 expiresAt, LibVaipakam.OfferType kind)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        bool isBorrower = kind == LibVaipakam.OfferType.Borrower;
        p = LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: isBorrower ? 1_000 : 5_000,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 1_500,
            durationDays: durationDays,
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
            amountMax: isBorrower ? 10_000 : 5_000,
            interestRateBpsMax: 600,
            collateralAmountMax: isBorrower ? 4_000 : 1_500,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: expiresAt,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: dueBy
        });
    }

    function _post(address creator, LibVaipakam.CreateOfferParams memory p) internal returns (uint256 id) {
        vm.prank(creator);
        id = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), id);
    }

    /// @dev A request due 10 days and 12 hours from setUp, open for 9 days.
    function _dueByRequest() internal returns (uint256 id, uint64 dueBy) {
        dueBy = uint64(t0 + 10 days + 12 hours);
        id = _post(borrower, _request(0, dueBy, uint64(t0 + 9 days), LibVaipakam.OfferType.Borrower));
    }

    function _lender(uint256 durationDays) internal returns (uint256) {
        return _post(lender, _request(durationDays, 0, 0, LibVaipakam.OfferType.Lender));
    }

    function _offer(uint256 id) internal view returns (LibVaipakam.Offer memory) {
        return OfferCancelFacet(address(diamond)).getOffer(id);
    }

    function _expectCreateRevert(LibVaipakam.CreateOfferParams memory p, bytes memory err) internal {
        vm.prank(borrower);
        vm.expectRevert(err);
        LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
    }

    // ── Creation ─────────────────────────────────────────────────────

    function test_createStoresDateAndTermNow() public {
        (uint256 id, uint64 dueBy) = _dueByRequest();
        LibVaipakam.Offer memory o = _offer(id);
        assertEq(o.dueBy, dueBy, "date stored");
        assertEq(o.durationDays, 10, "term = whole days left at creation");
    }

    function test_refusedWithATerm() public {
        uint64 dueBy = uint64(t0 + 10 days);
        _expectCreateRevert(
            _request(30, dueBy, uint64(t0 + 5 days), LibVaipakam.OfferType.Borrower),
            abi.encodeWithSelector(LibDueBy.DueByWithTerm.selector, 30)
        );
    }

    function test_refusedWithNeitherTermNorDate() public {
        _expectCreateRevert(
            _request(0, 0, 0, LibVaipakam.OfferType.Borrower),
            abi.encodeWithSelector(OfferCreateFacet.InvalidOfferType.selector)
        );
    }

    function test_refusedOnALenderOffer() public {
        LibVaipakam.CreateOfferParams memory p =
            _request(0, uint64(t0 + 10 days), uint64(t0 + 5 days), LibVaipakam.OfferType.Lender);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibDueBy.DueByNotBorrowerErc20Request.selector));
        LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
    }

    function test_refusedLessThanOneWholeDayAway() public {
        uint64 dueBy = uint64(t0 + 20 hours);
        _expectCreateRevert(
            _request(0, dueBy, uint64(t0 + 1 hours), LibVaipakam.OfferType.Borrower),
            abi.encodeWithSelector(LibDueBy.DueByTooClose.selector, dueBy, t0)
        );
    }

    function test_refusedWithNoEnd() public {
        uint64 dueBy = uint64(t0 + 10 days);
        _expectCreateRevert(
            _request(0, dueBy, 0, LibVaipakam.OfferType.Borrower),
            abi.encodeWithSelector(LibDueBy.DueByEndTooLate.selector, uint64(0), uint256(dueBy) - 1 days)
        );
    }

    function test_refusedWhenOpenInsideTheLastDay() public {
        uint64 dueBy = uint64(t0 + 10 days);
        uint64 end = uint64(t0 + 9 days + 1);
        _expectCreateRevert(
            _request(0, dueBy, end, LibVaipakam.OfferType.Borrower),
            abi.encodeWithSelector(LibDueBy.DueByEndTooLate.selector, end, uint256(dueBy) - 1 days)
        );
    }

    // ── Match ────────────────────────────────────────────────────────

    function test_matchTermIsWholeDaysLeftAtFill() public {
        (uint256 bo, uint64 dueBy) = _dueByRequest();
        uint256 lo = _lender(30);
        vm.warp(t0 + 3 days);
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "preview: matchable");
        vm.expectEmit(false, true, false, true, address(diamond));
        emit LoanOpenRecordFacet.LoanTermFromDueBy(0, bo, dueBy, 7);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 7, "10d12h - 3d = 7 whole days");
    }

    function test_secondPartFilledLaterIsDueNoLater() public {
        (uint256 bo, uint64 dueBy) = _dueByRequest();
        uint256 lo1 = _lender(30);
        vm.warp(t0 + 1 days);
        uint256 a = OfferMatchFacet(address(diamond)).matchOffers(lo1, bo);
        uint256 lo2 = _lender(30);
        vm.warp(t0 + 4 days + 6 hours);
        uint256 b = OfferMatchFacet(address(diamond)).matchOffers(lo2, bo);
        LibVaipakam.Loan memory la = LoanFacet(address(diamond)).getLoanDetails(a);
        LibVaipakam.Loan memory lb = LoanFacet(address(diamond)).getLoanDetails(b);
        assertEq(la.durationDays, 9, "first part: 9 whole days");
        assertEq(lb.durationDays, 6, "second part: 6 whole days");
        assertLe(la.startTime + la.durationDays * 1 days, dueBy, "first part due by the date");
        assertLe(lb.startTime + lb.durationDays * 1 days, dueBy, "second part due by the date");
    }

    function test_shorterLenderTermIsRefused() public {
        (uint256 bo,) = _dueByRequest();
        uint256 lo = _lender(5);
        vm.warp(t0 + 3 days); // 7 days left, lender lends for 5
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.DurationMismatch), "preview refuses");
        vm.expectRevert(abi.encodeWithSignature("DurationMismatch()"));
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    function test_previewReportsExpiryBeforeTheDate() public {
        (uint256 bo,) = _dueByRequest();
        uint256 lo = _lender(30);
        vm.warp(t0 + 9 days + 18 hours); // past the end, inside the last day
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.OfferExpired), "expired first");
    }

    // ── Direct accept ────────────────────────────────────────────────

    function test_acceptSignsTheTermAtFill() public {
        (uint256 bo,) = _dueByRequest();
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), lender, bo, true, 0);
        vm.warp(t0 + 3 days);
        t.deadline = t0 + 3 days + 1 hours; // via-IR may cache block.timestamp across vm.warp

        // Signed at creation's 10 days: refused, the term is now 7.
        bytes memory stale = LibAcceptTestSigner.sign(address(diamond), t, lenderPk);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(9)));
        OfferAcceptFacet(address(diamond)).acceptOffer(bo, t, stale);

        t.durationDays = 7;
        // The date itself is signed and bound: a different date is refused.
        t.dueBy = t.dueBy + 1 days;
        bytes memory otherDate = LibAcceptTestSigner.sign(address(diamond), t, lenderPk);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.OfferTermsMismatch.selector, uint8(25)));
        OfferAcceptFacet(address(diamond)).acceptOffer(bo, t, otherDate);
        t.dueBy = t.dueBy - 1 days;

        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, lenderPk);
        vm.prank(lender);
        uint256 loanId = OfferAcceptFacet(address(diamond)).acceptOffer(bo, t, sig);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).durationDays, 7, "loan runs the term at fill");
    }
}
