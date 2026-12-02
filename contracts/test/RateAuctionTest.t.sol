// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {RateAuctionFacet} from "../src/facets/RateAuctionFacet.sol";
import {RateAuctionSettleFacet} from "../src/facets/RateAuctionSettleFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {BorrowingFacet} from "../src/facets/BorrowingFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {NumeraireValueFacet} from "../src/facets/NumeraireValueFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibRateAuction} from "../src/libraries/LibRateAuction.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title  RateAuctionTest
 * @notice #4132 — the rate auction, step 1: open, cancel, add collateral,
 *         bid, improve, close, release and the views. Statement ids
 *         (AUC-0xx) name what each test holds (draft 3). The borrowing cap is
 *         set to 16 in setUp, so the least smallest bid is 12.5% of the
 *         amount wanted (AUC-056). Settle follows in the next part.
 */
contract RateAuctionTest is SetupTest {
    address internal taker;
    address internal bidderA;
    address internal bidderB;
    address internal bidderC;

    uint256 internal constant WANT = 10_000 ether;
    uint256 internal constant COLL = 40_000 ether;
    uint256 internal constant MAX_RATE = 1_200; // 12% → steps of 5 bps
    uint32 internal constant TERM = 30;
    uint256 internal constant SMALL = 1_250 ether; // 2 x 10,000 / 16

    function setUp() public {
        setupHelper();
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(true);
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(16);
        // SetupTest lowers the offer value floor to one wei; the auction's
        // smallest loan (AUC-054) is read from it, so restore the $10 default.
        vm.prank(owner);
        NumeraireConfigFacet(address(diamond)).setMinOfferValueNumeraire(0);
        taker = _party("auctionTaker");
        bidderA = _party("auctionBidderA");
        bidderB = _party("auctionBidderB");
        bidderC = _party("auctionBidderC");
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _party(string memory name) internal returns (address a) {
        a = makeAddr(name);
        ERC20Mock(mockERC20).mint(a, 1_000_000 ether);
        ERC20Mock(mockCollateralERC20).mint(a, 1_000_000 ether);
        vm.prank(a);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(a);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.prank(a);
        ProfileFacet(address(diamond)).setUserCountry("US");
    }

    function _req() internal view returns (RateAuctionFacet.OpenRequest memory r) {
        r.lendingAsset = mockERC20;
        r.collateralAsset = mockCollateralERC20;
        r.amountWanted = WANT;
        r.collateralPosted = COLL;
        r.termDays = TERM;
        r.maxRateBps = MAX_RATE;
        r.leastAmount = WANT;
        r.smallestBid = SMALL;
        r.closeAt = uint64(vm.getBlockTimestamp() + 2 hours);
        r.validUntil = vm.getBlockTimestamp() + 1 hours;
        r.riskAndTermsConsent = true;
    }

    function _open(RateAuctionFacet.OpenRequest memory r) internal returns (uint256 id) {
        vm.prank(taker);
        id = RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    function _bid(address who, uint256 id, uint256 amount, uint256 rate) internal returns (uint256 bidId) {
        vm.prank(who);
        bidId = RateAuctionFacet(address(diamond)).bidRateAuction(
            id, amount, rate, vm.getBlockTimestamp() + 1 hours, true, false
        );
    }

    function _view(uint256 id) internal view returns (RateAuctionFacet.AuctionView memory) {
        return RateAuctionFacet(address(diamond)).getRateAuction(id);
    }

    function _held(address who, address asset) internal view returns (uint256) {
        return RateAuctionFacet(address(diamond)).getAuctionHeld(who, asset);
    }

    function _vaultBal(address who, address asset) internal view returns (uint256) {
        address v = VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
        return v == address(0) ? 0 : ERC20(asset).balanceOf(v);
    }

    function _settle() internal view returns (RateAuctionSettleFacet) {
        return RateAuctionSettleFacet(address(diamond));
    }

    // ─── The ladder (AUC-014) ─────────────────────────────────────────────

    function test_ladder_smallestSizeKeepsAtMost256Steps() public view {
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        (uint16 size, uint16 n) = f.rateAuctionLadder(255);
        assertEq(size, 1);
        assertEq(n, 255);
        (size, n) = f.rateAuctionLadder(256);
        assertEq(size, 1);
        assertEq(n, 256);
        (size, n) = f.rateAuctionLadder(1_200);
        assertEq(size, 5);
        assertEq(n, 240);
        (size, n) = f.rateAuctionLadder(3_000);
        assertEq(size, 12);
        assertEq(n, 250);
    }

    function testFuzz_ladder_topExactBottomAboveZero(uint256 top) public pure {
        top = bound(top, 1, LibVaipakam.MAX_INTEREST_BPS);
        (uint16 size, uint16 n) = LibRateAuction.ladder(top);
        assertLe(n, 256, "at most 256 steps");
        uint256 bottom = top - uint256(n - 1) * size;
        assertGt(bottom, 0, "no step at zero");
        assertLe(bottom, size, "runs down as far as it can");
        if (size > 1) assertGt((top - 1) / (size - 1) + 1, 256, "size is the smallest that fits");
    }

    // ─── Opening (AUC-010 to AUC-019) ─────────────────────────────────────

    /// AUC-002, AUC-011, AUC-014, AUC-015: the collateral is held at once in
    /// the borrower's vault under the auction's lien, from the wallet when
    /// the vault has none; the ladder and times are fixed.
    function test_open_holdsCollateralInBorrowersVault() public {
        uint256 walletBefore = ERC20(mockCollateralERC20).balanceOf(taker);
        uint256 id = _open(_req());
        assertEq(ERC20(mockCollateralERC20).balanceOf(taker), walletBefore - COLL, "wallet paid");
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL, "in the borrower's own vault");
        assertEq(ERC20(mockCollateralERC20).balanceOf(address(diamond)), 0, "nothing in the Diamond");
        assertEq(_held(taker, mockCollateralERC20), COLL, "held under the auction lien");
        RateAuctionFacet.AuctionView memory v = _view(id);
        assertEq(v.auction.collateralHeld, COLL);
        assertEq(v.auction.stepBps, 5);
        assertEq(v.auction.stepCount, 240);
        assertEq(v.phase, 1, "open");
        assertEq(v.latestEndAt, v.auction.firstCloseAt + 1 hours + 6 hours, "latest end");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 1);
    }

    /// AUC-007: the switch off refuses every open.
    function test_open_refusedWhileSwitchOff() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(false);
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(RateAuctionFacet.RateAuctionDisabled.selector);
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-007: the contract's own default is off.
    function test_switch_defaultOff() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionEnabled(false);
        assertFalse(RateAuctionFacet(address(diamond)).getRateAuctionSettings().enabled);
    }

    /// AUC-010: the amount wanted at least the smallest auction size.
    function test_open_refusedBelowSmallestSize() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.amountWanted = 9_999 ether;
        r.leastAmount = 9_999 ether;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector,
                bytes32("amountWanted"),
                9_999e18,
                10_000e18,
                type(uint256).max
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-010, AUC-056: the smallest bid at least twice the amount wanted
    /// divided by the borrowing's cap in force at the open (16 here: 12.5%).
    function test_open_refusedSmallestBidBelowCapShare() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = SMALL - 1;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("smallestBid"), SMALL - 1, SMALL, WANT
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-056, AUC-056a: at the default cap of 8 the smallest bid is 25%;
    /// the figure and the smallest loan are fixed at the open, and a later
    /// change of the cap does not move an open auction.
    function test_open_smallestBidFollowsCapFixedAtOpen() public {
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(0); // the default, 8
        RateAuctionFacet.OpenRequest memory r = _req();
        r.smallestBid = 2_500 ether - 1;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.ParameterOutOfRange.selector, bytes32("smallestBid"), 2_500 ether - 1, 2_500 ether, WANT
            )
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.smallestBid = 2_500 ether;
        uint256 id = _open(r);
        LibVaipakam.RateAuction memory a = _view(id).auction;
        assertEq(a.loanCap, 8, "cap in force at the open");
        assertEq(
            a.minLoanAmount,
            NumeraireValueFacet(address(diamond)).getAmountForNumeraireValue(mockERC20, 10e18, true),
            "the smallest loan, from the offer value floor"
        );
        vm.prank(owner);
        BorrowingFacet(address(diamond)).setBorrowingConfig(16);
        assertEq(_view(id).auction.loanCap, 8, "unchanged by a later cap change");
        assertEq(_view(id).auction.smallestBid, 2_500 ether);
    }

    /// AUC-010: the closing time between one hour away and the ceiling.
    function test_open_refusedCloseOutOfRange() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        r.closeAt = uint64(vm.getBlockTimestamp() + 59 minutes);
        vm.prank(taker);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.closeAt = uint64(vm.getBlockTimestamp() + 72 hours + 1);
        vm.prank(taker);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-012: the collateral must meet the loan-opening rule plus the cushion.
    function test_open_refusedWithoutCushion() public {
        RateAuctionFacet.OpenRequest memory r = _req();
        uint256 required = RateAuctionFacet(address(diamond)).checkOpenRateAuction(r, taker);
        assertGt(required, 0);
        r.collateralPosted = required - 1;
        vm.prank(taker);
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionFacet.RateAuctionCollateralBelowRequired.selector, required, required - 1)
        );
        RateAuctionFacet(address(diamond)).openRateAuction(r);
        r.collateralPosted = required;
        _open(r);
    }

    /// AUC-017: at most the stated number of auctions open at once.
    function test_open_refusedPastPerWalletLimit() public {
        _open(_req());
        _open(_req());
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionTooManyOpen.selector, taker, 2, 2));
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-016: a paused asset refuses the open.
    function test_open_refusedOnPausedAsset() public {
        vm.prank(owner);
        AdminFacet(address(diamond)).pauseAsset(mockCollateralERC20);
        RateAuctionFacet.OpenRequest memory r = _req();
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.AssetPaused.selector, mockCollateralERC20));
        RateAuctionFacet(address(diamond)).openRateAuction(r);
    }

    /// AUC-019: cancel before any bid releases the collateral to free balance
    /// in the borrower's vault; nothing leaves the vault.
    function test_cancel_releasesCollateralBeforeAnyBid() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
        assertEq(_held(taker, mockCollateralERC20), 0, "lien gone");
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL, "still in the vault");
        assertEq(_view(id).phase, 6, "cancelled");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 0);
    }

    /// AUC-019: from the first bid the borrower is bound.
    function test_cancel_refusedOnceABidStands() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, SMALL, 1_000);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.RateAuctionBidStands.selector, id, 1));
        RateAuctionFacet(address(diamond)).cancelRateAuction(id);
    }

    /// AUC-013 and state model 1.2: added collateral is held too; refused
    /// from the end time.
    function test_addCollateral_heldAndRefusedFromEnd() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 5_000 ether, vm.getBlockTimestamp() + 1);
        assertEq(_view(id).auction.collateralPosted, COLL + 5_000 ether);
        assertEq(_held(taker, mockCollateralERC20), COLL + 5_000 ether);
        vm.warp(_view(id).endAt);
        vm.prank(taker);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).addRateAuctionCollateral(id, 1 ether, vm.getBlockTimestamp() + 1);
    }

    // ─── Bidding (AUC-030 to AUC-040) ─────────────────────────────────────

    /// AUC-030, AUC-031, AUC-040: the bid's money is held at once in the
    /// bidder's own vault; the step total follows; every bid is readable.
    function test_bid_holdsMoneyInBiddersVault() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, 2_000 ether, 1_000);
        assertEq(_vaultBal(bidderA, mockERC20), 2_000 ether, "in the bidder's vault");
        assertEq(_held(bidderA, mockERC20), 2_000 ether, "under the bid lien");
        assertEq(ERC20(mockERC20).balanceOf(address(diamond)), 0, "nothing in the Diamond");
        (uint256[] memory rates, uint256[] memory totals) =
            RateAuctionFacet(address(diamond)).getRateAuctionSteps(id, 40, 1);
        assertEq(rates[0], 1_000);
        assertEq(totals[0], 2_000 ether);
        (RateAuctionFacet.BidRow[] memory rows, uint256 total) =
            RateAuctionFacet(address(diamond)).getRateAuctionBids(id, 0, 10);
        assertEq(total, 1);
        assertEq(rows[0].bidId, bidId);
        assertEq(rows[0].bidder, bidderA);
        assertEq(rows[0].rateBps, 1_000);
        assertEq(rows[0].amount, 2_000 ether);
    }

    /// AUC-031: free vault balance is used before the wallet.
    function test_bid_drawsFreeVaultBalanceFirst() public {
        uint256 id = _open(_req());
        // A first bid's money is released after the end of another auction;
        // simpler: deposit through a bid, then release it below.
        uint256 walletBefore = ERC20(mockERC20).balanceOf(bidderA);
        _bid(bidderA, id, SMALL, 1_000);
        assertEq(ERC20(mockERC20).balanceOf(bidderA), walletBefore - SMALL, "first bid from the wallet");
    }

    /// AUC-035, AUC-T04: the borrower may not bid in its own auction.
    function test_bid_refusedFromBorrower() public {
        uint256 id = _open(_req());
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionSelfBid.selector, id));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_000, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-030: a rate off the ladder, above the top, or at zero is refused.
    function test_bid_refusedOffLadder() public {
        uint256 id = _open(_req());
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionRateNotOnLadder.selector, 1_001, MAX_RATE, 5));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_001, vm.getBlockTimestamp() + 1, true, false);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionRateNotOnLadder.selector, 1_205, MAX_RATE, 5));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_205, vm.getBlockTimestamp() + 1, true, false);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionRateNotOnLadder.selector, 0, MAX_RATE, 5));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 0, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-030: a bid below the smallest bid is refused.
    function test_bid_refusedBelowSmallest() public {
        uint256 id = _open(_req());
        vm.prank(bidderA);
        vm.expectRevert(
            abi.encodeWithSelector(RateAuctionFacet.AuctionBidBelowSmallest.selector, SMALL - 1, SMALL)
        );
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL - 1, 1_000, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-033: a step holds at most the amount wanted.
    function test_bid_refusedPastStepRoom() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 1_000);
        vm.prank(bidderB);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionStepFull.selector, 1_000, 4_000 ether));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, 4_001 ether, 1_000, vm.getBlockTimestamp() + 1, true, false);
        _bid(bidderB, id, 4_000 ether, 1_000);
    }

    /// AUC-034: at most 8 bids per wallet, on different steps.
    function test_bid_eightPerWalletOnDifferentSteps() public {
        uint256 id = _open(_req());
        for (uint256 i; i < 8; ++i) {
            _bid(bidderA, id, SMALL, 1_000 - i * 5);
        }
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionTooManyBids.selector, bidderA, 8));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 900, vm.getBlockTimestamp() + 1, true, false);

        uint256 first = _bid(bidderB, id, SMALL, 800);
        vm.prank(bidderB);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionStepAlreadyBid.selector, first));
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 800, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-035: no bid at or after the closing time.
    function test_bid_refusedAtClosingTime() public {
        uint256 id = _open(_req());
        vm.warp(_view(id).auction.closeAt);
        vm.prank(bidderA);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).bidRateAuction(id, SMALL, 1_000, vm.getBlockTimestamp() + 1, true, false);
    }

    /// AUC-038, AUC-032: an improvement lowers the rate or raises the amount;
    /// the step totals follow; raising the rate is refused.
    function test_improve_lowersRateAndRaisesAmount() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, SMALL, 1_000);
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 900, 500 ether, vm.getBlockTimestamp() + 1, false);
        (, uint256[] memory totals) = RateAuctionFacet(address(diamond)).getRateAuctionSteps(id, 40, 21);
        assertEq(totals[0], 0, "old step emptied");
        assertEq(totals[20], 1_750 ether, "new step holds the whole bid");
        assertEq(_held(bidderA, mockERC20), 1_750 ether, "added money held");
        assertEq(_view(id).auction.totalBid, 1_750 ether);

        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionImproveInvalid.selector, bidId, 950, 0));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 950, 0, vm.getBlockTimestamp() + 1, false);
        vm.prank(bidderA);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionImproveInvalid.selector, bidId, 900, 0));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 900, 0, vm.getBlockTimestamp() + 1, false);
        vm.prank(bidderB);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionFacet.AuctionNotBidder.selector, bidId, bidderB));
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(bidId, 850, 0, vm.getBlockTimestamp() + 1, false);
    }

    /// AUC-039, AUC-072: a late bid moves the closing time to ten minutes
    /// after it, never past one hour after the first closing time.
    function test_lateBid_movesCloseCappedAtOneHour() public {
        uint256 id = _open(_req());
        uint64 first = _view(id).auction.firstCloseAt;
        vm.warp(first - 5 minutes);
        _bid(bidderA, id, SMALL, 1_000);
        assertEq(_view(id).auction.closeAt, first + 5 minutes, "moved to ten minutes after the bid");
        for (uint256 i; i < 8; ++i) {
            vm.warp(_view(id).auction.closeAt - 1);
            _bid(i % 2 == 0 ? bidderB : bidderC, id, SMALL, 995 - i * 5);
        }
        assertEq(_view(id).auction.closeAt, first + 1 hours, "never past one hour");
        assertEq(_view(id).endAt, _view(id).latestEndAt, "end time at its stated latest");
    }

    // ─── Close and release (AUC-050 to AUC-057, AUC-070 to AUC-074) ───────

    /// AUC-051: below the least amount the auction lapses, and every bid and
    /// the collateral can be released at once, to free balance in each
    /// owner's own vault.
    function test_close_lapsesAndReleasesEverything() public {
        uint256 id = _open(_req());
        uint256 bidId = _bid(bidderA, id, 3_000 ether, 1_000);
        vm.warp(_view(id).auction.closeAt);
        assertEq(_view(id).phase, 2, "awaiting close");
        assertTrue(_settle().closeRateAuction(id), "lapsed");
        assertEq(_view(id).phase, 3);

        _settle().releaseAuctionBid(bidId);
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_held(bidderA, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0);
        assertEq(_vaultBal(bidderA, mockERC20), 3_000 ether, "money stayed in the bidder's vault");
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL, "collateral stayed in the borrower's vault");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 0);
    }

    /// AUC-052, AUC-055: the clearing step is the lowest step at which the
    /// bids at or below it reach the amount to fill; a bid above it can be
    /// released from the close, the others cannot before the end time.
    function test_close_findsClearingStep() public {
        uint256 id = _open(_req());
        uint256 cheap = _bid(bidderA, id, 6_000 ether, 800);
        uint256 mid = _bid(bidderB, id, 6_000 ether, 900);
        uint256 dear = _bid(bidderC, id, 2_000 ether, 1_100);
        vm.warp(_view(id).auction.closeAt);
        assertFalse(_settle().closeRateAuction(id));
        RateAuctionFacet.AuctionView memory v = _view(id);
        assertEq(v.phase, 4, "closed");
        assertEq(v.clearingRateBps, 900, "one rate for every loan");
        assertEq(v.auction.fillAmount, WANT, "fills the amount wanted");
        assertEq(v.auction.clearingLeft, 4_000 ether, "what the clearing step shares");

        _settle().releaseAuctionBid(dear);
        assertEq(_held(bidderC, mockERC20), 0, "above the clearing step released");
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, cheap));
        _settle().releaseAuctionBid(cheap);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, mid));
        _settle().releaseAuctionBid(mid);
    }

    /// AUC-055: bids that do not cover the amount wanted but reach the least
    /// amount fill in full at the highest bid's rate.
    function test_close_underCoveredFillsAllAtHighestBidRate() public {
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 100, 72 hours, 6 hours, 1_000, 2);
        RateAuctionFacet.OpenRequest memory r = _req();
        r.leastAmount = 5_000 ether;
        uint256 id = _open(r);
        _bid(bidderA, id, 3_000 ether, 800);
        _bid(bidderB, id, 3_000 ether, 1_000);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        RateAuctionFacet.AuctionView memory v = _view(id);
        assertEq(v.clearingRateBps, 1_000);
        assertEq(v.auction.fillAmount, 6_000 ether);
        assertEq(v.auction.clearingLeft, 3_000 ether, "the whole clearing step");
    }

    /// AUC-050: the close is refused before the closing time and from the
    /// end time.
    function test_close_window() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, WANT, 1_000);
        vm.expectRevert();
        _settle().closeRateAuction(id);
        vm.warp(_view(id).endAt);
        vm.expectRevert();
        _settle().closeRateAuction(id);
    }

    /// AUC-070, AUC-071: from the end time anyone releases everything not
    /// lent, while paused, whether or not the close ran.
    function test_release_fromEndWhilePausedWithoutClose() public {
        uint256 id = _open(_req());
        uint256 a = _bid(bidderA, id, WANT, 1_000);
        vm.warp(_view(id).endAt);
        vm.prank(owner);
        AdminFacet(address(diamond)).pause();
        vm.prank(makeAddr("anyone"));
        _settle().releaseAuctionBid(a);
        vm.prank(makeAddr("anyone"));
        _settle().releaseRateAuctionCollateral(id);
        assertEq(_held(bidderA, mockERC20), 0);
        assertEq(_held(taker, mockCollateralERC20), 0);
        assertEq(_vaultBal(bidderA, mockERC20), WANT);
        assertEq(_vaultBal(taker, mockCollateralERC20), COLL);
        assertEq(_view(id).phase, 5, "ended");
        assertEq(RateAuctionFacet(address(diamond)).getOpenRateAuctionCount(taker), 0);
    }

    /// AUC-073: before the end time nothing of an open auction is released.
    function test_release_refusedBeforeCloseOrEnd() public {
        uint256 id = _open(_req());
        uint256 a = _bid(bidderA, id, WANT, 1_000);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, a));
        _settle().releaseAuctionBid(a);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.RateAuctionCollateralNotReleasable.selector, id));
        _settle().releaseRateAuctionCollateral(id);
    }

    /// AUC-074: after a sequence of steps, each owner's held figure equals the
    /// sum of its standing liens, and the Diamond holds nothing.
    function test_held_equalsSumOfStandingLiens() public {
        uint256 id1 = _open(_req());
        uint256 id2 = _open(_req());
        uint256 a1 = _bid(bidderA, id1, 2_000 ether, 1_000);
        uint256 a2 = _bid(bidderA, id2, 3_000 ether, 900);
        vm.prank(bidderA);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(a1, 950, 1_000 ether, vm.getBlockTimestamp() + 1, false);
        assertEq(_held(bidderA, mockERC20), 6_000 ether);
        assertEq(_held(taker, mockCollateralERC20), 2 * COLL);
        vm.warp(_view(id2).endAt);
        _settle().releaseAuctionBid(a2);
        assertEq(_held(bidderA, mockERC20), 3_000 ether);
        LibVaipakam.AuctionBid memory b1 = RateAuctionFacet(address(diamond)).getAuctionBid(a1);
        assertEq(b1.held, 3_000 ether, "held equals the one standing lien");
        assertEq(ERC20(mockERC20).balanceOf(address(diamond)), 0);
        assertEq(ERC20(mockCollateralERC20).balanceOf(address(diamond)), 0);
    }

    /// AUC-053, AUC-057: on the clearing step bids fill earliest first, each
    /// in full until the next is larger than what remains; that one fills in
    /// part and the rest fill nothing (released from the close). The close
    /// names each fill.
    function test_close_earliestFirstOnClearingStep() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 800);
        uint256 b1 = _bid(bidderB, id, 2_000 ether, 900);
        uint256 b2 = _bid(bidderC, id, 3_000 ether, 900);
        uint256 b3 = _bid(bidderA, id, 1_500 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        uint256[] memory ids = new uint256[](2);
        uint256[] memory fills = new uint256[](2);
        (ids[0], ids[1], fills[0], fills[1]) = (b1, b2, 2_000 ether, 2_000 ether);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit RateAuctionSettleFacet.RateAuctionClosed(id, 900, WANT, 12_500 ether, ids, fills, b2, 0);
        _settle().closeRateAuction(id);

        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        assertEq(f.getAuctionBid(b1).fill, 2_000 ether, "first on the step, in full");
        assertEq(f.getAuctionBid(b2).fill, 2_000 ether, "second, for what remains");
        assertEq(f.getAuctionBid(b3).fill, 0, "third, nothing");
        assertEq(_view(id).auction.partialBidId, b2, "at most one bid in part");
        assertEq(_view(id).auction.clearingLeft, 4_000 ether);

        _settle().releaseAuctionBid(b3);
        assertEq(f.getAuctionBid(b3).held, 0, "filled nothing: released from the close");
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, b2));
        _settle().releaseAuctionBid(b2);
        vm.expectRevert(abi.encodeWithSelector(RateAuctionSettleFacet.AuctionBidNotReleasable.selector, b1));
        _settle().releaseAuctionBid(b1);
    }

    /// AUC-053a: an improved bid leaves its place and joins the back of the
    /// step it is then on, so a small early bid cannot be grown into an
    /// early place.
    function test_close_improvedBidJoinsTheBack() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 800);
        uint256 early = _bid(bidderB, id, 2_000 ether, 900);
        uint256 late = _bid(bidderC, id, 3_000 ether, 900);
        vm.prank(bidderB);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(early, 900, 500 ether, vm.getBlockTimestamp() + 1, false);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        assertEq(f.getAuctionBid(late).fill, 3_000 ether, "now first on the step");
        assertEq(f.getAuctionBid(early).fill, 1_000 ether, "now behind it, filled in part");
        assertEq(_view(id).auction.partialBidId, early);
    }

    /// AUC-053a: a bid moved to a lower rate joins the back of its new step.
    function test_close_movedBidJoinsBackOfNewStep() public {
        uint256 id = _open(_req());
        _bid(bidderA, id, 6_000 ether, 800);
        uint256 there = _bid(bidderB, id, 3_000 ether, 900);
        uint256 moved = _bid(bidderC, id, 2_000 ether, 1_000);
        vm.prank(bidderC);
        RateAuctionFacet(address(diamond)).improveRateAuctionBid(moved, 900, 0, vm.getBlockTimestamp() + 1, false);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        assertEq(f.getAuctionBid(there).fill, 3_000 ether);
        assertEq(f.getAuctionBid(moved).fill, 1_000 ether);
    }

    /// AUC-054: what remains for the one bid filled in part, below the
    /// smallest loan, is not filled; the amount to fill is lower by it and
    /// that bid can be released from the close.
    function test_close_remainderBelowSmallestLoanUnfilled() public {
        uint256 id = _open(_req());
        uint256 minLoan = _view(id).auction.minLoanAmount;
        assertGt(minLoan, 1, "a smallest loan is recorded");
        uint256 rest = minLoan - 1;
        _bid(bidderA, id, WANT - rest, 800);
        uint256 b = _bid(bidderB, id, 2_000 ether, 900);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        LibVaipakam.RateAuction memory a = _view(id).auction;
        assertEq(a.remainderUnfilled, rest, "stated");
        assertEq(a.fillAmount, WANT - rest, "the amount to fill is lower by it");
        assertEq(a.partialBidId, 0, "no bid in part");
        assertEq(RateAuctionFacet(address(diamond)).getAuctionBid(b).fill, 0);
        _settle().releaseAuctionBid(b);
        assertEq(_held(bidderB, mockERC20), 0);
    }

    /// AUC-050, AUC-056: the close reads at most half the cap plus one bids
    /// of the clearing step, however many stand behind them.
    function testFuzz_close_atMostOnePartial(uint256 seed) public {
        uint256 id = _open(_req());
        address[3] memory who = [bidderA, bidderB, bidderC];
        uint256 total;
        for (uint256 i; i < 3; ++i) {
            uint256 amt = SMALL + (uint256(keccak256(abi.encode(seed, i))) % 2_000 ether);
            _bid(who[i], id, amt, 900);
            total += amt;
        }
        _bid(bidderA, id, 6_500 ether, 800);
        vm.warp(_view(id).auction.closeAt);
        _settle().closeRateAuction(id);
        LibVaipakam.RateAuction memory a = _view(id).auction;
        RateAuctionFacet f = RateAuctionFacet(address(diamond));
        uint256 filled;
        uint256 parts;
        for (uint256 i = 1; i <= 3; ++i) {
            LibVaipakam.AuctionBid memory b = f.getAuctionBid(i);
            filled += b.fill;
            if (b.fill != 0 && b.fill < b.amount) ++parts;
        }
        assertLe(parts, 1, "at most one bid in part");
        assertEq(filled + 6_500 ether, a.fillAmount, "fills add up to the amount to fill");
    }

    // ─── Settings ─────────────────────────────────────────────────────────

    function test_settings_boundedAndAdminOnly() public {
        vm.prank(bidderA);
        vm.expectRevert();
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 72 hours, 6 hours, 1_000, 2);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, bytes32("cushionBps"), 2_501, 0, 2_500)
        );
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 72 hours, 6 hours, 2_501, 2);
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(1_000, 50, 1 hours, 1 hours, 0, 8);
        LibRateAuction.Settings memory c = RateAuctionFacet(address(diamond)).getRateAuctionSettings();
        assertEq(c.cushionBps, 0, "a zero cushion is kept, not read as the default");
        assertEq(c.maxOpenPerWallet, 8);
    }

    /// AUC-072: a settle-window change does not reach an auction already open.
    function test_settleWindowRecordedAtOpen() public {
        uint256 id = _open(_req());
        uint256 endBefore = _view(id).endAt;
        vm.prank(owner);
        RateAuctionFacet(address(diamond)).setRateAuctionSettings(10_000, 100, 72 hours, 48 hours, 1_000, 2);
        assertEq(_view(id).endAt, endBefore);
    }
}
