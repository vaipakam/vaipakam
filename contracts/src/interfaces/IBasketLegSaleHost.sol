// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSwap} from "../libraries/LibSwap.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibBasketLegSale} from "../libraries/LibBasketLegSale.sol";

/**
 * @title  IBasketLegSaleHost
 * @author Vaipakam Developer Team
 * @notice #4537 — the Diamond-internal entry that sells one basket leg,
 *         hosted by `BasketSaleFacet`. It is `address(this)`-gated; every
 *         caller holds the Diamond guard. Declared apart so the steps that
 *         sell legs reach the one sale without compiling it.
 */
interface IBasketLegSaleHost {
    /// @notice One leg's whole sale in its own frame: its lien lowered, its
    ///         amount pulled to the Diamond, sold under its floor and recorded.
    ///         A leg that could not be sold (no route took it, or at a forced
    ///         close its token refused to leave the vault) reverts
    ///         `BasketLegSaleFailed`, which undoes all of it: the leg is in the
    ///         vault under its lien as before.
    /// @return got   The lending asset the sale raised, measured.
    /// @return floor The least the leg's floor allowed for it.
    /// @return value What the amount sold was worth at the oracle rate, in the
    ///               lending asset.
    function sellBasketLeg(
        LibBasketLegSale.Job calldata j,
        LibBasketSale.LegPlan calldata lp,
        uint256 amount,
        LibSwap.AdapterCall[] calldata calls
    ) external returns (uint256 got, uint256 floor, uint256 value);
}
