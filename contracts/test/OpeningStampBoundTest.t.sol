// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  OpeningStampBoundTest
 * @notice #4475 — the borrower's bound on a loan's opening stamp (the
 *         liquidation line and the liquidation discount recorded at the
 *         start). Each route carries the borrower's bound to the one check
 *         in `LibCollateralStamp.stamp`:
 *           - a borrower offer stores it; a match or a lender's accept of it
 *             is checked against it;
 *           - a borrower accepting a lender offer signs it in AcceptTerms.
 *         Each is tested at the bound, one step outside it on either figure,
 *         and with a bound of none; the closed discounted route meets any
 *         discount bound; the zero default fails closed; the preview reads
 *         what the stamp records; and depth that falls between signing and
 *         filling (the block before, or inside the filling transaction) is
 *         refused rather than stamped.
 */
contract OpeningStampBoundTest is SetupTest {
    function setUp() public {
        setupHelper();
        mockOraclePrice(mockCollateralERC20, 100e8, 8);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        // Both assets have a tier at opening, so the loan has one and the
        // discounted route is open to it (PRC-535, PRC-615).
        _setTier(mockCollateralERC20);
        _setTier(mockERC20);
        // A discount the stamp can record: effective close-out tier 3.
        _setDepth(3);
    }

    // ── helpers ─────────────────────────────────────────────────────────

    /// @dev Put `asset` in the highest tier, by its depth and its price record.
    function _setTier(address asset) private {
        LibTestAccessLevel.mockForTier(address(diamond), asset, 3);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset),
            abi.encode(uint8(3))
        );
    }

    /// @dev Set the collateral's effective close-out tier (its close-out
    ///      depth tier under its confidence tier, #4083), so the stamp
    ///      records that tier's discount.
    function _setDepth(uint8 tier) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveCloseOutLiquidityTier.selector, mockCollateralERC20),
            abi.encode(tier)
        );
    }

    function _preview() internal view returns (uint16 line, uint16 discount) {
        return CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
    }

    function _params(LibVaipakam.OfferType kind, uint16 minLine, uint16 maxDiscount)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p = LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: 1_000 ether,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 30 ether,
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
            amountMax: 1_000 ether,
            interestRateBpsMax: 500,
            collateralAmountMax: 30 ether,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: minLine,
            maxLiqDiscountBps: maxDiscount,
            dueBy: 0
        });
    }

    function _post(address who, LibVaipakam.CreateOfferParams memory p) internal returns (uint256 id) {
        vm.prank(who);
        id = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), id);
    }

    function _borrowerOffer(uint16 minLine, uint16 maxDiscount) internal returns (uint256) {
        return _post(borrower, _params(LibVaipakam.OfferType.Borrower, minLine, maxDiscount));
    }

    function _lenderOffer() internal returns (uint256) {
        return _post(lender, _params(LibVaipakam.OfferType.Lender, 0, 10_000));
    }

    function _match(uint256 borrowerOfferId) internal returns (uint256 loanId) {
        uint256 lenderOfferId = _lenderOffer();
        loanId = OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, borrowerOfferId);
    }

    function _expectBelow(uint256 line, uint256 boundLine, uint256 discount, uint256 boundDiscount) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                LibCollateralStamp.OpeningStampBelowBound.selector, line, boundLine, discount, boundDiscount
            )
        );
    }

    /// @dev A borrower's accept of a lender offer, signing `minLine` /
    ///      `maxDiscount` in the accept terms. Built and signed before any
    ///      expectRevert so the helper's view calls do not consume it.
    function _signedBorrowerAccept(uint256 offerId, uint16 minLine, uint16 maxDiscount)
        internal
        returns (LibAcceptTerms.AcceptTerms memory t, bytes memory sig)
    {
        t = LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        t.minLiquidationLtvBps = minLine;
        t.maxLiqDiscountBps = maxDiscount;
        sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
    }

    // ── the preview ─────────────────────────────────────────────────────

    /// @notice The preview reads exactly what the stamp records.
    function test_4475_previewMatchesTheStamp() public {
        (uint16 line, uint16 discount) = _preview();
        assertGt(line, 0, "a liquid collateral has a line");
        assertGt(discount, 0, "tier 3 has a discount");
        uint256 loanId = _match(_borrowerOffer(line, discount));
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(ln.liquidationLtvBpsAtInit, line, "line as previewed");
        assertEq(ln.liqDiscountBpsAtInit, discount, "discount as previewed");
    }

    /// @notice #4475 — the accept and match previews report a fill the
    ///         borrower's bound would refuse, through the one host, and pass
    ///         a fill at the bound.
    function test_4475_previewsReportTheBound() public {
        (uint16 line, uint16 discount) = _preview();
        CollateralConcentrationFacet cc = CollateralConcentrationFacet(address(diamond));
        uint256 l = _lenderOffer();

        uint256 outside = _borrowerOffer(line + 1, discount);
        assertTrue(cc.openingStampOutsideBound(outside), "host: outside");
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(l, outside, address(this), address(this)).errorCode),
            uint8(LibOfferMatch.MatchError.OpeningStampOutsideBound),
            "match preview"
        );
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(outside, lender).errorCode),
            uint8(OfferAcceptFacet.AcceptError.OpeningStampOutsideBound),
            "accept preview"
        );

        uint256 atBound = _borrowerOffer(line, discount);
        assertFalse(cc.openingStampOutsideBound(atBound), "host: at the bound");
        assertTrue(
            MatchPreviewFacet(address(diamond)).previewMatch(l, atBound, address(this), address(this)).errorCode
                != LibOfferMatch.MatchError.OpeningStampOutsideBound,
            "match preview at the bound"
        );
        assertFalse(cc.openingStampOutsideBound(l), "a lender offer carries no bound");
    }

    // ── a borrower offer (match) ────────────────────────────────────────

    function test_4475_match_atTheBoundOpens() public {
        (uint16 line, uint16 discount) = _preview();
        assertGt(_match(_borrowerOffer(line, discount)), 0, "opened at the bound");
    }

    function test_4475_match_lineOneStepBelowTheBoundIsRefused() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 b = _borrowerOffer(line + 1, discount);
        uint256 l = _lenderOffer();
        _expectBelow(line, line + 1, discount, discount);
        OfferMatchFacet(address(diamond)).matchOffers(l, b);
    }

    function test_4475_match_discountOneStepAboveTheBoundIsRefused() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 b = _borrowerOffer(line, discount - 1);
        uint256 l = _lenderOffer();
        _expectBelow(line, line, discount, discount - 1);
        OfferMatchFacet(address(diamond)).matchOffers(l, b);
    }

    function test_4475_match_insideTheBoundOpens() public {
        (uint16 line, uint16 discount) = _preview();
        assertGt(_match(_borrowerOffer(line - 1, discount + 1)), 0, "a looser bound opens");
    }

    function test_4475_match_boundOfNoneOpens() public {
        assertGt(_match(_borrowerOffer(0, 10_000)), 0, "no bound opens");
    }

    /// @notice A zero discount ceiling is the default of an unset field: it
    ///         refuses any loan with a discounted route (fails closed).
    function test_4475_match_zeroDefaultFailsClosed() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 b = _borrowerOffer(0, 0);
        uint256 l = _lenderOffer();
        _expectBelow(line, 0, discount, 0);
        OfferMatchFacet(address(diamond)).matchOffers(l, b);
    }

    /// @notice With the discounted route closed for the collateral (tier 0),
    ///         the loan records no discount and meets any discount bound,
    ///         even a ceiling of zero.
    function test_4475_match_closedDiscountedRouteMeetsAnyDiscountBound() public {
        _setDepth(0);
        (uint16 line, uint16 discount) = _preview();
        assertEq(discount, 0, "no discount when the route is closed");
        uint256 loanId = _match(_borrowerOffer(line, 0));
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).liqDiscountBpsAtInit, 0, "none stamped");
    }

    /// @notice Depth that falls after the borrower set the bound (the block
    ///         before the fill) gives a larger discount; the fill is refused
    ///         instead of stamped.
    function test_4475_match_depthRemovedTheBlockBeforeIsRefused() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 b = _borrowerOffer(line, discount);
        uint256 l = _lenderOffer();
        vm.roll(block.number + 1);
        _setDepth(1);
        (, uint16 worse) = _preview();
        assertGt(worse, discount, "less depth, larger discount");
        _expectBelow(line, line, worse, discount);
        OfferMatchFacet(address(diamond)).matchOffers(l, b);
    }

    // ── a lender's accept of a borrower offer ──────────────────────────

    function _lenderAccepts(uint256 borrowerOfferId)
        internal
        returns (LibAcceptTerms.AcceptTerms memory t, bytes memory sig)
    {
        t = LibAcceptTestSigner.buildTerms(address(diamond), lender, borrowerOfferId, true, 0);
        // A lender acceptor's own bound is not read: the borrower offer's is.
        t.minLiquidationLtvBps = 0;
        t.maxLiqDiscountBps = 10_000;
        sig = LibAcceptTestSigner.sign(address(diamond), t, lenderPk);
    }

    function test_4475_lenderAccept_usesTheBorrowerOffersBound() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 ok = _borrowerOffer(line, discount);
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _lenderAccepts(ok);
        vm.prank(lender);
        uint256 loanId = OfferAcceptFacet(address(diamond)).acceptOffer(ok, t, sig);
        assertEq(LoanFacet(address(diamond)).getLoanDetails(loanId).liquidationLtvBpsAtInit, line, "opened");
    }

    function test_4475_lenderAccept_oneStepOutsideIsRefusedWhateverTheLenderSigns() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 tight = _borrowerOffer(line + 1, discount);
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _lenderAccepts(tight);
        _expectBelow(line, line + 1, discount, discount);
        vm.prank(lender);
        OfferAcceptFacet(address(diamond)).acceptOffer(tight, t, sig);
    }

    // ── a borrower's accept of a lender offer (AcceptTerms) ────────────

    function test_4475_borrowerAccept_atTheBoundOpens() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 l = _lenderOffer();
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _signedBorrowerAccept(l, line, discount);
        vm.prank(borrower);
        uint256 loanId = OfferAcceptFacet(address(diamond)).acceptOffer(l, t, sig);
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(ln.liquidationLtvBpsAtInit, line, "line");
        assertEq(ln.liqDiscountBpsAtInit, discount, "discount");
    }

    function test_4475_borrowerAccept_lineOneStepBelowIsRefused() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 l = _lenderOffer();
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _signedBorrowerAccept(l, line + 1, discount);
        _expectBelow(line, line + 1, discount, discount);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(l, t, sig);
    }

    function test_4475_borrowerAccept_discountOneStepAboveIsRefused() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 l = _lenderOffer();
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _signedBorrowerAccept(l, line, discount - 1);
        _expectBelow(line, line, discount, discount - 1);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(l, t, sig);
    }

    function test_4475_borrowerAccept_boundOfNoneOpens() public {
        uint256 l = _lenderOffer();
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _signedBorrowerAccept(l, 0, 10_000);
        vm.prank(borrower);
        assertGt(OfferAcceptFacet(address(diamond)).acceptOffer(l, t, sig), 0, "opened");
    }

    /// @notice The bound is signed: a relayer cannot loosen it.
    function test_4475_borrowerAccept_boundIsSigned() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 l = _lenderOffer();
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _signedBorrowerAccept(l, line + 1, discount);
        t.minLiquidationLtvBps = 0; // loosened after signing
        vm.expectRevert();
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(l, t, sig);
    }

    /// @notice Depth removed inside the accepting transaction itself: the
    ///         stamp reads the depth as it is when the loan opens, and a
    ///         larger discount than signed is refused.
    function test_4475_borrowerAccept_depthRemovedInTheSameTransactionIsRefused() public {
        (uint16 line, uint16 discount) = _preview();
        uint256 l = _lenderOffer();
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _signedBorrowerAccept(l, line, discount);
        _setDepth(1); // same block, before the accept runs
        (, uint16 worse) = _preview();
        _expectBelow(line, line, worse, discount);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(l, t, sig);
    }
}
