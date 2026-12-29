// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {StandingInstructionPlanFacet} from "./StandingInstructionPlanFacet.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibBasketHolderStep} from "../libraries/LibBasketHolderStep.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibPairCalm} from "../libraries/LibPairCalm.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";

/**
 * @title BasketExitPlanFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C3c — what an exit run on a basket loan is decided on,
 *         read in one place: {planBasketExit}, which both runs on
 *         `BasketExitFacet` read through a static self-call, and
 *         {previewBasketExit}, which the keeper quotes from and the app
 *         shows. So the preview and the run cannot disagree.
 * @dev Part of the Diamond Standard (EIP-2535). Views only; holds nothing.
 *      Split off `BasketExitFacet` along its decide / act seam for EIP-170
 *      room. **Refreshed together with BasketExitFacet.**
 */
contract BasketExitPlanFacet {
    /// @notice A basket entry was called for a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice What a run is decided on.
    /// @param skip      The skip reason a run would emit (the shared
    ///                  `SKIP_*` list in `LibStandingInstructions`), or 0.
    /// @param calm      The worst calm answer over the legs: 0 calm, 1 a
    ///                  checkpoint missing, 2 moving, 3 not read.
    /// @param tolerance The bound each leg's sale is floored at: the holder's
    ///                  tolerance, never above the swap-to-repay cap.
    /// @param hf        The basket health factor now (1e18).
    /// @param need      With no skip: what the sale must raise (the whole
    ///                  debt on a close, `LibBasketHolderStep.reduceNeed` on
    ///                  a reduce).
    /// @param refusal   With no skip: why a reduce cannot run, ABI-encoded,
    ///                  or empty.
    /// @param onePriceSource The figures rest on the primary price alone, the
    ///                  cross-check source's announced silence being open.
    struct RunPlan {
        uint8 skip;
        uint8 calm;
        uint16 tolerance;
        uint256 hf;
        uint256 need;
        bytes refusal;
        bool onePriceSource;
    }

    /// @notice What an exit run on a basket loan would do now.
    /// @param set          An exit instruction is in force on the loan.
    /// @param due          A run would go ahead now (no skip, below the
    ///                     level, inside the repayment window, a reduce past
    ///                     its interval, no refusal).
    /// @param skip         The skip reason a run would emit, or 0.
    /// @param form         The form in force.
    /// @param healthFactor The basket health factor now (1e18).
    /// @param levelHf      The holder's level.
    /// @param targetHf     The holder's target.
    /// @param toleranceBps The bound each leg's sale is floored at.
    /// @param calm         The worst calm answer over the legs (3 not read).
    /// @param waitOff      The holder had switched the calm wait off.
    /// @param notBefore    A reduce's earliest time, or 0.
    /// @param need         What the sale would raise.
    /// @param plan         The sale's plan: per leg in sale order its range.
    /// @param refusal      Why the run would revert now, ABI-encoded, or empty
    ///                     (a leg that would lower health, an unreachable
    ///                     target, the legs unable to raise the need).
    /// @param onePriceSource As in {RunPlan}.
    struct BasketExitPreview {
        bool set;
        bool due;
        uint8 skip;
        uint8 form;
        uint256 healthFactor;
        uint64 levelHf;
        uint64 targetHf;
        uint16 toleranceBps;
        uint8 calm;
        bool waitOff;
        uint64 notBefore;
        uint256 need;
        LibBasketSale.Plan plan;
        bytes refusal;
        bool onePriceSource;
    }

    /// @dev `RunPlan.calm` before any leg was read.
    uint8 private constant CALM_NOT_READ = 3;

    /**
     * @notice What an exit run of settings `st` for `holder` on basket loan
     *         `loanId` is decided on now: the skip reason, in the
     *         single-asset exit's order (the shared skip rule, the holder
     *         Held, the holder-step guard, the prices, the calm rule over
     *         every leg unless the holder switched the wait off), the
     *         tolerance, the health factor and, with no skip, the need and a
     *         reduce's refusal. A loan the borrowing's top-up walk would
     *         lift to the level now skips (SKIP_TOP_UP_FIRST): the walk acts
     *         first, by the one rule the single-asset exit asks too
     *         (`StandingInstructionPlanFacet.topUpLiftsTo`). The test against
     *         the level is the run's (a revert, not a skip).
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket.
     */
    function planBasketExit(uint256 loanId, address holder, LibVaipakam.ExitSettings memory st)
        public
        view
        returns (RunPlan memory p)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        _plan(loanId, loan, holder, st, p);
        if (p.skip != 0) return p;
        if (st.form == LibVaipakam.EXIT_FORM_REDUCE) {
            (p.need,, p.refusal) = LibBasketHolderStep.reduceNeed(loan, st.targetHf, p.tolerance);
        } else {
            p.need = LibBasketHolderStep.fullNeed(loan);
        }
    }

    /**
     * @notice What an exit run on basket loan `loanId` would do now: whether
     *         it is due, the skip reason, the health factor, the need and the
     *         plan (the range each leg's quote must lie in), and why it would
     *         revert, if it would. The keeper quotes from it; the app shows it.
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket. Who may
     *      run it is anyone; the holder's position checks are reported as the
     *      skip reasons the run would emit.
     */
    function previewBasketExit(uint256 loanId) external view returns (BasketExitPreview memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 b = LibBorrowing.current(s, loanId);
        if (b == 0) return v;
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        LibVaipakam.ExitSettings memory st = LibStandingInstructions.exitInForce(br);
        if (st.form == LibVaipakam.EXIT_FORM_NONE || loan.status != LibVaipakam.LoanStatus.Active) return v;
        v.set = true;
        v.form = st.form;
        v.levelHf = st.levelHf;
        v.targetHf = st.targetHf;
        v.waitOff = st.actInFastMarket;
        uint64 lastReduceAt = s.loanRunState[loanId].lastReduceAt;
        if (st.form == LibVaipakam.EXIT_FORM_REDUCE && lastReduceAt != 0) {
            v.notBefore = uint64(uint256(lastReduceAt) + LibStandingInstructions.cfgInterval(s));
        }
        RunPlan memory p = planBasketExit(loanId, br.owner, st);
        v.skip = p.skip;
        v.calm = p.calm;
        v.healthFactor = p.hf;
        v.toleranceBps = p.tolerance;
        v.need = p.need;
        v.refusal = p.refusal;
        v.onePriceSource = p.onePriceSource;
        if (p.skip != 0 || p.refusal.length != 0) return v;
        v.plan = LibBasketSale.planHolder(loan, v.need, p.tolerance);
        if (!v.plan.covered) {
            uint256 raised;
            for (uint256 k; k < v.plan.legs.length; ++k) raised += v.plan.legs[k].floor;
            v.refusal =
                abi.encodeWithSelector(IBasketSaleEvents.BasketHolderSaleShort.selector, loanId, v.need, raised);
            return v;
        }
        v.due = p.hf < st.levelHf && block.timestamp <= LibLoanClock.graceEnd(loan) && block.timestamp >= v.notBefore;
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev The skip reason, the tolerance, the health factor and the calm
    ///      answer ({planBasketExit}).
    function _plan(
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address holder,
        LibVaipakam.ExitSettings memory st,
        RunPlan memory p
    ) private view {
        p.calm = CALM_NOT_READ;
        uint256 cap = LibVaipakam.cfgMaxSwapToRepaySlippageBps();
        p.tolerance = st.toleranceBps > cap ? uint16(cap) : st.toleranceBps;
        p.skip = LibStandingInstructions.commonSkip(
            LibVaipakam.storageSlot(), loanId, loan, holder, LibStandingInstructions.INSTRUCTION_EXIT,
            LibStandingInstructions.exitStep(st.form)
        );
        if (p.skip == 0) {
            (uint8 code,) = LibHolderStepGuard.blockerViaHost(loanId, loan.borrower);
            if (code == LibHolderStepGuard.LOCKED) p.skip = LibStandingInstructions.SKIP_ACCOUNT_LOCKED;
            else if (code == LibHolderStepGuard.NEWLY_HELD) p.skip = LibStandingInstructions.SKIP_NEWLY_HELD;
        }
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(IBasketHealth.basketHealthFactor, (loanId)));
        (bool okP, uint256 pP) = LibPairCalm.price1e18(loan.principalAsset);
        if (!ok || ret.length < 96 || !okP) {
            if (p.skip == 0) p.skip = LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
            return;
        }
        (p.hf,,) = abi.decode(ret, (uint256, uint256, uint256));
        uint256 moveBps = LibVaipakam.cfgSaleFloor().calmMoveBps;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        uint8 worst;
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount == 0) continue;
            (bool okC, uint256 pC) = LibPairCalm.price1e18(legs[i].asset);
            if (!okC) {
                if (p.skip == 0) p.skip = LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
                return;
            }
            uint8 c = uint8(LibPairCalm.calmNow(legs[i].asset, loan.principalAsset, pC, pP, moveBps));
            if (c > worst) worst = c;
        }
        p.calm = worst;
        // The single-asset exit's rule: prices on one source wait unless the
        // holder switched the wait off, whatever the hourly records say.
        (ok, p.onePriceSource) = LibStandingInstructions.onePriceSource(loanId);
        if (p.skip == 0) {
            if (!ok) p.skip = LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
            else if (p.onePriceSource && !st.actInFastMarket) p.skip = LibStandingInstructions.SKIP_ONE_PRICE_SOURCE;
        }
        if (p.skip == 0 && !st.actInFastMarket) {
            if (worst == uint8(LibPairCalm.Calm.Moving)) p.skip = LibStandingInstructions.SKIP_NOT_CALM;
            else if (worst == uint8(LibPairCalm.Calm.NoCheckpoint)) {
                p.skip = LibStandingInstructions.SKIP_NO_CHECKPOINT;
            }
        }
        if (p.skip == 0 && _topUpActsFirst(loanId, st.levelHf)) p.skip = LibStandingInstructions.SKIP_TOP_UP_FIRST;
    }

    /// @dev Whether the borrowing's top-up walk would lift `loanId` to
    ///      `level` now, so it acts first: the one rule, asked of the walk's
    ///      own plan. An unreadable answer is "no", and the run's own checks
    ///      then decide.
    function _topUpActsFirst(uint256 loanId, uint64 level) private view returns (bool) {
        uint256 b = LibBorrowing.current(LibVaipakam.storageSlot(), loanId);
        if (b == 0) return false;
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(StandingInstructionPlanFacet.topUpLiftsTo, (b, loanId, level)));
        return ok && ret.length >= 32 && abi.decode(ret, (bool));
    }
}
