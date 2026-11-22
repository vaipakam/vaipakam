// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {Deployments} from "./lib/Deployments.sol";
import {LaunchList} from "./lib/LaunchList.sol";
import {LaunchRows} from "./lib/LaunchRows.sol";
import {LaunchListCheck} from "./lib/LaunchListCheck.sol";

/**
 * @title RecordLaunchList
 * @notice Writes the chain's "not installed" declaration (#3824): the
 *         `notInstalled` list in its `addresses.json`, from the launch list.
 *         Read-only on the chain; it broadcasts nothing.
 *
 * @dev The declaration is written from the launch list's rows and the live
 *      chain together, never from a deploy flag alone:
 *        - every row the list expects `not-installed` on this chain's class
 *          is declared, and each must be one with an on-chain proof
 *          ({LaunchRows.provable}) that reads `NotInstalled` now;
 *        - a row the list expects not installed that the chain shows on, or
 *          in a half state, or cannot read, refuses the whole record, so
 *          nothing is written;
 *        - no other row is declared.
 *      `HandoverPlan` and `Launch.s.sol` read the declaration to know which
 *      contracts the chain need not carry; the handover gate and the daily
 *      launch check compare it with the list and the chain.
 *
 *        CHAIN_SLUG=<slug> forge script script/RecordLaunchList.s.sol --rpc-url $RPC
 */
contract RecordLaunchList is Script {
    function run() external {
        address diamond = Deployments.readDiamond();
        string[] memory ids = plan(LaunchList.load(), diamond, Deployments.requiresProductionGovernance());
        Deployments.writeNotInstalledReconciled(ids);
        console.log("RecordLaunchList: declared %s row(s) not installed in %s", ids.length, Deployments.path());
        for (uint256 i; i < ids.length; ++i) {
            console.log(string.concat("  not-installed: ", ids[i]));
        }
    }

    /// @notice The ids to declare, or a revert naming why none may be.
    function plan(string memory listJson, address diamond, bool production)
        public
        view
        returns (string[] memory ids)
    {
        LaunchList.Row[] memory rows = LaunchList.rows(listJson, block.chainid, production);
        string[] memory buf = new string[](rows.length);
        uint256 n;
        for (uint256 i; i < rows.length; ++i) {
            if (rows[i].expected != LaunchList.State.NotInstalled) continue;
            string memory id = rows[i].id;
            require(
                LaunchRows.provable(id),
                string.concat("RecordLaunchList: ", id, " is expected not-installed but has no on-chain proof")
            );
            (LaunchRows.Observed o, string memory detail) = LaunchRows.read(id, diamond);
            require(
                o == LaunchRows.Observed.NotInstalled,
                string.concat(
                    "RecordLaunchList: ",
                    id,
                    " is expected not-installed, but the chain disagrees (observed ",
                    LaunchListCheck.observedName(o),
                    "): ",
                    detail
                )
            );
            buf[n++] = id;
        }
        ids = new string[](n);
        for (uint256 i; i < n; ++i) {
            ids[i] = buf[i];
        }
    }
}
