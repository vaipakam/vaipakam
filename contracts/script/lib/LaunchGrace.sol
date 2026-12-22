// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";

/// @dev The Diamond reads {LaunchGrace} makes (ConfigFacet).
interface ILaunchGraceDiamond {
    struct GraceBucket {
        uint256 maxDurationDays;
        uint256 graceSeconds;
    }

    function getGraceBuckets() external view returns (GraceBucket[] memory);
    function getEffectiveGraceSeconds(uint256 durationDays) external view returns (uint256);
}

/**
 * @title LaunchGrace
 * @notice The launch check's grace schedule comparison (#4423): the six rows
 *         the Diamond holds against the rows the launch settings expect, and
 *         the grace a 1-day, 6-day and 7-day loan actually gets, read back
 *         through `getEffectiveGraceSeconds`. A network still on the compiled
 *         defaults (1 hour under 7 days) differs.
 * @dev    Read-only. An unreadable or malformed answer is unknown, never a
 *         pass. The expected grace for each probed length is found from the
 *         expected rows by the contract's own rule: the first row whose bound
 *         is above the length, else the catch-all.
 */
library LaunchGrace {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    enum Outcome {
        Unknown,
        Holds,
        Differs
    }

    /// @notice Compares the Diamond's grace schedule with the expected rows.
    function check(address diamond, uint256[] memory maxDays, uint256[] memory graceSeconds)
        internal
        view
        returns (Outcome, string memory)
    {
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeCall(ILaunchGraceDiamond.getGraceBuckets, ()));
        if (!ok || ret.length < 64) return (Outcome.Unknown, "the grace rows are unreadable");
        ILaunchGraceDiamond.GraceBucket[] memory rows = abi.decode(ret, (ILaunchGraceDiamond.GraceBucket[]));

        uint256 rowsDiffer;
        if (rows.length != maxDays.length) {
            rowsDiffer = maxDays.length;
        } else {
            for (uint256 i; i < rows.length; ++i) {
                if (rows[i].maxDurationDays != maxDays[i] || rows[i].graceSeconds != graceSeconds[i]) ++rowsDiffer;
            }
        }

        uint256[3] memory probe = [uint256(1), 6, 7];
        string memory seen = "grace";
        bool readsDiffer;
        for (uint256 i; i < probe.length; ++i) {
            (bool okRead, bytes memory r) =
                diamond.staticcall(abi.encodeCall(ILaunchGraceDiamond.getEffectiveGraceSeconds, (probe[i])));
            if (!okRead || r.length != 32) return (Outcome.Unknown, "the effective grace is unreadable");
            uint256 got = abi.decode(r, (uint256));
            if (got != expectedFor(maxDays, graceSeconds, probe[i])) readsDiffer = true;
            seen = string.concat(seen, i == 0 ? " " : ", ", CHEATS.toString(probe[i]), "d ", CHEATS.toString(got), "s");
        }
        seen =
            string.concat(seen, "; ", CHEATS.toString(rows.length), " rows, ", CHEATS.toString(rowsDiffer), " differ");
        if (rowsDiffer != 0 || readsDiffer) return (Outcome.Differs, seen);
        return (Outcome.Holds, seen);
    }

    /// @notice The grace the expected rows give a loan of `durationDays`.
    function expectedFor(uint256[] memory maxDays, uint256[] memory graceSeconds, uint256 durationDays)
        internal
        pure
        returns (uint256)
    {
        for (uint256 i; i < maxDays.length; ++i) {
            if (maxDays[i] == 0 || durationDays < maxDays[i]) return graceSeconds[i];
        }
        return graceSeconds[graceSeconds.length - 1];
    }
}
