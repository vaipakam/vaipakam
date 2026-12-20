// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibBasketSale} from "./LibBasketSale.sol";
import {LibBasketMath} from "./LibBasketMath.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibPartialSwapPlan} from "./LibPartialSwapPlan.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {NumeraireValueFacet} from "../facets/NumeraireValueFacet.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibSettlement} from "./LibSettlement.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {BasketSaleFacet} from "../facets/BasketSaleFacet.sol";
import {BasketOpenSaleFacet} from "../facets/BasketOpenSaleFacet.sol";
import {SwapToRepaySettleFacet} from "../facets/SwapToRepaySettleFacet.sol";

/**
 * @title  LibBasketHolderStep
 * @author Vaipakam Developer Team
 * @notice #4537 part C3 — the body every step that sells a basket loan's legs
 *         for its borrower position holder shares: the holder's own
 *         swap-to-repay (`BasketHolderStepFacet`) and the exit runs on the
 *         holder's instruction (`BasketExitFacet`). The sale is
 *         `BasketOpenSaleFacet.sellBasketForHolder` (the chain's leg order,
 *         each leg under the price bound given, to need and no further); the
 *         money is the ONE swap-to-repay settlement the single-asset routes
 *         use (`SwapToRepaySettleFacet`), fed the summed measured proceeds;
 *         one `BasketRepaySettled` states the division. Nothing here checks
 *         who may run a step: each entry does that before it calls in.
 */
library LibBasketHolderStep {
    /// @notice The whole debt now: what the full settlement will require
    ///         (the lender's due plus the treasury's share of the interest
    ///         and of any late fee, `LibSettlement`'s own plan).
    function fullNeed(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        LibSettlement.ERC20Settlement memory plan =
            LibSettlement.computeRepayment(loan, LibVaipakam.calculateLateFee(loan.id), block.timestamp);
        return plan.lenderDue + plan.treasuryShare;
    }

    /// @notice Sell `loanId`'s legs for `need`, each under `capBps`; `closes`
    ///         returns what is left of every leg in kind after the sale, else
    ///         each leg must leave the basket's health no lower. Returns the
    ///         summed measured proceeds, on the Diamond.
    function sell(
        uint256 loanId,
        uint256 need,
        uint256 capBps,
        uint8 kind,
        bool closes,
        BasketSaleFacet.LegQuotes calldata q
    ) internal returns (uint256) {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(BasketOpenSaleFacet.sellBasketForHolder, (loanId, need, capBps, kind, closes, q)),
                bytes4(0)
            ),
            (uint256)
        );
    }

    /// @notice Close the loan from `proceeds` by the one full settlement.
    function settleFull(uint256 loanId, uint256 proceeds)
        internal
        returns (SwapToRepaySettleFacet.RepaySettled memory)
    {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SwapToRepaySettleFacet.settleFullSwapProceeds, (loanId, proceeds)), bytes4(0)
            ),
            (SwapToRepaySettleFacet.RepaySettled)
        );
    }

    /// @notice Book `proceeds` by the one partial settlement, the basket's
    ///         health afterwards held to `hfBefore` at least.
    function settlePartial(uint256 loanId, uint256 proceeds, uint256 hfBefore)
        internal
        returns (SwapToRepaySettleFacet.RepaySettled memory)
    {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SwapToRepaySettleFacet.settleBasketPartialProceeds, (loanId, proceeds, hfBefore)),
                bytes4(0)
            ),
            (SwapToRepaySettleFacet.RepaySettled)
        );
    }

    /// @notice State the division of a holder's sale, naming the borrower
    ///         position holder it ran for.
    function emitSettled(uint256 loanId, uint8 kind, address holder, SwapToRepaySettleFacet.RepaySettled memory r)
        internal
    {
        emit IBasketSaleEvents.BasketRepaySettled(
            loanId, kind, r.proceeds, r.principal, r.interest, r.lenderPaid, r.treasuryShare, r.borrowerSurplus, holder
        );
    }

    /// @dev Working figures of `reduceNeed`'s walk, 1e18 numeraire.
    struct Walk {
        uint256 cover;
        uint256 debt;
        uint256 g;
        uint256 tg;
        uint256 sold;
    }

    /**
     * @notice #4537 C3c — what an exit reduce on basket `loan` must raise to
     *         bring its health factor to `target`, each leg sold under the
     *         price bound `tolBps`. The one sizing rule the run and its
     *         preview read.
     * @dev The chain sizes it over its own leg order (`LibBasketSale.order`,
     *      the order the sale walks), on part A2's one valuation: the health
     *      factor is the legs' value each times its own stamped line, over
     *      the debt's value, so selling value `v` of a leg with line `λ` takes
     *      `v·λ` off the cover and, at the floor, retires at least `v·g` of
     *      the debt, `g = (BPS - tolBps) / (BPS + lateFeeBps)` (the holder
     *      split, `LibBasketSale.holderHealthAfter`: interest first, the late
     *      fee taken off the whole). A leg whose sale cannot raise health
     *      (`λ ≥ g·hf`) refuses the step by name (`BasketLegLowersHealth`);
     *      a leg that reaches the target sells `v = (T·D − C) / (T·g − λ)`
     *      and no further leg is sold; a leg that cannot reach it alone is
     *      sold whole and the next one is sized. The need is that value at
     *      the floor, in the lending asset, raised to the loan's smallest
     *      partial repayment (the interest due plus the asset's minimum
     *      principal). When every leg is not enough, or the need would retire
     *      the whole principal, the step refuses
     *      (`BasketExitTargetUnreachable`): a reduce never closes.
     * @param loan   The basket loan.
     * @param target The health factor to reach (1e18).
     * @param tolBps The price bound each leg's sale is floored at.
     * @return need    What the sale must raise, in the lending asset.
     * @return hf      The basket health factor now (1e18).
     * @return refusal Why the reduce cannot run, ABI-encoded, or empty.
     */
    function reduceNeed(LibVaipakam.Loan storage loan, uint256 target, uint256 tolBps)
        internal
        view
        returns (uint256 need, uint256 hf, bytes memory refusal)
    {
        Walk memory w;
        (hf, w.cover, w.debt) = IBasketHealth(address(this)).basketHealthFactor(loan.id);
        if (hf >= target) return (0, hf, "");
        uint256 debtValue = w.debt;
        uint256 bps = LibVaipakam.BASIS_POINTS;
        w.g = Math.mulDiv(bps - tolBps, 1e18, bps + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
        w.tg = Math.mulDiv(target, w.g, 1e18);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        (uint8[] memory ord,) = LibBasketSale.order(legs, loan.principalAsset);
        LibVaipakam.BasketLegStamp[] storage stamps = LibVaipakam.storageSlot().loanBasketLegStamps[loan.id];
        bool reached;
        for (uint256 k; k < ord.length && !reached; ++k) {
            LibVaipakam.BasketLeg memory leg = legs[ord[k]];
            if (leg.amount == 0) continue;
            uint256 line = uint256(stamps[ord[k]].liquidationLineBps) * 1e18 / bps;
            uint256 hfNow = LibBasketMath.healthFactor(w.cover, w.debt);
            uint256 value = NumeraireValueFacet(address(this)).getNumeraireValue(leg.asset, leg.amount, false);
            if (line * 1e18 >= w.g * hfNow) {
                // Selling any of this leg leaves health no higher.
                uint256 retired = Math.mulDiv(value, w.g, 1e18);
                return (
                    0,
                    hf,
                    abi.encodeWithSelector(
                        BasketOpenSaleFacet.BasketLegLowersHealth.selector,
                        loan.id,
                        leg.asset,
                        hfNow,
                        LibBasketMath.healthFactor(
                            w.cover - Math.mulDiv(value, line, 1e18), w.debt > retired ? w.debt - retired : 0
                        )
                    )
                );
            }
            if (w.tg > line) {
                uint256 v = Math.mulDiv(
                    Math.mulDiv(target, w.debt, 1e18, Math.Rounding.Ceil) - w.cover,
                    1e18,
                    w.tg - line,
                    Math.Rounding.Ceil
                );
                if (v <= value) {
                    w.sold += v;
                    reached = true;
                    continue;
                }
            }
            w.sold += value;
            uint256 off = Math.mulDiv(value, w.g, 1e18);
            if (off >= w.debt) break;
            w.cover -= Math.mulDiv(value, line, 1e18);
            w.debt -= off;
        }
        if (reached) {
            // The leg value sold, at the floor, in lending-asset units.
            need = Math.mulDiv(
                Math.mulDiv(w.sold, bps - tolBps, bps, Math.Rounding.Ceil),
                LibEntitlement.currentBorrowBalanceOf(loan),
                debtValue,
                Math.Rounding.Ceil
            );
            need = Math.max(need, leastPartial(loan));
            (LibPartialSwapPlan.Refusal why,,) = LibPartialSwapPlan.plan(loan, need);
            if (why == LibPartialSwapPlan.Refusal.None) return (need, hf, "");
        }
        return (
            0,
            hf,
            abi.encodeWithSelector(IBasketSaleEvents.BasketExitTargetUnreachable.selector, loan.id, hf, target)
        );
    }

    /// @notice The smallest partial repayment `loan` admits now: the interest
    ///         due, then the asset's minimum principal (at least one unit) with
    ///         the late fee on it (`LibPartialSwapPlan`'s bounds).
    function leastPartial(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        (uint256 accrued,) = LibEntitlement.splitSettledInterest(
            loan, LibEntitlement.accruedInterestToTime(loan, block.timestamp)
        );
        uint256 minPartial = Math.max(
            1,
            Math.mulDiv(
                loan.principal,
                LibVaipakam.storageSlot().assetRiskParams[loan.principalAsset].minPartialBps,
                LibVaipakam.BASIS_POINTS,
                Math.Rounding.Ceil
            )
        );
        return accrued
            + Math.mulDiv(
                minPartial,
                LibVaipakam.BASIS_POINTS + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp),
                LibVaipakam.BASIS_POINTS,
                Math.Rounding.Ceil
            );
    }
}
