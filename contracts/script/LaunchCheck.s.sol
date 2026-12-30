// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {console} from "forge-std/console.sol";
import {HandoverGate} from "./HandoverGate.s.sol";
import {Deployments} from "./lib/Deployments.sol";
import {HandoverPlan} from "./lib/HandoverPlan.sol";
import {ArtifactDeploy} from "./lib/ArtifactDeploy.sol";
import {LaunchList} from "./lib/LaunchList.sol";
import {LaunchRows} from "./lib/LaunchRows.sol";
import {LaunchListCheck} from "./lib/LaunchListCheck.sol";
import {NetworkWindDown} from "./lib/NetworkWindDown.sol";
import {LaunchPriceSources} from "./lib/LaunchPriceSources.sol";
import {LaunchPriceFigures} from "./lib/LaunchPriceFigures.sol";
import {LaunchFlash, ILaunchFlashDiamond} from "./lib/LaunchFlash.sol";
import {LaunchSettings} from "./lib/LaunchSettings.sol";
import {LaunchGrace} from "./lib/LaunchGrace.sol";
import {LaunchAddressPlan} from "./lib/LaunchAddressPlan.sol";
import {LibPositionTokenId} from "../src/libraries/LibPositionTokenId.sol";
import {RegistryKeys} from "../src/governance/RegistryKeys.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";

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
 *        LAUNCH_CHECK_FORMAT=<n>   ({OUTPUT_FORMAT})
 *        LAUNCH_CHECK_ROW=<row>: expected <state>, observed <state>|ok|differs
 *        LAUNCH_CHECK_ROWS=<how many row lines were printed>
 *        LAUNCH_CHECK_TOPOLOGY=pass|differences|unknown|not recorded
 *        LAUNCH_CHECK_PAUSES=read|unknown
 *        LAUNCH_CHECK_PAUSED=<asset address>   (one per paused asset)
 *        LAUNCH_CHECK_NETWORK=<open|closing|closed>: <what was read>|ok|differs|unknown
 *        LAUNCH_CHECK_PRICE_SOURCES=<summary>|ok|differs|unknown
 *        LAUNCH_CHECK_PRICE_FIGURES=<counts>|ok|differs|unknown   (see {_priceFigures})
 *        LAUNCH_CHECK_FLASH=<summary>|ok|differs|unknown
 *        LAUNCH_CHECK_GRACE=<what was read>|ok|differs|unknown   (#4423, see {_grace})
 *        LAUNCH_CHECK_BASKET_TIER=<what was read>|ok|differs|unknown   (#4829, see {_basketTier})
 *        LAUNCH_CHECK_ADDRESS_PLAN=<counts>|ok|differs|unknown   (#4365, see {_addressPlan})
 *        LAUNCH_CHECK_TOKEN_IDS=<what was read>|ok|differs|unknown   (#4365, see {_tokenIds})
 *        LAUNCH_CHECK_TIER=<asset>: measured <m>, confidence <c>, effective <e>
 *        LAUNCH_CHECK_TIERS=read|unknown   (a report, never a difference, #4083)
 *        LAUNCH_CHECK_VERDICT=pass|differences|unknown
 *      The paused assets are listed for the workflow to compare with the
 *      open entries of `docs/ops/AssetPauseLog.md` (#3880), which this
 *      script cannot read (forge reads only `deployments/`, `script/` and
 *      `out/`); the verdict line here covers the rows, the topology and
 *      the network's wind-down state (#3858), the price guard's secondary
 *      sources (#3937, see {_priceSources}) and its other figures (see
 *      {_priceFigures}), flash lending's fee bounds and
 *      probes where the list expects it on (#3937, see {_flash}), the
 *      grace schedule (#4423, see {_grace}), the lowest tier allowed in a
 *      basket (#4829, see {_basketTier}),
 *      and the workflow adds the pause comparison to it.
 *      The row lines carry the row id and two states only. What was read is
 *      printed only when `LAUNCH_CHECK_DETAIL=true` (see {_detail}), never in
 *      the workflow's public log or the issue. Unknown is
 *      never a pass: an unreadable row or a topology that could not be read
 *      makes the verdict `unknown`.
 */
/// @dev The price guard reads {LaunchCheck._priceSources} makes.
interface IPriceGuardSources {
    function config(PriceGuardState.Kind kind, bytes32 subject) external view returns (bytes32);
    function secondarySource(PriceGuardState.Source source) external view returns (address);
    function secondaryState(PriceGuardState.Source source) external view returns (PriceGuardState.SecondaryState);
    function secondaryReadings(address asset) external view returns (PriceGuardState.SecondaryReading[3] memory);
}

contract LaunchCheck is HandoverGate {
    /// @notice Create the check as a contract of its own, then run it there.
    /// @dev Foundry refuses a SCRIPT contract that uses its own address, and
    ///      the check needs one: it reads through external self-calls so that
    ///      a failed read is reported as unknown and never ends the run.
    ///      Nothing is broadcast; the created contract lives only in the
    ///      local run.
    function run() external override {
        LaunchCheck(ArtifactDeploy.deploy(type(LaunchCheck).name)).check();
    }

    /// @notice The version of the lines this script prints. The reader
    ///         (`launch-check-verdict.mjs`) accepts this version only, and
    ///         only with every line of it present: the two run from one
    ///         checkout. Raise both together when a line is added or dropped.
    uint256 internal constant OUTPUT_FORMAT = 2;

    /// @dev One part of the check beside the rows and the topology: its
    ///      `LAUNCH_CHECK_<name>` line and its status.
    struct Part {
        string name;
        string text;
        string status;
    }

    /// @notice The whole check, run in the contract {run} creates.
    function check() external {
        string memory path = Deployments.selectedPath();
        // The network's own record, or nothing: a run given another
        // network's node must not judge it by this one's rows.
        string memory json = Deployments.readOwnRecord(path);
        address diamond = HandoverPlan.readOptional(json, "diamond");
        require(diamond != address(0), string.concat("LaunchCheck: no diamond in ", path));
        bool production = Deployments.requiresProductionGovernance();
        console.log(string.concat("LAUNCH_CHECK_FORMAT=", vm.toString(OUTPUT_FORMAT)));

        string memory listJson = LaunchList.load();
        (bool differs, bool unknown) = _rows(listJson, json, diamond, production);
        string memory topology = _topology(path);
        differs = differs || _eq(topology, "differences");
        unknown = unknown || _eq(topology, "unknown");
        console.log(string.concat("LAUNCH_CHECK_TOPOLOGY=", topology));

        Part[] memory p = new Part[](8);
        p[0].name = "NETWORK";
        (p[0].text, p[0].status) = _network(json, diamond, topology);
        p[1].name = "PRICE_SOURCES";
        (p[1].text, p[1].status) = _priceSources(json, diamond);
        p[2].name = "PRICE_FIGURES";
        (p[2].text, p[2].status) = _priceFigures(diamond);
        p[3].name = "FLASH";
        (p[3].text, p[3].status) = _flash(listJson, json, path, diamond, production);
        p[4].name = "GRACE";
        (p[4].text, p[4].status) = _grace(diamond, production);
        p[5].name = "BASKET_TIER";
        (p[5].text, p[5].status) = _basketTier(diamond, production);
        p[6].name = "ADDRESS_PLAN";
        (p[6].text, p[6].status) = _addressPlan(json, path);
        p[7].name = "TOKEN_IDS";
        (p[7].text, p[7].status) = _tokenIds(diamond);
        for (uint256 i; i < p.length; ++i) {
            differs = differs || _eq(p[i].status, "differs");
            unknown = unknown || _eq(p[i].status, "unknown");
            console.log(string.concat("LAUNCH_CHECK_", p[i].name, "=", p[i].text, "|", p[i].status));
        }
        _pauses(json, diamond);
        _tiers(json, diamond);
        console.log(string.concat("LAUNCH_CHECK_VERDICT=", differs ? "differences" : unknown ? "unknown" : "pass"));
    }

    /// @dev Prints one line per compared row and per declaration finding,
    ///      then how many it printed, so a reader can tell a lost line from
    ///      a row that was never there.
    function _rows(string memory listJson, string memory json, address diamond, bool production)
        internal
        view
        returns (bool differ, bool unknown)
    {
        LaunchListCheck.Row[] memory rows = LaunchListCheck.compare(listJson, json, diamond, production);
        uint256 printed;
        for (uint256 i; i < rows.length; ++i) {
            LaunchListCheck.Row memory r = rows[i];
            if (_detail()) console.log(string.concat("launch list: ", r.id, " - ", r.detail));
            if (!r.compared) continue;
            ++printed;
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
            ++printed;
            differ = true;
        }
        console.log(string.concat("LAUNCH_CHECK_ROWS=", vm.toString(printed)));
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

    /// @dev The price guard's secondary sources (#3937, threat PRC-T05): every
    ///      asset the guard's feed registry prices, read through
    ///      `PriceGuard.secondaryReadings` (#4003) and judged by
    ///      {LaunchPriceSources.judge}. The public line carries counts only;
    ///      which asset and which source differ is printed only with
    ///      `LAUNCH_CHECK_DETAIL=true`, because a source that does not take
    ///      part is a weaker cross-check and the workflow's log is public.
    ///      Unknown when the guard, its registry or the registry's history
    ///      cannot be read, or when an asset's readings revert; never a pass.
    function _priceSources(string memory json, address diamond)
        internal
        returns (string memory line, string memory status)
    {
        try this.priceSourceFindings(json, diamond) returns (uint256 assets, uint256 differing, uint256 unread) {
            line = string.concat(
                vm.toString(assets), " assets read, ", vm.toString(differing), " with a source that does not take part"
            );
            if (unread != 0) line = string.concat(line, ", ", vm.toString(unread), " unreadable");
            status = differing != 0 ? "differs" : unread != 0 ? "unknown" : "ok";
        } catch {
            if (_detail()) console.log("launch check: the price guard's sources could not be read");
            return ("not read", "unknown");
        }
    }

    /// @dev The other figures the price rules ask of the daily check: decimal
    ///      counts read again, the sequencer's state, cross-check readings of
    ///      the last day ({LaunchPriceFigures}). Counts only on the public
    ///      line. Unknown when the guard or its registry cannot be read.
    function _priceFigures(address diamond) internal view returns (string memory line, string memory status) {
        try this.priceFigures(diamond) returns (LaunchPriceFigures.Figures memory f) {
            return (LaunchPriceFigures.line(f), LaunchPriceFigures.status(f));
        } catch {
            if (_detail()) console.log("launch check: the price guard's figures could not be read");
            return ("not read", "unknown");
        }
    }

    /// @notice The figures {_priceFigures} reports.
    /// @dev External only so `_priceFigures` can catch a failed read.
    function priceFigures(address diamond) external view returns (LaunchPriceFigures.Figures memory) {
        require(msg.sender == address(this), "LaunchCheck: internal");
        address guard = _registryPointer(diamond, RegistryKeys.PRICE_GUARD);
        require(guard.code.length != 0, "LaunchCheck: the price guard has no code");
        return LaunchPriceFigures.read(guard);
    }

    /// @notice Counts for {_priceSources}: the assets read, those with at
    ///         least one source that does not take part, and those whose
    ///         readings reverted.
    /// @dev External only so `_priceSources` can catch a failed read as
    ///      unknown. The asset set is every base the registry's `FeedSet`
    ///      history names with a live feed, from the registry's construction
    ///      (its `OwnershipTransferred` from the zero address): a history
    ///      that does not reach the construction is refused, because an
    ///      asset configured before the scanned range would be missed and
    ///      read as a pass. `LAUNCH_CHECK_FEED_REGISTRY_FROM_BLOCK` moves the
    ///      start earlier for a registry reused from an older deploy.
    function priceSourceFindings(string memory json, address diamond)
        external
        returns (uint256 assets, uint256 differing, uint256 unread)
    {
        require(msg.sender == address(this), "LaunchCheck: internal");
        IPriceGuardSources guard = IPriceGuardSources(_registryPointer(diamond, RegistryKeys.PRICE_GUARD));
        require(address(guard).code.length != 0, "LaunchCheck: the price guard has no code");
        address registry =
            address(uint160(uint256(guard.config(PriceGuardState.Kind.FeedRegistry, bytes32(0)))));
        require(registry.code.length != 0, "LaunchCheck: the guard names no feed registry");

        bool[3] memory isSet;
        PriceGuardState.SecondaryState[3] memory state;
        for (uint256 i; i < 3; ++i) {
            isSet[i] = guard.secondarySource(PriceGuardState.Source(i)) != address(0);
            state[i] = guard.secondaryState(PriceGuardState.Source(i));
        }

        address[] memory bases = _pricedBases(json, registry);
        for (uint256 a; a < bases.length; ++a) {
            if (bases[a].code.length == 0) continue; // a denominator, not a token
            ++assets;
            try guard.secondaryReadings(bases[a]) returns (PriceGuardState.SecondaryReading[3] memory r) {
                bool any;
                for (uint256 i; i < 3; ++i) {
                    LaunchPriceSources.Finding f = LaunchPriceSources.judge(isSet[i], state[i], r[i]);
                    if (f == LaunchPriceSources.Finding.None) continue;
                    any = true;
                    if (_detail()) {
                        console.log(
                            string.concat(
                                "price sources: ",
                                vm.toString(bases[a]),
                                " source ",
                                vm.toString(i),
                                " ",
                                LaunchPriceSources.describe(f)
                            )
                        );
                    }
                }
                if (any) ++differing;
            } catch {
                ++unread;
                if (_detail()) console.log(string.concat("price sources: ", vm.toString(bases[a]), " readings revert"));
            }
        }
    }

    /// @dev #4365 — every must-match row of the address plan: the recorded
    ///      address is the plan's prediction (so equal on every network of
    ///      the namespace) and holds this build's code, the compiler's metadata
    ///      hash aside. Counts only on the public line; the addresses with `LAUNCH_CHECK_DETAIL=true`.
    ///      The governance Safe row reads the handover record beside the
    ///      deployment record at `path`.
    function _addressPlan(string memory json, string memory path)
        internal
        view
        returns (string memory summary, string memory status)
    {
        string memory recordPath = string.concat(_dirOf(path), "/handover.json");
        // forge-lint: disable-next-line(unsafe-cheatcode)
        string memory handover = vm.exists(recordPath) ? vm.readFile(recordPath) : "";
        LaunchAddressPlan.Finding[] memory f = LaunchAddressPlan.check(json, handover);
        uint256 hold;
        uint256 differ;
        uint256 unknown;
        for (uint256 i; i < f.length; ++i) {
            if (_detail()) console.log(string.concat("address plan: ", f[i].label, " - ", f[i].status, ": ", f[i].detail));
            if (_eq(f[i].status, "ok")) ++hold;
            else if (_eq(f[i].status, "differs")) ++differ;
            else ++unknown;
        }
        summary = string.concat(
            vm.toString(f.length), " rows: ", vm.toString(hold), " hold, ", vm.toString(differ), " differ, ",
            vm.toString(unknown), " unknown"
        );
        status = LaunchAddressPlan.status(f);
    }

    /// @dev #4365 — the position token id base the deploy set: this
    ///      network's chain id times 10^10. A Diamond that does not route the
    ///      read is unknown, never a pass.
    function _tokenIds(address diamond) internal view returns (string memory summary, string memory status) {
        // A chain id too large for a base keeps ids from 1 (the deploy sets
        // none there, and refuses such a production chain).
        uint256 expected =
            block.chainid <= LibPositionTokenId.MAX_CHAIN_ID ? block.chainid * LibPositionTokenId.RANGE : 0;
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("positionTokenIdBase()"));
        if (!ok || ret.length != 32) return ("base not read", "unknown");
        uint256 base = abi.decode(ret, (uint256));
        if (base == expected) return (string.concat("base ", vm.toString(base), " (holds)"), "ok");
        return (string.concat("base ", vm.toString(base), ", expected ", vm.toString(expected)), "differs");
    }

    /// @dev Flash lending (#3937, owner decision 2026-12-02: on at launch
    ///      with a zero fee). Only where the launch list expects the flash
    ///      lending row on for this chain: the fee bounds against the
    ///      governed values in `launch-settings.json` (within its cap), the
    ///      platform part of the fee (#4150's `getFlashPlatformShare`),
    ///      and the five probes of {LaunchFlash.probes}, run on the script's
    ///      local copy of the chain and restored after each, so nothing is
    ///      sent. The public line carries the fee bounds and counts; each
    ///      probe's detail is printed only with `LAUNCH_CHECK_DETAIL=true`.
    ///      Unknown when the bounds cannot be read or a probe could not be
    ///      set up; never a pass.
    /// @dev The grace schedule (#4423): the six rows and the grace a 1-, 6-
    ///      and 7-day loan gets, against the launch settings' rows for the
    ///      class. Owner decision 2026-12-13: under 7 days, 6 hours. The deploy
    ///      does not set it, so a network still on the compiled 1-hour default
    ///      differs until the owner step (mainnet) or the desired-state step
    ///      (testnets) has run.
    function _grace(address diamond, bool production) internal view returns (string memory line, string memory status) {
        (uint256[] memory maxDays, uint256[] memory graceSeconds) =
            LaunchSettings.graceSchedule(LaunchSettings.load(), production);
        LaunchGrace.Outcome o;
        (o, line) = LaunchGrace.check(diamond, maxDays, graceSeconds);
        status = o == LaunchGrace.Outcome.Holds ? "ok" : o == LaunchGrace.Outcome.Differs ? "differs" : "unknown";
    }

    /// @dev The lowest liquidity tier allowed in a basket (#4829, PRM-133),
    ///      against the launch settings' row for the class: the deepest (3)
    ///      on a production chain, the thinnest (1) on a test network. A
    ///      Diamond that does not route the getter is unknown, never a pass.
    function _basketTier(address diamond, bool production)
        internal
        view
        returns (string memory line, string memory status)
    {
        uint8 expected = LaunchSettings.basketLowestTier(LaunchSettings.load(), production);
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("getBasketLowestTier()"));
        if (!ok || ret.length != 32) return ("basket lowest tier not read", "unknown");
        uint256 tier = abi.decode(ret, (uint256));
        if (tier == expected) return (string.concat("basket lowest tier ", vm.toString(tier), " (holds)"), "ok");
        return (
            string.concat("basket lowest tier ", vm.toString(tier), ", expected ", vm.toString(uint256(expected))),
            "differs"
        );
    }

    function _flash(string memory listJson, string memory json, string memory path, address diamond, bool production)
        internal
        returns (string memory line, string memory status)
    {
        if (!_expectedOn(listJson, LaunchList.FLASH_LENDING, production)) return ("not expected on", "ok");
        string memory settings = LaunchSettings.load();
        (uint16 expMin, uint16 expMax, uint16 ceiling) = LaunchSettings.flashFeeBounds(settings, production);
        (LaunchFlash.Outcome fee, string memory feeText) = LaunchFlash.feeBounds(diamond, expMin, expMax, ceiling);
        // The platform part of the fee (owner decision 2026-12-02: 0 at
        // launch), #4150's setting; unknown where it is not routed.
        (LaunchFlash.Outcome platform, string memory platformText) =
            LaunchFlash.platformShare(diamond, LaunchSettings.flashPlatformFee(settings, production));

        address asset;
        try this.flashProbeAsset(json, diamond) returns (address a) {
            asset = a;
        } catch {
            if (_detail()) console.log("flash: the probe asset could not be found");
        }
        address lender;
        if (asset != address(0)) {
            try this.flashProbeLender(json, diamond, asset) returns (address l) {
                lender = l;
            } catch {
                if (_detail()) console.log("flash: the consent history could not be read");
            }
        }
        LaunchFlash.Result[5] memory r = LaunchFlash.probes(diamond, asset, lender, _roleCandidates(path, diamond));
        uint256 held;
        uint256 differ;
        uint256 unknown;
        for (uint256 i; i < r.length; ++i) {
            if (_detail()) {
                console.log(string.concat("flash: ", r[i].name, " ", LaunchFlash.name(r[i].outcome), " - ", r[i].detail));
            }
            if (r[i].outcome == LaunchFlash.Outcome.Holds) ++held;
            else if (r[i].outcome == LaunchFlash.Outcome.Differs) ++differ;
            else ++unknown;
        }
        line = string.concat(
            feeText,
            " (",
            LaunchFlash.name(fee),
            "); ",
            platformText,
            " (",
            LaunchFlash.name(platform),
            "); probes ",
            vm.toString(held),
            " hold, ",
            vm.toString(differ),
            " differ, ",
            vm.toString(unknown),
            " unknown"
        );
        status = fee == LaunchFlash.Outcome.Differs || platform == LaunchFlash.Outcome.Differs || differ != 0
            ? "differs"
            : fee == LaunchFlash.Outcome.Unknown || platform == LaunchFlash.Outcome.Unknown || unknown != 0
                ? "unknown"
                : "ok";
    }

    /// @notice The asset the flash probes borrow: the first base the price
    ///         guard's feed registry prices that the Diamond reads as flash
    ///         eligible, or zero when none is.
    /// @dev External only so `_flash` can catch a failed log fetch or read.
    function flashProbeAsset(string memory json, address diamond) external returns (address) {
        require(msg.sender == address(this), "LaunchCheck: internal");
        IPriceGuardSources guard = IPriceGuardSources(_registryPointer(diamond, RegistryKeys.PRICE_GUARD));
        require(address(guard).code.length != 0, "LaunchCheck: the price guard has no code");
        address registry =
            address(uint160(uint256(guard.config(PriceGuardState.Kind.FeedRegistry, bytes32(0)))));
        require(registry.code.length != 0, "LaunchCheck: the guard names no feed registry");
        address[] memory bases = _pricedBases(json, registry);
        for (uint256 a; a < bases.length; ++a) {
            if (bases[a].code.length == 0) continue;
            (bool ok, bytes memory ret) =
                diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.isFlashEligible, (bases[a])));
            if (ok && ret.length == 32 && abi.decode(ret, (bool))) return bases[a];
        }
        return address(0);
    }

    /// @notice A lender whose flash consent on `asset` the chain's
    ///         `FlashConsentSet` history leaves on, with a lending balance
    ///         now; zero when none. The treasury probe draws one unit from it.
    /// @dev External only so `_flash` can catch a failed log fetch or read.
    function flashProbeLender(string memory json, address diamond, address asset) external returns (address) {
        require(msg.sender == address(this), "LaunchCheck: internal");
        uint256 fromBlock = vm.parseJsonUint(json, ".deployBlock");
        uint256 head = _rpcBlockNumber();
        uint256 chunk = vm.envOr("HANDOVER_GATE_LOG_CHUNK", uint256(5000));
        require(chunk > 0 && fromBlock <= head, "LaunchCheck: no block range to read");
        // Query by the event signature alone and keep the asset's entries
        // here: a zero topic in the filter is sent as a value to match, not
        // as a wildcard, so a filter naming topic 2 matched no log at all.
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = FLASH_CONSENT_SET;
        bytes32 assetTopic = bytes32(uint256(uint160(asset)));
        address[] memory seen = new address[](0);
        for (uint256 b = fromBlock; b <= head; b += chunk) {
            uint256 to = b + chunk - 1 > head ? head : b + chunk - 1;
            Vm.EthGetLogs[] memory got = vm.eth_getLogs(b, to, diamond, topics);
            for (uint256 i; i < got.length; ++i) {
                require(got[i].topics.length == 3, "LaunchCheck: malformed FlashConsentSet");
                if (got[i].topics[2] != assetTopic) continue;
                seen = _addOnce(seen, address(uint160(uint256(got[i].topics[1]))));
            }
        }
        for (uint256 i; i < seen.length; ++i) {
            (bool ok, bytes memory ret) =
                diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.getFlashConsent, (seen[i], asset)));
            if (!ok || ret.length != 160) continue;
            (bool on,,, uint256 balance,) = abi.decode(ret, (bool, uint16, uint64, uint256, uint16));
            if (on && balance != 0) return seen[i];
        }
        return address(0);
    }

    bytes32 internal constant FLASH_CONSENT_SET = keccak256("FlashConsentSet(address,address,bool,uint16,uint16)");

    /// @dev The addresses that may hold PAUSER_ROLE or UNPAUSER_ROLE: the
    ///      Diamond's owner (every role until the handover; the Timelock,
    ///      which holds UNPAUSER_ROLE, after it), the Pauser Safe the
    ///      handover record names, and `PAUSER_ADDRESS` when set.
    function _roleCandidates(string memory addressesPath, address diamond) internal view returns (address[] memory c) {
        c = new address[](3);
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.owner, ()));
        if (ok && ret.length == 32) c[0] = abi.decode(ret, (address));
        string memory recordPath = string.concat(_dirOf(addressesPath), "/handover.json");
        if (vm.exists(recordPath)) {
            // forge-lint: disable-next-line(unsafe-cheatcode)
            string memory record = vm.readFile(recordPath);
            if (vm.keyExistsJson(record, ".PAUSER_ADDRESS")) c[1] = vm.parseJsonAddress(record, ".PAUSER_ADDRESS");
        }
        c[2] = vm.envOr("PAUSER_ADDRESS", address(0));
    }

    /// @dev Whether the launch list expects row `id` on for this chain.
    function _expectedOn(string memory listJson, string memory id, bool production) internal view returns (bool) {
        LaunchList.Row[] memory rows = LaunchList.rows(listJson, block.chainid, production);
        for (uint256 i; i < rows.length; ++i) {
            if (_eq(rows[i].id, id)) return rows[i].expected == LaunchList.State.On;
        }
        return false;
    }

    /// @dev Each priced asset's liquidity tiers (#4083, PRC-529): the tier
    ///      measured now, the confidence the asset has earned on chain (its
    ///      cap: the held step as new loans read it, the keeper's hold
    ///      applied) and the effective tier, the lower of the two. A report,
    ///      never a difference: every asset starts with no confidence at a
    ///      fresh deploy, and the network is unpaused only once its launch
    ///      assets hold their first steps, which this lets the operator see.
    ///      One line per asset, the asset and three numbers only; unknown
    ///      when the assets or a tier cannot be read.
    ///        LAUNCH_CHECK_TIER=<asset>: measured <m>, confidence <c>, effective <e>
    ///        LAUNCH_CHECK_TIERS=read|unknown
    function _tiers(string memory json, address diamond) internal {
        try this.tierFindings(json, diamond) returns (
            address[] memory assets, uint8[] memory measured, uint8[] memory confidence, uint8[] memory effective
        ) {
            for (uint256 i; i < assets.length; ++i) {
                console.log(
                    string.concat(
                        "LAUNCH_CHECK_TIER=",
                        vm.toString(assets[i]),
                        ": measured ",
                        vm.toString(measured[i]),
                        ", confidence ",
                        vm.toString(confidence[i]),
                        ", effective ",
                        vm.toString(effective[i])
                    )
                );
            }
            console.log("LAUNCH_CHECK_TIERS=read");
        } catch {
            if (_detail()) console.log("launch check: the liquidity tiers could not be read");
            console.log("LAUNCH_CHECK_TIERS=unknown");
        }
    }

    /// @notice The tiers {_tiers} prints, for every base the feed registry
    ///         prices (the set {priceSourceFindings} reads).
    /// @dev External only so `_tiers` can catch a failed read as unknown.
    function tierFindings(string memory json, address diamond)
        external
        returns (address[] memory assets, uint8[] memory measured, uint8[] memory confidence, uint8[] memory effective)
    {
        require(msg.sender == address(this), "LaunchCheck: internal");
        IPriceGuardSources guard = IPriceGuardSources(_registryPointer(diamond, RegistryKeys.PRICE_GUARD));
        require(address(guard).code.length != 0, "LaunchCheck: the price guard has no code");
        address registry =
            address(uint160(uint256(guard.config(PriceGuardState.Kind.FeedRegistry, bytes32(0)))));
        require(registry.code.length != 0, "LaunchCheck: the guard names no feed registry");
        address[] memory bases = _pricedBases(json, registry);
        uint256 n;
        for (uint256 a; a < bases.length; ++a) {
            if (bases[a].code.length != 0) ++n; // a denominator is not a token
        }
        assets = new address[](n);
        measured = new uint8[](n);
        confidence = new uint8[](n);
        effective = new uint8[](n);
        uint256 k;
        for (uint256 a; a < bases.length; ++a) {
            if (bases[a].code.length == 0) continue;
            assets[k] = bases[a];
            measured[k] = _tierRead(diamond, abi.encodeWithSignature("getLiquidityTier(address)", bases[a]));
            confidence[k] = _tierRead(diamond, abi.encodeWithSignature("confidenceCap(address)", bases[a]));
            effective[k] = _tierRead(diamond, abi.encodeWithSignature("getEffectiveLiquidityTier(address)", bases[a]));
            ++k;
        }
    }

    /// @dev One tier read through the Diamond: a number 0 to 3, else refused.
    function _tierRead(address diamond, bytes memory data) internal view returns (uint8) {
        (bool ok, bytes memory ret) = diamond.staticcall(data);
        require(ok && ret.length == 32, "LaunchCheck: a liquidity tier is unreadable");
        uint256 t = abi.decode(ret, (uint256));
        require(t <= 3, "LaunchCheck: a liquidity tier is out of range");
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint8(t);
    }

    /// @dev Every base the registry's `FeedSet` history leaves with a live
    ///      feed under some quote, in first-seen order.
    function _pricedBases(string memory json, address registry) internal returns (address[] memory out) {
        uint256 fromBlock = vm.envOr("LAUNCH_CHECK_FEED_REGISTRY_FROM_BLOCK", vm.parseJsonUint(json, ".deployBlock"));
        uint256 head = _rpcBlockNumber();
        uint256 chunk = vm.envOr("HANDOVER_GATE_LOG_CHUNK", uint256(5000));
        require(chunk > 0 && fromBlock <= head, "LaunchCheck: no block range to read");
        bytes32[] memory topics = new bytes32[](1);
        bool constructed;
        address[] memory pairBase = new address[](0);
        address[] memory pairQuote = new address[](0);
        bool[] memory pairLive = new bool[](0);
        for (uint256 b = fromBlock; b <= head; b += chunk) {
            uint256 to = b + chunk - 1 > head ? head : b + chunk - 1;
            topics[0] = OWNERSHIP_TRANSFERRED;
            Vm.EthGetLogs[] memory own = vm.eth_getLogs(b, to, registry, topics);
            for (uint256 i; i < own.length; ++i) {
                if (own[i].topics.length == 3 && own[i].topics[1] == bytes32(0)) constructed = true;
            }
            topics[0] = FEED_SET;
            Vm.EthGetLogs[] memory got = vm.eth_getLogs(b, to, registry, topics);
            for (uint256 i; i < got.length; ++i) {
                require(got[i].topics.length == 4, "LaunchCheck: malformed FeedSet");
                address base = address(uint160(uint256(got[i].topics[1])));
                address quote = address(uint160(uint256(got[i].topics[2])));
                // data: kind, previousFeed, feed, pair (offset), category
                (, , address feed) = abi.decode(got[i].data, (uint256, address, address));
                (pairBase, pairQuote, pairLive) = _setPair(pairBase, pairQuote, pairLive, base, quote, feed != address(0));
            }
        }
        require(constructed, "LaunchCheck: the feed registry's history does not reach its construction");
        address[] memory buf = new address[](pairBase.length);
        uint256 n;
        for (uint256 i; i < pairBase.length; ++i) {
            if (!pairLive[i]) continue;
            bool seen;
            for (uint256 j; j < n; ++j) {
                if (buf[j] == pairBase[i]) seen = true;
            }
            if (!seen) buf[n++] = pairBase[i];
        }
        out = new address[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = buf[i];
        }
    }

    /// @dev Records the latest state of one (base, quote) pair.
    function _setPair(
        address[] memory bases,
        address[] memory quotes,
        bool[] memory live,
        address base,
        address quote,
        bool isLive
    ) internal pure returns (address[] memory, address[] memory, bool[] memory) {
        for (uint256 i; i < bases.length; ++i) {
            if (bases[i] == base && quotes[i] == quote) {
                live[i] = isLive;
                return (bases, quotes, live);
            }
        }
        address[] memory nb = new address[](bases.length + 1);
        address[] memory nq = new address[](bases.length + 1);
        bool[] memory nl = new bool[](bases.length + 1);
        for (uint256 i; i < bases.length; ++i) {
            nb[i] = bases[i];
            nq[i] = quotes[i];
            nl[i] = live[i];
        }
        nb[bases.length] = base;
        nq[bases.length] = quote;
        nl[bases.length] = isLive;
        return (nb, nq, nl);
    }

    /// @dev The protocol registry's pointer for `key`, through the Diamond.
    function _registryPointer(address diamond, bytes32 key) internal view returns (address) {
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("getProtocolRegistry()"));
        require(ok && ret.length == 32, "LaunchCheck: the protocol registry is unreadable");
        address registry = abi.decode(ret, (address));
        require(registry.code.length != 0, "LaunchCheck: the protocol registry has no code");
        (ok, ret) = registry.staticcall(abi.encodeWithSignature("pointer(bytes32)", key));
        require(ok && ret.length == 32, "LaunchCheck: the registry pointer is unreadable");
        return abi.decode(ret, (address));
    }

    bytes32 internal constant FEED_SET =
        keccak256("FeedSet(address,address,uint8,address,address,string,uint8,uint256)");

    /// @dev The assets under a standing pause now: every asset an
    ///      `AssetPauseEnabled` event has named since the deploy block whose
    ///      `getAssetPause` reads standing. A watcher's timed window is not
    ///      one: it has no entry in the pause log and ends by itself. Unknown
    ///      when the history or a read fails, never an empty list.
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

    /// @notice The assets under a standing pause now (see {_pauses}).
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
                diamond.staticcall(abi.encodeWithSignature("getAssetPause(address)", seen[i]));
            require(ok && ret.length == 7 * 32, "LaunchCheck: getAssetPause is unreadable");
            // `AssetPauseView` is seven static words; the first is `standing`.
            uint256 w = abi.decode(ret, (uint256[7]))[0];
            require(w <= 1, "LaunchCheck: getAssetPause returned a malformed answer");
            if (w == 1) buf[n++] = seen[i];
        }
        out = new address[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = buf[i];
        }
    }

    bytes32 internal constant ASSET_PAUSE_ENABLED = keccak256("AssetPauseEnabled(address,uint8,bytes32,uint64)");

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
