// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLiveOrder} from "./LibLiveOrder.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibRepayHealth} from "./LibRepayHealth.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibFallback} from "./LibFallback.sol";
import {LibRefinanceRequest} from "./LibRefinanceRequest.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibVPFIDiscount} from "./LibVPFIDiscount.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {SwapToRepayPartialFacet} from "../facets/SwapToRepayPartialFacet.sol";

/**
 * @title  LibPartialSwapPlan
 * @author Vaipakam Developer Team
 * @notice The ONE sizing rule for a partial swap-to-repay (#3186):
 *         `SwapToRepayPartialFacet` books by it and
 *         `SwapToRepayFacet.previewSwapToRepayPartial` reports it, so the
 *         preview and the sale cannot disagree on how proceeds are applied or
 *         on when the sale is refused.
 */
library LibPartialSwapPlan {
    /// @notice Why proceeds of a partial sale are refused, or `None`, in the
    ///         entry's order.
    enum Refusal {
        None,
        Short,
        RetiresFullPrincipal,
        BelowMinimum
    }

    /// @notice How a partial swap-to-repay applies its proceeds.
    /// @param interest      The interest charged: the accrual since the last
    ///        restart net of periodic interest already settled, plus `lateFee`.
    /// @param lateFee       Past the due date, the late fee on `principal`.
    /// @param principal     The principal retired.
    /// @param treasuryShare The treasury's share of `interest`, before any
    ///        lender yield-fee discount.
    /// @param lenderShare   The lender position's share of `interest`, before
    ///        that discount; open seller claims are paid from it first.
    struct Plan {
        uint256 interest;
        uint256 lateFee;
        uint256 principal;
        uint256 treasuryShare;
        uint256 lenderShare;
    }

    /// @notice What a partial swap-to-repay would book for a sale now.
    /// @param refusal            Empty, or the ABI-encoded error the entry
    ///        raises for a sale delivering `expectedProceeds`.
    /// @param expectedProceeds   The sale's output at the oracle price.
    /// @param minProceeds        The least the sale may deliver: the expected
    ///        output less the route's slippage cap.
    /// @param plan               The legs at `expectedProceeds`.
    /// @param borrowerRemainder  What is left of `expectedProceeds` after the
    ///        interest and the principal retired; held for the borrower
    ///        position, never paid to a wallet.
    /// @param remainingPrincipal The principal left after `plan.principal`.
    ///        The loan's term and due date do not change.
    /// @param principalAtMin     The principal a sale delivering exactly
    ///        `minProceeds` would retire, or zero when that sale is refused.
    ///        Stated also where the sale at `expectedProceeds` is refused.
    /// @param discountMayApply   True when the treasury share is not zero and
    ///        the lender position's holder qualifies for a yield-fee discount,
    ///        which moves part of it to the lender side at the sale.
    struct Preview {
        bytes refusal;
        uint256 expectedProceeds;
        uint256 minProceeds;
        Plan plan;
        uint256 borrowerRemainder;
        uint256 remainingPrincipal;
        uint256 principalAtMin;
        bool discountMayApply;
    }

    /// @notice The legs a sale delivering `proceeds` books on `loan` now:
    ///         interest first, then principal and, past the due date, the
    ///         late fee on that principal together (`principal : lateFee =
    ///         BPS : lateFeeBps`), so retiring the principal in parts owes
    ///         what retiring it whole would. Periodic interest already settled
    ///         is credited (#1191).
    /// @return why          The refusal, or `None`.
    /// @return segmentGross The accrual segment's gross, for the restart.
    /// @return p            The legs.
    function plan(LibVaipakam.Loan storage loan, uint256 proceeds)
        internal
        view
        returns (Refusal why, uint256 segmentGross, Plan memory p)
    {
        segmentGross = LibEntitlement.accruedInterestToTime(loan, block.timestamp);
        (uint256 accrued, ) = LibEntitlement.splitSettledInterest(loan, segmentGross);
        if (proceeds < accrued) return (Refusal.Short, segmentGross, p);
        p.principal = ((proceeds - accrued) * LibVaipakam.BASIS_POINTS)
            / (LibVaipakam.BASIS_POINTS + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
        if (p.principal == 0) return (Refusal.Short, segmentGross, p);
        p.lateFee = LibVaipakam.lateFeeOnPrincipal(loan, p.principal, block.timestamp);
        p.interest = accrued + p.lateFee;
        (p.treasuryShare, p.lenderShare) = LibEntitlement.splitTreasury(loan, p.interest);
        // #921 — a "partial" that retires the whole principal goes through the
        // full close-out instead.
        if (p.principal >= loan.principal) return (Refusal.RetiresFullPrincipal, segmentGross, p);
        if (p.principal < minPrincipal(loan)) return (Refusal.BelowMinimum, segmentGross, p);
    }

    /// @notice The least principal a partial sale on `loan` may retire: the
    ///         asset's minimum share of the principal, rounded down, at least
    ///         one unit. The one figure {plan} and the direct partial
    ///         repayment refuse under and a step that sizes itself starts
    ///         from.
    function minPrincipal(LibVaipakam.Loan storage loan) internal view returns (uint256 least) {
        least = (loan.principal * LibVaipakam.storageSlot().assetRiskParams[loan.principalAsset].minPartialBps)
            / LibVaipakam.BASIS_POINTS;
        if (least == 0) least = 1;
    }

    /// @notice The error the entry raises for `r`, ABI-encoded; empty for
    ///         `None`. The previews report it and {revertFor} raises it.
    function encoded(Refusal r) internal pure returns (bytes memory) {
        if (r == Refusal.None) return "";
        if (r == Refusal.Short) return abi.encodeWithSelector(IVaipakamErrors.InsufficientProceeds.selector);
        if (r == Refusal.RetiresFullPrincipal) {
            return abi.encodeWithSelector(SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal.selector);
        }
        return abi.encodeWithSelector(SwapToRepayPartialFacet.InsufficientPartialAmount.selector);
    }

    /// @notice Revert with the error the entry raises for `r`; return when
    ///         `r` is `None`.
    function revertFor(Refusal r) internal pure {
        LibRevert.bubble(encoded(r));
    }

    /// @notice What a partial swap-to-repay of `collateralAmount` on `loanId`
    ///         would book now, at the expected proceeds and at the slippage
    ///         floor. Loan-level only: who may run it (the borrower position's
    ///         manager, not the lender side, not a Held account) is not
    ///         covered. The post-sale health check is, at the expected
    ///         proceeds.
    function preview(uint256 loanId, uint256 collateralAmount) internal view returns (Preview memory p) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        p.refusal = singleRefusal(loanId, loan, collateralAmount);
        if (p.refusal.length != 0) return p;
        p.expectedProceeds = LibFallback.expectedSwapOutput(
            address(this), LibLoanCollateral.asset(loan), loan.principalAsset, collateralAmount
        );
        p.minProceeds = (p.expectedProceeds * (LibVaipakam.BASIS_POINTS - LibVaipakam.cfgMaxSwapToRepaySlippageBps()))
            / LibVaipakam.BASIS_POINTS;
        // Judged by itself, before the refusal below: a sale refused at the
        // expected proceeds may still be admitted at the floor.
        (Refusal why, , Plan memory atMin) = plan(loan, p.minProceeds);
        if (why == Refusal.None) p.principalAtMin = atMin.principal;
        (why, , p.plan) = plan(loan, p.expectedProceeds);
        p.refusal = encoded(why);
        if (why != Refusal.None) return p;
        p.borrowerRemainder = p.expectedProceeds - p.plan.interest - p.plan.principal;
        p.remainingPrincipal = loan.principal - p.plan.principal;
        p.refusal = healthRefusal(
            LibRepayHealth.current(loan),
            LibRepayHealth.singleAt(loan, LibLoanCollateral.amount(loan) - collateralAmount, p.remainingPrincipal, 0)
        );
        p.discountMayApply =
            p.plan.treasuryShare != 0 &&
            LibVPFIDiscount.lenderYieldFeeEligible(loan, LibPositionNFT.ownerOf(loan.lenderTokenId));
    }

    /// @notice The refusal, encoded, of a partial repayment from collateral that
    ///         takes {LibRepayHealth}'s figure from `before` to `afterwards`,
    ///         or empty where it is no lower.
    function healthRefusal(uint256 before, uint256 afterwards) internal pure returns (bytes memory) {
        if (afterwards >= before) return "";
        return abi.encodeWithSelector(
            SwapToRepayPartialFacet.PartialSwapWorsensHealthFactor.selector, before, afterwards
        );
    }

    /// @notice Refuse as {healthRefusal} answers.
    function requireHealthKept(uint256 before, uint256 afterwards) internal pure {
        if (healthRefusal(before, afterwards).length == 0) return;
        revert SwapToRepayPartialFacet.PartialSwapWorsensHealthFactor(before, afterwards);
    }

    /// @notice Why selling `amount` of a one-asset loan's collateral to repay
    ///         part of it is refused now whoever asks, ABI-encoded, or empty.
    ///         The step raises it ({LibRevert.bubble}) and {preview} reports
    ///         it. Who may ask (the borrower position's holder, not Held, not
    ///         the lender side) is the step's own check.
    function singleRefusal(uint256 loanId, LibVaipakam.Loan storage loan, uint256 amount)
        internal
        view
        returns (bytes memory why)
    {
        if (
            LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20 ||
            loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) return abi.encodeWithSelector(SwapToRepayPartialFacet.UnsupportedLoanShape.selector);
        why = _loanRefusal(loanId, loan, true);
        if (why.length == 0 && (amount == 0 || amount > LibLoanCollateral.amount(loan))) {
            why = abi.encodeWithSelector(IVaipakamErrors.InvalidAmount.selector);
        }
    }

    /// @notice {singleRefusal} for a basket loan's holder steps: the whole
    ///         debt, or with `inPart` a part of it. The legs were admitted
    ///         guard-priced at the opening and each sale reads its own price,
    ///         so nothing is asked of them here.
    function basketRefusal(uint256 loanId, LibVaipakam.Loan storage loan, bool inPart)
        internal
        view
        returns (bytes memory)
    {
        return _loanRefusal(loanId, loan, inPart);
    }

    /// @dev What every repayment from collateral asks of the loan: no live
    ///      order holding the collateral, Active, a liquid ERC-20 lending
    ///      asset and inside grace; and of a repayment in part, no live
    ///      refinance request and the lender's consent to part payments.
    function _loanRefusal(uint256 loanId, LibVaipakam.Loan storage loan, bool inPart)
        private
        view
        returns (bytes memory)
    {
        if (LibLiveOrder.stops(loanId, LibLiveOrder.OrderEnd.RepaidFromCollateral, address(0))) {
            return abi.encodeWithSelector(IVaipakamErrors.IntentPending.selector, loanId);
        }
        if (inPart) {
            uint256 requestId = LibRefinanceRequest.live(loanId);
            if (requestId != 0) {
                return abi.encodeWithSelector(IVaipakamErrors.RefinanceRequestOpen.selector, loanId, requestId);
            }
        }
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            return abi.encodeWithSelector(IVaipakamErrors.InvalidLoanStatus.selector);
        }
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) return abi.encodeWithSelector(SwapToRepayPartialFacet.UnsupportedLoanShape.selector);
        if (inPart && !loan.allowsPartialRepay) {
            return abi.encodeWithSelector(SwapToRepayPartialFacet.PartialRepayNotAllowed.selector);
        }
        if (block.timestamp > LibLoanClock.graceEnd(loan)) {
            return abi.encodeWithSelector(SwapToRepayPartialFacet.RepaymentPastGracePeriod.selector);
        }
        return "";
    }
}
