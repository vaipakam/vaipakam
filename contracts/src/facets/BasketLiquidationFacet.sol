// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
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
 *      - from the closing line up to 1: the reducing form, which part C2b
 *        adds (per-leg check, going on to close in the same call when a leg
 *        sale would lower health or health stays below 1, and closing when
 *        no leg sale improves health). Until then this range refuses
 *        ({BasketReduceFormNotCarried}), so nothing sells on a form not built.
 *
 *      A leg whose every route fails reverts the whole step naming the leg
 *      (`BasketLegSaleFailed`); part C4 replaces that, on these two entries
 *      only, with the in-kind close-out of the whole loan.
 */
contract BasketLiquidationFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl, IVaipakamErrors {
    /// @notice A basket loan closed by the liquidation entry.
    /// @param loanId       The loan.
    /// @param liquidator   Who ran it (paid the one capped reward).
    /// @param healthFactor The basket health factor that opened it (1e18).
    /// @param closingLine  The closing line in force (1e18).
    /// @param proceeds     Everything the leg sales raised, in the lending asset.
    /// @custom:event-category state-change/loan-mutation
    event BasketLiquidated(
        uint256 indexed loanId,
        address indexed liquidator,
        uint256 healthFactor,
        uint256 closingLine,
        uint256 proceeds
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
    /// @notice The basket's health is between the closing line and 1, where
    ///         the reducing form applies; part C2b builds it.
    error BasketReduceFormNotCarried(uint256 loanId, uint256 healthFactor, uint256 closingLine);
    /// @notice A closing line outside its bounds.
    error BasketClosingLineOutOfRange(uint16 bps, uint16 min, uint16 max);

    // ─── Entries ─────────────────────────────────────────────────────────

    /**
     * @notice Liquidate basket loan `loanId` whose basket health factor is
     *         below 1. The chain picks the form from its health: below the
     *         closing line it closes the loan by selling the legs to need.
     * @param loanId       The basket loan.
     * @param quotes       One amount per leg in the sale's order (see
     *                     `BasketSaleFacet.sellBasketToNeed`).
     * @param adapterCalls One failover try-list per leg, in the same order.
     */
    function triggerBasketLiquidation(
        uint256 loanId,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls
    ) external nonReentrant whenNotPaused {
        // The reward goes to the caller: a flagged wallet may not take it.
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Loan storage loan = _openBasket(loanId);
        _requireSequencer();

        (uint256 hf,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        if (hf >= LibVaipakam.HF_SCALE) revert HealthFactorNotLow();
        uint256 line = LibVaipakam.cfgBasketClosingLineHf();
        if (hf >= line) revert BasketReduceFormNotCarried(loanId, hf, line);

        BasketSaleFacet.BasketSaleOutcome memory out =
            _close(loanId, ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation, quotes, adapterCalls);
        // The caller's reward is checked against its KYC tier, as on the
        // single-asset liquidation; a refusal undoes the sale and its payments.
        _assertLiquidatorKyc(loan.principalAsset, out.keeperBonus);
        uint256 proceeds = out.proceeds;
        _terminalize(loan, loanId, LibVaipakam.LoanPositionStatus.LoanLiquidated);
        emit BasketLiquidated(loanId, msg.sender, hf, line, proceeds);
    }

    /**
     * @notice Close basket loan `loanId` once its grace period has ended, by
     *         selling its legs to need.
     * @param loanId       The basket loan.
     * @param quotes       One amount per leg in the sale's order.
     * @param adapterCalls One failover try-list per leg, in the same order.
     */
    function triggerBasketDefault(
        uint256 loanId,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls
    ) external nonReentrant whenNotPaused {
        // Anyone may close an overdue loan, a flagged wallet included: the
        // default is a safety step, and the sale pays a flagged caller no
        // reward. The lender's KYC tier is checked first, as on the
        // single-asset default.
        LibVaipakam.Loan storage loan = _openBasket(loanId);
        if (!_lenderKycAdmitted(loan)) revert KYCRequired();
        if (block.timestamp <= LibLoanClock.graceEnd(loan)) revert NotDefaultedYet();
        _requireSequencer();

        uint256 proceeds = _close(loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault, quotes, adapterCalls).proceeds;
        _terminalize(loan, loanId, LibVaipakam.LoanPositionStatus.LoanLiquidated);
        emit BasketDefaulted(loanId, msg.sender, proceeds);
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
    function _close(
        uint256 loanId,
        ForcedSaleFacet.ForcedSaleKind kind,
        uint256[] calldata quotes,
        LibSwap.AdapterCall[][] calldata adapterCalls
    ) private returns (BasketSaleFacet.BasketSaleOutcome memory out) {
        LibFacet.crossFacetCall(
            abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
        );
        out = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(BasketSaleFacet.sellBasketToNeed, (loanId, kind, quotes, adapterCalls, msg.sender)),
                bytes4(0)
            ),
            (BasketSaleFacet.BasketSaleOutcome)
        );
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
