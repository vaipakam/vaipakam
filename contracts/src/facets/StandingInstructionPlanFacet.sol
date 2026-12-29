// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibDueWindow} from "../libraries/LibDueWindow.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {SharedTopUpFacet} from "./SharedTopUpFacet.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibOwnSpend} from "../libraries/LibOwnSpend.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";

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
        /// @dev The health factor rests on the primary price alone, the
        ///      cross-check source's announced silence being open.
        bool onePriceSource;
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
    ///         and what the payment walk would move now. What the top-up walk
    ///         would move is {previewCollateralTopUp}'s alone: it rests on
    ///         prices, and the walk prices as a loan's protection, so it is
    ///         asked through `previewAsCloseOut` (`TopUpPlan`).
    struct ReserveView {
        address owner;
        address paymentAsset;
        uint256 paymentReserve;
        address collateralAsset;
        uint256 collateralReserve;
        uint64 settingsVersion;
        LibVaipakam.BorrowerInstructions instructions;
        /// @dev The SKIP_* reason that stops every step which does not only
        ///      apply the borrowing's own reserve (the owner's account is
        ///      locked, replaced or recovered); 0 = none. The top-up, the
        ///      interest payment and the repayment at the due date go on:
        ///      what each would do is in the lists below.
        uint8 accountSkipNow;
        PaymentItem[] paymentsNow;
        WalkSkip[] paymentSkipsNow;
    }

    /// @notice #4534 step 3b — what a refill of the borrowing's collateral
    ///         reserve from the owner's free vault balance, under the owner's
    ///         signed rule (VLT-168), would set aside now, and why not.
    struct RefillPlan {
        /// @dev What the loans due and below the rule's trigger still lack,
        ///      after the reserve's own balance, to reach the lower of the
        ///      rule's target and the top-up's. 0 = no refill is due.
        uint256 gap;
        /// @dev The most a refill may set aside now: the vault's room (most
        ///      per refill, what is left of the window, the free balance
        ///      above the floor) and what the owner could spend now.
        uint256 room;
        /// @dev What the refill sets aside now: the lower of `gap` and
        ///      `room`. 0 when none can run.
        uint256 amount;
        /// @dev Why none can run while one is due: the vault's reason
        ///      (`RefillRefused`'s codes 1-11) or {REFILL_OWN_SHORT}. 0 when
        ///      `amount` > 0 or nothing is due.
        uint8 reason;
        /// @dev When a time-bound reason lifts; 0 otherwise.
        uint256 nextAt;
        /// @dev Which limit sets `amount` (the `BINDS_*` codes); 0 when none.
        uint8 binding;
        /// @dev The rule and the vault's own figures, as read.
        LibVaultLienTypes.RefillRoom vault;
    }

    /// @notice The vault's reasons a plan names itself (`RefillRefused`'s):
    ///         the owner's account is locked, the window is used up, the
    ///         free balance is at the rule's floor.
    uint8 internal constant REFILL_ACCOUNT_LOCKED = 3;
    uint8 internal constant REFILL_WINDOW_USED = 9;
    uint8 internal constant REFILL_AT_FLOOR = 10;
    /// @notice The owner could spend nothing of the asset from the vault now
    ///         (the depository ledger, or a protected account's Ready).
    uint8 internal constant REFILL_OWN_SHORT = 12;
    /// @notice What sets a refill's amount.
    uint8 internal constant BINDS_GAP = 1;
    uint8 internal constant BINDS_PER_REFILL = 2;
    uint8 internal constant BINDS_WINDOW = 3;
    uint8 internal constant BINDS_FLOOR = 4;
    uint8 internal constant BINDS_OWN = 5;

    uint8 internal constant INSTRUCTION_TOP_UP = LibStandingInstructions.INSTRUCTION_TOP_UP;
    uint8 internal constant INSTRUCTION_PAY_INTEREST = LibStandingInstructions.INSTRUCTION_PAY_INTEREST;
    uint8 internal constant INSTRUCTION_REPAY_AT_DUE = LibStandingInstructions.INSTRUCTION_REPAY_AT_DUE;
    uint8 internal constant SKIP_RESERVE_EMPTY = LibStandingInstructions.SKIP_RESERVE_EMPTY;
    uint8 internal constant SKIP_RESERVE_SHORT = LibStandingInstructions.SKIP_RESERVE_SHORT;
    uint8 internal constant SKIP_PRICE_UNAVAILABLE = LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
    uint8 internal constant SKIP_SANCTIONED = LibStandingInstructions.SKIP_SANCTIONED;

    // ─── The plans ───────────────────────────────────────────────────

    /// @notice What `StandingInstructionFacet.runCollateralTopUp` would move now from the
    ///         reserve, loan by loan, counting the refill it would make first
    ///         ({refillPlan}), and the loans it would skip. The sizing read the exit instruction
    ///         asks (through {topUpNowFor}) whether the top-up acts first.
    function previewCollateralTopUp(uint256 borrowingId)
        external
        view
        returns (TopUpItem[] memory items, WalkSkip[] memory skips)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.borrowings[borrowingId].instructions.topUpTriggerHf == 0) return (items, skips);
        return _topUpPlan(s, borrowingId, true);
    }

    /// @notice What the reserve's step of the walk moves now from the
    ///         reserve as it stands, without a refill: the plan the walk
    ///         carries out once its refill step has run.
    function previewReserveTopUp(uint256 borrowingId)
        external
        view
        returns (TopUpItem[] memory items, WalkSkip[] memory skips)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.borrowings[borrowingId].instructions.topUpTriggerHf == 0) return (items, skips);
        return _topUpPlan(s, borrowingId, false);
    }

    /// @notice #4534 step 3b — what a refill of `borrowingId`'s collateral
    ///         reserve would set aside now, the limit that sets it, and why
    ///         none can run while one is due. The ONE plan the walk's refill
    ///         step, the walk's previews, the shared top-up's "refill due"
    ///         refusal (VLT-167) and the keeper read. Empty while the switch
    ///         is off, without a top-up instruction or without a rule in
    ///         force.
    function refillPlan(uint256 borrowingId) external view returns (RefillPlan memory) {
        return _refillPlan(LibVaipakam.storageSlot(), borrowingId);
    }

    /// @notice What the borrowing's top-up walk would add to `loanId` now (0
    ///         when it would not top it up), from the walk's own sizing: the
    ///         reserve's step and, after it, the shared draw (VLT-167),
    ///         planned as the walk runs it: against the health factors and
    ///         needs the reserve's adds leave
    ///         (`SharedTopUpFacet.previewSharedTopUpAfter`). The sum is capped
    ///         at what the target needs. A shared plan that
    ///         cannot be read counts as nothing. The exit instruction reads
    ///         this to let a top-up act before a sale (§4.1 of
    ///         ExitBeforeLiquidationDesign).
    function topUpNowFor(uint256 borrowingId, uint256 loanId) external view returns (uint256 amount) {
        (amount,) = _topUpNow(borrowingId, loanId);
    }

    /// @dev The one sizing of what the whole walk adds to `loanId` now, the
    ///      reserve's step and the shared draw after it, with the loan's
    ///      health factor before any add (0 when nothing is added). The need
    ///      is the loan's own rule, one asset or a basket's named leg.
    function _topUpNow(uint256 borrowingId, uint256 loanId) private view returns (uint256 amount, uint256 hf) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        if (br.instructions.topUpTriggerHf == 0) return (0, 0);
        (TopUpItem[] memory items,) = _topUpPlan(s, borrowingId, true);
        SharedTopUpFacet.Leg[] memory adds = new SharedTopUpFacet.Leg[](items.length);
        for (uint256 i; i < items.length; ++i) {
            adds[i] = SharedTopUpFacet.Leg({loanId: items[i].loanId, hf: 0, amount: items[i].amount});
            if (items[i].loanId == loanId) (amount, hf) = (items[i].amount, items[i].healthFactor);
        }
        uint256 shared = _sharedInto(borrowingId, loanId, adds);
        if (shared == 0) return (amount, hf);
        (bool ok, TopUpItem memory it) = _topUpNeed(br, loanId, s.loans[loanId], br.instructions.topUpTargetHf);
        if (!ok) return (amount, hf);
        hf = it.healthFactor;
        amount += shared;
        if (amount > it.amount) amount = it.amount;
    }

    /// @dev What the shared draw moves into `loanId` once the reserve step
    ///      has made `adds`, planned in the walk's own order; 0 when the plan
    ///      cannot be read.
    function _sharedInto(uint256 borrowingId, uint256 loanId, SharedTopUpFacet.Leg[] memory adds)
        private
        view
        returns (uint256 total)
    {
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
            abi.encodeCall(SharedTopUpFacet.previewSharedTopUpAfter, (borrowingId, adds))
        );
        if (!ok) return 0;
        (SharedTopUpFacet.Move[] memory moves,) = abi.decode(ret, (SharedTopUpFacet.Move[], SharedTopUpFacet.Skip[]));
        for (uint256 i; i < moves.length; ++i) {
            if (moves[i].toLoanId == loanId) total += moves[i].amount;
        }
    }

    /// @notice Whether the borrowing's top-up walk, run now, would lift
    ///         `loanId` to `levelHf` or above: the one rule both exit planners
    ///         (single-asset and basket) ask before they sell, so a loan the
    ///         walk would mend is never sold first (SKIP_TOP_UP_FIRST).
    /// @dev    The figure after the add is the loan's own health rule run on
    ///         the collateral it would hold, never an interpolation toward the
    ///         target: the walk's need is rounded up, so interpolating over it
    ///         understates a part add and would sell a loan the walk mends.
    ///         {_topUpNow}, the sizing of the whole walk (reserve step and
    ///         shared draw), gives the add and the health now;
    ///         {_healthAfterAdd} gives the health after it.
    ///         False when the walk adds nothing or the figure cannot be read.
    function topUpLiftsTo(uint256 borrowingId, uint256 loanId, uint256 levelHf) external view returns (bool) {
        (uint256 amount, uint256 hf) = _topUpNow(borrowingId, loanId);
        if (amount == 0) return false;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (bool ok, uint256 after_) =
            _healthAfterAdd(s.borrowings[borrowingId], loanId, s.loans[loanId], hf, amount);
        return ok && after_ >= levelHf;
    }

    /// @dev `loanId`'s health factor if `add` of the top-up asset joined its
    ///      collateral now, by the health rule of its own kind. One asset: the
    ///      health factor is proportional to the collateral amount (one asset,
    ///      one price), so it is `hf * (collateral + add) / collateral`,
    ///      floored. A basket: part A2's what-if read
    ///      (`IBasketHealth.basketHealthFactorOf`) on the stored legs with
    ///      `add` on the named leg and the debt now, the same valuation the
    ///      basket health factor uses. `ok` false when it cannot be read.
    function _healthAfterAdd(
        LibVaipakam.Borrowing storage br,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 hf,
        uint256 add
    ) private view returns (bool ok, uint256 after_) {
        if (!LibLoanCollateral.isBasket(loan)) {
            uint256 collateral = LibLoanCollateral.amount(loan);
            if (collateral == 0) return (false, 0);
            return (true, Math.mulDiv(hf, collateral + add, collateral));
        }
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        (bool found, uint256 idx) = LibLoanCollateral.legIndexOf(loan, br.reserveLegAsset);
        if (!found) return (false, 0);
        uint256[] memory amounts = new uint256[](legs.length);
        for (uint256 j; j < legs.length; ++j) amounts[j] = legs[j].amount;
        amounts[idx] += add;
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(
            abi.encodeCall(
                IBasketHealth.basketHealthFactorOf, (loanId, amounts, LibEntitlement.currentBorrowBalanceOf(loan))
            )
        );
        if (!ok || ret.length < 96) return (false, 0);
        (after_,,) = abi.decode(ret, (uint256, uint256, uint256));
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
    ///         instructions, and what the payment walk would move now.
    function getBorrowingReserve(uint256 borrowingId, address holder) external view returns (ReserveView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        v.owner = br.owner;
        v.paymentAsset = br.lendingAsset;
        v.paymentReserve = s.borrowingPaymentReserve[borrowingId][holder];
        // #4537 A4 — a basket borrowing's reserve holds the leg its owner named.
        v.collateralAsset = LibBorrowing.collateralReserveAsset(br);
        v.collateralReserve = s.borrowingCollateralReserve[borrowingId][holder];
        v.settingsVersion = br.settingsVersion;
        v.instructions = br.instructions;
        if (br.owner == address(0)) return v;
        v.accountSkipNow = LibStandingInstructions.accountSkip(br.owner, LibStandingInstructions.INSTRUCTION_EXIT);
        (v.paymentsNow, v.paymentSkipsNow) = _paymentPlan(s, borrowingId);
    }

    // ─── Internals: the plans ────────────────────────────────────────

    /// @dev The top-up walk's plan: every counted loan below the trigger whose
    ///      interval has passed, lowest health factor first (ties to the lower
    ///      loan id), each given the least that restores the target, or what
    ///      the reserve still holds after the loans before it.
    function _topUpPlan(LibVaipakam.Storage storage s, uint256 b, bool withRefill)
        private
        view
        returns (TopUpItem[] memory items, WalkSkip[] memory skips)
    {
        uint256 nItems;
        uint256 nSkips;
        (items, nItems, skips, nSkips) = _dueTopUps(s, b);
        uint256 left = s.borrowingCollateralReserve[b][s.borrowings[b].owner];
        // #4534 step 3b — the refill comes after the reserve's own balance
        // (VLT-167): it is sized to what that balance lacks, so the one
        // reserve pass applies both. The walk itself reads its plan after
        // the refill has run (`withRefill` false), when it is in the reserve.
        if (withRefill) left += _refillPlan(s, b).amount;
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

    /// @dev The loans the top-up walk is due to serve now, each with the
    ///      whole amount that restores the target, lowest health factor
    ///      first (ties to the lower loan id), and the loans it skips. The
    ///      arrays keep their full capacity; `nItems` and `nSkips` count the
    ///      entries.
    function _dueTopUps(LibVaipakam.Storage storage s, uint256 b)
        private
        view
        returns (TopUpItem[] memory items, uint256 nItems, WalkSkip[] memory skips, uint256 nSkips)
    {
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        items = new TopUpItem[](loans.length);
        skips = new WalkSkip[](loans.length);
        address holder = s.borrowings[b].owner;
        uint8 flagged = LibVaipakam.isSanctionedAddress(holder) ? SKIP_SANCTIONED : 0;
        for (uint256 i; i < loans.length; ++i) {
            (bool due, uint8 why, TopUpItem memory it) = _dueTopUp(s, s.borrowings[b], loans[i], flagged);
            if (!due) continue;
            if (why == 0) items[nItems++] = it;
            else skips[nSkips++] = WalkSkip({loanId: loans[i], reason: why, missing: 0, instruction: INSTRUCTION_TOP_UP});
        }
        _sortTopUps(items, nItems);
    }

    /// @dev One counted loan's place in the top-up walk: `due` false when the
    ///      walk has nothing to say about it (not active, inside its interval,
    ///      or read above the trigger); otherwise its need `it`, or in `why`
    ///      the reason it is skipped. A loan read above its trigger is not
    ///      due, whatever else holds: a skip is reported only for a loan the
    ///      walk would otherwise run.
    function _dueTopUp(
        LibVaipakam.Storage storage s,
        LibVaipakam.Borrowing storage br,
        uint256 loanId,
        uint8 flagged
    ) private view returns (bool due, uint8 why, TopUpItem memory it) {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) return (false, 0, it);
        uint64 last = s.loanRunState[loanId].lastTopUpAt;
        if (last != 0 && block.timestamp < uint256(last) + LibStandingInstructions.cfgInterval(s)) {
            return (false, 0, it);
        }
        bool ok;
        (ok, it) = _topUpNeed(br, loanId, loan, br.instructions.topUpTargetHf);
        if (ok && it.healthFactor >= br.instructions.topUpTriggerHf) return (false, 0, it);
        why = flagged;
        if (why == 0) why = LibStandingInstructions.commonSkip(s, loanId, loan, br.owner, INSTRUCTION_TOP_UP, LibLiveOrder.OrderEnd.CollateralAdded);
        if (why == 0 && !ok) why = SKIP_PRICE_UNAVAILABLE;
        if (why == 0) {
            bool read;
            (read, it.onePriceSource) = LibStandingInstructions.onePriceSource(loanId);
            if (!read) why = SKIP_PRICE_UNAVAILABLE;
        }
        due = true;
    }

    /// @dev The refill plan (see {refillPlan}).
    function _refillPlan(LibVaipakam.Storage storage s, uint256 b) private view returns (RefillPlan memory p) {
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        address owner = br.owner;
        if (!s.cfgReserveRefillEnabled || owner == address(0) || br.instructions.topUpTriggerHf == 0) return p;
        p.vault = LibVaultLedger.refillRoomOf(owner, b);
        LibVaultLienTypes.Refill memory rule = p.vault.rule;
        // No rule in force on the borrowing: nothing is due, nothing to say.
        if (rule.commitment == bytes32(0) || rule.ended) return p;
        p.gap = _refillGap(s, b, br, rule);
        if (p.gap == 0) return p;
        if (p.vault.reason != 0) {
            p.reason = p.vault.reason;
            p.nextAt = p.vault.nextAt;
            return p;
        }
        // A refill takes from the owner's free balance, so it stops with every
        // step not paid from a reserve: also where only the position tokens
        // are locked, which the vault's own rule does not see (VLT-425).
        if (LibStandingInstructions.accountSkip(owner, LibStandingInstructions.INSTRUCTION_REFILL) != 0) {
            p.reason = REFILL_ACCOUNT_LOCKED;
            return p;
        }
        uint256 own = LibOwnSpend.spendableNow(owner, rule.asset);
        p.room = p.vault.room < own ? p.vault.room : own;
        if (p.room == 0) {
            // The vault's own figures name the binding limit first; the
            // owner's spendable balance (the depository ledger, Ready) last.
            if (p.vault.windowLeft == 0) p.reason = REFILL_WINDOW_USED;
            else if (p.vault.aboveFloor == 0) p.reason = REFILL_AT_FLOOR;
            else p.reason = REFILL_OWN_SHORT;
            return p;
        }
        p.amount = p.gap < p.room ? p.gap : p.room;
        if (p.amount == p.gap) p.binding = BINDS_GAP;
        else if (p.amount == rule.maxPerRefill) p.binding = BINDS_PER_REFILL;
        else if (p.amount == p.vault.windowLeft) p.binding = BINDS_WINDOW;
        else if (p.amount == p.vault.aboveFloor) p.binding = BINDS_FLOOR;
        else p.binding = BINDS_OWN;
    }

    /// @dev What the loans the walk is due to serve and that sit below the
    ///      rule's trigger still lack after the reserve's own balance: each
    ///      sized to the lower of the rule's target and the instruction's
    ///      own, so a refill never adds past what the owner signed for.
    ///      Those loans are the start of the walk's order (lowest health
    ///      factor first), so the reserve's own balance reaches them first.
    function _refillGap(
        LibVaipakam.Storage storage s,
        uint256 b,
        LibVaipakam.Borrowing storage br,
        LibVaultLienTypes.Refill memory rule
    ) private view returns (uint256 gap) {
        (TopUpItem[] memory items, uint256 nItems,,) = _dueTopUps(s, b);
        uint256 target = br.instructions.topUpTargetHf;
        if (rule.targetHf < target) target = rule.targetHf;
        uint256 sum;
        for (uint256 i; i < nItems; ++i) {
            if (items[i].healthFactor >= rule.triggerHf) break;
            (bool ok, TopUpItem memory need) = _topUpNeed(br, items[i].loanId, s.loans[items[i].loanId], target);
            if (ok) sum += need.amount;
        }
        uint256 held = s.borrowingCollateralReserve[b][br.owner];
        gap = sum > held ? sum - held : 0;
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
        LibVaipakam.BorrowerInstructions memory ins = br.instructions;
        for (uint256 i; i < loans.length; ++i) {
            uint256 loanId = loans[i];
            LibVaipakam.Loan storage loan = s.loans[loanId];
            if (loan.status != LibVaipakam.LoanStatus.Active) continue;
            PaymentItem memory it = _paymentFor(loan, loanId, ins);
            if (it.kind == 0) continue;
            uint8 why = LibStandingInstructions.commonSkip(
                s,
                loanId,
                loan,
                holder,
                it.kind,
                it.kind == INSTRUCTION_REPAY_AT_DUE
                    ? LibLiveOrder.OrderEnd.RepaidInFull
                    : LibLiveOrder.OrderEnd.InterestPaid
            );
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
            // #4424 — the borrower's lead, cut to a third of the term-scaled
            // lead ({LibDueWindow.repayment}); the window closes at the grace end.
            (uint256 from, uint256 until) = LibDueWindow.repayment(loan, ins.repayLeadSeconds);
            if (block.timestamp >= from && block.timestamp <= until) {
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


    function _healthFactor(uint256 loanId) private view returns (bool ok, uint256 hf) {
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(abi.encodeCall(RiskFacet.calculateHealthFactor, (loanId)));
        if (ok && ret.length >= 32) hf = abi.decode(ret, (uint256));
        else ok = false;
    }

    /// @dev A loan's health factor now and the least top-up that restores the
    ///      borrowing's target (0 at or above the trigger). `ok` false when
    ///      the health factor, or a basket's named leg, cannot be priced: the
    ///      walk skips the loan with its reason.
    function _topUpNeed(
        LibVaipakam.Borrowing storage br,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 target
    ) private view returns (bool ok, TopUpItem memory it) {
        it.loanId = loanId;
        if (!LibLoanCollateral.isBasket(loan)) {
            (ok, it.healthFactor) = _healthFactor(loanId);
            if (ok) it.amount = _topUpAmount(loan, it.healthFactor, target);
            return (ok, it);
        }
        (ok, it.healthFactor, it.amount) = _basketTopUpNeed(br, loanId, loan, target);
    }

    /// @dev #4537 A4 (design ruling 2026-12-20, point 2) — a basket loan's
    ///      health is its basket health factor (part A2's view). The counted
    ///      value is each leg's value times its stamped line, summed, so it
    ///      rises linearly with the named leg: the add is the deficit to the
    ///      target's counted value, over that leg's line, turned into the
    ///      leg's units at its guarded price, rounded up. A leg the price
    ///      reader cannot value (no price, or one the guard does not vouch
    ///      for) gives `ok` false, and the walk skips the loan by its reason.
    function _basketTopUpNeed(
        LibVaipakam.Borrowing storage br,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 target
    ) private view returns (bool ok, uint256 hf, uint256 want) {
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(abi.encodeCall(IBasketHealth.basketHealthFactor, (loanId)));
        if (!ok || ret.length < 96) return (false, 0, 0);
        (uint256 h, uint256 counted, uint256 debtValue) = abi.decode(ret, (uint256, uint256, uint256));
        hf = h;
        if (hf >= br.instructions.topUpTriggerHf || hf >= target) return (true, hf, 0);
        (bool found, uint256 idx) = LibLoanCollateral.legIndexOf(loan, br.reserveLegAsset);
        if (!found) return (false, hf, 0);
        uint256 line = LibVaipakam.storageSlot().loanBasketLegStamps[loanId][idx].liquidationLineBps;
        if (line == 0) return (false, hf, 0);
        uint256 cover = (target * debtValue + 1e18 - 1) / 1e18;
        if (cover <= counted) return (true, hf, 0);
        uint256 value = ((cover - counted) * 10_000 + line - 1) / line;
        (ok, ret) = LibPriceRead.trySelfRead(
            abi.encodeCall(NumeraireValueFacet.getAmountForNumeraireValue, (br.reserveLegAsset, value, true))
        );
        if (!ok || ret.length < 32) return (false, hf, 0);
        want = abi.decode(ret, (uint256));
    }

    /// @dev The health factor is proportional to the collateral amount (one
    ///      collateral asset, one price), so the least top-up to `target` is
    ///      `collateral * (target - hf) / hf`, rounded up.
    function _topUpAmount(LibVaipakam.Loan storage loan, uint256 hf, uint256 target) private view returns (uint256) {
        if (hf == 0 || target <= hf) return 0;
        return (LibLoanCollateral.amount(loan) * (target - hf) + hf - 1) / hf;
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
}
