// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {BasketLiveLoanBase} from "./helpers/BasketLiveLoanBase.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibBasketAcceptTerms} from "../src/libraries/LibBasketAcceptTerms.sol";
import {LibBasketSaleTerms} from "../src/libraries/LibBasketSaleTerms.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibRiskAccess} from "../src/libraries/LibRiskAccess.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {BasketAcceptFacet} from "../src/facets/BasketAcceptFacet.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLoanFacet} from "../src/facets/BasketLoanFacet.sol";
import {BasketMatchFacet} from "../src/facets/BasketMatchFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {LenderAdvanceFacet} from "../src/facets/LenderAdvanceFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title BasketLenderSaleTest
/// @notice #4537 — a lender sells its side of an open basket loan: into a
///         standing lender basket offer, or by listing it and letting a buyer
///         accept with each leg signed. The basket never moves: its legs, their
///         lien and the vault holding them are the same after the sale.
contract BasketLenderSaleTest is BasketLiveLoanBase {
    address internal buyer;
    uint256 internal buyerPk;

    function setUp() public override {
        super.setUp();
        (buyer, buyerPk) = makeAddrAndKey("basketBuyer");
        _walletMoney(buyer, 10_000 ether);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _named(uint16 capA, uint16 capB) internal view returns (LibVaipakam.BasketLeg[] memory named) {
        named = new LibVaipakam.BasketLeg[](2);
        named[0] = LibVaipakam.BasketLeg(tokA, 0, 0, capA, 0);
        named[1] = LibVaipakam.BasketLeg(tokB, 0, 0, capB, 0);
    }

    /// @dev `buyer`'s standing lender basket offer with the loan's own terms.
    function _buyOffer(LibVaipakam.BasketLeg[] memory named) internal returns (uint256 id) {
        LibVaipakam.Loan memory loan = _loan();
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = loan.principal;
        p.amountMax = loan.principal;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.durationDays = 90;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.allowsPartialRepay = loan.allowsPartialRepay;
        p.periodicInterestCadence = loan.periodicInterestCadence;
        p.fillMode = LibVaipakam.FillMode.Partial;
        vm.prank(buyer);
        id = BasketOfferFacet(address(diamond)).createBasketOffer(p, named, type(uint64).max);
        LibTestTiming.backdateTerms(address(diamond), id);
    }

    function _sell(uint256 buyOfferId) internal {
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            LOAN, buyOfferId, 0, type(uint256).max, type(uint64).max
        );
    }

    /// @dev The lender lists its position; returns the listing's offer id.
    function _list() internal returns (uint256 id) {
        vm.prank(lender);
        EarlyWithdrawalFacet(address(diamond)).createLoanSaleOffer(
            LOAN, 500, true, 2 days, 0, type(uint256).max, type(uint64).max
        );
        id = SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(LOAN);
        assertGt(id, 0, "listed");
    }

    /// @dev What `buyer` signs for listing `id`: the loan live, each leg.
    function _signed(uint256 id) internal returns (LibBasketAcceptTerms.BasketAcceptTerms memory b) {
        b.terms = LibAcceptTestSigner.buildSaleTerms(address(diamond), buyer, id, true, LOAN);
        b.terms.collateralAmount = 0;
        b.terms.maxLiqDiscountBps = 0;
        b.terms.acknowledgedIlliquidCollateralAsset = address(0);
        LibVaipakam.BasketLeg[] memory l = _legs();
        b.legs = new LibBasketAcceptTerms.CollateralLeg[](l.length);
        for (uint256 i; i < l.length; ++i) {
            b.legs[i] = LibBasketAcceptTerms.CollateralLeg(l[i].asset, l[i].amount, OPENING_CAP, 0);
        }
    }

    function _sig(LibBasketAcceptTerms.BasketAcceptTerms memory b) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(buyerPk, LibBasketAcceptTerms.digestFor(b, LibAcceptTestSigner.vaultOf(address(diamond), buyer)));
        return abi.encodePacked(r, s, v);
    }

    function _accept(uint256 id, LibBasketAcceptTerms.BasketAcceptTerms memory b, bytes memory err) internal {
        bytes memory sig = _sig(b);
        vm.prank(buyer);
        if (err.length != 0) vm.expectRevert(err);
        BasketAcceptFacet(address(diamond)).acceptBasketOffer(id, b, sig);
    }

    /// @dev The first refusal, if any.
    function _codes(SaleExitVerdictFacet.SaleRefusal[] memory r) internal pure returns (bool, bytes memory) {
        return (r.length == 0, r.length == 0 ? bytes("") : r[0].reason);
    }

    struct Verdict {
        SaleExitVerdictFacet.SaleRefusal[] direct;
        SaleExitVerdictFacet.SaleRefusal[] listing;
    }

    function _verdict() internal view returns (Verdict memory v) {
        (v.direct, v.listing) = SaleExitVerdictFacet(address(diamond)).saleExitVerdict(LOAN, lender);
    }

    /// @dev The basket did not move and the buyer holds the loan.
    function _assertSold() internal view {
        assertEq(LibTestPositionNFT.core(address(diamond)).ownerOf(_loan().lenderTokenId), buyer, "the buyer holds it");
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "the loan runs on");
        (,,, uint256[3] memory liened) = CollateralLienFacet(address(diamond)).getBasketLien(LOAN);
        assertEq(_legs()[0].amount, PLEDGED_A, "leg A record");
        assertEq(_legs()[1].amount, PLEDGED_B, "leg B record");
        assertEq(liened[0], PLEDGED_A, "leg A lien");
        assertEq(liened[1], PLEDGED_B, "leg B lien");
        assertGe(IERC20(tokA).balanceOf(_vaultOf(borrower)), PLEDGED_A, "leg A stays in the borrower's vault");
        assertGe(IERC20(tokB).balanceOf(_vaultOf(borrower)), PLEDGED_B, "leg B stays in the borrower's vault");
    }

    // ─── The direct sale ─────────────────────────────────────────────────

    /// @notice A basket offer naming both legs at caps they fit buys the loan:
    ///         the seller is paid into its vault, the basket stays put.
    function test_direct_soldIntoABasketOffer() public {
        uint256 id = _buyOffer(_named(6_500, 6_000));
        (bool ok, bytes memory why, uint256 sellerNet,,) =
            EarlyWithdrawalDirectFacet(address(diamond)).previewDirectSale(LOAN, id, lender);
        assertTrue(ok, vm.toString(why));
        uint256 before = _own(lender, mockERC20);
        vm.prank(lender);
        _sell(id);
        _assertSold();
        assertEq(_own(lender, mockERC20) - before, sellerNet, "as previewed");
        assertEq(_own(lender, mockERC20) - before, 1_000 ether, "the seller is paid the principal");
    }

    /// @notice A cap below what a leg opened at refuses, naming the leg.
    function test_direct_refusesACapTheLegExceeds() public {
        uint256 id = _buyOffer(_named(6_000, 5_999));
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibBasketSaleTerms.BasketSaleLegCapAbove.selector, tokB, OPENING_CAP, uint16(5_999))
        );
        _sell(id);
    }

    /// @notice An offer that does not name one of the loan's assets refuses.
    function test_direct_refusesAnAssetTheOfferDoesNotName() public {
        LibVaipakam.BasketLeg[] memory named = _named(6_000, 6_000);
        address other = address(new ERC20Mock("Other", "OTH", 18));
        _price(other, 100 * 1e8);
        mockOracleLiquidity(other, LibVaipakam.LiquidityStatus.Liquid);
        named[1].asset = other;
        admitBasketTiers();
        uint256 id = _buyOffer(named);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibBasketSaleTerms.BasketSaleLegMismatch.selector, tokB));
        _sell(id);
    }

    /// @notice A leg whose asset is paused stops both routes, whichever leg.
    function test_eitherLegPausedStopsTheSale() public {
        uint256 id = _buyOffer(_named(6_000, 6_000));
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(tokB);
        bytes memory err = abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, tokB);
        (, bytes memory direct) = _codes(_verdict().direct);
        (, bytes memory listing) = _codes(_verdict().listing);
        assertEq(direct, err);
        assertEq(listing, err);
        vm.prank(lender);
        vm.expectRevert(err);
        _sell(id);
    }

    // ─── The listing ─────────────────────────────────────────────────────

    /// @notice The listing is a basket request naming the loan's assets with
    ///         no amount and no lien, and completes when a buyer accepts it.
    function test_listing_acceptedByABuyer() public {
        uint256 id = _list();
        (LibVaipakam.CollateralKind kind, LibVaipakam.BasketLeg[] memory l) =
            BasketFacet(address(diamond)).getOfferCollateral(id);
        assertEq(uint8(kind), uint8(LibVaipakam.CollateralKind.Basket));
        assertEq(l.length, 2);
        assertEq(l[0].asset, tokA);
        assertEq(l[0].amount + l[1].amount, 0, "the listing pledges nothing");

        uint256 before = _own(lender, mockERC20);
        _accept(id, _signed(id), "");
        _assertSold();
        assertGt(_own(lender, mockERC20), before, "the seller is paid into its vault");
    }

    /// @notice A lender leaves with the basket switch off: no basket opens.
    function test_listing_worksWithBasketsOff() public {
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        uint256 id = _list();
        _accept(id, _signed(id), "");
        _assertSold();
    }

    /// @notice A leg below what the buyer signed refuses; a leg above passes.
    function test_listing_signedAmountIsTheLeast() public {
        uint256 id = _list();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _signed(id);
        b.legs[1].amount = PLEDGED_B + 1;
        _accept(
            id,
            b,
            abi.encodeWithSelector(
                LibBasketSaleTerms.BasketSaleLegBelowSigned.selector, tokB, PLEDGED_B, PLEDGED_B + 1
            )
        );
        b.legs[1].amount = PLEDGED_B - 1 ether;
        _accept(id, b, "");
        _assertSold();
    }

    /// @notice The buyer's cap is held against each leg's recorded cap; zero
    ///         states none.
    function test_listing_signedCapBindsEachLeg() public {
        uint256 id = _list();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _signed(id);
        b.legs[0].capBps = OPENING_CAP - 1;
        _accept(
            id,
            b,
            abi.encodeWithSelector(
                LibBasketSaleTerms.BasketSaleLegCapAbove.selector, tokA, OPENING_CAP, OPENING_CAP - 1
            )
        );
        b.legs[0].capBps = 0;
        _accept(id, b, "");
        _assertSold();
    }

    /// @notice Another order, or fewer legs, is another basket.
    function test_listing_signedLegsMustNameTheLoans() public {
        uint256 id = _list();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _signed(id);
        (b.legs[0], b.legs[1]) = (b.legs[1], b.legs[0]);
        _accept(id, b, abi.encodeWithSelector(LibBasketSaleTerms.BasketSaleLegMismatch.selector, tokB));
    }

    /// @notice A matcher cannot fill a listing.
    function test_listing_refusedByTheMatch() public {
        uint256 lId = _buyOffer(_named(6_000, 6_000));
        uint256 id = _list();
        LibOfferMatch.MatchResult memory r =
            BasketMatchFacet(address(diamond)).previewBasketMatch(lId, id, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.SaleVehicleTagged));
    }

    /// @notice The preview states the loan's live figures and no block, and
    ///         names a refusal the accept would raise.
    function test_listing_preview() public {
        uint256 id = _list();
        LibBasketAcceptTerms.BasketAcceptTerms memory b = _signed(id);
        BasketLoanFacet.BasketAcceptPreview memory p =
            BasketLoanFacet(address(diamond)).previewBasketAccept(id, buyer, b.legs);
        assertEq(p.assets.length, 2);
        assertEq(p.assets[1], tokB);
        assertEq(p.refusal.length, 0, "nothing refuses");
        assertGt(p.healthFactor, 1.5e18);
        assertGt(p.powerValue, 0);

        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(tokB);
        p = BasketLoanFacet(address(diamond)).previewBasketAccept(id, buyer, b.legs);
        assertEq(p.refusal, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, tokB));
        vm.prank(owner);
        AdminFacet(address(diamond)).unpauseAsset(tokB);

        _price(tokA, 100 * 1e8);
        p = BasketLoanFacet(address(diamond)).previewBasketAccept(id, buyer, b.legs);
        assertGt(p.refusal.length, 0, "a fallen basket refuses");
    }

    /// @notice Cancelling the listing leaves the basket and its lien alone.
    function test_listing_cancelled() public {
        uint256 id = _list();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(id);
        assertEq(SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(LOAN), 0);
        (,,, uint256[3] memory liened) = CollateralLienFacet(address(diamond)).getBasketLien(LOAN);
        assertEq(liened[0], PLEDGED_A);
        assertEq(liened[1], PLEDGED_B);
    }

    /// @notice Anyone clears a listing past its expiry.
    function test_listing_tornDownOnceExpired() public {
        _list();
        vm.warp(vm.getBlockTimestamp() + 3 days);
        OfferCancelFacet(address(diamond)).teardownStaleSaleListing(LOAN);
        assertEq(SaleExitVerdictFacet(address(diamond)).getLoanSaleOffer(LOAN), 0);
        assertEq(_legs()[0].amount, PLEDGED_A);
    }

    /// @notice Only the Diamond, from the listing step, posts a listing.
    function test_listingEntryIsDiamondOnly() public {
        LibVaipakam.CreateOfferParams memory p;
        LibVaipakam.BasketLeg[] memory l = _legs();
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketOfferFacet(address(diamond)).createBasketSaleOffer(lender, p, l);
        vm.prank(address(diamond));
        vm.expectPartialRevert(bytes4(keccak256("BasketOfferShapeInvalid()")));
        BasketOfferFacet(address(diamond)).createBasketSaleOffer(lender, p, l);
    }

    // ─── Risk access ─────────────────────────────────────────────────────

    /// @notice The buyer's risk access is asked for every leg on both routes.
    function test_riskAccessAskedForEveryLeg() public {
        uint256 direct = _buyOffer(_named(6_000, 6_000));
        _tier(mockERC20, 3);
        _tier(tokA, 3);
        _tier(tokB, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        vm.prank(lender);
        vm.expectPartialRevert(LibRiskAccess.RiskTierTooLow.selector);
        _sell(direct);
    }

    function _tier(address asset, uint8 tier) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset),
            abi.encode(tier)
        );
    }

    // ─── The answers a lender reads ──────────────────────────────────────

    /// @notice A healthy basket loan has no refusal on either route, and only
    ///         a buy offer can take it.
    function test_verdictAndOptionsAnswer() public view {
        (bool direct, bytes memory why) = _codes(_verdict().direct);
        assertTrue(direct, vm.toString(why));
        (bool listing, bytes memory whyListing) = _codes(_verdict().listing);
        assertTrue(listing, vm.toString(whyListing));
        LenderCashOutFacet.CashOptions memory o =
            LenderCashOutFacet(address(diamond)).cashOptions(_loan().lenderTokenId, lender, 0);
        assertEq(o.sourceKinds.length, 1);
        assertEq(uint8(o.sourceKinds[0]), uint8(LenderCashOutFacet.SourceKind.BuyOffer));
    }

    /// @notice An advance is refused by name, not by a failed read.
    function test_advanceRefusalsNameTheBasket() public view {
        SaleExitVerdictFacet.SaleRefusal[] memory r =
            LenderAdvanceFacet(address(diamond)).advanceRefusals(LOAN, lender, 1 ether);
        bytes32 want = keccak256(
            abi.encodeWithSelector(
                LibLoanCollateral.BasketNotSupported.selector, LenderAdvanceFacet.takeAdvance.selector
            )
        );
        bool found;
        for (uint256 i; i < r.length; ++i) {
            if (keccak256(r[i].reason) == want) found = true;
        }
        assertTrue(found);
    }

    /// @notice Admission: under the health floor (1); past what the recorded
    ///         caps allow (5); an unpriced or illiquid leg (6); fit (0).
    function test_admissionCodes() public {
        (uint8 code, uint256 a, uint256 b) = SaleAdmissionFacet(address(diamond)).saleAdmission(LOAN);
        assertEq(code, 0);
        _price(tokA, 150 * 1e8);
        (code, a, b) = SaleAdmissionFacet(address(diamond)).saleAdmission(LOAN);
        assertEq(code, 1);
        assertLt(a, b, "below the floor");
        _price(tokA, 400 * 1e8);
        mockOracleLiquidity(tokB, LibVaipakam.LiquidityStatus.Illiquid);
        (code,,) = SaleAdmissionFacet(address(diamond)).saleAdmission(LOAN);
        assertEq(code, 6);
    }

    /// @notice The value a sale's checks read counts every leg.
    function test_loanValueCountsEveryLeg() public view {
        // 1,000 lent at 1,000; 5,000 of A at 400 and 5,000 of B at 100.
        assertEq(NumeraireValueFacet(address(diamond)).getLiquidLoanValue(LOAN), 3_500_000e18);
    }
}
