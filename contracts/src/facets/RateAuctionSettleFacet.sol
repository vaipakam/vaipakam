// src/facets/RateAuctionSettleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibRateAuction} from "../libraries/LibRateAuction.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";

/**
 * @title  RateAuctionSettleFacet
 * @author Vaipakam Developer Team
 * @notice #4132 — the rate auction's steps anyone may call: the close and the
 *         releases (the settle joins them with the close's allocation). Each
 *         pays its caller nothing (AUC-094). Refreshed together with
 *         `RateAuctionFacet`, whose records these steps read.
 *
 *         The close takes no input but the auction and moves no funds. It
 *         records either a lapse (the total bid is below the least amount)
 *         or the amount to fill and the clearing step, the lowest step at
 *         which the bids at or below it reach that amount (design 4.4), read
 *         from the ladder's step totals. On the clearing step it fills bids
 *         earliest first (AUC-053): it walks that step's bids in joining
 *         order, each in full until the next is larger than what remains;
 *         that one fills for what remains and the rest fill nothing. So at
 *         most one bid is filled in part, and the walk reads at most half the
 *         borrowing's cap on open loans plus one bids (AUC-050, AUC-056).
 *         The allocation is one function, `_allocateClearingStep`.
 *
 *         A release removes an auction lien inside its owner's own vault and
 *         leaves the amount there as free balance; nothing leaves a vault, so
 *         a release carries no pause check and works on a closing network
 *         (AUC-070, AUC-071). It refuses any amount already moved to a loan:
 *         the lien pair in `LibEncumbrance` reverts past what is held.
 */
contract RateAuctionSettleFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @notice The auction lapsed at its close: the total bid was below the
    ///         least amount. Every bid and the collateral can be released.
    event RateAuctionLapsed(uint256 indexed auctionId, uint256 totalBid, uint256 leastAmount);

    /// @notice The auction closed (AUC-057): the one rate of every loan, the
    ///         amount to fill and the total bid; for the clearing step, each
    ///         bid filled and its fill, in the step's order (bids below the
    ///         clearing step fill their whole amount and are not listed), the
    ///         one bid filled in part (0 = none), and what was left for a bid
    ///         but not filled because it is below the smallest loan (AUC-054),
    ///         by which `fillAmount` is already lower.
    event RateAuctionClosed(
        uint256 indexed auctionId,
        uint256 rateBps,
        uint256 fillAmount,
        uint256 totalBid,
        uint256[] clearingBidIds,
        uint256[] clearingFills,
        uint256 partialBidId,
        uint256 remainderUnfilled
    );

    /// @notice Byte-identical to `RateAuctionFacet.AuctionFundsReleased`: an
    ///         auction lien was removed and `amount` is free balance in the
    ///         owner's own vault again; nothing left the vault.
    event AuctionFundsReleased(
        uint256 indexed auctionId,
        uint256 indexed bidId,
        address indexed owner,
        address asset,
        uint256 amount,
        uint8 reason
    );

    /// @notice No auction has this id.
    error RateAuctionNotFound(uint256 auctionId);
    /// @notice No bid has this id.
    error AuctionBidNotFound(uint256 bidId);
    /// @notice The close is called from the closing time (AUC-050).
    error RateAuctionNotYetClosable(uint256 auctionId, uint64 closeAt);
    /// @notice The auction is not open, so there is nothing to close.
    error RateAuctionNotOpen(uint256 auctionId, uint8 status);
    /// @notice The end time has passed: the close opens nothing, and
    ///         everything not lent can be released.
    error RateAuctionEnded(uint256 auctionId, uint256 endAt);
    /// @notice Nothing of this bid may be released now (AUC-073): before the
    ///         end time only a lapsed auction's bids, and a bid above the
    ///         clearing step, are released.
    error AuctionBidNotReleasable(uint256 bidId);
    /// @notice The auction's collateral may be released only once it has
    ///         lapsed or from the end time.
    error RateAuctionCollateralNotReleasable(uint256 auctionId);

    // ─── Close ────────────────────────────────────────────────────────────

    /// @notice Close the auction (AUC-050 to AUC-057). Anyone may call it
    ///         from the closing time until the end time; it moves no funds.
    /// @return lapsed Whether the auction lapsed.
    function closeRateAuction(uint256 auctionId) external nonReentrant whenNotPaused returns (bool lapsed) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        if (a.status != LibRateAuction.STATUS_OPEN) revert RateAuctionNotOpen(auctionId, a.status);
        if (block.timestamp < a.closeAt) revert RateAuctionNotYetClosable(auctionId, a.closeAt);
        if (LibRateAuction.ended(a)) revert RateAuctionEnded(auctionId, LibRateAuction.endAt(a));
        LibRateAuction.uncount(s, a);

        uint256 total = a.totalBid;
        if (total < a.leastAmount) {
            a.status = LibRateAuction.STATUS_LAPSED;
            emit RateAuctionLapsed(auctionId, total, a.leastAmount);
            return true;
        }
        uint256 fill = total < a.amountWanted ? total : a.amountWanted;
        // From the lowest rate (the last step) up: the clearing step is the
        // first at which the bids at or below it reach the amount to fill.
        // Where the bids do not cover the amount wanted, that is the highest
        // bid's step, so every bid fills in full at its rate (AUC-055).
        uint256 below;
        uint256 step = a.stepCount;
        uint256 stepTotal;
        while (step != 0) {
            --step;
            stepTotal = s.rateAuctionStepTotal[auctionId][step];
            if (below + stepTotal >= fill) break;
            below += stepTotal;
        }
        (uint256[] memory ids, uint256[] memory fills, uint256 partialBidId, uint256 remainder) =
            _allocateClearingStep(s, auctionId, uint16(step), a.minLoanAmount, fill - below);
        fill -= remainder;
        a.status = LibRateAuction.STATUS_CLOSED;
        a.fillAmount = fill;
        a.clearingStep = uint16(step);
        a.clearingLeft = fill - below;
        a.partialBidId = partialBidId;
        a.remainderUnfilled = remainder;
        emit RateAuctionClosed(
            auctionId, LibRateAuction.rateOf(a, step), fill, total, ids, fills, partialBidId, remainder
        );
        return false;
    }

    /// @dev The allocation on the clearing step, earliest first (AUC-053,
    ///      AUC-053a, AUC-054). Walks the step's bids in joining order from
    ///      the front: each fills in full while it fits what remains; the
    ///      first that does not fills for what remains, unless that is below
    ///      `minLoan`, when it fills nothing and the remainder is returned
    ///      unfilled; every bid after fills nothing. Writes each fill against
    ///      its bid and returns the filled bids in order. The walk stops once
    ///      nothing remains, so it reads at most `left / smallestBid + 1`
    ///      bids. A change of the rule (to a proportion, say) is this
    ///      function alone.
    function _allocateClearingStep(
        LibVaipakam.Storage storage s,
        uint256 auctionId,
        uint16 step,
        uint256 minLoan,
        uint256 left
    )
        private
        returns (uint256[] memory ids, uint256[] memory fills, uint256 partialBidId, uint256 remainder)
    {
        uint64 head = s.rateAuctionStepQueue[auctionId][step].head;
        // First pass: how many bids fill (and so the event's list length).
        uint256 n;
        uint256 remaining = left;
        for (uint64 id = head; id != 0 && remaining != 0; id = s.auctionBids[id].nextInStep) {
            uint256 amount = s.auctionBids[id].amount;
            if (amount <= remaining) {
                remaining -= amount;
                ++n;
            } else {
                if (remaining >= minLoan) ++n;
                break;
            }
        }
        ids = new uint256[](n);
        fills = new uint256[](n);
        remaining = left;
        uint256 i;
        for (uint64 id = head; id != 0 && remaining != 0; id = s.auctionBids[id].nextInStep) {
            LibVaipakam.AuctionBid storage b = s.auctionBids[id];
            uint256 amount = b.amount;
            if (amount <= remaining) {
                remaining -= amount;
            } else {
                if (remaining < minLoan) {
                    remainder = remaining;
                    break;
                }
                amount = remaining;
                remaining = 0;
                partialBidId = id;
            }
            b.fill = amount;
            ids[i] = id;
            fills[i] = amount;
            ++i;
        }
    }

    // ─── Release ──────────────────────────────────────────────────────────

    /// @notice Release what a bid still holds (AUC-070, AUC-073): a lapsed
    ///         auction's bid, a bid above the clearing step and a bid on it
    ///         that the close filled nothing, from the close,
    ///         and any bid's held money from the end time, whether or not the
    ///         close ran. No pause check: it only removes a lien in the
    ///         bidder's own vault.
    /// @return amount What was released.
    function releaseAuctionBid(uint256 bidId) external nonReentrant returns (uint256 amount) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        if (b.bidder == address(0)) revert AuctionBidNotFound(bidId);
        uint256 auctionId = b.auctionId;
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        amount = b.held;
        if (amount == 0) revert AuctionBidNotReleasable(bidId);
        uint8 reason;
        if (LibRateAuction.ended(a)) {
            reason = LibRateAuction.RELEASE_ENDED;
            LibRateAuction.uncount(s, a);
        } else if (a.status == LibRateAuction.STATUS_LAPSED) {
            reason = LibRateAuction.RELEASE_LAPSED;
        } else if (a.status == LibRateAuction.STATUS_CLOSED && b.step < a.clearingStep) {
            // A lower step index is a higher rate: above the clearing step.
            reason = LibRateAuction.RELEASE_ABOVE_CLEARING;
        } else if (a.status == LibRateAuction.STATUS_CLOSED && b.step == a.clearingStep && b.fill == 0) {
            // On the clearing step behind the bids that used what was left,
            // or the one whose share was below the smallest loan (AUC-054).
            reason = LibRateAuction.RELEASE_NOT_FILLED;
        } else {
            revert AuctionBidNotReleasable(bidId);
        }
        if (b.state == LibRateAuction.BID_STANDING) b.state = LibRateAuction.BID_RELEASED;
        LibEncumbrance.unlienAuctionBid(bidId, amount);
        LibDepositoryLedger.credit(b.bidder, a.lendingAsset, 0, amount);
        emit AuctionFundsReleased(auctionId, bidId, b.bidder, a.lendingAsset, amount, reason);
    }

    /// @notice Release the auction's collateral not moved to a loan (AUC-070):
    ///         from a lapse, and from the end time. No pause check.
    /// @return amount What was released.
    function releaseRateAuctionCollateral(uint256 auctionId) external nonReentrant returns (uint256 amount) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        uint8 reason;
        if (LibRateAuction.ended(a)) {
            reason = LibRateAuction.RELEASE_ENDED;
            LibRateAuction.uncount(s, a);
        } else if (a.status == LibRateAuction.STATUS_LAPSED) {
            reason = LibRateAuction.RELEASE_LAPSED;
        } else {
            revert RateAuctionCollateralNotReleasable(auctionId);
        }
        amount = a.collateralHeld;
        if (amount == 0) revert RateAuctionCollateralNotReleasable(auctionId);
        LibEncumbrance.unlienAuctionCollateral(auctionId, amount);
        LibDepositoryLedger.credit(a.borrower, a.collateralAsset, 0, amount);
        emit AuctionFundsReleased(auctionId, 0, a.borrower, a.collateralAsset, amount, reason);
    }

    function _auction(LibVaipakam.Storage storage s, uint256 auctionId)
        private
        view
        returns (LibVaipakam.RateAuction storage a)
    {
        a = s.rateAuctions[auctionId];
        if (a.status == 0) revert RateAuctionNotFound(auctionId);
    }
}
