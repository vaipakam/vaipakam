// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/// @dev Sets an auction or bid hold on its own storage and calls the release
///      half of the auction lien pair, so the guard no facet path can reach
///      (every caller releases at most what is held) is exercised directly.
///      The guard runs before any vault is touched, so no vault is needed.
contract RateAuctionHoldHarness {
    function holdCollateral(uint256 auctionId, address borrower, address asset, uint256 amount) external {
        LibVaipakam.RateAuction storage a = LibVaipakam.storageSlot().rateAuctions[auctionId];
        a.borrower = borrower;
        a.collateralAsset = asset;
        a.collateralHeld = amount;
    }

    function releaseCollateral(uint256 auctionId, uint256 amount) external {
        LibEncumbrance.unlienAuctionCollateral(auctionId, amount);
    }

    function holdBid(uint256 bidId, uint256 auctionId, address bidder, address asset, uint256 amount) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.rateAuctions[auctionId].lendingAsset = asset;
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        b.auctionId = auctionId;
        b.bidder = bidder;
        b.held = amount;
    }

    function releaseBid(uint256 bidId, uint256 amount) external {
        LibEncumbrance.unlienAuctionBid(bidId, amount);
    }

}

/**
 * @title  RateAuctionHoldTest
 * @notice #4132: an auction lien never releases more than it holds, so
 *         nothing can release collateral or money already moved to a loan
 *         (draft statements AUC-071, AUC-073, AUC-074).
 */
contract RateAuctionHoldTest is Test {
    RateAuctionHoldHarness internal h;
    address internal constant BORROWER = address(0xB0);
    address internal constant BIDDER = address(0xB1);
    address internal constant ASSET = address(0xA5);

    function setUp() public {
        h = new RateAuctionHoldHarness();
    }

    /// AUC-073, AUC-074: the auction's collateral lien refuses a release past
    /// what it holds, a lien already emptied included.
    function test_collateralHold_refusesReleasePastHeld() public {
        h.holdCollateral(7, BORROWER, ASSET, 100);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.AuctionHoldInsufficient.selector, 7, 101, 100));
        h.releaseCollateral(7, 101);
        h.holdCollateral(8, BORROWER, ASSET, 0);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.AuctionHoldInsufficient.selector, 8, 1, 0));
        h.releaseCollateral(8, 1);
    }

    /// AUC-073, AUC-074: a bid's lien refuses a release past what it holds,
    /// a lien already emptied included.
    function test_bidHold_refusesReleasePastHeld() public {
        h.holdBid(3, 7, BIDDER, ASSET, 50);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.AuctionHoldInsufficient.selector, 3, 51, 50));
        h.releaseBid(3, 51);
        h.holdBid(3, 7, BIDDER, ASSET, 0);
        vm.expectRevert(abi.encodeWithSelector(LibEncumbrance.AuctionHoldInsufficient.selector, 3, 1, 0));
        h.releaseBid(3, 1);
    }
}
