// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

import {IPriceSilence} from "./IPriceSilence.sol";

/**
 * @title  ILastSaleTypes
 * @author Vaipakam Developer Team
 * @notice What the two facets of the last resort (#3640) share: the figures it
 *         is told in and its refusals. `LastSaleViewFacet` answers every question
 *         about it, once ({ILastSale}); `LastSaleFacet` starts the sale, sells
 *         and records its end.
 */
interface ILastSaleTypes {
    /// @notice Where a loan stands on the way to its last resort.
    /// @dev None: no source of either asset is recorded as silent. Waiting:
    ///      one is, and the record's wait, its confirmation or the loan's
    ///      grace is not over, or something else refuses the start. Open: the
    ///      last sale can start. OnSale: it runs. InKind: nobody bought; the
    ///      default hands the collateral over.
    enum LastSalePhase {
        None,
        Waiting,
        Open,
        OnSale,
        InKind
    }

    /// @notice Whether and why a loan can be repaid now, in full or, where it
    ///         allows that, in part.
    /// @dev    None: the loan has ended or never was. BeforeGraceEnd: it is
    ///         inside its term or its grace period. WaitsForPrice: its grace
    ///         is over, and it stays open to every repayment because it waits
    ///         for a price or its last resort may run; this can end in any
    ///         block. FullOnly: its grace is over and it can default at any
    ///         moment; until that or another close lands, a full repayment
    ///         still ends it. Fallback: a full repayment still ends its
    ///         fallback. Closed: a rental past its grace, which only its
    ///         default ends.
    enum RepaymentWindow {
        None,
        BeforeGraceEnd,
        WaitsForPrice,
        FullOnly,
        Fallback,
        Closed
    }

    /// @notice What {lastSale} reports.
    struct LastSaleView {
        LastSalePhase phase;
        /// @dev The asset whose source is silent, and that source.
        address silentAsset;
        address source;
        /// @dev The guard's record: made, confirmed (0 until then), seconds
        ///      counted and the seconds it must stand for.
        uint64 recordedAt;
        uint64 confirmedAt;
        uint64 countedFor;
        uint32 waitFor;
        /// @dev The sale's start (0 before it), its length, and how often
        ///      the price halves in its first third.
        uint64 startedAt;
        uint32 saleFor;
        uint8 halvings;
        /// @dev When the sale ends if nothing stands still from now on; 0
        ///      unless it runs.
        uint64 endsAt;
        /// @dev What is for sale, and what is paid for it.
        address[] lotAssets;
        uint256[] lots;
        address payAsset;
        /// @dev Everything the loan owes now; what the slow part of
        ///      the price is a multiple of: it comes down to four times that
        ///      after the first third and to twice that after the second
        ///      (before the sale, `halvings` and this are what a start now
        ///      would set); and the price of the whole lot now (0 unless the
        ///      sale runs).
        uint256 owed;
        uint256 slowFrom;
        uint256 priceNow;
        /// @dev Why a purchase would be refused now, or before the sale why
        ///      its start would: the exact error. Empty when neither would.
        bytes refusal;
    }

    /// @notice What the start of a loan's last sale now would set.
    struct LastSaleStart {
        /// @dev Why the start would be refused: the exact error, or empty.
        bytes refusal;
        /// @dev The asset it would start on, and the guard's record of it.
        address asset;
        IPriceSilence.SilenceRecord rec;
        /// @dev Everything the loan owes now, and the price's shape
        ///      ({LibLastSale.shapeOf}).
        uint256 owed;
        uint256 slowFrom;
        uint8 halvings;
    }

    /// @dev The loan isn't past its grace period yet.
    error NotDefaultedYet();
    /// @dev The network's sequencer is down or in its recovery window.
    error SequencerUnhealthy();
    /// @notice The last resort is only for a loan of ERC-20s that opened with
    ///         a price for each.
    error LastResortUnpricedLoan(uint256 loanId);
    /// @notice No price source of the loan's assets has ended.
    error LastResortNotOpen(uint256 loanId);
    /// @notice The assets of the loan's basket that have a price cover what
    ///         it owes, so its ordinary default runs and there is no last
    ///         sale.
    error LastSaleNotNeeded(uint256 loanId);
    /// @notice The loan's last sale runs until `endsAt`, later if a pause or
    ///         an outage stands in between.
    error LastSaleRunning(uint256 loanId, uint256 endsAt);
    /// @notice The loan's last sale has not started.
    error LastSaleNotStarted(uint256 loanId);
    /// @notice The loan's last sale is over.
    error LastSaleOver(uint256 loanId);
    /// @notice The price now is above the most the buyer said to pay.
    error LastSalePriceAbove(uint256 price, uint256 mostToPay);
    /// @notice The buyer would receive less of `asset` than the least they
    ///         stated.
    error LastSaleReceivesBelow(address asset, uint256 received, uint256 leastToReceive);
    /// @notice The buyer states one least amount for each asset of the lot.
    error LastSaleLeastCount(uint256 stated, uint256 assets);
}

/// @title  ILastSale
/// @notice The questions about a loan's last resort, answered by
///         `LastSaleViewFacet`.
interface ILastSale is ILastSaleTypes {
    /// @notice Where loan `loanId` stands on the way to its last resort.
    function lastSale(uint256 loanId) external view returns (LastSaleView memory v);

    /// @notice What a start of the last sale of `loanId` now would set, and
    ///         why it would be refused, if it would.
    function lastSaleStart(uint256 loanId) external view returns (LastSaleStart memory start);

    /// @notice What the collateral of loan `loanId` costs in its last sale
    ///         now, and what the loan owes. Reverts with the refusal a
    ///         purchase would meet.
    function lastSalePrice(uint256 loanId) external view returns (uint256 price, uint256 owed);

    /// @notice Whether the default of loan `loanId` closes it without a price
    ///         now, because its last sale is over, unsold.
    function lastResortInKind(uint256 loanId) external view returns (bool);

    /// @notice The guard's record the last resort of loan `loanId` rests on,
    ///         and the asset it is of; `rec.ended` says whether the last
    ///         resort may run.
    function lastResortRecord(uint256 loanId)
        external
        view
        returns (address asset, IPriceSilence.SilenceRecord memory rec);

    /// @notice Whether loan `loanId` closes out without a price of `asset`,
    ///         one of its assets, now.
    function closesWithoutPrice(uint256 loanId, address asset) external view returns (bool);

    /// @notice Whether loan `loanId`, open and priced at opening, waits: an
    ///         asset of it has no price a close-out may use, or its last
    ///         resort may run.
    function waitsForPrice(uint256 loanId) external view returns (bool);

    /// @notice Whether and why loan `loanId` can be repaid now, by its status
    ///         and its dates.
    function repaymentWindow(uint256 loanId) external view returns (RepaymentWindow);

    /// @notice Reverts, with the read's own refusal, unless every asset of
    ///         loan `loanId` has a price a close-out may use.
    function requireCloseOutPrices(uint256 loanId) external view;
}
