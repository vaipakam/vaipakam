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
