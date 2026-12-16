// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title LibBasketSlot
 * @author Vaipakam Developer Team
 * @notice #4537 — the one refusal of a basket Auto-lend slot's key on a route
 *         built for a slot on one collateral asset.
 * @dev    A basket slot shares the slot lists with the pair slots under the
 *         key (owner, lendingAsset, address(0), slot), and its terms live in
 *         `Storage.basketIntent` (`LibVaipakam.intentAt`). Every external
 *         entry that takes a slot's collateral asset from its caller runs
 *         {requirePairKey} as its first check, so a basket key is refused by
 *         name (`BasketNotSupported(route)`) instead of reading as an
 *         inactive pair slot. Version 1 refuses a basket slot on the instant
 *         market, advances, buying and swap-in slots, the takeover, the roll
 *         and the re-commit of a slot's loan, the integrator naming, the
 *         priority opt-in, the calm-check switch and the relend setting.
 */
library LibBasketSlot {
    /// @notice Refuse a basket slot's key (`collateralAsset` zero) on the
    ///         calling route, by the route's selector.
    /// @param collateralAsset The slot's collateral asset, as the caller gave it.
    function requirePairKey(address collateralAsset) internal pure {
        if (collateralAsset == address(0)) revert LibLoanCollateral.BasketNotSupported(msg.sig);
    }
}
