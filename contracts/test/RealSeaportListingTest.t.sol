// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RealListingBase} from "./helpers/RealListingBase.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LibTestStorageSlots} from "./helpers/LibTestStorageSlots.sol";
import {GraceNftSaleFacet} from "../src/facets/GraceNftSaleFacet.sol";
import {NFTPrepayAutoListFacet} from "../src/facets/NFTPrepayAutoListFacet.sol";
import {NFTPrepayDutchListingFacet} from "../src/facets/NFTPrepayDutchListingFacet.sol";
import {NFTPrepayListingAtomicFacet} from "../src/facets/NFTPrepayListingAtomicFacet.sol";
import {NFTPrepayListingFacet} from "../src/facets/NFTPrepayListingFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibPrepayListingWiring} from "../src/libraries/LibPrepayListingWiring.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {CriteriaResolver} from "../src/seaport/ISeaportMatch.sol";
import {OrderComponents} from "../src/seaport/ISeaportOrderHash.sol";
import {BidderOrder, FeeLeg} from "../src/seaport/PrepayTypes.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";

/**
 * @title  RealSeaportListingTest
 * @notice Collateral listings bought on the marketplace itself: Seaport 1.6 and
 *         its conduit controller as deployed ({RealSeaport}), the real listing
 *         executor, real offers and loans. Per listing key (a loan's; an
 *         offer's, before and after its loan opens) and per kind (ERC-721,
 *         ERC-1155) it follows the vault's three figures (recorded, liened, in
 *         the listing's locker) through the sale and what the vault does next.
 */
contract RealSeaportListingTest is RealListingBase {
    // ─── A fill, per key and per kind ────────────────────────────────────

    function test_fill_loanListing_erc721() public {
        _soldLoan(address(nft), false);
    }

    function test_fill_loanListing_erc1155() public {
        _soldLoan(address(multi), false);
    }

    function test_fill_offerListingWithLoan_erc721() public {
        _soldLoan(address(nft), true);
    }

    function test_fill_offerListingWithLoan_erc1155() public {
        _soldLoan(address(multi), true);
    }

    function test_fill_offerListingBeforeALoan_erc721() public {
        _soldOffer(address(nft));
    }

    function test_fill_offerListingBeforeALoan_erc1155() public {
        _soldOffer(address(multi));
    }

    function test_fill_fallingPriceListing() public {
        uint256 loanId = _open(address(nft));
        vm.startStateDiffRecording();
        vm.prank(borrower);
        bytes32 h = NFTPrepayDutchListingFacet(address(diamond)).postPrepayDutchListing(
            loanId, 2 * ASK, ASK, block.timestamp + 10 days, 1, conduitKey, new FeeLeg[](0)
        );
        OrderComponents memory c = _registeredOrder(h);
        skip(5 days);
        uint256 before = ERC20Mock(mockERC20).balanceOf(buyer);
        _buy(buyer, c);
        assertEq(before - ERC20Mock(mockERC20).balanceOf(buyer), ASK + ASK / 2, "half way down");
        _assertSold(loanId, address(nft));
    }

    /// @dev A bid signed off the platform, matched by the borrower in one step.
    function test_fill_matchedBid_erc721() public {
        _matched(address(nft));
    }

    function test_fill_matchedBid_erc1155() public {
        _matched(address(multi));
    }

    // ─── What Seaport asks, and what the vault answers ───────────────────

    function test_answersTheDigestOnly_andNotAfterACancel() public {
        uint256 loanId = _open(address(nft));
        (bytes32 h,) = _postLoan(loanId);
        VaipakamVaultImplementation v = VaipakamVaultImplementation(_vault(borrower));
        bytes32 asked = _digest(h);
        vm.startPrank(SEAPORT);
        assertEq(v.isValidSignature(asked, ""), bytes4(0x1626ba7e), "the digest Seaport asks about");
        assertEq(v.isValidSignature(h, ""), bytes4(0xffffffff), "not the plain order hash");
        vm.stopPrank();
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(loanId);
        vm.prank(SEAPORT);
        assertEq(v.isValidSignature(asked, ""), bytes4(0xffffffff), "nothing after the cancel");
    }

    // ─── Validated on Seaport first, then ended here ─────────────────────

    function test_validatedThenCancelled_refused() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(nft));
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(loanId);
        _refused(c);
    }

    function test_validatedThenCancelled_erc1155_refused() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(multi));
        vm.prank(borrower);
        NFTPrepayListingFacet(address(diamond)).cancelPrepayListing(loanId);
        _refused(c);
        assertEq(multi.balanceOf(_vault(borrower), NFT_A), 5, "the lot is back in the vault");
    }

    /// @dev A pause refuses the fill and ends nothing: the sale works after it.
    function test_validatedThenPaused_refusedUntilTheUnpause() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(nft));
        AdminFacet(address(diamond)).pause();
        _refused(c);
        AdminFacet(address(diamond)).unpause();
        _buy(buyer, c);
        _assertSold(loanId, address(nft));
    }

    function test_validatedThenReplaced_onlyTheNewOneSells() public {
        (uint256 loanId, OrderComponents memory old) = _validated(address(nft));
        vm.startStateDiffRecording();
        vm.prank(borrower);
        bytes32 h = NFTPrepayListingFacet(address(diamond)).updatePrepayListing(
            loanId, ASK + 1 ether, 2, conduitKey, new FeeLeg[](0)
        );
        OrderComponents memory c = _registeredOrder(h);
        _refused(old);
        _buy(buyer, c);
        _assertSold(loanId, address(nft));
    }

    function test_validatedThenRepaid_refused() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(nft));
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        _refused(c);
    }

    function test_validatedThenDefaulted_refused() public {
        (uint256 loanId, OrderComponents memory c) = _validated(address(nft));
        vm.warp(block.timestamp + 40 days);
        _default(loanId);
        _refused(c);
        _assertLenderGets(loanId, address(nft));
    }

    function test_validatedOfferListingThenOfferCancelled_refused() public {
        uint256 offerId = _offer(address(nft));
        OrderComponents memory c = _postOffer(offerId);
        _validate(anyone, c);
        skip(1 hours);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        _refused(c);
    }

    // ─── What the vault holds next ───────────────────────────────────────

    /// @notice Two loans over one ERC-1155 id. The first one's lot is sold; the
    ///         second defaults, and its lender receives its lot whole.
    function test_twoLoansOneId_soldThenDefaulted_loanListing() public {
        _twoLoansOneId(false, ASK);
    }

    function test_twoLoansOneId_soldThenDefaulted_offerListing() public {
        _twoLoansOneId(true, ASK);
    }

    /// @dev The first sale raises nothing for the borrower beyond the debt and
    ///      its buffer is still claimable; nobody claims before the default.
    function test_twoLoansOneId_soldThenDefaulted_withALargeRest() public {
        _twoLoansOneId(false, 3 * ASK);
    }

    /// @notice An NFT sold, bought back, pledged again and defaulted goes to
    ///         the second loan's lender: nothing of the first loan holds it.
    function test_erc721_soldBoughtBackPledgedAgainDefaulted() public {
        uint256 first = _soldLoan(address(nft), false);
        vm.prank(buyer);
        nft.transferFrom(buyer, borrower, NFT_A);
        uint256 second = _open(address(nft));
        assertEq(_liened(address(nft)), 1, "one loan's lien");
        vm.warp(block.timestamp + 40 days);
        _default(second);
        _assertLenderGets(second, address(nft));
        assertEq(uint8(_loan(first).status), uint8(LibVaipakam.LoanStatus.Settled), "both claims taken");
        assertEq(_recorded(borrower, address(nft)), 0);
        assertEq(_liened(address(nft)), 0);
    }

    // ─── One listing at a time ───────────────────────────────────────────

    /// @notice While the offer's listing is live, no step opens the loan's own:
    ///         not the holder's post, a falling price, a matched bid, nor
    ///         anyone's floor listing in grace.
    function test_offerListingLive_everyLoanListingIsRefusedByName() public {
        uint256 offerId = _offer(address(nft));
        _post(borrower, offerId);
        uint256 loanId = _opened(offerId);
        bytes memory live = abi.encodeWithSelector(
            LibPrepayListingWiring.SiblingParallelSaleListingLive.selector, loanId, uint96(offerId)
        );
        vm.startPrank(borrower);
        vm.expectRevert(live);
        NFTPrepayListingFacet(address(diamond)).postPrepayListing(loanId, ASK, 1, conduitKey, new FeeLeg[](0));
        vm.expectRevert(live);
        NFTPrepayDutchListingFacet(address(diamond)).postPrepayDutchListing(
            loanId, 2 * ASK, ASK, block.timestamp + 5 days, 1, conduitKey, new FeeLeg[](0)
        );
        vm.stopPrank();
        (BidderOrder memory bid, bytes32 bidHash) = _bid(address(nft));
        vm.prank(borrower);
        vm.expectRevert(live);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            loanId, bid, bidHash, new CriteriaResolver[](0), 7, conduitKey
        );
        // The grace-period sale (#3334) starts beside it and leaves the
        // cheaper listing alone.
        vm.startPrank(owner);
        ConfigFacet(address(diamond)).setPrepayListingAutoListConduitKey(conduitKey);
        GraceNftSaleFacet(address(diamond)).setNftSaleEnabled(true);
        vm.stopPrank();
        vm.warp(block.timestamp + 30 days + 1);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit NFTPrepayAutoListFacet.NftSaleOrderNotPosted(loanId, NFTPrepayAutoListFacet.NftSaleOrderCurrent.selector);
        vm.prank(anyone);
        NFTPrepayAutoListFacet(address(diamond)).autoListAtFloorOnGrace(loanId);
        assertTrue(
            vm.load(address(diamond), LibTestStorageSlots.offerPrepayListingOrderHash(uint96(offerId))) != bytes32(0),
            "the offer's listing stays"
        );
    }

    /// @notice Two loans over one ERC-1155 id are two lots: each may be listed,
    ///         and each sale takes its own.
    function test_twoLoansOneId_eachListingSellsItsOwnLot() public {
        multi.mint(borrower, NFT_A, 5);
        uint256 one = _offer(address(multi));
        OrderComponents memory c1 = _postOffer(one);
        uint256 loan1 = _opened(one);
        uint256 loan2 = _open(address(multi));
        (BidderOrder memory bid, bytes32 bidHash) = _bid(address(multi));
        vm.prank(borrower);
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            loan2, bid, bidHash, new CriteriaResolver[](0), 7, conduitKey
        );
        assertEq(uint8(_loan(loan1).status), uint8(LibVaipakam.LoanStatus.Active), "the first goes on");
        assertEq(_recorded(borrower, address(multi)), 5);
        assertEq(_liened(address(multi)), 5);
        _buy(buyer, c1);
        assertEq(uint8(_loan(loan1).status), uint8(LibVaipakam.LoanStatus.Repaid));
        assertEq(_recorded(borrower, address(multi)), 0);
        assertEq(_liened(address(multi)), 0);
        assertEq(multi.balanceOf(buyer, NFT_A), 5);
        assertEq(multi.balanceOf(vm.addr(0xB1D), NFT_A), 5);
    }

    /// @notice A match lists and sells in one step, so it is refused for a
    ///         locked account as a posting is.
    function test_match_refusedForALockedAccount() public {
        uint256 loanId = _open(address(nft));
        (BidderOrder memory bid, bytes32 bidHash) = _bid(address(nft));
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSignature("requireCanOpenFor(address)", borrower),
            abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrower)
        );
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, borrower));
        NFTPrepayListingAtomicFacet(address(diamond)).matchOpenSeaOffer(
            loanId, bid, bidHash, new CriteriaResolver[](0), 7, conduitKey
        );
    }
}
