// src/libraries/LibCollateralStamp.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibPriceRead} from "./LibPriceRead.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {CollateralConcentrationFacet} from "../facets/CollateralConcentrationFacet.sol";

/**
 * @title  LibCollateralStamp
 * @author Vaipakam Developer Team
 * @notice The ONE rule for the risk stamps a loan takes from its collateral
 *         asset: the liquidation loan-to-value, the opening loan-to-value
 *         cap, the concentration level at opening and the discounted
 *         liquidation's tier and discount.
 * @dev    Taken at origination ({LoanFacet}) and taken again when a loan's
 *         collateral is swapped for another asset ({CollateralSwapFacet},
 *         #4191), so the two cannot stamp differently. Every later reader
 *         (health factor, partial withdrawal, the cure, the swap-to-repay
 *         guards, the discounted liquidation) reads the stamps, never the
 *         live figures.
 *
 *         `fresh` says the loan's stamps are still zero (origination). A
 *         fresh stamp writes only what is not zero, which keeps the opening
 *         path's gas where it was; a re-stamp writes every field, so a stamp
 *         the new asset does not earn is cleared rather than kept from the
 *         old one.
 *
 *         #4475 — the borrower's bound. The liquidation line and the
 *         discount bind the borrower for the loan's life, and both come from
 *         depth that can move inside the opening transaction. So every stamp
 *         is taken against a bound the borrower agreed to, like a slippage
 *         bound: the lowest liquidation line and the largest discount they
 *         accept. A stamp outside it reverts {OpeningStampBelowBound} with
 *         the figures, so nobody can lower what the borrower gets; they can
 *         only make the step fail. A discount of none (the discounted route
 *         closed for the loan) always meets the bound. Collateral that is not
 *         liquid stamps no line and no discount, so it meets any bound.
 */
library LibCollateralStamp {
    /// @notice #4475 — the borrower's bound on what a stamp may record.
    ///         "No bound" is `minLiquidationLtvBps = 0` and
    ///         `maxLiqDiscountBps = 10000` ({none}); a client that does not
    ///         set a bound must sign exactly that. The two fields are not
    ///         symmetric: a zero `minLiquidationLtvBps` accepts any line,
    ///         but a zero `maxLiqDiscountBps` accepts NO discount, so it
    ///         refuses every liquid collateral that stamps one (fails
    ///         closed). Collateral that is not liquid meets any bound.
    struct Bound {
        uint16 minLiquidationLtvBps; // the lowest liquidation line accepted
        uint16 maxLiqDiscountBps; // the largest liquidation discount accepted
    }

    /// @notice #4475 — the stamp would record a liquidation line below the
    ///         borrower's bound, or a discount above it. A `boundDiscountBps`
    ///         of 0 means the borrower accepted no discount at all (see
    ///         {Bound}), so any stamped discount raises this.
    /// @param  lineBps          The liquidation line the stamp would record.
    /// @param  boundLineBps     The lowest line the borrower accepts.
    /// @param  discountBps      The discount the stamp would record.
    /// @param  boundDiscountBps The largest discount the borrower accepts.
    error OpeningStampBelowBound(uint256 lineBps, uint256 boundLineBps, uint256 discountBps, uint256 boundDiscountBps);

    /// @notice The bound that accepts any stamp: for a step that binds no
    ///         borrower (a lender-sale vehicle, whose loan record carries the
    ///         sold loan's own terms).
    function none() internal pure returns (Bound memory b) {
        b.maxLiqDiscountBps = 10_000;
    }

    /// @notice Stamp `loan` from its current `collateralAsset`, inside the
    ///         borrower's bound.
    /// @param  loan                The loan, with `collateralAsset` final.
    /// @param  collateralLiquidity The collateral's liquidity as read now.
    /// @param  fresh               True at origination (stamps all zero).
    /// @param  bound               #4475 — the borrower's bound.
    function stamp(
        LibVaipakam.Loan storage loan,
        LibVaipakam.LiquidityStatus collateralLiquidity,
        bool fresh,
        Bound memory bound
    ) internal {
        loan.collateralLiquidity = collateralLiquidity;
        if (collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid) {
            if (!fresh) _clear(loan);
            return;
        }
        uint8 effTier = effectiveTier(LibLoanCollateral.asset(loan));
        loan.liquidationLtvBpsAtInit = uint16(LibVaipakam.cfgTierLiquidationLtvBps(effTier));
        // #3685 — the cap and the concentration level from the one host the
        // admission gate reads, so the stamp and the gate cannot differ. At
        // origination the same call admits what the loan adds to its
        // collateral's pledged total under the exposure limit (#4164,
        // PRC-540); a collateral swap asks the limit in its own check
        // (`CollateralSwapCheckFacet.requireSwapAdmissible`), after the lien
        // has moved the pledge onto the new asset.
        (uint256 assetCap,, uint8 level,) = fresh
            ? CollateralConcentrationFacet(address(this)).openingCap(loan.id)
            : CollateralConcentrationFacet(address(this)).newLoanInitLtvCapBps(LibLoanCollateral.asset(loan));
        loan.initLtvCapBpsAtInit = uint16(assetCap);
        if (level != 0 || !fresh) LibVaipakam.storageSlot().loanConcentrationAtInit[loan.id] = level;
        _stampLiqDiscount(loan, effTier, fresh);
        requireInsideBound(loan, bound);
    }

    /// @notice #4475 — the one check of the borrower's bound, on the figures
    ///         the loan records: run after a fresh stamp, and by a step that
    ///         hands a loan's existing stamp to a new borrower (the
    ///         obligation handover), which stamps nothing. A loan whose
    ///         collateral is not liquid records no stamp and meets any bound.
    function requireInsideBound(LibVaipakam.Loan storage loan, Bound memory bound) internal view {
        if (loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid) return;
        uint256 line = loan.liquidationLtvBpsAtInit;
        uint256 discount = loan.liqDiscountBpsAtInit;
        if (line < bound.minLiquidationLtvBps || discount > bound.maxLiqDiscountBps) {
            revert OpeningStampBelowBound(line, bound.minLiquidationLtvBps, discount, bound.maxLiqDiscountBps);
        }
    }

    /// @dev #910 / #3351 — the discounted liquidation's tier and discount:
    ///      the lower of the collateral's CLOSE-OUT depth tier and its
    ///      confidence tier (#4083). The close-out read credits each pool's
    ///      window-mean depth at the feed price, so a price pushed or depth
    ///      pulled in this block cannot lower it. A tier of 0 stamps nothing,
    ///      and the discounted route refuses such a loan. The read is a plain
    ///      call: a swallowed out-of-gas would let the caller's gas limit
    ///      choose the stamp.
    ///
    ///      The route is open only to a loan whose collateral had an
    ///      effective tier at its opening (PRC-535, PRC-615): `openingTier`
    ///      is that tier, the one the loan's other figures were stamped from,
    ///      and a zero there stamps nothing whatever the close-out depth
    ///      reads (the two are separate reads, and the close-out one is not
    ///      held to the opening floor probe). A re-stamp (the collateral
    ///      swap) keeps a closed route closed: a loan that opened without the
    ///      route never gains it later (PRC-535's "for the loan's life").
    function _stampLiqDiscount(LibVaipakam.Loan storage loan, uint8 openingTier, bool fresh) private {
        bool closedForLife = !fresh && loan.liqDiscountTierAtInit == 0;
        // #4083 — the close-out tier under the asset's confidence tier.
        uint8 tier = closedForLife ? 0 : _liqDiscountTierFrom(LibLoanCollateral.asset(loan), openingTier);
        if (tier == 0) {
            if (!fresh) {
                loan.liqDiscountTierAtInit = 0;
                loan.liqDiscountBpsAtInit = 0;
            }
            return;
        }
        loan.liqDiscountTierAtInit = tier;
        loan.liqDiscountBpsAtInit = LibVaipakam.effectiveTierLiqDiscountBps(tier);
    }

    /// @notice The effective liquidity tier a loan on `asset` stamps its
    ///         liquidation line from.
    /// @dev    Low-level staticcall + fallback so the stamp stays operational
    ///         on test diamonds that don't cut `getEffectiveLiquidityTier`
    ///         into their oracle surface. Failure ⇒ tier 0 (unclassified),
    ///         whose liquidation loan-to-value is the conservative lowest-tier
    ///         default. A read that ran short of gas reverts by name instead,
    ///         so the caller's gas limit cannot pick the tier stamped on the
    ///         loan (#3504).
    function effectiveTier(address asset) internal view returns (uint8) {
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset));
        return ok ? abi.decode(ret, (uint8)) : 0;
    }

    /// @notice The liquidation line a loan on liquid `asset` would stamp now.
    ///         {stamp} and the preview ({CollateralConcentrationFacet.getOpeningStamp},
    ///         #4475) both read the same tier, so they cannot differ.
    function liquidationLtvBps(address asset) internal view returns (uint16) {
        return uint16(LibVaipakam.cfgTierLiquidationLtvBps(effectiveTier(asset)));
    }

    /// @notice #910 / #3351 / #4083 — the discounted liquidation's tier a
    ///         loan opened now on liquid `asset` would stamp: zero when the
    ///         asset has no effective tier at opening (PRC-535, PRC-615),
    ///         else its close-out depth tier under its confidence tier. 0
    ///         stamps nothing, and the discounted route refuses such a loan.
    function liqDiscountTier(address asset) internal view returns (uint8) {
        return _liqDiscountTierFrom(asset, effectiveTier(asset));
    }

    /// @dev The close-out tier under the confidence tier, or zero when the
    ///      opening tier is zero. A plain call: a swallowed out-of-gas would
    ///      let the caller's gas limit choose the stamp.
    function _liqDiscountTierFrom(address asset, uint8 openingTier) private view returns (uint8) {
        if (openingTier == 0) return 0;
        return OracleFacet(address(this)).getEffectiveCloseOutLiquidityTier(asset);
    }

    /// @dev Clear every collateral stamp (a re-stamp onto an asset that is
    ///      not liquid; the swap refuses that before it stamps).
    function _clear(LibVaipakam.Loan storage loan) private {
        loan.liquidationLtvBpsAtInit = 0;
        loan.initLtvCapBpsAtInit = 0;
        loan.liqDiscountTierAtInit = 0;
        loan.liqDiscountBpsAtInit = 0;
        delete LibVaipakam.storageSlot().loanConcentrationAtInit[loan.id];
    }
}
