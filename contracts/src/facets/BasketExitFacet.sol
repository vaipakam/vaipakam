// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibRepayHealth} from "../libraries/LibRepayHealth.sol";
import {LibBasketHolderStep} from "../libraries/LibBasketHolderStep.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";
import {BasketExitPlanFacet} from "./BasketExitPlanFacet.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {ExitInstructionFacet} from "./ExitInstructionFacet.sol";
import {SwapToRepayPartialFacet} from "./SwapToRepayPartialFacet.sol";

/**
 * @title BasketExitFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C3c — the borrower's exit instruction ("sell and repay
 *         before liquidation", #3752) run on a basket loan (two or three
 *         ERC-20 collateral legs). Anyone may run it for the instruction's
 *         holder once the basket's health factor is below the holder's level:
 *         {runBasketExit} closes the loan from the legs, {runBasketReduce}
 *         sells the least of them that brings the health factor to the
 *         holder's target and keeps the loan open. The legs are sold through
 *         the holder's own sale (`BasketOpenSaleFacet.sellBasketForHolder`:
 *         the chain's leg order, each leg under the holder's tolerance, to
 *         need and no further) and the measured proceeds are settled by the
 *         ONE swap-to-repay settlement (`SwapToRepaySettleFacet`), as the
 *         holder's own basket swap-to-repay does. The runner receives
 *         nothing, as on the single-asset exit. The single-asset
 *         `ExitInstructionFacet.runExit` / `runReduce` / `previewExit` keep
 *         refusing a basket by name (`BasketNotSupported`).
 *         Design: cash-out/designs/4537-basket-c3-plan.md, ruled in
 *         designs/notes/2026-12-20-basket-c3-rulings.md.
 * @dev Part of the Diamond Standard (EIP-2535). A run that cannot go ahead
 *      for a reason the instruction expects (the holder changed or is
 *      locked, the platform paused, the loan busy, a price unreadable, a
 *      leg's pair not calm while the holder kept the calm wait on) emits the
 *      shared `StandingInstructionSkipped` (instruction 4) and changes
 *      nothing; a leg failure once selling has begun reverts the whole step.
 *      The settings are `ExitInstructionSettingsFacet`'s, the same as on a
 *      single-asset loan: the level and the target are basket health
 *      factors, the tolerance binds each leg, the fast-market switch covers
 *      every leg. What a run is decided on is `BasketExitPlanFacet`'s
 *      (`planBasketExit`, also behind `previewBasketExit`); refreshed
 *      together with it, `BasketOpenSaleFacet` and `SwapToRepaySettleFacet`.
 */
contract BasketExitFacet is DiamondReentrancyGuard, IVaipakamErrors {
    /// @notice A basket entry was called for a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice Declared identically on `StandingInstructionFacet` and
    ///         `ExitInstructionFacet` (one topic): an instruction could not
    ///         run and changed nothing. Reasons are the `SKIP_*` list in
    ///         `LibStandingInstructions`.
    /// @custom:event-category informational/notification
    event StandingInstructionSkipped(
        uint256 indexed loanId, uint8 indexed instruction, uint8 reason, uint256 missing, address caller
    );

    /// @notice An exit run on a basket loan went ahead. The legs sold are
    ///         stated by one `BasketLegSold` each, any legs returned on a
    ///         close by one `BasketLegReturned` each, and the division of the
    ///         proceeds by `BasketRepaySettled` (kind 6 close, 7 reduce).
    /// @param form     1 close, 2 reduce (`LibVaipakam.EXIT_FORM_*`).
    /// @param hfBefore The basket health factor before (1e18).
    /// @param hfAfter  After, on a reduce (1e18); 0 on a close.
    /// @param levelHf  The holder's level.
    /// @param targetHf The holder's target (the figure a reduce is sized to).
    /// @param need     What the sale had to raise, in the lending asset.
    /// @param caller   Who ran it (receives nothing).
    /// @param waitOff  The holder had switched the calm wait off.
    /// @param calm     The calm rule's answer over the legs, the worst read:
    ///                 0 calm, 1 a checkpoint missing, 2 moving.
    /// @param onePriceSource The run rested on the primary price alone, the
    ///                 cross-check source's announced silence being open.
    /// @custom:event-category state-change/loan-mutation
    event BasketExitRun(
        uint256 indexed loanId,
        address indexed holder,
        uint8 form,
        uint256 hfBefore,
        uint256 hfAfter,
        uint64 levelHf,
        uint64 targetHf,
        uint256 need,
        address caller,
        bool waitOff,
        uint8 calm,
        bool onePriceSource
    );

    /// @dev The exit instruction's number on `StandingInstructionSkipped`,
    ///      `ExitInstructionFacet`'s own.
    uint8 private constant INSTRUCTION_EXIT = LibStandingInstructions.INSTRUCTION_EXIT;

    // ─── Executors (permissionless) ──────────────────────────────────

    /**
     * @notice Close basket loan `loanId` from its legs on the holder's exit
     *         instruction: below the level, sell the legs in the chain's
     *         order, each under the holder's tolerance, for the whole debt
     *         (the lender's due plus the treasury's share) and no further;
     *         what is left of every leg goes in kind to the holder's vault,
     *         and the loan closes through the one full settlement. The
     *         caller receives nothing. A caller on the sanctions list is
     *         refused (PLT-066), the holder included; a flagged holder's
     *         instruction still runs when anyone else sends it.
     * @param q          One quote and one failover try-list per leg, in the
     *                   plan's order (`BasketExitPlanFacet.previewBasketExit`).
     * @param validUntil The caller's deadline.
     * @custom:preview previewBasketExit
     */
    function runBasketExit(uint256 loanId, BasketSaleFacet.LegQuotes calldata q, uint64 validUntil)
        external
        nonReentrant
    {
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibTiming.requireDeadline(validUntil);
        (LibVaipakam.Borrowing storage br, LibVaipakam.Loan storage loan, address holder) =
            _openForRun(loanId, LibVaipakam.EXIT_FORM_CLOSE);
        BasketExitPlanFacet.RunPlan memory p = _plan(loanId, holder, br.exitLive);
        if (p.skip != 0) {
            emit StandingInstructionSkipped(loanId, INSTRUCTION_EXIT, p.skip, 0, msg.sender);
            return;
        }
        uint64 level = br.exitLive.levelHf;
        if (p.hf >= level) revert ExitInstructionFacet.ExitHealthAtOrAboveLevel(loanId, p.hf, level);
        _requireHolderMaySell(loan, holder);
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        LibConsolidation.consolidateToHolder(loanId, true, LibConsolidation.Ctx.Tier2CloseOut);
        uint256 need = p.need;
        uint256 proceeds = LibBasketHolderStep.sell(loanId, need, p.tolerance, LibBasketSale.KIND_EXIT_CLOSE, true, q);
        LibBasketHolderStep.emitSettled(
            loanId, LibBasketSale.KIND_EXIT_CLOSE, holder, LibBasketHolderStep.settleFull(loanId, proceeds)
        );
        emit BasketExitRun(
            loanId,
            holder,
            LibVaipakam.EXIT_FORM_CLOSE,
            p.hf,
            0,
            level,
            br.exitLive.targetHf,
            need,
            msg.sender,
            br.exitLive.actInFastMarket,
            p.calm,
            p.onePriceSource
        );
    }

    /**
     * @notice Reduce basket loan `loanId` from its legs on the holder's exit
     *         instruction: below the level, sell in the chain's leg order the
     *         least that brings the basket's health factor to the holder's
     *         target (`LibBasketHolderStep.reduceNeed`, each leg at the
     *         holder's tolerance), at least the loan's smallest partial
     *         repayment, and keep the loan open. Each leg sold must leave the
     *         health factor no lower, and the settlement holds it to what it
     *         was before. A target no sale short of a close reaches reverts
     *         `BasketExitTargetUnreachable`: a reduce never closes. At most
     *         once per configured interval. The caller receives nothing. A
     *         caller on the sanctions list is refused, as on {runBasketExit}.
     * @param q          One quote and one failover try-list per leg, in the
     *                   plan's order (`BasketExitPlanFacet.previewBasketExit`).
     * @param validUntil The caller's deadline.
     * @custom:preview previewBasketExit
     */
    function runBasketReduce(uint256 loanId, BasketSaleFacet.LegQuotes calldata q, uint64 validUntil)
        external
        nonReentrant
    {
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (LibVaipakam.Borrowing storage br, LibVaipakam.Loan storage loan, address holder) =
            _openForRun(loanId, LibVaipakam.EXIT_FORM_REDUCE);
        LibVaipakam.LoanRunState storage run = s.loanRunState[loanId];
        if (run.lastReduceAt != 0) {
            uint256 nextAt = uint256(run.lastReduceAt) + LibStandingInstructions.cfgInterval(s);
            if (block.timestamp < nextAt) revert ExitInstructionFacet.ExitReduceTooSoon(loanId, nextAt);
        }
        BasketExitPlanFacet.RunPlan memory p = _plan(loanId, holder, br.exitLive);
        if (p.skip != 0) {
            emit StandingInstructionSkipped(loanId, INSTRUCTION_EXIT, p.skip, 0, msg.sender);
            return;
        }
        LibVaipakam.ExitSettings memory st = br.exitLive;
        if (p.hf >= st.levelHf) revert ExitInstructionFacet.ExitHealthAtOrAboveLevel(loanId, p.hf, st.levelHf);
        _requireHolderMaySell(loan, holder);
        if (!loan.allowsPartialRepay) revert SwapToRepayPartialFacet.PartialRepayNotAllowed();
        LibRefinanceRequest.assertNone(loanId);
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        if (p.refusal.length != 0) _revertWith(p.refusal);
        uint256 need = p.need;
        uint256 healthBefore = LibRepayHealth.current(loan);
        run.lastReduceAt = uint64(block.timestamp);
        uint256 proceeds =
            LibBasketHolderStep.sell(loanId, need, p.tolerance, LibBasketSale.KIND_EXIT_REDUCE, false, q);
        LibBasketHolderStep.emitSettled(
            loanId, LibBasketSale.KIND_EXIT_REDUCE, holder, LibBasketHolderStep.settlePartial(loanId, proceeds, healthBefore)
        );
        (uint256 hfAfter,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        // Measured second check: the booked reduce must reach the target, or
        // the whole step (and its cooldown) is undone.
        if (hfAfter < st.targetHf) {
            revert IBasketSaleEvents.BasketExitTargetUnreachable(loanId, hfAfter, st.targetHf);
        }
        emit BasketExitRun(
            loanId,
            holder,
            LibVaipakam.EXIT_FORM_REDUCE,
            p.hf,
            hfAfter,
            st.levelHf,
            st.targetHf,
            need,
            msg.sender,
            st.actInFastMarket,
            p.calm,
            p.onePriceSource
        );
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev The checks every run makes before it is planned, as on the
    ///      single-asset exit: a basket loan, the instruction of `form` in
    ///      force (a waiting change whose time has come is applied first),
    ///      Active and inside its repayment window, an ERC-20 lending asset
    ///      that is liquid, and a live order on the collateral gives way or
    ///      refuses ({LibLiveOrder}).
    function _openForRun(uint256 loanId, uint8 form)
        private
        returns (LibVaipakam.Borrowing storage br, LibVaipakam.Loan storage loan, address holder)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        loan = s.loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        uint256 b = LibBorrowing.current(s, loanId);
        br = s.borrowings[b];
        if (b == 0) revert ExitInstructionFacet.ExitInstructionNotSet(loanId, form);
        LibStandingInstructions.promoteExit(s, b, br);
        if (br.exitLive.form != form) revert ExitInstructionFacet.ExitInstructionNotSet(loanId, form);
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        if (block.timestamp > LibLoanClock.graceEnd(loan)) revert ExitInstructionFacet.ExitWindowClosed(loanId);
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20
                || loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) revert ExitInstructionFacet.ExitInstructionNotOffered(loanId);
        holder = br.owner;
        LibLiveOrder.makeWay(loanId, LibStandingInstructions.exitStep(form), holder);
    }

    /// @dev The holder's own sale's position checks, for the instruction's
    ///      holder: not Held (#3887) and not on the lender side.
    function _requireHolderMaySell(LibVaipakam.Loan storage loan, address holder) private view {
        LibProtectedAccount.requirePositionNotHeld(holder);
        LibAuth.requireNotLenderSide(loan, holder);
    }

    /// @dev The plan, read through `BasketExitPlanFacet` (the preview's own
    ///      read, so the two cannot disagree).
    function _plan(uint256 loanId, address holder, LibVaipakam.ExitSettings memory st)
        private
        view
        returns (BasketExitPlanFacet.RunPlan memory)
    {
        return abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeCall(BasketExitPlanFacet.planBasketExit, (loanId, holder, st)), bytes4(0)
            ),
            (BasketExitPlanFacet.RunPlan)
        );
    }

    /// @dev Revert with `reason`, an ABI-encoded custom error.
    function _revertWith(bytes memory reason) private pure {
        assembly ("memory-safe") {
            revert(add(reason, 0x20), mload(reason))
        }
    }
}
