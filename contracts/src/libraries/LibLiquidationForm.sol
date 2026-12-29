// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanFees} from "./LibLoanFees.sol";
import {ILiquidationForm} from "../interfaces/ILiquidationForm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title  LibLiquidationForm
 * @author Vaipakam Developer Team
 * @notice The arithmetic of a part sale: what it must raise, how what it
 *         raised divides, and how much of a loan a match may clear. Whether a
 *         liquidation is a part sale at all is decided in one place,
 *         `LiquidationFormFacet.liquidationForm`; {read} asks it.
 * @dev    Used for a loan with one collateral asset and for a basket alike,
 *         by the decision, the sale's plan, the sale's booking and the
 *         previews, so the four cannot disagree.
 */
library LibLiquidationForm {
    /// @notice How `raised` divides between the debt and its charges.
    /// @param covers    Whether `raised` pays the interest due with its
    ///                  charges. When it does not, nothing can be booked and
    ///                  the other parts are zero.
    /// @param repaid    The interest due plus the principal retired.
    /// @param lateFee   The late fee on the principal retired.
    /// @param bonus     The caller's reward, on `repaid`.
    /// @param fee       The handling fee: the rest of `raised`.
    /// @param debtAfter What the loan would still owe.
    struct Division {
        bool covers;
        uint256 repaid;
        uint256 lateFee;
        uint256 bonus;
        uint256 fee;
        uint256 debtAfter;
    }

    /// @dev One basis point of a health factor of 1.
    uint256 internal constant HF_BP = LibVaipakam.HF_SCALE / LibVaipakam.BASIS_POINTS;

    /// @notice What a liquidation of `loanId` would be now. One runtime copy.
    function read(uint256 loanId) internal view returns (ILiquidationForm.Verdict memory) {
        return ILiquidationForm(address(this)).liquidationForm(loanId);
    }

    /// @notice What a part sale paying `slice` of the debt must raise: the
    ///         slice, the handling fee and the largest reward on it, and past
    ///         the due date the late fee on it.
    function needFor(LibVaipakam.Loan storage loan, uint256 slice) internal view returns (uint256) {
        return slice
            + Math.mulDiv(slice, loan.liquidationHandlingFeeBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
            + Math.mulDiv(slice, LibLoanFees.rewardCapBps(loan), LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil)
            + LibVaipakam.lateFeeOnPrincipal(loan, slice, block.timestamp);
    }

    /**
     * @notice How a part sale's proceeds `raised` divide at reward rate
     *         `bonusBps`, in the order interest, late fee, principal.
     * @dev    With `I` the interest due, `b` the reward rate, `f` the handling
     *         fee and `l` the late-fee rate now, `k = BPS + b + f`, the
     *         principal retired is `x = (raised * BPS - I * k) / (k + l)`. The
     *         reward and the handling fee are on `I + x` only, never on the
     *         late fee. Each part rounds down and the handling fee takes the
     *         rest, so the parts always sum to `raised`.
     */
    function divide(LibVaipakam.Loan storage loan, uint256 interestDue, uint256 raised, uint256 bonusBps)
        internal
        view
        returns (Division memory d)
    {
        uint256 k = LibVaipakam.BASIS_POINTS + bonusBps + loan.liquidationHandlingFeeBps;
        if (raised * LibVaipakam.BASIS_POINTS < interestDue * k) {
            d.debtAfter = loan.principal + interestDue - (raised * LibVaipakam.BASIS_POINTS) / k;
            return d;
        }
        d.covers = true;
        uint256 x = (raised * LibVaipakam.BASIS_POINTS - interestDue * k)
            / (k + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
        d.lateFee = LibVaipakam.lateFeeOnPrincipal(loan, x, block.timestamp);
        d.repaid = interestDue + x;
        d.bonus = (d.repaid * bonusBps) / LibVaipakam.BASIS_POINTS;
        d.fee = raised - d.repaid - d.lateFee - d.bonus;
        d.debtAfter = x >= loan.principal ? 0 : loan.principal - x;
    }

    /**
     * @notice The most of its debt a match may clear on a loan the verdict
     *         `v` brings back: what brings its health to the target when the
     *         collateral leaves at the guarded price with the match fee
     *         `matchFeeBps` on top. No limit when the loan is to be closed, or
     *         when no amount matched at that fee would bring it back.
     * @dev    With debt `D`, health `h`, target `T` and line `L`, clearing `d`
     *         leaves `(hD - L * d * (1 + m)) / (D - d)`, which is `T` at
     *         `d = (T - h)D / (T - L(1 + m))`, rounded up.
     * @param lineBps The loan's liquidation line.
     */
    function matchLimit(ILiquidationForm.Verdict memory v, uint256 lineBps, uint256 matchFeeBps)
        internal
        pure
        returns (uint256)
    {
        if (v.form != ILiquidationForm.Form.BringBack) return type(uint256).max;
        uint256 lost = Math.mulDiv(
            lineBps * HF_BP, LibVaipakam.BASIS_POINTS + matchFeeBps, LibVaipakam.BASIS_POINTS, Math.Rounding.Ceil
        );
        if (v.target <= lost) return type(uint256).max;
        return Math.mulDiv(v.debt, v.target - v.healthFactor, v.target - lost, Math.Rounding.Ceil);
    }
}
