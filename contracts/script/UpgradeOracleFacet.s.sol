// script/UpgradeOracleFacet.s.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IDiamondLoupe} from "@diamond-3/interfaces/IDiamondLoupe.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {PriceGuardCrossing} from "./lib/PriceGuardCrossing.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {StorageLayoutRecord} from "./lib/StorageLayoutRecord.sol";
import {InPlaceChange} from "./lib/InPlaceChange.sol";
import {FacetSelectors} from "./lib/FacetSelectors.sol";
import {ArtifactDeploy} from "./lib/ArtifactDeploy.sol";

/**
 * @title UpgradeOracleFacet
 * @notice Redeploys OracleFacet and cuts EVERY OracleFacet selector onto the
 *         deployed Diamond. Use this after patching OracleFacet — e.g. the
 *         slot0/liquidity length-guard fix, the switch from CREATE2 pool
 *         derivation to `factory.getPool(...)` lookup, or adding a new view.
 *
 * @dev Admin-signed. After DeployDiamond's ownership handover the deployer
 *      EOA holds zero roles, so the cut itself must go out under ADMIN_PRIVATE_KEY
 *      (the ERC-173 owner). Deployer still pays for the facet-deploy step
 *      and can optionally top up admin gas in the same run.
 *
 *      Selectors are partitioned by live routing (#638): already-routed
 *      selectors are Replaced onto the fresh bytecode, brand-new ones (e.g.
 *      `countLiveSecondaryOracleFeeds`) are Added — so the same script is
 *      correct against both a same-version diamond (all routed → all Replace)
 *      and an older diamond missing the newest selectors (those → Add). The
 *      full selector list mirrors `DeployDiamond._getOracleSelectors()` and
 *      MUST be kept in lockstep with it.
 *
 * Env vars:
 *   - DEPLOYER_PRIVATE_KEY        (deployer — pays for the facet deploy)
 *   - ADMIN_PRIVATE_KEY  (admin — signs the diamond cut)
 *   - DIAMOND_ADDRESS    (Diamond to upgrade)
 *
 * Usage:
 *   forge script script/UpgradeOracleFacet.s.sol --ffi \
 *     --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast --slow -vvv
 */
contract UpgradeOracleFacet is Script {
    function run() external {
        // A live network takes new code only by a fresh deploy; see InPlaceChange.
        InPlaceChange.requireLocal("UpgradeOracleFacet");
        Signer memory deployerSigner = Signers.role("DEPLOYER");
        Signer memory adminSigner = Signers.role("ADMIN");
        address admin = adminSigner.addr;
        address diamond = Deployments.readDiamond();

        console.log("Diamond:", diamond);
        console.log("Admin:  ", admin);

        // #2092 item 1 — refuse code that drops a storage-layout fact this
        // chain records, before anything is broadcast (needs `--ffi`).
        StorageLayoutRecord.requireAppendOnly("UpgradeOracleFacet", diamond);
        // #3272 part 2 - an oracle refreshed onto a Diamond from before the
        // price guard would refuse every price: fresh deploy only.
        PriceGuardCrossing.requireRecorded(diamond);

        // ── Deployer: fund admin gas (if low) + deploy new facet ────────
        Signers.start(deployerSigner);
        if (admin.balance < 0.01 ether) {
            payable(admin).transfer(0.01 ether);
            console.log("Topped up admin with 0.01 ETH");
        }
        OracleFacet newOracleFacet = OracleFacet(ArtifactDeploy.deploy(type(OracleFacet).name));
        console.log("New OracleFacet:", address(newOracleFacet));
        vm.stopBroadcast();

        // ── Admin: Add new + Replace existing OracleFacet selectors ──────
        (bytes4[] memory toAdd, bytes4[] memory toReplace) =
            _partitionByRouting(diamond, _oracleSelectors());
        uint256 n = (toAdd.length > 0 ? 1 : 0) + (toReplace.length > 0 ? 1 : 0);
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](n);
        uint256 idx;
        if (toReplace.length > 0) {
            cuts[idx++] = IDiamondCut.FacetCut({
                facetAddress: address(newOracleFacet),
                action: IDiamondCut.FacetCutAction.Replace,
                functionSelectors: toReplace
            });
        }
        if (toAdd.length > 0) {
            cuts[idx++] = IDiamondCut.FacetCut({
                facetAddress: address(newOracleFacet),
                action: IDiamondCut.FacetCutAction.Add,
                functionSelectors: toAdd
            });
        }

        Signers.start(adminSigner);
        IDiamondCut(diamond).diamondCut(cuts, address(0), "");
        vm.stopBroadcast();

        console.log("OracleFacet cut complete.");
        console.log("  selectors added:   ", toAdd.length);
        console.log("  selectors replaced:", toReplace.length);
        StorageLayoutRecord.record(diamond);
    }

    /// @dev Split `selectors` into those NOT yet routed on `diamond` (need Add,
    ///      Replace would revert on a zero old facet) and those already routed
    ///      (need Replace). Mirrors the RedeployFacets helper.
    function _partitionByRouting(address diamond, bytes4[] memory selectors)
        internal
        view
        returns (bytes4[] memory toAdd, bytes4[] memory toReplace)
    {
        bool[] memory routed = new bool[](selectors.length);
        uint256 addN;
        uint256 replN;
        for (uint256 i; i < selectors.length; i++) {
            routed[i] =
                IDiamondLoupe(diamond).facetAddress(selectors[i]) != address(0);
            if (routed[i]) replN++;
            else addN++;
        }
        toAdd = new bytes4[](addN);
        toReplace = new bytes4[](replN);
        uint256 a;
        uint256 r;
        for (uint256 i; i < selectors.length; i++) {
            if (routed[i]) toReplace[r++] = selectors[i];
            else toAdd[a++] = selectors[i];
        }
    }

    /// @dev #778 — the full OracleFacet selector surface now comes from the
    ///      shared {FacetSelectors} single source (parity-tested against the
    ///      compiled ABI), rather than a local list that had to be kept mirrored
    ///      to `DeployDiamond._getOracleSelectors` by hand. A partial list would
    ///      split the diamond across stale + new bytecode on a Replace cut.
    function _oracleSelectors() internal pure returns (bytes4[] memory) {
        return FacetSelectors.oracle();
    }
}
