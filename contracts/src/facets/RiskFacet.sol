// src/facets/RiskFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibDefaultRoute} from "../libraries/LibDefaultRoute.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {SwapToRepayIntentFacet} from "./SwapToRepayIntentFacet.sol";
import {LibRiskMath} from "../libraries/LibRiskMath.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {ILiquidationForm} from "../interfaces/ILiquidationForm.sol";
import {LibLiquidationForm} from "../libraries/LibLiquidationForm.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
 // For NFT updates/burns
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
 // For transfers
import {ProfileFacet} from "./ProfileFacet.sol";
 // For KYC if high-value
 // For swap calldata encoding
import {LibSwap} from "../libraries/LibSwap.sol";
// Issue #66 — the internal-match liquidation cluster was extracted into
// its own facet to keep RiskFacet under the EIP-170 size limit; the
// HF-liquidation entry points here still dispatch through it.
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {FallbackCustodyFacet} from "./FallbackCustodyFacet.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
 // Phase 7a — ordered adapter failover for liquidation swaps

/**
 * @title RiskFacet
 * @author Vaipakam Developer Team
 * @notice Risk parameter management, LTV/Health-Factor calculations, and
 *         HF-triggered liquidation for
 *         Vaipakam: fixed-rate, fixed-term lending and borrowing between users' own vaults.
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable
 *      (mutating paths only; views are always available).
 *
 *      Per-asset risk parameters (`AssetRiskParams`): the optional
 *      init-LTV ceiling `loanInitMaxLtvBps`, updatable by RISK_ADMIN_ROLE
 *      (`minPartialBps` is set through ConfigFacet, the asset's own limit on
 *      the caller's reward through FeeLevelsFacet). The per-asset
 *      liquidation threshold (#999) and reserve factor (#2696) are retired.
 *
 *      Formulas (liquid assets only; illiquid reverts NonLiquidAsset):
 *        LTV  = (borrowBalanceNumeraire × 10000) / collateralValueNumeraire  [BPS]
 *        HF   = (collateralNumeraire × liqThresholdBps / 10000) / borrowBalanceNumeraire  [1e18]
 *        borrowBalance = principal + accrued interest (pro-rata seconds-based).
 *      Prices sourced from {OracleFacet.getAssetPrice} — quoted in the
 *      active numeraire (USD by post-deploy default, governance-rotatable).
 *      The ratio cancels the unit, so HF and LTV are unit-agnostic.
 *
 *      Liquidation ({triggerLiquidation}): permissionless when HF < 1e18.
 *      The one decision on {LiquidationFormFacet} says whether the loan is
 *      brought back to its target by a part sale and stays open, or closed.
 *      The sale is the one forced-sale rule on {ForcedSaleFacet} (#2796):
 *      it sells only the collateral the debt needs (the least amount whose
 *      proceeds at the liquidation slippage cap cover the debt plus the
 *      largest charges, at the keeper's quoted amount), pays the keeper
 *      bonus, the lender's debt in full, the handling fee on the debt
 *      subordinated to the lender, and leaves the unsold collateral and the
 *      extra proceeds to the borrower's claim. When every adapter fails, it
 *      falls back to {FallbackCustodyFacet.enterFallback}: the full
 *      collateral stays in the borrower's vault under the loan's lien
 *      (the fallback custody row, #1566 slice 2) until {ClaimFacet} retries
 *      or distributes the split (both through {FallbackCustodyFacet}).
 *
 *      The discounted route (the liquidator pays the debt and receives the
 *      collateral at a per-tier discount) is NOT here: it moved, unchanged
 *      and with the same selector, to
 *      {RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted} for
 *      EIP-170 headroom. It self-calls {calculateHealthFactor}; refresh the
 *      two facets together.
 *
 *      Refresh together (#2796): {ForcedSaleFacet}, RiskFacet,
 *      RiskSplitLiquidationFacet, DefaultedFacet and RepayPeriodicFacet. The
 *      sale is a self-call into {ForcedSaleFacet.sellToNeed}; refreshing this
 *      facet without that one reverts `FunctionDoesNotExist` on every
 *      liquidation.
 *
 *      Refresh together (#1566 slice 2): {FallbackCustodyFacet}, RiskFacet,
 *      DefaultedFacet, ClaimFacet, AddCollateralFacet, RepayFacet and
 *      RiskMatchLiquidationFacet. The swap-failure fallback entry is a
 *      self-call into {FallbackCustodyFacet.enterFallback}; refreshing this
 *      facet without cutting that one leaves the selector unrouted, and
 *      every swap-failure liquidation reverts `FunctionDoesNotExist`.
 */
contract RiskFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl, IVaipakamErrors {

    /// @notice Emitted when an asset's risk parameters are updated.
    /// @dev PR2 of internal-match work (2026-05-14) dropped
    ///      `liqThresholdBps` — the per-asset liquidation threshold
    ///      was retired in favour of per-tier
    ///      `ProtocolConfig.tier{1,2,3}LiquidationLtvBps` +
    ///      `Loan.liquidationLtvBpsAtInit` snapshot.
    ///      #2696 retired the per-asset reserve factor (nothing read it),
    ///      so the event no longer carries one.
    /// @param asset The asset address.
    /// @param loanInitMaxLtvBps New per-asset init-LTV ceiling in basis points.
    /// @custom:event-category informational/config
    event RiskParamsUpdated(
        address indexed asset,
        uint256 loanInitMaxLtvBps
    );

    /// @notice #394 Lever A — emitted when governance retunes the runtime
    ///         loan-admission Health Factor floor.
    /// @param newMinHealthFactor The new admission floor (1e18-scaled).
    event MinHealthFactorSet(uint256 newMinHealthFactor);

    /// @notice Emitted when a liquidation is triggered via HF.
    /// @param loanId The ID of the liquidated loan.
    /// @param liquidator The caller who triggered.
    /// @param proceeds The recovered amount.
    /// @custom:event-category state-change/loan-mutation
    event HFLiquidationTriggered(
        uint256 indexed loanId,
        address indexed liquidator,
        uint256 proceeds
    );

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    error InvalidLoan();
    error ZeroCollateral();
    error HealthFactorNotLow();
    /// @notice l2 sequencer is offline or still in its 1h recovery grace
    ///         window; HF-based liquidation is blocked to avoid swapping
    ///         against stale Chainlink / AMM state.
    error SequencerUnhealthy();

    // MAX_LIQUIDATION_SLIPPAGE_BPS consolidated in LibVaipakam

    // #1566 S2a: the three fallback-entry events below are emitted by
    // {FallbackCustodyFacet.enterFallback}, which re-declares them with
    // byte-identical signatures (same topic hashes). They stay declared here
    // so this facet's ABI, and every consumer decoding against it, keeps them.
    /// @notice Emitted when an HF-triggered liquidation falls back to the
    ///         claim-time settlement path because the DEX swap reverted or
    ///         exceeded the 6% slippage ceiling (README §7).
    /// @dev    Informational — the storage transition is captured in
    ///         {HFLiquidationTriggered} (and the FallbackSnapshot write).
    ///         Lender + collateral split are recoverable from
    ///         `s.loans[loanId].lender` and `s.fallbackSnapshot[loanId]`
    ///         respectively. EventSourcingAudit §1.4 + §1.5 — primary-
    ///         key-only payload; consumers query the table by loanId.
    /// @param loanId The liquidated loan ID.
    /// @custom:event-category informational/liquidation
    event LiquidationFallback(uint256 indexed loanId);

    /// @notice Emitted alongside {LiquidationFallback} with the README §7
    ///         three-way split.
    /// @dev    Informational — lender / treasury / borrower allocation is
    ///         stored verbatim in `s.fallbackSnapshot[loanId]`.
    ///         EventSourcingAudit §1.4 + §1.5 — primary-key-only payload.
    /// @param loanId The liquidated loan ID.
    /// @custom:event-category informational/liquidation
    event LiquidationFallbackSplit(uint256 indexed loanId);

    /// @notice A liquidation sold only what brings loan `loanId`'s health back
    ///         to its target, and the loan stays open, smaller. Emitted by
    ///         {LiquidationFormFacet.bookPartSale} for a loan with one
    ///         collateral asset, beside `PartSaleSettled`, which states the
    ///         whole division.
    /// @dev    A loan may be brought back more than once; its closing event is
    ///         whichever close-out ends it.
    /// @param  loanId             The loan.
    /// @param  liquidator         The caller, paid the reward.
    /// @param  fractionBps        The part of the collateral sold, in basis
    ///                            points of what was pledged before, rounded
    ///                            down.
    /// @param  swappedCollateral  The collateral sold.
    /// @param  proceeds           What it raised, in the lending asset.
    /// @param  principalRepaid    Principal retired.
    /// @param  interestRepaid     Interest paid, before the treasury's share.
    /// @param  hfAfter            Health after, at least the loan's target.
    /// @custom:event-category state-change/loan-mutation
    event LoanPartiallyLiquidated(
        uint256 indexed loanId,
        address indexed liquidator,
        uint256 fractionBps,
        uint256 swappedCollateral,
        uint256 proceeds,
        uint256 principalRepaid,
        uint256 interestRepaid,
        uint256 hfAfter
    );

    /**
     * @notice Updates risk parameters for an asset.
     * @dev RISK_ADMIN_ROLE (the Timelock after the handover). Validates
     *      params. Emits RiskParamsUpdated.
     *
     *      NOT pause-gated (#945, owner decision 2026-10-23): a Diamond
     *      stays paused from its birth until the launch step, so risk limits
     *      must be settable while paused or a chain would launch with none.
     *      The pause guards user-facing entry points; this is a governance
     *      setter whose role check carries the Timelock delay.
     *
     *      PR2 of the internal-match work (2026-05-14) retired the
     *      per-asset `liqThresholdBps`. The liquidation threshold is
     *      now per-tier (configured via
     *      `LoanFiguresFacet.setTierLiquidationLtvBps`) and snapshotted to
     *      each loan at `initiateLoan` onto `Loan.liquidationLtvBpsAtInit`.
     *      The value is an OPTIONAL tightening (#2696). An asset nobody has
     *      configured is not refused: it has no per-asset LTV ceiling (the
     *      tier cap or the admission health-factor floor binds; see
     *      {LibVaipakam.assetInitLtvCeilingBps}). The asset's own limit on the
     *      caller's reward is a fee setting
     *      (`FeeLevelsFacet.setAssetRewardCapBps`). #2696 also retired the per-asset reserve factor, which no
     *      fee path ever read; the interest treasury cut is the per-loan
     *      treasury fee.
     * @param asset The asset address (collateral/lending).
     * @param loanInitMaxLtvBps Per-asset init-LTV ceiling in bps (e.g., 8000 for 80%).
     *        Bounded to [RISK_PARAMS_MAX_LTV_BPS_MIN, BASIS_POINTS]; `BASIS_POINTS`
     *        is the same as no ceiling.
     */
    function updateRiskParams(
        address asset,
        uint256 loanInitMaxLtvBps
    ) external onlyRole(LibAccessControl.RISK_ADMIN_ROLE) {
        if (asset == address(0)) revert InvalidAsset();
        // Setter-range audit (2026-05-02): bounded floor on the LTV
        // ceiling. Previously maxLtv was only `> 0`, which allowed a
        // degenerate `1`-bp setting that disables borrowing for the
        // asset; surfaced via `ParameterOutOfRange`.
        if (
            loanInitMaxLtvBps < LibVaipakam.RISK_PARAMS_MAX_LTV_BPS_MIN ||
            loanInitMaxLtvBps > LibVaipakam.BASIS_POINTS
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "loanInitMaxLtvBps",
                loanInitMaxLtvBps,
                uint256(LibVaipakam.RISK_PARAMS_MAX_LTV_BPS_MIN),
                LibVaipakam.BASIS_POINTS
            );
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RiskParams storage params = s.assetRiskParams[asset];
        params.loanInitMaxLtvBps = loanInitMaxLtvBps;

        emit RiskParamsUpdated(asset, loanInitMaxLtvBps);
    }

    /**
     * @notice #394 Lever A — retune the runtime loan-ADMISSION Health Factor
     *         floor (the non-tiered init gate + every restore/maintain/preview
     *         HF check). This is the protocol's per-deploy risk-appetite knob:
     *         tighten it in a volatile regime, loosen it for a proven-safe
     *         book — WITHOUT a contract redeploy.
     * @dev    Range-bounded to `[MIN_ADMISSION_HEALTH_FACTOR,
     *         MAX_ADMISSION_HEALTH_FACTOR]` (1.2e18 … 2.0e18); the default
     *         (unset) is `MIN_HEALTH_FACTOR` (1.5e18). RISK_ADMIN_ROLE-gated,
     *         same as {updateRiskParams}, and like it NOT pause-gated so
     *         the floor can be set before launch (#945). The optimistic delta+cooldown
     *         "risk-steward" machinery is intentionally deferred to the
     *         governance card (#404) — this ships the bounded direct setter.
     *
     *         Deliberately does NOT touch the *liquidation* trigger
     *         (`HF_LIQUIDATION_THRESHOLD`, 1e18) or the tiered-regime init
     *         floor (also 1e18) — only the admission floor moves. Because the
     *         floor is range-bounded ≥ 1.2e18 (> the 1e18 liquidation
     *         trigger), an admitted loan can never be born already
     *         liquidatable, in either regime. The new floor applies only to
     *         loans admitted AFTER the change — open loans were gated at their
     *         own admission time and are never retro-checked (ethos E2).
     * @param newMinHealthFactor The new admission floor, 1e18-scaled.
     */
    function setMinHealthFactor(
        uint256 newMinHealthFactor
    ) external onlyRole(LibAccessControl.RISK_ADMIN_ROLE) {
        if (
            newMinHealthFactor < LibVaipakam.MIN_ADMISSION_HEALTH_FACTOR ||
            newMinHealthFactor > LibVaipakam.MAX_ADMISSION_HEALTH_FACTOR
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "minHealthFactor",
                newMinHealthFactor,
                LibVaipakam.MIN_ADMISSION_HEALTH_FACTOR,
                LibVaipakam.MAX_ADMISSION_HEALTH_FACTOR
            );
        }
        // Fits uint64 by construction: the ceiling 2.0e18 < ~18.4e18.
        LibVaipakam.storageSlot().minHealthFactorOverride = uint64(newMinHealthFactor);
        emit MinHealthFactorSet(newMinHealthFactor);
    }

    /// @notice #394 Lever A — the live loan-admission Health Factor floor
    ///         (1e18-scaled). Returns the `MIN_HEALTH_FACTOR` default when no
    ///         override has been set.
    function getMinHealthFactor() external view returns (uint256) {
        return LibVaipakam.minHealthFactor();
    }

    /**
     * @notice Calculates the current LTV for a loan in basis points.
     * @dev LTV = (borrowedValueNumeraire * 10000) / collateralValueNumeraire.
     *      The numeraire unit cancels in the ratio — LTV is unit-agnostic.
     *      Reverts if collateral illiquid (NonLiquidAsset).
     *      Uses Oracle for prices.
     *      For Vaipakam Phase 1 single-asset; expand for multi.
     * @param loanId The loan ID.
     * @return ltv The LTV in basis points, rounded up (e.g., 7500 for 75%).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function calculateLTV(uint256 loanId) public view returns (uint256 ltv) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.id == 0 || LibLoanCollateral.amount(loan) == 0) revert InvalidLoan();

        // Explicit revert for illiquid — HF/LTV requires prices for both assets
        if (loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid)
            revert IlliquidLoanNoRiskMath();

        (uint256 borrowedValueNumeraire, uint256 collateralValueNumeraire) = _computeNumeraireValues(loan);
        if (collateralValueNumeraire == 0) revert ZeroCollateral();

        // Rounded UP, like the debt leg, with the collateral leg rounded
        // down (both 1e18-scaled, #2419): a loan over its cap by any part of
        // a basis point reads as over it, and one exactly at its cap reads as
        // at it, so no cap needs another value. One rule: {LibRiskMath.ltvBps}.
        ltv = LibRiskMath.ltvBps(borrowedValueNumeraire, collateralValueNumeraire);
    }

    /**
     * @notice Calculates the Health Factor (HF) for a loan.
     * @dev HF = (collateralValueNumeraire * liqThresholdBps / 10000) / currentBorrowBalanceNumeraire; scaled to 1e18.
     *      The numeraire unit cancels in the ratio — HF is unit-agnostic.
     *      Includes accrued interest in borrow balance.
     *      Reverts if collateral illiquid (NonLiquidAsset).
     *      Uses Oracle for prices.
     *      For Vaipakam Phase 1 single-asset; expand for multi.
     * @param loanId The loan ID.
     * @return healthFactor The HF scaled to 1e18 (e.g., 1.5e18 = 1.5).
     */
    function calculateHealthFactor(
        uint256 loanId
    ) public view returns (uint256 healthFactor) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.id == 0 || LibLoanCollateral.amount(loan) == 0) revert InvalidLoan();

        // Explicit revert for illiquid — HF requires prices for both assets
        if (loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid)
            revert IlliquidLoanNoRiskMath();

        (uint256 borrowValueNumeraire, uint256 collateralValueNumeraire) = _computeNumeraireValues(loan);


        // PR2 of internal-match work: per-asset `liqThresholdBps` was
        // retired. HF now reads the snapshotted per-tier liquidation
        // threshold from the loan itself (`liquidationLtvBpsAtInit`),
        // so tier degradation mid-loan never re-gates existing loans.
        uint256 liqThresholdBps = uint256(loan.liquidationLtvBpsAtInit);
        // Rounds DOWN on both steps — HF is slightly under-reported, which
        // means liquidation may trigger marginally earlier than theoretical.
        // Lender-favourable (the safe direction), as are the legs: debt
        // rounded up, collateral down, both at 1e18 precision (#2419). The
        // error is a few units of the last digit of HF_SCALE. No borrow
        // reads as an infinite HF. One rule, full precision:
        // {LibRiskMath.healthFactor}.
        healthFactor = LibRiskMath.healthFactor(
            collateralValueNumeraire, liqThresholdBps, borrowValueNumeraire
        );
    }

    /**
     * @notice Checks if loan is in high volatility state (collateral << loan).
     * @dev For abnormal fallback; uses LTV > threshold. View func.
     * @param loanId Loan ID.
     * @return isCollateralCollapsed True if high volatility (LTV > VOLATILITY_LTV_THRESHOLD_BPS or HF < 1e18).
     */
    function isCollateralValueCollapsed(
        uint256 loanId
    ) external view returns (bool isCollateralCollapsed) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.id == 0 || LibLoanCollateral.amount(loan) == 0) revert InvalidLoan();
        if (loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid)
            revert IlliquidLoanNoRiskMath();

        // Single-pass: fetch prices + decimals once and derive both LTV and
        // HF from the shared (borrowNumeraire, collateralNumeraire) pair.
        (uint256 borrowValueNumeraire, uint256 collateralValueNumeraire) = _computeNumeraireValues(loan);
        if (collateralValueNumeraire == 0) revert ZeroCollateral();

        uint256 ltv = LibRiskMath.ltvBps(borrowValueNumeraire, collateralValueNumeraire);

        // PR2 of internal-match work: read snapshotted per-tier
        // liquidation threshold from the loan instead of the retired
        // per-asset `liqThresholdBps`. Same rule as {calculateHealthFactor}.
        uint256 hf = LibRiskMath.healthFactor(
            collateralValueNumeraire,
            uint256(loan.liquidationLtvBpsAtInit),
            borrowValueNumeraire
        );

        return ltv > LibVaipakam.cfgVolatilityLtvThresholdBps() || hf < LibVaipakam.HF_SCALE;
    }

    /**
     * @notice Permissionless liquidation trigger if Health Factor < 1e18 for liquid collateral.
     * @dev Uses the configured 0x proxy for the swap. The contract constructs the
     *      swap calldata itself, embedding an oracle-derived `minOutputAmount`
     *      equal to 94% of expected proceeds (README §7: 6% slippage ceiling).
     *      If the DEX rejects that minimum — e.g. due to excess slippage, thin
     *      liquidity, market stress, or any technical failure — execution falls
     *      back to a claimable full-collateral position for the lender via the
     *      Vaipakam NFT claim flow (README §3 lines 140–141). The conversion
     *      literally does not execute in the fallback case because the DEX call
     *      reverts before any collateral leaves the diamond.
     *      Deducts the caller's reward to the liquidator, remainder to lender on success.
     *      Requires KYC for liquidator if bonusNumeraire > threshold.
     *      Updates loan to Defaulted, marks NFTs Claimable.
     *      Emits HFLiquidationTriggered on success, LiquidationFallback on fallback.
     * @param loanId The loan ID to liquidate.
     */

    /// @dev #658 — single-copy bridge to the cross-facet eager-consolidation
    ///      entry. RiskFacet sits ~347 bytes under EIP-170, so it CANNOT inline
    ///      `LibConsolidation.consolidateToHolder`; instead every liquidation
    ///      entry calls this one private helper (one `crossFacetCall` body,
    ///      compiled once) which routes both sides through
    ///      {ConsolidationFacet.eagerConsolidateBothSides} (Tier2 skip-not-block,
    ///      a side whose token refuses the move stays where it is;
    ///      internal-only). Each entry-point call site is then a cheap internal
    ///      jump, keeping the facet under the limit. `bytes4(0)` bubbles a
    ///      genuine move revert raw (consistent with the direct hooks in
    ///      RepayFacet / DefaultedFacet).
    function _eagerConsolidateBothSides(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                ConsolidationFacet.eagerConsolidateBothSides.selector,
                loanId
            ),
            bytes4(0)
        );
    }

    /**
     * @notice Liquidate an Active loan whose Health Factor is below 1. The
     *         chain decides, before anything is sold, whether the loan is
     *         brought back or closed ({ILiquidationForm.liquidationForm});
     *         the caller doesn't choose. Brought back: only the collateral
     *         that returns its health to its target is sold, and the loan
     *         stays open; when that sale can't be made it is undone and the
     *         failure recorded, and the loan stays open too. Closed: only the
     *         collateral its debt needs is sold.
     * @param loanId       The loan.
     * @param sellAmount   The collateral amount the try-list's quotes were
     *                     built for. Must lie between
     *                     `previewForcedSale(loanId, HealthFactorLiquidation)`'s
     *                     `sell` and `maxSell` at the settling block, else the
     *                     call reverts `ForcedSaleQuoteOutOfRange` and nothing
     *                     moves (quote again). Ignored when an internal match
     *                     settles the loan instead.
     * @param adapterCalls Keeper-ranked swap try-list, best first.
     */
    function triggerLiquidation(
        uint256 loanId,
        uint256 sellAmount,
        LibSwap.AdapterCall[] calldata adapterCalls
    ) external nonReentrant whenNotPaused {
        // T-090 v1.1 (#389) §5.8 layer 2 — if a v1.1 intent commit
        // is live, force-cancel it (return collateral + clear
        // state + emit `SwapToRepayIntentForceCancelled`) when
        // HF < `HF_LIQUIDATION_THRESHOLD`; otherwise revert
        // `IntentPending` so the borrower keeps the 5min + 24h
        // window. No-op when no commit is live.
        // Inline storage pre-check so this entry point stays callable on
        // diamonds that haven't cut `SwapToRepayIntentFacet` (the
        // scenario suite + other diamond test harnesses that select
        // facets a la carte). When no v1.1 intent commit is live for
        // this loan, the cross-facet call is skipped entirely and we
        // proceed straight to the standard liquidation flow.
        if (LibVaipakam.storageSlot().intentCommits[loanId].orderHash != bytes32(0)) {
            SwapToRepayIntentFacet(address(this)).forceCancelIntentFor(
                loanId, SwapToRepayIntentFacet.ForceCancelReason.HFBelowLiquidationThreshold
            );
        }
        // Tier-1 sanctions gate. The 3% liquidator bonus flows to
        // msg.sender — value receipt by a sanctioned wallet, blocked.
        // Anyone unflagged can still call this; liquidation is not
        // denied, just denied to sanctioned bots / liquidators.
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert InvalidLoan();

        // #1005 (S9) — a forced liquidation must attempt at least one enabled
        // swap route before it can route into the full-collateral fallback.
        // `LibSwap.swapWithFailover` reverts `NoEnabledSwapRoute` when the
        // try-list is empty or every entry is a governance-disabled venue (so a
        // permissionless caller can't push an eligible loan into FallbackPending
        // with zero DEX attempts), rolling back the collateral withdrawal below.

        // T-086 step 10 — clear any live prepay listing FIRST so
        // the borrower-position NFT is unlocked + the diamond /
        // vault / executor bookkeeping is consistent before this
        // facet starts moving collateral. Idempotent no-op when
        // no listing is live. See design doc §5.4.
        s; // suppress unused-storage warning; the library reads it.
        LibPrepayCleanup.clearActiveListing(loan, loanId);

        // l2 circuit breaker: block HF-based liquidation when the sequencer
        // is down or still in the 1h grace window. Chainlink prices and
        // AMM pools may be stale under those conditions, so a swap here
        // would execute against mispriced state and either cross heavy
        // slippage or unfairly punish the borrower. Time-based defaults
        // (DefaultedFacet) also revert while the sequencer is unhealthy
        // (its own sequencer-health gate) rather than transferring collateral.
        if (!OracleFacet(address(this)).sequencerHealthyRecording()) {
            revert SequencerUnhealthy();
        }

        // HF-based liquidation always requires HF < 1. Time-based defaults are handled
        // separately in DefaultedFacet. Without this guard, healthy loans become
        // permissionlessly liquidatable once the grace period passes.
        ILiquidationForm.Verdict memory v = LibLiquidationForm.read(loanId);
        if (v.healthFactor >= LibVaipakam.HF_SCALE) revert HealthFactorNotLow();

        // #658 — HF-liquidation is a BOTH-SIDE close-out: it pays the lender and
        // returns any surplus to the borrower. Consolidate each transferred
        // side to its current holder BEFORE the swap
        // settlement below, so proceeds/surplus route correctly.
        _eagerConsolidateBothSides(loanId);

        // The collateral lien stays live: the forced-sale host lowers it by
        // exactly what it sells (#2796), so the collateral the sale leaves
        // stays protected in the borrower's vault until their claim.

        // Execution routing (README §1): a loan whose collateral was liquid
        // at opening is never refused on a live depth read (#4474, PRC-514):
        // the sale below is tried at its least output and the fallback
        // shares by worth when no route makes it. A distrusted price still
        // refuses (#666). A loan illiquid at opening is refused from its
        // recorded standing, never from a live depth read.
        if (!LibDefaultRoute.liquidationSellable(loan)) revert NonLiquidAsset();

        // #2796 — the forced-sale host sizes the sale to the debt (the least
        // collateral whose worst-case proceeds cover the debt plus the
        // largest charges, at the keeper's quoted `sellAmount`), lowers the
        // lien by it, pulls it under the move-out exemption (#821: a borrower
        // flagged after init never bricks the liquidation), sells it through
        // the caller-ranked failover, and divides the proceeds: keeper bonus,
        // the lender's debt in full, the 2% handling fee on the debt
        // subordinated to the lender, and the rest held for the borrower
        // beside the collateral the sale did not take. When every route fails
        // or the token refuses to leave the vault, the sale is undone, it
        // returns `sold = false` with the whole collateral still in the
        // borrower's vault under its lien, and the loan enters the fallback
        // there (#1005: an empty or all-disabled try-list reverts
        // `NoEnabledSwapRoute` instead) — once the fallback is open (#3538: an earlier failed sale of the
        // loan at least `LibFallbackGate.MIN_SPAN` old). Before that, a
        // failed sale is undone and only recorded (`fallbackDeferred`).
        ForcedSaleFacet.ForcedSaleOutcome memory out =
            _sellToNeed(loanId, v.slice, sellAmount, adapterCalls);
        if (!out.sold) {
            // #3538 — every route failed but the fallback is not open yet:
            // the sale was undone and only the failure recorded. A sale that
            // was to bring the loan back never opens it.
            if (!out.fallbackDeferred) _enterFallback(loanId);
            return;
        }

        // Tiered KYC check for liquidator based on bonus value (README §16).
        _assertLiquidatorKyc(loan.principalAsset, out.keeperBonus);

        // Brought back: the sale host booked the part sale and stated it.
        if (out.loanOpen) return;

        // Close loan — liquidation is triggered only from Active (HF < 1.0).
        // #1132 (S10 central enforcement) — route through the
        // `EncumbranceMutateFacet.terminalize` host so the validated Active→Defaulted
        // transition AND both holders' fail-closed frozen-claimant markers land
        // in one place (the per-branch standalone registers above were folded here).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalize.selector,
                loanId,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.Defaulted
            ),
            bytes4(0)
        );

        // HF liquidation → borrower loses interaction rewards, lender keeps hers.
        LibInteractionRewards.closeLoan(loanId, /* borrowerClean */ false, /* lenderForfeit */ false);

        // Update NFT status to Claimable — burns happen in ClaimFacet after lender claims
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.lenderTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanLiquidated
            ),
            NFTStatusUpdateFailed.selector
        );

        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.borrowerTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanLiquidated
            ),
            NFTStatusUpdateFailed.selector
        );

        emit HFLiquidationTriggered(loanId, msg.sender, out.proceeds);
    }

    /// @dev Tiered-KYC gate on the liquidator bonus (README §16), shared by the
    ///      part sale and the close so the numeraire math + threshold check
    ///      live in one place. Prices `bonus` in the principal
    ///      asset to a 1e18 USD numeraire and reverts `KYCRequired` if the
    ///      caller isn't cleared for that value tier. No-op when KYC enforcement
    ///      is off (retail default — `meetsKYCRequirement` short-circuits true).
    function _assertLiquidatorKyc(address principalAsset, uint256 bonus) private view {
        // Rounded down, as every threshold comparison is (#2419).
        uint256 bonusNumeraire = NumeraireValueFacet(address(this))
            .getNumeraireValue(principalAsset, bonus, false);
        if (!ProfileFacet(address(this)).meetsKYCRequirement(msg.sender, bonusNumeraire))
            revert KYCRequired();
    }

    /// @dev #1566 S2a: the swap failed, so enter FallbackPending through the
    ///      one fallback-custody host, {FallbackCustodyFacet.enterFallback}.
    ///      It replaced this facet's `_fullCollateralTransferFallback`, whose
    ///      code was identical to DefaultedFacet's copy. The entry reads no
    ///      caller context (only `loanId`, storage and the Diamond's own
    ///      address), so the self-call is behaviour-identical; its
    ///      non-empty revert bytes bubble verbatim (an empty one surfaces as
    ///      `bytes4(0)`). A private helper so the call's encoding
    ///      stays out of `triggerLiquidation`'s near-ceiling viaIR frame.
    function _enterFallback(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                FallbackCustodyFacet.enterFallback.selector,
                loanId
            ),
            bytes4(0)
        );
    }

    // Internal helper for current borrow balance with accrued interest
    /// @dev `_calculateCurrentBorrowBalance` (seconds-precise borrow balance)
    ///      was promoted to {LibEntitlement.currentBorrowBalance} in the #66
    ///      RiskFacet/RiskMatchLiquidationFacet split so both facets share
    ///      one accrual model. Call sites here now read the library helper.

    /// @dev Each side of `loan` valued in the active numeraire (USD by
    ///      post-deploy default), 1e18-scaled, through the one shared rule
    ///      ({NumeraireValueFacet.getNumeraireValue}, #2419). The debt (the
    ///      current borrow balance, accrued interest included) rounds UP and
    ///      the collateral DOWN, so every ratio built on the pair — LTV, HF,
    ///      the collapse test — errs
    ///      toward the lender, by at most one 1e-18 unit per side. Used by
    ///      calculateLTV, calculateHealthFactor and isCollateralValueCollapsed
    ///      (one fetch for both of the latter's ratios).
    function _computeNumeraireValues(
        LibVaipakam.Loan storage loan
    ) internal view returns (uint256 borrowValueNumeraire, uint256 collateralValueNumeraire) {
        NumeraireValueFacet values = NumeraireValueFacet(address(this));
        borrowValueNumeraire = values.getNumeraireValue(
            loan.principalAsset,
            LibEntitlement.currentBorrowBalance(loan),
            true
        );
        collateralValueNumeraire = values.getNumeraireValue(
            LibLoanCollateral.asset(loan),
            LibLoanCollateral.amount(loan),
            false
        );
    }

    // `_getZeroExProxy` + `_getAllowanceTarget` (previously here)
    // removed in #148 Phase 5 — leftovers from the pre-Phase-7a
    // 0x-direct liquidation path that was replaced by the swap
    // adapter pattern (`AggregatorAdapterBase` + per-aggregator
    // adapters). Live liquidation paths now read `zeroExProxy` /
    // `allowanceTarget` via `LibVaipakam.storageSlot()` directly at
    // each call site. The commented-out legacy block earlier in this
    // file (around line 1625) is the original 0x-direct flow these
    // wrappers existed to serve; leaving it in place as history.

    /// @dev #2796 — the single-route HF liquidation's sale, sized to need,
    ///      on the one forced-sale host ({ForcedSaleFacet.sellToNeed}). Its own
    ///      frame keeps the outcome decode off `triggerLiquidation`'s stack.
    ///      `slice` is the part of the debt a sale that brings the loan back
    ///      pays, 0 for a sale that closes it.
    function _sellToNeed(
        uint256 loanId,
        uint256 slice,
        uint256 sellAmount,
        LibSwap.AdapterCall[] calldata adapterCalls
    ) private returns (ForcedSaleFacet.ForcedSaleOutcome memory) {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    ForcedSaleFacet.sellToNeed,
                    (
                        loanId,
                        ForcedSaleFacet.ForcedSaleKind.HealthFactorLiquidation,
                        slice,
                        sellAmount,
                        adapterCalls,
                        new LibSwap.SplitCall[](0),
                        msg.sender
                    )
                ),
                bytes4(0)
            ),
            (ForcedSaleFacet.ForcedSaleOutcome)
        );
    }
}
