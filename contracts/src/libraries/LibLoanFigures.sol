// src/libraries/LibLoanFigures.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPriceDays} from "./LibPriceDays.sol";
import {LibPriceRead} from "./LibPriceRead.sol";
import {OracleFacet} from "../facets/OracleFacet.sol";

/**
 * @title  LibLoanFigures
 * @author Vaipakam Developer Team
 * @notice The one rule for a loan's tier and what follows from it (PRC-662,
 *         PRC-665, PRC-615).
 * @dev    A loan's tier is the lower of the effective tiers of its collateral
 *         and of the asset it lends: selling the first and buying the second
 *         both have to work when the loan is closed out. In a basket each leg
 *         has its own tier with the lent asset.
 *
 *         The cap and the liquidation line are read at the lower of that tier
 *         and what the recorded price swings of both assets allow. Everything
 *         else a tier gives (the record, the health floor, the sale floor, the
 *         discount) is read at the loan's tier itself.
 *
 *         `CollateralConcentrationFacet` is the runtime host
 *         (`newLoanFigures`, `openingFigures`); no other facet combines tiers.
 */
library LibLoanFigures {
    /// @notice The figures a loan opening now is held to.
    /// @param capBps          The most loan-to-value it may open at: the
    ///                        tier's cap, the collateral's own ceiling and the
    ///                        concentration response, whichever is lowest.
    /// @param lineBps         The liquidation line it records.
    /// @param healthFloor     The least health factor it may open at, 1e18.
    /// @param tier            The loan's tier, 0 for none.
    /// @param figureTier      The tier its cap and line are read at.
    /// @param lendingTier     The effective tier of the asset it lends.
    /// @param level           The collateral's concentration level.
    /// @param loweredCapBinds Whether that level lowers the cap.
    struct Figures {
        uint16 capBps;
        uint16 lineBps;
        uint64 healthFloor;
        uint8 tier;
        uint8 figureTier;
        uint8 lendingTier;
        uint8 level;
        bool loweredCapBinds;
    }

    /// @notice The asset's effective liquidity tier (PRC-522).
    /// @dev    A read that fails is no tier (0), which has the most careful
    ///         figures. A read that ran short of gas reverts by name instead,
    ///         so the caller's gas limit cannot pick a tier (#3504).
    function effectiveTier(address asset) internal view returns (uint8) {
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector, asset));
        return ok ? abi.decode(ret, (uint8)) : 0;
    }

    /// @notice The loan's tier, and the tier its cap and line are read at.
    /// @param collateral     The collateral asset.
    /// @param collateralTier Its effective tier.
    /// @param lendingAsset   The asset lent; `address(0)` asks about the
    ///                       collateral alone (what the best lent asset
    ///                       would give).
    /// @param lendingTier    The lent asset's effective tier.
    function tiersOf(address collateral, uint8 collateralTier, address lendingAsset, uint8 lendingTier)
        internal
        view
        returns (uint8 tier, uint8 figureTier)
    {
        bool pair = lendingAsset != address(0);
        tier = pair && lendingTier < collateralTier ? lendingTier : collateralTier;
        figureTier = tier;
        if (figureTier != 0) figureTier = _atMost(figureTier, LibPriceDays.swing(collateral).level);
        if (figureTier != 0 && pair) figureTier = _atMost(figureTier, LibPriceDays.swing(lendingAsset).level);
    }

    /// @notice The loan's tier for a pair now, read from the oracle.
    function tierOf(address collateral, address lendingAsset) internal view returns (uint8 tier) {
        tier = effectiveTier(collateral);
        if (tier != 0) tier = _atMost(tier, effectiveTier(lendingAsset));
    }

    function _atMost(uint8 a, uint8 b) private pure returns (uint8) {
        return a < b ? a : b;
    }
}
