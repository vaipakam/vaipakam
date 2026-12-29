// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibDueWindow} from "./LibDueWindow.sol";
import {LibDepositoryLedger} from "./LibDepositoryLedger.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibInitiationFee} from "./LibInitiationFee.sol";
import {LibIntentTerms} from "./LibIntentTerms.sol";
import {LibVPFIDiscount} from "./LibVPFIDiscount.sol";
import {LibReadyBalance} from "./LibReadyBalance.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title LibAutoExtend — the one statement of the auto-extension window (#2738).
 * @author Vaipakam Developer Team
 * @notice When an in-place extension of a loan may run: the continuation
 *         window of {LibDueWindow} (#4424: from the shorter of 3 days and half
 *         the term before the loan's effective maturity, to its grace end).
 *         Maturity and grace end come from {LibLoanClock}, so a pause moves
 *         the window with the loan. And what an extension charges at a
 *         moment ({chargeAt}).
 * @dev    Read by `AutoLifecycleFacet` (the executor and its window view) and
 *         by `StandingInstructionPlanFacet` (the renewal fence picks the
 *         borrowing's earliest-due loan inside its window), so the two can
 *         never disagree about which loans are in it.
 */
library LibAutoExtend {
    /// @notice The window for `loan`: the earliest and latest timestamps an
    ///         extension accepts. #4424 — the continuation window of
    ///         {LibDueWindow}; the first-day floor is gone, because the lead is
    ///         at most half the term, so no extension runs in its first half.
    function bounds(LibVaipakam.Loan storage loan) internal view returns (uint256 opensAt, uint256 closesAt) {
        return LibDueWindow.continuation(loan);
    }

    /// @dev The one statement of what an extension charges at `at` (#2814):
    ///      the interest the loan owes the lender side for the window being
    ///      closed, and the late fee. Read by the executor at `block.timestamp`
    ///      and by `AutoLifecycleSettingsFacet.getExtendFunding`.
    ///
    ///      #5079 — each day of a loan is charged once. An extension keeps the
    ///      loan open, so the closing segment pays for the time that has passed
    ///      ({grossAt}, per second and past the due date too) and the new
    ///      segment starts at the same moment. A full-term minimum belongs to
    ///      a close before the due date: it runs again from the extension to
    ///      the new due date. Net of the interest already settled on the
    ///      segment (#3779), the netting every restart of the interest clock
    ///      makes ({LibInterestLedger.restartAccrual}). Past the due date an
    ///      extension owes the late fee a repayment owes.
    function chargeAt(uint256 loanId, LibVaipakam.Loan storage loan, uint256 at)
        internal
        view
        returns (uint256 accruedInterest, uint256 lateFee)
    {
        accruedInterest = LibEntitlement.creditSettledInterest(loan, grossAt(loan, at));
        lateFee = LibVaipakam.calculateLateFeeAt(loanId, at);
    }

    /// @notice The gross interest of the segment an extension at `at` closes:
    ///         what {chargeAt} nets, and what the extension restarts the
    ///         interest clock with.
    function grossAt(LibVaipakam.Loan storage loan, uint256 at) internal view returns (uint256) {
        return LibEntitlement.elapsedInterest(loan, at);
    }

    /// @notice The latest end an extension of `loan` may give it: the earlier
    ///         of the two sides' latest dates, and of an intent's lend-until
    ///         time while the intent's owner holds the lender position
    ///         (#3618). 0 while either side states none (a zero is a cap never
    ///         set, never "no limit"). The one reading, for the rule and for
    ///         the funding view.
    function latestEnd(LibVaipakam.Loan storage loan, uint64 lenderLatest, uint64 borrowerLatest)
        internal
        view
        returns (uint256 latest)
    {
        latest = lenderLatest < borrowerLatest ? lenderLatest : borrowerLatest;
        uint64 lendUntil = LibIntentTerms.extensionBound(loan);
        if (lendUntil != 0 && lendUntil < latest) latest = lendUntil;
    }

    /// @notice The days an extension of `borrowing`'s loan at this moment
    ///         adds from now, with `latest` as {latestEnd} gives it; 0 when
    ///         not one day fits.
    function plannedDays(LibVaipakam.Borrowing storage borrowing, uint256 latest) internal view returns (uint256) {
        (uint16 baseTerm,) = termAfterContinuing(borrowing);
        return ruleTermDays(block.timestamp, baseTerm, latest);
    }

    /// @notice The initiation fee `holder` pays for a term up to `newEnd`,
    ///         after the discount (#3649), with the paid days before and
    ///         after. The one sizing, for the charge, its check and the
    ///         funding view.
    function addedFee(LibVaipakam.Loan storage loan, address holder, uint256 newEnd)
        internal
        view
        returns (uint256 fee, uint256 paidDays, uint256 newPaidDays)
    {
        uint256 gross;
        (gross, paidDays, newPaidDays) = LibInitiationFee.extensionFee(loan, newEnd);
        if (newPaidDays == paidDays || gross == 0) return (0, paidDays, newPaidDays);
        fee = LibVPFIDiscount.borrowerLifDiscounted(
            holder, gross, loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid, false
        );
    }

    /// @notice What `holder`'s vault can pay of a charge in `asset` beyond a
    ///         reserve: the free balance, within what the vault's records say
    ///         `holder` may withdraw and, for a protected account, its Ready
    ///         balance. The same limits the draw applies
    ///         (`AutoExtendChargeFacet`), so what a view states as payable is
    ///         what a charge can take.
    function payableBeyondReserve(address holder, address asset) internal view returns (uint256 amount) {
        address vault = LibVaipakam.storageSlot().userVaipakamVaults[holder];
        if (vault == address(0) || asset == address(0)) return 0;
        uint256 raw = IERC20(asset).balanceOf(vault);
        uint256 tracked = LibVaipakam.trackedHolding(holder, asset, 0);
        amount = LibEncumbrance.freeBalance(holder, asset, 0, tracked < raw ? tracked : raw);
        amount = LibDepositoryLedger.withdrawable(holder, asset, 0, amount);
        uint256 usable = LibReadyBalance.spendableViaHost(holder, asset);
        if (usable < amount) amount = usable;
    }

    // ─── The extension rule — #3934 (K3) ─────────────────────────────

    /// @notice The base terms the instant market offers (InstantMarketDesign
    ///         §6): the only values the due-date plan's "term after
    ///         continuing" takes.
    uint16 internal constant SHORT_TERM_DAYS = 7;
    uint16 internal constant DEFAULT_TERM_DAYS = 30;

    /// @notice Whether `termDays` is one of the base terms.
    function isBaseTerm(uint256 termDays) internal pure returns (bool) {
        return termDays == SHORT_TERM_DAYS || termDays == DEFAULT_TERM_DAYS;
    }

    /// @notice A borrowing's term after continuing, and whether it is the
    ///         default (unset).
    function termAfterContinuing(LibVaipakam.Borrowing storage br)
        internal
        view
        returns (uint16 termDays, bool isDefault)
    {
        termDays = br.termAfterContinuingDays;
        isDefault = termDays == 0;
        if (isDefault) termDays = DEFAULT_TERM_DAYS;
    }

    /// @notice The extension's rate: the range both sides allow runs from the
    ///         higher of the two minimums to the lower of the two maximums;
    ///         the loan's own rate where it lies inside, otherwise the
    ///         midpoint rounded down (toward the borrower), which always lies
    ///         inside. `ok` is false when the sides have no rate in common.
    function ruleRate(
        uint256 loanRateBps,
        uint16 lenderMin,
        uint16 lenderMax,
        uint16 borrowerMin,
        uint16 borrowerMax
    ) internal pure returns (bool ok, uint16 rateBps) {
        uint16 lo = lenderMin > borrowerMin ? lenderMin : borrowerMin;
        uint16 hi = lenderMax < borrowerMax ? lenderMax : borrowerMax;
        if (lo > hi) return (false, 0);
        if (loanRateBps >= lo && loanRateBps <= hi) return (true, uint16(loanRateBps));
        return (true, uint16((uint256(lo) + uint256(hi)) / 2));
    }

    /// @notice The extension's term from `nowTs`: the borrower's base term,
    ///         cut to the earlier of the latest date both sides allow
    ///         (`latest`), in whole days. 0 when not even one day fits.
    function ruleTermDays(uint256 nowTs, uint256 baseTermDays, uint256 latest)
        internal
        pure
        returns (uint256 termDays)
    {
        if (latest <= nowTs) return 0;
        uint256 fits = (latest - nowTs) / LibVaipakam.ONE_DAY;
        return fits < baseTermDays ? fits : baseTermDays;
    }
}
