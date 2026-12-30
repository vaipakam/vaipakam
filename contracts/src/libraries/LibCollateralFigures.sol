// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibNumeraireValueRead} from "./LibNumeraireValueRead.sol";
import {LibRiskMath} from "./LibRiskMath.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {RiskFacet} from "../facets/RiskFacet.sol";

/**
 * @title LibCollateralFigures
 * @author Vaipakam Developer Team
 * @notice #4537 — a loan's collateral figures for the public reads, whatever
 *         kind of collateral it holds: one rule for a single asset and a
 *         basket, so a report over many loans never fails because one of them
 *         holds a basket, and never leaves that loan out without saying so.
 * @dev    Reads only. Each risk figure comes from the read the settlement
 *         path uses (`RiskFacet` for one collateral, {IBasketHealth} for a
 *         basket), never from a second copy of a rule.
 */
library LibCollateralFigures {
    /// @notice Whether `loan`'s collateral is a token, not an amount of an
    ///         asset. A basket holds ERC-20 legs only.
    function isNft(LibVaipakam.Loan storage loan) internal view returns (bool) {
        return !LibLoanCollateral.isBasket(loan) && LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20;
    }

    /// @notice The value of the ERC-20 legs of `loan` now, 1e18 numeraire and
    ///         rounded down, and how many legs could not be valued. Above 0,
    ///         the total is "at least": those legs are not in it.
    function value(LibVaipakam.Loan storage loan) internal view returns (uint256 total, uint256 unvalued) {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount == 0) continue;
            (bool ok, uint256 v) = LibNumeraireValueRead.tryValue(legs[i].asset, legs[i].amount, false);
            if (ok) total += v;
            else ++unvalued;
        }
    }

    /// @notice `loan`'s health factor now (1e18), and whether it is known.
    function healthFactor(LibVaipakam.Loan storage loan) internal view returns (bool known, uint256 hf) {
        if (LibLoanCollateral.isBasket(loan)) {
            try IBasketHealth(address(this)).basketHealthFactor(loan.id) returns (uint256 v, uint256, uint256) {
                return (true, v);
            } catch {
                return (false, 0);
            }
        }
        try RiskFacet(address(this)).calculateHealthFactor(loan.id) returns (uint256 v) {
            return (true, v);
        } catch {}
    }

    /// @notice `loan`'s loan-to-value now (basis points), and whether it is
    ///         known. For a basket: the debt over the value of every leg, with
    ///         no liquidation line and no weakest-leg limit applied (the
    ///         health factor applies both).
    /// @dev    The basket's health read refuses while any leg has no usable
    ///         price, so a ratio is never stated over part of a basket.
    function ltvBps(LibVaipakam.Loan storage loan) internal view returns (bool known, uint256 ltv) {
        if (LibLoanCollateral.isBasket(loan)) {
            try IBasketHealth(address(this)).basketHealthFactor(loan.id) returns (uint256, uint256, uint256 debt) {
                (uint256 total, uint256 unvalued) = value(loan);
                return total == 0 || unvalued != 0 ? (false, 0) : (true, LibRiskMath.ltvBps(debt, total));
            } catch {
                return (false, 0);
            }
        }
        try RiskFacet(address(this)).calculateLTV(loan.id) returns (uint256 v) {
            return (true, v);
        } catch {}
    }
}
