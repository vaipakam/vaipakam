// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LaunchPriceSources} from "../../script/lib/LaunchPriceSources.sol";
import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";

/// @title LaunchPriceSourcesTest
/// @notice The daily launch check's secondary-source rule (#3937): every
///         state and reading the price guard can report, judged once.
contract LaunchPriceSourcesTest is Test {
    PriceGuardState.SecondaryState constant COUNTED = PriceGuardState.SecondaryState.Counted;
    PriceGuardState.SecondaryState constant MUTED = PriceGuardState.SecondaryState.Muted;
    PriceGuardState.SecondaryState constant REMOVED = PriceGuardState.SecondaryState.Removed;

    function _r(uint8 i) internal pure returns (PriceGuardState.SecondaryReading) {
        return PriceGuardState.SecondaryReading(i);
    }

    /// @notice A source that is not set, or removed, is never judged.
    function test_NotSetOrRemoved_NeverDiffers() public pure {
        for (uint8 i; i < 6; ++i) {
            assertEq(uint8(LaunchPriceSources.judge(false, COUNTED, _r(i))), 0, "not set");
            assertEq(uint8(LaunchPriceSources.judge(true, REMOVED, _r(i))), 0, "removed");
        }
    }

    /// @notice A counted source must agree; every other reading differs.
    function test_Counted_OnlyAgreeTakesPart() public pure {
        assertEq(
            uint8(LaunchPriceSources.judge(true, COUNTED, PriceGuardState.SecondaryReading.Agree)),
            uint8(LaunchPriceSources.Finding.None)
        );
        assertEq(
            uint8(LaunchPriceSources.judge(true, COUNTED, PriceGuardState.SecondaryReading.Disagree)),
            uint8(LaunchPriceSources.Finding.Disagrees)
        );
        assertEq(
            uint8(LaunchPriceSources.judge(true, COUNTED, PriceGuardState.SecondaryReading.ReadFailed)),
            uint8(LaunchPriceSources.Finding.ReadFails)
        );
        assertEq(
            uint8(LaunchPriceSources.judge(true, COUNTED, PriceGuardState.SecondaryReading.NoReading)),
            uint8(LaunchPriceSources.Finding.NoReading)
        );
        assertEq(
            uint8(LaunchPriceSources.judge(true, COUNTED, PriceGuardState.SecondaryReading.Unset)),
            uint8(LaunchPriceSources.Finding.NotAsked)
        );
        assertEq(
            uint8(LaunchPriceSources.judge(true, COUNTED, PriceGuardState.SecondaryReading.Removed)),
            uint8(LaunchPriceSources.Finding.NotAsked)
        );
    }

    /// @notice A muted source's silence is governed and visible; its
    ///         disagreement still refuses a price, so it still differs.
    function test_Muted_OnlyDisagreementDiffers() public pure {
        for (uint8 i; i < 6; ++i) {
            LaunchPriceSources.Finding f = LaunchPriceSources.judge(true, MUTED, _r(i));
            if (_r(i) == PriceGuardState.SecondaryReading.Disagree) {
                assertEq(uint8(f), uint8(LaunchPriceSources.Finding.Disagrees));
            } else {
                assertEq(uint8(f), uint8(LaunchPriceSources.Finding.None));
            }
        }
    }

    /// @notice Every finding has words for the operator's detail line.
    function test_EveryFindingIsDescribed() public pure {
        for (uint8 i = 1; i < 5; ++i) {
            assertTrue(bytes(LaunchPriceSources.describe(LaunchPriceSources.Finding(i))).length > 0);
        }
    }
}
