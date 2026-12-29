// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MulticallFacet} from "../../src/facets/MulticallFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";

/**
 * @title  NamedSettings
 * @notice VLT-752 — send a step that adds money to `owner`'s vault as an app
 *         sends it: naming the present version of its settings first, in the
 *         same transaction, where there is one to name. Run inside `owner`'s
 *         broadcast.
 */
library NamedSettings {
    function send(address diamond, address owner, bytes memory step) internal returns (bytes memory) {
        uint256 version = VaultFactoryFacet(diamond).settingsVersion(owner);
        if (version == 0) {
            (bool ok, bytes memory ret) = diamond.call(step);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
            return ret;
        }
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](2);
        calls[0].callData = abi.encodeCall(VaultFactoryFacet.nameSettingsVersion, (owner, uint64(version)));
        calls[1].callData = step;
        return MulticallFacet(diamond).multicall(calls)[1].returnData;
    }
}
