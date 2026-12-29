// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketLoanFacet} from "../src/facets/BasketLoanFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibBasketStage} from "../src/libraries/LibBasketStage.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";

/// @notice Test-only facet: seeds a borrower's basket offer record (whose
///         posting needs part B's offer lien, not on this branch yet) and
///         drives the basket stage and the basket host's leg composition
///         from inside the Diamond.
contract BasketComposeTestHost {
    /// @dev A borrower's basket offer record, written directly.
    function seedBorrowerBasket(uint256 offerId, address lendingAsset, LibVaipakam.BasketLeg[] calldata legs)
        external
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage o = s.offers[offerId];
        o.id = offerId;
        o.offerType = LibVaipakam.OfferType.Borrower;
        o.lendingAsset = lendingAsset;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.durationDays = 30;
        delete s.offerBasketLegs[offerId];
        for (uint256 i; i < legs.length; ++i) {
            s.offerBasketLegs[offerId].push(legs[i]);
        }
    }

    /// @dev Stage the accepting side, then ask the basket host for the
    ///      fill's collateral assets, which composes the loan's legs.
    function assetsWithSide(uint256 offerId, LibVaipakam.BasketLeg[] calldata side)
        external
        returns (address[] memory)
    {
        LibBasketStage.stage(offerId, side);
        return BasketLoanFacet(address(this)).basketLegAssets(offerId);
    }

    /// @dev Ask the basket host for a fill's assets with nothing staged.
    function assetsUnstaged(uint256 offerId) external view returns (address[] memory) {
        return BasketLoanFacet(address(this)).basketLegAssets(offerId);
    }

    /// @dev Stage legs for `offerId` twice in one call.
    function stageTwice(uint256 offerId, LibVaipakam.BasketLeg[] calldata legs) external {
        LibBasketStage.stage(offerId, legs);
        LibBasketStage.stage(offerId, legs);
    }
}

/// @notice #4537 A3b — the basket host's composition of a lender's
///         restatement of a borrower's basket (#4475: the line bound is the
///         borrower's alone), and the basket stage's refusals.
contract BasketComposeTest is SetupTest {
    uint256 internal constant OFFER = 9_001;
    address internal legC;

    function setUp() public {
        setupHelper();
        legC = address(new ERC20Mock("MockLegC", "MLC", 18));
        _priced(mockCollateralERC20);
        _priced(legC);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();

        BasketComposeTestHost host = new BasketComposeTestHost();
        bytes4[] memory sel = new bytes4[](4);
        sel[0] = BasketComposeTestHost.seedBorrowerBasket.selector;
        sel[1] = BasketComposeTestHost.assetsWithSide.selector;
        sel[2] = BasketComposeTestHost.assetsUnstaged.selector;
        sel[3] = BasketComposeTestHost.stageTwice.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        // The borrower's offer: two legs, a line bound on the first.
        LibVaipakam.BasketLeg[] memory offered = new LibVaipakam.BasketLeg[](2);
        offered[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 1_500 ether, 0, 0, 7_000);
        offered[1] = LibVaipakam.BasketLeg(legC, 1_300 ether, 0, 0, 0);
        BasketComposeTestHost(address(diamond)).seedBorrowerBasket(OFFER, mockERC20, offered);
    }

    function _priced(address asset) internal {
        mockOracleLiquidity(asset, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(asset, 1e8, 8);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getAssetPriceStatus.selector, asset),
            abi.encode(OracleFacet.PriceStatus.Priced, uint256(1e8), uint8(8))
        );
    }

    /// @dev The accepting lender's restatement of the borrower's legs.
    function _side(uint16 firstLine) internal view returns (LibVaipakam.BasketLeg[] memory side) {
        side = new LibVaipakam.BasketLeg[](2);
        side[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 1_500 ether, 0, 6_000, firstLine);
        side[1] = LibVaipakam.BasketLeg(legC, 1_300 ether, 0, 5_000, 0);
    }

    /// @notice #4475: a lender restating a borrower's basket carries no line
    ///         bound; a leg that does is refused by name, before any leg is
    ///         priced or moved.
    function test_lenderRestatementWithLineBoundRefused() public {
        vm.expectRevert(
            abi.encodeWithSelector(BasketLoanFacet.BasketLegBoundMisplaced.selector, mockCollateralERC20, uint16(300))
        );
        BasketComposeTestHost(address(diamond)).assetsWithSide(OFFER, _side(300));
    }

    /// @notice The same restatement without a bound composes, in the offer's leg order.
    function test_lenderRestatementWithoutLineBoundComposes() public {
        LibVaipakam.BasketLeg[] memory side = _side(0);
        address[] memory assets = BasketComposeTestHost(address(diamond)).assetsWithSide(OFFER, side);
        assertEq(assets.length, side.length);
        for (uint256 i; i < side.length; ++i) assertEq(assets[i], side[i].asset);
    }

    /// @notice The basket host refuses a fill with no legs staged for it.
    function test_basketFillWithNothingStagedRefused() public {
        vm.expectRevert(abi.encodeWithSelector(LibBasketStage.BasketStageMismatch.selector, OFFER));
        BasketComposeTestHost(address(diamond)).assetsUnstaged(OFFER);
    }

    /// @notice One stage per fill: a second stage in the same call refuses.
    function test_secondStageRefused() public {
        vm.expectRevert(abi.encodeWithSelector(LibBasketStage.BasketStageMismatch.selector, OFFER));
        BasketComposeTestHost(address(diamond)).stageTwice(OFFER, _side(0));
    }

    /// @notice Offer id 0 is never staged.
    function test_stageForOfferZeroRefused() public {
        vm.expectRevert(abi.encodeWithSelector(LibBasketStage.BasketStageMismatch.selector, uint256(0)));
        BasketComposeTestHost(address(diamond)).stageTwice(0, _side(0));
    }
}
