// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibRiskMath} from "./LibRiskMath.sol";
import {LibBasketSale} from "./LibBasketSale.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {NumeraireValueFacet} from "../facets/NumeraireValueFacet.sol";

/**
 * @title  LibRepayHealth
 * @author Vaipakam Developer Team
 * @notice The one reading a partial repayment from collateral is judged by:
 *         the loan's health factor with everything owed at this moment
 *         counted as debt, the late fee on the principal included. Such a
 *         repayment sells collateral as well as retiring debt, so it is
 *         admitted only where this figure is no lower after it than before,
 *         on a single asset and on a basket, for the borrower's own step and
 *         for the exit instruction's. Nothing else about the loan's health is
 *         asked: a borrower whose loan stands above its opening limit may
 *         still improve it by any amount.
 *
 *         Before and after are read in one call, at one price and at the
 *         loan's own stamped liquidation line, and compared as they stand,
 *         with no tolerance. An asset that cannot be valued reverts the read,
 *         and so the step.
 */
library LibRepayHealth {
    /// @notice The figure for `loan` as it stands.
    function current(LibVaipakam.Loan storage loan) internal view returns (uint256) {
        uint256 interest = LibEntitlement.currentBorrowBalanceOf(loan) - loan.principal;
        if (LibLoanCollateral.isBasket(loan)) {
            return basketAt(loan, LibBasketSale.storedAmounts(loan), loan.principal, interest);
        }
        return singleAt(loan, LibLoanCollateral.amount(loan), loan.principal, interest);
    }

    /// @notice The figure for a single-asset `loan` with `collateral` left,
    ///         `principal` owed and `interest` accrued on it.
    function singleAt(LibVaipakam.Loan storage loan, uint256 collateral, uint256 principal, uint256 interest)
        internal
        view
        returns (uint256)
    {
        NumeraireValueFacet values = NumeraireValueFacet(address(this));
        return LibRiskMath.healthFactor(
            values.getNumeraireValue(LibLoanCollateral.asset(loan), collateral, false),
            uint256(loan.liquidationLtvBpsAtInit),
            values.getNumeraireValue(loan.principalAsset, _debt(loan, principal, interest), true)
        );
    }

    /// @notice The figure for a basket `loan` with leg amounts `amounts` left,
    ///         `principal` owed and `interest` accrued on it.
    function basketAt(LibVaipakam.Loan storage loan, uint256[] memory amounts, uint256 principal, uint256 interest)
        internal
        view
        returns (uint256 health)
    {
        (health,,) =
            IBasketHealth(address(this)).basketHealthFactorOf(loan.id, amounts, _debt(loan, principal, interest));
    }

    /// @dev Everything owed now: principal, interest and the late fee on that
    ///      principal.
    function _debt(LibVaipakam.Loan storage loan, uint256 principal, uint256 interest) private view returns (uint256) {
        return principal + interest + LibVaipakam.lateFeeOnPrincipal(loan, principal, block.timestamp);
    }
}
