// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibFeeLevels} from "./LibFeeLevels.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPausable} from "./LibPausable.sol";

/**
 * @title  LibInitiationFee
 * @author Vaipakam Developer Team
 * @notice #4226 — the one rule for the loan opening fee (it replaces the
 *         #3649 term curve). Every charger, preview and cap check reads it,
 *         so the amount shown is the amount charged.
 *
 *         With first-period rate `r1` (bps), first period `n` (days) and
 *         yearly rate `y` (bps), a loan of agreed term `t` days pays, on its
 *         principal `P`:
 *         - `t <= n`: `P · r1 · t / n`, the first period by the day;
 *         - `t > n`:  `P · (r1 + y · (t − n) / 365)`, the yearly rate by the
 *                     day after the first period.
 *         and never more than `P · limit · t / 365`, the yearly limit (#4536):
 *         a short term, which the first period would charge at a high yearly
 *         rate, pays the limit by the day instead. The smaller of the two is
 *         charged, for an opening, an advance and an extension alike.
 *         The amount grows with every day of term and has no step. It is
 *         computed as one full-width fraction and rounded down.
 * @dev    The settings are kept by {LibFeeLevels} and bounded at their setter
 *         (`FeeLevelsFacet`).
 */
library LibInitiationFee {
    /// @notice The four settings in force ({LibFeeLevels.openingFee}).
    function terms()
        internal
        view
        returns (uint256 firstPeriodBps, uint256 firstPeriodDays, uint256 yearlyBps, uint256 yearlyLimitBps)
    {
        return LibFeeLevels.openingFee();
    }

    /// @notice The rate for an agreed term of `termDays`, as the fraction
    ///         `num / den` of one basis point: the formula's rate or, where
    ///         that is higher, the yearly limit by the day. `firstPeriodDays`
    ///         is never zero (the setter's lower bound and the default).
    function rateFraction(
        uint256 termDays,
        uint256 firstPeriodBps,
        uint256 firstPeriodDays,
        uint256 yearlyBps,
        uint256 yearlyLimitBps
    ) internal pure returns (uint256 num, uint256 den) {
        if (termDays <= firstPeriodDays) {
            (num, den) = (firstPeriodBps * termDays, firstPeriodDays);
        } else {
            num = firstPeriodBps * LibVaipakam.LIF_YEAR_DAYS + yearlyBps * (termDays - firstPeriodDays);
            den = LibVaipakam.LIF_YEAR_DAYS;
        }
        uint256 limitNum = yearlyLimitBps * termDays;
        if (num * LibVaipakam.LIF_YEAR_DAYS > limitNum * den) return (limitNum, LibVaipakam.LIF_YEAR_DAYS);
    }

    /// @notice The initiation fee on `principal` for an agreed term of
    ///         `termDays`, before any discount.
    function feeOf(uint256 principal, uint256 termDays) internal view returns (uint256) {
        (uint256 r1, uint256 n, uint256 y, uint256 limit) = terms();
        return feeWith(principal, termDays, r1, n, y, limit);
    }

    /// @notice {feeOf} under the given settings.
    function feeWith(
        uint256 principal,
        uint256 termDays,
        uint256 firstPeriodBps,
        uint256 firstPeriodDays,
        uint256 yearlyBps,
        uint256 yearlyLimitBps
    ) internal pure returns (uint256) {
        (uint256 num, uint256 den) =
            rateFraction(termDays, firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps);
        return Math.mulDiv(principal, num, den * LibVaipakam.BASIS_POINTS);
    }

    /// @notice The rate for `termDays` in whole basis points, rounded up.
    ///         A maker's fee cap is compared against this, so a cap of `c`
    ///         admits only terms whose rate is at most `c`.
    function rateBpsUp(uint256 termDays) internal view returns (uint256) {
        (uint256 r1, uint256 n, uint256 y, uint256 limit) = terms();
        (uint256 num, uint256 den) = rateFraction(termDays, r1, n, y, limit);
        return Math.ceilDiv(num, den);
    }

    /// @notice The rate for `termDays` in whole basis points, rounded down
    ///         (the loan record's stamp; the charged amount is exact).
    function rateBpsDown(uint256 termDays) internal view returns (uint256) {
        (uint256 r1, uint256 n, uint256 y, uint256 limit) = terms();
        (uint256 num, uint256 den) = rateFraction(termDays, r1, n, y, limit);
        return num / den;
    }

    /**
     * @notice What extending `loan` now to end at `newEndTime` adds to the
     *         initiation fee, before any discount.
     * @dev    The fee depends only on the loan's total term, so an extension
     *         pays the fee at the new total term less the fee at the term
     *         already paid for, on the principal outstanding, under the
     *         settings in force now. The total term is counted from the
     *         origination start in whole days, rounded up, excluding paused
     *         time (the new term starts now and carries no pause credit, as
     *         the extension's own deadline does). Any sequence of extensions
     *         therefore pays, in sum, what one loan of the same total term
     *         pays on the same principal (each difference of rounded-down
     *         fees telescopes). A loan that paid no initiation fee
     *         (`lifTermOrigin == 0`) adds none.
     * @return fee           The added fee; 0 when the total term does not grow.
     * @return paidDays      The term paid for before the extension.
     * @return newPaidDays   The term paid for after it (never less than
     *                       `paidDays`).
     */
    function extensionFee(LibVaipakam.Loan storage loan, uint256 newEndTime)
        internal
        view
        returns (uint256 fee, uint256 paidDays, uint256 newPaidDays)
    {
        paidDays = loan.lifPaidDays;
        newPaidDays = paidDays;
        uint256 origin = loan.lifTermOrigin;
        if (origin == 0 || newEndTime <= origin) return (0, paidDays, paidDays);
        uint256 paused = LibPausable.pausedSecondsBetween(origin, block.timestamp);
        uint256 span = newEndTime - origin;
        uint256 runSecs = span > paused ? span - paused : 0;
        uint256 totalDays = Math.ceilDiv(runSecs, LibVaipakam.ONE_DAY);
        if (totalDays <= paidDays) return (0, paidDays, paidDays);
        newPaidDays = totalDays;
        (uint256 r1, uint256 n, uint256 y, uint256 limit) = terms();
        uint256 p = loan.principal;
        fee = feeWith(p, totalDays, r1, n, y, limit) - feeWith(p, paidDays, r1, n, y, limit);
    }
}
