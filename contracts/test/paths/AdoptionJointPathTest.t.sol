// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {AdoptionPathRunner} from "./AdoptionPathRunner.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";

/**
 * @title  AdoptionJointPathTest
 * @notice One path through both adoption lives (#3949, CanonicalSpecDesign
 *         §10.3): `Model: an untracked asset` for the NFT `ID` and `Model: a
 *         vault's adoption ban` for its vault, walked together, each model's
 *         state checked after every step.
 *
 *         The asset arrives; a flagged adoption of another asset bans the
 *         vault; the asset's own clean adoption is refused while the ban
 *         holds (VLT-173) and disowning it stays open (VLT-176); the source is
 *         de-listed and the ban lifts with no step (VLT-173); the asset is
 *         adopted (VLT-170); a second flagged adoption bans the vault again,
 *         and the adopted asset stays free balance.
 */
contract AdoptionJointPathTest is AdoptionPathRunner {
    function _state() internal pure override returns (uint8) {
        return 0;
    }

    function _snapshot() internal pure override returns (uint256[FIGURES] memory f) {
        return f;
    }

    function _asset() internal view returns (string memory) {
        if (pathNft.ownerOf(ID) != pathVault) return "Not in the vault";
        return _tracked(ID) == 1 ? "Adopted" : "Untracked";
    }

    function _ban() internal view returns (string memory) {
        if (_screened() == 1) return "Banned";
        return VaultDepositoryFacet(address(diamond)).vaultBannedSource(pathOwner) != address(0) ? "Lifted" : "Not banned";
    }

    function _both(string memory asset, string memory ban, uint256 nonce, string memory at) internal view {
        assertEq(_asset(), asset, string.concat("the asset's state after ", at));
        assertEq(_ban(), ban, string.concat("the vault's ban after ", at));
        assertEq(_nonce(), nonce, string.concat("the adoption number after ", at));
    }

    /// @custom:spec VLT-170 process joint.untracked-asset+vaults-adoption-ban
    /// @custom:spec VLT-171 process joint.untracked-asset+vaults-adoption-ban
    /// @custom:spec VLT-172 process joint.untracked-asset+vaults-adoption-ban
    /// @custom:spec VLT-173 process joint.untracked-asset+vaults-adoption-ban
    /// @custom:spec VLT-174 process joint.untracked-asset+vaults-adoption-ban
    /// @custom:spec VLT-175 process joint.untracked-asset+vaults-adoption-ban
    /// @custom:spec VLT-176 process joint.untracked-asset+vaults-adoption-ban
    function test_path_joint_anAssetThroughTheVaultsBanAndBack() public {
        _both("Not in the vault", "Not banned", 0, "the start");
        _take(ARRIVE, false);
        _both("Untracked", "Not banned", 0, "the arrival");
        _take(BAN_ADOPT_FLAGGED, false);
        _both("Untracked", "Banned", 1, "a flagged adoption of another asset");
        _take(ADOPT_CLEAN, true);
        _both("Untracked", "Banned", 1, "the refused clean adoption");
        _take(DISOWN, false);
        _both("Untracked", "Banned", 1, "a disown while banned");
        _take(SOURCE_CLEARED, false);
        _both("Untracked", "Lifted", 1, "the source's de-listing");
        _take(ADOPT_CLEAN, false);
        _both("Adopted", "Lifted", 2, "the clean adoption");
        _take(BAN_ADOPT_FLAGGED, false);
        _both("Adopted", "Banned", 3, "a second flagged adoption");
        assertEq(_tracked(ID), 1, "the adopted asset stays free balance");
    }
}
