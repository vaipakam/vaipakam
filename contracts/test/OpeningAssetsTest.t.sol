// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {InstantMarketBase} from "./InstantMarketTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibOpeningAssets} from "../src/libraries/LibOpeningAssets.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {CadenceAdmissionFacet} from "../src/facets/CadenceAdmissionFacet.sol";
import {EarlyWithdrawalDirectFacet} from "../src/facets/EarlyWithdrawalDirectFacet.sol";
import {InstantFillFacet} from "../src/facets/InstantFillFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {InstantMarketFacet} from "../src/facets/InstantMarketFacet.sol";
import {IntentPreviewFacet} from "../src/facets/IntentPreviewFacet.sol";
import {LenderCashOutFacet} from "../src/facets/LenderCashOutFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferMatchIntentFacet} from "../src/facets/OfferMatchIntentFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibTestCalmPair} from "./helpers/LibTestCalmPair.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";

/**
 * @title  OpeningAssetsTest
 * @notice A loan opens only while none of its assets is paused and each is
 *         still what every party agreed to, liquid or not, on every route
 *         that opens one; a sale or handover of an open loan compares the
 *         incoming party's record with the loan's. Each preview names the
 *         refusal the step raises.
 */
contract OpeningAssetsTest is InstantMarketBase {
    uint256 internal constant PRINCIPAL = 1000 ether;
    uint256 internal constant PLEDGED = 5000 ether;

    LibVaipakam.LiquidityStatus internal constant LIQUID = LibVaipakam.LiquidityStatus.Liquid;
    LibVaipakam.LiquidityStatus internal constant ILLIQUID = LibVaipakam.LiquidityStatus.Illiquid;

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _params(LibVaipakam.OfferType t) internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = t;
        p.lendingAsset = mockERC20;
        p.amount = PRINCIPAL;
        p.amountMax = PRINCIPAL;
        p.interestRateBps = 500;
        p.interestRateBpsMax = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = PLEDGED;
        p.collateralAmountMax = PLEDGED;
        p.durationDays = TERM;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.prepayAsset = mockERC20;
        p.creatorRiskAndTermsConsent = true;
        p.allowsPartialRepay = true;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 10_000;
    }

    /// @dev A rental of the test NFT, paid in the test token.
    function _rentalParams() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p = _params(LibVaipakam.OfferType.Lender);
        p.lendingAsset = mockNft721;
        p.amount = 10 ether;
        p.amountMax = 10 ether;
        p.interestRateBps = 0;
        p.interestRateBpsMax = 0;
        p.collateralAsset = address(0);
        p.collateralAmount = 0;
        p.collateralAmountMax = 0;
        p.durationDays = 7;
        p.assetType = LibVaipakam.AssetType.ERC721;
        p.tokenId = 1;
        p.quantity = 1;
        p.allowsPartialRepay = false;
    }

    function _post(address who, LibVaipakam.CreateOfferParams memory p) internal returns (uint256 offerId) {
        vm.prank(who);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        LibTestTiming.waitOutTermsAge(address(diamond), offerId);
    }

    function _changed(address asset, LibVaipakam.LiquidityStatus standing) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LibOpeningAssets.AssetLiquidityNotAsAgreed.selector, asset, standing);
    }

    function _paused(address asset) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, asset);
    }

    function _pause(address asset) internal {
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(asset, LibVaipakam.AssetPauseGround.HostileTokenCode, bytes32(0));
    }

    /// @dev `borrower`'s accept refuses with `err`, and the preview says
    ///      `code`. The terms are signed first, on the standings as they are
    ///      now, so nothing but the maker's record can be out of date.
    function _refusedAccept(uint256 offerId, OfferAcceptFacet.AcceptError code, bytes memory err) internal {
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(offerId, borrower).errorCode),
            uint8(code),
            "the preview names it"
        );
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(address(diamond), borrower, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.expectRevert(err);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function _open() internal returns (uint256 loanId) {
        return _signAndAcceptOffer(borrower, borrowerPk, _post(lender, _params(LibVaipakam.OfferType.Lender)));
    }

    // ─── A posted offer, accepted ─────────────────────────────────────────

    /// @dev An asset liquid when the lender posted, and not when the borrower
    ///      accepts, opens no loan: the lender agreed to a liquid one.
    function test_accept_collateralNoLongerLiquid() public {
        uint256 id = _post(lender, _params(LibVaipakam.OfferType.Lender));
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        _refusedAccept(id, OfferAcceptFacet.AcceptError.AssetsNotAsAgreed, _changed(mockCollateralERC20, ILLIQUID));
        // Back to what was agreed, the same offer opens.
        mockOracleLiquidity(mockCollateralERC20, LIQUID);
        assertGt(_signAndAcceptOffer(borrower, borrowerPk, id), 0, "opens as agreed");
    }

    function test_accept_lentAssetNoLongerLiquid() public {
        uint256 id = _post(lender, _params(LibVaipakam.OfferType.Lender));
        mockOracleLiquidity(mockERC20, ILLIQUID);
        _refusedAccept(id, OfferAcceptFacet.AcceptError.AssetsNotAsAgreed, _changed(mockERC20, ILLIQUID));
    }

    /// @dev The other way round is a change too: the maker agreed to an
    ///      asset taken whole at a default.
    function test_accept_collateralNowLiquid() public {
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        uint256 id = _post(lender, _params(LibVaipakam.OfferType.Lender));
        mockOracleLiquidity(mockCollateralERC20, LIQUID);
        _refusedAccept(id, OfferAcceptFacet.AcceptError.AssetsNotAsAgreed, _changed(mockCollateralERC20, LIQUID));
    }

    /// @dev Illiquid when posted and when accepted: as agreed.
    function test_accept_illiquidAsAgreed_opens() public {
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        uint256 loanId = _open();
        assertEq(uint8(_loan(loanId).collateralLiquidity), uint8(ILLIQUID), "recorded");
        assertEq(uint8(_loan(loanId).principalLiquidity), uint8(LIQUID), "recorded");
    }

    /// @dev No answer is no agreement: the price's own refusal stands.
    function test_accept_noAnswer_refused() public {
        uint256 id = _post(lender, _params(LibVaipakam.OfferType.Lender));
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(address(diamond), borrower, id, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.checkLiquidity.selector, mockCollateralERC20),
            abi.encodeWithSelector(IVaipakamErrors.UnauthorizedCrossFacetCall.selector)
        );
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig);
    }

    // ─── A rental ─────────────────────────────────────────────────────────

    /// @dev The asset a rental is paid in is one of its assets: paused, the
    ///      rental neither opens nor is posted.
    function test_rental_paymentAssetPaused() public {
        uint256 id = _post(lender, _rentalParams());
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(address(diamond), borrower, id, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, borrowerPk);
        _pause(mockERC20);
        assertEq(
            uint8(OfferPreviewFacet(address(diamond)).previewAccept(id, borrower).errorCode),
            uint8(OfferAcceptFacet.AcceptError.AssetPaused),
            "the preview names it"
        );
        vm.expectRevert(_paused(mockERC20));
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig);

        LibVaipakam.CreateOfferParams memory p = _rentalParams();
        p.tokenId = 2;
        vm.expectRevert(_paused(mockERC20));
        LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
    }

    // ─── Two posted offers, matched ───────────────────────────────────────

    function _pair() internal returns (uint256 lo, uint256 bo) {
        lo = _post(lender, _params(LibVaipakam.OfferType.Lender));
        bo = _post(borrower, _params(LibVaipakam.OfferType.Borrower));
    }

    function _refusedMatch(uint256 lo, uint256 bo, LibOfferMatch.MatchError code, bytes memory err) internal {
        assertEq(
            uint8(MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this)).errorCode),
            uint8(code),
            "the preview names it"
        );
        vm.expectRevert(err);
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);
    }

    function test_match_eitherAssetChanged() public {
        (uint256 lo, uint256 bo) = _pair();
        mockOracleLiquidity(mockERC20, ILLIQUID);
        _refusedMatch(lo, bo, LibOfferMatch.MatchError.AssetsNotAsAgreed, _changed(mockERC20, ILLIQUID));
        mockOracleLiquidity(mockERC20, LIQUID);
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        _refusedMatch(lo, bo, LibOfferMatch.MatchError.AssetsNotAsAgreed, _changed(mockCollateralERC20, ILLIQUID));
        mockOracleLiquidity(mockCollateralERC20, LIQUID);
        assertGt(OfferMatchFacet(address(diamond)).matchOffers(lo, bo), 0, "matches as agreed");
    }

    /// @dev Each side's own record is compared: here only the lender's is out
    ///      of date, the borrower having posted after the change.
    function test_match_onlyTheLendersRecordOutOfDate() public {
        uint256 lo = _post(lender, _params(LibVaipakam.OfferType.Lender));
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        uint256 bo = _post(borrower, _params(LibVaipakam.OfferType.Borrower));
        _refusedMatch(lo, bo, LibOfferMatch.MatchError.AssetsNotAsAgreed, _changed(mockCollateralERC20, ILLIQUID));
    }

    /// @dev The same for the borrower's record, and for an asset that became
    ///      liquid since: whoever asks for the match, both records count.
    function test_match_eitherMakersRecordEitherWay() public {
        uint256 bo = _post(borrower, _params(LibVaipakam.OfferType.Borrower));
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        uint256 lo = _post(lender, _params(LibVaipakam.OfferType.Lender));
        _refusedMatch(lo, bo, LibOfferMatch.MatchError.AssetsNotAsAgreed, _changed(mockCollateralERC20, ILLIQUID));
        // Liquid again: now the lender's record is the one out of date.
        mockOracleLiquidity(mockCollateralERC20, LIQUID);
        _refusedMatch(lo, bo, LibOfferMatch.MatchError.AssetsNotAsAgreed, _changed(mockCollateralERC20, LIQUID));
    }

    // ─── An Auto-lend slot ────────────────────────────────────────────────

    function _oneSlot() internal view returns (InstantFillFacet.InstantSource[] memory srcs) {
        srcs = new InstantFillFacet.InstantSource[](1);
        srcs[0] = _src(lender);
    }

    /// @dev The fill refuses with `reason`, so the borrow, which skips a
    ///      refusing source, ends below its least. (The borrow's preview sizes
    ///      a fill and leaves the loan's own checks to the borrow.)
    function _refusedBorrow(bytes memory reason) internal {
        InstantMarketFacet.InstantBorrowRequest memory req = _req(PRINCIPAL, 2000 ether, 700, PRINCIPAL);
        InstantFillFacet.FillRequest memory fr;
        fr.borrower = taker;
        fr.lendingAsset = req.lendingAsset;
        fr.collateralAsset = req.collateralAsset;
        fr.termDays = req.termDays;
        fr.maxRateBps = req.maxRateBps;
        fr.source = _src(lender);
        fr.remaining = fr.amountWanted = req.amountWanted;
        fr.collRemaining = fr.collateralOffered = req.collateralOffered;
        fr.maxLiqDiscountBps = req.maxLiqDiscountBps;
        // The borrower's own call would open its vault; this one is the Diamond's.
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(taker);
        // The borrow holds the Diamond's guard around every fill.
        LibTestGuard.hold(address(diamond));
        vm.expectRevert(reason);
        vm.prank(address(diamond));
        InstantFillFacet(address(diamond)).fillInstant(fr);
        LibTestGuard.release(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(InstantMarketFacet.InstantBelowLeast.selector, 0, PRINCIPAL));
        vm.prank(taker);
        InstantMarketFacet(address(diamond)).borrowInstant(req, _oneSlot());
    }

    /// @dev A slot's owner agreed to the pair as it was when the slot was
    ///      set; setting it again agrees to it as it is now.
    function test_instantBorrow_slotAgreedToALiquidPair() public {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        _refusedBorrow(_changed(mockCollateralERC20, ILLIQUID));
        mockOracleLiquidity(mockCollateralERC20, LIQUID);
        (, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), _oneSlot());
        assertEq(fills.length, 1, "fills as agreed");
    }

    /// @dev A posted borrower offer against the slot, through the open match.
    function test_matchIntent_slotAgreedToALiquidPair() public {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        uint256 bo = _post(borrower, _params(LibVaipakam.OfferType.Borrower));
        LibTestCalmPair.checkpoint(address(diamond), mockERC20, mockCollateralERC20);
        assertEq(
            uint8(
                IntentPreviewFacet(address(diamond)).previewIntent(
                    address(this), address(this), lender, mockERC20, mockCollateralERC20, 0, bo, PRINCIPAL
                ).matchError
            ),
            uint8(LibOfferMatch.MatchError.AssetsNotAsAgreed),
            "the preview names it"
        );
        vm.expectRevert(_changed(mockCollateralERC20, ILLIQUID));
        OfferMatchIntentFacet(address(diamond)).matchIntent(lender, mockERC20, mockCollateralERC20, 0, bo, PRINCIPAL);
    }

    // ─── Steps that hand an open loan on ──────────────────────────────────

    /// @dev A standing lender offer buys the loan only where its maker agreed
    ///      to the standings the loan was opened with.
    function test_directSale_buyerAgreedToAnotherStanding() public {
        uint256 loanId = _open();
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        uint256 buy = _post(lender2, _params(LibVaipakam.OfferType.Lender));
        // The sale itself needs both assets priced, as they are again here.
        mockOracleLiquidity(mockCollateralERC20, LIQUID);
        vm.expectRevert(_changed(mockCollateralERC20, LIQUID));
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            loanId, buy, 0, type(uint256).max, type(uint64).max
        );
        buy = _post(lender2, _params(LibVaipakam.OfferType.Lender));
        vm.prank(lender);
        EarlyWithdrawalDirectFacet(address(diamond)).sellLoanViaBuyOffer(
            loanId, buy, 0, type(uint256).max, type(uint64).max
        );
        assertTrue(OfferCancelFacet(address(diamond)).getOffer(buy).accepted, "sold on the same standings");
    }

    /// @dev The incoming borrower's offer is held to the same rule.
    function test_handover_incomingAgreedToAnotherStanding() public {
        uint256 loanId = _open();
        mockOracleLiquidity(mockCollateralERC20, ILLIQUID);
        vm.prank(taker);
        uint256 id = LibTestOfferPost.poster().createTakeoverOffer(
            address(diamond), loanId, _params(LibVaipakam.OfferType.Borrower), type(uint64).max
        );
        LibTestTiming.backdateTerms(address(diamond), id);
        ERC20Mock(mockERC20).mint(borrower, PRINCIPAL);
        vm.expectRevert(_changed(mockCollateralERC20, LIQUID));
        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, id, type(uint64).max);
    }

    /// @dev A slot that takes a loan over agreed to the standings the loan
    ///      records, or the takeover and its preview refuse alike.
    function test_takeover_slotAgreedToAnotherStanding() public {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        (, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), _oneSlot());
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS)
        );
        mockOracleLiquidity(mockERC20, ILLIQUID);
        _slot(lender2, 500, PRINCIPAL, true);
        mockOracleLiquidity(mockERC20, LIQUID);
        _age();
        (bool accepted, bytes memory refusal,,,) =
            LenderCashOutFacet(address(diamond)).previewTakeover(fills[0].loanId, lender, lender2, 0);
        assertFalse(accepted, "refused");
        assertEq(refusal, _changed(mockERC20, LIQUID), "for the slot's record");
    }

    /// @dev Either asset paused after the slot agreed: no takeover.
    function test_takeover_eitherAssetPaused() public {
        _slot(lender, 500, PRINCIPAL, true);
        _age();
        (, InstantMarketFacet.InstantFill[] memory fills) =
            _borrow(_req(PRINCIPAL, 2000 ether, 700, PRINCIPAL), _oneSlot());
        vm.mockCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), abi.encode(MAX_INIT_LTV_BPS)
        );
        _slot(lender2, 500, PRINCIPAL, true);
        _age();
        address[2] memory assets = [mockERC20, mockCollateralERC20];
        for (uint256 i; i < 2; ++i) {
            uint256 snap = vm.snapshotState();
            _pause(assets[i]);
            (bool accepted, bytes memory refusal,,,) =
                LenderCashOutFacet(address(diamond)).previewTakeover(fills[0].loanId, lender, lender2, 0);
            assertFalse(accepted, "refused");
            assertEq(refusal, _paused(assets[i]), "for the paused asset");
            vm.revertToState(snap);
        }
    }

    // ─── The host ─────────────────────────────────────────────────────────

    /// @dev The rule's host answers loan creation and the previews only.
    function test_host_isDiamondInternal() public {
        LibOpeningAssets.Opening memory o;
        vm.expectRevert(IVaipakamErrors.UnauthorizedCrossFacetCall.selector);
        CadenceAdmissionFacet(address(diamond)).requireOpeningAssets(o);
    }

    /// @dev A paused asset is named before a changed one, in the order lent,
    ///      pledged, paid in; a listing's vehicle opens no loan and is only
    ///      read.
    function test_host_order() public {
        LibOpeningAssets.Opening memory o;
        o.lendingAsset = mockERC20;
        o.collateralAsset = mockCollateralERC20;
        o.lendingAgreed = ILLIQUID;
        o.collateralAgreed = LIQUID;
        o.opensLoan = true;
        vm.startPrank(address(diamond));
        vm.expectRevert(_changed(mockERC20, LIQUID));
        CadenceAdmissionFacet(address(diamond)).requireOpeningAssets(o);
        vm.stopPrank();
        _pause(mockCollateralERC20);
        vm.startPrank(address(diamond));
        vm.expectRevert(_paused(mockCollateralERC20));
        CadenceAdmissionFacet(address(diamond)).requireOpeningAssets(o);
        o.opensLoan = false;
        (LibVaipakam.LiquidityStatus lending, LibVaipakam.LiquidityStatus collateral) =
            CadenceAdmissionFacet(address(diamond)).requireOpeningAssets(o);
        vm.stopPrank();
        assertEq(uint8(lending), uint8(LIQUID));
        assertEq(uint8(collateral), uint8(LIQUID));
    }
}
