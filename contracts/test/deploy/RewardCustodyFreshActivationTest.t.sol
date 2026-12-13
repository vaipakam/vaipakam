// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DeployDiamond} from "../../script/DeployDiamond.s.sol";
import {ActivateRewardCustody} from "../../script/ActivateRewardCustody.s.sol";
import {ArtifactRootBase, ARTIFACT_SCRATCH_PREFIX} from "../../script/lib/ArtifactRoot.sol";
import {RewardCustodyFacet} from "../../src/facets/RewardCustodyFacet.sol";
import {RewardReporterFacet} from "../../src/facets/RewardReporterFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {VPFITokenFacet} from "../../src/facets/VPFITokenFacet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @dev The activation script under a redirected artifact root.
contract FreshActivationHarness is ActivateRewardCustody, ArtifactRootBase {}

/// @title  RewardCustodyFreshActivationTest
/// @notice #3971 — the configure step activates reward custody on a fresh
///         Diamond, in its born-in pause, for the role it was just given. It
///         does nothing on a deployment with no reward role or one already
///         active, and refuses an artifact that names another holder.
contract RewardCustodyFreshActivationTest is Test {
    uint256 internal constant DEPLOYER_KEY = 1;
    uint256 internal constant ADMIN_KEY = 2;
    address internal constant TREASURY = address(0xBEEF);

    address internal diamond;
    address internal admin;
    FreshActivationHarness internal h;

    /// @dev One root per test, named for it: tests run in parallel over one
    ///      filesystem.
    function _init(string memory name) internal {
        admin = vm.addr(ADMIN_KEY);
        // forge-lint: disable-next-line(unsafe-cheatcode)
        vm.setEnv("DEPLOY_SKIP_ARTIFACTS", "true");
        DeployDiamond script = new DeployDiamond();
        script.runWith(admin, TREASURY, DEPLOYER_KEY);
        diamond = script.diamond();
        // The configure spell sets the chain's VPFI token before the role.
        address token = address(new ERC20Mock("VPFI", "VPFI", 18));
        vm.prank(admin);
        VPFITokenFacet(diamond).setVPFIToken(token);
        _artifact(name, RewardCustodyFacet(diamond).rewardCustodyHolder());
    }

    function _artifact(string memory name, address holder) internal {
        h = new FreshActivationHarness();
        string memory root = string.concat(ARTIFACT_SCRATCH_PREFIX, "fresh-activation/", name);
        h.setArtifactRootOverride(root);
        vm.createDir(string.concat(root, "/anvil"), true);
        string memory path = string.concat(root, "/anvil/reward-custody-activation.json");
        if (vm.isFile(path)) vm.removeFile(path);
        vm.writeFile(
            string.concat(root, "/anvil/addresses.json"),
            string.concat('{"diamond":"', vm.toString(diamond), '","rewardCustodyHolder":"', vm.toString(holder), '"}')
        );
    }

    function test_ACanonicalDiamondIsActivatedOnce() public {
        _init("ACanonicalDiamondIsActivatedOnce");
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        assertFalse(RewardCustodyFacet(diamond).rewardCustodyActivated());

        assertTrue(h.freshWith(ADMIN_KEY), "the fresh deploy activates");
        assertTrue(RewardCustodyFacet(diamond).rewardCustodyActivated());
        assertTrue(AdminFacet(diamond).paused(), "the Diamond stays paused");

        assertFalse(h.freshWith(ADMIN_KEY), "a re-run has nothing to do");
        assertTrue(RewardCustodyFacet(diamond).rewardCustodyActivated());
    }

    function test_AMirrorDiamondIsActivated() public {
        _init("AMirrorDiamondIsActivated");
        vm.prank(admin);
        RewardReporterFacet(diamond).setBaseChainId(84532);
        assertTrue(h.freshWith(ADMIN_KEY));
        assertTrue(RewardCustodyFacet(diamond).rewardCustodyActivated());
    }

    function test_AnUnconfiguredDiamondIsLeftAlone() public {
        _init("AnUnconfiguredDiamondIsLeftAlone");
        assertFalse(h.freshWith(ADMIN_KEY));
        assertFalse(RewardCustodyFacet(diamond).rewardCustodyActivated());
    }

    function test_AKeyWithoutTheAdminRoleIsRefused() public {
        _init("AKeyWithoutTheAdminRoleIsRefused");
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        vm.expectRevert();
        h.freshWith(DEPLOYER_KEY + 40);
        assertFalse(RewardCustodyFacet(diamond).rewardCustodyActivated());
    }

    function test_AnArtifactNamingAnotherHolderIsRefused() public {
        _init("AnArtifactNamingAnotherHolderIsRefused");
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        _artifact("AnArtifactNamingAnotherHolderIsRefused-other", address(0x01d));
        vm.expectRevert(
            bytes(
                "reward-custody ceremony: the artifact's .rewardCustodyHolder does not match the bound holder -- reconcile the record before running a ceremony"
            )
        );
        h.freshWith(ADMIN_KEY);
    }
}
