// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {RiskAccessFacet} from "../../src/facets/RiskAccessFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/**
 * @title  LibTestAccessLevel
 * @notice Answers the Diamond's one access-level read (PRC-661) for suites
 *         whose subject is what a level leads to, not how an asset earns it.
 * @dev    The rule itself (effective tier, kept tier, the depth test) is
 *         tested in RiskAccessFacetTest and KeptTierTest without this mock.
 */
library LibTestAccessLevel {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice `asset` needs exactly `level`.
    function mock(address diamond, address asset, LibVaipakam.RiskAccessLevel level) internal {
        VM.mockCall(diamond, abi.encodeCall(RiskAccessFacet.assetRiskLevel, (asset)), abi.encode(level));
    }

    /// @notice `asset` needs the level an asset of liquidity `tier` needs: the
    ///         top two tiers the first, tier 1 the second, tier 0 the third.
    function mockForTier(address diamond, address asset, uint8 tier) internal {
        mock(
            diamond,
            asset,
            tier >= LibVaipakam.FIRST_LEVEL_TIER
                ? LibVaipakam.RiskAccessLevel.BlueChipOnly
                : tier == 1 ? LibVaipakam.RiskAccessLevel.BroadLiquid : LibVaipakam.RiskAccessLevel.IlliquidCustom
        );
    }

    /// @notice Both assets of a pair are in the first level.
    function mockFirst(address diamond, address a, address b) internal {
        mock(diamond, a, LibVaipakam.RiskAccessLevel.BlueChipOnly);
        mock(diamond, b, LibVaipakam.RiskAccessLevel.BlueChipOnly);
    }
}
