// test/InitRiskGateRuleTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {DiamondLoupeFacet} from "../src/facets/DiamondLoupeFacet.sol";
import {LibTestPriceDays} from "./helpers/LibTestPriceDays.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title  InitRiskGateRuleTest
 * @notice #2956 — the range-match preview judges whether a pair carries the
 *         initiation risk gate by the same rule as the binding accept
 *         ({LibInitRiskGate.applies}: both legs Liquid). A pair with an
 *         illiquid leg is admitted on both parties' consent, so it carries no
 *         init-LTV check whichever regime is on, and the preview must not
 *         refuse what `matchOffers` would admit. A both-liquid pair still
 *         carries the gate.
 */
contract InitRiskGateRuleTest is SetupTest {
    uint256 constant PRINCIPAL = 5_000 ether;
    uint256 constant COLLATERAL = 10_000 ether;

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(
            VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower),
            type(uint256).max
        );
        vm.prank(borrower);
        ERC20(mockIlliquidERC20).approve(address(diamond), type(uint256).max);
    }

    function _params(LibVaipakam.OfferType offerType, address collateralAsset, uint256 collateral)
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: offerType,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: collateralAsset,
            collateralAmount: collateral,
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
            amountMax: PRINCIPAL,
            interestRateBpsMax: 600,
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
        });
    }

    function _offers(address collateralAsset)
        internal
        returns (uint256 lenderOfferId, uint256 borrowerOfferId)
    {
        return _offersFor(collateralAsset, COLLATERAL);
    }

    function _offersFor(address collateralAsset, uint256 collateral)
        internal
        returns (uint256 lenderOfferId, uint256 borrowerOfferId)
    {
        vm.prank(lender);
        lenderOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, collateralAsset, collateral),
            type(uint64).max
        );
        vm.prank(borrower);
        borrowerOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, collateralAsset, collateral),
            type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOfferId, borrowerOfferId); // #3443
    }

    /// @dev Depth-tiered LTV on, with `asset` measured at tier 0, whose cap
    ///      (40%) is below the 50% these offers ask for.
    function _depthTieredWithTierZero(address asset) internal {
        _depthTiered(asset, 0);
    }

    function _depthTiered(address asset, uint8 tier) internal {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset),
            abi.encode(tier)
        );
        address[] memory quotes = new address[](1);
        quotes[0] = mockERC20;
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPaaAssets(quotes);
        ConfigFacet(address(diamond)).setDepthTieredLtvEnabled(true);
        vm.stopPrank();
    }

    /// @notice A consented pair with an illiquid collateral leg is matchable
    ///         under depth-tiered LTV: the preview reports Ok, and the match
    ///         settles, because neither carries the init-LTV gate.
    function test_illiquidPair_depthTiered_previewAgreesWithMatch() public {
        (uint256 lId, uint256 bId) = _offers(mockIlliquidERC20);
        _depthTieredWithTierZero(mockIlliquidERC20);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lId, bId, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "preview admits the consented illiquid pair");

        OfferMatchFacet(address(diamond)).matchOffers(lId, bId);
        LibVaipakam.Offer memory B = OfferCancelFacet(address(diamond)).getOffer(bId);
        assertEq(B.amountFilled, PRINCIPAL, "the match settles as the preview said");
    }

    /// @notice The same pair is matchable with depth-tiered LTV off too.
    function test_illiquidPair_hfRegime_previewAgreesWithMatch() public {
        (uint256 lId, uint256 bId) = _offers(mockIlliquidERC20);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lId, bId, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "preview admits the consented illiquid pair");

        OfferMatchFacet(address(diamond)).matchOffers(lId, bId);
        LibVaipakam.Offer memory B = OfferCancelFacet(address(diamond)).getOffer(bId);
        assertEq(B.amountFilled, PRINCIPAL, "the match settles as the preview said");
    }

    /// @notice A both-liquid pair still carries the gate: tier-0 collateral
    ///         under depth-tiered LTV is refused by the preview and the match.
    function test_liquidPair_tierZero_stillGated() public {
        (uint256 lId, uint256 bId) = _offers(mockCollateralERC20);
        _depthTieredWithTierZero(mockCollateralERC20);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lId, bId, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.LtvAboveTier), "preview refuses tier-0 liquid collateral");

        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lId, bId);
    }

    /// @dev Tier 2 on both assets with the caps on, and the loan's figures
    ///      computed by the platform, not the shared setup's fixed ones.
    function _tier2RealFigures() internal {
        if (block.timestamp < 100 days) vm.warp(100 days);
        _depthTiered(mockCollateralERC20, 2);
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, mockERC20),
            abi.encode(uint8(2))
        );
        LibTestPriceDays.calm(address(diamond), mockCollateralERC20);
        LibTestPriceDays.calm(address(diamond), mockERC20);
        bytes4[2] memory reads = [RiskFacet.calculateLTV.selector, RiskFacet.calculateHealthFactor.selector];
        for (uint256 i; i < reads.length; ++i) {
            vm.mockFunction(
                address(diamond),
                DiamondLoupeFacet(address(diamond)).facetAddress(reads[i]),
                abi.encodeWithSelector(reads[i])
            );
        }
    }

    function _cap() internal view returns (uint16) {
        return CollateralConcentrationFacet(address(diamond)).newLoanFigures(mockCollateralERC20, mockERC20).capBps;
    }

    /// @notice Offers made at tier 2's cap, then a day of wide price moves
    ///         that lowers it to tier 1's: a loan exactly at the lowered cap
    ///         is shown as clear and opens.
    /// @custom:statement PRC-665
    function test_loweredCap_exactlyAtIt_opens() public {
        _tier2RealFigures();
        assertEq(_cap(), 6_000);
        (uint256 lId, uint256 bId) = _offersFor(mockCollateralERC20, COLLATERAL);
        LibTestPriceDays.swings(address(diamond), mockCollateralERC20, 1_600);
        assertEq(_cap(), 5_000);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lId, bId, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok));
        OfferMatchFacet(address(diamond)).matchOffers(lId, bId);
        assertEq(OfferCancelFacet(address(diamond)).getOffer(bId).amountFilled, PRINCIPAL);
    }

    /// @notice One unit of collateral less: the preview and the opening both
    ///         refuse it.
    /// @custom:statement PRC-665
    function test_loweredCap_oneUnitShort_refusedByPreviewAndOpening() public {
        _tier2RealFigures();
        (uint256 lId, uint256 bId) = _offersFor(mockCollateralERC20, COLLATERAL - 1);
        LibTestPriceDays.swings(address(diamond), mockCollateralERC20, 1_600);

        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lId, bId, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.LtvAboveTier));
        vm.expectRevert();
        OfferMatchFacet(address(diamond)).matchOffers(lId, bId);
    }
}
