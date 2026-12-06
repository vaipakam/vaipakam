// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AdoptionPathRunner} from "./AdoptionPathRunner.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";

/**
 * @title  AdoptionBanPathRunner
 * @notice `Model: a vault's adoption ban`: the vault as a whole. Each allowed
 *         adoption names an asset that has just arrived untracked; a refused
 *         one names the vault's other untracked asset. Figures: the NFTs the
 *         vault holds, how many are adopted, how many are untracked, whether
 *         the owner is screened as flagged, the owner's next adoption number.
 *
 *         State reader: Banned while the owner is screened as flagged;
 *         Lifted once a ban was recorded and no longer holds; Not banned
 *         before any.
 */
abstract contract AdoptionBanPathRunner is AdoptionPathRunner {
    uint8 internal constant NOT_BANNED = 0;
    uint8 internal constant BANNED = 1;
    uint8 internal constant LIFTED = 2;

    /// @dev The vault starts holding the other asset, untracked.
    function _runPath(Step[] memory steps) internal {
        _runPath(NOT_BANNED, [uint256(1), 0, 1, 0, 0], steps);
    }

    function _state() internal view override returns (uint8) {
        if (_screened() == 1) return BANNED;
        bool everBanned = VaultDepositoryFacet(address(diamond)).vaultBannedSource(pathOwner) != address(0);
        return everBanned ? LIFTED : NOT_BANNED;
    }

    function _snapshot() internal view override returns (uint256[FIGURES] memory f) {
        uint256 held;
        uint256 adopted;
        for (uint256 i; i < vaultIds.length; ++i) {
            if (pathNft.ownerOf(vaultIds[i]) != pathVault) continue;
            ++held;
            adopted += _tracked(vaultIds[i]);
        }
        f[0] = held;
        f[1] = adopted;
        f[2] = held - adopted;
        f[3] = _screened();
        f[4] = _nonce();
    }
}
