// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {ILastSale} from "../interfaces/ILastSale.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFallbackGate} from "../libraries/LibFallbackGate.sol";
import {LibLiquidationForm} from "../libraries/LibLiquidationForm.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ILiquidationForm} from "../interfaces/ILiquidationForm.sol";
import {IBasketSaleEvents} from "../interfaces/IBasketSaleEvents.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {BasketSaleFacet} from "./BasketSaleFacet.sol";
import {LiquidationFormFacet} from "./LiquidationFormFacet.sol";
import {BasketReduceSaleFacet} from "./BasketReduceSaleFacet.sol";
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
 *      `DefaultedFacet.triggerDefault` and the
 *      other liquidation routes) refuse a basket loan by name: each reads the
 *      loan's collateral through `LibLoanCollateral`, which reverts
 *      `BasketNotSupported(selector)` on a basket.
 *
 *      The form is the one decision every liquidation route reads before
 *      anything is sold ({ILiquidationForm.liquidationForm}): a loan with a
 *      health of 1 or more is refused (`HealthFactorNotLow`); a loan at or
 *      above its closing line, inside its grace period, is brought back to
 *      its target by a part sale and stays open
 *      (`BasketReduceSaleFacet.reduceBasket`); any other is closed by sale.
 *      A part sale never goes on to close the loan.
 *
 *      At a close, a leg whose every route fails sends the whole loan to the in-kind
 *      close-out (part C4), by the same gate a single-asset terminal sale
 *      follows ({LibFallbackGate}, #3538): only when an earlier failed sale
 *      of the loan is at least `LibFallbackGate.MIN_SPAN` old, paused and
 *      outage time not counted. Until then the
 *      sale host undoes the whole step (`BasketLegSaleFailed`), and the entry
 *      records the failure, emits `ForcedSaleFacet.ForcedSaleFallbackDeferred`
 *      and returns with the loan open. `ForcedSalePreviewFacet.getFallbackGate`
 *      reports when the fallback opens, for a basket loan as for any other. A
 *      leg with no price has no sale to try and is outside the gate. A
 *      failed part sale is recorded the same way and never opens the
 *      in-kind close-out: the event then names no opening time.
 */
contract BasketLiquidationFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl, IVaipakamErrors {
    /// @notice A basket loan closed by the liquidation entry.
    /// @param loanId       The loan.
    /// @param liquidator   Who ran it (paid the one capped reward).
    /// @param healthFactor The basket health factor that opened it (1e18).
    /// @param closingLine  The loan's closing line (1e18).
    /// @param proceeds     Everything the leg sales raised, in the lending asset.
    /// @custom:event-category state-change/loan-mutation
    event BasketLiquidated(
        uint256 indexed loanId,
        address indexed liquidator,
        uint256 healthFactor,
        uint256 closingLine,
        uint256 proceeds
    );

    /// @notice A basket loan reduced by the liquidation entry and left open.
    /// @param loanId          The loan.
    /// @param liquidator      Who ran it (paid the reward).
    /// @param healthBefore    The basket health factor that opened it (1e18).
    /// @param healthAfter     The basket health factor it left (1e18, at least its target).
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

    error InvalidLoan();
    error HealthFactorNotLow();
    error SequencerUnhealthy();
    error NotDefaultedYet();
    error NotABasketLoan(uint256 loanId);

    // ─── Entries ─────────────────────────────────────────────────────────

    /**
     * @notice Liquidate basket loan `loanId` whose basket health factor is
     *         below 1. The chain decides, before anything is sold, whether the
     *         loan is brought back or closed
     *         ({ILiquidationForm.liquidationForm}); the caller doesn't choose.
     *         Brought back: the legs are sold for the part of the debt that
     *         returns its health to its target, and the loan stays open; if
     *         it would not be at the target after the sale, nothing moves.
     *         Closed: the legs are sold to need and what is left goes back in
     *         kind to the borrower's side. One reward over the whole call.
     *         When a priced leg finds no route, nothing is sold and the loan
     *         stays open: the failure is recorded and
     *         {ForcedSaleFacet.ForcedSaleFallbackDeferred} says when a failed
     *         sale may close it in kind (never, while a part sale can bring
     *         it back). At a close that time may already have come.
     * @param loanId The basket loan.
     * @param reduce The quotes that bring it back, one per leg in the plan's
     *               order. May be empty when the loan is closed.
     * @param close  The quotes that close it, one per leg in the plan's order.
     *               May be empty when the loan is brought back. Both plans are
     *               `BasketReduceFacet.previewBasketReduce`'s.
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
        ILiquidationForm.Verdict memory v = LibLiquidationForm.read(loanId);
        if (v.healthFactor >= LibVaipakam.HF_SCALE) revert HealthFactorNotLow();
        if (v.form == ILiquidationForm.Form.BringBack) return _bringBack(loan, loanId, v, reduce);

        (bool closed, BasketSaleFacet.BasketSaleOutcome memory out) =
            _close(loanId, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, close.quotes, close.calls);
        if (!closed) return;
        // The caller's reward is checked against its KYC tier, as on the
        // single-asset liquidation; a refusal undoes the sale and its payments.
        _assertLiquidatorKyc(loan.principalAsset, out.keeperBonus);
        _terminalize(loan, loanId, _endStatus(out));
        emit BasketLiquidated(loanId, msg.sender, v.healthFactor, v.closingLine, out.proceeds);
    }

    /**
     * @notice Close basket loan `loanId` once its grace period has ended, by
     *         selling its legs to need. A priced leg with no route follows
     *         the same fallback gate as {triggerBasketLiquidation}. Anyone may
     *         send it except a wallet on the sanctions list, a party to the
     *         loan or not (PLT-066). A leg whose price source has ended is
     *         not sold (#3640): it goes back to the borrower's side when the
     *         other legs pay everything. When they can't, the default waits
     *         for the loan's last sale (`LastSaleFacet`) and, once nobody has
     *         bought there, sells the other legs and hands that one over.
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
        // The lender position's holder is checked before the grace end, by
        // the single-asset default's rule.
        LibVaipakam.Loan storage loan = _openBasket(loanId);
        if (!LibCompliance.mayDefault(loan)) revert KYCRequired();
        if (!LibLoanClock.pastGrace(loan)) revert NotDefaultedYet();
        _requireSequencer();
        // #3640: an asset whose price source has ended is sold by nobody
        // here. The legs with a price must cover the debt, or the loan's last
        // sale must be over; until then this refuses by name.
        ILastSale(address(this)).lastResortInKind(loanId);

        (bool closed, BasketSaleFacet.BasketSaleOutcome memory out) =
            _close(loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault, quotes, adapterCalls);
        if (!closed) return;
        _terminalize(loan, loanId, _endStatus(out));
        emit BasketDefaulted(loanId, msg.sender, out.proceeds);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Bring the loan back to its target by the part sale the verdict
    ///      `v` sized, and leave it open. A leg with no route is recorded and
    ///      stated, and moves nothing ({_sellOrDefer}).
    function _bringBack(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        ILiquidationForm.Verdict memory v,
        BasketSaleFacet.LegQuotes calldata quotes
    ) private {
        (bool ran, bytes memory ret) = _sellOrDefer(
            loanId,
            ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation,
            abi.encodeCall(BasketReduceSaleFacet.reduceBasket, (loanId, v.slice, v.target, quotes, msg.sender)),
            false
        );
        if (!ran) return;
        (uint256 proceeds, LiquidationFormFacet.PartSaleOutcome memory o) =
            abi.decode(ret, (uint256, LiquidationFormFacet.PartSaleOutcome));
        _assertLiquidatorKyc(loan.principalAsset, o.keeperBonus);
        emit BasketReduced(loanId, msg.sender, v.healthFactor, o.healthAfter, proceeds, o.principalRepaid);
    }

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

    /// @dev Sell to need through the one basket sale host, the caller taking
    ///      the reward. The host moves both sides to their current holders
    ///      first, in the same frame, so an undone sale undoes that too.
    ///      `closed` is false when the sale was undone and only recorded
    ///      ({_sellOrDefer}); the loan is then still open.
    function _close(
        uint256 loanId,
        ForcedSaleFacet.ForcedSaleKind kind,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls
    ) private returns (bool closed, BasketSaleFacet.BasketSaleOutcome memory out) {
        bytes memory ret;
        (closed, ret) = _sellOrDefer(
            loanId, kind, abi.encodeCall(BasketSaleFacet.sellBasketToNeed, (loanId, kind, quotes, adapterCalls, msg.sender)),
            true
        );
        if (closed) out = abi.decode(ret, (BasketSaleFacet.BasketSaleOutcome));
    }

    /// @dev #3538 — run one basket sale in its own frame. The sale host
    ///      refuses `BasketLegSaleFailed` when a priced leg found no route and
    ///      the loan's fallback is not open yet, which undoes every leg's sale
    ///      and movement in that frame. Exactly that refusal is recorded and
    ///      stated ({ForcedSaleFacet.ForcedSaleFallbackDeferred}), and `ran`
    ///      is false; any other revert is passed on and records nothing.
    ///      `closes` is false for a part sale, whose failures open no
    ///      fallback: it states no opening time.
    function _sellOrDefer(uint256 loanId, ForcedSaleFacet.ForcedSaleKind kind, bytes memory data, bool closes)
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
            loanId, uint8(kind), g.fails, closes ? LibFallbackGate.openTime(g.firstFailAt) : 0, msg.sender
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
