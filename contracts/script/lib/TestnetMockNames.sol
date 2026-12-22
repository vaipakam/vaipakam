// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Deployments} from "./Deployments.sol";

/**
 * @title TestnetMockNames
 * @notice The one rule for a testnet mock token's full name: the base name
 *         followed by the network it lives on, e.g. "Mock USD Coin (Arb
 *         Sepolia)". A wallet that lists the same mock on several testnets
 *         can then tell them apart; the symbols stay unchanged.
 * @dev The label is derived from the chain's folder slug
 *      ({Deployments.slugForChainId}), so it follows the same chain list the
 *      deploy scripts use. Any slug that is not a known testnet or the local
 *      node reverts, so a mainnet slug can never receive a mock name.
 */
library TestnetMockNames {
    /// @notice `base` followed by the network label in brackets.
    function named(string memory base, uint256 chainId) internal pure returns (string memory) {
        return string.concat(base, " (", networkLabel(chainId), ")");
    }

    /// @notice The display label of a testnet (or the local node) by chain id.
    /// @dev Reverts for every other chain, mainnets included.
    function networkLabel(uint256 chainId) internal pure returns (string memory) {
        bytes32 slug = keccak256(bytes(Deployments.slugForChainId(chainId)));
        if (slug == keccak256("base-sepolia")) return "Base Sepolia";
        if (slug == keccak256("arb-sepolia")) return "Arb Sepolia";
        if (slug == keccak256("bnb-testnet")) return "BNB Testnet";
        if (slug == keccak256("sepolia")) return "Sepolia";
        if (slug == keccak256("op-sepolia")) return "OP Sepolia";
        if (slug == keccak256("polygon-amoy")) return "Polygon Amoy";
        if (slug == keccak256("anvil")) return "Anvil";
        revert("TestnetMockNames: not a testnet chain");
    }
}
