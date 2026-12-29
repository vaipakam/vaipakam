// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {LibTestStorageSlots} from "./LibTestStorageSlots.sol";

/// @title LibTestExposure
/// @notice #4164 — set an asset's proven confidence tier and its pledged
///         total on a full test Diamond, which has no setter for either
///         (readings earn the one, collateral liens move the other).
/// @dev    The exposure limit sizes from min(measured, proven) (PRC-540), so
///         a suite that opens loans against a large collateral and is not
///         about the limit gives the asset the tier it measures. The slot is
///         `confidenceTier[asset]` in the Diamond storage (its slot read by
///         name, LibTestStorageSlots), and the proven tier
///         is byte 1 of that word; the other bytes are kept. A layout change
///         that moves it shows at once in `CollateralConcentrationTest`,
///         which reads the proven tier back through `getExposure`.
library LibTestExposure {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function slotOf(address asset) internal view returns (bytes32) {
        return LibTestStorageSlots.confidenceTier(asset);
    }

    function setProven(address diamond, address asset, uint8 tier) internal {
        bytes32 slot = slotOf(asset);
        uint256 word = uint256(vm.load(diamond, slot));
        word = (word & ~(uint256(0xff) << 8)) | (uint256(tier) << 8);
        vm.store(diamond, slot, bytes32(word));
    }

    /// @dev `collateralPledged[asset]`. For a test that
    ///      needs the total near the limit without opening the loans that
    ///      would put it there; nothing releases it, so it is not for a test
    ///      that closes loans in that asset.
    function setPledged(address diamond, address asset, uint256 amount) internal {
        vm.store(diamond, LibTestStorageSlots.collateralPledged(asset), bytes32(amount));
    }

    /// @dev `pricedPrincipalOwed[asset]`, what the open priced loans owe in
    ///      `asset`. Like {setPledged}, not for a test that closes loans in it.
    function setOwed(address diamond, address asset, uint256 amount) internal {
        vm.store(diamond, LibTestStorageSlots.pricedPrincipalOwed(asset), bytes32(amount));
    }

    /// @dev #4399 — mark `asset`'s pledged record short, dated now:
    ///      `pledgeRecord[asset]`; `short` is byte 0 and
    ///      `shortSince` bytes 10-17 of the record's first word.
    function setShort(address diamond, address asset) internal {
        uint256 word = 1 | (uint256(uint64(block.timestamp)) << 80);
        vm.store(diamond, LibTestStorageSlots.pledgeRecord(asset), bytes32(word));
    }

    /// @dev Give `asset` the exposure limit of a deep asset: proven tier
    ///      `tier` and a measured tier of `tier` as the limit reads it (a
    ///      mock of the external `getLiquidityTier`, which the limit asks only
    ///      when the proven tier is above the effective one). The effective
    ///      tier, which every cap reads, is left as the suite has it, so the
    ///      suite's caps do not move. For a suite whose loans are far above
    ///      the fresh-deploy floor limit ($100,000) and which is not about the
    ///      limit.
    function deepAsset(address diamond, address asset, uint8 tier) internal {
        setProven(diamond, asset, tier);
        vm.mockCall(diamond, abi.encodeWithSelector(OracleFacet.getLiquidityTier.selector, asset), abi.encode(tier));
    }
}
