// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";
import {HandoverGate} from "./HandoverGate.s.sol";
import {Deployments} from "./lib/Deployments.sol";
import {HandoverPlan} from "./lib/HandoverPlan.sol";
import {LaunchList} from "./lib/LaunchList.sol";
import {LaunchRows} from "./lib/LaunchRows.sol";
import {LaunchListCheck} from "./lib/LaunchListCheck.sol";
import {NetworkWindDown} from "./lib/NetworkWindDown.sol";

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
 *        LAUNCH_CHECK_PAUSES=read|unknown
 *        LAUNCH_CHECK_PAUSED=<asset address>   (one per paused asset)
 *        LAUNCH_CHECK_NETWORK=<open|closing|closed>: <what was read>|ok|differs|unknown
 *        LAUNCH_CHECK_VERDICT=pass|differences|unknown
 *      The paused assets are listed for the workflow to compare with the
 *      open entries of `docs/ops/AssetPauseLog.md` (#3880), which this
 *      script cannot read (forge reads only `deployments/`, `script/` and
 *      `out/`); the verdict line here covers the rows, the topology and
 *      the network's wind-down state (#3858),
 *      and the workflow adds the pause comparison to it.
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
        (string memory network, string memory networkStatus) = _network(json, diamond, topology);

        Verdict v = rowsDiffer || _eq(topology, "differences") || _eq(networkStatus, "differs")
            ? Verdict.Differences
            : rowsUnknown || _eq(topology, "unknown") || _eq(networkStatus, "unknown")
                ? Verdict.Unknown
                : Verdict.Pass;
        console.log(string.concat("LAUNCH_CHECK_TOPOLOGY=", topology));
        console.log(string.concat("LAUNCH_CHECK_NETWORK=", network, "|", networkStatus));
        _pauses(json, diamond);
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

    /// @dev The network's wind-down state (#3858 part 2), compared with the
    ///      record. An open record agrees with a chain whose switch is off or
    ///      not routed, and with a closing chain, whose facts it reports. A
    ///      closed record agrees only with a chain whose switch is on, that
    ///      has no open loan, routes every exit and whose ownership the gate
    ///      proved. Unknown is never a pass.
    function _network(string memory json, address diamond, string memory topology)
        internal
        view
        returns (string memory line, string memory status)
    {
        NetworkWindDown.Recorded rec = NetworkWindDown.recorded(json);
        (NetworkWindDown.Switch sw, string memory why) = NetworkWindDown.closingSwitch(diamond);
        if (_detail() && (sw == NetworkWindDown.Switch.NotRouted || sw == NetworkWindDown.Switch.Unknown)) {
            console.log(string.concat("network: ", why));
        }
        if (rec == NetworkWindDown.Recorded.Open) {
            if (sw == NetworkWindDown.Switch.Unknown) return ("open: closing switch unknown", "unknown");
            if (sw == NetworkWindDown.Switch.NotRouted) return ("open: closing switch not routed", "ok");
            if (sw == NetworkWindDown.Switch.Off) return ("open", "ok");
            return (string.concat("closing: ", _factsText(NetworkWindDown.facts(diamond))), "ok");
        }
        if (sw == NetworkWindDown.Switch.Unknown) return ("closed: closing switch unknown", "unknown");
        if (sw == NetworkWindDown.Switch.NotRouted) return ("closed: closing switch not routed", "differs");
        if (sw == NetworkWindDown.Switch.Off) return ("closed: closing switch off", "differs");
        NetworkWindDown.Facts memory f = NetworkWindDown.facts(diamond);
        if (!f.loansRead) return ("closed: open loans unknown", "unknown");
        if (f.loans != 0) return (string.concat("closed: open loans ", vm.toString(f.loans)), "differs");
        string[] memory missing = NetworkWindDown.unroutedExits(diamond);
        if (missing.length != 0) {
            if (_detail()) {
                for (uint256 i; i < missing.length; ++i) {
                    console.log(string.concat("network: exit not routed: ", missing[i]));
                }
            }
            return ("closed: an exit is not routed", "differs");
        }
        if (_eq(topology, "unknown")) return ("closed: ownership unknown", "unknown");
        if (!_eq(topology, "pass")) return ("closed: ownership not proved", "differs");
        return ("closed: switch on, no open loans, exits routed", "ok");
    }

    /// @dev The closing network's public facts: counts and a day only.
    function _factsText(NetworkWindDown.Facts memory f) internal pure returns (string memory) {
        string memory day = !f.loansRead || f.undated != 0
            ? "unknown"
            : f.loans == 0 ? "now" : NetworkWindDown.isoDay(f.earliestClosed);
        return string.concat(
            "open loans ",
            f.loansRead ? vm.toString(f.loans) : "unknown",
            ", open offers ",
            f.offersRead ? vm.toString(f.offers) : "unknown",
            ", earliest closed ",
            day
        );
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
        _replayRecord(record);
        (Inputs memory inp, uint256 fromBlock) = _loadInputs();
        require(
            inp.diamond == vm.parseJsonAddress(record, ".diamond"), "LaunchCheck: handover.json names another Diamond"
        );
        inp.listJson = "";
        return _topologyFailures(inp, fromBlock);
    }

    /// @dev Sets the record's principals as the gate's env inputs.
    function _replayRecord(string memory record) internal {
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
        // Deploy step 4: the automated sanctions adder the gate checked. A
        // record written before the key existed replays it as unset.
        address adder;
        if (vm.keyExistsJson(record, ".SANCTIONS_ADDER_ADDRESS")) {
            adder = vm.parseJsonAddress(record, ".SANCTIONS_ADDER_ADDRESS");
        }
        vm.setEnv("SANCTIONS_ADDER_ADDRESS", vm.toString(adder));
    }

    /// @dev The gate's own comparison over the role history since `fromBlock`.
    function _topologyFailures(Inputs memory inp, uint256 fromBlock) internal returns (uint256) {
        (address[] memory emitters, uint256 n) = _emitters(inp);
        uint256 head = _rpcBlockNumber();
        LogEntry[] memory logs = _withExecutorLogs(_fetchLogs(emitters, n, fromBlock, head), inp, fromBlock, head);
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

    /// @dev The assets the Diamond pauses now: every asset an
    ///      `AssetPauseEnabled` event has named since the deploy block whose
    ///      `isAssetPaused` reads true. Unknown when the history or a read
    ///      fails, never an empty list.
    function _pauses(string memory json, address diamond) internal {
        try this.pausedAssets(json, diamond) returns (address[] memory paused) {
            console.log("LAUNCH_CHECK_PAUSES=read");
            for (uint256 i; i < paused.length; ++i) {
                console.log(string.concat("LAUNCH_CHECK_PAUSED=", vm.toString(paused[i])));
            }
        } catch {
            if (_detail()) console.log("launch check: the paused assets could not be read");
            console.log("LAUNCH_CHECK_PAUSES=unknown");
        }
    }

    /// @notice The assets the Diamond pauses now (see {_pauses}).
    /// @dev External only so `_pauses` can catch a failed log fetch or read.
    function pausedAssets(string memory json, address diamond) external returns (address[] memory out) {
        require(msg.sender == address(this), "LaunchCheck: internal");
        uint256 fromBlock = vm.parseJsonUint(json, ".deployBlock");
        uint256 head = _rpcBlockNumber();
        uint256 chunk = vm.envOr("HANDOVER_GATE_LOG_CHUNK", uint256(5000));
        require(chunk > 0 && fromBlock <= head, "LaunchCheck: no block range to read");
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = ASSET_PAUSE_ENABLED;
        address[] memory seen = new address[](0);
        for (uint256 b = fromBlock; b <= head; b += chunk) {
            uint256 to = b + chunk - 1 > head ? head : b + chunk - 1;
            Vm.EthGetLogs[] memory got = vm.eth_getLogs(b, to, diamond, topics);
            for (uint256 i; i < got.length; ++i) {
                require(got[i].topics.length == 2, "LaunchCheck: malformed AssetPauseEnabled");
                seen = _addOnce(seen, address(uint160(uint256(got[i].topics[1]))));
            }
        }
        address[] memory buf = new address[](seen.length);
        uint256 n;
        for (uint256 i; i < seen.length; ++i) {
            (bool ok, bytes memory ret) =
                diamond.staticcall(abi.encodeWithSignature("isAssetPaused(address)", seen[i]));
            require(ok && ret.length == 32, "LaunchCheck: isAssetPaused is unreadable");
            uint256 w = abi.decode(ret, (uint256));
            require(w <= 1, "LaunchCheck: isAssetPaused returned a malformed answer");
            if (w == 1) buf[n++] = seen[i];
        }
        out = new address[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = buf[i];
        }
    }

    bytes32 internal constant ASSET_PAUSE_ENABLED = keccak256("AssetPauseEnabled(address)");

    function _addOnce(address[] memory set, address a) internal pure returns (address[] memory out) {
        for (uint256 i; i < set.length; ++i) {
            if (set[i] == a) return set;
        }
        out = new address[](set.length + 1);
        for (uint256 i; i < set.length; ++i) {
            out[i] = set[i];
        }
        out[set.length] = a;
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
