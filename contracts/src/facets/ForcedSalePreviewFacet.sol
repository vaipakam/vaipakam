// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibDiscountedLiquidation} from "../libraries/LibDiscountedLiquidation.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibFallbackGate} from "../libraries/LibFallbackGate.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {BasketExitPlanFacet} from "./BasketExitPlanFacet.sol";
import {BasketReduceFacet} from "./BasketReduceFacet.sol";
import {ExitInstructionFacet} from "./ExitInstructionFacet.sol";
import {StandingInstructionPlanFacet} from "./StandingInstructionPlanFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {ILiquidationForm} from "../interfaces/ILiquidationForm.sol";
import {LibLiquidationForm} from "../libraries/LibLiquidationForm.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {ICloseOutPreview} from "../interfaces/ICloseOutPreview.sol";

/**
 * @title  ForcedSalePreviewFacet
 * @author Vaipakam Developer Team
 * @notice The forced-sale previews a keeper sizes every forced close-out from:
 *         {previewForcedSale} (the sale `ForcedSaleFacet.sellToNeed` would
 *         make) and {previewDiscountedLiquidation} (the discount path); and
 *         the one read that answers as a close-out would,
 *         {previewAsCloseOut} (PRC-014).
 * @dev    Split off ForcedSaleFacet along its read / write seam (#3205 part 2):
 *         ForcedSaleFacet had reached 11 bytes under EIP-170. The sale and this
 *         preview size through the one rule in {LibForcedSalePlan}. Same
 *         storage, same selectors and call surface; only the runtime bytecode
 *         moved. Nothing here moves value; {previewAsCloseOut} takes the
 *         Diamond guard and writes nothing else.
 */
contract ForcedSalePreviewFacet is DiamondReentrancyGuard, ICloseOutPreview {
    /**
     * @notice Each of `asks`, answered by the view it names as a close-out
     *         would read it now. A close-out may rest on the primary price
     *         alone while an announced silence of the cross-check source is
     *         open (PRC-113); a view called on its own may not, so it refuses
     *         then. Outside such a silence each answer is the view's own.
     * @dev    Not a `view`: the price rule follows the outermost guarded
     *         entry ({LibCloseOutRead}), so the read takes the guard. Callers
     *         simulate it (`eth_call`). Each ask is one static self-call to
     *         the one view its kind names, so nothing under it can write, and
     *         the caller picks a kind, never a selector: no ordinary step's
     *         figure can be asked for here. A refused ask fails alone. An ask
     *         short of gas is not a refusal: the whole call reverts
     *         `PriceReadOutOfGas` ({LibPriceRead.trySelfRead}). It answers
     *         during a pause too: it moves nothing.
     * @param  asks    The questions; an answer comes back for each, in order.
     * @return answers Whether each view answered, which view it was (the
     *                 loan's own type picks it), and its return data (decode
     *                 it with that view's own types) or its refusal.
     */
    function previewAsCloseOut(CloseOutAsk[] calldata asks)
        external
        nonReentrant
        returns (CloseOutAnswer[] memory answers)
    {
        answers = new CloseOutAnswer[](asks.length);
        for (uint256 i; i < asks.length; ++i) {
            bytes memory ask = _askData(asks[i].id, asks[i].kind);
            answers[i].view_ = bytes4(ask);
            (answers[i].ok, answers[i].data) = LibPriceRead.trySelfRead(ask);
        }
    }

    /// @dev The call that answers `kind` for `id`. The loan's own type picks
    ///      the view; a kind with no basket view asks the single-asset one,
    ///      which refuses a basket.
    function _askData(uint256 id, CloseOutAskKind kind) private view returns (bytes memory) {
        if (kind == CloseOutAskKind.TopUpPlan) {
            return abi.encodeCall(StandingInstructionPlanFacet.previewCollateralTopUp, (id));
        }
        if (kind == CloseOutAskKind.ReserveTopUpPlan) {
            return abi.encodeCall(StandingInstructionPlanFacet.previewReserveTopUp, (id));
        }
        if (kind == CloseOutAskKind.LiquidationForm) return abi.encodeCall(ILiquidationForm.liquidationForm, (id));
        if (kind == CloseOutAskKind.PriceBasis) return abi.encodeCall(this.closeOutPriceBasis, (id));
        if (kind == CloseOutAskKind.ReducePlan) return abi.encodeCall(BasketReduceFacet.previewBasketReduce, (id));
        if (kind == CloseOutAskKind.Ltv) return abi.encodeCall(RiskFacet.calculateLTV, (id));
        if (kind == CloseOutAskKind.Discounted) return abi.encodeCall(this.previewDiscountedLiquidation, (id));
        bool basket = LibLoanCollateral.isBasket(LibVaipakam.storageSlot().loans[id]);
        if (kind == CloseOutAskKind.HealthFactor) {
            return basket
                ? abi.encodeCall(IBasketHealth.basketHealthFactor, (id))
                : abi.encodeCall(RiskFacet.calculateHealthFactor, (id));
        }
        if (kind == CloseOutAskKind.ExitPlan) {
            return basket
                ? abi.encodeCall(BasketExitPlanFacet.previewBasketExit, (id))
                : abi.encodeCall(ExitInstructionFacet.previewExit, (id));
        }
        if (kind == CloseOutAskKind.SplitLiquidationSale) {
            return
                abi.encodeCall(this.previewForcedSale, (id, ForcedSaleFacet.ForcedSaleKind.HealthFactorSplitLiquidation));
        }
        // LiquidationSale, DefaultSale.
        ForcedSaleFacet.ForcedSaleKind sale = kind == CloseOutAskKind.DefaultSale
            ? ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault
            : ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation;
        return basket
            ? abi.encodeCall(BasketReduceFacet.previewBasketSale, (id, sale))
            : abi.encodeCall(this.previewForcedSale, (id, sale));
    }

    /**
     * @notice Whether a close-out of `loanId` would rest on the primary price
     *         alone now: for one of the loan's priced assets a cross-check
     *         reading is needed, there is none, and its source's announced
     *         silence is open.
     * @dev    The price guard decides: its ordinary answer refused for want of
     *         a reading, and its `crossCheckState`, for the asset that refusal
     *         names, for the open silence.
     *         Reverts with the guard's own refusal when an asset has no price
     *         for any other reason. An asset the
     *         loan opened unpriced has no price to rest on, so it is not
     *         asked about.
     * @return primaryAlone True when any priced asset rests on the primary
     *                      alone.
     * @return closesAt     The earliest time one of those silences stops
     *                      counting; 0 when none is open.
     */
    function closeOutPriceBasis(uint256 loanId) external view returns (bool primaryAlone, uint64 closesAt) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid) {
            closesAt = _earliest(closesAt, loan.principalAsset);
        }
        if (LibLoanCollateral.isBasket(loan)) {
            LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
            for (uint256 i; i < legs.length; ++i) {
                if (legs[i].amount != 0) closesAt = _earliest(closesAt, legs[i].asset);
            }
        } else if (loan.collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid) {
            closesAt = _earliest(closesAt, LibLoanCollateral.asset(loan));
        }
        primaryAlone = closesAt != 0;
    }

    /// @dev The earlier of `closesAt` (0: none yet) and the end of `asset`'s
    ///      open silence, when an ordinary step on its price is refused for
    ///      want of a reading now. Any other refusal is passed on.
    function _earliest(uint64 closesAt, address asset) private view returns (uint64) {
        IPriceGuard g = LibPriceGuard.guardForRead();
        try g.getAssetPrice{gas: LibPriceGuard.GUARD_READ_GAS}(asset) returns (uint256, uint8) {
            return closesAt;
        } catch (bytes memory reason) {
            if (reason.length < 36 || bytes4(reason) != IPriceGuard.CrossCheckReadingNeeded.selector) {
                LibRevert.bubbleOnFailureTyped(false, reason, IPriceGuard.OraclePriceDivergence.selector);
            }
            // The refusal names the asset whose source is silent. For a token
            // priced by an exchange rate that is its underlying, whose
            // silence is the one announced.
            assembly ("memory-safe") {
                asset := shr(96, shl(96, mload(add(reason, 0x24))))
            }
        }
        LibPriceGuard.requireReadGas(0);
        IPriceGuard.CrossCheckState memory st = g.crossCheckState{gas: LibPriceGuard.GUARD_READ_GAS}(asset);
        if (!st.waitOpen) return closesAt;
        return closesAt == 0 || st.waitClosesAt < closesAt ? st.waitClosesAt : closesAt;
    }

    /**
     * @notice The size of the forced sale `kind` would make on `loanId` now:
     *         the debt, the need, the collateral to sell, the floor every
     *         route must deliver, whether that floor covers the need, and
     *         the largest quote a sale accepts.
     * @dev    A keeper builds its adapter calldata for an amount from `sell`
     *         to `maxSell` and passes that amount with the call: an
     *         aggregator quote encodes the sell amount, and a sale only ever
     *         sells the amount it was quoted for. Quoting a little above
     *         `sell` leaves room for the interest that accrues before the
     *         block. A sale that will run needs a fresh price on both
     *         assets; without one this reverts with the price reader's own
     *         error, as the sale itself would (a default is the exception:
     *         its unpriced pair takes the fallback, below). Returns an all-zero plan when no sale of this kind is
     *         due now: the loan is not Active; periodic — nothing is owed,
     *         or the settlement is not yet allowed (the period's grace is not
     *         over, periodic interest is off, the loan has no cadence);
     *         Health-Factor — the loan is healthy (otherwise the plan is for
     *         what {ILiquidationForm.liquidationForm} asks for: the part of
     *         the debt that brings the loan back, or the whole of it);
     *         default — its grace
     *         period has not ended, or the default would take a route that
     *         sells nothing ({LibDefaultRoute}: an unpriced pair entering
     *         the fallback, an in-kind move, a refused default), so a caller
     *         sends that default with no quote and an empty try-list;
     *         second try after a failed sale (`FallbackRetry`) — the loan
     *         isn't in the fallback state, or no custody is left. The
     *         caller's other gates (the sequencer, the internal-match
     *         window) still apply. A distrusted price reverts, as the
     *         default itself would (#666).
     */
    function previewForcedSale(uint256 loanId, ForcedSaleFacet.ForcedSaleKind kind)
        external
        view
        returns (ForcedSaleFacet.ForcedSalePlan memory plan)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // The second try after a failed sale sells out of the custody only.
        if (kind == ForcedSaleFacet.ForcedSaleKind.FallbackRetry) return LibForcedSalePlan.retryPlan(loan);
        if (!LibForcedSalePlan.isDue(loan, kind)) return plan;
        // A health-factor sale is sized to what the one decision asks for.
        if (
            kind == ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation
                || kind == ForcedSaleFacet.ForcedSaleKind.HealthFactorSplitLiquidation
        ) {
            uint256 slice = LibLiquidationForm.read(loanId).slice;
            if (slice != 0) {
                (plan, ) = LibForcedSalePlan.planPart(loan, slice);
                return plan;
            }
        }
        uint256 debt = LibForcedSalePlan.debtFor(loan, kind);
        if (debt == 0) return plan;
        (plan, ) = LibForcedSalePlan.planFor(loan, debt);
    }

    /**
     * @notice The discounted liquidation of `loanId` as it would run now
     *         ({RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted}):
     *         whether it can, and if so the debt the liquidator pays and the
     *         collateral it receives (#2697).
     * @dev    Not a sale through this host: on the discount path the
     *         liquidator buys the collateral with its own funds. It is
     *         previewed here, beside {previewForcedSale}, so a keeper reads
     *         the size of every forced close-out it can send from one facet.
     *         The figures come from {LibDiscountedLiquidation}, the rule the
     *         liquidation itself charges and seizes by, so a reader in the
     *         same transaction (a flash-loan receiver) gets exactly the
     *         liquidation's figures; read earlier, the debt can only have
     *         grown by the block that settles. One exception: for a
     *         collateral token that delivers less than it sends, the
     *         recipient receives less than `seized`, and a liquidation that
     *         first moves the collateral to a new borrower-NFT holder can
     *         seize less (see {LibDiscountedLiquidation}), so `seized` is an
     *         upper bound on what arrives.
     *
     *         `status` is the first check that fails, in the liquidation's
     *         own order; the figures are filled only when it is `Ready`,
     *         except the assets, which are always the loan's. Not checked
     *         here because they depend on who calls: the caller's and
     *         recipient's sanctions screens, and the liquidator's funds and
     *         approval. A missing price of either asset is `Unpriced`; a
     *         distrusted one reverts, as the liquidation itself would (#666).
     */
    function previewDiscountedLiquidation(uint256 loanId)
        external
        view
        returns (LibDiscountedLiquidation.Preview memory p)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        p.principalAsset = loan.principalAsset;
        p.collateralAsset = LibLoanCollateral.asset(loan);
        if (LibPausable.paused()) return p; // Status.Paused
        if (!LibVaipakam.cfgDiscountPathEnabled()) {
            p.status = LibDiscountedLiquidation.Status.Disabled;
            return p;
        }
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            p.status = LibDiscountedLiquidation.Status.NotActive;
            return p;
        }
        if (!OracleFacet(address(this)).sequencerHealthy()) {
            p.status = LibDiscountedLiquidation.Status.SequencerUnhealthy;
            return p;
        }
        // A missing price is this view's own answer, so it is asked before the
        // Health Factor, whose read reverts on one. A distrusted price goes
        // on and reverts there, as in the liquidation (#666).
        if (_priceMissing(p.principalAsset) || _priceMissing(p.collateralAsset)) {
            p.status = LibDiscountedLiquidation.Status.Unpriced;
            return p;
        }
        ILiquidationForm.Verdict memory v = LibLiquidationForm.read(loanId);
        if (v.healthFactor >= LibVaipakam.HF_SCALE) {
            p.status = LibDiscountedLiquidation.Status.Healthy;
            return p;
        }
        if (v.form == ILiquidationForm.Form.BringBack) {
            p.status = LibDiscountedLiquidation.Status.PartSaleDue;
            return p;
        }
        (p.tier, p.discountBps) = LibDiscountedLiquidation.discountFor(loan);
        if (p.tier == 0) {
            p.status = LibDiscountedLiquidation.Status.Untiered;
            return p;
        }
        uint256 debt = LibDiscountedLiquidation.debt(loan);
        (bool priced, uint256 seized) = LibDiscountedLiquidation.seizure(loan, debt, p.discountBps);
        if (!priced) {
            p.status = LibDiscountedLiquidation.Status.Unpriced;
            return p;
        }
        p.status = LibDiscountedLiquidation.Status.Ready;
        p.debt = debt;
        p.seized = seized;
        p.surplus = LibLoanCollateral.amount(loan) - seized;
    }

    /// @dev Whether `asset` has no price at all; a distrusted one is not
    ///      missing.
    function _priceMissing(address asset) private view returns (bool) {
        (OracleFacet.PriceStatus status,,) = OracleFacet(address(this)).getAssetPriceStatus(asset);
        return status == OracleFacet.PriceStatus.Unavailable;
    }

    /**
     * @notice #3538 — where `loanId` stands on the way to the in-kind
     *         fallback. A terminal forced sale (HF liquidation, time-based
     *         default) whose listed routes all fail moves the loan into the
     *         fallback only when an earlier failed sale of it is at least
     *         the minimum span old; before that the failed sale is undone
     *         and recorded.
     * @return failedSales     Failed sales in the current record (0 = none,
     *                         or the last one is stale and the next failure
     *                         starts a new record).
     * @return firstFailAt     The first failure of the current record (0 if
     *                         none).
     * @return fallbackOpensAt The earliest time a failed sale opens the
     *                         fallback; 0 when no failure is recorded yet,
     *                         so the next failure only starts the span.
     */
    function getFallbackGate(uint256 loanId)
        external
        view
        returns (uint256 failedSales, uint256 firstFailAt, uint256 fallbackOpensAt)
    {
        LibVaipakam.FallbackGate memory g = LibFallbackGate.current(loanId);
        return (g.fails, g.firstFailAt, LibFallbackGate.opensAt(loanId));
    }
}
