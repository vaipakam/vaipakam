// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanFigures} from "./LibLoanFigures.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {CollateralConcentrationFacet} from "../facets/CollateralConcentrationFacet.sol";
import {NumeraireValueFacet} from "../facets/NumeraireValueFacet.sol";

/**
 * @title LibRiskMath
 * @notice Pure math helpers for the system-derived collateral floor /
 *         lending ceiling validated at `OfferFacet.createOffer` time
 *         under Range Orders Phase 1 (docs/RangeOffersDesign.md §3).
 *
 *         The HF helpers solve `HF = (collateralValue × liqThresholdBps /
 *         BASIS_POINTS) × HF_SCALE / debtValue` for the unknown side at
 *         the create-time admission floor; the LTV-cap helpers solve
 *         `LTV = debtValue × BASIS_POINTS / collateralValue` at the cap.
 *         Every value is a 1e18-scaled numeraire figure from
 *         `NumeraireValueFacet` — the rule `RiskFacet._computeNumeraireValues`
 *         applies at runtime (#2419) — and every bound is rounded so that
 *         the runtime gate, with ITS rounding (debt up, collateral down, the
 *         health factor's divisions down, the loan-to-value's up), accepts
 *         the bound itself. Both kinds are exact: a floor is the smallest
 *         collateral the gate admits, a ceiling the largest debt. The gate's
 *         LTV is rounded up, so "over the cap" there is exactly
 *         `debtValue × BASIS_POINTS > capBps × collateralValue`, the test the
 *         LTV-cap bounds solve.
 *
 *         No storage beyond the tier / cap knobs. Each call is two
 *         valuation reads through the Diamond (each a price read and a
 *         `decimals()` read). A missing, stale, distrusted or zero price
 *         reverts, as it does in `OracleFacet.getAssetPrice`; it is never
 *         read as "no bound".
 *
 *         Returns the no-bound sentinel (0 for a floor, `type(uint256).max`
 *         for a ceiling) for a genuinely ILLIQUID collateral (tier 0 that
 *         does not classify Liquid) — "no HF gate at create-time, fall
 *         through to whatever the runtime gate decides at match." Same
 *         shape as `RiskFacet.calculateHealthFactor`, which doesn't enforce
 *         HF on illiquid pairs.
 */
library LibRiskMath {
    /// @notice The runtime health-factor rule, from a loan's two 1e18
    ///         numeraire leg values: `⌊⌊C·liq/BPS⌋·HF_SCALE / D⌋`, both
    ///         divisions rounded down (lender first). The single home of the
    ///         formula `RiskFacet` and `PartialWithdrawalFacet` gate on, and
    ///         the one the bound helpers below invert (#2419).
    /// @dev    Each step is a full-precision `mulDiv`, so an intermediate
    ///         product never overflows where the result fits. No debt reads as
    ///         an infinite HF; an HF of about 1.15e59 or more, whose scaled
    ///         figure would not fit in `uint256`, saturates to
    ///         `type(uint256).max`, which every gate reads the same way:
    ///         healthy.
    /// @param collateralValue Collateral value, rounded down (1e18 numeraire).
    /// @param liqThresholdBps The loan's liquidation threshold, in BPS.
    /// @param debtValue       Debt value, rounded up (1e18 numeraire).
    /// @return hf             Health factor, scaled to `HF_SCALE`.
    function healthFactor(
        uint256 collateralValue,
        uint256 liqThresholdBps,
        uint256 debtValue
    ) internal pure returns (uint256 hf) {
        if (debtValue == 0) return type(uint256).max;
        uint256 riskAdjusted =
            Math.mulDiv(collateralValue, liqThresholdBps, LibVaipakam.BASIS_POINTS);
        // ⌊R/D⌋ below ⌊max/HF_SCALE⌋ means (⌊R/D⌋ + 1)·HF_SCALE still fits,
        // so the mulDiv result does; otherwise saturate.
        if (riskAdjusted / debtValue >= type(uint256).max / LibVaipakam.HF_SCALE) {
            return type(uint256).max;
        }
        hf = Math.mulDiv(riskAdjusted, LibVaipakam.HF_SCALE, debtValue);
    }

    /// @notice The runtime loan-to-value rule, in BPS, from a loan's two 1e18
    ///         numeraire leg values: `⌈D·BPS / C⌉`, at full precision (#2419).
    ///         The single home of the ratio `RiskFacet` and
    ///         `PartialWithdrawalFacet` gate on. `collateralValue` must be
    ///         nonzero; each caller handles a zero collateral first (the
    ///         risk reads refuse it by name, the withdrawal simulation reads
    ///         it as an unbounded LTV).
    /// @dev    Rounded UP: a figure held against a cap is never rounded down
    ///         to pass under it (PRC-603). Against a cap in whole basis
    ///         points, `ltvBps > cap` is true exactly when the unrounded ratio
    ///         is over the cap; a loan exactly at its cap passes. A test that
    ///         asks for a LEAST loan-to-value must therefore ask
    ///         `ltvBps > line`, never `>=`, or a loan just under the line
    ///         would pass (`RiskMatchLiquidationFacet`).
    /// @param debtValue       Debt value, rounded up (1e18 numeraire).
    /// @param collateralValue Collateral value, rounded down (1e18 numeraire).
    function ltvBps(uint256 debtValue, uint256 collateralValue) internal pure returns (uint256) {
        return Math.mulDiv(debtValue, LibVaipakam.BASIS_POINTS, collateralValue, Math.Rounding.Ceil);
    }

    /// @notice Smallest collateral amount (in collateral-asset native
    ///         units, NOT USD) that satisfies HF >= 1.5 against the
    ///         given lending amount. Lender-side gate at offer create.
    /// @dev    Returns 0 when the collateral is genuinely illiquid —
    ///         caller treats 0 as "no bound enforced" (fall through to the
    ///         runtime gate at match time). Reverts when either leg has no
    ///         usable price (#2419).
    /// @param amountMax        The lender's `amountMax` (worst-case
    ///                         lending size used for the bound).
    /// @param principalAsset   ERC-20 the lender is offering.
    /// @param collateralAsset  ERC-20 the borrower will post.
    /// @return floor           Minimum collateral wei the lender may
    ///                         require on this offer.
    function minCollateralForLending(
        uint256 amountMax,
        address principalAsset,
        address collateralAsset
    ) internal view returns (uint256 floor) {
        if (amountMax == 0) return 0;

        // Collateral that is not liquid has no on-chain bound: `LoanFacet`
        // INTENTIONALLY lets mutually-consented illiquid matches skip the
        // HF/LTV gate, and a floor here would block a match loan creation
        // allows (Codex #1053 r2). `checkLiquidity` reverts on address(0), so
        // short-circuit it. Liquid collateral of any tier, tier 0 included,
        // gets a real bound from the pair's figures below.
        if (
            collateralAsset == address(0)
                || OracleFacet(address(this)).checkLiquidity(collateralAsset)
                    != LibVaipakam.LiquidityStatus.Liquid
        ) {
            return 0;
        }
        // The line, floor and cap a loan on these two assets gets now, from
        // one read of their one host.
        LibLoanFigures.Figures memory f =
            CollateralConcentrationFacet(address(this)).newLoanFigures(collateralAsset, principalAsset);

        // Debt leg rounded UP, as the runtime gate values it (#2419).
        uint256 principalValue = _value(principalAsset, amountMax, true);

        // Solve for the collateral value where HF == the create-time
        // admission floor.
        // The floor differs by regime ({LibVaipakam.admissionHealthFactorFloor}).
        //
        // The runtime gate computes HF = ⌊⌊C·liq/BPS⌋·HF_SCALE / D⌋, so
        // HF ≥ hfFloor ⟺ ⌊C·liq/BPS⌋ ≥ R with R = ⌈D·hfFloor / HF_SCALE⌉
        // ⟸ C ≥ ⌈R·BPS / liq⌉. Both ceilings are exact: the smallest C the
        // gate admits.
        uint256 riskAdjustedNeeded =
            Math.mulDiv(principalValue, f.healthFloor, LibVaipakam.HF_SCALE, Math.Rounding.Ceil);
        uint256 collateralValue = Math.mulDiv(
            riskAdjustedNeeded,
            LibVaipakam.BASIS_POINTS,
            f.lineBps,
            Math.Rounding.Ceil
        );

        // Back to collateral-asset native units, rounded UP: the smallest
        // amount whose value (rounded down, as the gate values collateral)
        // reaches `collateralValue`.
        floor = _amount(collateralAsset, collateralValue, true);

        // The health floor can fall below the cap's (a lowered admission
        // floor, or the depth-tiered regime, where the cap is what binds), so
        // clamp UP to the cap: an offer sized here is never refused later by
        // {LibNewLoanRisk}.
        uint256 ltvFloor =
            _amount(collateralAsset, _collateralValueForLtvCap(principalValue, f.capBps), true);
        if (ltvFloor > floor) floor = ltvFloor;
    }

    /// @notice Smallest collateral amount (collateral-asset native units)
    ///         that keeps init-LTV at or below `capBps` against the given
    ///         lending amount — the depth-tiered-LTV analog of
    ///         {minCollateralForLending}, used by `LibOfferMatch.previewMatch`
    ///         when `depthTieredLtvEnabled` so a bot's preview matches the
    ///         binding `LibNewLoanRisk.requireAdmissible` gate. `capBps` is
    ///         the effective cap = `min(assetRiskParams.loanInitMaxLtvBps,
    ///         the figure tier's cap)`.
    /// @dev    `LTV = ⌈debtValue × BASIS_POINTS / collateralValue⌉` (the loan-level
    ///         `RiskFacet.calculateLTV(loanId)` formula, which values each
    ///         leg via `RiskFacet._computeNumeraireValues` at 1e18
    ///         precision, debt up and collateral down), so `LTV ≤ capBps`
    ///         ⟺ `collateralValue ≥ ⌈debtValue × BASIS_POINTS / capBps⌉`
    ///         (exactly the gate, see the library header). Doesn't
    ///         involve `liqThresholdBps` (the LTV cap is on the *borrow*
    ///         ratio, not the liquidation trigger; and since the invariant
    ///         `capBps ≤ loanInitMaxLtvBps ≤ liqThresholdBps` holds, this floor
    ///         dominates the `HF ≥ 1e18` floor `LibNewLoanRisk.requireAdmissible`
    ///         also keeps). The pair-level `OracleFacet.calculateLTV`
    ///         preview prices in the same units but floors only the final
    ///         ratio, so it is NOT a substitute for this binding rounding;
    ///         the two differ by at most one 1e-18 unit per leg (#2419).
    ///         Returns `type(uint256).max` when `capBps == 0`
    ///         (a Tier-0 / no-borrow collateral — no positive amount
    ///         satisfies it, caller must reject). Reverts when either leg
    ///         has no usable price. Same 1e18 values + round-up-to-satisfy
    ///         convention as {minCollateralForLending}.
    /// @param amountMax        The lender's `amountMax` (worst-case lending size).
    /// @param principalAsset   ERC-20 the lender is offering.
    /// @param collateralAsset  ERC-20 the borrower will post.
    /// @param capBps           Effective init-LTV cap (basis points).
    /// @return floor           Minimum collateral wei to satisfy `LTV ≤ capBps`.
    function minCollateralForLtvCap(
        uint256 amountMax,
        address principalAsset,
        address collateralAsset,
        uint256 capBps
    ) internal view returns (uint256 floor) {
        if (amountMax == 0) return 0;
        if (capBps == 0) return type(uint256).max; // no-borrow collateral

        uint256 principalValue = _value(principalAsset, amountMax, true);
        floor = _amount(
            collateralAsset,
            _collateralValueForLtvCap(principalValue, capBps),
            true // round up — satisfy `>=` strictly
        );
    }

    /// @notice Largest lending amount (principal-asset wei) the borrower
    ///         can accept on the offer such that HF >= 1.5 with the
    ///         already-posted collateral. Borrower-side gate at offer
    ///         create.
    /// @dev    Returns `type(uint256).max` (no ceiling) when the
    ///         collateral is genuinely illiquid — fall through to the
    ///         runtime gate. Reverts when either leg has no usable price
    ///         (#2419).
    /// @param collateralAmount The borrower's posted collateral, native units.
    /// @param principalAsset   ERC-20 the borrower wants to receive.
    /// @param collateralAsset  ERC-20 the borrower is posting.
    /// @return ceiling         Max lending wei the borrower may accept.
    function maxLendingForCollateral(
        uint256 collateralAmount,
        address principalAsset,
        address collateralAsset
    ) internal view returns (uint256 ceiling) {
        if (collateralAmount == 0) return 0;

        // As {minCollateralForLending}: no on-chain bound for collateral
        // that is not liquid, one read of the pair's figures otherwise.
        if (
            collateralAsset == address(0)
                || OracleFacet(address(this)).checkLiquidity(collateralAsset)
                    != LibVaipakam.LiquidityStatus.Liquid
        ) {
            return type(uint256).max;
        }
        LibLoanFigures.Figures memory f =
            CollateralConcentrationFacet(address(this)).newLoanFigures(collateralAsset, principalAsset);

        // Collateral leg rounded DOWN, as the runtime gate values it. A
        // collateral worth nothing at 1e18 precision supports no debt.
        uint256 collateralValue = _value(collateralAsset, collateralAmount, false);

        // Solve for the debt value where HF == the create-time admission
        // floor.
        //
        // The runtime gate computes HF = ⌊A·HF_SCALE / D⌋ with
        // A = ⌊C·liq/BPS⌋, so HF ≥ hfFloor ⟸ D ≤ ⌊A·HF_SCALE / hfFloor⌋:
        // the largest debt value the gate admits, computed in the gate's
        // own two steps.
        uint256 riskAdjusted =
            Math.mulDiv(collateralValue, f.lineBps, LibVaipakam.BASIS_POINTS);
        uint256 principalValue =
            Math.mulDiv(riskAdjusted, LibVaipakam.HF_SCALE, f.healthFloor);

        // Back to principal-asset native units, rounded DOWN: the largest
        // amount whose value (rounded up, as the gate values debt) stays
        // within `principalValue` — any larger amount might fail the
        // runtime gate. Borrower-friendly in the safe sense.
        ceiling = _amount(principalAsset, principalValue, false);

        // Clamp DOWN to the cap, as {minCollateralForLending} clamps up
        // (`LTV = debt/coll ≤ cap ⟺ debtValue ≤ ⌊collateralValue × cap /
        // BASIS_POINTS⌋`, exactly the gate, see the library header).
        uint256 ltvCeiling = _amount(
            principalAsset, Math.mulDiv(collateralValue, f.capBps, LibVaipakam.BASIS_POINTS), false
        );
        if (ltvCeiling < ceiling) ceiling = ltvCeiling;
    }

    /// @notice Largest lending amount (principal-asset wei) the borrower
    ///         can accept on the offer such that the LTV at the posted
    ///         collateral stays AT OR BELOW the provided `capBps`. Sibling
    ///         of `minCollateralForLtvCap` (same caller, opposite direction
    ///         of the LTV constraint); ADR-0010 §3 added this helper so
    ///         the canonical-limit-order GTC default can derive the
    ///         borrower's effective `amountMax` at match-time using the
    ///         SAME init-LTV cap admission consults at
    ///         `LibNewLoanRisk.requireAdmissible`.
    /// @dev    Distinct from `maxLendingForCollateral` (which uses tier
    ///         LIQUIDATION LTV — the post-creation safety threshold ~80% —
    ///         and solves for HF >= 1.5). This helper takes the INIT-LTV
    ///         cap explicitly (`min(asset loanInitMaxLtvBps,
    ///         effectiveTierMaxInitLtvBps(tier))` per ADR-0010 §3) so
    ///         callers can apply the cap that admission actually enforces
    ///         rather than the looser liquidation threshold. Reusing
    ///         `maxLendingForCollateral` for the GTC derivation would
    ///         advertise borrower capacity ABOVE what admission allows —
    ///         exactly the failure mode Codex round-1 on PR #171 caught.
    ///
    ///         Returns:
    ///         - `0` if `collateralAmount == 0`
    ///         - `0` if `capBps == 0` — collateral is tagged no-borrow
    ///           (the dual of `minCollateralForLtvCap` returning
    ///           `type(uint256).max` for the same condition)
    ///         - otherwise: the largest principal amount whose value
    ///           (rounded up) is at most `⌊collateralValue × capBps /
    ///           BASIS_POINTS⌋`, with the collateral valued rounded down —
    ///           the largest amount that can definitely satisfy
    ///           `LTV ≤ capBps`; any larger amount might fail the
    ///           runtime gate.
    ///         Reverts when either leg has no usable price (#2419).
    /// @param collateralAmount The borrower's posted collateral, native units.
    /// @param principalAsset   ERC-20 the borrower wants to receive.
    /// @param collateralAsset  ERC-20 the borrower is posting.
    /// @param capBps           Effective init-LTV cap (basis points). Caller
    ///                         is expected to pass `min(asset
    ///                         loanInitMaxLtvBps,
    ///                         effectiveTierMaxInitLtvBps(tier))` to match
    ///                         `LibNewLoanRisk.requireAdmissible`.
    /// @return ceiling         Max lending wei the borrower may accept at
    ///                         the given cap.
    function maxLendingForLtvCap(
        uint256 collateralAmount,
        address principalAsset,
        address collateralAsset,
        uint256 capBps
    ) internal view returns (uint256 ceiling) {
        if (collateralAmount == 0) return 0;
        // Symmetric with `minCollateralForLtvCap`'s `capBps == 0 ⇒
        // type(uint256).max` branch (no-borrow collateral). On the
        // max-lending side, no-borrow means the borrower can accept
        // at most 0 — i.e., no match is feasible. Returning 0 keeps
        // the downstream `previewMatch` overlap check (`hi >= lo`)
        // honest: `lo = max(L.amount, B.amount) > 0`, so an offer
        // against no-borrow collateral never matches via the GTC
        // derivation path.
        if (capBps == 0) return 0;

        uint256 collateralValue = _value(collateralAsset, collateralAmount, false);

        // Solve for the debt value at LTV == capBps:
        //   debtValue ≤ ⌊collateralValue × capBps / BASIS_POINTS⌋
        //   ⟺ ⌈debtValue × BASIS_POINTS / collateralValue⌉ ≤ capBps.
        uint256 principalValue =
            Math.mulDiv(collateralValue, capBps, LibVaipakam.BASIS_POINTS);

        // Back to principal-asset wei, rounded down per the docstring.
        ceiling = _amount(principalAsset, principalValue, false);
    }

    /// @dev The smallest collateral value at which the UNROUNDED LTV,
    ///      debtValue × BASIS_POINTS / collateralValue, is at most `capBps`:
    ///      ⌈debtValue × BASIS_POINTS / capBps⌉. The runtime gate rounds that
    ///      ratio up, so it admits exactly this value and nothing smaller.
    ///      `capBps` nonzero.
    function _collateralValueForLtvCap(uint256 debtValue, uint256 capBps)
        private
        pure
        returns (uint256)
    {
        return Math.mulDiv(debtValue, LibVaipakam.BASIS_POINTS, capBps, Math.Rounding.Ceil);
    }

    /// @dev 1e18-scaled numeraire value of `amount` of `asset`, through the
    ///      shared rule (`NumeraireValueFacet`, #2419).
    function _value(address asset, uint256 amount, bool roundUp)
        private
        view
        returns (uint256)
    {
        return NumeraireValueFacet(address(this)).getNumeraireValue(asset, amount, roundUp);
    }

    /// @dev Amount of `asset` worth `value` (1e18 numeraire) — the inverse
    ///      of {_value}; see `NumeraireValueFacet.getAmountForNumeraireValue`
    ///      for what each rounding guarantees.
    function _amount(address asset, uint256 value, bool roundUp)
        private
        view
        returns (uint256)
    {
        return NumeraireValueFacet(address(this)).getAmountForNumeraireValue(asset, value, roundUp);
    }
}
