// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibAutoList} from "./LibAutoList.sol";
import {LibCollateralSettlement} from "./LibCollateralSettlement.sol";
import {LibLastSale} from "./LibLastSale.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibNftSale
 * @author Vaipakam Developer Team
 * @notice The one rule of the sale of an overdue loan's NFT collateral during
 *         the grace period (#3334): when it may run, which record stands, and
 *         what the NFT costs now. The start, the marketplace order, a bid
 *         handed in, the direct purchase and the reads all ask here, so no two
 *         of them can hold a different price.
 *
 *         The platform puts no value on an NFT. The sale starts far above
 *         what the loan owes and falls by itself, in the shape of the last
 *         sale of a loan without a price ({LibLastSale.priceOf}): ten halvings
 *         in the first third of the time, then slower, down to what a
 *         repayment owes now plus the listing buffer. It gets there a margin
 *         before the grace period ends and stays there until the end.
 */
library LibNftSale {
    /// @notice The sale is switched off on this network.
    error NftSaleOff();
    /// @notice No sale of this loan's NFT runs yet: start it first.
    error NftSaleNotStarted(uint256 loanId);
    /// @notice The payment is below what the NFT costs now.
    error NftSaleBelowPrice(uint256 loanId, uint256 offered, uint256 price);
    error GraceNotStarted(uint256 loanId, uint256 nowTime, uint256 loanEnd);
    error GraceExpired(uint256 loanId, uint256 nowTime, uint256 gracePeriodEnd);
    error PrepayLoanNotActive(uint256 loanId, LibVaipakam.LoanStatus actualStatus);
    error PrepayListingNotAllowed(uint256 loanId);
    error UnsupportedCollateralForV1(LibVaipakam.AssetType collateralAssetType);
    error UnsupportedPrincipalForV1(LibVaipakam.AssetType principalAssetType);
    error PrepayListingBufferNotConfigured();
    error AutoListBorrowerOptedOut(uint256 loanId);
    /// @notice #3410 — the network is down or inside its recovery window: the
    ///         sale waits it out, as a time-based default does.
    error SequencerUnhealthy();

    /// @dev Halvings in the first third, as many as {LibLastSale} allows for
    ///      its length: the start is about a thousand times where the slow
    ///      part begins, so a rare NFT does not sell in the first minutes for
    ///      the price of a common one.
    uint256 internal constant HALVINGS = 10;
    /// @dev Used while the configured margin is unset.
    uint256 private constant DEFAULT_MARGIN = 1 hours;

    /// @notice Refuse unless the sale of loan `loanId`'s NFT may run now.
    /// @dev    Asks about the loan and the platform only, never about who holds
    ///         the borrower side: a flagged or locked holder does not stop a
    ///         sale anyone may start.
    function requireMayRun(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        internal
        view
    {
        if (!s.cfgNftSaleEnabled) revert NftSaleOff();
        if (loan.status != LibVaipakam.LoanStatus.Active) revert PrepayLoanNotActive(loanId, loan.status);
        if (!loan.allowsPrepayListing) revert PrepayListingNotAllowed(loanId);
        LibVaipakam.AssetType kind = LibLoanCollateral.assetType(loan);
        if (kind != LibVaipakam.AssetType.ERC721 && kind != LibVaipakam.AssetType.ERC1155) {
            revert UnsupportedCollateralForV1(kind);
        }
        if (loan.assetType != LibVaipakam.AssetType.ERC20) revert UnsupportedPrincipalForV1(loan.assetType);
        if (s.cfgPrepayListingBufferBps == 0) revert PrepayListingBufferNotConfigured();
        if (s.prepayListingAutoListOptedOut[loanId]) revert AutoListBorrowerOptedOut(loanId);
        uint256 due = LibLoanClock.maturity(loan);
        if (block.timestamp < due) revert GraceNotStarted(loanId, block.timestamp, due);
        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (block.timestamp >= graceEnd) revert GraceExpired(loanId, block.timestamp, graceEnd);
        if (LibLoanClock.inOutageWindow()) revert SequencerUnhealthy();
    }

    /// @notice {requireMayRun}, and that the sale has started. Returns what
    ///         the NFT costs now.
    function requireRuns(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        internal
        view
        returns (uint256 price)
    {
        requireMayRun(s, loanId, loan);
        if (!stands(s, loanId, loan)) revert NftSaleNotStarted(loanId);
        return priceNow(s, loanId);
    }

    /// @notice Whether a sale started for the loan's term as it runs now.
    function stands(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool)
    {
        LibVaipakam.NftSale storage sale = s.nftSales[loanId];
        return sale.startedAt != 0 && sale.loanStart == loan.startTime;
    }

    /// @notice Whether the loan's recorded listing is this sale's own order,
    ///         posted by anyone: a forced close, which neither the borrower
    ///         side's flag nor its lock stops. False for a listing the
    ///         borrower side posted.
    function isForcedOrder(uint256 loanId) internal view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 orderHash = s.prepayListingOrderHash[loanId];
        return orderHash != bytes32(0) && orderHash == s.nftSales[loanId].orderHash;
    }

    /// @notice Record the start of the sale now.
    function start(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        internal
        returns (LibVaipakam.NftSale storage sale)
    {
        uint256 due = LibLoanClock.maturity(loan);
        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        uint256 margin = s.cfgPrepayListingDutchGraceMarginSec;
        if (margin == 0) margin = DEFAULT_MARGIN;
        uint256 grace = graceEnd - due;
        if (grace <= margin) margin = grace / 2;
        uint256 length = Math.saturatingSub(graceEnd - margin, block.timestamp);
        uint256 owed = LibCollateralSettlement.liveFloor(loanId, block.timestamp);
        sale = s.nftSales[loanId];
        delete s.nftSales[loanId];
        (sale.slowFrom, sale.halvings) =
            LibLastSale.shapeOf(HALVINGS, length, LibLastSale.baseOf(loan, owed), owed);
        sale.startedAt = uint64(block.timestamp);
        // safe: a grace period is at most weeks.
        // forge-lint: disable-next-line(unsafe-typecast)
        sale.saleFor = uint32(length);
        sale.loanStart = uint64(loan.startTime);
    }

    /// @notice What the NFT costs now, wherever it is bought.
    function priceNow(LibVaipakam.Storage storage s, uint256 loanId) internal view returns (uint256) {
        LibVaipakam.NftSale storage sale = s.nftSales[loanId];
        return priceAt(sale, endPriceNow(s, loanId), LibLastSale.ranSince(sale.startedAt));
    }

    /// @notice Where the price ends as the loan stands now: what a repayment
    ///         owes, plus the listing buffer.
    function endPriceNow(LibVaipakam.Storage storage s, uint256 loanId) internal view returns (uint256) {
        return LibAutoList.askAtFloor(
            LibCollateralSettlement.liveFloor(loanId, block.timestamp), s.cfgPrepayListingBufferBps
        );
    }

    /// @notice The price once the sale has run for `ran` seconds.
    function priceAt(LibVaipakam.NftSale storage sale, uint256 endPrice, uint256 ran)
        internal
        view
        returns (uint256)
    {
        return LibLastSale.priceOf(sale.saleFor, sale.slowFrom, sale.halvings, endPrice, ran);
    }

    /// @notice Where the straight piece of the price that holds second `ran`
    ///         ends, in seconds of the sale: the next halving, the end of the
    ///         third, or the end of the fall. 0 once the price has arrived: it
    ///         stays there. Always later than `ran` otherwise.
    /// @dev    The price is straight inside a piece and bends upwards between
    ///         them, so an order that falls evenly from here to there is never
    ///         below it.
    function pieceEnd(LibVaipakam.NftSale storage sale, uint256 ran) internal view returns (uint256) {
        uint256 length = sale.saleFor;
        if (ran >= length) return 0;
        uint256 third = length / 3;
        if (ran < third) {
            uint256 n = sale.halvings;
            if (n == 0) return third;
            uint256 left = Math.ceilDiv(n * (third - ran), third) - 1;
            return third - (third * left) / n;
        }
        return ran < 2 * third ? 2 * third : length;
    }
}
