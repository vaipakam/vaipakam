// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {console} from "forge-std/console.sol";
import {HandoverGate} from "./HandoverGate.s.sol";
import {Deployments} from "./lib/Deployments.sol";
import {HandoverPlan} from "./lib/HandoverPlan.sol";
import {LaunchList} from "./lib/LaunchList.sol";
import {LaunchRows} from "./lib/LaunchRows.sol";
import {LaunchListCheck} from "./lib/LaunchListCheck.sol";

/**
 * @title LaunchCheck
 * @notice The daily launch check's per-chain read (#3824). Read-only: it
 *         broadcasts nothing and needs no key.
 *
 *           CHAIN_SLUG=<slug> forge script script/LaunchCheck.s.sol --rpc-url $RPC
 *
 * @dev It runs the SAME comparisons as the handover gate, never a second
 *      copy:
 *        - the launch list, row by row, through `LaunchListCheck`, on every
 *          chain it is run for;
 *        - the governance topology, through the gate's own `evaluate`, only
 *          where `deployments/<slug>/handover.json` records a passed
 *          handover. The record's principals are replayed into the gate's
 *          own input loading, so the check holds the chain to exactly what
 *          the gate proved.
 *
 *      For the workflow it prints only `LAUNCH_CHECK_*` lines, which
 *      `.github/scripts/launch-check-verdict.mjs` reads:
 *        LAUNCH_CHECK_ROW=<row>: expected <state>, observed <state>|ok|differs
 *        LAUNCH_CHECK_TOPOLOGY=pass|differences|unknown|not recorded
 *        LAUNCH_CHECK_VERDICT=pass|differences|unknown
 *      The row lines carry the row id and two states only. What was read is
 *      printed only when `LAUNCH_CHECK_DETAIL=true` (see {_detail}), never in
 *      the workflow's public log or the issue. Unknown is
 *      never a pass: an unreadable row or a topology that could not be read
 *      makes the verdict `unknown`.
 */
contract LaunchCheck is HandoverGate {
    /// @notice The per-chain verdict the workflow alerts on.
    enum Verdict {
        Pass,
        Differences,
        Unknown
    }

    function run() external override {
        string memory path = _resolveAddressesPath();
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory json = vm.readFile(path);
        address diamond = HandoverPlan.readOptional(json, "diamond");
        require(diamond != address(0), string.concat("LaunchCheck: no diamond in ", path));
        bool production = Deployments.requiresProductionGovernance();

        (bool rowsDiffer, bool rowsUnknown) = _rows(LaunchList.load(), json, diamond, production);
        string memory topology = _topology(path);

        Verdict v = rowsDiffer || _eq(topology, "differences")
            ? Verdict.Differences
            : rowsUnknown || _eq(topology, "unknown") ? Verdict.Unknown : Verdict.Pass;
        console.log(string.concat("LAUNCH_CHECK_TOPOLOGY=", topology));
        console.log(
            string.concat(
                "LAUNCH_CHECK_VERDICT=",
                v == Verdict.Pass ? "pass" : v == Verdict.Differences ? "differences" : "unknown"
            )
        );
    }

    /// @dev Prints one line per compared row and per declaration finding.
    function _rows(string memory listJson, string memory json, address diamond, bool production)
        internal
        view
        returns (bool differ, bool unknown)
    {
        LaunchListCheck.Row[] memory rows = LaunchListCheck.compare(listJson, json, diamond, production);
        for (uint256 i; i < rows.length; ++i) {
            LaunchListCheck.Row memory r = rows[i];
            if (_detail()) console.log(string.concat("launch list: ", r.id, " - ", r.detail));
            if (!r.compared) continue;
            console.log(string.concat("LAUNCH_CHECK_ROW=", LaunchListCheck.publicLine(r), r.agrees ? "|ok" : "|differs"));
            if (r.agrees) continue;
            if (r.observed == LaunchRows.Observed.Unknown && r.expected != LaunchList.State.Unanswered) unknown = true;
            else differ = true;
        }
        string[] memory extra = LaunchListCheck.findings(listJson, json, production);
        for (uint256 i; i < extra.length; ++i) {
            if (_detail()) console.log(string.concat("launch list: ", extra[i]));
        }
        if (extra.length != 0) {
            console.log("LAUNCH_CHECK_ROW=declaration: expected listed rows, observed other ids|differs");
            differ = true;
        }
    }

    /// @dev The handover topology, only where the gate recorded a pass.
    function _topology(string memory addressesPath) internal returns (string memory) {
        string memory recordPath = string.concat(_dirOf(addressesPath), "/handover.json");
        if (!vm.exists(recordPath)) return "not recorded";
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory record = vm.readFile(recordPath);
        try this.topologyFindings(record) returns (uint256 failures) {
            return failures == 0 ? "pass" : "differences";
        } catch {
            if (_detail()) console.log("launch check: the topology could not be read (log fetch or a read reverted)");
            return "unknown";
        }
    }

    /// @notice The gate's findings against the principals `record` names.
    /// @dev External only so `_topology` can catch a revert (a failing RPC
    ///      log fetch, a malformed record) as unknown instead of a broken run.
    ///      The record's keys ARE the gate's env names, so the gate's own
    ///      `_loadInputs` reads them; the launch list leg is left out here
    ///      because `_rows` already compared it.
    function topologyFindings(string memory record) external returns (uint256 failures) {
        require(msg.sender == address(this), "LaunchCheck: internal");
        require(vm.parseJsonUint(record, ".schema") == 1, "LaunchCheck: handover.json schema is not 1");
        require(vm.parseJsonUint(record, ".chainId") == block.chainid, "LaunchCheck: handover.json is for another chain");
        string[5] memory keys =
            ["ADMIN_ADDRESS", "EMERGENCY_REVOKER_ADDRESS", "PAUSER_ADDRESS", "TIMELOCK_EXECUTOR", "CCIP_TOKEN_ADMIN_REGISTRY"];
        for (uint256 i; i < keys.length; ++i) {
            vm.setEnv(keys[i], vm.toString(vm.parseJsonAddress(record, string.concat(".", keys[i]))));
        }
        string[] memory bots = HandoverPlan.botRoleEnvNames();
        for (uint256 i; i < bots.length; ++i) {
            vm.setEnv(bots[i], vm.toString(vm.parseJsonAddress(record, string.concat(".", bots[i]))));
        }
        (Inputs memory inp, uint256 fromBlock) = _loadInputs();
        require(
            inp.diamond == vm.parseJsonAddress(record, ".diamond"), "LaunchCheck: handover.json names another Diamond"
        );
        inp.listJson = "";
        uint256 head = _rpcBlockNumber();
        address[] memory emitters = new address[](2 + inp.targets.length);
        emitters[0] = inp.diamond;
        emitters[1] = inp.timelock;
        uint256 n = 2;
        for (uint256 i; i < inp.targets.length; ++i) {
            if (inp.targets[i].kind == HandoverPlan.OwnableKind.Chainlink && inp.targets[i].addr != address(0)) {
                emitters[n++] = inp.targets[i].addr;
            }
        }
        LogEntry[] memory logs = _fetchLogs(emitters, n, fromBlock, head);
        (string[] memory f, string[] memory notChecked) = evaluate(inp, logs);
        if (_detail()) {
            for (uint256 i; i < f.length; ++i) {
                console.log(string.concat("topology: FAIL ", f[i]));
            }
            for (uint256 i; i < notChecked.length; ++i) {
                console.log(string.concat("topology: UNCHECKED ", notChecked[i]));
            }
        }
        return f.length;
    }

    /// @dev What was read is printed only with `LAUNCH_CHECK_DETAIL=true`
    ///      (an operator's own run). The workflow leaves it off, because its
    ///      log is public and the design keeps finding detail out of it.
    function _detail() internal view returns (bool) {
        return vm.envOr("LAUNCH_CHECK_DETAIL", false);
    }

    function _dirOf(string memory p) internal pure returns (string memory) {
        bytes memory b = bytes(p);
        uint256 cut = b.length;
        while (cut > 0 && b[cut - 1] != "/") --cut;
        require(cut > 1, "LaunchCheck: addresses path has no folder");
        bytes memory d = new bytes(cut - 1);
        for (uint256 i; i < cut - 1; ++i) {
            d[i] = b[i];
        }
        return string(d);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
