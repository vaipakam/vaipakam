// src/facets/NFTPrepayAutoListFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAutoList} from "../libraries/LibAutoList.sol";
import {LibCollateralSettlement} from "../libraries/LibCollateralSettlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibLastSale} from "../libraries/LibLastSale.sol";
import {LibNftSale} from "../libraries/LibNftSale.sol";
import {LibOfferListing} from "../libraries/LibOfferListing.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibPrepayListingWiring} from "../libraries/LibPrepayListingWiring.sol";
import {LibPrepayOrder} from "../libraries/LibPrepayOrder.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {IListingExecutorRecorder} from "../seaport/IListingExecutorRecorder.sol";
import {IVaipakamPrepayContext} from "../seaport/IVaipakamPrepayContext.sol";
import {FeeLeg, PREPAY_MODE_DUTCH, PREPAY_MODE_FIXED_PRICE} from "../seaport/PrepayTypes.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {ProtectedAccountFacet} from "./ProtectedAccountFacet.sol";

/**
 * @title  NFTPrepayAutoListFacet
 * @author Vaipakam Developer Team
 * @notice The grace-period sale of a loan's NFT collateral (#3334, on the
 *         T-086 listing machinery): anyone may start it, and anyone may keep
 *         its marketplace order up to date. The rules and the price are
 *         {LibNftSale}'s; buying at the Diamond is `GraceNftSaleFacet`'s.
 *
 *         START. The first call in the grace period writes the sale down once:
 *         when it began, how long the price falls and what it falls from. No
 *         later call, order, holder or repayment moves that record; a part
 *         repayment only lowers where the price ends. The start needs no
 *         marketplace: when an order cannot be made the sale runs all the
 *         same, and `NftSaleOrderNotPosted` says why.
 *
 *         THE ORDER. A Seaport order falls in a straight line, the price in
 *         bends, so an order covers one straight piece and the next call posts
 *         the next one. It is never below the price of the second: the
 *         settlement checks that too. The order pays the Diamond, which splits
 *         the proceeds as for every collateral sale.
 *
 *         THE BORROWER'S OWN LISTING stays while it asks less than the price
 *         of this second; it gives way when it has ended, no longer covers
 *         what a repayment owes, or the price has come down to it. Its
 *         marketplace fee recipients keep their share of the new order.
 *
 *         Neither a flag nor a lock on the borrower side stops the sale: it is
 *         a forced close and pays that side nothing directly. The holder can
 *         take the loan out of it
 *         ({NFTPrepayListingFacet.optOutOfAutoList}) and put it back; the
 *         price then goes on from where the record says.
 *
 *         Design: section 18 of `docs/DesignsAndPlans/NFTCollateralSaleAndAuction.md`.
 */
contract NFTPrepayAutoListFacet is DiamondPausable, DiamondReentrancyGuard {
    // ─── Errors ─────────────────────────────────────────────────────────

    error PrepayListingDisabled();
    error ExecutorNotSet();
    error AutoListConduitNotConfigured();
    error OnlyDiamondInternal();
    /// @notice The loan's live listing already sells at the price of the sale
    ///         or below it, so there is nothing to renew.
    error NftSaleOrderCurrent(uint256 loanId);

    // ─── Events ─────────────────────────────────────────────────────────

    /// @notice The listing facet's own event, byte-identical, when the sale's
    ///         order is the loan's first listing. `lister` is whoever called.
    /// @custom:event-category state-change/loan-mutation
    event PrepayListingPosted(
        uint256 indexed loanId,
        address indexed lister,
        bytes32 indexed orderHash,
        uint256 askPrice,
        address conduit,
        bytes32 conduitKey,
        uint256 salt,
        address executor,
        uint256 endAskPrice,
        uint256 auctionEndTime,
        uint8 mode,
        FeeLeg[] feeLegs
    );

    /// @notice The listing facet's cancel event, byte-identical
    ///         (`NFTPrepayListingFacet.CancelReason` encodes as uint8), emitted
    ///         here when a moved listing is torn down.
    /// @custom:event-category state-change/loan-mutation
    event PrepayListingCanceled(
        uint256 indexed loanId,
        address indexed caller,
        bytes32 indexed orderHash,
        uint8 reason
    );
    /// @dev `NFTPrepayListingFacet.CancelReason.PositionMoved`.
    uint8 private constant CANCEL_REASON_POSITION_MOVED = 4;

    /// @notice The listing facet's own event, byte-identical, when the sale's
    ///         order replaces a listing: the borrower's, or its own last one.
    /// @custom:event-category state-change/loan-mutation
    event PrepayListingUpdated(
        uint256 indexed loanId,
        address indexed lister,
        bytes32 oldOrderHash,
        bytes32 indexed newOrderHash,
        uint256 newAskPrice,
        address conduit,
        bytes32 newConduitKey,
        uint256 newSalt,
        address executor,
        uint256 newEndAskPrice,
        uint256 newAuctionEndTime,
        uint8 mode,
        FeeLeg[] feeLegs
    );

    /// @notice #3334 — the sale of a loan's NFT collateral began: the figures
    ///         its price follows from here on.
    /// @param loanId     The overdue loan.
    /// @param by         Who started it.
    /// @param payAsset   What a buyer pays in: the loan's asset.
    /// @param startPrice The price now.
    /// @param endPrice   Where it ends as the loan stands now.
    /// @param slowFrom   What the slow part of the price is a multiple of.
    /// @param saleFor    Seconds until it reaches its end.
    /// @param halvings   How often it halves in the first third.
    /// @custom:event-category state-change/loan-mutation
    event NftSaleStarted(
        uint256 indexed loanId,
        address indexed by,
        address payAsset,
        uint256 startPrice,
        uint256 endPrice,
        uint256 slowFrom,
        uint32 saleFor,
        uint8 halvings
    );

    /// @notice #3334 — the sale runs, but no marketplace order could be made
    ///         for it in the same call. The NFT can be bought at the Diamond.
    /// @param reason The first four bytes of the refusal.
    /// @custom:event-category informational/liquidation
    event NftSaleOrderNotPosted(uint256 indexed loanId, bytes4 reason);

    // ─── Entries ────────────────────────────────────────────────────────

    /// @notice Start the sale of an overdue loan's NFT collateral, or bring
    ///         its marketplace order up to date. Open to anyone who is not
    ///         flagged; it pays nothing.
    /// @dev    Refuses `NftSaleOrderCurrent` when there is nothing to do.
    /// @param  loanId The loan, in its grace period.
    function autoListAtFloorOnGrace(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibNftSale.requireMayRun(s, loanId, loan);
        if (LibNftSale.stands(s, loanId, loan)) {
            _post(s, loanId, loan, msg.sender);
            return;
        }
        LibVaipakam.NftSale storage sale = LibNftSale.start(s, loanId, loan);
        emit NftSaleStarted(
            loanId,
            msg.sender,
            loan.principalAsset,
            LibNftSale.priceNow(s, loanId),
            LibNftSale.endPriceNow(s, loanId),
            sale.slowFrom,
            sale.saleFor,
            sale.halvings
        );
        // An attempt, so nothing about the marketplace, its settings or the
        // borrower position's other routes can stop the sale itself.
        (bool ok, bytes memory ret) =
            address(this).call(abi.encodeCall(this.postNftSaleOrder, (loanId, msg.sender)));
        // A refusal's selector is its first four bytes; none reads as zero.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (!ok) emit NftSaleOrderNotPosted(loanId, bytes4(ret));
    }

    /// @notice The order half of {autoListAtFloorOnGrace}, as a call of its own
    ///         so the start can go on without it. Diamond only.
    /// @param  loanId The loan, whose sale has started.
    /// @param  by     Who called the start.
    function postNftSaleOrder(uint256 loanId, address by) external {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _post(s, loanId, s.loans[loanId], by);
    }

    // ─── The order ──────────────────────────────────────────────────────

    /// @dev What one order is made of.
    struct Draft {
        IListingExecutorRecorder executor;
        address conduit;
        bytes32 conduitKey;
        uint256 salt;
        uint256 ask;
        uint256 endAsk;
        /// @dev 0 for one fixed price.
        uint256 auctionEnd;
        uint8 mode;
        FeeLeg[] fees;
    }

    /// @dev Replace whatever is listed, where it has to give way, by the
    ///      sale's own order for the current piece of the price.
    function _post(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan, address by)
        private
    {
        Draft memory d;
        _resolveMarket(s, d);
        _cancelMovedListing(s, loanId, loan, by);

        uint256 price = LibNftSale.priceNow(s, loanId);
        uint256 endPrice = LibNftSale.endPriceNow(s, loanId);
        uint256 floor = LibCollateralSettlement.liveFloor(loanId, block.timestamp);
        uint256 oldNet;
        bytes32 oldHash = s.prepayListingOrderHash[loanId];
        if (oldHash != bytes32(0)) {
            bool replace;
            (replace, d.fees, oldNet) = _givesWay(s, loanId, oldHash, price, endPrice, floor);
            if (!replace) revert NftSaleOrderCurrent(loanId);
            // The recipients of its fee legs were the holder's choice. A holder
            // who may not sell chooses nobody who is paid from this sale.
            if (_holderCannotSell(loan)) d.fees = new FeeLeg[](0);
            LibPrepayCleanup.clearLoanListing(loan, loanId);
        }
        _endOfferListing(s, loanId, loan, price, floor);

        // The lot moves to the current holder's vault first, where it can. It
        // stays where it is when that vault cannot take it: the sale goes on
        // from there.
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.consolidateSideOrStay, (loanId, /* isLenderSide */ false)), bytes4(0)
        );

        _priceDraft(s, loanId, d, price, endPrice, oldNet);
        bytes32 orderHash = _record(s, loanId, loan, d, endPrice, by);
        if (oldHash == bytes32(0)) {
            emit PrepayListingPosted(
                loanId, by, orderHash, d.ask, d.conduit, d.conduitKey, d.salt, address(d.executor),
                d.endAsk, d.auctionEnd, d.mode, d.fees
            );
        } else {
            emit PrepayListingUpdated(
                loanId, by, oldHash, orderHash, d.ask, d.conduit, d.conduitKey, d.salt, address(d.executor),
                d.endAsk, d.auctionEnd, d.mode, d.fees
            );
        }
    }

    /// @dev The marketplace settings of today: the executor and the conduit an
    ///      administrator configured for orders nobody signed.
    function _resolveMarket(LibVaipakam.Storage storage s, Draft memory d) private view {
        if (!s.cfgPrepayListingEnabled) revert PrepayListingDisabled();
        if (s.collateralListingExecutor == address(0)) revert ExecutorNotSet();
        d.executor = IListingExecutorRecorder(s.collateralListingExecutor);
        d.conduitKey = s.cfgPrepayListingAutoListConduitKey;
        if (d.conduitKey == bytes32(0)) revert AutoListConduitNotConfigured();
        d.conduit = LibPrepayOrder.resolveConduit(d.executor.seaport(), d.conduitKey);
        if (!d.executor.approvedConduits(d.conduit)) revert AutoListConduitNotConfigured();
    }

    /// @dev A listing of a borrower position that has changed hands since
    ///      belongs to nobody's plan any more and cannot fill.
    function _cancelMovedListing(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address by
    ) private {
        if (s.prepayListingOrderHash[loanId] == bytes32(0)) return;
        if (!LibPositionNFT.routeIsDead(loan.borrowerTokenId, LibPositionNFT.RouteReason.PrepayCollateralListing)) return;
        bytes32 orderHash = LibPrepayCleanup.clearLoanListing(loan, loanId);
        emit PrepayListingCanceled(loanId, by, orderHash, CANCEL_REASON_POSITION_MOVED);
    }

    /// @dev Whether the loan's recorded listing gives way to a new order, with
    ///      its fee legs and what it asked net of them when it was posted.
    ///      Always when it has ended, cannot pay what a repayment owes, was
    ///      made for another executor, or can be filled by nobody. The sale's own order also when it asks
    ///      less than the price now or the price ends lower since; the
    ///      borrower side's listing when the price has come down to it.
    function _givesWay(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        bytes32 orderHash,
        uint256 price,
        uint256 endPrice,
        uint256 floor
    ) private view returns (bool replace, FeeLeg[] memory fees, uint256 netAtStart) {
        IListingExecutorRecorder executor = IListingExecutorRecorder(s.prepayListingExecutor[loanId]);
        fees = executor.orderFeeLegs(orderHash);
        (uint8 mode, uint256 ask, uint256 endAsk, uint256 startTime, uint256 auctionEnd) =
            executor.orderContextRead(orderHash);
        (uint256 feeStart, uint256 feeEnd) = _feeSums(fees);
        netAtStart = Math.saturatingSub(ask, feeStart);
        if (address(executor) != s.collateralListingExecutor) return (true, fees, netAtStart);
        if (mode == PREPAY_MODE_DUTCH && block.timestamp >= auctionEnd) return (true, fees, netAtStart);
        uint256 net = LibAutoList.proceedsAt(
            netAtStart, Math.saturatingSub(endAsk, feeEnd), startTime, auctionEnd, block.timestamp
        );
        if (net < floor) return (true, fees, netAtStart);
        LibVaipakam.NftSale storage sale = s.nftSales[loanId];
        bool own = orderHash == sale.orderHash;
        if (_cannotFill(s.loans[loanId], fees, own)) return (true, fees, netAtStart);
        replace = own ? net < price || endPrice < sale.endPrice : price <= net;
    }

    /// @dev Whether every fill of a listing is refused today for who is behind
    ///      it: a fee recipient who is flagged, or, for the borrower side's own
    ///      listing, a holder who is flagged, locked or waiting, or a recipient
    ///      the holder's protection no longer allows. Such a listing asks
    ///      nothing of a buyer, so it holds up no sale. The sale's own order
    ///      fills whoever the holder is; it gives way too while it still pays
    ///      recipients that such a holder chose.
    function _cannotFill(LibVaipakam.Loan storage loan, FeeLeg[] memory fees, bool own) private view returns (bool) {
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        if ((!own || fees.length != 0) && _holderCannotSell(loan)) return true;
        for (uint256 i; i < fees.length; ++i) {
            if (LibVaipakam.isRecipientBarred(fees[i].recipient)) return true;
            if (!own && !_legAllowed(holder, fees[i].recipient)) return true;
        }
        return false;
    }

    /// @dev Whether the borrower side's holder is flagged, locked or waiting: a
    ///      listing of their own cannot fill.
    function _holderCannotSell(LibVaipakam.Loan storage loan) private view returns (bool) {
        address holder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        if (LibVaipakam.isRecipientBarred(holder) || !_legAllowed(holder, holder)) return true;
        (uint8 code,) = LibHolderStepGuard.blockerViaHost(loan.id, loan.borrower);
        return code != LibHolderStepGuard.OPEN;
    }

    /// @dev The rule the listing contract asks at every fill.
    function _legAllowed(address seller, address recipient) private view returns (bool) {
        return ProtectedAccountFacet(address(this)).isListingLegAllowed(seller, recipient);
    }

    /// @dev End the listing posted on the loan's offer by the same test, and
    ///      refuse while it still asks less than the price: the two never sell
    ///      side by side.
    function _endOfferListing(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 price,
        uint256 floor
    ) private {
        uint96 offerId = uint96(loan.offerId);
        bytes32 orderHash = s.offerPrepayListingOrderHash[offerId];
        if (orderHash == bytes32(0)) return;
        if (LibOfferListing.isLive(offerId)) {
            IListingExecutorRecorder executor = IListingExecutorRecorder(s.offerPrepayListingExecutor[offerId]);
            (uint256 ask, uint256 endTime) = executor.offerAskRead(orderHash);
            FeeLeg[] memory fees = executor.offerFeeLegs(orderHash);
            (uint256 feeSum,) = _feeSums(fees);
            uint256 net = Math.saturatingSub(ask, feeSum);
            if (
                block.timestamp < endTime && net >= floor && net < price
                    && !_cannotFill(loan, fees, /* own */ false)
            ) revert NftSaleOrderCurrent(loanId);
        }
        LibPrepayCleanup.clearOfferListing(offerId);
    }

    /// @dev Set the draft's asks: from the price now, evenly to the price where
    ///      the current piece ends, each raised by the kept fee recipients'
    ///      share. One fixed price once the fall is over.
    function _priceDraft(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        Draft memory d,
        uint256 price,
        uint256 endPrice,
        uint256 oldNet
    ) private view {
        LibVaipakam.NftSale storage sale = s.nftSales[loanId];
        uint256 ran = LibLastSale.ranSince(sale.startedAt);
        uint256 stop = LibNftSale.pieceEnd(sale, ran);
        uint256 last = price;
        if (stop != 0) {
            d.mode = PREPAY_MODE_DUTCH;
            d.auctionEnd = block.timestamp + stop - ran;
            last = LibNftSale.priceAt(sale, endPrice, stop);
        } else {
            d.mode = PREPAY_MODE_FIXED_PRICE;
        }
        d.fees = _scaledFees(LibPositionNFT.ownerOf(s.loans[loanId].borrowerTokenId), d.fees, oldNet, price, last);
        (uint256 feeStart, uint256 feeEnd) = _feeSums(d.fees);
        d.ask = price + feeStart;
        d.endAsk = last + feeEnd;
    }

    /// @dev The fee legs of the listing an order replaces, at the same share
    ///      of the new amounts, rounded up. A recipient flagged since is left
    ///      out: its leg would stop every fill. So is one the holder's
    ///      protection no longer allows: the holder took it back.
    function _scaledFees(address holder, FeeLeg[] memory old, uint256 oldNet, uint256 price, uint256 last)
        private
        view
        returns (FeeLeg[] memory fees)
    {
        fees = new FeeLeg[](old.length);
        uint256 n;
        for (uint256 i; i < old.length; ++i) {
            if (oldNet == 0 || LibVaipakam.isRecipientBarred(old[i].recipient)) continue;
            if (!_legAllowed(holder, old[i].recipient)) continue;
            fees[n++] = FeeLeg({
                recipient: old[i].recipient,
                startAmount: SafeCast.toUint96(Math.mulDiv(price, old[i].startAmount, oldNet, Math.Rounding.Ceil)),
                endAmount: SafeCast.toUint96(Math.mulDiv(last, old[i].startAmount, oldNet, Math.Rounding.Ceil))
            });
        }
        // safe: only shortens the array this function allocated.
        assembly ("memory-safe") {
            mstore(fees, n)
        }
    }

    function _feeSums(FeeLeg[] memory fees) private pure returns (uint256 start, uint256 end) {
        for (uint256 i; i < fees.length; ++i) {
            start += fees[i].startAmount;
            end += fees[i].endAmount;
        }
    }

    /// @dev Register the draft on the lister's vault, record it as the loan's
    ///      listing and as the sale's own order, and open its route. The hash
    ///      is written before anything reads it: the outflow policy lets the
    ///      lot of this order pass where a holder's own step would wait.
    function _record(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        Draft memory d,
        uint256 endPrice,
        address by
    ) private returns (bytes32 orderHash) {
        d.salt = uint256(keccak256(abi.encode(loanId, block.timestamp, by, s.prepayListingAutoListNonce[loanId]++)));
        orderHash = _register(loanId, d);
        s.prepayListingOrderHash[loanId] = orderHash;
        s.prepayListingExecutor[loanId] = address(d.executor);
        s.nftSales[loanId].orderHash = orderHash;
        s.nftSales[loanId].endPrice = endPrice;
        d.executor.recordOrder(
            orderHash, loanId, d.conduit, d.conduitKey, d.salt, block.timestamp,
            d.ask, d.endAsk, d.auctionEnd, d.mode, d.fees
        );
        LibPrepayListingWiring.wire(s, loan, d.conduit, /* holderAuthenticated */ false);
    }

    function _register(uint256 loanId, Draft memory d) private returns (bytes32) {
        IVaipakamPrepayContext.PrepayContext memory pctx =
            IVaipakamPrepayContext(address(this)).getPrepayContext(loanId, block.timestamp);
        LibPrepayOrder.Lister memory lister = LibPrepayOrder.loanLister(loanId);
        address seaport = d.executor.seaport();
        if (d.mode == PREPAY_MODE_FIXED_PRICE) {
            return LibPrepayOrder.buildAndHashMem(
                pctx, lister, address(d.executor), seaport, d.ask, d.salt, d.conduitKey, d.fees
            );
        }
        return LibPrepayOrder.buildAndHashDutchMem(
            pctx, lister, address(d.executor), seaport, d.ask, d.endAsk, d.auctionEnd, d.salt, d.conduitKey, d.fees
        );
    }
}
