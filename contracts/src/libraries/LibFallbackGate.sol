// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibPausable} from "./LibPausable.sol";
import {LibFacet} from "./LibFacet.sol";
import {DefaultedFacet} from "../facets/DefaultedFacet.sol";

/**
 * @title LibFallbackGate
 * @notice #3538 — the one rule for when a terminal forced sale whose listed
 *         swap routes all failed may move the loan into the in-kind fallback.
 *
 *         The HF liquidation and the time-based default are permissionless,
 *         and the caller writes the swap try-list. #1005 refuses a list with
 *         no enabled route, but one enabled route with deliberately broken
 *         data still counts as a real attempt, so one transaction could move
 *         a loan with a healthy market into in-kind custody. The rule here
 *         makes that take TIME instead of one transaction: a failed sale
 *         opens the fallback only when an earlier failed sale of the same
 *         loan, from any caller, is at least {MIN_SPAN} old, counting only
 *         time in which a sale could be sent: a pause and a sequencer outage
 *         with its recovery window stop the count. Until then the
 *         failed sale is undone and only recorded, and anyone with a working
 *         route can sell in between.
 *
 *         A record belongs to one fall in health. It ends when a step brings
 *         the loan back ({endIfRecovered}): more collateral, which includes
 *         the top-up that takes a loan out of the fallback, a swap of the
 *         collateral for another asset, or a partial liquidation. It ends only when the health factor then reads 1 or
 *         more and the loan is not past its grace period, because an overdue
 *         loan is closed out whatever its health. A price that cannot be read
 *         ends nothing, and neither does a repayment, a periodic interest sale
 *         or an internal match. A record also goes stale {STALE_AFTER} after its last
 *         failure. Both counts leave out paused time and the time of a
 *         sequencer outage with its recovery window, since no sale can run
 *         then.
 *
 *         The record is written by the two hosts of a terminal sale:
 *         `ForcedSaleFacet.sellToNeed` for a single-asset loan and
 *         `BasketLiquidationFacet` for a basket loan. It is ended in one
 *         place, `DefaultedFacet.endFailedSaleRecord`, which the writer
 *         of a loan's collateral (`LibLoanCollateral`), the collateral swap and
 *         the two hosts of a partial liquidation ask through this library.
 */
library LibFallbackGate {
    /// @notice The least time between the first failed sale and the one that
    ///         may open the fallback, counted as {_elapsedOut} says.
    uint256 internal constant MIN_SPAN = 10 minutes;

    /// @notice A record whose latest failure is older than this, counted as
    ///         {_elapsedOut} says, is ignored, and the next failure starts a
    ///         new one.
    uint256 internal constant STALE_AFTER = 6 hours;

    /// @notice The loan's record as the rule reads it now: a stale record
    ///         reads as empty.
    function current(uint256 loanId) internal view returns (LibVaipakam.FallbackGate memory g) {
        g = LibVaipakam.storageSlot().fallbackGate[loanId];
        if (_stale(g.lastFailAt)) g = LibVaipakam.FallbackGate(0, 0, 0);
    }

    /// @dev Whether a record whose last failure was at `lastFailAt` is too old
    ///      to count. An empty record (0) is always too old.
    function _stale(uint256 lastFailAt) private view returns (bool) {
        if (lastFailAt == 0) return true;
        uint256 end = lastFailAt + STALE_AFTER;
        return block.timestamp > end && block.timestamp > end + _elapsedOut(lastFailAt);
    }

    /// @dev The time since `from` in which no sale could run: the protocol
    ///      was paused, or the sequencer was down or in its recovery window.
    ///      Neither count of this rule includes it. Time that was both is
    ///      left out twice, which only makes both counts longer.
    function _elapsedOut(uint256 from) private view returns (uint256) {
        return LibPausable.pausedSecondsBetween(from, block.timestamp)
            + LibLoanClock.outageBetween(from, block.timestamp);
    }

    /// @notice The earliest time a failed sale may open the fallback when the
    ///         record's first failure was at `firstFailAt`: {MIN_SPAN} after
    ///         it, plus the time since then in which no sale could run.
    function openTime(uint256 firstFailAt) internal view returns (uint256) {
        return firstFailAt + MIN_SPAN + _elapsedOut(firstFailAt);
    }

    /// @notice Whether a sale failing NOW may open the fallback: the loan has
    ///         a current record and its opening time has come.
    function opensNow(uint256 loanId) internal view returns (bool) {
        // Read field by field, not through {current}: the sale hosts inline
        // this and sit close to EIP-170.
        LibVaipakam.FallbackGate storage g = LibVaipakam.storageSlot().fallbackGate[loanId];
        uint256 first = g.firstFailAt;
        if (g.fails == 0 || block.timestamp < first + MIN_SPAN) return false;
        return !_stale(g.lastFailAt) && block.timestamp >= openTime(first);
    }

    /// @notice The earliest time a failed sale may open the fallback, given
    ///         the current record: 0 when there is no record yet (the first
    ///         failure starts the span), else {openTime} of the first failure.
    function opensAt(uint256 loanId) internal view returns (uint256) {
        LibVaipakam.FallbackGate memory g = current(loanId);
        return g.fails == 0 ? 0 : openTime(g.firstFailAt);
    }

    /// @notice Records a failed sale now. Returns the record as written.
    function recordFailure(uint256 loanId) internal returns (LibVaipakam.FallbackGate memory g) {
        g = current(loanId);
        uint40 nowTs = uint40(block.timestamp);
        if (g.fails == 0) g.firstFailAt = nowTs;
        g.lastFailAt = nowTs;
        unchecked {
            g.fails += 1;
        }
        LibVaipakam.storageSlot().fallbackGate[loanId] = g;
    }

    /// @notice Ends the loan's record when the loan is well again, after a
    ///         step that raised its collateral or lowered its debt. Costs one
    ///         storage read when the loan has no record, which is nearly
    ///         always; otherwise the one host decides
    ///         (`DefaultedFacet.endFailedSaleRecord`).
    function endIfRecovered(uint256 loanId) internal {
        if (LibVaipakam.storageSlot().fallbackGate[loanId].fails == 0) return;
        LibFacet.crossFacetCall(abi.encodeCall(DefaultedFacet.endFailedSaleRecord, (loanId)), bytes4(0));
    }

    /// @notice Removes the loan's record. Only `DefaultedFacet` calls
    ///         this, once it has read that the loan is well again.
    function clear(uint256 loanId) internal {
        delete LibVaipakam.storageSlot().fallbackGate[loanId];
    }
}
