// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";
import {BasketOpenSaleFacet} from "./BasketOpenSaleFacet.sol";

/**
 * @title BasketOpenStepFacet
 * @author Vaipakam Developer Team
 * @notice #4537 part C3 — the public entries of the steps that sell a basket
 *         loan's legs and leave the loan open (two or three ERC-20 collateral
 *         legs): the periodic interest sale (C3a), and later the holder's
 *         swap-to-repay and exit runs. Each checks its own preconditions, the
 *         same ones as its single-asset twin, then sells through
 *         `BasketOpenSaleFacet` (the chain's leg order, the one basket floor
 *         per leg, sell to need, the per-leg health check). The single-asset
 *         entries keep refusing a basket by name (`BasketNotSupported`).
 * @dev Part of the Diamond Standard (EIP-2535).
 */
contract BasketOpenStepFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @notice A basket loan's period was closed by selling its legs.
    /// @param loanId        The loan.
    /// @param periodEndAt   The boundary of the period it closed.
    /// @param shortfall     What the period was short at that boundary.
    /// @param proceeds      Everything the leg sales raised, measured.
    /// @param lenderPaid    What the interest booking credited to the lender side.
    /// @param settlerBonus  The caller's one reward.
    /// @param handlingFee   The handling fee to the treasury.
    /// @param treasuryInterest The treasury's share of the interest the sale paid.
    /// @param borrowerExtra What was held for the borrower position.
    ///        proceeds = lenderPaid + settlerBonus + handlingFee
    ///        + treasuryInterest + borrowerExtra.
    /// @param settler       Who ran it.
    /// @custom:event-category state-change/loan-mutation
    event BasketPeriodicInterestSettled(
        uint256 indexed loanId,
        uint256 periodEndAt,
        uint256 shortfall,
        uint256 proceeds,
        uint256 lenderPaid,
        uint256 settlerBonus,
        uint256 handlingFee,
        uint256 treasuryInterest,
        uint256 borrowerExtra,
        address indexed settler
    );

    /// @notice A basket entry was called for a loan that is not a basket.
    error NotABasketLoan(uint256 loanId);

    /// @notice What `settleBasketPeriodicInterest` would do now.
    /// @param due         Whether a periodic sale is due (the period's grace
    ///                    is over and it is short). When false nothing below
    ///                    is set; a just-stamp run may still close covered
    ///                    periods.
    /// @param plan        The sale's plan: the shortfall, the need, the
    ///                    reward cap, and per leg in sale order its range.
    /// @param hfBefore    The basket health factor now (1e18).
    /// @param hfAfter     The health the sale would leave if each leg raises
    ///                    only its floor (1e18).
    /// @param refusal     The sale's refusal by the per-leg health check,
    ///                    ABI-encoded (`BasketOpenSaleFacet.BasketLegLowersHealth`),
    ///                    or empty. A keeper skips a loan with a refusal: the
    ///                    period then follows the ordinary grace and default
    ///                    path.
    struct PeriodicPreview {
        bool due;
        LibBasketSale.Plan plan;
        uint256 hfBefore;
        uint256 hfAfter;
        bytes refusal;
    }

    /**
     * @notice Close the current period of basket loan `loanId`. When the
     *         period is fully paid it only closes the covered periods (no
     *         sale). Otherwise it sells the legs to the period's shortfall,
     *         in the chain's order and each under the one basket floor, books
     *         the proceeds through the one interest booking and advances the
     *         period once. The caller earns the single-asset periodic reward,
     *         counted once on the whole sale.
     * @dev Same preconditions as `RepayPeriodicFacet.settlePeriodicInterest`
     *      (`LibPeriodicInterest.openSettlement`); a sanctions-flagged
     *      caller is refused. Both sides are consolidated to their current
     *      holders before the sale.
     * @param loanId The basket loan.
     * @param q      One quote and one failover try-list per leg, in the plan's
     *               order ({previewBasketPeriodic}); may be empty when the
     *               period is fully paid.
     * @custom:preview previewBasketPeriodic
     */
    function settleBasketPeriodicInterest(uint256 loanId, BasketSaleFacet.LegQuotes calldata q)
        external
        nonReentrant
        whenNotPaused
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        (uint256 boundary, uint256 shortfall) = LibPeriodicInterest.openSettlement(loan, loanId);
        // The caller may earn a reward on a sale: a flagged wallet may not.
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        if (shortfall == 0) {
            LibPeriodicInterest.closeCoveredPeriods(loan, loanId, false);
            return;
        }
        LibFacet.crossFacetCall(abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0));
        BasketSaleFacet.BasketSaleOutcome memory out = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(BasketOpenSaleFacet.sellBasketPeriodic, (loanId, q, msg.sender)), bytes4(0)
            ),
            (BasketSaleFacet.BasketSaleOutcome)
        );
        LibPeriodicInterest.advanceCheckpoint(loan);
        emit BasketPeriodicInterestSettled(
            loanId,
            boundary,
            shortfall,
            out.proceeds,
            out.lenderPaid,
            out.keeperBonus,
            out.handlingFee,
            out.treasuryInterest,
            out.borrowerExtra,
            msg.sender
        );
    }

    /**
     * @notice What {settleBasketPeriodicInterest} would do now: whether a sale
     *         is due, its plan (the range each leg's quote must lie in), the
     *         basket health before and after (each leg raising only its
     *         floor), and `refusal`: what the entry refuses with now (the
     *         pause, or {LibPeriodicInterest.settleRefusal}), else the per-leg
     *         health refusal if the sale would meet one, else empty. `due`
     *         false with an empty `refusal` is a period that is fully paid:
     *         the entry only closes it.
     * @dev Reverts {NotABasketLoan} for a loan that is not a basket. A leg the
     *      price reader cannot value reverts with the reader's own error (the
     *      valuation fails closed), which names it.
     */
    function previewBasketPeriodic(uint256 loanId) external view returns (PeriodicPreview memory v) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
        v.refusal = LibPeriodicInterest.entryRefusal(loan, loanId);
        uint256 debt = LibForcedSalePlan.debtFor(loan, ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement);
        if (debt == 0) return v;
        v.due = true;
        v.plan = LibBasketSale.planFor(loan, debt);
        (v.hfBefore,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        uint256[] memory amounts = LibBasketSale.storedAmounts(loan);
        uint256 hfPrev = v.hfBefore;
        uint256 raised;
        v.hfAfter = v.hfBefore;
        for (uint256 k; k < v.plan.legs.length && raised < v.plan.need; ++k) {
            LibBasketSale.LegPlan memory lp = v.plan.legs[k];
            if (lp.sell == 0) continue;
            amounts[lp.index] -= lp.sell;
            raised += lp.floor;
            uint256 hf = LibBasketSale.periodicHealthAfter(loan, amounts, debt, raised, v.plan.bonusCapBps);
            if (hf < hfPrev) {
                // The pause, when it stands, is what the entry meets first.
                if (v.refusal.length == 0) v.refusal = abi.encodeWithSelector(
                    BasketOpenSaleFacet.BasketLegLowersHealth.selector, loanId, lp.asset, hfPrev, hf
                );
                v.hfAfter = hf;
                return v;
            }
            hfPrev = hf;
            v.hfAfter = hf;
        }
    }
}
