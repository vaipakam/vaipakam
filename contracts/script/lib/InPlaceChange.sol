// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {carriesLocalNodeMarker} from "./ArtifactRoot.sol";

/**
 * @title  InPlaceChange
 * @notice The ONE rule for where a script may change code that is already
 *         deployed: a local node or a local fork, never a live network.
 *
 *         A live network, main or test, takes new contract code by a fresh
 *         deploy (`deploy-testnet.sh --fresh`, `deploy-mainnet.sh`). The
 *         platform is prelive and its contracts are designed for a fresh
 *         deploy, with no storage-compatibility work, so the in-place scripts
 *         are kept for local use: rehearsals, the refresh tests and the
 *         fork checks.
 *
 *         What counts as local:
 *           - chain id 31337 (a local Anvil, and every `forge test` run);
 *           - a node carrying the local-node marker, whatever chain id it
 *             presents: only a dev node can place code at the marker's keyless
 *             address, so it is a local fork (see {carriesLocalNodeMarker}).
 *
 * @dev    Every script that cuts a Diamond already deployed, upgrades a proxy
 *         or changes the vault code calls {requireLocal} as the first thing
 *         its body does, before any key is read or transaction sent.
 *         `check-in-place-change.mjs` (pre-deploy step 1g1) reads the scripts'
 *         AST and refuses one that reaches such a change without it. There is
 *         no override: a change of this rule is a reviewed change of this
 *         file.
 */
library InPlaceChange {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice Reverts unless the current chain is a local node or local fork.
    /// @param script The calling script's name, for the refusal message.
    function requireLocal(string memory script) internal view {
        if (isLocal(block.chainid, carriesLocalNodeMarker())) return;
        revert(
            string.concat(
                script,
                ": chain ",
                VM.toString(block.chainid),
                " is a live network. A live network takes new contract code only by a fresh deploy; this script changes deployed code in place, so it runs only on a local node or a local fork"
            )
        );
    }

    /// @notice The rule itself, as a pure function of its two inputs.
    /// @param chainId The chain id the node presents.
    /// @param marker  TRUE when the node carries the local-node marker.
    function isLocal(uint256 chainId, bool marker) internal pure returns (bool) {
        return chainId == 31337 || marker;
    }
}
