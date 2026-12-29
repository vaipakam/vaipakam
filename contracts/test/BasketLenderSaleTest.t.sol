// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestAccessLevel} from "./helpers/LibTestAccessLevel.sol";
import {LibTestLienRecord} from "./helpers/LibTestLienRecord.sol";
import {BasketLiveLoanBase} from "./helpers/BasketLiveLoanBase.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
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
import {LenderAdvanceRuleFacet} from "../src/facets/LenderAdvanceRuleFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {RiskPreviewFacet} from "../src/facets/RiskPreviewFacet.sol";
import {SaleAdmissionFacet} from "../src/facets/SaleAdmissionFacet.sol";
import {SaleExitVerdictFacet} from "../src/facets/SaleExitVerdictFacet.sol";
import {BasketInKindFacet} from "../src/facets/BasketInKindFacet.sol";
import {BasketLiquidationFacet} from "../src/facets/BasketLiquidationFacet.sol";
import {BasketReduceFacet} from "../src/facets/BasketReduceFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ForcedSaleFacet} from "../src/facets/ForcedSaleFacet.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";
import {SettlementLegFacet} from "../src/facets/SettlementLegFacet.sol";
import {SellerClaimFacet} from "../src/facets/SellerClaimFacet.sol";
import {LenderRecoveryFacet} from "../src/facets/LenderRecoveryFacet.sol";
import {LibBasketSale} from "../src/libraries/LibBasketSale.sol";
import {LibFallbackGate} from "../src/libraries/LibFallbackGate.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";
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
        LibTestTiming.backdateTerms(address(diamond), id);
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
        LibTestLienRecord.followsBasket(address(diamond), LOAN);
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
        AdminFacet(address(diamond)).pauseAsset(tokB, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        bytes memory err = abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, tokB);
        (, bytes memory direct) = _codes(_verdict().direct);
        (, bytes memory listing) = _codes(_verdict().listing);
        assertEq(direct, err);
        assertEq(listing, err);
        vm.prank(lender);
        vm.expectRevert(err);
        _sell(id);
    }

    /// @notice Each asset's own limit on the caller's reward counts, whichever
    ///         asset it is set on: the sold loan takes the lowest of them, and
    ///         an asset without one never lifts it (PLT-134).
    function test_everyLegsRewardLimitCounts() public {
        assertEq(_loan().rewardAssetCapBps, 0, "neither asset had a limit at the opening");
        uint256 state = vm.snapshotState();
        for (uint256 i; i < 3; ++i) {
            if (i != 1) _limit(tokA, i == 0 ? 120 : 200);
            if (i != 0) _limit(tokB, 90);
            assertEq(_loan().rewardAssetCapBps, 0, "an open loan is left alone");
            uint256 id = _buyOffer(_named(6_500, 6_000));
            vm.prank(lender);
            _sell(id);
            _assertSold();
            assertEq(_loan().rewardAssetCapBps, i == 0 ? 120 : 90, "the lowest of the assets' limits");
            vm.revertToState(state);
        }
    }

    function _limit(address asset, uint16 bps) internal {
        vm.prank(owner);
        LibTestFees.setAssetRewardCapBps(address(diamond), asset, bps);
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

    /// @notice The buyer's cap is held against each leg's recorded cap. Zero is
    ///         a cap no leg meets, never "any".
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
        _accept(id, b, abi.encodeWithSelector(LibBasketSaleTerms.BasketSaleLegCapAbove.selector, tokA, OPENING_CAP, 0));
        b.legs[0].capBps = OPENING_CAP;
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
        // Matching on: with it off the preview names the switch first.
        vm.prank(owner);
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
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
        AdminFacet(address(diamond)).pauseAsset(tokB, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        p = BasketLoanFacet(address(diamond)).previewBasketAccept(id, buyer, b.legs);
        assertEq(p.refusal, abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, tokB));
        vm.prank(owner);
        AdminFacet(address(diamond)).unpauseAsset(tokB, keccak256("lift notice"));

        _price(tokA, 100 * 1e8);
        p = BasketLoanFacet(address(diamond)).previewBasketAccept(id, buyer, b.legs);
        assertGt(p.refusal.length, 0, "a fallen basket refuses");
    }

    /// @notice The general accept preview answers for a listing: no block, the
    ///         live principal, and no single collateral amount. It then names
    ///         the same first refusal the accept would raise.
    function test_listing_generalPreviewAnswers() public {
        uint256 id = _list();
        OfferAcceptFacet.AcceptPreview memory p = OfferPreviewFacet(address(diamond)).previewAccept(id, buyer);
        assertEq(uint8(p.errorCode), uint8(OfferAcceptFacet.AcceptError.None));
        assertEq(p.effectivePrincipal, LoanFacet(address(diamond)).getLoanDetails(LOAN).principal);
        assertEq(p.collateralAmount, 0, "the legs are the basket preview's");

        p = OfferPreviewFacet(address(diamond)).previewAccept(id, lender);
        assertEq(uint8(p.errorCode), uint8(OfferAcceptFacet.AcceptError.SelfTrade));

        // Each leg's own pause is seen, the last one included.
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(tokB, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
        p = OfferPreviewFacet(address(diamond)).previewAccept(id, buyer);
        assertEq(uint8(p.errorCode), uint8(OfferAcceptFacet.AcceptError.AssetPaused));
    }

    /// @notice The risk-access preview asks the buyer about every leg and
    ///         reports the first block; the one-pair read refuses by name.
    function test_listing_riskPreviewAsksEveryLeg() public {
        uint256 id = _list();
        RiskPreviewFacet risk = RiskPreviewFacet(address(diamond));
        assertEq(risk.previewOfferAcceptBlock(id, buyer), 0);
        _tier(mockERC20, 3);
        _tier(tokA, 3);
        _tier(tokB, 1);
        vm.prank(owner);
        ConfigFacet(address(diamond)).setRiskAccessGateEnabled(true);
        assertGt(risk.previewOfferAcceptBlock(id, buyer), 0, "the second leg blocks");
        _tier(tokB, 3);
        assertEq(risk.previewOfferAcceptBlock(id, buyer), 0);
        vm.expectPartialRevert(LibLoanCollateral.BasketNotSupported.selector);
        risk.acceptMidTierAckPair(id);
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
        LibTestAccessLevel.mockForTier(address(diamond), asset, tier);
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
            LenderAdvanceRuleFacet(address(diamond)).advanceRefusals(LOAN, lender, 1 ether);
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

    // ─── The former lender's part of an in-kind end ──────────────────────

    /// @dev What the two lenders share: the cash row, leg B's slice and its
    ///      recorded rate, and the former lender's net claim.
    struct Shared {
        uint256 cash;
        uint256 slice;
        uint256 total;
        uint256 owed;
        uint256 part;
    }

    /// @dev The lender sells after 40 days; past grace leg A sells and leg B
    ///      has no route, twice, ten minutes apart: the basket ends with a
    ///      cash row and a slice of leg B. Leg A is the larger of the two at
    ///      these prices, so it is sold first.
    function _soldThenEndedInKind(uint256 priceA, uint256 priceB) internal returns (Shared memory v) {
        v.owed = _sellThenEndInKind(priceA, priceB);
        _sharedNow(v);
    }

    /// @dev {_soldThenEndedInKind}'s steps; returns the former lender's net
    ///      claim.
    function _sellThenEndInKind(uint256 priceA, uint256 priceB) internal returns (uint256 owed) {
        _later(40 days);
        uint256 id = _buyOffer(_named(6_500, 6_000));
        vm.prank(lender);
        _sell(id);
        LibVaipakam.SellerInterestClaim[] memory claims;
        (,,, claims,,) = SellerClaimFacet(address(diamond)).getInterestLedger(LOAN);
        assertEq(claims.length, 1, "one former lender");
        owed = claims[0].grossOwed * (10_000 - LibVaipakam.TREASURY_FEE_BPS) / 10_000;

        vm.mockCallRevert(
            address(adapter), abi.encodeWithSelector(MockSwapAdapter.execute.selector, tokB), "no route"
        );
        vm.warp(vm.getBlockTimestamp() + 200 days);
        _prices(priceA);
        _price(tokB, priceB);
        _defaultNow();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Active), "the first try waits");
        vm.warp(vm.getBlockTimestamp() + LibFallbackGate.MIN_SPAN);
        _prices(priceA);
        _price(tokB, priceB);
        _defaultNow();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Defaulted), "ended in kind");
    }

    /// @dev What the two lenders share, all of it having arrived.
    function _sharedNow(Shared memory v) internal view {
        uint256 sellersCash = LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(LOAN);
        (, uint256 holderCash,) = ClaimViewFacet(address(diamond)).getClaimableAmount(LOAN, true);
        v.cash = holderCash + sellersCash;
        v.slice = _legs()[1].amount;
        (bool recorded, uint256 num, uint256 den) = LenderSideFacet(address(diamond)).getInKindRate(LOAN, tokB);
        assertTrue(recorded, "leg B's rate is on record");
        v.total = v.cash + v.slice * den / num;
        uint256 over = v.total > 1_000 ether ? v.total - 1_000 ether : 0;
        v.part = v.owed < over ? v.owed : over;
        assertGt(v.cash, 0);
        assertGt(v.slice, 0);
    }

    function _defaultNow() internal {
        LibBasketSale.Plan memory p = BasketReduceFacet(address(diamond)).previewBasketSale(
            LOAN, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault
        );
        uint256 n = p.legs.length;
        uint256[] memory q = new uint256[](n);
        LibSwap.AdapterCall[][] memory calls = new LibSwap.AdapterCall[][](n);
        for (uint256 k; k < n; ++k) {
            q[k] = p.legs[k].sell;
            calls[k] = new LibSwap.AdapterCall[](1);
            calls[k][0] = LibSwap.AdapterCall({adapterIdx: 1, data: ""});
        }
        BasketLiquidationFacet(address(diamond)).triggerBasketDefault(LOAN, q, calls);
    }

    function _setAside(address token) internal view returns (uint256 held, uint256 waiting) {
        return SellerClaimFacet(address(diamond)).getSellerInterestHeld(LOAN, lender, token);
    }

    /// @notice A basket loan is sold, ends in kind, and both lenders collect:
    ///         the principal first, over the cash and the slice together, then
    ///         the former lender's interest, taken from both in the same
    ///         proportion. The figures are the same whoever collects first.
    function test_soldThenInKind_bothCollect() public {
        Shared memory v = _soldThenEndedInKind(200 * 1e8, 100 * 1e8);
        assertEq(v.part, v.owed, "the recovery covers the principal and the interest");
        uint256 cashPart = v.cash * v.part / v.total;
        uint256 slicePart = v.slice * v.part / v.total;
        uint256[] memory shares = LenderRecoveryFacet(address(diamond)).getSellersShareOfBasketSlices(LOAN);
        assertEq(LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(LOAN), cashPart, "cash part");
        assertEq(shares[0], 0, "leg A was sold");
        assertEq(shares[1], slicePart, "the slice, in the same proportion");
        // A later price changes nothing.
        _prices(50 * 1e8);
        _price(tokB, 1 * 1e8);

        uint256 state = vm.snapshotState();
        uint256 c0 = _own(lender, mockERC20);
        uint256 b0 = _own(lender, tokB);
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(LOAN);
        assertEq(_own(lender, mockERC20) - c0, cashPart, "the former lender's cash");
        assertEq(_own(lender, tokB) - b0, slicePart, "the former lender's slice");
        _holderCollects(v.cash - cashPart, v.slice - slicePart);

        assertTrue(vm.revertToState(state));
        _holderCollects(v.cash - cashPart, v.slice - slicePart);
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(LOAN);
        assertEq(_own(lender, mockERC20) - c0, cashPart, "the same cash, collected second");
        assertEq(_own(lender, tokB) - b0, slicePart, "the same slice, collected second");
    }

    /// @dev `buyer` collects exactly `cash` and `slice`.
    function _holderCollects(uint256 cash, uint256 slice) internal {
        uint256 c = _own(buyer, mockERC20);
        uint256 b = _own(buyer, tokB);
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertEq(_own(buyer, mockERC20) - c, cash, "the holder's cash");
        assertEq(_own(buyer, tokB) - b, slice, "the holder's slice");
    }

    /// @dev What each lender has collected: cash, slices of leg B, and both
    ///      valued at leg B's recorded rate.
    struct Collected {
        uint256 cash;
        uint256 slice;
        uint256 value;
    }

    function _collected(address who, uint256 cashBefore, uint256 sliceBefore)
        internal
        view
        returns (Collected memory c)
    {
        (, uint256 num, uint256 den) = LenderSideFacet(address(diamond)).getInKindRate(LOAN, tokB);
        c.cash = _own(who, mockERC20) - cashBefore;
        c.slice = _own(who, tokB) - sliceBefore;
        c.value = c.cash + c.slice * den / num;
    }

    /// @dev Both lenders collect, the holder first.
    function _bothCollect() internal {
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(LOAN);
    }

    /// @notice The cash waits because its token refuses the holder's vault:
    ///         the slices are shared and collected at once, the cash when it
    ///         comes, and each lender ends with the value they would have had
    ///         from both arriving together.
    function test_soldThenInKind_cashWaits_sameValueEach() public {
        uint256 state = vm.snapshotState();
        _sellThenEndInKind(200 * 1e8, 100 * 1e8);
        uint256[4] memory b =
            [_own(buyer, mockERC20), _own(buyer, tokB), _own(lender, mockERC20), _own(lender, tokB)];
        _bothCollect();
        Collected memory holderAtOnce = _collected(buyer, b[0], b[1]);
        Collected memory sellerAtOnce = _collected(lender, b[2], b[3]);
        assertTrue(vm.revertToState(state));

        address buyerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(buyer);
        vm.mockCallRevert(mockERC20, abi.encodeWithSelector(IERC20.transfer.selector, buyerVault), "refused");
        _sellThenEndInKind(200 * 1e8, 100 * 1e8);
        uint256 waiting = SettlementLegFacet(address(diamond)).getParkedLenderLeg(LOAN).amount;
        assertGt(waiting, 0, "the cash waits");
        b = [_own(buyer, mockERC20), _own(buyer, tokB), _own(lender, mockERC20), _own(lender, tokB)];
        vm.prank(buyer);
        ClaimFacet(address(diamond)).claimAsLender(LOAN);
        assertGt(_collected(buyer, b[0], b[1]).slice, 0, "the slice is paid at once");
        assertEq(_collected(buyer, b[0], b[1]).cash, 0, "the cash still waits");

        vm.clearMockedCalls();
        _bothCollect();
        Collected memory holderInSteps = _collected(buyer, b[0], b[1]);
        Collected memory sellerInSteps = _collected(lender, b[2], b[3]);
        assertApproxEqAbs(holderInSteps.value, holderAtOnce.value, 4, "the holder's value");
        assertApproxEqAbs(sellerInSteps.value, sellerAtOnce.value, 4, "the former lender's value");
        assertEq(
            holderInSteps.cash + sellerInSteps.cash, holderAtOnce.cash + sellerAtOnce.cash, "every unit of cash"
        );
        assertEq(
            holderInSteps.slice + sellerInSteps.slice, holderAtOnce.slice + sellerAtOnce.slice, "and of leg B"
        );
    }

    /// @notice The holder may collect the slices by their own entry first: the
    ///         former lender's part has left them already.
    function test_soldThenInKind_slicesFirst() public {
        Shared memory v = _soldThenEndedInKind(200 * 1e8, 100 * 1e8);
        uint256 slicePart = v.slice * v.part / v.total;
        uint256 b = _own(buyer, tokB);
        vm.prank(buyer);
        BasketInKindFacet(address(diamond)).claimBasketSlices(LOAN);
        assertEq(_own(buyer, tokB) - b, v.slice - slicePart);
        (uint256 held,) = _setAside(tokB);
        assertEq(held, slicePart);
    }

    /// @notice A recovery below the principal is all the holder's.
    function test_soldThenInKind_belowPrincipal() public {
        Shared memory v = _soldThenEndedInKind(120 * 1e8, 60 * 1e8);
        assertLt(v.total, 1_000 ether);
        assertEq(LenderRecoveryFacet(address(diamond)).getSellersShareOfLenderClaim(LOAN), 0);
        assertEq(LenderRecoveryFacet(address(diamond)).getSellersShareOfBasketSlices(LOAN)[1], 0);
        _holderCollects(v.cash, v.slice);
    }

    /// @notice A leg whose token refuses the former lender's vault: their
    ///         piece waits where it is, nobody else is held up, and it moves
    ///         once the token lets it.
    function test_soldThenInKind_refusedPieceWaits() public {
        Shared memory v = _soldThenEndedInKind(200 * 1e8, 100 * 1e8);
        uint256 cashPart = v.cash * v.part / v.total;
        uint256 slicePart = v.slice * v.part / v.total;
        vm.mockCallRevert(
            tokB, abi.encodeWithSelector(IERC20.transfer.selector, _vaultOf(lender)), "refused"
        );
        _holderCollects(v.cash - cashPart, v.slice - slicePart);
        (uint256 held, uint256 waiting) = _setAside(tokB);
        assertEq(held, 0);
        assertEq(waiting, slicePart, "waits in the borrower's vault");
        assertEq(
            SellerClaimFacet(address(diamond)).getParkedSellerShare(LOAN, lender, borrower, tokB), slicePart
        );
        (held,) = _setAside(mockERC20);
        assertEq(held, cashPart, "the cash is ready");

        // The release and the claim read no price, so every stub may go.
        vm.clearMockedCalls();
        SellerClaimFacet(address(diamond)).releaseParkedSellerShare(LOAN, lender, borrower, tokB);
        uint256 b0 = _own(lender, tokB);
        vm.prank(lender);
        SellerClaimFacet(address(diamond)).claimAsSeller(LOAN);
        assertEq(_own(lender, tokB) - b0, slicePart);
    }
}
