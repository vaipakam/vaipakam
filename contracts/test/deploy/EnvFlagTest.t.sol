// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {EnvFlag} from "../../script/lib/EnvFlag.sol";

/// @title  EnvFlagTest
/// @notice The deploy scripts' one on/off rule: only the literal `1` is on.
///         Everything else, a typo or a stale `true` included, is off and
///         never stops a deploy.
contract EnvFlagTest is Test {
    string private constant NAME = "ENV_FLAG_TEST_ONLY";

    /// @dev One test, in sequence: `vm.setEnv` changes the whole process and
    ///      forge runs test functions side by side, so split cases would race.
    ///      Each off case starts from on, so a write that never landed fails.
    function test_onlyTheLiteralOneIsOn() public {
        vm.setEnv(NAME, "");
        assertFalse(EnvFlag.isOn(NAME), "empty is off");

        string[6] memory off = ["0", "2", "true", "yes", "01", " 1"];
        for (uint256 i = 0; i < off.length; i++) {
            vm.setEnv(NAME, "1");
            assertTrue(EnvFlag.isOn(NAME), "1 is on");
            vm.setEnv(NAME, off[i]);
            assertFalse(EnvFlag.isOn(NAME), off[i]);
        }
    }
}
