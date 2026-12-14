// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibPriceRoute
 * @author Vaipakam Developer Team
 * @notice The one rule for which route the price guard's Chainlink primary
 *         prices an asset by. The guard's reader prices by it
 *         ({PriceGuardReader}), and the confidence tier's source-departure
 *         check (PRC-542, {LibConfidenceTier.source}) asks it which source
 *         to look for, so the two can never name different sources for the
 *         same asset.
 * @dev    A rate binding comes before this rule: an asset the guard prices
 *         from an exchange rate is priced from its underlying, which this
 *         rule then routes. The inputs are the guard's own config, read by
 *         each caller at the version it reads at.
 */
library LibPriceRoute {
    /// @notice The route the primary prices an asset by.
    /// @dev    `Registry`: the register of feeds' entries for the asset in
    ///         the guard's PAD and ETH denominators (times PAD/numeraire on
    ///         an industrial guard). `Weth`: the guard's own ETH anchor.
    ///         `Direct`: the asset's own asset/numeraire feed, set on the
    ///         guard (industrial guards only).
    enum Route {
        Registry,
        Weth,
        Direct
    }

    /// @notice The route for an asset.
    /// @param padIsNumeraire Whether the guard reads prices in the numeraire
    ///        directly (retail). A direct feed is never read on such a guard.
    /// @param directFeed     The asset's direct feed on the guard (zero: none).
    /// @param isWeth         Whether the asset is the guard's WETH.
    function routeOf(bool padIsNumeraire, address directFeed, bool isWeth) internal pure returns (Route) {
        if (!padIsNumeraire && directFeed != address(0)) return Route.Direct;
        if (isWeth) return Route.Weth;
        return Route.Registry;
    }
}
