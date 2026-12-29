// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibReferral} from "./LibReferral.sol";
import {LibIntegrator} from "./LibIntegrator.sol";

/**
 * @title  LibFeeShares
 * @author Vaipakam Developer Team
 * @notice #4226 — the one rule for the paid slices of the initiation fee
 *         (owner decision 2026-12-02, `ReferralFeeShareDesign.md`,
 *         `IntegratorFeeShareDesign.md`). Each slice is a fixed rate of C,
 *         the fee the borrower is charged: the matcher's, when a matcher made
 *         the fill; the named integrator's; and the inviter's, during the
 *         referral period. No slice depends on another. A slice with no
 *         payee, refused or undelivered stays in the remainder, which is
 *         split between the treasury and the reserve ({LibFeeFloor}).
 *
 *         The three rates together are at most 50%, so the remainder is never
 *         under half of C. Every setter of a slice rate checks it
 *         ({requireSlicesFit}) after its write, and no integrator is paid
 *         above the integrator slice (`LibIntegrator.rateFor`), so no
 *         combination of settings can need a slice reduced at a loan.
 */
library LibFeeShares {
    /// @notice A setting would put the matcher's, the integrator's and the
    ///         inviter's slices together above the limit, all in basis points
    ///         of the fee charged.
    error SlicesAboveLimit(uint256 matcherBps, uint256 integratorBps, uint256 inviterBps, uint256 limitBps);

    /// @notice A slice rate above its own limit.
    error SliceAboveLimit(uint256 rateBps, uint256 limitBps);

    /// @notice Revert unless `rateBps` is inside one slice's limit.
    function requireSliceInLimit(uint256 rateBps) internal pure {
        if (rateBps > LibVaipakam.FEE_SLICE_BPS_MAX) revert SliceAboveLimit(rateBps, LibVaipakam.FEE_SLICE_BPS_MAX);
    }

    /// @notice Revert unless the three slice rates in force are together at
    ///         or under {LibVaipakam.FEE_SLICES_SUM_BPS_MAX}. Called by
    ///         `FeeLevelsFacet.setLifMatcherFeeBps`,
    ///         `IntegratorFacet.setIntegratorDefaultRate` and
    ///         `ReferralFacet.setInviterShareBps` after their writes.
    function requireSlicesFit() internal view {
        uint256 matcherBps = LibVaipakam.cfgLifMatcherFeeBps();
        uint256 integratorBps = LibIntegrator.sliceBps();
        (, uint256 inviterBps) = LibReferral.rates();
        if (matcherBps + integratorBps + inviterBps > LibVaipakam.FEE_SLICES_SUM_BPS_MAX) {
            revert SlicesAboveLimit(matcherBps, integratorBps, inviterBps, LibVaipakam.FEE_SLICES_SUM_BPS_MAX);
        }
    }

    /// @notice `rateBps` of the fee charged `fee`, rounded down.
    function sliceOf(uint256 fee, uint256 rateBps) internal pure returns (uint256) {
        return (fee * rateBps) / LibVaipakam.BASIS_POINTS;
    }
}
