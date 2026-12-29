// src/libraries/LibNewLoanRisk.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibLoanFigures} from "./LibLoanFigures.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {RiskFacet} from "../facets/RiskFacet.sol";
import {CollateralConcentrationFacet} from "../facets/CollateralConcentrationFacet.sol";

/**
 * @title  LibNewLoanRisk
 * @author Vaipakam Developer Team
 * @notice The ONE risk check a loan must pass to be taken on as new: its
 *         loan-to-value within the cap a new loan on its collateral gets
 *         today, and its health factor at or above today's admission floor.
 * @dev    Two entries, one check. {requireOpening} is the binding accept's
 *         ({LoanFacet}, every both-liquid pair, {LibInitRiskGate.applies}),
 *         on the figures the loan recorded in the same call.
 *         {requireAdmissible} reads them live, never from the loan's
 *         snapshots: whether a new loan in this position would be admitted
 *         now. It is asked by the instant-market takeover
 *         ({InstantTakeoverFacet}), which hands an open loan to a lender who
 *         takes it on as new (InstantMarketDesign §7). Two copies of this rule
 *         drifted once (the takeover held every loan to the 1.5 default), so
 *         it lives here only.
 */
library LibNewLoanRisk {
    /// @notice Revert unless loan `loanId`, as it stands now, passes the cap
    ///         and floor a new loan on its two assets gets today. For a step
    ///         that takes an open loan on as new: the instant-market takeover,
    ///         an advance, the collateral swap.
    /// @dev    Both figures come from one read of {newLoanFigures}. The health
    ///         floor is the one a loan opened now would record.
    /// @return hf The health factor the floor was checked against.
    function requireAdmissible(uint256 loanId, address collateralAsset) internal view returns (uint256 hf) {
        LibLoanFigures.Figures memory f = CollateralConcentrationFacet(address(this)).newLoanFigures(
            collateralAsset, LibVaipakam.storageSlot().loans[loanId].principalAsset
        );
        return _require(loanId, f.capBps, f.healthFloor);
    }

    /// @notice Revert unless the loan being opened passes the cap and floor it
    ///         has just recorded ({LibCollateralStamp.stamp}).
    /// @dev    The stamp is written earlier in the same call from the same
    ///         read, so the tiers are read once per opening and a loan can
    ///         never be admitted on figures other than the ones it carries.
    /// @return hf The health factor the floor was checked against, so a
    ///         caller that records the loan's opening figure states the one
    ///         it was admitted on instead of pricing the pair again.
    function requireOpening(uint256 loanId) internal view returns (uint256 hf) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        return _require(loanId, loan.initLtvCapBpsAtInit, loan.minHealthFactorAtInit);
    }

    /// @dev Depth-tiered regime: LTV within the cap (`InitLtvAboveTier`).
    ///      Untiered: LTV within the per-asset ceiling (`LTVExceeded`). Either
    ///      regime is held to the lowered cap while the collateral is at the
    ///      High concentration level (#3685).
    function _require(uint256 loanId, uint256 cap, uint256 floor) private view returns (uint256 hf) {
        (bool ltvOk, bytes memory ltvRet) =
            address(this).staticcall(abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId));
        if (!ltvOk) revert IVaipakamErrors.LTVCalculationFailed();
        uint256 ltv = abi.decode(ltvRet, (uint256));
        if (ltv > cap) {
            if (LibVaipakam.cfgDepthTieredLtvEnabled()) revert IVaipakamErrors.InitLtvAboveTier(ltv, cap);
            revert IVaipakamErrors.LTVExceeded();
        }
        hf = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
                IVaipakamErrors.HealthFactorCalculationFailed.selector
            ),
            (uint256)
        );
        if (hf < floor) revert IVaipakamErrors.HealthFactorTooLow();
    }
}
