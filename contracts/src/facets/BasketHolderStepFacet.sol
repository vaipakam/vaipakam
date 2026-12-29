// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibBasketHolderStep} from "../libraries/LibBasketHolderStep.sol";
import {LibRepayHealth} from "../libraries/LibRepayHealth.sol";
import {LibPartialSwapPlan} from "../libraries/LibPartialSwapPlan.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";
import {BasketOpenSaleFacet} from "./BasketOpenSaleFacet.sol";
import {SwapToRepayPartialFacet} from "./SwapToRepayPartialFacet.sol";

/**
 * @title BasketHolderStepFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C3 — the public entries of the steps the borrower
 *         position's holder chooses on a basket loan (two or three ERC-20
 *         collateral legs): the swap-to-repay in full or in part (C3b), and
 *         later the exit runs. Each checks the same preconditions as its
 *         single-asset twin, sells the legs through
 *         `BasketOpenSaleFacet.sellBasketForHolder` (the chain's leg order,
 *         each leg under the holder's price bound, to need and no further, the
 *         per-leg health check on a step that leaves the loan open, the rest
 *         in kind on one that closes it) and settles the measured proceeds
 *         through the ONE swap-to-repay settlement the single-asset routes
 *         use (`SwapToRepaySettleFacet`). The single-asset entries keep
 *         refusing a basket by name (`BasketNotSupported`).
 *         Design: cash-out/designs/4537-basket-c3-plan.md, ruled in
 *         designs/notes/2026-12-20-basket-c3-rulings.md.
 * @dev Part of the Diamond Standard (EIP-2535). Its own facet because
 *      `BasketOpenStepFacet` (the periodic sale's entry) had no EIP-170 room
 *      for these. Pays nobody a reward or a fee; nothing goes to a wallet.
 */
contract BasketHolderStepFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice A basket entry was called for a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice What a holder's basket swap-to-repay would do now.
    /// @param need     What the sale must raise: the whole debt now (lender
    ///                 due plus the treasury's share) for the full step, the
    ///                 stated amount for the partial one.
    /// @param plan     The sale's plan: per leg in sale order its range, each
    ///                 under the swap-to-repay cap.
    /// @param hfBefore The basket health factor now (1e18).
    /// @param hfAfter  On the partial step, the health the sale would leave if
    ///                 each leg raises only its floor (1e18); 0 on the full.
    /// @param refusal  Why the step would be refused now, ABI-encoded, or
    ///                 empty: the loan's own state (a live order or, for a
    ///                 part, a live refinance request; not Active; part
    ///                 payments not allowed; past grace), the partial bounds (`InsufficientProceeds`,
    ///                 `PartialWouldRetireFullPrincipal`,
    ///                 `InsufficientPartialAmount`), the legs unable to raise
    ///                 the need (`BasketHolderSaleShort`) or a leg that would
    ///                 lower health (`BasketLegLowersHealth`). Who may run it
    ///                 (the borrower position's holder, not Held, not the
    ///                 lender side) is not covered.
    struct HolderPreview {
        uint256 need;
        LibBasketSale.Plan plan;
        uint256 hfBefore;
        uint256 hfAfter;
        bytes refusal;
    }

    /**
     * @notice #4537 C3b — repay basket loan `loanId` in full by selling its
     *         legs: in the chain's leg order, each leg only for what the debt
     *         still needs and each under the swap-to-repay cap, stopping once
     *         the whole debt (lender due plus the treasury's share of the
     *         interest and late fee) is raised. What is left of every leg
     *         goes in kind to the borrower position holder's vault; the
     *         proceeds close the loan through the one full settlement
     *         (`SwapToRepaySettleFacet.settleFullSwapProceeds`), the same as
     *         the single-asset `SwapToRepayFacet.swapToRepayFull`. Any
     *         proceeds above the debt are held for the borrower position.
     * @dev Same preconditions as the single-asset full route: the deadline,
     *      the borrower position's holder only, no live intent commit, Active,
     *      an ERC-20 lending asset that is liquid, the holder not Held and not
     *      the lender side, inside grace. Both sides are consolidated to their
     *      holders first. Emits one `BasketLegSold` per leg sold, one
     *      `BasketLegReturned` per leg returned and one `BasketRepaySettled`.
     * @param loanId     The basket loan.
     * @param q          One quote and one failover try-list per leg, in the
     *                   plan's order ({previewSwapToRepayBasket} with 0).
     * @param validUntil The caller's deadline (`LibTiming.requireDeadline`).
     * @custom:preview previewSwapToRepayBasket
     */
    function swapToRepayBasketFull(uint256 loanId, BasketSaleFacet.LegQuotes calldata q, uint64 validUntil)
        external
        nonReentrant
        whenNotPaused
    {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Loan storage loan = _holderLoan(loanId);
        _requireHolderStepOpen(loanId, loan, false);
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        LibConsolidation.consolidateToHolder(loanId, true, LibConsolidation.Ctx.Tier2CloseOut);
        uint256 proceeds = LibBasketHolderStep.sell(
            loanId,
            LibBasketHolderStep.fullNeed(loan),
            LibVaipakam.cfgMaxSwapToRepaySlippageBps(),
            LibBasketSale.KIND_SWAP_TO_REPAY_FULL,
            true,
            q
        );
        LibBasketHolderStep.emitSettled(
            loanId,
            LibBasketSale.KIND_SWAP_TO_REPAY_FULL,
            msg.sender,
            LibBasketHolderStep.settleFull(loanId, proceeds)
        );
    }

    /**
     * @notice #4537 C3b — repay `repayAmount` of basket loan `loanId` by
     *         selling its legs, the loan staying open: in the chain's leg
     *         order, each leg only for what is still unraised and each under
     *         the swap-to-repay cap, checking after every leg that the
     *         basket's health did not fall. The proceeds are booked by the
     *         single-asset partial rule (`LibPartialSwapPlan`: the interest
     *         due first, then principal, any rest held for the borrower
     *         position), and the basket's health read afterwards must not be
     *         below what it was before the sale.
     * @dev Same preconditions as the single-asset partial route: the
     *      deadline, the borrower position's holder only, no live intent
     *      commit or refinance request, Active, an ERC-20 lending asset that
     *      is liquid, the holder not Held and not the lender side, partial
     *      repayment allowed on the loan, inside grace. `repayAmount` is held
     *      to the same bounds as the proceeds (`InsufficientProceeds` below
     *      the interest due, `PartialWouldRetireFullPrincipal` at the whole
     *      principal, `InsufficientPartialAmount` below the asset's minimum);
     *      the measured proceeds, which may be a little above it, are held to
     *      them again. The borrower side is consolidated first.
     * @param loanId      The basket loan.
     * @param repayAmount What the sale must raise, in the lending asset.
     * @param q           One quote and one failover try-list per leg, in the
     *                    plan's order ({previewSwapToRepayBasket}).
     * @param validUntil  The caller's deadline.
     * @custom:preview previewSwapToRepayBasket
     */
    function swapToRepayBasketPartial(
        uint256 loanId,
        uint256 repayAmount,
        BasketSaleFacet.LegQuotes calldata q,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Loan storage loan = _holderLoan(loanId);
        _requireHolderStepOpen(loanId, loan, true);
        LibConsolidation.consolidateToHolder(loanId, false, LibConsolidation.Ctx.Tier2CloseOut);
        (LibPartialSwapPlan.Refusal why,,) = LibPartialSwapPlan.plan(loan, repayAmount);
        LibPartialSwapPlan.revertFor(why);
        uint256 healthBefore = LibRepayHealth.current(loan);
        uint256 proceeds = LibBasketHolderStep.sell(
            loanId,
            repayAmount,
            LibVaipakam.cfgMaxSwapToRepaySlippageBps(),
            LibBasketSale.KIND_SWAP_TO_REPAY_PARTIAL,
            false,
            q
        );
        LibBasketHolderStep.emitSettled(
            loanId,
            LibBasketSale.KIND_SWAP_TO_REPAY_PARTIAL,
            msg.sender,
            LibBasketHolderStep.settlePartial(loanId, proceeds, healthBefore)
        );
    }

    /**
     * @notice What a holder's basket swap-to-repay would do now:
     *         `repayAmount` 0 for {swapToRepayBasketFull}, else
     *         {swapToRepayBasketPartial} of that amount. Gives the need, the
     *         plan (the range each leg's quote must lie in), the basket health
     *         before and, on the partial step, after (each leg raising only
     *         its floor), and why the step would be refused, if it would.
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket. A leg the
     *      price reader cannot value reverts with the reader's own error.
     */
    function previewSwapToRepayBasket(uint256 loanId, uint256 repayAmount)
        external
        view
        returns (HolderPreview memory v)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        bool full = repayAmount == 0;
        v.refusal = LibPartialSwapPlan.basketRefusal(loanId, loan, !full);
        if (v.refusal.length != 0) return v;
        v.need = full ? LibBasketHolderStep.fullNeed(loan) : repayAmount;
        if (!full) {
            (LibPartialSwapPlan.Refusal why,,) = LibPartialSwapPlan.plan(loan, repayAmount);
            if (why != LibPartialSwapPlan.Refusal.None) {
                v.refusal = LibPartialSwapPlan.encoded(why);
                return v;
            }
        }
        v.plan = LibBasketSale.planHolder(loan, v.need, LibVaipakam.cfgMaxSwapToRepaySlippageBps());
        (v.hfBefore,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        uint256 raised;
        for (uint256 k; k < v.plan.legs.length; ++k) raised += v.plan.legs[k].floor;
        if (!v.plan.covered) {
            v.refusal = abi.encodeWithSelector(IBasketSaleEvents.BasketHolderSaleShort.selector, loanId, v.need, raised);
            return v;
        }
        if (full) return v;
        uint256[] memory amounts = LibBasketSale.storedAmounts(loan);
        uint256 hfPrev = v.hfBefore;
        raised = 0;
        v.hfAfter = v.hfBefore;
        for (uint256 k; k < v.plan.legs.length && raised < v.need; ++k) {
            LibBasketSale.LegPlan memory lp = v.plan.legs[k];
            if (lp.sell == 0) continue;
            amounts[lp.index] -= lp.sell;
            raised += lp.floor;
            v.hfAfter = LibBasketSale.holderHealthAfter(loan, amounts, raised);
            if (v.hfAfter < hfPrev) {
                v.refusal = abi.encodeWithSelector(
                    BasketOpenSaleFacet.BasketLegLowersHealth.selector, loanId, lp.asset, hfPrev, v.hfAfter
                );
                return v;
            }
            hfPrev = v.hfAfter;
        }
        // The legs sell whole units, so the least the sale delivers can be
        // more than was asked; the settlement judges that figure.
        (LibPartialSwapPlan.Refusal atLeast,, LibPartialSwapPlan.Plan memory pp) =
            LibPartialSwapPlan.plan(loan, raised);
        if (atLeast != LibPartialSwapPlan.Refusal.None) {
            v.refusal = LibPartialSwapPlan.encoded(atLeast);
            return v;
        }
        v.refusal = LibPartialSwapPlan.healthRefusal(
            LibRepayHealth.current(loan), LibRepayHealth.basketAt(loan, amounts, loan.principal - pp.principal, 0)
        );
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The basket loan a holder's step runs on, with the checks of who
    ///      may run it that come before anything else, as on the single-asset
    ///      routes: the borrower position's holder only, no live intent commit.
    function _holderLoan(uint256 loanId) private returns (LibVaipakam.Loan storage loan) {
        loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        // Borrower NFT ownership is the authority root (Codex round-1 PR
        // #390 P1 #3): only the position's holder spends its collateral.
        LibAuth.requireBorrowerNftOwner(loan);
        // T-090 v1.1 §5.8 — not while an intent commit holds the collateral.
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.RepaidFromCollateral, msg.sender);
    }

    /// @dev What the loan refuses whoever asks, by the rule the preview
    ///      reports ({LibPartialSwapPlan.basketRefusal}), then who may not run
    ///      a priced collateral step: a Held holder (#3887) and the lender
    ///      side.
    function _requireHolderStepOpen(uint256 loanId, LibVaipakam.Loan storage loan, bool inPart) private view {
        LibRevert.bubble(LibPartialSwapPlan.basketRefusal(loanId, loan, inPart));
        LibProtectedAccount.requirePositionNotHeld(msg.sender);
        LibAuth.requireNotLenderSide(loan, msg.sender);
    }
}
