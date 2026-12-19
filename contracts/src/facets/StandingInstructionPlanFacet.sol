// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;
import {LibRefill} from "../libraries/LibRefill.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {LibPausable} from "../libraries/LibPausable.sol";

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {RiskFacet} from "./RiskFacet.sol";

/**
 * @title StandingInstructionPlanFacet — the sizing of a borrowing's walks (Borrowing A).
 * @author Vaipakam Developer Team
 * @notice The ONE place that decides what the top-up walk and the payment
 *         step would do now: which loans, in what order, for how much from
 *         the reserve, and which loans each would skip and why. The walks
 *         (`StandingInstructionFacet.runCollateralTopUp` / `runPayments`)
 *         read their plan here and only carry it out; the renewal fence
 *         (`AutoLifecycleFacet`, through {paymentSetAside}) and the exit
 *         instruction's "top-up acts first" skip (`ExitInstructionFacet`,
 *         through {topUpNowFor}) ask the same plan, so no reader can size a
 *         walk differently from the walk itself.
 * @dev    Split off `StandingInstructionFacet` along its plan / execution
 *         seam when Borrowing A took that facet over EIP-170. Read-only.
 *         **Refreshed together with StandingInstructionFacet,
 *         AutoLifecycleFacet and ExitInstructionFacet**: each self-calls a
 *         selector only this facet carries.
 *         Design: `docs/DesignsAndPlans/BorrowingDesign.md` §5, §7.
 */
contract StandingInstructionPlanFacet {
    /// @notice One top-up the walk would make now.
    struct TopUpItem {
        uint256 loanId;
        uint256 healthFactor;
        uint256 amount;
    }

    /// @notice One payment the walk would make now (`kind`: 2 interest,
    ///         3 repayment, the instruction numbers).
    struct PaymentItem {
        uint256 loanId;
        uint8 kind;
        uint64 fellDueAt;
        uint256 amount;
    }

    /// @notice One loan a walk skips, and why (`missing` is what a short
    ///         reserve lacks for a repayment).
    struct WalkSkip {
        uint256 loanId;
        uint8 reason;
        uint256 missing;
        /// @dev The instruction the skip belongs to (1 top-up, 2 interest,
        ///      3 repayment), as `StandingInstructionSkipped` reports it.
        uint8 instruction;
    }

    /// @notice A borrowing's reserve and instructions as `holder` sees them,
    ///         and what each walk would move now.
    struct ReserveView {
        address owner;
        address paymentAsset;
        uint256 paymentReserve;
        address collateralAsset;
        uint256 collateralReserve;
        uint64 settingsVersion;
        LibVaipakam.BorrowerInstructions instructions;
        /// @dev The SKIP_* reason every step would record for the whole
        ///      borrowing now (the owner's account is locked or replaced);
        ///      0 = none. A flagged owner's top-ups are in `topUpSkipsNow`.
        uint8 accountSkipNow;
        TopUpItem[] topUpsNow;
        WalkSkip[] topUpSkipsNow;
        PaymentItem[] paymentsNow;
        WalkSkip[] paymentSkipsNow;
    }

    uint8 internal constant INSTRUCTION_TOP_UP = LibStandingInstructions.INSTRUCTION_TOP_UP;
    uint8 internal constant INSTRUCTION_PAY_INTEREST = LibStandingInstructions.INSTRUCTION_PAY_INTEREST;
    uint8 internal constant INSTRUCTION_REPAY_AT_DUE = LibStandingInstructions.INSTRUCTION_REPAY_AT_DUE;
    uint8 internal constant SKIP_RESERVE_EMPTY = LibStandingInstructions.SKIP_RESERVE_EMPTY;
    uint8 internal constant SKIP_RESERVE_SHORT = LibStandingInstructions.SKIP_RESERVE_SHORT;
    uint8 internal constant SKIP_PRICE_UNAVAILABLE = LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
    uint8 internal constant SKIP_ACCOUNT_LOCKED = LibStandingInstructions.SKIP_ACCOUNT_LOCKED;
    uint8 internal constant SKIP_SANCTIONED = LibStandingInstructions.SKIP_SANCTIONED;

    // ─── The plans ───────────────────────────────────────────────────

    /// @notice What `StandingInstructionFacet.runCollateralTopUp` would move now, loan by loan, and
    ///         the loans it would skip. The sizing read the exit instruction
    ///         asks (through {topUpNowFor}) whether the top-up acts first.
    function previewCollateralTopUp(uint256 borrowingId)
        external
        view
        returns (TopUpItem[] memory items, WalkSkip[] memory skips)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.borrowings[borrowingId].instructions.topUpTriggerHf == 0) return (items, skips);
        return _topUpPlan(s, borrowingId);
    }

    /// @notice What the borrowing's top-up walk would add to `loanId` now (0
    ///         when it would not top it up), from the walk's own sizing.
    function topUpNowFor(uint256 borrowingId, uint256 loanId) external view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.borrowings[borrowingId].instructions.topUpTriggerHf == 0) return 0;
        (TopUpItem[] memory items,) = _topUpPlan(s, borrowingId);
        for (uint256 i; i < items.length; ++i) {
            if (items[i].loanId == loanId) return items[i].amount;
        }
        return 0;
    }

    /// @notice What `StandingInstructionFacet.runPayments` would pay now, payment by payment, and the
    ///         loans it would skip: the payment step's sizing read. The
    ///         renewal fence sets aside {paymentSetAside} from it.
    function previewPayments(uint256 borrowingId)
        external
        view
        returns (PaymentItem[] memory items, WalkSkip[] memory skips)
    {
        return _paymentPlan(LibVaipakam.storageSlot(), borrowingId);
    }

    /// @notice What the payment step could pay from the payment reserve now,
    ///         across every loan that counts in the borrowing: the amount an
    ///         extension's charge may not take from the reserve
    ///         (BorrowingDesign §5, the renewal fence).
    function paymentSetAside(uint256 borrowingId) external view returns (uint256 total) {
        (PaymentItem[] memory items,) = _paymentPlan(LibVaipakam.storageSlot(), borrowingId);
        for (uint256 i; i < items.length; ++i) total += items[i].amount;
    }

    /// @notice The renewal fence (BorrowingDesign §5, ruling 4): what an
    ///         extension of `loanId` may draw now from `holder`'s payment
    ///         reserve for the loan's borrowing. Only the borrowing's
    ///         earliest-due loan inside its extension window (ties to the
    ///         lower loan id) draws on it, and only the reserve above
    ///         {paymentSetAside}. 0 for any other loan, a loan in no
    ///         borrowing, or a `holder` who is not the borrowing's owner.
    function extensionReserveRoom(uint256 loanId, address holder) external view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 b = LibBorrowing.current(s, loanId);
        if (b == 0 || s.borrowings[b].owner != holder) return 0;
        uint256 reserved = s.borrowingPaymentReserve[b][holder];
        if (reserved == 0 || _fenceLoan(s, b) != loanId) return 0;
        (PaymentItem[] memory items,) = _paymentPlan(s, b);
        uint256 aside;
        for (uint256 i; i < items.length; ++i) aside += items[i].amount;
        return reserved > aside ? reserved - aside : 0;
    }

    /// @notice `holder`'s reserve for `borrowingId`, the borrowing's
    ///         instructions, and what each walk would move now.
    function getBorrowingReserve(uint256 borrowingId, address holder) external view returns (ReserveView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        v.owner = br.owner;
        v.paymentAsset = br.lendingAsset;
        v.paymentReserve = s.borrowingPaymentReserve[borrowingId][holder];
        v.collateralAsset = br.collateralAsset;
        v.collateralReserve = s.borrowingCollateralReserve[borrowingId][holder];
        v.settingsVersion = br.settingsVersion;
        v.instructions = br.instructions;
        if (br.owner == address(0)) return v;
        v.accountSkipNow = _accountSkip(br.owner);
        if (br.instructions.topUpTriggerHf != 0) (v.topUpsNow, v.topUpSkipsNow) = _topUpPlan(s, borrowingId);
        (v.paymentsNow, v.paymentSkipsNow) = _paymentPlan(s, borrowingId);
    }

    // ─── Internals: the plans ────────────────────────────────────────

    /// @dev The top-up walk's plan: every counted loan below the trigger whose
    ///      interval has passed, lowest health factor first (ties to the lower
    ///      loan id), each given the least that restores the target, or what
    ///      the reserve still holds after the loans before it.
    function _topUpPlan(LibVaipakam.Storage storage s, uint256 b)
        private
        view
        returns (TopUpItem[] memory items, WalkSkip[] memory skips)
    {
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        items = new TopUpItem[](loans.length);
        skips = new WalkSkip[](loans.length);
        uint256 nItems;
        uint256 nSkips;
        address holder = br.owner;
        uint8 accountSkip = _accountSkip(holder);
        if (accountSkip == 0 && LibVaipakam.isSanctionedAddress(holder)) accountSkip = SKIP_SANCTIONED;
        uint256 interval = LibStandingInstructions.cfgInterval(s);
        for (uint256 i; i < loans.length; ++i) {
            uint256 loanId = loans[i];
            LibVaipakam.Loan storage loan = s.loans[loanId];
            if (loan.status != LibVaipakam.LoanStatus.Active) continue;
            uint64 last = s.loanRunState[loanId].lastTopUpAt;
            if (last != 0 && block.timestamp < uint256(last) + interval) continue;
            (bool ok, uint256 hf) = _healthFactor(loanId);
            uint8 why = accountSkip;
            if (why == 0) why = LibStandingInstructions.commonSkip(s, loanId, loan, holder);
            if (why == 0 && !ok) why = SKIP_PRICE_UNAVAILABLE;
            if (why == 0 && hf >= br.instructions.topUpTriggerHf) continue;
            if (why != 0) {
                // A loan above its trigger is not due, whatever else holds:
                // report a skip only for a loan the walk would otherwise run.
                if (ok && hf >= br.instructions.topUpTriggerHf) continue;
                skips[nSkips++] = WalkSkip({loanId: loanId, reason: why, missing: 0, instruction: INSTRUCTION_TOP_UP});
                continue;
            }
            items[nItems++] = TopUpItem({
                loanId: loanId,
                healthFactor: hf,
                amount: _topUpAmount(loan.collateralAmount, hf, br.instructions.topUpTargetHf)
            });
        }
        _sortTopUps(items, nItems);
        uint256 left = s.borrowingCollateralReserve[b][holder];
        uint256 kept;
        for (uint256 i; i < nItems; ++i) {
            if (left == 0) {
                skips[nSkips++] = WalkSkip({
                    loanId: items[i].loanId, reason: SKIP_RESERVE_EMPTY, missing: 0, instruction: INSTRUCTION_TOP_UP
                });
                continue;
            }
            uint256 amt = items[i].amount < left ? items[i].amount : left;
            left -= amt;
            items[kept] = items[i];
            items[kept].amount = amt;
            ++kept;
        }
        assembly ("memory-safe") {
            mstore(items, kept)
            mstore(skips, nSkips)
        }
    }

    /// @dev The payment walk's plan (the one payment step's sizing read):
    ///      every payment that can run now, sorted by when it fell due, then
    ///      loan id, then interest first, with the reserve allotted in that
    ///      order. A loan whose repayment window is open pays its interest
    ///      through the repayment, so it lists no separate interest payment.
    function _paymentPlan(LibVaipakam.Storage storage s, uint256 b)
        private
        view
        returns (PaymentItem[] memory items, WalkSkip[] memory skips)
    {
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        items = new PaymentItem[](loans.length);
        skips = new WalkSkip[](loans.length);
        uint256 nItems;
        uint256 nSkips;
        address holder = br.owner;
        uint8 accountSkip = _accountSkip(holder);
        LibVaipakam.BorrowerInstructions memory ins = br.instructions;
        for (uint256 i; i < loans.length; ++i) {
            uint256 loanId = loans[i];
            LibVaipakam.Loan storage loan = s.loans[loanId];
            if (loan.status != LibVaipakam.LoanStatus.Active) continue;
            PaymentItem memory it = _paymentFor(loan, loanId, ins);
            if (it.kind == 0) continue;
            uint8 why = accountSkip;
            if (why == 0) why = LibStandingInstructions.commonSkip(s, loanId, loan, holder);
            if (why != 0) {
                skips[nSkips++] = WalkSkip({loanId: loanId, reason: why, missing: 0, instruction: it.kind});
                continue;
            }
            items[nItems++] = it;
        }
        _sortPayments(items, nItems);
        uint256 left = s.borrowingPaymentReserve[b][holder];
        uint256 kept;
        for (uint256 i; i < nItems; ++i) {
            PaymentItem memory it = items[i];
            if (left == 0) {
                skips[nSkips++] = WalkSkip({loanId: it.loanId, reason: SKIP_RESERVE_EMPTY, missing: 0, instruction: it.kind});
                continue;
            }
            if (it.kind == INSTRUCTION_REPAY_AT_DUE) {
                if (left < it.amount) {
                    skips[nSkips++] = WalkSkip({
                        loanId: it.loanId, reason: SKIP_RESERVE_SHORT, missing: it.amount - left, instruction: it.kind
                    });
                    continue;
                }
            } else if (it.amount > left) {
                it.amount = left;
            }
            left -= it.amount;
            items[kept++] = it;
        }
        assembly ("memory-safe") {
            mstore(items, kept)
            mstore(skips, nSkips)
        }
    }

    /// @dev The one payment `loan` owes now under `ins` (kind 0 = none): its
    ///      repayment when the repayment window is open, else its interest
    ///      when the period has ended with interest unpaid.
    function _paymentFor(LibVaipakam.Loan storage loan, uint256 loanId, LibVaipakam.BorrowerInstructions memory ins)
        private
        view
        returns (PaymentItem memory it)
    {
        it.loanId = loanId;
        if (ins.repayAtDue) {
            uint256 maturity = LibLoanClock.maturity(loan);
            uint256 from = maturity > ins.repayLeadSeconds ? maturity - ins.repayLeadSeconds : 0;
            if (block.timestamp >= from && block.timestamp <= LibLoanClock.graceEnd(loan)) {
                it.kind = INSTRUCTION_REPAY_AT_DUE;
                it.fellDueAt = uint64(maturity);
                it.amount = _repaymentDue(loan, loanId);
                return it;
            }
        }
        if (ins.payInterest && loan.periodicInterestCadence != LibVaipakam.PeriodicInterestCadence.None) {
            uint256 periodEnd = LibPeriodicInterest.periodEndAt(loan);
            if (block.timestamp >= periodEnd) {
                uint256 shortfall = LibPeriodicInterest.currentShortfall(loan);
                if (shortfall != 0) {
                    it.kind = INSTRUCTION_PAY_INTEREST;
                    it.fellDueAt = uint64(periodEnd);
                    it.amount = shortfall;
                }
            }
        }
    }

    // ─── Internals: rules and reads ──────────────────────────────────

    /// @dev The borrowing's loan an extension charge may draw the reserve
    ///      for: the earliest-due of its loans inside their extension window
    ///      (an extension moves a loan out of it), ties to the lower loan id;
    ///      0 when none is.
    function _fenceLoan(LibVaipakam.Storage storage s, uint256 b) private view returns (uint256 pick) {
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        uint256 best = type(uint256).max;
        for (uint256 i; i < loans.length; ++i) {
            LibVaipakam.Loan storage l = s.loans[loans[i]];
            if (
                l.status != LibVaipakam.LoanStatus.Active || l.assetType != LibVaipakam.AssetType.ERC20
                    || l.periodicInterestCadence != LibVaipakam.PeriodicInterestCadence.None
            ) continue;
            (uint256 opensAt, uint256 closesAt) = LibAutoExtend.bounds(l);
            if (block.timestamp < opensAt || block.timestamp > closesAt) continue;
            uint256 m = LibLoanClock.maturity(l);
            if (m < best || (m == best && loans[i] < pick)) {
                best = m;
                pick = loans[i];
            }
        }
    }


    /// @dev The account-level skip every step of a walk shares: the owner's
    ///      protected account is locked or was replaced (a replacement moves
    ///      no token; it retires the account and names a controller).
    function _accountSkip(address owner) private view returns (uint8) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(owner);
        return (c.locked || c.retired) ? SKIP_ACCOUNT_LOCKED : 0;
    }

    function _healthFactor(uint256 loanId) private view returns (bool ok, uint256 hf) {
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(abi.encodeCall(RiskFacet.calculateHealthFactor, (loanId)));
        if (ok && ret.length >= 32) hf = abi.decode(ret, (uint256));
        else ok = false;
    }

    /// @dev The health factor is proportional to the collateral amount (one
    ///      collateral asset, one price), so the least top-up to `target` is
    ///      `collateral * (target - hf) / hf`, rounded up.
    function _topUpAmount(uint256 collateral, uint256 hf, uint256 target) private pure returns (uint256) {
        if (hf == 0 || target <= hf) return 0;
        return (collateral * (target - hf) + hf - 1) / hf;
    }

    /// @dev What a full repayment charges now: the same plan `RepayFacet`
    ///      settles (principal, interest net of what is settled, late fee).
    function _repaymentDue(LibVaipakam.Loan storage loan, uint256 loanId) private view returns (uint256) {
        LibSettlement.ERC20Settlement memory plan =
            LibSettlement.computeRepayment(loan, LibVaipakam.calculateLateFee(loanId), block.timestamp);
        return plan.lenderDue + plan.treasuryShare;
    }

    /// @dev Insertion sort, lowest health factor first, ties to the lower
    ///      loan id. `n` is bounded by the list cap.
    function _sortTopUps(TopUpItem[] memory a, uint256 n) private pure {
        for (uint256 i = 1; i < n; ++i) {
            TopUpItem memory x = a[i];
            uint256 j = i;
            while (
                j > 0 &&
                (a[j - 1].healthFactor > x.healthFactor ||
                    (a[j - 1].healthFactor == x.healthFactor && a[j - 1].loanId > x.loanId))
            ) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = x;
        }
    }

    /// @dev Insertion sort by when each payment fell due, then loan id, then
    ///      interest before a repayment. `n` is bounded by the list cap.
    function _sortPayments(PaymentItem[] memory a, uint256 n) private pure {
        for (uint256 i = 1; i < n; ++i) {
            PaymentItem memory x = a[i];
            uint256 j = i;
            while (j > 0 && _after(a[j - 1], x)) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = x;
        }
    }

    function _after(PaymentItem memory p, PaymentItem memory q) private pure returns (bool) {
        if (p.fellDueAt != q.fellDueAt) return p.fellDueAt > q.fellDueAt;
        if (p.loanId != q.loanId) return p.loanId > q.loanId;
        return p.kind > q.kind;
    }

    struct RefillView {
        LibRefill.Limits limits;
        uint256 spendable;
        uint256 reserved;
        uint256 spent;
        uint256 amount;
        uint64 next;
        bool live;
        uint128 sharedDaily;
        uint128 sharedKeep;
    }

    /// @notice Only free depository money that can be spent now. Never unclaimed proceeds.
    function previewRefill(uint256 id) external view returns (RefillView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireExists(s, id);
        LibRefill.Policy storage p = LibRefill.policy(id);
        LibRefill.Budget storage b = LibRefill.budget(br.owner, br.collateralAsset);
        v.limits = p.limits;
        if (b.grants != 0) {
            v.sharedDaily = b.daily;
            v.sharedKeep = b.keep;
        }
        v.reserved = s.borrowingCollateralReserve[id][br.owner];
        v.spendable = LibOwnSpend.available(br.owner, br.collateralAsset);
        uint256 ready = LibReadyBalance.spendableViaHost(br.owner, br.collateralAsset);
        if (v.spendable > ready) v.spendable = ready;
        uint64 earliest;
        bool full;
        (v.spent, earliest, full) = LibRefill.usage(b);
        v.next = p.next;
        if ((full || (v.limits.daily != 0 && v.spent >= v.limits.daily)) && earliest > v.next) v.next = earliest;
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(br.owner);
        if (p.limits.expires <= block.timestamp || p.version != br.settingsVersion || c.locked || c.retired ||
            p.vault != c.vault || p.lockCount != c.lockCount || br.instructions.topUpTriggerHf == 0 ||
            LibPausable.paused()) return v;
        uint256[] memory ids = LibBorrowing.countedLoans(s, id);
        if (ids.length == 0) return v;
        for (uint256 i; i < ids.length; ++i) {
            if (s.loans[ids[i]].status != LibVaipakam.LoanStatus.Active) return v;
            (bool ok, uint256 hf) = _healthFactor(ids[i]);
            if (!ok || hf == 0 || hf == type(uint256).max) return v;
        }
        v.live = true;
        if (v.reserved >= p.limits.trigger || v.spendable <= p.limits.keep || v.next > block.timestamp ||
            full || v.spent >= p.limits.daily) return v;
        // Give the urgent top-up walk first use of existing reserves.
        if (v.reserved != 0) {
            (TopUpItem[] memory items,) = _topUpPlan(s, id);
            if (items.length != 0) return v;
        }
        v.amount = p.limits.target - v.reserved;
        if (v.amount > p.limits.maximum) v.amount = p.limits.maximum;
        if (v.amount > v.spendable - p.limits.keep) v.amount = v.spendable - p.limits.keep;
        if (v.amount > p.limits.daily - v.spent) v.amount = p.limits.daily - v.spent;
    }
}
