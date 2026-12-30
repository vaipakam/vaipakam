// src/libraries/LibCollateralStamp.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibLoanFigures} from "./LibLoanFigures.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";
import {CollateralConcentrationFacet} from "../facets/CollateralConcentrationFacet.sol";

/**
 * @title  LibCollateralStamp
 * @author Vaipakam Developer Team
 * @notice The ONE rule for the risk stamps a loan takes from its two assets:
 *         its tier (PRC-662), the liquidation loan-to-value, the opening
 *         loan-to-value cap, the collateral's concentration level at opening,
 *         the discounted liquidation's tier and discount, and the closing line
 *         and target its liquidations use (PRC-670).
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
        // One read of the loan's figures, from the host the admission gate
        // reads, so the stamp and the gate cannot differ. At origination the
        // same call admits what the loan adds under the exposure limit
        // (PRC-540) and the lending limit (PRC-663); a collateral swap asks
        // the exposure limit itself (`CollateralSwapFacet._rebase`), on the
        // measured amount and before the new lien is written, and lends
        // nothing more.
        LibLoanFigures.Figures memory f = fresh
            ? CollateralConcentrationFacet(address(this)).openingFigures(loan.id)
            : CollateralConcentrationFacet(address(this))
                .newLoanFigures(LibLoanCollateral.asset(loan), loan.principalAsset);
        loan.liquidationLtvBpsAtInit = f.lineBps;
        loan.initLtvCapBpsAtInit = f.capBps;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (f.level != 0 || !fresh) s.loanConcentrationAtInit[loan.id] = f.level;
        LibVaipakam.LoanOpeningRecord storage rec = s.loanOpeningRecord[loan.id];
        rec.tier = f.tier;
        // How a liquidation closes the loan is what the borrower opened
        // under, whatever collateral it is swapped into later.
        if (fresh) {
            rec.closingLineBps = LibVaipakam.cfgClosingLineBps();
            rec.closingTargetBps = LibVaipakam.cfgClosingTargetBps();
            // The health floor the opening is held to, and every later step
            // that holds the loan to its opening terms.
            loan.minHealthFactorAtInit = f.healthFloor;
        }
        _stampLiqDiscount(loan, f, fresh);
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

    /// @dev Stamp the discounted liquidation's tier and discount
    ///      ({liqDiscountTier}). A re-stamp (the collateral swap) keeps a
    ///      closed route closed: a loan that opened without the route never
    ///      gains it later (PRC-535's "for the loan's life").
    function _stampLiqDiscount(LibVaipakam.Loan storage loan, LibLoanFigures.Figures memory f, bool fresh) private {
        bool closedForLife = !fresh && loan.liqDiscountTierAtInit == 0;
        uint8 tier = closedForLife ? 0 : liqDiscountTier(LibLoanCollateral.asset(loan), f);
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

    /// @notice #910 / #3351 / #4083 — the discounted liquidation's tier a loan
    ///         with figures `f` on liquid `asset` stamps: the lower of the
    ///         collateral's close-out tier (its close-out depth under its
    ///         confidence tier) and the lent asset's effective tier. The
    ///         close-out read credits each pool's window-mean depth at the
    ///         feed price, so a price pushed or depth pulled in this block
    ///         cannot lower it. Zero stamps nothing, and the discounted route
    ///         refuses such a loan: a loan with no tier at its opening never
    ///         has the route (PRC-535, PRC-615), whatever the close-out depth
    ///         reads.
    /// @dev    A plain call: a swallowed out-of-gas would let the caller's gas
    ///         limit choose the stamp.
    function liqDiscountTier(address asset, LibLoanFigures.Figures memory f) internal view returns (uint8 tier) {
        if (f.tier == 0) return 0;
        tier = OracleFacet(address(this)).getEffectiveCloseOutLiquidityTier(asset);
        if (f.lendingTier < tier) tier = f.lendingTier;
    }

    /// @dev Clear every collateral stamp (a re-stamp onto an asset that is
    ///      not liquid; the swap refuses that before it stamps).
    function _clear(LibVaipakam.Loan storage loan) private {
        loan.liquidationLtvBpsAtInit = 0;
        loan.initLtvCapBpsAtInit = 0;
        loan.liqDiscountTierAtInit = 0;
        loan.liqDiscountBpsAtInit = 0;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        delete s.loanConcentrationAtInit[loan.id];
        s.loanOpeningRecord[loan.id].tier = 0;
    }
}
