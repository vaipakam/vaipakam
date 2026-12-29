// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestBasketLien} from "./helpers/LibTestBasketLien.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestSlotFill} from "./helpers/LibTestSlotFill.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {BasketFacet} from "../src/facets/BasketFacet.sol";
import {BasketOfferFacet} from "../src/facets/BasketOfferFacet.sol";
import {BasketMatchFacet} from "../src/facets/BasketMatchFacet.sol";
import {BasketSlotMatchFacet} from "../src/facets/BasketSlotMatchFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {StandingOfferCheckFacet} from "../src/facets/StandingOfferCheckFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibOfferMatchExecute} from "../src/libraries/LibOfferMatchExecute.sol";
import {LibBasketMatch} from "../src/libraries/LibBasketMatch.sol";
import {LibBasketOfferCreate} from "../src/libraries/LibBasketOfferCreate.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibTiming} from "../src/libraries/LibTiming.sol";
import {BasketSlotFacet} from "../src/facets/BasketSlotFacet.sol";
import {LenderIntentFacet} from "../src/facets/LenderIntentFacet.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {OfferPriceGuardFacet} from "../src/facets/OfferPriceGuardFacet.sol";
import {LibIntentFill} from "../src/libraries/LibIntentFill.sol";
import {PriceRecordFacet} from "../src/facets/PriceRecordFacet.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";

/// @notice Test-only facet: seeds a borrower's basket offer record. Posting
///         one needs part B's offer lien on the legs, which is not on this
///         branch yet, so the record is written directly.
contract BasketMatchTestHost {
    function seedBorrowerBasket(
        uint256 offerId,
        address creator,
        address lendingAsset,
        uint256 amount,
        LibVaipakam.BasketLeg[] calldata legs
    ) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage o = s.offers[offerId];
        o.id = offerId;
        o.creator = creator;
        o.offerType = LibVaipakam.OfferType.Borrower;
        o.assetType = LibVaipakam.AssetType.ERC20;
        o.collateralAssetType = LibVaipakam.AssetType.ERC20;
        o.creatorRiskAndTermsConsent = true;
        o.fillMode = LibVaipakam.FillMode.Aon;
        o.lendingAsset = lendingAsset;
        o.prepayAsset = lendingAsset;
        o.amount = amount;
        o.amountMax = amount;
        o.interestRateBps = 500;
        o.interestRateBpsMax = 500;
        o.durationDays = 30;
        o.createdAt = uint64(block.timestamp);
        o.termsSetAt = uint64(block.timestamp);
        o.expiresAt = type(uint64).max;
        delete s.offerBasketLegs[offerId];
        for (uint256 i; i < legs.length; ++i) {
            s.offerBasketLegs[offerId].push(legs[i]);
        }
    }
}

/// @notice #4537 A3b-2 — matching a lender's basket offer with a borrower's
///         basket offer: the terms, the named-asset rule, the route
///         refusals, the switches, and the path up to the borrower offer's
///         release on its legs (part B's stub).
contract BasketMatchTest is SetupTest {
    uint256 internal constant B_OFFER = 9_001;
    address internal legB;
    address internal legC;
    address internal matcher = makeAddr("basketMatcher");
    uint256 internal offerToken;
    uint256 internal heldA;
    uint256 internal heldC;

    function setUp() public {
        setupHelper();
        legB = address(new ERC20Mock("MockLegB", "MLB", 18));
        legC = address(new ERC20Mock("MockLegC", "MLC", 18));
        _priced(mockCollateralERC20);
        _priced(legB);
        _priced(legC);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        admitBasketTiers();
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);

        BasketMatchTestHost host = new BasketMatchTestHost();
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = BasketMatchTestHost.seedBorrowerBasket.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(host), action: IDiamondCut.FacetCutAction.Add, functionSelectors: sel
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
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

    /// @dev The term the offers of a test name.
    uint256 internal termDays = 30;

    function _params() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 500 ether;
        p.amountMax = 2_000 ether;
        p.interestRateBps = 400;
        p.interestRateBpsMax = 600;
        p.durationDays = termDays;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 0; // #4475: a basket states its bound per leg
    }

    /// @dev A lender's basket offer naming three assets, each with its cap.
    function _postLender() internal returns (uint256 offerId) {
        LibVaipakam.BasketLeg[] memory named = new LibVaipakam.BasketLeg[](3);
        named[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        named[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
        named[2] = LibVaipakam.BasketLeg(legC, 0, 0, 4000, 0);
        vm.prank(lender);
        offerId = BasketOfferFacet(address(diamond)).createBasketOffer(_params(), named, type(uint64).max);
    }

    /// @dev A borrower's basket offer for `amount`, with legs on
    ///      `firstAsset` and legC.
    function _seedBorrower(address firstAsset, uint256 amount) internal {
        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(firstAsset, 1_500 ether, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(legC, 1_300 ether, 0, 0, 0);
        BasketMatchTestHost(address(diamond)).seedBorrowerBasket(B_OFFER, borrower, mockERC20, amount, legs);
    }

    /// @dev The same offer posted through the real entry, both legs funded
    ///      from the borrower's wallet and locked under the offer's lien.
    function _postBorrower(uint256 amount) internal returns (uint256 offerId) {
        LibVaipakam.CreateOfferParams memory p = _params();
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.fillMode = LibVaipakam.FillMode.Aon;
        p.amount = amount;
        p.amountMax = amount;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](2);
        legs[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 1_500 ether, 0, 0, 0);
        legs[1] = LibVaipakam.BasketLeg(legC, 1_300 ether, 0, 0, 0);
        for (uint256 i; i < 2; ++i) {
            ERC20Mock(legs[i].asset).mint(borrower, legs[i].amount);
            vm.prank(borrower);
            IERC20(legs[i].asset).approve(address(diamond), type(uint256).max);
        }
        vm.prank(borrower);
        offerId = BasketOfferFacet(address(diamond)).createBasketOffer(p, legs, type(uint64).max);
        LT.Leg[] memory l = LibTestBasketLien.offerLegs(address(diamond), borrower, offerId);
        assertEq(l.length, 2, "the offer's lien names both legs");
        assertEq(l[0].amount, 1_500 ether);
        assertEq(l[1].amount, 1_300 ether);
        offerToken = OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
        assertFalse(VaipakamNFTFacet(address(diamond)).isPositionRetired(offerToken), "the offer's position is live");
        heldA = IERC20(mockCollateralERC20).balanceOf(_borrowerVault());
        heldC = IERC20(legC).balanceOf(_borrowerVault());
        assertGe(heldA, 1_500 ether, "leg A is in the vault");
        assertGe(heldC, 1_300 ether, "leg C is in the vault");
    }

    function _borrowerVault() internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower);
    }

    /// @dev The fill turned the offer's lien into the loan's over the same
    ///      amounts, moved no collateral, and ended the offer's position.
    function _assertFilled(uint256 loanId, uint256 offerId) internal {
        _assertLoanLien(loanId);
        assertEq(LibTestBasketLien.offerLegs(address(diamond), borrower, offerId).length, 0, "the offer's lien ended");
        assertEq(IERC20(mockCollateralERC20).balanceOf(_borrowerVault()), heldA, "leg A never moved");
        assertEq(IERC20(legC).balanceOf(_borrowerVault()), heldC, "leg C never moved");
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0), 1_500 ether, "leg A locked once");
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, legC, 0), 1_300 ether, "leg C locked once");
        assertTrue(VaipakamNFTFacet(address(diamond)).isPositionRetired(offerToken), "the offer's position ended");
    }

    function _aged() internal {
        vm.warp(LibTiming.termsReadyAt(uint64(block.timestamp)) + 1);
    }

    function _preview(uint256 lenderOfferId) internal view returns (LibOfferMatch.MatchResult memory) {
        return BasketMatchFacet(address(diamond)).previewBasketMatch(lenderOfferId, B_OFFER, matcher, matcher);
    }

    // ── The cadence rule in the previews ─────────────────────────────────

    /// @dev Offers for two years without instalments, posted while periodic
    ///      interest is off.
    function _twoYears() internal {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setMaxOfferDurationDays(2 * 365);
        termDays = 2 * 365;
    }

    function _periodicInterestOn() internal {
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setPeriodicInterestEnabled(true);
    }

    /// @notice The match preview reports a cadence the opening refuses, and
    ///         the match itself keeps the cadence rule's own error.
    function test_previewReportsTheCadence_theMatchKeepsItsError() public {
        _twoYears();
        uint256 lId = _postLender();
        uint256 bId = _postBorrower(1_000 ether);
        _aged();
        BasketMatchFacet m = BasketMatchFacet(address(diamond));
        assertEq(uint8(m.previewBasketMatch(lId, bId, matcher, matcher).errorCode), uint8(LibOfferMatch.MatchError.Ok));
        _periodicInterestOn();
        assertEq(
            uint8(m.previewBasketMatch(lId, bId, matcher, matcher).errorCode),
            uint8(LibOfferMatch.MatchError.CadenceNotAdmitted)
        );
        vm.expectPartialRevert(IVaipakamErrors.CadenceNotAllowed.selector);
        vm.prank(matcher);
        m.matchBasketOffers(lId, bId);
    }

    /// @notice The slot preview reports it the same way.
    function test_slotPreviewReportsTheCadence() public {
        _twoYears();
        _slot(2_000 ether);
        uint256 bId = _postBorrower(1_000 ether);
        _slotAged();
        BasketSlotMatchFacet m = BasketSlotMatchFacet(address(diamond));
        assertEq(
            uint8(m.previewBasketSlot(lender, mockERC20, SLOT, bId, matcher, matcher).errorCode),
            uint8(LibOfferMatch.MatchError.Ok)
        );
        _periodicInterestOn();
        assertEq(
            uint8(m.previewBasketSlot(lender, mockERC20, SLOT, bId, matcher, matcher).errorCode),
            uint8(LibOfferMatch.MatchError.CadenceNotAdmitted)
        );
    }

    // ── A basket offer checked against a quote ───────────────────────────

    /// @notice A basket request is checked against a standing basket offer
    ///         through the basket match, whose refusal it reports.
    function test_standingCheck_basketAgainstBasket() public {
        uint256 lId = _postLender();
        uint256 bId = _postBorrower(1_000 ether);
        _aged();
        StandingOfferCheckFacet c = StandingOfferCheckFacet(address(diamond));
        StandingOfferCheckFacet.Check memory r = c.checkAgainstRequest(lId, bId, 600);
        assertEq(uint8(r.verdict), uint8(StandingOfferCheckFacet.Verdict.Checked));
        assertEq(r.amount, 1_000 ether);
        assertEq(r.rateBps, 500);
        assertTrue(r.beatsQuote);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(false);
        r = c.checkAgainstRequest(lId, bId, 600);
        assertEq(uint8(r.refusedBy), uint8(StandingOfferCheckFacet.RefusedBy.Match));
        assertEq(r.code, uint8(LibOfferMatch.MatchError.MatcherDisabled), "the basket match's own refusal");
    }

    /// @notice A basket and a single collateral are never compared: refused
    ///         by name from either side, and for a quoted amount.
    function test_standingCheck_basketAgainstSingle_refusedByName() public {
        uint256 basket = _postLender();
        LibVaipakam.CreateOfferParams memory p = _params();
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 4_000 ether; // covers the most it lends
        p.collateralAmountMax = 4_000 ether;
        p.maxLiqDiscountBps = 10_000;
        vm.prank(lender);
        uint256 single = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        uint256 basketRequest = _postBorrower(1_000 ether);
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.amount = 1_000 ether;
        p.amountMax = 1_000 ether;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.fillMode = LibVaipakam.FillMode.Aon;
        p.collateralAmount = 2_000 ether;
        p.collateralAmountMax = 2_000 ether;
        ERC20Mock(mockCollateralERC20).mint(borrower, 2_000 ether);
        vm.prank(borrower);
        uint256 singleRequest = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        StandingOfferCheckFacet c = StandingOfferCheckFacet(address(diamond));
        _assertDifferentCollateral(c.checkAgainstRequest(basket, singleRequest, 600));
        _assertDifferentCollateral(c.checkAgainstRequest(single, basketRequest, 600));
        _assertDifferentCollateral(
            c.checkForAmount(basket, borrower, mockERC20, mockCollateralERC20, 30, 2_000 ether, 600)
        );
    }

    function _assertDifferentCollateral(StandingOfferCheckFacet.Check memory r) private pure {
        assertEq(uint8(r.verdict), uint8(StandingOfferCheckFacet.Verdict.Refused));
        assertEq(uint8(r.refusedBy), uint8(StandingOfferCheckFacet.RefusedBy.DifferentCollateral));
        assertEq(r.code, 0);
    }

    // ── The path ─────────────────────────────────────────────────────────

    /// @notice Two baskets that agree preview `Ok` at the borrower's whole
    ///         amount and the overlap rate.
    function test_previewOk() public {
        uint256 lId = _postLender();
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _aged();
        LibOfferMatch.MatchResult memory r = _preview(lId);
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "ok");
        assertEq(r.matchAmount, 1_000 ether, "whole borrower amount");
        assertEq(r.matchRateBps, 500, "overlap rate");
        assertEq(r.reqCollateral, 0, "a basket's collateral is its legs");
        assertEq(r.lenderRemainingPostMatch, 1_000 ether, "lender remaining");
    }

    /// @notice A match that passes every match check runs the ordinary
    ///         accept, releases the borrower offer's lien and opens the loan's
    ///         lien over its legs (#4537 part B).
    function test_matchOpensTheLoanLien() public {
        uint256 lId = _postLender();
        uint256 bId = _postBorrower(1_000 ether);
        _aged();
        vm.prank(matcher);
        uint256 loanId = BasketMatchFacet(address(diamond)).matchBasketOffers(lId, bId);
        _assertFilled(loanId, bId);
    }

    function _assertLoanLien(uint256 loanId) internal {
        LT.Leg[] memory l = LibTestBasketLien.loanLegs(address(diamond), borrower, loanId);
        assertEq(l.length, 2, "one lien names both legs");
        assertEq(l[0].amount, 1_500 ether);
        assertEq(l[1].asset, legC);
        assertEq(l[1].amount, 1_300 ether);
    }

    /// @notice One wallet on both sides is refused by who holds the offer too:
    ///         here the borrower holds the lender's offer.
    function test_borrowerHoldingTheLendersOffer_isSelfTrade() public {
        uint256 lId = _postLender();
        uint256 bId = _postBorrower(1_000 ether);
        LibTestPositionNFT.move(
            address(diamond), OfferCancelFacet(address(diamond)).getOffer(lId).positionTokenId, borrower
        );
        _aged();
        assertEq(
            uint8(BasketMatchFacet(address(diamond)).previewBasketMatch(lId, bId, matcher, matcher).errorCode),
            uint8(LibOfferMatch.MatchError.SelfTrade)
        );
        vm.prank(matcher);
        vm.expectRevert(abi.encodeWithSelector(OfferAcceptFacet.SelfTradeForbidden.selector, borrower));
        BasketMatchFacet(address(diamond)).matchBasketOffers(lId, bId);
    }

    // ── The named-asset rule and the terms ───────────────────────────────

    /// @notice A borrower leg the lender did not name refuses the match.
    function test_unnamedLegRefused() public {
        uint256 lId = _postLender();
        address stranger = address(new ERC20Mock("Stranger", "STR", 18));
        _priced(stranger);
        _seedBorrower(stranger, 1_000 ether);
        _aged();
        assertEq(uint8(_preview(lId).errorCode), uint8(LibOfferMatch.MatchError.AssetMismatch), "preview");
        vm.prank(matcher);
        vm.expectRevert(LibOfferMatchExecute.AssetMismatch.selector);
        BasketMatchFacet(address(diamond)).matchBasketOffers(lId, B_OFFER);
    }

    /// @notice The borrower's amount above the lender's remaining capacity
    ///         refuses the match.
    function test_amountAboveLenderRangeRefused() public {
        uint256 lId = _postLender();
        _seedBorrower(mockCollateralERC20, 3_000 ether);
        _aged();
        assertEq(uint8(_preview(lId).errorCode), uint8(LibOfferMatch.MatchError.AmountNoOverlap), "preview");
        vm.prank(matcher);
        vm.expectRevert(LibOfferMatchExecute.AmountNoOverlap.selector);
        BasketMatchFacet(address(diamond)).matchBasketOffers(lId, B_OFFER);
    }

    /// @notice Terms set too recently refuse the match, naming the offer.
    function test_freshTermsRefused() public {
        uint256 lId = _postLender();
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        assertEq(uint8(_preview(lId).errorCode), uint8(LibOfferMatch.MatchError.TermsTooFresh), "preview");
    }

    // ── Route refusals and switches ──────────────────────────────────────

    /// @notice The basket entry refuses two offers that are not both
    ///         baskets, by name.
    function test_singleOfferRefusedByBasketMatch() public {
        LibVaipakam.CreateOfferParams memory p = _params();
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 4_000 ether;
        p.collateralAmountMax = 4_000 ether;
        ERC20Mock(mockERC20).mint(lender, 2_000 ether);
        vm.prank(lender);
        uint256 singleId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _aged();
        vm.prank(matcher);
        vm.expectRevert(abi.encodeWithSelector(LibBasketMatch.BasketMatchNeedsBaskets.selector, singleId, B_OFFER));
        BasketMatchFacet(address(diamond)).matchBasketOffers(singleId, B_OFFER);
    }

    /// @notice The ordinary match refuses a basket offer: its collateral
    ///         read refuses one by name.
    function test_singleMatchRefusesBaskets() public {
        uint256 lId = _postLender();
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _aged();
        vm.prank(matcher);
        vm.expectPartialRevert(LibLoanCollateral.BasketNotSupported.selector);
        OfferMatchFacet(address(diamond)).matchOffers(lId, B_OFFER);
    }

    /// @notice Ruling condition 2: the ordinary match preview refuses a
    ///         basket offer by name, as the ordinary match does.
    function test_singleMatchPreviewRefusesBaskets() public {
        uint256 lId = _postLender();
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _aged();
        vm.expectPartialRevert(LibLoanCollateral.BasketNotSupported.selector);
        MatchPreviewFacet(address(diamond)).previewMatch(lId, B_OFFER, matcher, matcher);
    }

    /// @notice Ruling condition 2: refinance is not a basket route, so a
    ///         basket offer naming a refinance target is refused at creation.
    function test_basketRefinanceRequestRefusedAtCreation() public {
        LibVaipakam.BasketLeg[] memory named = new LibVaipakam.BasketLeg[](2);
        named[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        named[1] = LibVaipakam.BasketLeg(legB, 0, 0, 5000, 0);
        LibVaipakam.CreateOfferParams memory p = _params();
        p.refinanceTargetLoanId = 1;
        vm.prank(lender);
        vm.expectRevert(LibBasketOfferCreate.BasketOfferShapeInvalid.selector);
        BasketOfferFacet(address(diamond)).createBasketOffer(p, named, type(uint64).max);
    }

    /// @notice Ruling condition 2: the ordinary accept preview refuses a
    ///         basket offer by name: its collateral read refuses one, as the
    ///         ordinary accept's offer check does.
    function test_singleAcceptPreviewRefusesBaskets() public {
        uint256 lId = _postLender();
        _aged();
        vm.expectRevert(
            abi.encodeWithSelector(
                LibLoanCollateral.BasketNotSupported.selector, OfferPreviewFacet.previewAccept.selector
            )
        );
        OfferPreviewFacet(address(diamond)).previewAccept(lId, borrower);
    }

    /// @notice The matching switch off refuses the entry and the preview
    ///         says so.
    function test_switchOffRefused() public {
        uint256 lId = _postLender();
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _aged();
        ConfigFacet(address(diamond)).setPartialFillEnabled(false);
        assertEq(uint8(_preview(lId).errorCode), uint8(LibOfferMatch.MatchError.MatcherDisabled), "preview");
        vm.prank(matcher);
        vm.expectRevert(abi.encodeWithSelector(LibOfferMatchExecute.FunctionDisabled.selector, uint8(3)));
        BasketMatchFacet(address(diamond)).matchBasketOffers(lId, B_OFFER);
    }

    // ── The basket slot fill (A3d-2) ─────────────────────────────────────

    uint8 internal constant SLOT = 1;

    /// @dev A funded basket slot naming mockCollateralERC20 (60%) and legC
    ///      (40%) at a 5% floor, exposure `exposure`, the intent switch on.
    function _slot(uint256 exposure) internal {
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        ERC20Mock(mockERC20).mint(lender, 2_000 ether);
        vm.prank(lender);
        IERC20(mockERC20).approve(address(diamond), 2_000 ether);
        vm.prank(lender);
        LibTestOfferPost.addLendingBalance(address(diamond), mockERC20, 2_000 ether);
        LibVaipakam.BasketLeg[] memory named = new LibVaipakam.BasketLeg[](2);
        named[0] = LibVaipakam.BasketLeg(mockCollateralERC20, 0, 0, 6000, 0);
        named[1] = LibVaipakam.BasketLeg(legC, 0, 0, 4000, 0);
        vm.prank(lender);
        BasketSlotFacet(address(diamond)).setBasketSlot(
            mockERC20,
            SLOT,
            BasketSlotFacet.BasketSlotTerms({
                maxExposure: exposure,
                minRateBps: 500,
                maxDurationDays: uint32(termDays),
                minFillAmount: 100 ether,
                requiresKeeperAuth: false,
                lendUntil: 0,
                acceptsProRata: true // the borrower offer is pro-rata
            }),
            named,
            true,
            LibVaipakam.IntentRateTerms(0, 0, false),
            type(uint64).max
        );
    }

    /// @dev Both the slot's and the borrower offer's terms aged.
    function _slotAged() internal {
        _aged();
        LibTestTiming.waitOutIntentAge(address(diamond), lender, mockERC20, address(0), SLOT);
    }

    /// @dev Hourly checkpoints for the lending asset and `legs`, in the last
    ///      two hours (as `LibTestCalmPair.checkpoint`, for three assets).
    function _calm(address[] memory legs) internal {
        address[] memory assets = new address[](legs.length + 1);
        assets[0] = mockERC20;
        for (uint256 i; i < legs.length; ++i) {
            assets[i + 1] = legs[i];
        }
        vm.warp(((vm.getBlockTimestamp() / 1 hours) + 1) * 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        PriceRecordFacet(address(diamond)).checkpointHourlyPrices(assets);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
    }

    function _one(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _previewSlot() internal view returns (LibOfferMatch.MatchResult memory) {
        return BasketSlotMatchFacet(address(diamond)).previewBasketSlot(lender, mockERC20, SLOT, B_OFFER, matcher, matcher);
    }

    /// @notice A slot and a borrower basket that agree preview `Ok` at the
    ///         borrower's whole amount and the slot's floor.
    function test_slotPreviewOk() public {
        _slot(2_000 ether);
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _slotAged();
        LibOfferMatch.MatchResult memory r = _previewSlot();
        assertEq(uint8(r.errorCode), uint8(LibOfferMatch.MatchError.Ok), "ok");
        assertEq(r.matchAmount, 1_000 ether, "whole borrower amount");
        assertEq(r.matchRateBps, 500, "the slot's floor");
        assertEq(r.reqCollateral, 0, "a basket's collateral is its legs");
    }

    /// @notice The slot preview answers the entry's own gates: a slot owner or
    ///         a solver the opening screen refuses, and standing slots
    ///         switched off.
    function test_slotPreview_answersTheEntryGates() public {
        _slot(2_000 ether);
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _slotAged();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        assertEq(uint8(_previewSlot().errorCode), uint8(LibOfferMatch.MatchError.Ok), "clean parties");
        m.setFlagged(lender, true);
        assertEq(uint8(_previewSlot().errorCode), uint8(LibOfferMatch.MatchError.Sanctioned), "the slot's owner");
        m.setFlagged(lender, false);
        m.setFlagged(matcher, true);
        assertEq(uint8(_previewSlot().errorCode), uint8(LibOfferMatch.MatchError.Sanctioned), "the solver");
        m.setFlagged(matcher, false);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(false);
        assertEq(
            uint8(_previewSlot().errorCode), uint8(LibOfferMatch.MatchError.MatcherDisabled), "standing slots off"
        );
    }

    /// @notice A slot fill that passes the slot's admission and every match
    ///         check draws the lending balance, runs the ordinary accept and
    ///         opens the loan's lien over its legs (#4537 part B).
    function test_slotFillOpensTheLoanLien() public {
        _slot(2_000 ether);
        uint256 bId = _postBorrower(1_000 ether);
        _slotAged();
        address[] memory both = new address[](2);
        both[0] = mockCollateralERC20;
        both[1] = legC;
        _calm(both);
        vm.recordLogs();
        vm.prank(matcher);
        uint256 loanId = BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, bId);
        assertEq(LibTestSlotFill.statedFor(vm.getRecordedLogs(), loanId), 1, "one fill, one waiting time");
        _assertFilled(loanId, bId);
    }

    /// @notice With baskets switched off, neither the match nor the slot fill
    ///         opens a basket loan, though both sides were posted while on.
    function test_basketsOffRefusesMatchAndSlotFill() public {
        uint256 lId = _postLender();
        _slot(2_000 ether);
        uint256 bId = _postBorrower(1_000 ether);
        _slotAged();
        address[] memory both = new address[](2);
        both[0] = mockCollateralERC20;
        both[1] = legC;
        _calm(both);
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(false);
        vm.prank(matcher);
        vm.expectRevert(BasketFacet.BasketsDisabled.selector);
        BasketMatchFacet(address(diamond)).matchBasketOffers(lId, bId);
        vm.prank(matcher);
        vm.expectRevert(BasketFacet.BasketsDisabled.selector);
        BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, bId);
        // Control: the same slot fill opens once baskets are on again.
        vm.prank(owner);
        BasketFacet(address(diamond)).setBasketsEnabled(true);
        vm.prank(matcher);
        _assertFilled(BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, bId), bId);
    }

    /// @notice No slot: refused by the slot rule.
    function test_slotInactiveRefused() public {
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _aged();
        vm.prank(owner);
        LenderIntentFacet(address(diamond)).setLenderIntentEnabled(true);
        assertEq(uint8(_previewSlot().errorCode), uint8(LibOfferMatch.MatchError.WrongOfferType), "preview");
        vm.prank(matcher);
        vm.expectRevert(LibIntentFill.LenderIntentInactive.selector);
        BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, B_OFFER);
    }

    /// @notice A fill past the slot's exposure is refused before any price.
    function test_slotExposureRefused() public {
        _slot(500 ether);
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _slotAged();
        vm.prank(matcher);
        vm.expectRevert(LibIntentFill.LenderIntentExposureExceeded.selector);
        BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, B_OFFER);
    }

    /// @notice Each accepted leg's pair must be calm: a leg with no hourly
    ///         checkpoints refuses the fill, naming its pair.
    function test_slotLegWithoutCheckpointRefused() public {
        _slot(2_000 ether);
        _seedBorrower(mockCollateralERC20, 1_000 ether);
        _slotAged();
        _calm(_one(mockCollateralERC20)); // legC has none
        vm.prank(matcher);
        vm.expectRevert(abi.encodeWithSelector(OfferPriceGuardFacet.IntentPairNoCheckpoint.selector, mockERC20, legC));
        BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, B_OFFER);
    }

    /// @notice A borrower leg the slot does not accept refuses the fill.
    function test_slotUnnamedLegRefused() public {
        _slot(2_000 ether);
        address stranger = address(new ERC20Mock("Stranger", "STR", 18));
        _priced(stranger);
        _seedBorrower(stranger, 1_000 ether);
        _slotAged();
        _calm(_one(legC));
        assertEq(uint8(_previewSlot().errorCode), uint8(LibOfferMatch.MatchError.AssetMismatch), "preview");
        vm.prank(matcher);
        vm.expectRevert(LibOfferMatchExecute.AssetMismatch.selector);
        BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, B_OFFER);
    }

    /// @notice The basket fill host refuses any caller but the Diamond.
    function test_fillBasketSlotIsDiamondOnly() public {
        LibVaipakam.Offer memory L;
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        BasketMatchFacet(address(diamond)).fillBasketSlot(L, new LibVaipakam.BasketLeg[](0), B_OFFER, matcher, SLOT);
    }

    // ── What the makers agreed the assets are ────────────────────────────

    /// @notice The lent asset is no longer liquid, as both posted offers
    ///         recorded it: neither the match nor the slot fill opens a loan.
    function test_lentAssetNoLongerLiquid_refusesMatchAndSlotFill() public {
        uint256 lId = _postLender();
        _slot(2_000 ether);
        uint256 bId = _postBorrower(1_000 ether);
        _slotAged();
        address[] memory both = new address[](2);
        both[0] = mockCollateralERC20;
        both[1] = legC;
        _calm(both);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Illiquid);
        bytes memory refusal = abi.encodeWithSelector(BasketFacet.BasketLendingAssetNotLiquid.selector, mockERC20);
        vm.prank(matcher);
        vm.expectRevert(refusal);
        BasketMatchFacet(address(diamond)).matchBasketOffers(lId, bId);
        vm.prank(matcher);
        vm.expectRevert(refusal);
        BasketSlotMatchFacet(address(diamond)).matchBasketSlot(lender, mockERC20, SLOT, bId);
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        vm.prank(matcher);
        _assertFilled(BasketMatchFacet(address(diamond)).matchBasketOffers(lId, bId), bId);
    }
}
