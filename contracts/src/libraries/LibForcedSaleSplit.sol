// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibForcedSaleSplit
 * @notice The one waterfall that divides a forced sale's proceeds (#4188).
 *         Moved unchanged out of `ForcedSaleFacet._split` so the order can be
 *         proved on its own: the caller's incentive first, at most `bonusBps`
 *         of the smaller of the proceeds and the debt; then the lender up to
 *         the debt; then the treasury's handling charge up to its share of the
 *         debt; the rest is the borrower's extra.
 * @dev    Pure: the facet resolves the incentive rate (sanctions, expected
 *         output, the asset's cap) and the handling-fee setting, and passes
 *         them in.
 */
library LibForcedSaleSplit {
    /// @notice The division of one sale's proceeds.
    struct Split {
        uint256 bonus;
        uint256 lender;
        uint256 fee;
        uint256 extra;
    }

    /// @notice Divide `proceeds` for a sale that settles `debt`.
    /// @param debt           What the borrower owes the lender for this sale.
    /// @param proceeds       What the sale raised.
    /// @param bonusBps       The caller's incentive rate (0 for a sanctioned caller).
    /// @param handlingFeeBps The treasury's handling-charge rate on the debt.
    function split(uint256 debt, uint256 proceeds, uint256 bonusBps, uint256 handlingFeeBps)
        internal
        pure
        returns (Split memory sp)
    {
        uint256 base = proceeds < debt ? proceeds : debt;
        sp.bonus = (base * bonusBps) / LibVaipakam.BASIS_POINTS;
        uint256 rest = proceeds - sp.bonus;
        sp.lender = rest < debt ? rest : debt;
        rest -= sp.lender;
        uint256 feeDue = (debt * handlingFeeBps) / LibVaipakam.BASIS_POINTS;
        sp.fee = rest < feeDue ? rest : feeDue;
        sp.extra = rest - sp.fee;
    }
}
