// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";

/**
 * @title  LibLiquidityRead
 * @author Vaipakam Developer Team
 * @notice The liquidity class a step records for an asset, read one of two
 *         ways: a step that opens or admits a position refuses while the
 *         price is distrusted; the listed sale of an existing loan opens
 *         nothing, so its vehicle only records what is known.
 */
library LibLiquidityRead {
    /// @notice `asset`'s liquidity class now.
    /// @param  asset     The token to classify.
    /// @param  opensLoan True for a step that opens or admits a position: a
    ///                   distrusted price refuses it with the price's own
    ///                   error. False only for a lender-sale vehicle, where a
    ///                   distrusted price reads Illiquid and
    ///                   {SaleAdmissionFacet} decides the sale.
    function classOf(address asset, bool opensLoan) internal view returns (LibVaipakam.LiquidityStatus status) {
        if (opensLoan) return OracleFacet(address(this)).checkLiquidity(asset);
        (status, ) = OracleFacet(address(this)).liquidityAnswer(asset);
    }
}
