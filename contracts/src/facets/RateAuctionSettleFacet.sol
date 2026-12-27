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
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibLendingBalance} from "../libraries/LibLendingBalance.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {OfferMatchFacet} from "./OfferMatchFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {RateAuctionFacet} from "./RateAuctionFacet.sol";
import {RiskAccessFacet} from "./RiskAccessFacet.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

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
contract RateAuctionSettleFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl {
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

    /// @notice A filled bid's loan did not open for a reason that is the
    ///         bid's own (AUC-063a): its money, its bidder flagged, its Terms
    ///         or risk standing, its own limits. `reason` is the refusal as
    ///         raised. Nothing moved; its turn is spent, the settle goes on
    ///         to the next bid, and this bid's money may be released at once.
    event RateAuctionBidSkipped(uint256 indexed auctionId, uint256 indexed bidId, bytes reason);

    /// @notice A filled bid's loan could not open for a reason the bid
    ///         shares with the auction (the pair's price, the borrower, a
    ///         paused asset, or any refusal not known to be the bid's own):
    ///         no turn is spent, the settle stops here and the next call
    ///         tries this bid again (AUC-063a). `reason` is the refusal as
    ///         raised.
    event RateAuctionSettleWaiting(uint256 indexed auctionId, uint256 indexed bidId, bytes reason);

    /// @notice Every filled bid has had its turn: `loansOpened` loans opened
    ///         and `bidsSkipped` were skipped. The collateral no loan took may
    ///         now be released.
    event RateAuctionSettleFinished(uint256 indexed auctionId, uint256 loansOpened, uint256 bidsSkipped);

    /// @notice The most filled bids one settle call takes was set (0 = the
    ///         default).
    event RateAuctionSettleBatchSet(uint8 settleBatch);

    /// @notice The settle opens loans only after the close and before the end
    ///         time (AUC-060, AUC-066).
    error RateAuctionNotSettleable(uint256 auctionId);
    /// @notice The network's sequencer is down or in its recovery period
    ///         (AUC-066): no loan opens until it ends, at `windowEnd`.
    error RateAuctionSequencerOutage(uint256 windowEnd);
    /// @notice This bid is not one the close filled in this auction, or its
    ///         loan has already opened.
    error AuctionBidNotToSettle(uint256 bidId);
    /// @notice A settle call asked for more bids than one call may take
    ///         (`limit`, a governed setting), or for none.
    error RateAuctionSettleBatchTooLarge(uint256 limit, uint256 count);
    /// @notice The per-bid settle is the Diamond's own step.
    error RateAuctionSettleOnlyDiamond(address caller);

    /// @notice One bid's turn in a settle call: `outcome` is
    ///         `LibRateAuction.SETTLE_OPENED` (with `loanId`),
    ///         `SETTLE_SKIPPED` or `SETTLE_WAITING` (with the refusal in
    ///         `reason`, as the matching event states it).
    struct SettleOutcome {
        uint256 bidId;
        uint8 outcome;
        uint256 loanId;
        bytes reason;
    }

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
        // The settle takes the filled bids in this order: from the lowest
        // rate up to the clearing step, each step's bids in joining order.
        uint16 last = a.stepCount - 1;
        a.settleStep = last;
        a.settleNext = s.rateAuctionStepQueue[auctionId][last].head;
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

    /// @notice Open the loans of the next `count` filled bids (AUC-060 to
    ///         AUC-067). Anyone may call it after the close and before the
    ///         end time, except a wallet on a sanctions list; while a list
    ///         cannot be read nobody settles. The bids are taken in the close's order, from the
    ///         lowest rate up to the clearing step and on each step earliest
    ///         first, so the caller chooses only how many, never which. A
    ///         bid whose loan cannot open for a reason of its own is skipped
    ///         and reported, and the call goes on; a refusal it shares with
    ///         the auction spends no turn, and the call stops at that bid
    ///         for the next call to try again (AUC-063a). A call takes at
    ///         most the governed batch ({getRateAuctionSettleBatch}), and
    ///         fewer if asked; the next call goes on from where it stopped.
    /// @return opened   How many loans opened.
    /// @return done     Whether every filled bid has now had its turn.
    /// @return outcomes Each turn taken, in order, as its event states it.
    function settleRateAuction(uint256 auctionId, uint256 count)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 opened, bool done, SettleOutcome[] memory outcomes)
    {
        // The settle opens loans, so its sender passes the opening screen;
        // the loans' own steps run as the Diamond and see no sender.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = _auction(s, auctionId);
        if (a.status != LibRateAuction.STATUS_CLOSED || a.settleDone || LibRateAuction.ended(a)) {
            revert RateAuctionNotSettleable(auctionId);
        }
        uint256 limit = _settleBatch(s);
        if (count == 0 || count > limit) revert RateAuctionSettleBatchTooLarge(limit, count);
        if (LibLoanClock.inOutageWindow()) {
            (, uint256 windowEnd) = LibLoanClock.outageWindow();
            revert RateAuctionSequencerOutage(windowEnd);
        }
        outcomes = new SettleOutcome[](count);
        uint256 n;
        for (; n < count; ++n) {
            uint256 bidId = _nextFilledBid(s, a, auctionId);
            if (bidId == 0) break;
            outcomes[n].bidId = bidId;
            // Each loan in its own call, so one that cannot open undoes only
            // its own steps.
            // slither-disable-next-line low-level-calls
            (bool ok, bytes memory ret) =
                address(this).call(abi.encodeCall(this.settleAuctionBid, (auctionId, bidId)));
            if (ok) {
                ++opened;
                outcomes[n].outcome = LibRateAuction.SETTLE_OPENED;
                outcomes[n].loanId = abi.decode(ret, (uint256));
            } else if (_bidAtFault(ret, s.auctionBids[bidId].bidder)) {
                // Its turn is spent: the borrowing gives up the place it kept
                // for this loan, and the bid's money may be released.
                s.auctionBids[bidId].state = LibRateAuction.BID_SKIPPED;
                ++a.bidsSkipped;
                outcomes[n].outcome = LibRateAuction.SETTLE_SKIPPED;
                outcomes[n].reason = ret;
                emit RateAuctionBidSkipped(auctionId, bidId, ret);
            } else {
                // Shared: the cursor goes back to this bid, no turn is spent.
                a.settleNext = uint64(bidId);
                outcomes[n].outcome = LibRateAuction.SETTLE_WAITING;
                outcomes[n].reason = ret;
                emit RateAuctionSettleWaiting(auctionId, bidId, ret);
                ++n;
                break;
            }
        }
        // slither-disable-next-line assembly
        assembly ("memory-safe") {
            mstore(outcomes, n)
        }
        if (!a.settleDone) _nextFilledBid(s, a, auctionId, false);
        done = a.settleDone;
        if (done) {
            emit RateAuctionSettleFinished(auctionId, a.loansOpened, a.bidsSkipped);
        }
    }

    /// @dev Whether a refusal is the bid's own (AUC-063a): one of the
    ///      refusals that name a wallet, naming the bidder. Every other
    ///      refusal, including those naming the borrower and any not listed
    ///      here, is shared, so a bid is never skipped for a reason that is
    ///      not its own.
    function _bidAtFault(bytes memory ret, address bidder) private pure returns (bool) {
        if (ret.length < 36) return false;
        bytes4 sel = bytes4(ret);
        if (
            sel != bytes4(keccak256("SanctionedAddress(address)")) && sel != LibTerms.TermsNotAccepted.selector
                && sel != LibRiskAccess.RiskTierTooLow.selector
                && sel != LibRiskAccess.IlliquidPairNotConsented.selector
                && sel != LibRiskAccess.MidTierPairNotAcknowledged.selector
                && sel != LibEncumbrance.LendingBalanceInsufficient.selector
                && sel != LibLendingBalance.LendingSlotLimitReached.selector
                && sel != LibLendingBalance.LendingClosingDayLimitReached.selector
                // The bidder's own protected account, locked or retired since
                // it bid (RateAuctionDesign.md section 5: it stops only that
                // party's loans).
                && sel != LibProtectedAccount.ProtectedVaultLocked.selector
                && sel != LibProtectedAccount.AccountRetired.selector
        ) return false;
        uint256 who;
        // The first argument, the wallet the refusal names.
        assembly ("memory-safe") {
            who := mload(add(ret, 36))
        }
        return who == uint256(uint160(bidder));
    }

    /// @dev The next filled bid in the close's order, taken (the cursor moves
    ///      past it), or 0 once every filled bid has had its turn, which
    ///      marks the settle done.
    function _nextFilledBid(LibVaipakam.Storage storage s, LibVaipakam.RateAuction storage a, uint256 auctionId)
        private
        returns (uint256)
    {
        return _nextFilledBid(s, a, auctionId, true);
    }

    /// @dev With `take` false the cursor only moves to the next filled bid
    ///      (past empty steps), so a call that took the last one reports the
    ///      settle done. Empty steps cost a read each, at most the ladder's
    ///      256 over the whole settle.
    function _nextFilledBid(
        LibVaipakam.Storage storage s,
        LibVaipakam.RateAuction storage a,
        uint256 auctionId,
        bool take
    ) private returns (uint256) {
        uint16 step = a.settleStep;
        uint64 id = a.settleNext;
        while (id == 0) {
            if (step == a.clearingStep) {
                a.settleStep = step;
                a.settleDone = true;
                return 0;
            }
            --step;
            id = s.rateAuctionStepQueue[auctionId][step].head;
        }
        a.settleStep = step;
        LibVaipakam.AuctionBid storage b = s.auctionBids[id];
        // On the clearing step the filled bids are the front of the queue;
        // the first with no fill ends the settle.
        if (step == a.clearingStep && b.fill == 0) {
            a.settleNext = id;
            a.settleDone = true;
            return 0;
        }
        a.settleNext = take ? b.nextInStep : id;
        return take ? id : 0;
    }

    /// @notice One filled bid's loan. The Diamond's own step, called by
    ///         {settleRateAuction} under its guard.
    /// @dev    The rest of a bid filled in part is free balance again
    ///         (AUC-063); the fill moves from the bid's lien to the fill lien
    ///         and the match core draws it in the step that delivers it. The fill's share of the
    ///         collateral moves from the auction's lien to the fill lien
    ///         (AUC-061). Both sides are built in the call (#3851) and matched
    ///         through the one loan-opening step with no matcher, so every check of an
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
        // The fill moves from the bid's lien to the fill lien in one step, so
        // it is never free; the match core releases it in the step that
        // delivers it (#3851). The rest of a bid filled in part is free
        // balance again now (AUC-063).
        uint256 held = b.held;
        LibEncumbrance.unlienAuctionBid(bidId, held);
        LibEncumbrance.lienFillPrincipal(b.bidder, a.lendingAsset, amount);
        if (held > amount) {
            LibDepositoryLedger.credit(b.bidder, a.lendingAsset, 0, held - amount);
            emit AuctionFundsReleased(
                auctionId, bidId, b.bidder, a.lendingAsset, held - amount, LibRateAuction.RELEASE_REMAINDER
            );
        }
        // The collateral for each unit borrowed, rounded down (AUC-013). It
        // moves from the auction's lien to the fill lien in one step, so it is
        // never free; the match core releases the fill lien only once the
        // loan's own collateral lien exists (AUC-061).
        uint256 collateral = amount * a.collateralPosted / a.amountWanted;
        LibEncumbrance.unlienAuctionCollateral(auctionId, collateral);
        LibEncumbrance.lienFillCollateral(a.borrower, a.collateralAsset, collateral);
        uint256 rateBps = LibRateAuction.rateOf(a, a.clearingStep);
        LibVaipakam.CreateOfferParams memory p = _part(a, amount, rateBps, collateral);
        // Bound before the sides are built: each side's opening check and the
        // match's checks read the committed standing (AUC-064).
        LibRateAuction.bindSettle(auctionId, bidId);
        // Both sides are built in the call and never rest on the book (#3851).
        LibVaipakam.Offer memory lenderSide = LibIntentFill.buildValue(p, b.bidder);
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.integrator = a.integrator; // the borrower's, carried on every loan (AUC-062)
        // #4475 — the bound on the opening stamp the borrower stated at the
        // open. Loan creation reads it from the borrower's side only; left
        // zero it would accept no liquidation discount at all.
        p.minLiquidationLtvBps = a.minLiquidationLtvBps;
        p.maxLiqDiscountBps = a.maxLiqDiscountBps;
        LibVaipakam.Offer memory borrowerSide = LibIntentFill.buildValue(p, a.borrower);
        loanId = OfferMatchFacet(address(this)).matchCoreValues(
            lenderSide, borrowerSide, collateral, address(0), LibVaipakam.LoanSource.RateAuction, bytes32(bidId)
        );
        LibRateAuction.clearSettle();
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
    ///      the same terms with its type, integrator and stamp bound set.
    ///      Both are single-fill and matched in the same call.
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

    // ─── The settle batch ─────────────────────────────────────────────────

    /// @notice Set the most filled bids one settle call takes, from
    ///         `MIN_SETTLE_BATCH` to `MAX_SETTLE_BATCH`; 0 restores the
    ///         default (`DEFAULT_SETTLE_BATCH`).
    function setRateAuctionSettleBatch(uint8 settleBatch) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (
            settleBatch != 0
                && (settleBatch < LibRateAuction.MIN_SETTLE_BATCH || settleBatch > LibRateAuction.MAX_SETTLE_BATCH)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "rateAuctionSettleBatch",
                settleBatch,
                LibRateAuction.MIN_SETTLE_BATCH,
                LibRateAuction.MAX_SETTLE_BATCH
            );
        }
        LibVaipakam.storageSlot().rateAuctionCfg.settleBatch = settleBatch;
        emit RateAuctionSettleBatchSet(settleBatch);
    }

    /// @notice The most filled bids one settle call takes now, and its range.
    function getRateAuctionSettleBatch() external view returns (uint8 settleBatch, uint8 minBatch, uint8 maxBatch) {
        return (
            _settleBatch(LibVaipakam.storageSlot()), LibRateAuction.MIN_SETTLE_BATCH, LibRateAuction.MAX_SETTLE_BATCH
        );
    }

    function _settleBatch(LibVaipakam.Storage storage s) private view returns (uint8 n) {
        n = s.rateAuctionCfg.settleBatch;
        if (n == 0) n = LibRateAuction.DEFAULT_SETTLE_BATCH;
    }

    // ─── Release ──────────────────────────────────────────────────────────

    /// @notice Release what a bid still holds (AUC-070, AUC-073): a lapsed
    ///         auction's bid, a bid above the clearing step and a bid on it
    ///         that the close filled nothing, from the close,
    ///         a bid the settle skipped in its turn, and any bid's held money
    ///         from the end time, whether or not the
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
        } else if (a.status == LibRateAuction.STATUS_CLOSED && b.state == LibRateAuction.BID_SKIPPED) {
            // Its turn in the settle came and its loan did not open.
            reason = LibRateAuction.RELEASE_NOT_LENT;
        } else if (a.status == LibRateAuction.STATUS_CLOSED && b.step == a.clearingStep && b.fill == 0) {
            // On the clearing step behind the bids that used what was left,
            // or the one whose share was below the smallest loan (AUC-054).
            reason = LibRateAuction.RELEASE_NOT_FILLED;
        } else {
            revert AuctionBidNotReleasable(bidId);
        }
        if (b.state == LibRateAuction.BID_STANDING || b.state == LibRateAuction.BID_SKIPPED) {
            b.state = LibRateAuction.BID_RELEASED;
        }
        LibEncumbrance.unlienAuctionBid(bidId, amount);
        LibDepositoryLedger.credit(b.bidder, a.lendingAsset, 0, amount);
        emit AuctionFundsReleased(auctionId, bidId, b.bidder, a.lendingAsset, amount, reason);
    }

    /// @notice Release the auction's collateral not moved to a loan (AUC-070):
    ///         from a lapse, once the settle is done, and from the end time.
    ///         No pause check.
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
        } else if (a.status == LibRateAuction.STATUS_CLOSED && a.settleDone) {
            // Every filled bid has had its turn: what no loan took.
            reason = LibRateAuction.RELEASE_NOT_LENT;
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

    // ─── Admission ────────────────────────────────────────────────────────

    /// @notice The refusals every party committing to an auction shares
    ///         (AUC-016, AUC-035): the pair (two different ERC-20s, neither
    ///         answering as an NFT, both liquid and priced, the asset lent not
    ///         priced by an exchange rate), a flagged or locked account, a
    ///         wallet not current on the Terms or on a closing network, a
    ///         paused asset, and a pair the party's risk-access standing does
    ///         not admit. Returns when `party` may commit; reverts with the
    ///         first refusal otherwise.
    /// @dev    The one host of the rule: `RateAuctionFacet`'s open, bid and
    ///         improve and their previews self-call it, so refresh the two
    ///         facets together. A view: it reads and holds nothing.
    /// @param party           The borrower opening or the lender bidding.
    /// @param lendingAsset    The auction's lending asset.
    /// @param collateralAsset The auction's collateral asset.
    function requireAuctionParty(address party, address lendingAsset, address collateralAsset) external view {
        if (
            lendingAsset == collateralAsset || lendingAsset == address(0) || collateralAsset == address(0)
                || OracleFacet(address(this)).checkLiquidity(lendingAsset) != LibVaipakam.LiquidityStatus.Liquid
                || OracleFacet(address(this)).checkLiquidity(collateralAsset) != LibVaipakam.LiquidityStatus.Liquid
        ) revert RateAuctionFacet.RateAuctionPairNotEligible(lendingAsset, collateralAsset);
        LibAssetKind.requireFungible(lendingAsset);
        LibAssetKind.requireFungible(collateralAsset);
        // A token priced by an exchange rate may be collateral but never the
        // asset lent (#3683): every loan the auction would open is refused
        // at settle, so the open and each bid refuse it now.
        LibPriceGuard.requireNotRatePricedLending(lendingAsset);
        _requireMayFund(party);
        LibTerms.requireMayOpen(party);
        LibFacet.requireAssetNotPaused(lendingAsset);
        LibFacet.requireAssetNotPaused(collateralAsset);
        if (LibVaipakam.cfgRiskAccessGateEnabled()) {
            RiskAccessFacet(address(this)).requireActorMayTransact(
                party,
                LibRiskAccess.PairId({
                    lendAsset: lendingAsset,
                    lendType: LibVaipakam.AssetType.ERC20,
                    lendTokenId: 0,
                    collAsset: collateralAsset,
                    collType: LibVaipakam.AssetType.ERC20,
                    collTokenId: 0,
                    prepayAsset: address(0)
                })
            );
        }
    }

    /// @notice What every wallet setting money aside for an auction must pass,
    ///         whatever pays for it (AUC-013, PLT-065): the opening sanctions
    ///         screen (refused while a list cannot be read), an account that
    ///         is not locked or retired, and a network that is not closing.
    ///         Returns when `party` may; reverts with the first refusal.
    /// @dev    The Terms are not asked here: a borrower adding collateral is
    ///         bound by its opening already, and {requireAuctionParty} asks
    ///         them of a party that commits. A view: it holds nothing.
    /// @param party The borrower opening or adding collateral, or the lender
    ///              bidding or improving.
    function requireMayFundAuction(address party) external view {
        _requireMayFund(party);
    }

    /// @dev The one copy of the funding rule, for both entries above.
    function _requireMayFund(address party) private view {
        LibVaipakam.assertMayOpenScreen(party);
        LibProtectedAccount.requireCanOpen(party);
        LibTerms.requireNetworkOpen(LibVaipakam.storageSlot());
    }
}
