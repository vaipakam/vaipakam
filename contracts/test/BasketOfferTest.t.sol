// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {MetricsDashboardFacet} from "../src/facets/MetricsDashboardFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {LibMetricsTypes} from "../src/libraries/LibMetricsTypes.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibTestBasketLien} from "./helpers/LibTestBasketLien.sol";
import {LibBasketOfferCreate} from "../src/libraries/LibBasketOfferCreate.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice #4537 A3 — posting and cancelling a basket offer.
contract BasketOfferTest is SetupTest {
    event BasketLegsOffered(
        uint256 indexed offerId, address[] assets, uint256[] amounts, uint16[] lenderCapsBps, uint16[] minLinesBps
    );

    address internal legB;

    function setUp() public {
        setupHelper();
        legB = address(new ERC20Mock("MockLegB", "MLB", 18));
        ERC20Mock(legB).mint(borrower, 100_000 ether);
        _priced(mockCollateralERC20);
        _priced(legB);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();
    }

    function _priced(address asset) internal {
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Liquid);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
    }

    function _params(LibVaipakam.OfferType side) internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = side;
        p.lendingAsset = mockERC20;
        p.amount = 1_000 ether;
        p.amountMax = 1_000 ether;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.durationDays = 30;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.fillMode = side == LibVaipakam.OfferType.Borrower ? LibVaipakam.FillMode.Aon : LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 0; // #4475: a basket states its bound per leg
    }

    function _lenderLegs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        legs[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
    }

    function _borrowerLegs() internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 900 ether, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(legB, 900 ether, 0, 0, 0);
    }

    function _postLender() internal returns (uint256 offerId) {
        vm.prank(lender);
        offerId = BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), _lenderLegs(), type(uint64).max
        );
    }

    function test_lenderBasketOfferIsPostedWithItsLegs() public {
        uint256 before = IERC20(mockERC20).balanceOf(lender);
        address[] memory assets = new address[](2);
        assets[0] = mockCollateralERC20;
        assets[1] = legB;
        uint256[] memory amounts = new uint256[](2);
        uint16[] memory caps = new uint16[](2);
        caps[0] = 6000;
        caps[1] = 5000;
        vm.expectEmit(false, false, false, true, address(diamond));
        emit BasketLegsOffered(0, assets, amounts, caps, new uint16[](2));
        uint256 offerId = _postLender();

        assertEq(before - IERC20(mockERC20).balanceOf(lender), 1_000 ether, "principal into the vault");
        (LibVaipakam.CollateralKind kind, LibVaipakam.BasketLeg[] memory legs) =
            BasketFacet(address(diamond)).getOfferCollateral(offerId);
        assertEq(uint8(kind), uint8(LibVaipakam.CollateralKind.Basket));
        assertEq(legs.length, 2);
        assertEq(legs[0].asset, mockCollateralERC20);
        assertEq(legs[0].lenderCapBps, 6000);
        assertEq(legs[1].asset, legB);
        assertEq(legs[1].lenderCapBps, 5000);
    }

    function test_lenderBasketOfferCanBeCancelled() public {
        uint256 offerId = _postLender();
        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY + 1);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        // The offer record is gone, so its collateral reads as none.
        (, LibVaipakam.BasketLeg[] memory legs) = BasketFacet(address(diamond)).getOfferCollateral(offerId);
        assertEq(legs.length, 0, "a cancelled offer holds no collateral");
    }

    /// A basket row in a batched read states its kind and leaves the single
    /// collateral fields empty, so one basket never blanks a mixed page.
    function test_batchedReadsCarryABasketRowBesideASingleOne() public {
        uint256 basketId = _postLender();
        ERC20Mock(mockERC20).mint(lender, 1_000 ether);
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 1_800 ether;
        p.collateralAmountMax = 1_800 ether;
        vm.prank(lender);
        uint256 singleId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);

        uint256[] memory ids = new uint256[](2);
        ids[0] = basketId;
        ids[1] = singleId;
        LibMetricsTypes.OfferView[] memory views = MetricsDashboardFacet(address(diamond)).getOffersWithState(ids);
        assertEq(uint8(views[0].collateralKind), uint8(LibVaipakam.CollateralKind.Basket));
        assertEq(views[0].collateralAsset, address(0), "basket row names no single asset");
        assertEq(views[0].collateralAmount, 0);
        assertEq(uint8(views[1].collateralKind), uint8(LibVaipakam.CollateralKind.Single));
        assertEq(views[1].collateralAsset, mockCollateralERC20);

        (LibMetricsTypes.OfferSummary[] memory all,) =
            MetricsFacet(address(diamond)).getUserAllOffersWithDetails(lender, 0, 10);
        assertEq(all.length, 2);
        assertEq(uint8(all[0].collateralKind), uint8(LibVaipakam.CollateralKind.Basket));
        (LibMetricsTypes.OfferSummary[] memory dash,) =
            MetricsDashboardFacet(address(diamond)).getUserDashboardOffers(lender, false, 0, 10);
        assertEq(dash.length, 2);
    }

    function test_refusedWhileSwitchedOff() public {
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        vm.prank(lender);
        vm.expectRevert(BasketFacet.BasketsDisabled.selector);
        BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), _lenderLegs(), type(uint64).max
        );
    }

    function test_lenderLegWithoutItsOwnCapRefused() public {
        LibVaipakam.BasketLeg[] memory legs = _lenderLegs();
        legs[1].lenderCapBps = 0;
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, legB));
        BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), legs, type(uint64).max
        );
    }

    /// @notice #4475: a lender's leg carries no line bound; the bound is
    ///         the borrower's alone.
    function test_lenderLegWithLineBoundRefused() public {
        LibVaipakam.BasketLeg[] memory legs = _lenderLegs();
        legs[0].minLineBps = 7000;
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegTermsInvalid.selector, mockCollateralERC20));
        BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), legs, type(uint64).max
        );
    }

    /// @notice #4475: a basket states its bound per leg, so the offer's
    ///         single bound fields (line and discount) must be zero.
    function test_singleBoundFieldsRefused() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        p.minLiquidationLtvBps = 7000;
        vm.prank(lender);
        vm.expectRevert(LibBasketOfferCreate.BasketOfferShapeInvalid.selector);
        BasketOfferFacet(address(diamond)).createBasketOffer(p, _lenderLegs(), type(uint64).max);
        p.minLiquidationLtvBps = 0;
        p.maxLiqDiscountBps = 10_000;
        vm.prank(lender);
        vm.expectRevert(LibBasketOfferCreate.BasketOfferShapeInvalid.selector);
        BasketOfferFacet(address(diamond)).createBasketOffer(p, _lenderLegs(), type(uint64).max);
    }

    function test_unpricedLegRefused() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, legB),
            abi.encode(OracleFacet.PriceStatus.Divergent, uint256(0), uint8(0))
        );
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegNotPriced.selector, legB, uint8(2)));
        BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), _lenderLegs(), type(uint64).max
        );
    }

    /// @dev A basket loan is priced on both sides: a lending asset that is not
    ///      liquid now is refused on either side's offer, whatever its price.
    function test_illiquidLendingAssetRefused() public {
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLendingAssetNotLiquid.selector, mockERC20));
        BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), _lenderLegs(), type(uint64).max
        );
    }

    function test_illiquidLegRefused() public {
        mockOracleLiquidity(legB, LibVaipakam.LiquidityStatus.Illiquid);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(BasketFacet.BasketLegNotLiquid.selector, legB));
        BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Lender), _lenderLegs(), type(uint64).max
        );
    }

    function test_singleCollateralFieldRefused() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Lender);
        p.collateralAsset = mockCollateralERC20;
        vm.prank(lender);
        vm.expectRevert(LibBasketOfferCreate.BasketOfferShapeInvalid.selector);
        BasketOfferFacet(address(diamond)).createBasketOffer(p, _lenderLegs(), type(uint64).max);
    }

    function test_borrowerBasketOfferMustFillWhole() public {
        LibVaipakam.CreateOfferParams memory p = _params(LibVaipakam.OfferType.Borrower);
        p.fillMode = LibVaipakam.FillMode.Partial;
        vm.prank(borrower);
        vm.expectRevert(LibBasketOfferCreate.BasketOfferShapeInvalid.selector);
        BasketOfferFacet(address(diamond)).createBasketOffer(p, _borrowerLegs(), type(uint64).max);
    }

    /// @notice #4537 part B — a borrower's basket offer locks its legs in the
    ///         creator's vault under ONE lien naming each leg with its amount,
    ///         and its cancel releases that lien whole.
    function test_borrowerBasketOfferLiensEveryLegAndCancelReleases() public {
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        IERC20(legB).approve(address(diamond), type(uint256).max);
        uint256 offerId = BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Borrower), _borrowerLegs(), type(uint64).max
        );
        vm.stopPrank();
        LT.Leg[] memory legs = LibTestBasketLien.offerLegs(address(diamond), borrower, offerId);
        assertEq(legs.length, 2, "one lien names both legs");
        assertEq(legs[0].asset, mockCollateralERC20);
        assertEq(legs[0].amount, 900 ether);
        assertEq(legs[1].asset, legB);
        assertEq(legs[1].amount, 900 ether);

        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY + 1);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(LibTestBasketLien.offerLegs(address(diamond), borrower, offerId).length, 0, "the cancel ends the lien");
    }

    /// @notice PLT-129 — closing a basket offer in a pause moves no leg; anyone
    ///         clears it afterwards, and every leg is the borrower's again.
    function test_closeInPause_basketOffer_isClearedByAnyone() public {
        vm.startPrank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        IERC20(legB).approve(address(diamond), type(uint256).max);
        uint256 offerId = BasketOfferFacet(address(diamond)).createBasketOffer(
            _params(LibVaipakam.OfferType.Borrower), _borrowerLegs(), type(uint64).max
        );
        vm.stopPrank();
        AdminFacet(address(diamond)).pause();
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).closeOfferInPause(offerId);
        assertEq(LibTestBasketLien.offerLegs(address(diamond), borrower, offerId).length, 2, "both legs still set aside");
        AdminFacet(address(diamond)).unpause();
        vm.prank(makeAddr("basketCleaner"));
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(LibTestBasketLien.offerLegs(address(diamond), borrower, offerId).length, 0, "the clearing ends the lien");
    }
}
