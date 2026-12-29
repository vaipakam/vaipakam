// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {MulticallFacet} from "../../src/facets/MulticallFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";

/**
 * @title  LibTestSettingsVersion
 * @notice VLT-752 — the tests' stand-in for an app that names the settings
 *         version it showed: `owner` names its present version, for the steps
 *         of the same transaction. Use {name} only inside ONE call that also
 *         makes the step (a poster): the name dies with that call. {send} is
 *         a transaction of its own.
 */
library LibTestSettingsVersion {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev Nothing to name while the settings were never loosened, or where a
    ///      hand-built Diamond does not carry the reads.
    function name(address diamond, address owner) internal {
        uint64 version = present(diamond, owner);
        if (version == 0) return;
        vm.prank(owner);
        VaultFactoryFacet(diamond).nameSettingsVersion(owner, version);
    }

    /// @dev `owner` sends `step` to the Diamond itself, naming its settings'
    ///      present version first, in one transaction, where there is one to name.
    function send(address diamond, address owner, bytes memory step) internal returns (bytes memory) {
        uint64 version = present(diamond, owner);
        if (version != 0) return sendNaming(diamond, owner, version, step);
        vm.prank(owner);
        (bool ok, bytes memory ret) = diamond.call(step);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return ret;
    }

    /// @dev `owner` adds `amount` of `asset` to its own vault, naming its
    ///      settings' present version.
    function deposit(address diamond, address owner, uint8 kind, address asset, uint256 tokenId, uint256 amount)
        internal
    {
        send(diamond, owner, abi.encodeCall(VaultDepositoryFacet.depositToVault, (kind, asset, tokenId, amount)));
    }

    /// @dev As {send}, naming `version` whatever the present one is.
    function sendNaming(address diamond, address owner, uint64 version, bytes memory step)
        internal
        returns (bytes memory)
    {
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](2);
        calls[0].callData = abi.encodeCall(VaultFactoryFacet.nameSettingsVersion, (owner, version));
        calls[1].callData = step;
        vm.prank(owner);
        return MulticallFacet(diamond).multicall(calls)[1].returnData;
    }

    function present(address diamond, address owner) internal view returns (uint64) {
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeCall(VaultFactoryFacet.settingsVersion, (owner)));
        return ok && ret.length == 32 ? uint64(abi.decode(ret, (uint256))) : 0;
    }
}
