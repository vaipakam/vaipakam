// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/// @title  LibTestGrace
/// @notice Sets a test Diamond's grace schedule to either end of its bounds.
library LibTestGrace {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice The usual term bounds with every grace at its shortest, or at
    ///         its longest.
    function rows(address diamond, bool longest) internal view returns (LibVaipakam.GraceBucket[] memory b) {
        (,, uint256[] memory minGrace, uint256[] memory maxGrace) = ConfigFacet(diamond).getGraceSlotBounds();
        uint16[6] memory maxDays = [7, 30, 90, 180, 365, 0];
        b = new LibVaipakam.GraceBucket[](6);
        for (uint256 i; i < 6; ++i) {
            b[i] = LibVaipakam.GraceBucket({
                maxDurationDays: maxDays[i],
                graceSeconds: longest ? maxGrace[i] : minGrace[i]
            });
        }
    }

    /// @notice Put {rows} in force, as `admin`.
    function set(address diamond, address admin, bool longest) internal {
        LibVaipakam.GraceBucket[] memory b = rows(diamond, longest);
        vm.prank(admin);
        ConfigFacet(diamond).setGraceBuckets(b);
    }

    /// @notice Put the schedule in the code in force again, as `admin`.
    function clear(address diamond, address admin) internal {
        vm.prank(admin);
        ConfigFacet(diamond).clearGraceBuckets();
    }
}
