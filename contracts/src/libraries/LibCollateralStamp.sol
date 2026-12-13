// src/libraries/LibCollateralStamp.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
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
 */
library LibCollateralStamp {
    /// @notice Stamp `loan` from its current `collateralAsset`.
    /// @param  loan                The loan, with `collateralAsset` final.
    /// @param  collateralLiquidity The collateral's liquidity as read now.
    /// @param  fresh               True at origination (stamps all zero).
    function stamp(
        LibVaipakam.Loan storage loan,
        LibVaipakam.LiquidityStatus collateralLiquidity,
        bool fresh
    ) internal {
        loan.collateralLiquidity = collateralLiquidity;
        if (collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid) {
            if (!fresh) _clear(loan);
            return;
        }
        // Low-level staticcall + fallback so the stamp stays operational on
        // test diamonds that don't cut `getEffectiveLiquidityTier` into their
        // oracle surface. Failure ⇒ tier 0 (unclassified), whose liquidation
        // loan-to-value is the conservative lowest-tier default. A read that
        // ran short of gas reverts by name instead, so the caller's gas limit
        // cannot pick the tier stamped on the loan (#3504).
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, loan.collateralAsset)
        );
        uint8 effTier = ok ? abi.decode(ret, (uint8)) : 0;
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
            : CollateralConcentrationFacet(address(this)).newLoanInitLtvCapBps(loan.collateralAsset);
        loan.initLtvCapBpsAtInit = uint16(assetCap);
        if (level != 0 || !fresh) LibVaipakam.storageSlot().loanConcentrationAtInit[loan.id] = level;
        _stampLiqDiscount(loan, effTier, fresh);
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
        uint8 tier = (openingTier == 0 || closedForLife)
            ? 0
            : OracleFacet(address(this)).getEffectiveCloseOutLiquidityTier(loan.collateralAsset);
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
