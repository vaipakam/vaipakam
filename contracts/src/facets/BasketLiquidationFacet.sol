// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFallbackGate} from "../libraries/LibFallbackGate.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";

/**
 * @title BasketLiquidationFacet
 * @notice #4537 part C2 — the close-out entries of a basket loan (two or
 *         three ERC-20 collateral legs): the ONE health-factor liquidation
 *         entry, where the chain (never the caller) picks the form, and the
 *         time-based default. Both sell through {BasketSaleFacet}, which sets
 *         the leg order, each leg's floor, sells to need and returns the rest
 *         in kind to the borrower position holder's vault, with one capped
 *         reward.
 * @dev The single-asset entries (`RiskFacet.triggerLiquidation`,
 *      `triggerPartialLiquidation`, `DefaultedFacet.triggerDefault` and the
 *      other liquidation routes) refuse a basket loan by name: each reads the
 *      loan's collateral through `LibLoanCollateral`, which reverts
 *      `BasketNotSupported(selector)` on a basket.
 *
 *      The form, by the basket health factor (part A2's {IBasketHealth}):
 *      - at or above 1: refused (`HealthFactorNotLow`);
 *      - below the closing line (0.90 by default, {setBasketClosingLine}):
 *        the loan closes by sale;
 *      - from the closing line up to 1, before the grace period ends: the
 *        reducing form (`BasketSaleFacet.reduceBasketOrClose`): it sells to
 *        the close factor's slice of the debt, checks the basket's health
 *        after every leg, and goes on to close in the same call when a leg
 *        sale would lower health, when health stays below 1, or when the
 *        slice cannot be booked as a partial. Past the grace period the loan
 *        is defaultable, so the entry closes instead.
 *
 *      A leg whose every route fails sends the whole loan to the in-kind
 *      close-out (part C4), by the same gate a single-asset terminal sale
 *      follows ({LibFallbackGate}, #3538): only when an earlier failed sale
 *      of the loan is at least `LibFallbackGate.MIN_SPAN` old. Until then the
 *      sale host undoes the whole step (`BasketLegSaleFailed`), and the entry
 *      records the failure, emits `ForcedSaleFacet.ForcedSaleFallbackDeferred`
 *      and returns with the loan open. `ForcedSalePreviewFacet.getFallbackGate`
 *      reports when the fallback opens, for a basket loan as for any other. A
 *      leg with no price has no sale to try and is outside the gate.
 */
contract BasketLiquidationFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl, IVaipakamErrors {
    /// @notice A basket loan closed by the liquidation entry.
    /// @param loanId       The loan.
    /// @param liquidator   Who ran it (paid the one capped reward).
    /// @param healthFactor The basket health factor that opened it (1e18).
    /// @param closingLine  The closing line in force (1e18).
    /// @param proceeds     Everything the leg sales raised, in the lending asset.
    /// @param escalated    Whether the reducing form went on to close it.
    /// @custom:event-category state-change/loan-mutation
    event BasketLiquidated(
        uint256 indexed loanId,
        address indexed liquidator,
        uint256 healthFactor,
        uint256 closingLine,
        uint256 proceeds,
        bool escalated
    );

    /// @notice A basket loan reduced by the liquidation entry and left open.
    /// @param loanId          The loan.
    /// @param liquidator      Who ran it (paid the reward).
    /// @param healthBefore    The basket health factor that opened it (1e18).
    /// @param healthAfter     The basket health factor it left (1e18, at least 1).
    /// @param proceeds        What the leg sales raised.
    /// @param principalRepaid The principal retired.
    /// @custom:event-category state-change/loan-mutation
    event BasketReduced(
        uint256 indexed loanId,
        address indexed liquidator,
        uint256 healthBefore,
        uint256 healthAfter,
        uint256 proceeds,
        uint256 principalRepaid
    );

    /// @notice A basket loan past its grace period closed by sale.
    /// @param loanId   The loan.
    /// @param caller   Who ran it (paid the one capped reward).
    /// @param proceeds Everything the leg sales raised, in the lending asset.
    /// @custom:event-category state-change/loan-mutation
    event BasketDefaulted(uint256 indexed loanId, address indexed caller, uint256 proceeds);

    /// @notice The basket closing line changed.
    /// @param oldBps The line before, basis points of a health factor of 1
    ///               (zero = it read as the default).
    /// @param newBps The line now.
    /// @param by     Who changed it.
    /// @custom:event-category informational/config
    event BasketClosingLineSet(uint16 oldBps, uint16 newBps, address indexed by);

    error InvalidLoan();
    error HealthFactorNotLow();
    error SequencerUnhealthy();
    error NotDefaultedYet();
    error NotABasketLoan(uint256 loanId);
    /// @notice A closing line outside its bounds.
    error BasketClosingLineOutOfRange(uint16 bps, uint16 min, uint16 max);

    // ─── Entries ─────────────────────────────────────────────────────────

    /**
     * @notice Liquidate basket loan `loanId` whose basket health factor is
     *         below 1. The chain picks the form from its health: below the
     *         closing line (or past the grace period) it closes the loan by
     *         selling the legs to need; from the line up to 1 it reduces the
     *         loan by the close factor's slice, going on to close in the same
     *         call when the reduce cannot restore it
     *         (`BasketSaleFacet.reduceBasketOrClose`). At a close factor of
     *         100% the slice is the whole debt, so the entry closes directly
     *         with the close quotes alone. One reward over the whole call.
     *         When a priced leg finds no route and the loan's fallback is not
     *         open yet, nothing is sold and the loan stays open: the failure
     *         is recorded and {ForcedSaleFacet.ForcedSaleFallbackDeferred}
     *         says when a failed sale may close it in kind.
     * @param loanId The basket loan.
     * @param reduce The reduce quotes, one per leg in the reduce plan's order
     *               (`BasketReduceFacet.previewBasketReduce`); ignored, and may
     *               be empty, when the entry closes.
     * @param close  The close quotes, one per leg in the order of the close
     *               plan: `BasketReduceFacet.previewBasketSale` when the entry closes, the
     *               preview's close plan when the reduce goes on to close.
     *               May be empty when the reduce does not go on to close.
     */
    function triggerBasketLiquidation(
        uint256 loanId,
        BasketSaleFacet.LegQuotes calldata reduce,
        BasketSaleFacet.LegQuotes calldata close
    ) external nonReentrant whenNotPaused {
        // The reward goes to the caller: a flagged wallet may not take it.
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibVaipakam.Loan storage loan = _openBasket(loanId);
        _requireSequencer();

        (uint256 hf,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        if (hf >= LibVaipakam.HF_SCALE) revert HealthFactorNotLow();
        uint256 line = LibVaipakam.cfgBasketClosingLineHf();

        // Between the closing line and 1 the loan is reduced by the close
        // factor's slice. A close factor of 100% makes that slice the whole
        // debt, so the close runs directly, with the close quote set alone,
        // and no open loan is left owing nothing.
        if (
            hf >= line && block.timestamp <= LibLoanClock.graceEnd(loan)
                && LibVaipakam.cfgMaxPartialLiquidationCloseFactorBps() < LibVaipakam.BASIS_POINTS
        ) {
            // Both sides to their current holders first, as before any sale.
            LibFacet.crossFacetCall(
                abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
            );
            (bool ran, bytes memory ret) = _sellOrDefer(
                loanId,
                ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation,
                abi.encodeCall(BasketSaleFacet.reduceBasketOrClose, (loanId, hf, reduce, close, msg.sender))
            );
            if (!ran) return;
            (BasketSaleFacet.ReduceOutcome memory r, BasketSaleFacet.BasketSaleOutcome memory c) =
                abi.decode(ret, (BasketSaleFacet.ReduceOutcome, BasketSaleFacet.BasketSaleOutcome));
            if (!r.escalated) {
                _assertLiquidatorKyc(loan.principalAsset, r.keeperBonus);
                emit BasketReduced(loanId, msg.sender, hf, r.hfAfter, r.proceeds, r.principalRepaid);
                return;
            }
            _assertLiquidatorKyc(loan.principalAsset, c.keeperBonus);
            _terminalize(loan, loanId, _endStatus(c));
            emit BasketLiquidated(loanId, msg.sender, hf, line, c.proceeds, true);
            return;
        }

        (bool closed, BasketSaleFacet.BasketSaleOutcome memory out) =
            _close(loanId, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, close.quotes, close.calls);
        if (!closed) return;
        // The caller's reward is checked against its KYC tier, as on the
        // single-asset liquidation; a refusal undoes the sale and its payments.
        _assertLiquidatorKyc(loan.principalAsset, out.keeperBonus);
        _terminalize(loan, loanId, _endStatus(out));
        emit BasketLiquidated(loanId, msg.sender, hf, line, out.proceeds, false);
    }

    /**
     * @notice Close basket loan `loanId` once its grace period has ended, by
     *         selling its legs to need. A priced leg with no route follows
     *         the same fallback gate as {triggerBasketLiquidation}. Anyone may
     *         send it except a wallet on the sanctions list, a party to the
     *         loan or not (PLT-066).
     * @param loanId       The basket loan.
     * @param quotes       One amount per leg in the sale's order.
     * @param adapterCalls One failover try-list per leg, in the same order.
     */
    function triggerBasketDefault(
        uint256 loanId,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls
    ) external nonReentrant whenNotPaused {
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        // The lender's KYC tier is checked before the grace end, as on the
        // single-asset default.
        LibVaipakam.Loan storage loan = _openBasket(loanId);
        if (!_lenderKycAdmitted(loan)) revert KYCRequired();
        if (block.timestamp <= LibLoanClock.graceEnd(loan)) revert NotDefaultedYet();
        _requireSequencer();

        (bool closed, BasketSaleFacet.BasketSaleOutcome memory out) =
            _close(loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault, quotes, adapterCalls);
        if (!closed) return;
        _terminalize(loan, loanId, _endStatus(out));
        emit BasketDefaulted(loanId, msg.sender, out.proceeds);
    }

    // ─── Setting ─────────────────────────────────────────────────────────

    /**
     * @notice Set the basket closing line, in basis points of a health
     *         factor of 1 (9,000 = 0.90). Bounded 8,000 to 9,500.
     * @dev ADMIN_ROLE, which sits behind the timelock.
     */
    function setBasketClosingLine(uint16 bps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (bps < LibVaipakam.BASKET_CLOSING_LINE_BPS_MIN || bps > LibVaipakam.BASKET_CLOSING_LINE_BPS_MAX) {
            revert BasketClosingLineOutOfRange(
                bps, LibVaipakam.BASKET_CLOSING_LINE_BPS_MIN, LibVaipakam.BASKET_CLOSING_LINE_BPS_MAX
            );
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint16 old = s.basketClosingLineBps;
        s.basketClosingLineBps = bps;
        emit BasketClosingLineSet(old, bps, msg.sender);
    }

    /// @notice The basket closing line in force, as a 1e18 health factor.
    function basketClosingLine() external view returns (uint256) {
        return LibVaipakam.cfgBasketClosingLineHf();
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The loan, Active and a basket.
    function _openBasket(uint256 loanId) private view returns (LibVaipakam.Loan storage loan) {
        loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.id == 0 || loan.status != LibVaipakam.LoanStatus.Active) revert InvalidLoan();
        if (!LibLoanCollateral.isBasket(loan)) revert NotABasketLoan(loanId);
    }

    /// @dev Prices may be stale while the L2 sequencer is down or in its
    ///      grace window, so neither close-out runs then.
    function _requireSequencer() private {
        if (!OracleFacet(address(this)).sequencerHealthyRecording()) revert SequencerUnhealthy();
    }

    /// @dev Consolidate both sides to their current holders, then sell to need
    ///      through the one basket sale host, the caller taking the reward.
    ///      `closed` is false when the sale was undone and only recorded
    ///      ({_sellOrDefer}); the loan is then still open.
    function _close(
        uint256 loanId,
        ForcedSaleFacet.ForcedSaleKind kind,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls
    ) private returns (bool closed, BasketSaleFacet.BasketSaleOutcome memory out) {
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
        );
        bytes memory ret;
        (closed, ret) = _sellOrDefer(
            loanId, kind, abi.encodeCall(BasketSaleFacet.sellBasketToNeed, (loanId, kind, quotes, adapterCalls, msg.sender))
        );
        if (closed) out = abi.decode(ret, (BasketSaleFacet.BasketSaleOutcome));
    }

    /// @dev #3538 — run one basket sale in its own frame. The sale host
    ///      refuses `BasketLegSaleFailed` when a priced leg found no route and
    ///      the loan's fallback is not open yet, which undoes every leg's sale
    ///      and movement in that frame. Exactly that refusal is recorded and
    ///      stated ({ForcedSaleFacet.ForcedSaleFallbackDeferred}), and `ran`
    ///      is false; any other revert is passed on and records nothing.
    function _sellOrDefer(uint256 loanId, ForcedSaleFacet.ForcedSaleKind kind, bytes memory data)
        private
        returns (bool ran, bytes memory ret)
    {
        (ran, ret) = address(this).call(data);
        if (ran) return (ran, ret);
        // selector + (uint256 loanId, address asset)
        if (ret.length != 68 || bytes4(ret) != IBasketSaleEvents.BasketLegSaleFailed.selector) {
            LibRevert.bubbleOnFailureTyped(false, ret, bytes4(0));
        }
        LibVaipakam.FallbackGate memory g = LibFallbackGate.recordFailure(loanId);
        emit ForcedSaleFacet.ForcedSaleFallbackDeferred(
            loanId, uint8(kind), g.fails, uint256(g.firstFailAt) + LibFallbackGate.MIN_SPAN, msg.sender
        );
    }

    /// @dev The position tokens' end status: Loan Liquidated after a sale
    ///      that closed the loan, Loan Defaulted after the in-kind close-out
    ///      (#4537 C4), as a single-asset loan whose collateral could not be
    ///      sold ends. The loan itself is Defaulted either way.
    function _endStatus(BasketSaleFacet.BasketSaleOutcome memory out)
        private
        pure
        returns (LibVaipakam.LoanPositionStatus)
    {
        return out.inKind ? LibVaipakam.LoanPositionStatus.LoanDefaulted : LibVaipakam.LoanPositionStatus.LoanLiquidated;
    }

    /// @dev Whether the lender clears the KYC tier for the loan's value: the
    ///      lending asset's principal plus every leg, each valued by the one
    ///      liquid-value rule (an unpriced leg counts as 0), rounded down. A
    ///      no-op while enforcement is off (the retail default).
    function _lenderKycAdmitted(LibVaipakam.Loan storage loan) private view returns (bool) {
        NumeraireValueFacet values = NumeraireValueFacet(address(this));
        uint256 value = values.getLiquidNumeraireValue(loan.principalAsset, loan.principal);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            value += values.getLiquidNumeraireValue(legs[i].asset, legs[i].amount);
        }
        return value == 0 || ProfileFacet(address(this)).meetsKYCRequirement(loan.lender, value);
    }

    /// @dev Reverts `KYCRequired` when the caller is not cleared for the
    ///      numeraire value of its reward, as the single-asset liquidation does.
    function _assertLiquidatorKyc(address principalAsset, uint256 bonus) private view {
        uint256 bonusNumeraire = NumeraireValueFacet(address(this)).getNumeraireValue(principalAsset, bonus, false);
        if (!ProfileFacet(address(this)).meetsKYCRequirement(msg.sender, bonusNumeraire)) revert KYCRequired();
    }

    /// @dev Active -> Defaulted through the one terminal host, both position
    ///      tokens to `status`, and the interaction rewards closed as for a
    ///      single-asset liquidation (the borrower's lapse, the lender's kept).
    function _terminalize(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        LibVaipakam.LoanPositionStatus status
    ) private {
        LibFacet.crossFacetCall(
            abi.encodeCall(
                EncumbranceMutateFacet.terminalize,
                (loanId, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.Defaulted)
            ),
            bytes4(0)
        );
        LibInteractionRewards.closeLoan(loanId, /* borrowerClean */ false, /* lenderForfeit */ false);
        LibFacet.crossFacetCall(
            abi.encodeCall(VaipakamNFTFacet.updateNFTStatus, (loan.lenderTokenId, loanId, status)),
            NFTStatusUpdateFailed.selector
        );
        LibFacet.crossFacetCall(
            abi.encodeCall(VaipakamNFTFacet.updateNFTStatus, (loan.borrowerTokenId, loanId, status)),
            NFTStatusUpdateFailed.selector
        );
    }
}
