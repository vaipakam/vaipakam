// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {InPlaceChange} from "../../script/lib/InPlaceChange.sol";
import {LOCAL_NODE_MARKER} from "../../script/lib/ArtifactRoot.sol";
import {RefreshAllFacetsInPlace} from "../../script/RefreshAllFacetsInPlace.s.sol";
import {RefreshChangedFacetsInPlace} from "../../script/RefreshChangedFacetsInPlace.s.sol";
import {ReplaceStaleFacets} from "../../script/ReplaceStaleFacets.s.sol";
import {RedeployFacets} from "../../script/RedeployFacets.s.sol";
import {UpgradeOracleFacet} from "../../script/UpgradeOracleFacet.s.sol";
import {MigrateRiskTermsCommitReveal} from "../../script/MigrateRiskTermsCommitReveal.s.sol";
import {MulticallDeployScript} from "../../script/multicallDeploy.s.sol";

/// @dev Calls the library from an external frame so `expectRevert` can see it.
contract InPlaceChangeHarness {
    function check() external view {
        InPlaceChange.requireLocal("Harness");
    }
}

/**
 * @title  InPlaceChangeTest
 * @notice A live network, main or test, takes new contract code only by a
 *         fresh deploy: every script that changes deployed code in place runs
 *         on a local node or a local fork, and refuses any other chain before
 *         it reads a key or a Diamond.
 * @dev    The refusal's text is matched whole, so a script that fails for
 *         another reason (a missing key, no Diamond at the address) does not
 *         pass for one that asked the rule. That every such script is in this
 *         list is `check-in-place-change.mjs`'s to hold (pre-deploy 1g1).
 */
contract InPlaceChangeTest is Test {
    bytes private constant MARKER_CODE = hex"fe76616970616b616d20653265206c6f63616c206e6f6465";
    address private constant DIAMOND = address(0xD1A);

    function _refusal(string memory script, uint256 chainId) private pure returns (bytes memory) {
        return bytes(
            string.concat(
                script,
                ": chain ",
                vm.toString(chainId),
                " is a live network. A live network takes new contract code only by a fresh deploy; this script changes deployed code in place, so it runs only on a local node or a local fork"
            )
        );
    }

    function test_LocalNodeAndLocalForkOnly() public {
        InPlaceChangeHarness h = new InPlaceChangeHarness();
        h.check(); // 31337

        uint256[8] memory live = [uint256(84532), 421614, 97, 11155111, 11155420, 8453, 1, 56];
        for (uint256 i; i < live.length; ++i) {
            vm.chainId(live[i]);
            vm.expectRevert(_refusal("Harness", live[i]));
            h.check();
        }

        // A node carrying the local-node marker is a local fork, whatever
        // chain id it presents.
        vm.etch(LOCAL_NODE_MARKER, MARKER_CODE);
        for (uint256 i; i < live.length; ++i) {
            vm.chainId(live[i]);
            h.check();
        }
        // Other code at that address is not the marker.
        vm.etch(LOCAL_NODE_MARKER, hex"fe");
        vm.expectRevert(_refusal("Harness", live[7]));
        h.check();
    }

    function test_EveryInPlaceScriptRefusesALiveNetwork() public {
        RefreshAllFacetsInPlace all = RefreshAllFacetsInPlace(ArtifactDeploy.deploy(type(RefreshAllFacetsInPlace).name));
        RefreshChangedFacetsInPlace changed =
            RefreshChangedFacetsInPlace(ArtifactDeploy.deploy(type(RefreshChangedFacetsInPlace).name));
        ReplaceStaleFacets stale = ReplaceStaleFacets(ArtifactDeploy.deploy(type(ReplaceStaleFacets).name));
        RedeployFacets redeploy = RedeployFacets(ArtifactDeploy.deploy(type(RedeployFacets).name));
        UpgradeOracleFacet oracle = UpgradeOracleFacet(ArtifactDeploy.deploy(type(UpgradeOracleFacet).name));
        MigrateRiskTermsCommitReveal migrate =
            MigrateRiskTermsCommitReveal(ArtifactDeploy.deploy(type(MigrateRiskTermsCommitReveal).name));
        MulticallDeployScript batch = MulticallDeployScript(ArtifactDeploy.deploy(type(MulticallDeployScript).name));

        vm.chainId(84532);
        vm.expectRevert(_refusal("RefreshAllFacetsInPlace", 84532));
        all.refresh();
        // The entry it inherits is refused by the base's own check.
        vm.expectRevert(_refusal("RefreshAllFacetsInPlace", 84532));
        changed.refresh();
        vm.expectRevert(_refusal("RefreshChangedFacetsInPlace", 84532));
        changed.refreshChangedWith(DIAMOND, 1, "");
        vm.expectRevert(_refusal("ReplaceStaleFacets", 84532));
        stale.runWith(DIAMOND, 1);
        vm.expectRevert(_refusal("RedeployFacets", 84532));
        redeploy.runWith(DIAMOND, 1);
        vm.expectRevert(_refusal("UpgradeOracleFacet", 84532));
        oracle.run();
        vm.expectRevert(_refusal("MigrateRiskTermsCommitReveal", 84532));
        migrate.run();
        vm.expectRevert(_refusal("multicallDeploy", 84532));
        batch.buildPayload(DIAMOND, DIAMOND, DIAMOND, "");
    }
}
