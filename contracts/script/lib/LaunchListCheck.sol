// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LaunchList} from "./LaunchList.sol";
import {LaunchRows} from "./LaunchRows.sol";

/**
 * @title LaunchListCheck
 * @notice The ONE comparison of a chain with the launch list (#3824),
 *         shared by the handover gate and the daily launch check, so the
 *         two cannot disagree on what "matches the list" means.
 *
 * @dev For each row of the list, on this chain's class (main or test
 *      network):
 *        - an `unanswered` row is a difference on a main network (a
 *          production chain may not run with an unanswered row) and is not
 *          compared on a test network;
 *        - an `Unknown` observation is a difference: unknown is never a
 *          pass;
 *        - the observation must equal the expected state;
 *        - the chain's `addresses.json` must declare the row not installed
 *          exactly when the list expects it not installed.
 *      A declared id that is not a row of the list, or a list row this
 *      checkout cannot read ({LaunchRows.known}), is a finding too
 *      ({findings}).
 *
 *      {publicLine} is the only text that leaves the check for the daily
 *      issue: the row id and two states, never the detail.
 */
library LaunchListCheck {
    /// @notice One row's comparison.
    struct Row {
        string id;
        LaunchList.State expected;
        LaunchRows.Observed observed;
        /// @dev False only for an unanswered row on a test network.
        bool compared;
        bool agrees;
        /// @dev What was read and, when it differs, why. Never published.
        string detail;
    }

    /// @notice Compare every row of `listJson` with the chain.
    function compare(string memory listJson, string memory addressesJson, address diamond, bool production)
        internal
        view
        returns (Row[] memory out)
    {
        LaunchList.Row[] memory rows = LaunchList.rows(listJson, block.chainid, production);
        out = new Row[](rows.length);
        for (uint256 i; i < rows.length; ++i) {
            out[i] = compareRow(rows[i], addressesJson, diamond, production);
        }
    }

    /// @notice Compare one list row with the chain.
    function compareRow(LaunchList.Row memory row, string memory addressesJson, address diamond, bool production)
        internal
        view
        returns (Row memory r)
    {
        r.id = row.id;
        r.expected = row.expected;
        bool declaredNot = LaunchRows.declares(addressesJson, row.id);
        if (!LaunchRows.known(row.id)) {
            r.detail = "this checkout has no rule to read the row";
            r.compared = true;
            return r;
        }
        (r.observed, r.detail) = LaunchRows.read(row.id, diamond);
        if (r.expected == LaunchList.State.Unanswered) {
            if (!production) {
                r.agrees = true;
                r.detail = string.concat("not compared: the list has no answer for test networks; ", r.detail);
                return r;
            }
            r.compared = true;
            r.detail = string.concat("the list has no answer for main networks; ", r.detail);
            return r;
        }
        r.compared = true;
        if (r.observed == LaunchRows.Observed.Unknown) return r;
        bool stateAgrees = uint8(r.observed) == uint8(r.expected);
        bool expectNot = r.expected == LaunchList.State.NotInstalled;
        if (declaredNot && !expectNot) {
            r.detail = string.concat(
                "addresses.json declares it not-installed, but the list expects ",
                LaunchList.name(r.expected),
                "; ",
                r.detail
            );
            return r;
        }
        if (expectNot && !declaredNot) {
            r.detail = string.concat(
                "the list expects not-installed, but addresses.json does not declare it (run RecordLaunchList); ",
                r.detail
            );
            return r;
        }
        r.agrees = stateAgrees;
    }

    /// @notice Findings outside the rows: declared ids the list does not
    ///         carry, or that this checkout cannot read.
    function findings(string memory listJson, string memory addressesJson, bool production)
        internal
        view
        returns (string[] memory out)
    {
        LaunchList.Row[] memory rows = LaunchList.rows(listJson, block.chainid, production);
        string[] memory ids = LaunchRows.declared(addressesJson);
        string[] memory buf = new string[](ids.length);
        uint256 n;
        for (uint256 i; i < ids.length; ++i) {
            bool listed;
            for (uint256 j; j < rows.length; ++j) {
                if (keccak256(bytes(rows[j].id)) == keccak256(bytes(ids[i]))) listed = true;
            }
            if (!listed) {
                buf[n++] = string.concat("addresses.json declares '", ids[i], "' not-installed, but the launch list has no such row");
            } else if (!LaunchRows.provable(ids[i])) {
                buf[n++] = string.concat("addresses.json declares '", ids[i], "' not-installed, but the row has no on-chain proof");
            }
        }
        out = new string[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = buf[i];
        }
    }

    /// @notice The row as the daily issue names it: id and two states.
    function publicLine(Row memory r) internal pure returns (string memory) {
        return string.concat(
            r.id, ": expected ", LaunchList.name(r.expected), ", observed ", observedName(r.observed)
        );
    }

    /// @notice An observation as every report spells it.
    function observedName(LaunchRows.Observed o) internal pure returns (string memory) {
        if (o == LaunchRows.Observed.On) return "on";
        if (o == LaunchRows.Observed.Off) return "off";
        if (o == LaunchRows.Observed.NotInstalled) return "not-installed";
        return "unknown";
    }
}
