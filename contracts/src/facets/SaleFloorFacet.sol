// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibNumeraireValue} from "../libraries/LibNumeraireValue.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {LibPairCalm} from "../libraries/LibPairCalm.sol";
import {BasketFacet} from "./BasketFacet.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";

/**
 * @title SaleFloorFacet
 * @author Vaipakam Developer Team
 * @notice #3359 — the one rule for how much a forced sale of collateral may
 *         lose to the market (its slippage floor). The hourly price
 *         checkpoints it reads are recorded by `PriceRecordFacet`.
 *
 *         Every forced sale used to accept up to the full
 *         `cfgMaxLiquidationSlippageBps` (6%) on every asset. That leaves
 *         room for a searcher to take up to 6% of a deep, calm sale that the
 *         market would fill for far less, and the borrower bears it. The
 *         rule here tightens the floor only where the sale is safe to
 *         tighten (owner decision 2026-11-08, "Balanced"):
 *         - the collateral's tier: the higher of the effective tier the
 *           loan recorded at its opening (`loanOpeningRecord.tier`, PRC-620)
 *           and the effective tier of that moment, with depth read as a
 *           close-out reads it (OracleFacet.getEffectiveCloseOutLiquidityTier,
 *           PRC-514, PRC-522). Tier 3 ($5M at <=2% impact) 2.5%, tier 2
 *           ($500k) 3.5%, tier 1 ($50k) 4.5% (#4422, PRC-650). So nothing
 *           after the opening widens a loan's floor; a later change of tier
 *           can only tighten it, and a sale that cannot clear at its floor
 *           takes the failed-sale rules;
 *         - the pair is calm: its oracle rate now is within 2% of the rate
 *           at BOTH of the last two hourly checkpoints, so the look-back is
 *           always at least one hour;
 *         - the collateral is worth at least 110% of the debt at the oracle.
 *         If any of those fails, or cannot be established (no checkpoint,
 *         shallow depth), the floor is the full cap at once. So a missing
 *         input can only return the sale to today's 6%, never tighten it,
 *         and a sale that a moving market needs room for always gets it.
 *
 *         What this does NOT change: the liquidator bonus (fixed, owner
 *         decision 2026-11-07), the failed-swap retry floor
 *         (FallbackCustodyFacet), and the swap-to-repay floor (the
 *         borrower's own sale).
 *
 * @dev    Read through a Diamond self-call by every forced seller, so the
 *         rule exists once: ForcedSaleFacet (sizing and the minimum output)
 *         and RiskFacet's partial liquidation. Treasury conversions
 *         (TreasuryFacet.convertTreasuryAsset, #3414) read the same market
 *         rule without the cushion ({swapFloorBps}), so every
 *         protocol-initiated swap has one slippage rule. While nobody
 *         records checkpoints, every sale uses the full cap.
 */
contract SaleFloorFacet is DiamondAccessControl {
    /// @notice Why a sale got the floor it got.
    /// @dev    Tight: every condition held, the tier figure applies.
    ///         Shallow: neither the tier the loan recorded at its opening nor
    ///         the tier of that moment clears the $50k close-out probe.
    ///         NoCheckpoint: either asset lacks one of the last two hourly
    ///         checkpoints. Moving: the pair's rate moved more than the calm
    ///         bound against a checkpoint. ThinCushion: the collateral is
    ///         worth less than the cushion share of the debt (or the debt is
    ///         zero). Unpriced: a current price could not be read.
    enum FloorReason {
        Tight,
        Shallow,
        NoCheckpoint,
        Moving,
        ThinCushion,
        Unpriced
    }

    /// @notice The floor a forced sale gets.
    /// @param bps          The most the sale may lose to the market, in bps
    ///                     of the oracle value of what it sells.
    /// @param tier         The tier the floor was read at (0..3): the higher
    ///                     of `recordedTier` and `liveTier` (PRC-650).
    /// @param reason       Why (see {FloorReason}).
    /// @param recordedTier The effective tier the loan recorded at its
    ///                     opening (PRC-620); 0 for a swap that is no loan's
    ///                     sale ({swapFloorBps}).
    /// @param liveTier     The effective tier of that moment, depth read as a
    ///                     close-out reads it.
    /// @param fromRecord   True when the recorded tier set the floor (it is
    ///                     above the tier of that moment).
    struct SaleFloor {
        uint256 bps;
        uint8 tier;
        FloorReason reason;
        uint8 recordedTier;
        uint8 liveTier;
        bool fromRecord;
    }

    /// @notice Governance changed the forced-sale floor settings. Every
    ///         figure is the one now in effect (a default where unset).
    /// @custom:event-category state-change/risk-config
    event SaleFloorConfigSet(
        uint16 tier1Bps,
        uint16 tier2Bps,
        uint16 tier3Bps,
        uint16 calmMoveBps,
        uint16 cushionBps
    );

    // ─── The rule ────────────────────────────────────────────────────────

    /**
     * @notice The slippage floor for a forced sale of loan `loanId`'s
     *         collateral, whole or in part, against a debt of `debt` in its
     *         principal asset. The cover it asks for is the loan's WHOLE
     *         pledge against that debt, read from the loan here: a sale of a
     *         part is judged by all that stands behind the loan, and no
     *         caller can hand over another amount (PRC-650).
     * @dev    The tier is the higher of the effective tier the loan recorded
     *         at its opening and the effective tier of that moment (#4422,
     *         PRC-650): the floor reads the record itself from the loan, so
     *         no caller can hand it another tier. Never above
     *         `cfgMaxLiquidationSlippageBps`: a tier figure above a lowered
     *         cap reads as the cap. The market half of the rule (depth, a
     *         current price, calm) is the one {swapFloorBps} applies; a
     *         forced sale adds the cushion on top.
     * @return f The floor, the tiers read and the reason.
     */
    function saleFloorBps(uint256 loanId, uint256 debt)
        external
        view
        returns (SaleFloor memory f)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address collateralAsset = LibLoanCollateral.asset(loan);
        address principalAsset = loan.principalAsset;
        uint256 tightBps;
        uint256 pC;
        uint256 pP;
        (f, tightBps, pC, pP) = _marketFloor(collateralAsset, principalAsset, s.loanOpeningRecord[loanId].tier);
        if (f.reason != FloorReason.Tight) return f;

        // Cushion: the collateral's value in the numeraire against the
        // debt's, both at the current oracle, read in 1e18 per whole token.
        (bool okDC, uint8 dC) = LibNumeraireValue.tryTokenDecimals(collateralAsset);
        (bool okDP, uint8 dP) = LibNumeraireValue.tryTokenDecimals(principalAsset);
        if (!okDC || !okDP) {
            f.reason = FloorReason.Unpriced;
            return f;
        }
        uint256 colValue = Math.mulDiv(LibLoanCollateral.amount(loan), pC, 10 ** dC);
        uint256 debtValue = Math.mulDiv(debt, pP, 10 ** dP, Math.Rounding.Ceil);
        if (
            debtValue == 0 ||
            colValue * LibVaipakam.BASIS_POINTS < debtValue * LibVaipakam.cfgSaleFloor().cushionBps
        ) {
            f.reason = FloorReason.ThinCushion;
            return f;
        }

        f.bps = tightBps;
    }

    /**
     * @notice #4537 C3 — the slippage floor for a forced sale of leg
     *         `legIndex` of basket loan `loanId`, against a debt of `debt` in
     *         its lending asset. One rule for every basket sale (the close-out
     *         and the open-loan steps alike), the single-asset rule read per
     *         leg:
     *         - the tier is the higher of the tier stamped on the leg at
     *           opening (`BasketFacet.stampBasketLegs`) and the leg's
     *           effective close-out tier now, so nothing after the opening
     *           widens the leg's floor and a later rise still tightens it;
     *         - the calm test is the leg's own pair with the lending asset,
     *           against that pair's last two hourly checkpoints;
     *         - the cushion test reads the WHOLE basket, every leg at the
     *           amount the sale plan is about (`legAmounts`), through the
     *           basket valuation
     *           (`IBasketHealth.basketValueOf`) against `debt`: the debt is
     *           owed against the whole basket, never against one leg.
     *         Any condition failing gives the full slippage cap, as on a
     *         single-asset sale.
     * @dev    Reverts `LibLoanCollateral.BasketLegOutOfRange` for an index
     *         past the loan's legs or a leg the opening never stamped,
     *         `BasketFacet.BasketLegCountMismatch` for a leg list of another
     *         length, and with the price reader's own error when a leg cannot be valued
     *         (fail-closed: a basket is never cushioned at a guessed figure).
     * @param loanId   The basket loan.
     * @param legIndex The leg, in the stored leg order.
     * @param legAmounts One amount per leg, in the stored leg order: the
     *                 basket the plan sells from (the stored amounts, or what
     *                 a reduce leaves before its close).
     * @param debt     The debt the cushion is measured against (a sale passes
     *                 the larger of what it settles and the whole balance).
     * @return f The floor, the tier read and the reason.
     */
    function basketLegFloorBps(uint256 loanId, uint256 legIndex, uint256[] calldata legAmounts, uint256 debt)
        external
        view
        returns (SaleFloor memory f)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        LibVaipakam.BasketLegStamp[] storage stamps = s.loanBasketLegStamps[loanId];
        if (legIndex >= legs.length) revert LibLoanCollateral.BasketLegOutOfRange(legIndex);
        if (legAmounts.length != legs.length) revert BasketFacet.BasketLegCountMismatch(legs.length, legAmounts.length);
        // A2's own refusal: a basket is stamped in its opening transaction,
        // so an unstamped one is refused rather than read at no tier.
        if (stamps.length != legs.length) revert BasketFacet.BasketLegsNotStamped(loanId);
        uint256 tightBps;
        (f, tightBps, , ) = _marketFloor(legs[legIndex].asset, s.loans[loanId].principalAsset, stamps[legIndex].tier);
        if (f.reason != FloorReason.Tight) return f;

        // The cushion values every leg. One that cannot be valued (a leg that
        // has lost its price, Codex #4861 r1) leaves the cushion unshown, so
        // the floor goes to the cap: a missing input never tightens it.
        uint256 colValue;
        uint256 debtValue;
        try IBasketHealth(address(this)).basketValueOf(loanId, legAmounts, debt) returns (uint256 c, uint256 d) {
            (colValue, debtValue) = (c, d);
        } catch {
            f.reason = FloorReason.ThinCushion;
            return f;
        }
        if (
            debtValue == 0 ||
            colValue * LibVaipakam.BASIS_POINTS < debtValue * LibVaipakam.cfgSaleFloor().cushionBps
        ) {
            f.reason = FloorReason.ThinCushion;
            return f;
        }
        f.bps = tightBps;
    }

    /**
     * @notice #3414 — the slippage floor for a protocol-initiated swap of
     *         `assetIn` into `assetOut` that is not a loan's forced sale (a
     *         treasury conversion). The same market rule as {saleFloorBps}:
     *         the tier figure of `assetIn`'s close-out depth when the pair
     *         has a current price and is calm, otherwise the full slippage
     *         cap. There is no debt, so no cushion test.
     * @dev    Never above `cfgMaxLiquidationSlippageBps`. A missing input can
     *         only return the floor to the cap, never tighten it. The caller
     *         prices the swap itself; this returns only how much of that
     *         oracle value the swap may lose.
     * @return f The floor, the tier read and the reason (never ThinCushion).
     */
    function swapFloorBps(address assetIn, address assetOut) external view returns (SaleFloor memory f) {
        uint256 tightBps;
        (f, tightBps, , ) = _marketFloor(assetIn, assetOut, 0);
        if (f.reason == FloorReason.Tight) f.bps = tightBps;
    }

    // ─── Config ──────────────────────────────────────────────────────────

    /**
     * @notice Set the forced-sale floor settings. Pass 0 for any field to
     *         restore its default.
     * @dev    ADMIN_ROLE-only (the Timelock after handover). Each tier figure
     *         must lie in [{SALE_FLOOR_TIER_BPS_MIN}, the slippage cap] on
     *         the values in force ({LibVaipakam-requireSaleFloorWithinCap};
     *         the cap's own setter asks the same rule), and
     *         the figures must not loosen as depth grows (tier 3 <= tier 2 <=
     *         tier 1). The calm bound lies in [0.5%, 10%], the cushion in
     *         [105%, 200%]. A sale already in flight is not affected; the
     *         next sale reads the new figures.
     */
    function setSaleFloorConfig(
        uint16 tier1Bps,
        uint16 tier2Bps,
        uint16 tier3Bps,
        uint16 calmMoveBps,
        uint16 cushionBps
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        uint256 cap = LibVaipakam.cfgMaxLiquidationSlippageBps();
        _inRange("saleFloorTier1Bps", tier1Bps, LibVaipakam.SALE_FLOOR_TIER_BPS_MIN, cap);
        _inRange("saleFloorTier2Bps", tier2Bps, LibVaipakam.SALE_FLOOR_TIER_BPS_MIN, cap);
        _inRange("saleFloorTier3Bps", tier3Bps, LibVaipakam.SALE_FLOOR_TIER_BPS_MIN, cap);
        _inRange(
            "saleFloorCalmMoveBps",
            calmMoveBps,
            LibVaipakam.SALE_FLOOR_CALM_MOVE_BPS_MIN,
            LibVaipakam.SALE_FLOOR_CALM_MOVE_BPS_MAX
        );
        _inRange(
            "saleFloorCushionBps",
            cushionBps,
            LibVaipakam.SALE_FLOOR_CUSHION_BPS_MIN,
            LibVaipakam.SALE_FLOOR_CUSHION_BPS_MAX
        );
        LibVaipakam.storageSlot().saleFloorCfg = LibVaipakam.SaleFloorConfig({
            tier1Bps: tier1Bps,
            tier2Bps: tier2Bps,
            tier3Bps: tier3Bps,
            calmMoveBps: calmMoveBps,
            cushionBps: cushionBps
        });
        LibVaipakam.requireSaleFloorWithinCap();
        LibVaipakam.SaleFloorConfig memory c = LibVaipakam.cfgSaleFloor();
        if (c.tier3Bps > c.tier2Bps || c.tier2Bps > c.tier1Bps) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("saleFloorTierOrder"),
                c.tier3Bps,
                0,
                c.tier1Bps
            );
        }
        emit SaleFloorConfigSet(c.tier1Bps, c.tier2Bps, c.tier3Bps, c.calmMoveBps, c.cushionBps);
    }

    /// @notice The forced-sale floor settings in effect (defaults where unset).
    function getSaleFloorConfig() external view returns (LibVaipakam.SaleFloorConfig memory) {
        return LibVaipakam.cfgSaleFloor();
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The market half of the floor rule, shared by {saleFloorBps},
    ///      {basketLegFloorBps} and {swapFloorBps}: the higher of
    ///      `recordedTier` (a loan's, or the tier a basket leg was stamped
    ///      with at opening) and `assetIn`'s effective close-out tier now
    ///      (PRC-650), a current price
    ///      for both assets, and a calm pair. Returns `f.bps` at the cap with
    ///      the reason the market half failed, or `f.reason == Tight` with
    ///      `tightBps` (the tier figure, never above the cap) for the caller
    ///      to apply once its own checks pass; `pIn`/`pOut` are the 1e18
    ///      prices read, valid only when the reason is Tight.
    function _marketFloor(address assetIn, address assetOut, uint8 recordedTier)
        private
        view
        returns (SaleFloor memory f, uint256 tightBps, uint256 pIn, uint256 pOut)
    {
        uint256 cap = LibVaipakam.cfgMaxLiquidationSlippageBps();
        f.bps = cap;
        LibVaipakam.SaleFloorConfig memory c = LibVaipakam.cfgSaleFloor();

        f.recordedTier = recordedTier;
        f.liveTier = OracleFacet(address(this)).getEffectiveCloseOutLiquidityTier(assetIn);
        f.fromRecord = recordedTier > f.liveTier;
        f.tier = f.fromRecord ? recordedTier : f.liveTier;
        uint256 tierBps = f.tier == 3 ? c.tier3Bps : f.tier == 2 ? c.tier2Bps : f.tier == 1 ? c.tier1Bps : 0;
        if (tierBps == 0) {
            f.reason = FloorReason.Shallow;
            return (f, 0, 0, 0);
        }

        bool okIn;
        bool okOut;
        (okIn, pIn) = LibPairCalm.price1e18(assetIn);
        (okOut, pOut) = LibPairCalm.price1e18(assetOut);
        if (!okIn || !okOut) {
            f.reason = FloorReason.Unpriced;
            return (f, 0, 0, 0);
        }

        // Calm: the rate now against each of the last two hours' rates (the
        // one rule, shared with the maker's price-move guard, #3358).
        LibPairCalm.Calm calm = LibPairCalm.calmNow(assetIn, assetOut, pIn, pOut, c.calmMoveBps);
        if (calm == LibPairCalm.Calm.NoCheckpoint) {
            f.reason = FloorReason.NoCheckpoint;
            return (f, 0, 0, 0);
        }
        if (calm == LibPairCalm.Calm.Moving) {
            f.reason = FloorReason.Moving;
            return (f, 0, 0, 0);
        }

        tightBps = tierBps < cap ? tierBps : cap;
        f.reason = FloorReason.Tight;
    }

    function _inRange(bytes32 name, uint256 value, uint256 lo, uint256 hi) private pure {
        if (value != 0 && (value < lo || value > hi)) {
            revert IVaipakamErrors.ParameterOutOfRange(name, value, lo, hi);
        }
    }
}
