// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ConsolidationFacet} from "../src/facets/ConsolidationFacet.sol";
import {ListingTestBase} from "./helpers/ListingTestBase.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferParallelSaleFacet} from "../src/facets/OfferParallelSaleFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {PositionWorthFacet} from "../src/facets/PositionWorthFacet.sol";
import {PrecloseFacet} from "../src/facets/PrecloseFacet.sol";
import {PrecloseOffsetFacet} from "../src/facets/PrecloseOffsetFacet.sol";
import {PrepayListingFacet} from "../src/facets/PrepayListingFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {LibListingFill} from "../src/libraries/LibListingFill.sol";
import {LibReentrancyGuard} from "../src/libraries/LibReentrancyGuard.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibOfferListing} from "../src/libraries/LibOfferListing.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {BidderOrder, FeeLeg} from "../src/seaport/PrepayTypes.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {FeeLeg} from "../src/seaport/PrepayTypes.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockConduitController} from "./mocks/MockConduitController.sol";
import {MockListingExecutorRecorder} from "./mocks/MockListingExecutorRecorder.sol";
import {MockSeaport} from "./mocks/MockSeaport.sol";
import {LibTestListingExecutor} from "./helpers/LibTestListingExecutor.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {DefaultedFacet} from "../src/facets/DefaultedFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {GraceNftSaleFacet} from "../src/facets/GraceNftSaleFacet.sol";
import {NFTPrepayAutoListFacet} from "../src/facets/NFTPrepayAutoListFacet.sol";
import {NFTPrepayListingAtomicFacet} from "../src/facets/NFTPrepayListingAtomicFacet.sol";
import {IVaultListingLockers} from "../src/interfaces/IVaultListingLockers.sol";
import {LibListingEscrow} from "../src/libraries/LibListingEscrow.sol";
import {LibPrepayListingWiring} from "../src/libraries/LibPrepayListingWiring.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {IVaipakamPrepayContext} from "../src/seaport/IVaipakamPrepayContext.sol";
import {
    ConsiderationItem,
    OrderType as HashOrderType,
    OfferItem,
    OrderComponents
} from "../src/seaport/ISeaportOrderHash.sol";
import {ItemType} from "../src/seaport/ISeaportZone.sol";
import {CriteriaResolver} from "../src/seaport/ISeaportMatch.sol";

/**
 * @title  OfferListingTest
 * @notice A collateral sale listing posted on an offer belongs to one position
 *         token at one transfer count, followed here through the real steps: an
 *         accepted or matched offer, a sale of either position token, an
 *         obligation handover of a loan with an NFT as collateral, and the
 *         sale that closes the loan. The marketplace side is the recorder
 *         stand-in; `CollateralListingExecutorTest` covers the executor.
 */
contract OfferListingTest is ListingTestBase {
    MockListingExecutorRecorder internal executor;

    function _openMarket() internal override returns (address, address conduit, bytes32 key) {
        key = keccak256("offer-listing-test-conduit");
        executor = new MockListingExecutorRecorder();
        MockConduitController conduits = new MockConduitController();
        executor.setSeaport(address(new MockSeaport(address(conduits))));
        conduit = makeAddr("offerListingConduit");
        conduits.register(key, conduit);
        executor.setApprovedConduit(conduit, true);
        LibTestListingExecutor.bindTo(address(executor), address(diamond));
        return (address(executor), conduit, key);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _assertLive(uint256 offerId, address seller, uint256 loanId) internal view {
        (, bool live, address who, uint256 onLoan,,) =
            OfferParallelSaleFacet(address(diamond)).offerListing(uint96(offerId));
        assertTrue(live, "live");
        assertEq(who, seller, "its seller");
        assertEq(onLoan, loanId, "the loan opened from the offer");
    }

    function _assertEnded(uint256 offerId) internal view {
        (bytes32 h, bool live,,,,) = OfferParallelSaleFacet(address(diamond)).offerListing(uint96(offerId));
        assertEq(h, bytes32(0), "no listing recorded");
        assertFalse(live, "not live");
    }

    /// @dev What every fill asks first, and what the settlement asks.
    function _assertFillRefused(uint256 offerId) internal {
        bytes memory reason =
            abi.encodeWithSelector(LibOfferListing.OfferListingNotLive.selector, uint96(offerId));
        vm.startPrank(address(executor));
        vm.expectRevert(reason);
        PrepayListingFacet(address(diamond)).requireOfferListingLive(uint96(offerId));
        vm.expectRevert(reason);
        PrepayListingFacet(address(diamond)).recordOfferSaleProceeds(uint96(offerId), mockERC20, ASK);
        vm.stopPrank();
    }

    /// @dev The proceeds arrive and are settled, as the executor does it.
    function _settleSale(uint256 offerId) internal {
        ERC20Mock(mockERC20).mint(address(diamond), ASK);
        vm.prank(address(executor));
        PrepayListingFacet(address(diamond)).recordOfferSaleProceeds(uint96(offerId), mockERC20, ASK);
    }

    // ─── The loan opens ──────────────────────────────────────────────────

    function test_accept_keepsALiveListing_andTheSaleClosesTheLoan() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        _assertLive(offerId, borrower, loanId);
        assertEq(
            uint8(PositionWorthFacet(address(diamond)).positionWorth(_loan(loanId).borrowerTokenId).openRoute),
            uint8(LibPositionNFT.RouteReason.OfferSaleListing),
            "the position states its listing"
        );
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _settleSale(offerId);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "the sale repaid the loan");
    }

    function test_match_movesALiveListingToTheLoansNewToken() public {
        uint256 offerId = _offer(address(nft));
        vm.prank(lender);
        uint256 lenderOffer = LibTestOfferPost.poster().createOffer(
            address(diamond), _params(LibVaipakam.OfferType.Lender, address(nft), NFT_A), type(uint64).max
        );
        LibTestTiming.waitOutTermsAge(address(diamond), lenderOffer);
        _post(borrower, offerId);
        uint256 loanId = OfferMatchFacet(address(diamond)).matchOffers(lenderOffer, offerId);
        _assertLive(offerId, borrower, loanId);
        LibTestPositionNFT.move(address(diamond), _loan(loanId).borrowerTokenId, buyer);
        _assertFillRefused(offerId);
    }

    function test_offerTokenSoldBeforeTheLoan_endsTheListingAtItsOpening() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        _vault(buyer);
        LibTestPositionNFT.move(address(diamond), _offerToken(offerId), buyer);
        _assertFillRefused(offerId);
        uint256 loanId = _accept(offerId);
        _assertEnded(offerId);
        assertEq(nft.ownerOf(NFT_A), _vault(borrower), "the collateral is where it was");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active));
    }

    // ─── The wait of a borrower side newly held ──────────────────────────

    function test_accept_theFillWaitsTheHoldersDelay_erc721() public {
        _waits(address(nft));
    }

    function test_accept_theFillWaitsTheHoldersDelay_erc1155() public {
        _waits(address(multi));
    }

    /// @dev The listing stands through the wait, its view gives the time, and
    ///      it sells from then on.
    function _waits(address coll) internal {
        uint256 offerId = _offer(coll);
        _post(borrower, offerId);
        PrepayListingFacet p = PrepayListingFacet(address(diamond));
        vm.prank(address(executor));
        assertEq(p.requireOfferListingLive(uint96(offerId)), borrower, "no wait before the loan");
        uint256 loanId = _accept(offerId);
        uint256 opensAt = vm.getBlockTimestamp() + DELAY;
        _assertLive(offerId, borrower, loanId);
        (,,,, bool fillable, uint256 at) = OfferParallelSaleFacet(address(diamond)).offerListing(uint96(offerId));
        assertFalse(fillable);
        assertEq(at, opensAt, "when it opens");
        assertFalse(p.isOfferListingLive(uint96(offerId)), "not valid to the marketplace yet");

        bytes memory reason = abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, opensAt);
        vm.startPrank(address(executor));
        vm.expectRevert(reason);
        p.requireOfferListingLive(uint96(offerId));
        vm.expectRevert(reason);
        p.executorOpenListingGrant(0, uint96(offerId), address(1));
        vm.expectRevert(reason);
        p.recordOfferSaleProceeds(uint96(offerId), mockERC20, ASK);
        vm.stopPrank();

        vm.warp(opensAt);
        (,,,, fillable, at) = OfferParallelSaleFacet(address(diamond)).offerListing(uint96(offerId));
        assertTrue(fillable);
        assertEq(at, 0);
        assertTrue(p.isOfferListingLive(uint96(offerId)));
        vm.prank(address(executor));
        assertEq(p.requireOfferListingLive(uint96(offerId)), borrower);
    }

    // ─── A lock of the seller's account ──────────────────────────────────

    function test_lock_endsAListing_anUnlockDoesNotReviveIt() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        _lockAndUnlock(borrower);
        _assertFillRefused(offerId);
        // The holder lists again under fresh terms.
        vm.warp(vm.getBlockTimestamp() + 1);
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        _assertLive(offerId, borrower, loanId);
        _lockAndUnlock(borrower);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _assertFillRefused(offerId);
        assertEq(
            uint8(PositionWorthFacet(address(diamond)).positionWorth(_loan(loanId).borrowerTokenId).openRoute),
            uint8(LibPositionNFT.RouteReason.None),
            "no route that can complete"
        );
        // It holds nothing back: the holder opens another route over it.
        vm.prank(borrower);
        PrecloseOffsetFacet(address(diamond)).offsetWithNewOffer(
            loanId, 500, 29, address(nft), 0, true, mockERC20, false, type(uint64).max
        );
        _assertEnded(offerId);
    }

    function test_lock_beforeTheLoan_endsTheListingAtItsOpening() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        _lockAndUnlock(borrower);
        _accept(offerId);
        _assertEnded(offerId);
    }

    function _lockAndUnlock(address who) internal {
        PositionNFT core = PositionNFT(VaipakamNFTFacet(address(diamond)).positionNFT());
        vm.startPrank(who);
        core.lock();
        core.requestUnlock();
        vm.stopPrank();
        if (core.isLocked(who)) {
            vm.warp(vm.getBlockTimestamp() + 30 days);
            core.executeUnlock(who);
        }
        assertFalse(core.isLocked(who));
    }

    // ─── A fill inside another guarded action ────────────────────────────

    /// A fill's callback takes the guard for itself, so it does not run inside
    /// another guarded action.
    function test_fillCallback_refusedInsideAnotherGuardedAction() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        PrepayListingFacet p = PrepayListingFacet(address(diamond));
        LibTestGuard.hold(address(diamond));
        bytes4 reason = LibReentrancyGuard.ReentrancyGuardReentrantCall.selector;
        vm.startPrank(address(executor));
        vm.expectRevert(reason);
        p.executorFinalizePrepaySale(loanId, ASK);
        vm.expectRevert(reason);
        p.executorOpenListingGrant(loanId, 0, address(1));
        vm.expectRevert(reason);
        p.executorOpenListingGrant(0, uint96(offerId), address(1));
        vm.expectRevert(reason);
        p.executorCloseListingGrant(loanId, 0);
        vm.stopPrank();
        LibTestGuard.release(address(diamond));
        _settleSale(offerId);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "on its own it goes through");
    }

    /// The Diamond's own match admits the one loan it named, and only while it
    /// holds the guard.
    function test_ownMatch_admitsTheLoanItNamed() public {
        ListingFillHarness h = new ListingFillHarness();
        assertTrue(h.callback(7), "on its own: takes the guard");
        assertFalse(h.matching(7, 7), "runs under the match's guard");
        vm.expectRevert(LibReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        h.matching(7, 8);
        vm.expectRevert(LibReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        h.matching(7, 0);
        vm.expectRevert(LibReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        h.matching(0, 0);
        vm.expectRevert(LibReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        h.afterTheMatch(7);
    }

    // ─── The borrower position changes hands ─────────────────────────────

    function test_borrowerTokenSold_theListingSellsNothing_anyoneEndsIt() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        uint256 token = _loan(loanId).borrowerTokenId;
        _vault(buyer);
        LibTestPositionNFT.move(address(diamond), token, buyer);
        _assertFillRefused(offerId);
        assertEq(
            uint8(PositionWorthFacet(address(diamond)).positionWorth(token).openRoute),
            uint8(LibPositionNFT.RouteReason.None),
            "no route that can complete"
        );
        // There and back is a move all the same.
        LibTestPositionNFT.move(address(diamond), token, borrower);
        _assertFillRefused(offerId);
        LibTestPositionNFT.move(address(diamond), token, buyer);

        vm.prank(anyone);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(offerId));
        _assertEnded(offerId);
        // The collateral follows the position to its holder's vault.
        assertEq(nft.ownerOf(NFT_A), _vault(buyer), "in the holder's vault");
    }

    function test_borrowerTokenSold_theHolderListsForThemselves() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        // One listing at a time while the first stands.
        vm.prank(borrower);
        vm.expectRevert();
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(loanId, ASK, 1, conduitKey, new FeeLeg[](0));

        LibTestPositionNFT.move(address(diamond), _loan(loanId).borrowerTokenId, buyer);
        vm.prank(buyer);
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(loanId, ASK, 1, conduitKey, new FeeLeg[](0));
        _assertEnded(offerId);
        assertEq(nft.ownerOf(NFT_A), _vault(buyer), "listed from the holder's own vault");
    }

    /// @notice A move the token refuses leaves the collateral where it was;
    ///         the listing that sells nothing any more ends all the same.
    function test_borrowerTokenSold_theMoveIsRefused_theListingStillEnds() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        LibTestPositionNFT.move(address(diamond), _loan(loanId).borrowerTokenId, buyer);
        address from = _vault(borrower);
        vm.mockCallRevert(
            address(nft),
            abi.encodeWithSignature("safeTransferFrom(address,address,uint256)", from, _vault(buyer), NFT_A),
            "refused"
        );
        vm.expectEmit(true, true, true, false, address(diamond));
        emit ConsolidationFacet.PositionSideStayed(loanId, false, borrower, buyer, bytes4(0));
        vm.prank(address(diamond));
        ConsolidationFacet(address(diamond)).eagerConsolidateBothSides(loanId);
        _assertEnded(offerId);
        assertEq(_loan(loanId).borrower, borrower, "the side stayed");
        assertEq(nft.ownerOf(NFT_A), from, "with its collateral");
    }

    // ─── An obligation handover, an NFT as collateral ────────────────────

    function test_handover_nftCollateral_endsTheListing() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        uint256 takeover = _takeover(loanId, address(nft));

        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, takeover, type(uint64).max);

        LibVaipakam.Loan memory l = _loan(loanId);
        assertEq(l.borrower, incoming, "the incoming borrower owes the loan");
        assertEq(l.collateralTokenId, NFT_B, "against their NFT");
        assertEq(nft.ownerOf(NFT_B), _vault(incoming));
        _assertEnded(offerId);
        vm.prank(address(executor));
        vm.expectRevert();
        PrepayListingFacet(address(diamond)).recordOfferSaleProceeds(uint96(offerId), mockERC20, ASK);
        assertEq(nft.ownerOf(NFT_A), _vault(borrower), "the exiting borrower's NFT is theirs");
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Active), "the loan goes on");
    }

    /// An ERC-1155 lot is locked for its listing; the handover brings it back
    /// to the vault it is returned from.
    function test_handover_erc1155Collateral_returnsTheListedLot() public {
        uint256 offerId = _offer(address(multi));
        _post(borrower, offerId);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 0, "locked for the listing");
        uint256 loanId = _accept(offerId);
        uint256 takeover = _takeover(loanId, address(multi));

        vm.prank(borrower);
        PrecloseFacet(address(diamond)).transferObligationViaOffer(loanId, takeover, type(uint64).max);

        _assertEnded(offerId);
        assertEq(_loan(loanId).borrower, incoming);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "the listed lot is back in the vault");
        assertEq(multi.balanceOf(_vault(incoming), NFT_B), 5, "the incoming lot secures the loan");
    }

    // ─── One route at a time ─────────────────────────────────────────────

    function test_offset_waitsForALiveListing() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _accept(offerId);
        vm.prank(borrower);
        vm.expectPartialRevert(LibPositionNFT.RouteConflict.selector);
        PrecloseOffsetFacet(address(diamond)).offsetWithNewOffer(
            loanId, 500, 29, address(nft), 0, true, mockERC20, false, type(uint64).max
        );
    }

    // ─── What a sale does to the vault's figures ─────────────────────────
    //
    // The seller's vault records what it holds of a token (its own balance and
    // what its listing lockers hold), and what of that secures loans. A sold
    // lot leaves both, once, whichever listing sold it.

    struct Figures {
        uint256 tracked;
        uint256 liened;
        uint256 locker;
    }

    function _figures(address coll, bytes32 key) internal returns (Figures memory f) {
        f.tracked = VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, coll, NFT_A);
        f.liened = MetricsFacet(address(diamond)).getEncumbered(borrower, coll, NFT_A);
        if (coll == address(multi)) f.locker = multi.balanceOf(_locker(key), NFT_A);
    }

    function _locker(bytes32 key) internal returns (address) {
        return IVaultListingLockers(_vault(borrower)).listingEscrowAddress(key);
    }

    /// @dev The marketplace's half of a fill: the conduit takes the lot to its
    ///      buyer, an ERC-721 inside the fill's one-call grant and an ERC-1155
    ///      from the listing's locker.
    function _lotLeaves(address coll, uint256 loanId, uint256 offerId) internal {
        address conduit = makeAddr("offerListingConduit");
        PrepayListingFacet p = PrepayListingFacet(address(diamond));
        if (coll == address(multi)) {
            address locker = _locker(LibListingEscrow.key(offerId != 0, offerId != 0 ? offerId : loanId));
            vm.prank(conduit);
            multi.safeTransferFrom(locker, buyer, NFT_A, 5, "");
            return;
        }
        address vault = _vault(borrower);
        vm.prank(address(executor));
        p.executorOpenListingGrant(loanId, uint96(offerId), conduit);
        vm.prank(conduit);
        nft.transferFrom(vault, buyer, NFT_A);
        vm.prank(address(executor));
        p.executorCloseListingGrant(loanId, uint96(offerId));
    }

    function _sellByOffer(address coll, uint256 offerId) internal {
        _lotLeaves(coll, 0, offerId);
        _settleSale(offerId);
    }

    function _postOnLoan(uint256 loanId) internal {
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(loanId, ASK, 1, conduitKey, new FeeLeg[](0));
    }

    function _sellByLoan(address coll, uint256 loanId, uint256 proceeds) internal {
        _lotLeaves(coll, loanId, 0);
        ERC20Mock(mockERC20).mint(address(diamond), proceeds);
        vm.prank(address(executor));
        PrepayListingFacet(address(diamond)).executorFinalizePrepaySale(loanId, proceeds);
    }

    /// @dev What a repayment of the loan would owe now: the sale's floor,
    ///      which leaves the borrower side nothing.
    function _floor(uint256 loanId) internal view returns (uint256) {
        IVaipakamPrepayContext.PrepayContext memory c =
            IVaipakamPrepayContext(address(diamond)).getPrepayContext(loanId, vm.getBlockTimestamp());
        return c.lenderLeg + c.treasuryLeg;
    }

    function _assertLotLeft(Figures memory before, Figures memory afterSale, address coll) internal view {
        uint256 lot = coll == address(multi) ? 5 : 1;
        assertEq(before.tracked, lot, "recorded in the vault while listed");
        assertEq(before.liened, lot, "committed to the offer, then to its loan");
        assertEq(before.locker, coll == address(multi) ? lot : 0, "an ERC-1155 lot waits in its locker");
        assertEq(afterSale.tracked, 0, "booked out of the vault");
        assertEq(afterSale.liened, 0, "secures nothing");
        assertEq(afterSale.locker, 0, "locker empty");
    }

    function _saleBeforeTheLoan(address coll) internal {
        uint256 offerId = _offer(coll);
        _post(borrower, offerId);
        bytes32 key = LibListingEscrow.key(true, offerId);
        Figures memory before = _figures(coll, key);
        _sellByOffer(coll, offerId);
        _assertLotLeft(before, _figures(coll, key), coll);
    }

    function test_saleBeforeTheLoan_booksTheLotOut_erc721() public {
        _saleBeforeTheLoan(address(nft));
    }

    function test_saleBeforeTheLoan_booksTheLotOut_erc1155() public {
        _saleBeforeTheLoan(address(multi));
    }

    function _saleByTheOffersListing(address coll) internal {
        uint256 offerId = _offer(coll);
        _post(borrower, offerId);
        _accept(offerId);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        bytes32 key = LibListingEscrow.key(true, offerId);
        Figures memory before = _figures(coll, key);
        _sellByOffer(coll, offerId);
        _assertLotLeft(before, _figures(coll, key), coll);
    }

    function test_saleByTheOffersListing_booksTheLotOut_erc721() public {
        _saleByTheOffersListing(address(nft));
    }

    function test_saleByTheOffersListing_booksTheLotOut_erc1155() public {
        _saleByTheOffersListing(address(multi));
    }

    function _saleByTheLoansListing(address coll) internal {
        uint256 loanId = _accept(_offer(coll));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _postOnLoan(loanId);
        bytes32 key = LibListingEscrow.key(false, loanId);
        Figures memory before = _figures(coll, key);
        _sellByLoan(coll, loanId, ASK);
        _assertLotLeft(before, _figures(coll, key), coll);
    }

    function test_saleByTheLoansListing_booksTheLotOut_erc721() public {
        _saleByTheLoansListing(address(nft));
    }

    function test_saleByTheLoansListing_booksTheLotOut_erc1155() public {
        _saleByTheLoansListing(address(multi));
    }

    // ─── Two loans on one ERC-1155 id ────────────────────────────────────

    function _defaultAndClaim(uint256 loanId) internal {
        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        vm.warp(graceEnd + 1);
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, new LibSwap.AdapterCall[](0));
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev Loan 1's lot is sold for `aboveFloor` over what the loan owes;
    ///      loan 2 defaults later and its lender receives loan 2's lot whole.
    function _secondLoanKeepsItsLot(bool byOffer, bool withARest) internal {
        multi.mint(borrower, NFT_A, 5);
        uint256 first = _offer(address(multi));
        if (byOffer) _post(borrower, first);
        uint256 loan1 = _accept(first);
        uint256 loan2 = _accept(_offer(address(multi)));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, address(multi), NFT_A), 10, "both lots secure");

        if (byOffer) {
            _sellByOffer(address(multi), first);
        } else {
            _postOnLoan(loan1);
            _sellByLoan(address(multi), loan1, withARest ? ASK : _floor(loan1));
        }
        assertEq(uint8(_loan(loan1).status), uint8(LibVaipakam.LoanStatus.Repaid), "loan 1 is repaid by its sale");
        assertEq(VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, address(multi), NFT_A), 5);
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, address(multi), NFT_A), 5, "loan 2's lot secures");
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "and is in the vault");

        _defaultAndClaim(loan2);
        assertEq(multi.balanceOf(_vault(lender), NFT_A), 5, "loan 2's lender has loan 2's lot");
        assertEq(VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, address(multi), NFT_A), 0);
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, address(multi), NFT_A), 0);
    }

    function test_twoLoans_oneSoldByTheOffersListing_theOtherDefaults() public {
        _secondLoanKeepsItsLot(true, true);
    }

    function test_twoLoans_oneSoldByItsListing_withARest_theOtherDefaults() public {
        _secondLoanKeepsItsLot(false, true);
    }

    function test_twoLoans_oneSoldByItsListing_atTheFloor_theOtherDefaults() public {
        _secondLoanKeepsItsLot(false, false);
    }

    /// Loan 1 has a live listing from its offer. No other step lists the loan
    /// beside it, and loan 2's lot stays where it is.
    function test_twoLoans_noSecondListingBesideALiveOne() public {
        multi.mint(borrower, NFT_A, 5);
        uint256 first = _offer(address(multi));
        _post(borrower, first);
        uint256 loan1 = _accept(first);
        _accept(_offer(address(multi)));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        bytes memory reason = abi.encodeWithSelector(
            LibPrepayListingWiring.SiblingParallelSaleListingLive.selector, loan1, uint96(first)
        );

        vm.prank(borrower);
        vm.expectRevert(reason);
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(loan1, ASK, 1, conduitKey, new FeeLeg[](0));

        BidderOrder memory bid = _bid();
        bytes32 bidHash = MockSeaport(executor.seaport()).getOrderHash(bid.components);
        vm.prank(borrower);
        vm.expectRevert(reason);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            loan1, bid, bidHash, new CriteriaResolver[](0), 1, conduitKey
        );

        (,, uint256 due,) = LoanClockFacet(address(diamond)).getLoanDeadlines(loan1);
        // The grace-period sale starts, but makes no order of its own while the
        // live listing asks less than its price.
        vm.prank(owner);
        GraceNftSaleFacet(address(diamond)).setNftSaleEnabled(true);
        vm.warp(due + 1);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit NFTPrepayAutoListFacet.NftSaleOrderNotPosted(
            loan1, NFTPrepayAutoListFacet.NftSaleOrderCurrent.selector
        );
        vm.prank(anyone);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(loan1);

        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "loan 2's lot has not moved");
        assertEq(multi.balanceOf(_locker(LibListingEscrow.key(true, first)), NFT_A), 5, "loan 1's lot is listed once");
        assertEq(multi.balanceOf(_locker(LibListingEscrow.key(false, loan1)), NFT_A), 0);

        // Once its seller has ended the first listing, the loan can be listed.
        vm.prank(borrower);
        OfferParallelSaleFacet(address(diamond)).releaseParallelSaleLock(uint96(first));
        vm.prank(anyone);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(loan1);
        assertEq(multi.balanceOf(_locker(LibListingEscrow.key(false, loan1)), NFT_A), 5);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5);
    }

    /// @dev A buyer's own marketplace offer for the lot, at the asking price.
    function _bid() internal view returns (BidderOrder memory bid) {
        OrderComponents memory c;
        c.offerer = buyer;
        c.offer = new OfferItem[](1);
        c.offer[0] = OfferItem({
            itemType: ItemType.ERC20,
            token: mockERC20,
            identifierOrCriteria: 0,
            startAmount: ASK,
            endAmount: ASK
        });
        c.consideration = new ConsiderationItem[](1);
        c.consideration[0] = ConsiderationItem({
            itemType: ItemType.ERC1155,
            token: address(multi),
            identifierOrCriteria: NFT_A,
            startAmount: 5,
            endAmount: 5,
            recipient: payable(buyer)
        });
        c.orderType = HashOrderType.FULL_OPEN;
        c.startTime = vm.getBlockTimestamp();
        c.endTime = vm.getBlockTimestamp() + 1 days;
        c.conduitKey = conduitKey;
        bid.components = c;
    }

    /// An NFT that was sold, bought back and pledged again secures the new
    /// loan like any other.
    function test_soldNft_boughtBackAndPledgedAgain_goesToTheNewLender() public {
        uint256 loan1 = _accept(_offer(address(nft)));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _postOnLoan(loan1);
        _sellByLoan(address(nft), loan1, ASK);
        vm.prank(buyer);
        nft.transferFrom(buyer, borrower, NFT_A);

        uint256 loan2 = _accept(_offer(address(nft)));
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, address(nft), NFT_A), 1);
        _defaultAndClaim(loan2);
        assertEq(nft.ownerOf(NFT_A), _vault(lender), "the new lender has it");
        assertEq(VaultFactoryFacet(address(diamond)).getTrackedHolding(borrower, address(nft), NFT_A), 0);
        assertEq(MetricsFacet(address(diamond)).getEncumbered(borrower, address(nft), NFT_A), 0);
    }
}

/// @dev The rule of {LibListingFill}, one transaction at a time.
contract ListingFillHarness {
    function callback(uint256 loanId) public returns (bool took) {
        took = LibListingFill.enter(loanId);
        LibListingFill.exit(took);
    }

    function matching(uint256 own, uint256 filled) external returns (bool took) {
        LibReentrancyGuard._enter();
        LibListingFill.begin(own);
        took = callback(filled);
        LibListingFill.end();
        LibReentrancyGuard._exit();
    }

    function afterTheMatch(uint256 loanId) external {
        LibReentrancyGuard._enter();
        LibListingFill.begin(loanId);
        LibListingFill.end();
        callback(loanId);
        LibReentrancyGuard._exit();
    }
}
