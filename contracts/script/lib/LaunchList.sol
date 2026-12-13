// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";

/**
 * @title LaunchList
 * @notice Reads the committed launch list (#3824),
 *         `contracts/script/launch/launch-list.json`: for each feature row, the
 *         state it is meant to have at launch on a main network, on a test
 *         network, and on any one chain the row names.
 *
 * @dev The file is the ONE statement of what is meant to be switched on.
 *      This library only reads it; how a row is read on a chain is
 *      {LaunchRows}, and the comparison of the two is {LaunchListCheck}, the
 *      one implementation the handover gate and the daily launch check share.
 *
 *      There is no default. A chain the row gives no value for (no
 *      `launch.chains.<id>`, and no `launch.mainnet` / `launch.testnet` for
 *      its class) reads `Unanswered`. A value the file does not spell exactly
 *      (`on`, `off`, `not-installed`) is refused, never read as one of them,
 *      and so is a row with no id or a repeated id. The file lives under
 *      `script/` because forge may read only `deployments/`, `script/` and
 *      `out/` (a new read path moves the CI cache key, #2603).
 */
library LaunchList {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    /// @notice The repository path of the list, relative to the project root.
    string internal constant PATH = "script/launch/launch-list.json";

    /// @notice The most rows the list may carry; a larger file is refused
    ///         rather than read in part.
    uint256 internal constant MAX_ROWS = 64;

    /// @notice What the list says a row is meant to be.
    /// @dev `Unanswered` is the absence of a value, never a value in the file:
    ///      on a main network it
    ///      is a difference (a production chain may not launch with an
    ///      unanswered row), on a test network the row is not compared.
    enum State {
        Unanswered,
        On,
        Off,
        NotInstalled
    }

    /// @notice One row of the list, resolved for one chain.
    struct Row {
        string id;
        /// @dev The value for the chain {rows} was asked about.
        State expected;
    }

    /// @notice The list as committed, read from the project root.
    function load() internal view returns (string memory json) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        json = CHEATS.readFile(string.concat(CHEATS.projectRoot(), "/", PATH));
    }

    /// @notice Every row of `json`, in file order, resolved for `chainId`
    ///         (a production chain when `production`).
    function rows(string memory json, uint256 chainId, bool production) internal view returns (Row[] memory out) {
        require(
            CHEATS.parseJsonUint(json, ".schema") == 1, "LaunchList: the launch list's schema is not 1"
        );
        Row[] memory buf = new Row[](MAX_ROWS);
        uint256 n;
        for (; n < MAX_ROWS; ++n) {
            string memory at = string.concat(".rows[", CHEATS.toString(n), "]");
            if (!CHEATS.keyExistsJson(json, at)) break;
            string memory id = CHEATS.parseJsonString(json, string.concat(at, ".id"));
            require(bytes(id).length != 0, "LaunchList: a launch list row has no id");
            for (uint256 j; j < n; ++j) {
                require(!_eq(buf[j].id, id), string.concat("LaunchList: the row ", id, " is listed twice"));
            }
            buf[n] = Row({id: id, expected: _value(json, at, chainId, production)});
        }
        require(
            !CHEATS.keyExistsJson(json, string.concat(".rows[", CHEATS.toString(MAX_ROWS), "]")),
            "LaunchList: the launch list has more rows than it may carry"
        );
        require(n != 0, "LaunchList: the launch list has no rows");
        if (production) _requireFlashReach(json, buf, n);
        out = new Row[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = buf[i];
        }
    }

    /// @notice The flash lending row's id.
    string internal constant FLASH_LENDING = "flash-lending";

    /// @dev Security condition F5 (2026-12-02): where flash lending is on, a
    ///      flash loan reaches every other feature in the same transaction,
    ///      so on a production chain every other row resolving `on` must
    ///      name its flash-reach review in a non-empty `flashReach`. A list
    ///      that does not is refused, so neither the handover gate nor the
    ///      launch check can read it as a pass.
    function _requireFlashReach(string memory json, Row[] memory buf, uint256 n) private view {
        bool flashOn;
        for (uint256 i; i < n; ++i) {
            if (_eq(buf[i].id, FLASH_LENDING) && buf[i].expected == State.On) flashOn = true;
        }
        if (!flashOn) return;
        for (uint256 i; i < n; ++i) {
            if (buf[i].expected != State.On || _eq(buf[i].id, FLASH_LENDING)) continue;
            string memory key = string.concat(".rows[", CHEATS.toString(i), "].flashReach");
            require(
                CHEATS.keyExistsJson(json, key) && bytes(CHEATS.parseJsonString(json, key)).length != 0,
                string.concat(
                    "LaunchList: the row ", buf[i].id, " is on beside flash lending with no flash-reach review (flashReach)"
                )
            );
        }
    }

    /// @dev The row's value for the chain: its own entry, else its class's,
    ///      else unanswered.
    function _value(string memory json, string memory at, uint256 chainId, bool production)
        private
        view
        returns (State)
    {
        string memory chainKey = string.concat(at, ".launch.chains.", CHEATS.toString(chainId));
        if (CHEATS.keyExistsJson(json, chainKey)) return parseState(CHEATS.parseJsonString(json, chainKey));
        string memory classKey = string.concat(at, ".launch.", production ? "mainnet" : "testnet");
        if (CHEATS.keyExistsJson(json, classKey)) return parseState(CHEATS.parseJsonString(json, classKey));
        return State.Unanswered;
    }

    /// @notice A value as the file spells it. Anything else reverts.
    function parseState(string memory s) internal pure returns (State) {
        if (_eq(s, "on")) return State.On;
        if (_eq(s, "off")) return State.Off;
        if (_eq(s, "not-installed")) return State.NotInstalled;
        revert(string.concat("LaunchList: '", s, "' is not a launch list value (on, off, not-installed)"));
    }

    /// @notice A state as the file and every report spell it.
    function name(State s) internal pure returns (string memory) {
        if (s == State.On) return "on";
        if (s == State.Off) return "off";
        if (s == State.NotInstalled) return "not-installed";
        return "unanswered";
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
