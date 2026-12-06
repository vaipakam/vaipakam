// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AdoptionPathRunner} from "./AdoptionPathRunner.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";

/**
 * @title  UntrackedAssetPathRunner
 * @notice `Model: an untracked asset`: one asset (the NFT `ID`) in a vault
 *         that is not banned. Figures: whether the vault holds the token, its
 *         tracked holding, its untracked holding, whether the owner is
 *         screened as flagged, the owner's next adoption number.
 */
abstract contract UntrackedAssetPathRunner is AdoptionPathRunner {
    uint8 internal constant NOT_IN_VAULT = 0;
    uint8 internal constant UNTRACKED = 1;
    uint8 internal constant ADOPTED = 2;

    function _runPath(Step[] memory steps) internal {
        _runPath(NOT_IN_VAULT, [uint256(0), 0, 0, 0, 0], steps);
    }

    function _state() internal view override returns (uint8) {
        uint256[FIGURES] memory f = _snapshot();
        if (f[0] == 0) return NOT_IN_VAULT;
        return f[1] == 1 ? ADOPTED : UNTRACKED;
    }

    function _snapshot() internal view override returns (uint256[FIGURES] memory f) {
        f[0] = pathNft.ownerOf(ID) == pathVault ? 1 : 0;
        f[1] = _tracked(ID);
        f[2] = VaultDepositoryFacet(address(diamond)).untrackedHolding(pathOwner, K721, address(pathNft), ID);
        f[3] = _screened();
        f[4] = _nonce();
    }
}
