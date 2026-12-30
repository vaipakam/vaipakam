// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibLiquidationForm} from "../libraries/LibLiquidationForm.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";
import {LiquidationFormFacet} from "./LiquidationFormFacet.sol";

/**
 * @title BasketReduceSaleFacet
 * @author Vaipakam Developer Team
 * @notice The leg sales of a basket liquidation that brings the loan back:
 *         sell the legs for the part of the debt the loan's form gives, book
 *         it once and leave the loan open. It never closes a loan: which form
 *         a liquidation takes is decided before anything is sold
 *         ({ILiquidationForm.liquidationForm}), and a part sale that cannot
 *         stand is undone.
 * @dev Part of the Diamond Standard (EIP-2535). Split off `BasketSaleFacet`
 *      along the seam between the step that leaves the loan open and the
 *      steps that close it. Both sell through `LibBasketLegSale` and plan
 *      through `LibBasketSale`, never a copy; the proceeds are booked by
 *      `LiquidationFormFacet.bookPartSale`, as a one-asset loan's are.
 *
 *      TRUST MODEL: the mutator is `address(this)`-gated and carries no
 *      reentrancy guard of its own: its one caller is the basket liquidation
 *      entry, which holds the Diamond guard.
 *
 *      Refreshed together with `BasketSaleFacet`, `BasketReduceFacet`,
 *      `BasketLiquidationFacet` and `LiquidationFormFacet`.
 */
contract BasketReduceSaleFacet is IVaipakamErrors, IBasketSaleEvents {
    /// @notice The caller's quotes do not match the basket's legs (one per
    ///         leg, in the plan's order).
    error BasketQuoteCount(uint256 loanId, uint256 given, uint256 legs);

    /// @notice A basket sale was asked for on a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    // ─── Mutator (Diamond-internal) ──────────────────────────────────────

    /**
     * @notice Bring basket loan `loanId` back: sell the legs, in the plan's
     *         order and each under its own floor, to the need of `slice`
     *         ({LibBasketSale.planReduce}), then book the slice. No further
     *         leg is sold once the loan is at its target. The whole step is
     *         undone when a leg finds no route (`BasketLegSaleFailed`) or when
     *         the loan would not be at its target after it.
     * @dev Self-call only, from the basket liquidation entry, which holds the
     *      Diamond guard and has read the loan's form in this transaction.
     * @param loanId The basket loan.
     * @param slice  The part of the debt to pay (`Verdict.slice`).
     * @param target The health the loan is brought back to (`Verdict.target`).
     * @param quotes The quotes, in {LibBasketSale.planReduce}'s order.
     * @param keeper Who is paid the reward (none if sanctions-flagged).
     * @return proceeds What the leg sales raised.
     * @return o        How it was booked, and the health it left.
     */
    function reduceBasket(
        uint256 loanId,
        uint256 slice,
        uint256 target,
        BasketSaleFacet.LegQuotes calldata quotes,
        address keeper
    ) external returns (uint256 proceeds, LiquidationFormFacet.PartSaleOutcome memory o) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        // Both sides to their current holders first, inside this frame: a sale
        // the entry undoes and only records leaves the parties as they were.
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
        );
        LibBasketSale.Plan memory p = LibBasketSale.planReduce(loan, slice);
        if (quotes.quotes.length != p.legs.length || quotes.calls.length != p.legs.length) {
            revert BasketQuoteCount(loanId, quotes.quotes.length, p.legs.length);
        }

        LibBasketLegSale.Job memory j = LibBasketLegSale.Job({
            loanId: loanId,
            kind: uint8(ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation),
            keeper: keeper,
            expected: 0,
            reason: OutflowReason.LIQUIDATION,
            inKind: true,
            failed: address(0),
            raised: 0,
            assured: 0
        });
        proceeds = _sellLegs(j, loan, p, target, quotes);
        o = LiquidationFormFacet(address(this)).bookPartSale(
            LiquidationFormFacet.PartSale({
                loanId: loanId,
                slice: slice,
                need: p.need,
                proceeds: proceeds,
                rewardBps: LibBasketLegSale.callerRewardBps(j, p.bonusCapBps, proceeds),
                keeper: keeper,
                sold: 0,
                pledged: 0
            })
        );
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Sell each priced leg in the plan's order, re-sized against what is
    ///      still unraised, until the need is met or the loan is at its
    ///      target. That is read at the largest reward the plan reserved, so
    ///      it is the least health the step could leave.
    function _sellLegs(
        LibBasketLegSale.Job memory j,
        LibVaipakam.Loan storage loan,
        LibBasketSale.Plan memory p,
        uint256 target,
        BasketSaleFacet.LegQuotes calldata quotes
    ) private returns (uint256 proceeds) {
        uint256 interestDue = LibBasketSale.interestDue(loan);
        for (uint256 k; k < p.legs.length && proceeds < p.need; ++k) {
            LibBasketSale.LegPlan memory lp = p.legs[k];
            if (lp.pledged == 0 || lp.unpriced) continue;
            proceeds += LibBasketLegSale.sellPlanned(j, loan, lp, p.need, quotes.quotes[k], quotes.calls[k]);
            // A part sale never ends in kind, whatever the fallback gate says.
            if (j.failed != address(0)) revert BasketLegSaleFailed(j.loanId, j.failed);
            LibLiquidationForm.Division memory d =
                LibLiquidationForm.divide(loan, interestDue, proceeds, p.bonusCapBps);
            if (!d.covers) continue;
            (uint256 hf,,) = IBasketHealth(address(this)).basketHealthFactorOf(
                j.loanId, LibBasketSale.storedAmounts(loan), d.debtAfter
            );
            if (hf >= target) break;
        }
    }
}
