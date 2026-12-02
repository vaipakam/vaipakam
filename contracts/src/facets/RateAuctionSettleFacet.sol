// src/facets/RateAuctionSettleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibRateAuction} from "../libraries/LibRateAuction.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibIntentFill} from "../libraries/LibIntentFill.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {OfferMatchFacet} from "./OfferMatchFacet.sol";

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

    /// @notice A filled bid became loan `loanId` (AUC-060, AUC-061): `amount`
    ///         lent from `bidder`'s vault at the auction's one rate, and
    ///         `collateral` moved from the auction's lien to the loan's own.
    ///         The loan's own events state the principal delivered and the
    ///         fee. `borrowingId` is the borrowing it joined (AUC-062).
    event RateAuctionLoanOpened(
        uint256 indexed auctionId,
        uint256 indexed bidId,
        uint256 indexed loanId,
        address bidder,
        uint256 amount,
        uint256 collateral,
        uint256 rateBps,
        uint256 borrowingId
    );

    /// @notice A filled bid's loan did not open (AUC-063): `reason` is the
    ///         refusal as raised. Nothing moved; the bid stays held and may
    ///         be tried again until the end time.
    event RateAuctionBidSkipped(uint256 indexed auctionId, uint256 indexed bidId, bytes reason);

    /// @notice The settle opens loans only after the close and before the end
    ///         time (AUC-060, AUC-066).
    error RateAuctionNotSettleable(uint256 auctionId);
    /// @notice The network's sequencer is down or in its recovery period
    ///         (AUC-066): no loan opens until it ends, at `windowEnd`.
    error RateAuctionSequencerOutage(uint256 windowEnd);
    /// @notice This bid is not one the close filled in this auction, or its
    ///         loan has already opened.
    error AuctionBidNotToSettle(uint256 bidId);
    /// @notice The per-bid settle is the Diamond's own step.
    error RateAuctionSettleOnlyDiamond(address caller);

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
        uint256 belowBids;
        uint256 step = a.stepCount;
        uint256 stepTotal;
        while (step != 0) {
            --step;
            stepTotal = s.rateAuctionStepTotal[auctionId][step];
            if (below + stepTotal >= fill) break;
            below += stepTotal;
            belowBids += s.rateAuctionStepQueue[auctionId][uint16(step)].count;
        }
        (uint256[] memory ids, uint256[] memory fills, uint256 partialBidId, uint256 remainder) =
            _allocateClearingStep(s, auctionId, uint16(step), a.minLoanAmount, fill - below);
        // Each filled bid is one loan, and one place the borrowing keeps
        // until the end time (AUC-056b): at most half the cap plus one.
        a.loansToFill = uint16(belowBids + ids.length);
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

    // ─── Settle ───────────────────────────────────────────────────────────

    /// @notice Open the loans of filled bids (AUC-060 to AUC-067). Anyone may
    ///         call it after the close and before the end time, for a few
    ///         bids at a time in any order; the order changes no loan. A bid
    ///         whose loan cannot open is skipped and reported with its
    ///         refusal, and may be tried again (AUC-063).
    /// @return opened How many loans opened.
    function settleRateAuction(uint256 auctionId, uint256[] calldata bidIds)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 opened)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        if (a.status != LibRateAuction.STATUS_CLOSED || LibRateAuction.ended(a)) {
            revert RateAuctionNotSettleable(auctionId);
        }
        if (LibLoanClock.inOutageWindow()) {
            (, uint256 windowEnd) = LibLoanClock.outageWindow();
            revert RateAuctionSequencerOutage(windowEnd);
        }
        for (uint256 i; i < bidIds.length; ++i) {
            // Each loan in its own call, so one that cannot open undoes only
            // its own steps.
            // slither-disable-next-line low-level-calls
            (bool ok, bytes memory reason) =
                address(this).call(abi.encodeCall(this.settleAuctionBid, (auctionId, bidIds[i])));
            if (ok) ++opened;
            else emit RateAuctionBidSkipped(auctionId, bidIds[i], reason);
        }
    }

    /// @notice One filled bid's loan. The Diamond's own step, called by
    ///         {settleRateAuction} under its guard.
    /// @dev    The bid's whole hold leaves its lien: the fill is lent through
    ///         a single-fill lender part made from it, and the rest of a bid
    ///         filled in part is free balance again (AUC-063). The fill's
    ///         share of the collateral leaves the auction's lien for the
    ///         borrower part (AUC-061). Both parts are matched through the
    ///         one loan-opening step with no matcher, so every check of an
    ///         ordinary loan runs, the Terms and the risk access read at each
    ///         party's commitment (AUC-064, AUC-065) through the binding
    ///         held around the match alone.
    function settleAuctionBid(uint256 auctionId, uint256 bidId) external returns (uint256 loanId) {
        if (msg.sender != address(this)) revert RateAuctionSettleOnlyDiamond(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        uint256 amount = _fillOf(a, b);
        if (b.auctionId != auctionId || b.state != LibRateAuction.BID_STANDING || amount == 0) {
            revert AuctionBidNotToSettle(bidId);
        }
        uint256 held = b.held;
        LibEncumbrance.unlienAuctionBid(bidId, held);
        if (held > amount) {
            LibDepositoryLedger.credit(b.bidder, a.lendingAsset, 0, held - amount);
            emit AuctionFundsReleased(
                auctionId, bidId, b.bidder, a.lendingAsset, held - amount, LibRateAuction.RELEASE_REMAINDER
            );
        }
        // The collateral for each unit borrowed, rounded down (AUC-013).
        uint256 collateral = amount * a.collateralPosted / a.amountWanted;
        LibEncumbrance.unlienAuctionCollateral(auctionId, collateral);
        uint256 rateBps = LibRateAuction.rateOf(a, a.clearingStep);
        LibVaipakam.CreateOfferParams memory p = _part(a, amount, rateBps, collateral);
        // Bound before the parts are made: the book's opening check on each
        // part and the match's checks read the committed standing (AUC-064).
        LibRateAuction.bindSettle(auctionId, bidId);
        uint256 lenderPart = LibIntentFill.materialize(p, b.bidder);
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.integrator = a.integrator; // the borrower's, carried on every loan (AUC-062)
        uint256 borrowerPart = LibIntentFill.materialize(p, a.borrower);
        loanId = OfferMatchFacet(address(this)).matchCoreInternal(lenderPart, borrowerPart, collateral, address(0));
        LibRateAuction.clearSettle();
        LibIntentFill.retireLenderSlice(s, lenderPart);
        b.state = LibRateAuction.BID_LOAN_OPENED;
        b.loanId = loanId;
        uint256 borrowingId = a.borrowingId;
        if (borrowingId == 0) {
            borrowingId = LibBorrowing.openForAuction(s, loanId, auctionId, a.loanCap);
            a.borrowingId = borrowingId;
        } else {
            LibBorrowing.addAuctionLoan(s, borrowingId, loanId, a.loanCap);
        }
        ++a.loansOpened;
        emit RateAuctionLoanOpened(auctionId, bidId, loanId, b.bidder, amount, collateral, rateBps, borrowingId);
    }

    /// @dev What the close filled of a bid: all of it below the clearing step
    ///      (a higher step index is a lower rate), its written fill on it,
    ///      nothing above it.
    function _fillOf(LibVaipakam.RateAuction storage a, LibVaipakam.AuctionBid storage b)
        private
        view
        returns (uint256)
    {
        if (b.step > a.clearingStep) return b.amount;
        if (b.step == a.clearingStep) return b.fill;
        return 0;
    }

    /// @dev The lender part of one loan, at exactly the auction's rate, term
    ///      and repayment shape, with interest by time; the borrower part is
    ///      the same terms with its type and integrator changed. Both are
    ///      single-fill and matched in the same call.
    function _part(LibVaipakam.RateAuction storage a, uint256 amount, uint256 rateBps, uint256 collateral)
        private
        view
        returns (LibVaipakam.CreateOfferParams memory p)
    {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = a.lendingAsset;
        p.amount = amount;
        p.amountMax = amount;
        p.interestRateBps = rateBps;
        p.interestRateBpsMax = rateBps;
        p.collateralAsset = a.collateralAsset;
        p.collateralAmount = collateral;
        p.collateralAmountMax = collateral;
        p.durationDays = a.termDays;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.prepayAsset = a.lendingAsset; // unused for an ERC-20 loan; non-zero placeholder
        p.creatorRiskAndTermsConsent = true; // given at the open and at the bid
        p.rateFarFromAverageAcknowledged = true; // the rate was checked at the open and the bid
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.periodicInterestCadence = LibVaipakam.PeriodicInterestCadence.None;
        p.allowsPartialRepay = a.allowsPartialRepay;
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
