// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestExposure} from "./helpers/LibTestExposure.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title ExposureLimitTest
 * @notice #4164 — the exposure limit end to end on the real Diamond: a loan
 *         whose collateral would take its asset's pledged total past the
 *         limit is refused `ExposureLimitReached` at opening, naming the room
 *         left and what it would pledge, and the accept and match previews
 *         report the same refusal first (PRC-540). One unit inside the room
 *         opens. Both assets are priced $1, so units and value agree.
 * @dev The pledged total is set by hand (`LibTestExposure.setPledged`) to put
 *      the asset next to its limit without opening a hundred loans; no test
 *      here closes a loan in the collateral asset.
 */
contract ExposureLimitTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    /// @dev Four times the principal: with the asset at its limit the
    ///      concentration is High, and the cap of an asset with no tier is
    ///      then 30%.
    uint256 internal constant COLLATERAL = 4000 ether;

    function setUp() public {
        setupHelper();
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);
        // A fresh deploy: no proven tier, so the limit is the floor size's
        // (SetupTest gives the asset a deep one for every other suite).
        LibTestExposure.setProven(address(diamond), mockCollateralERC20, 0);
        // The loan's own ratio, in place of the shared setup's 66.66%.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(PRINCIPAL * LibVaipakam.BASIS_POINTS / COLLATERAL)
        );
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _cc() internal view returns (CollateralConcentrationFacet) {
        return CollateralConcentrationFacet(address(diamond));
    }

    function _params(LibVaipakam.OfferType kind) internal view returns (LibVaipakam.CreateOfferParams memory) {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: kind,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: COLLATERAL,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: true,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: PRINCIPAL,
            interestRateBpsMax: 500,
            collateralAmountMax: COLLATERAL,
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

    function _prepareVaults() internal {
        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.startPrank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
        vm.startPrank(borrower);
        ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
    }

    function _postLenderOffer() internal returns (uint256 offerId) {
        _prepareVaults();
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), _params(LibVaipakam.OfferType.Lender), type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    /// @dev Put the collateral asset's pledged total `room` units under its
    ///      limit. The asset has no proven tier here (a fresh deploy), so the
    ///      limit is the floor size's.
    function _leaveRoom(uint256 room) internal {
        uint256 limitAmount = _cc().getExposure(mockCollateralERC20).limitAmount;
        assertGt(limitAmount, room, "the limit is readable and above the room");
        LibTestExposure.setPledged(address(diamond), mockCollateralERC20, limitAmount - room);
        assertEq(_cc().getExposure(mockCollateralERC20).roomAmount, room);
    }

    // ─── Accept ───────────────────────────────────────────────────────────

    /// @custom:statement PRC-540
    function test_Accept_PastTheLimit_RefusedWithItsPreview() public {
        uint256 offerId = _postLenderOffer();
        _leaveRoom(COLLATERAL - 1);
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.ExposureLimitReached),
            "the accept preview names the limit"
        );
        (bool admitted, uint256 room) = _cc().previewNewExposure(mockCollateralERC20, COLLATERAL);
        assertFalse(admitted);
        assertEq(room, COLLATERAL - 1);

        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ExposureLimitReached.selector, mockCollateralERC20, COLLATERAL - 1, COLLATERAL
            )
        );
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
        assertFalse(OfferCancelFacet(address(diamond)).getOffer(offerId).accepted, "still on the book");
    }

    /// @custom:statement PRC-540
    function test_Accept_ExactlyTheRoom_Opens() public {
        uint256 offerId = _postLenderOffer();
        _leaveRoom(COLLATERAL);
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.None)
        );
        uint256 before = _cc().getExposure(mockCollateralERC20).pledged;
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
        CollateralConcentrationFacet.Exposure memory e = _cc().getExposure(mockCollateralERC20);
        assertEq(e.pledged, before + COLLATERAL, "the loan's collateral joins the total");
        assertEq(e.roomAmount, 0, "the asset is now at its limit");
    }

    // ─── Match ────────────────────────────────────────────────────────────

    /// @custom:statement PRC-540
    function test_Match_PastTheLimit_RefusedWithItsPreview() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lo = _postLenderOffer();
        vm.prank(borrower);
        uint256 bo =
            LibTestOfferPost.poster().createOffer(address(diamond), _params(LibVaipakam.OfferType.Borrower), type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
        LibTestTiming.waitOutTermsAge(address(diamond), lo);
        _leaveRoom(COLLATERAL - 1);
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.ExposureLimitReached), "the match preview says why");
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ExposureLimitReached.selector, mockCollateralERC20, COLLATERAL - 1, COLLATERAL
            )
        );
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    // ─── The lending limit, the other side ────────────────────────────────

    /// @dev Put what is owed in the lending asset `room` units under its limit.
    function _leaveLendingRoom(uint256 room) internal {
        uint256 limitAmount = _cc().getLending(mockERC20).limitAmount;
        assertGt(limitAmount, room, "the limit is readable and above the room");
        LibTestExposure.setOwed(address(diamond), mockERC20, limitAmount - room);
        assertEq(_cc().getLending(mockERC20).roomAmount, room);
    }

    /// @dev An accept one unit past the lending limit is refused, and its
    ///      preview says why; at the limit both pass and the total is full.
    /// @custom:statement PRC-663
    function test_Accept_LendingLimit_PreviewAndAcceptAgree() public {
        uint256 offerId = _postLenderOffer();
        _leaveLendingRoom(PRINCIPAL - 1);
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.LendingLimitReached),
            "the accept preview names the limit"
        );
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.LendingLimitReached.selector, mockERC20, PRINCIPAL - 1, PRINCIPAL
            )
        );
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);

        _leaveLendingRoom(PRINCIPAL);
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.None)
        );
        uint256 before = _cc().getLending(mockERC20).owed;
        _signAndAcceptOffer(borrower, borrowerPk, offerId);
        assertEq(_cc().getLending(mockERC20).owed, before + PRINCIPAL, "the principal joins what is owed");
        assertEq(_cc().getLending(mockERC20).roomAmount, 0, "the asset is now at its limit");
    }

    /// @dev The same through a match.
    /// @custom:statement PRC-663
    function test_Match_LendingLimit_PreviewAndMatchAgree() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lo = _postLenderOffer();
        vm.prank(borrower);
        uint256 bo = LibTestOfferPost.poster().createOffer(
            address(diamond), _params(LibVaipakam.OfferType.Borrower), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), bo);
        LibTestTiming.waitOutTermsAge(address(diamond), lo);
        _leaveLendingRoom(PRINCIPAL - 1);
        LibOfferMatch.MatchResult memory r =
            MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.LendingLimitReached), "the match preview says why");
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.LendingLimitReached.selector, mockERC20, PRINCIPAL - 1, PRINCIPAL
            )
        );
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);

        _leaveLendingRoom(PRINCIPAL);
        r = MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this));
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "room for exactly this loan");
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
        assertEq(_cc().getLending(mockERC20).roomAmount, 0, "the asset is now at its limit");
    }
}
