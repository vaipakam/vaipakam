// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {ITreasuryFeeHost} from "../../src/interfaces/ITreasuryFeeHost.sol";
import {SettlementLegFacet} from "../../src/facets/SettlementLegFacet.sol";
import {TreasuryParkFacet} from "../../src/facets/TreasuryParkFacet.sol";

/// @title  RefuseTreasury
/// @notice #3396 treasury-legs ruling — makes every move to the treasury
///         refuse, as a frozen treasury does, so a test can show that a
///         step's treasury share parks and the step completes. The three
///         fee-host entries revert on the Diamond (a mock catches the
///         Diamond's own self-calls too); `vm.clearMockedCalls()` lifts it.
library RefuseTreasury {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function refuse(address diamond) internal {
        vm.mockCallRevert(
            diamond, abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromPayer.selector), "treasury refuses"
        );
        vm.mockCallRevert(
            diamond, abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromVault.selector), "treasury refuses"
        );
        vm.mockCallRevert(
            diamond, abi.encodeWithSelector(ITreasuryFeeHost.collectFeeFromDiamond.selector), "treasury refuses"
        );
    }

    /// @notice What is parked for the treasury in `owner`'s vault in `asset`.
    function parked(address diamond, address owner, address asset) internal view returns (uint256 amount) {
        (amount,) = TreasuryParkFacet(diamond).getParkedTreasury(owner, asset);
    }
}
