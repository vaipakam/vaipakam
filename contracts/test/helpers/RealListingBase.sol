// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ListingTestBase} from "./ListingTestBase.sol";
import {RealSeaport} from "./RealSeaport.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../../src/facets/ClaimViewFacet.sol";
import {DefaultedFacet} from "../../src/facets/DefaultedFacet.sol";
import {MetricsFacet} from "../../src/facets/MetricsFacet.sol";
import {NFTPrepayListingAtomicFacet} from "../../src/facets/NFTPrepayListingAtomicFacet.sol";
import {NFTPrepayListingFacet} from "../../src/facets/NFTPrepayListingFacet.sol";
import {OfferParallelSaleFacet} from "../../src/facets/OfferParallelSaleFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {CollateralListingExecutor} from "../../src/seaport/CollateralListingExecutor.sol";
import {CriteriaResolver} from "../../src/seaport/ISeaportMatch.sol";
import {
    ConsiderationItem,
    ISeaportOrderHash,
    OfferItem,
    OrderComponents,
    OrderType
} from "../../src/seaport/ISeaportOrderHash.sol";
import {ItemType} from "../../src/seaport/ISeaportZone.sol";
import {BidderOrder, FeeLeg} from "../../src/seaport/PrepayTypes.sol";
import {defaultAdapterCalls} from "./AdapterCallHelpers.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

/**
 * @title  RealListingBase
 * @notice {ListingTestBase} on the marketplace itself: Seaport 1.6 and its
 *         conduit controller as deployed ({RealSeaport}) and the real listing
 *         executor, with the steps the suites on it share.
 */
abstract contract RealListingBase is ListingTestBase, RealSeaport {
    CollateralListingExecutor internal executor;

    function _openMarket() internal override returns (address, address conduit, bytes32 key) {
        (conduit, key) = _placeSeaport();
        executor = CollateralListingExecutor(
            ArtifactDeploy.deploy(
                type(ERC1967Proxy).name,
                abi.encode(
                    ArtifactDeploy.deploy(type(CollateralListingExecutor).name),
                    abi.encodeCall(CollateralListingExecutor.initialize, (SEAPORT, address(diamond), owner, conduit))
                )
            )
        );
        return (address(executor), conduit, key);
    }

    function setUp() public virtual override {
        super.setUp();
        deal(mockERC20, buyer, 10_000 ether);
        vm.prank(buyer);
        ERC20Mock(mockERC20).approve(SEAPORT, type(uint256).max);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _qty(address coll) internal view returns (uint256) {
        return coll == address(multi) ? 5 : 1;
    }

    /// @dev Accept, and let the wait of a newly held borrower side pass: a
    ///      listing of its lot is the holder's own step.
    function _opened(uint256 offerId) internal returns (uint256 loanId) {
        loanId = _accept(offerId);
        skip(1 days);
    }

    function _open(address coll) internal returns (uint256) {
        return _opened(_offer(coll));
    }

    function _postLoan(uint256 loanId) internal returns (bytes32 h, OrderComponents memory c) {
        return _postLoanAt(loanId, ASK);
    }

    function _postLoanAt(uint256 loanId, uint256 ask) internal returns (bytes32 h, OrderComponents memory c) {
        vm.startStateDiffRecording();
        vm.prank(borrower);
        h = NFTPrepayListingFacet(address(diamond)).postPrepayListing(loanId, ask, 1, conduitKey, new FeeLeg[](0));
        c = _registeredOrder(h);
    }

    function _postOffer(uint256 offerId) internal returns (OrderComponents memory) {
        vm.startStateDiffRecording();
        return _registeredOrder(_post(borrower, offerId));
    }

    function _validated(address coll) internal returns (uint256 loanId, OrderComponents memory c) {
        loanId = _open(coll);
        (, c) = _postLoan(loanId);
        _validate(anyone, c);
    }

    /// @dev Seaport itself refuses the fill, and nothing moved.
    function _refused(OrderComponents memory c) internal {
        uint256 before = ERC20Mock(mockERC20).balanceOf(buyer);
        vm.expectRevert();
        this.buyFromOutside(c);
        assertEq(ERC20Mock(mockERC20).balanceOf(buyer), before, "the buyer paid nothing");
    }

    function buyFromOutside(OrderComponents memory c) external {
        _buy(buyer, c);
    }

    /// @dev What the vault's own record says it holds, its locker included.
    function _recorded(address who, address coll) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(who, coll, NFT_A);
    }

    function _liened(address coll) internal view returns (uint256) {
        return MetricsFacet(address(diamond)).getEncumbered(borrower, coll, NFT_A);
    }

    function _lien(uint256 loanId) internal view returns (LibVaipakam.Encumbrance memory) {
        return MetricsFacet(address(diamond)).getLoanCollateralLien(loanId);
    }

    function _soldLoan(address coll, bool byOffer) internal returns (uint256 loanId) {
        uint256 offerId = _offer(coll);
        OrderComponents memory c;
        if (byOffer) c = _postOffer(offerId);
        loanId = _opened(offerId);
        if (!byOffer) (, c) = _postLoan(loanId);
        assertEq(_recorded(borrower, coll), _qty(coll), "recorded while listed");
        assertEq(_liened(coll), _qty(coll), "liened while listed");
        if (coll == address(multi)) {
            assertEq(multi.balanceOf(c.offerer, NFT_A), 5, "the lot is in the listing's locker");
            assertEq(multi.balanceOf(_vault(borrower), NFT_A), 0);
        }
        assertTrue(_buy(buyer, c), "bought on Seaport");
        _assertSold(loanId, coll);
        _claimBoth(loanId);
        vm.expectRevert();
        this.buyFromOutside(c);
    }

    /// @dev The buyer holds the lot, the loan is repaid, and the vault neither
    ///      records nor locks a lot it no longer has.
    function _assertSold(uint256 loanId, address coll) internal view {
        _assertHolds(buyer, coll);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid), "repaid by the sale");
        assertEq(_recorded(borrower, coll), 0, "booked out of the vault");
        assertEq(_liened(coll), 0, "nothing stays locked");
        assertTrue(_lien(loanId).released, "the loan's lien ended with it");
        assertEq(NFTPrepayListingFacet(address(diamond)).getPrepayListingOrderHash(loanId), bytes32(0), "no listing left");
    }

    function _assertHolds(address who, address coll) internal view {
        if (coll == address(multi)) assertEq(multi.balanceOf(who, NFT_A), 5, "holds the lot");
        else assertEq(nft.ownerOf(NFT_A), who, "holds the token");
    }

    /// @dev Both sides collect the lending asset, and only that. The three
    ///      parts add up to what the buyer paid.
    function _claimBoth(uint256 loanId) internal {
        (address lenderAsset, uint256 lenderAmount,,) = _claimable(loanId, true);
        // The rest of a sale is held for the borrower side, beside its claim row.
        (address borrowerAsset, uint256 borrowerAmount,) =
            ClaimViewFacet(address(diamond)).getBorrowerSurplusClaim(loanId);
        assertEq(lenderAsset, mockERC20);
        assertEq(borrowerAsset, mockERC20);
        assertGe(lenderAmount, PRINCIPAL, "the lender is whole");
        assertGt(borrowerAmount, 0, "the rest is the borrower's");
        assertLe(lenderAmount + borrowerAmount, ASK);
        uint256 lenderHad = _recordedERC20(lender);
        uint256 borrowerHad = _recordedERC20(borrower);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
        assertGe(_recordedERC20(lender), lenderHad, "the lender's part is in its vault");
        assertGe(_recordedERC20(borrower), borrowerHad, "the borrower's part is in its vault");
    }

    function _claimable(uint256 loanId, bool isLender)
        internal
        view
        returns (address asset, uint256 amount, bool claimed, LibVaipakam.AssetType kind)
    {
        (asset, amount, claimed, kind,,,,) = ClaimViewFacet(address(diamond)).getClaimable(loanId, isLender);
    }

    function _recordedERC20(address who) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(who, mockERC20, 0);
    }

    function _soldOffer(address coll) internal {
        uint256 offerId = _offer(coll);
        OrderComponents memory c = _postOffer(offerId);
        uint256 had = _recordedERC20(borrower);
        assertEq(_recorded(borrower, coll), _qty(coll), "recorded while listed");
        assertTrue(_buy(buyer, c), "bought on Seaport");
        _assertHolds(buyer, coll);
        assertEq(_recorded(borrower, coll), 0, "booked out of the vault");
        assertEq(_liened(coll), 0);
        assertEq(_recordedERC20(borrower) - had, ASK, "the whole price is the seller's");
        (, bool live,,,,) = OfferParallelSaleFacet(address(diamond)).offerListing(uint96(offerId));
        assertFalse(live, "the listing is over");
    }

    function _bid(address coll) internal returns (BidderOrder memory bo, bytes32 h) {
        (address bidder, uint256 pk) = (vm.addr(0xB1D), 0xB1D);
        deal(mockERC20, bidder, ASK);
        vm.prank(bidder);
        ERC20Mock(mockERC20).approve(SEAPORT, type(uint256).max);
        OrderComponents memory c;
        c.offerer = bidder;
        c.offer = new OfferItem[](1);
        c.offer[0] = OfferItem(ItemType.ERC20, mockERC20, 0, ASK, ASK);
        c.consideration = new ConsiderationItem[](1);
        c.consideration[0] = ConsiderationItem(
            coll == address(multi) ? ItemType.ERC1155 : ItemType.ERC721,
            coll,
            NFT_A,
            _qty(coll),
            _qty(coll),
            payable(bidder)
        );
        c.orderType = OrderType.FULL_OPEN;
        c.startTime = block.timestamp;
        c.endTime = block.timestamp + 60 days;
        bo.components = c;
        h = ISeaportOrderHash(SEAPORT).getOrderHash(c);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, _digest(h));
        bo.signature = abi.encodePacked(r, s, v);
    }

    function _matched(address coll) internal {
        uint256 loanId = _open(coll);
        (BidderOrder memory bid, bytes32 bidHash) = _bid(coll);
        vm.prank(borrower);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            loanId, bid, bidHash, new CriteriaResolver[](0), 7, conduitKey
        );
        _assertHolds(bid.components.offerer, coll);
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Repaid));
        assertEq(_recorded(borrower, coll), 0, "booked out of the vault");
        assertEq(_liened(coll), 0, "nothing stays locked");
        _claimBoth(loanId);
    }

    function _default(uint256 loanId) internal {
        DefaultedFacet(address(diamond)).triggerDefault(loanId, 0, defaultAdapterCalls());
        assertEq(uint8(_loan(loanId).status), uint8(LibVaipakam.LoanStatus.Defaulted));
    }

    /// @dev The lender claims the collateral itself; the borrower side is owed
    ///      none of it.
    function _assertLenderGets(uint256 loanId, address coll) internal {
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        assertEq(_recorded(lender, coll), _qty(coll), "in the lender's vault");
        (, uint256 owed,,) = _claimable(loanId, false);
        assertEq(owed, 0, "the borrower side is owed no collateral");
    }

    function _twoLoansOneId(bool byOffer, uint256 ask) internal {
        multi.mint(borrower, NFT_A, 5);
        uint256 offer1 = _offer(address(multi));
        OrderComponents memory c;
        if (byOffer) c = _postOffer(offer1);
        uint256 loan1 = _opened(offer1);
        uint256 loan2 = _open(address(multi));
        if (!byOffer) (, c) = _postLoanAt(loan1, ask);
        assertEq(_recorded(borrower, address(multi)), 10);
        assertEq(_liened(address(multi)), 10);

        _buy(buyer, c);
        assertEq(_recorded(borrower, address(multi)), 5, "one lot left");
        assertEq(_liened(address(multi)), 5, "one loan's lien left");
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "and the vault holds it");

        vm.warp(block.timestamp + 40 days);
        _default(loan2);
        _assertLenderGets(loan2, address(multi));
        assertEq(_recorded(borrower, address(multi)), 0);
        assertEq(_liened(address(multi)), 0);
    }
}
