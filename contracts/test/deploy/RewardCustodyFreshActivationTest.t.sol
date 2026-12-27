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

/// @dev The activation script under a redirected artifact root, which is why
///      it may write there although this is a test run.
contract FreshActivationHarness is ActivateRewardCustody, ArtifactRootBase {
    function _nonBroadcastWritesEnabled() internal pure override returns (bool) {
        return true;
    }
}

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

    // ─── The record is written afterwards, from the chain ───────────────

    function _receipt(string memory name) internal pure returns (string memory) {
        return string.concat(ARTIFACT_SCRATCH_PREFIX, "fresh-activation/", name, "/anvil/reward-custody-activated.json");
    }

    function _noReceipt(string memory name) internal {
        if (vm.isFile(_receipt(name))) vm.removeFile(_receipt(name));
    }

    function test_TheReceiptIsWrittenOnlyFromTheConfirmedChain() public {
        string memory name = "TheReceiptIsWrittenOnlyFromTheConfirmedChain";
        _init(name);
        _noReceipt(name);
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);

        // The activation did not reach the chain: no receipt, and a refusal.
        vm.expectRevert(
            bytes(
                "ActivateRewardCustody: the Diamond does not report the custody activated -- the configure step's activation did not reach the chain; run it again, then recordFresh()"
            )
        );
        h.recordFresh();

        h.freshWith(ADMIN_KEY);
        assertFalse(vm.isFile(_receipt(name)), "the broadcasting step writes no receipt");

        h.recordFresh();
        string memory json = vm.readFile(_receipt(name));
        assertEq(vm.parseJsonAddress(json, ".diamond"), diamond);
        assertEq(vm.parseJsonAddress(json, ".holder"), RewardCustodyFacet(diamond).rewardCustodyHolder());
        assertEq(vm.parseJsonString(json, ".mode"), "fresh-deploy");
        assertTrue(vm.parseJsonBool(json, ".confirmedActivated"));

        // Again: the same receipt stands.
        vm.roll(vm.getBlockNumber() + 5);
        h.recordFresh();
        assertEq(vm.readFile(_receipt(name)), json, "a standing receipt is left as it is");
    }

    function test_AnotherDeploymentsReceiptIsNotReplaced() public {
        string memory name = "AnotherDeploymentsReceiptIsNotReplaced";
        _init(name);
        vm.prank(admin);
        RewardReporterFacet(diamond).setIsCanonicalRewardChain(true);
        h.freshWith(ADMIN_KEY);
        vm.writeFile(
            _receipt(name),
            string.concat('{"diamond":"', vm.toString(address(0x01d)), '","holder":"', vm.toString(address(0x01e)), '"}')
        );
        vm.expectRevert(
            bytes(
                "ActivateRewardCustody: reward-custody-activated.json records another Diamond or holder -- archive the old deployment's records first"
            )
        );
        h.recordFresh();
    }

    function test_AnUnconfiguredDiamondHasNothingToRecord() public {
        string memory name = "AnUnconfiguredDiamondHasNothingToRecord";
        _init(name);
        _noReceipt(name);
        h.recordFresh();
        assertFalse(vm.isFile(_receipt(name)));
    }
}
