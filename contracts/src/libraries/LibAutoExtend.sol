// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibEntitlement} from "./LibEntitlement.sol";

/**
 * @title LibAutoExtend — the one statement of the auto-extension window (#2738).
 * @author Vaipakam Developer Team
 * @notice When an in-place extension of a loan may run: from
 *         {WINDOW} before the loan's effective maturity (never inside the
 *         first day after its start, so accrual always lands before the start
 *         is reset) to its grace end. Maturity and grace end come from
 *         {LibLoanClock}, so a pause moves the window with the loan. And what
 *         an extension charges at a moment ({chargeAt}).
 * @dev    Read by `AutoLifecycleFacet` (the executor and its window view) and
 *         by `StandingInstructionPlanFacet` (the renewal fence picks the
 *         borrowing's earliest-due loan inside its window), so the two can
 *         never disagree about which loans are in it.
 */
library LibAutoExtend {
    /// @notice How long before the effective maturity the window opens.
    uint256 internal constant WINDOW = 3 days;

    /// @notice The window for `loan`: the earliest and latest timestamps an
    ///         extension accepts.
    function bounds(LibVaipakam.Loan storage loan) internal view returns (uint256 opensAt, uint256 closesAt) {
        uint256 m = LibLoanClock.maturity(loan);
        opensAt = m > WINDOW ? m - WINDOW : 0;
        uint256 firstDayEnd = uint256(loan.startTime) + LibVaipakam.ONE_DAY;
        if (opensAt < firstDayEnd) opensAt = firstDayEnd;
        closesAt = LibLoanClock.graceEnd(loan);
    }

    /// @dev The one statement of what an extension charges at `at` (#2814):
    ///      the interest the loan owes the lender side for the window being
    ///      closed, and the late fee. Read by the executor at `block.timestamp`
    ///      and by `AutoLifecycleSettingsFacet.getExtendFunding`.
    ///
    ///      Codex round-1 P1 — honor `loan.useFullTermInterest`: when the loan
    ///      was contracted with the full-term coupon, that is what the lender
    ///      is owed even at mid-loan settlement. Otherwise (the common
    ///      pro-rata case) Codex round-2 P2 needs SECONDS-based accrual rather
    ///      than days-flooring: extension at `startTime + 1d + 23h` pays the
    ///      full 1d23h, so a borrower-controlled keeper cannot extend just
    ///      before each daily boundary and erase ~23h of accrual every cycle.
    ///      #641 — interest reads the dedicated accrual clock (remaining term /
    ///      accrual origin), not the immutable term tuple, so a previously
    ///      partial-repaid or liquidated loan extends on its true remaining
    ///      accrual. Codex round-2 P1 — past the end time an extension is a
    ///      late rescue and owes the same late fee `RepayFacet` charges, so it
    ///      is no way to escape both the fee and the default path.
    function chargeAt(uint256 loanId, LibVaipakam.Loan storage loan, uint256 at)
        internal
        view
        returns (uint256 accruedInterest, uint256 lateFee)
    {
        // #3169 — the one settlement rule: per-second elapsed, with the
        // full-term minimum when the loan carries it. It priced the full-term
        // case at the minimum alone, which past maturity (the window runs to
        // the grace end) undercharged the time actually elapsed.
        // #3779 — net of the interest already settled on the segment (a
        // periodic sale, the reserve instruction or a wallet payment), the
        // charge every other restart makes ({LibInterestLedger.restartAccrual}):
        // the gross alone charged that interest a second time.
        accruedInterest = LibEntitlement.creditSettledInterest(
            loan, LibEntitlement.settlementInterest(loan, at)
        );
        lateFee = LibVaipakam.calculateLateFeeAt(loanId, at);
    }
}
