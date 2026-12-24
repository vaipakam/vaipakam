// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";

/**
 * @title LaunchSettings
 * @notice The governed settings the launch check compares (#3937), read
 *         from `script/launch/launch-settings.json`.
 * @dev    One expected value per class: `mainnet` for a production chain,
 *         `testnet` otherwise. A setting with no answer for the class reverts
 *         here, so the check reads it as unknown, never as a pass.
 */
library LaunchSettings {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    string internal constant PATH = "script/launch/launch-settings.json";
    string internal constant FLASH_FEE_BOUNDS = "flash-fee-bounds";
    string internal constant FLASH_PLATFORM_FEE = "flash-platform-fee";
    string internal constant GRACE_SCHEDULE = "grace-schedule";
    string internal constant BASKET_LOWEST_TIER = "basket-lowest-tier";
    /// @dev The grace schedule's fixed row count (`GRACE_BUCKETS_FIXED_COUNT`).
    uint256 internal constant GRACE_ROWS = 6;
    uint256 internal constant MAX_SETTINGS = 64;

    /// @notice The committed settings file.
    function load() internal view returns (string memory json) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        json = CHEATS.readFile(string.concat(CHEATS.projectRoot(), "/", PATH));
    }

    /// @notice The expected flash fee bounds for the class, and the ceiling.
    function flashFeeBounds(string memory json, bool production)
        internal
        view
        returns (uint16 minBps, uint16 maxBps, uint16 ceilingBps)
    {
        string memory at = _find(json, FLASH_FEE_BOUNDS);
        string memory cls = _class(json, FLASH_FEE_BOUNDS, production);
        minBps = _u16(CHEATS.parseJsonUint(json, string.concat(cls, ".minBps")));
        maxBps = _u16(CHEATS.parseJsonUint(json, string.concat(cls, ".maxBps")));
        ceilingBps = _u16(CHEATS.parseJsonUint(json, string.concat(at, ".ceilingBps")));
        require(minBps <= maxBps && maxBps <= ceilingBps, "LaunchSettings: flash-fee-bounds is not min <= max <= ceiling");
    }

    /// @notice The expected platform part of the flash fee for the class.
    function flashPlatformFee(string memory json, bool production) internal view returns (uint16 bps) {
        string memory cls = _class(json, FLASH_PLATFORM_FEE, production);
        bps = _u16(CHEATS.parseJsonUint(json, string.concat(cls, ".bps")));
    }

    /// @notice The expected grace schedule for the class (#4423): the six
    ///         rows `setGraceBuckets` takes, as the loan length bound in days
    ///         (0 on the last row, every longer loan) and the grace in seconds.
    function graceSchedule(string memory json, bool production)
        internal
        view
        returns (uint256[] memory maxDays, uint256[] memory graceSeconds)
    {
        string memory cls = _class(json, GRACE_SCHEDULE, production);
        maxDays = CHEATS.parseJsonUintArray(json, string.concat(cls, ".maxDurationDays"));
        graceSeconds = CHEATS.parseJsonUintArray(json, string.concat(cls, ".graceSeconds"));
        require(
            maxDays.length == GRACE_ROWS && graceSeconds.length == GRACE_ROWS,
            "LaunchSettings: grace-schedule does not have six rows"
        );
        require(maxDays[GRACE_ROWS - 1] == 0, "LaunchSettings: grace-schedule's last row is not the catch-all");
        for (uint256 i = 1; i < GRACE_ROWS - 1; ++i) {
            require(maxDays[i] > maxDays[i - 1], "LaunchSettings: grace-schedule's lengths do not rise");
        }
    }

    /// @notice The expected lowest liquidity tier allowed in a basket for the
    ///         class (#4829, PRM-133): 1 (thinnest) to 3 (deepest).
    function basketLowestTier(string memory json, bool production) internal view returns (uint8 tier) {
        string memory cls = _class(json, BASKET_LOWEST_TIER, production);
        uint256 v = CHEATS.parseJsonUint(json, string.concat(cls, ".tier"));
        require(v >= 1 && v <= 3, "LaunchSettings: basket-lowest-tier is not a tier from 1 to 3");
        tier = uint8(v);
    }

    /// @dev The JSON path of setting `id`'s expected value for the class.
    function _class(string memory json, string memory id, bool production) private view returns (string memory cls) {
        cls = string.concat(_find(json, id), ".expected.", production ? "mainnet" : "testnet");
        require(
            CHEATS.keyExistsJson(json, cls),
            string.concat("LaunchSettings: ", id, " has no expected value for this class")
        );
    }

    /// @dev The JSON path of setting `id`; reverts when it is missing or
    ///      listed twice.
    function _find(string memory json, string memory id) private view returns (string memory found) {
        require(CHEATS.parseJsonUint(json, ".schema") == 1, "LaunchSettings: the settings file's schema is not 1");
        for (uint256 i; i < MAX_SETTINGS; ++i) {
            string memory at = string.concat(".settings[", CHEATS.toString(i), "]");
            if (!CHEATS.keyExistsJson(json, at)) break;
            if (keccak256(bytes(CHEATS.parseJsonString(json, string.concat(at, ".id")))) != keccak256(bytes(id))) {
                continue;
            }
            require(bytes(found).length == 0, string.concat("LaunchSettings: ", id, " is listed twice"));
            found = at;
        }
        require(bytes(found).length != 0, string.concat("LaunchSettings: no setting ", id));
    }

    function _u16(uint256 v) private pure returns (uint16) {
        require(v <= type(uint16).max, "LaunchSettings: a basis point value does not fit");
        return uint16(v);
    }
}
