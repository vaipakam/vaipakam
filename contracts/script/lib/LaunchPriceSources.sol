// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {PriceGuardState} from "../../src/oracle/PriceGuardState.sol";

/**
 * @title LaunchPriceSources
 * @notice The daily launch check's rule for the price guard's secondary
 *         sources (#3937, threat PRC-T05): a source the guard is set to ask
 *         must actually take part for every asset it prices. A source that
 *         is set but whose read fails, or that has no reading, is weaker than
 *         configured with nothing on-chain saying so; this rule makes it a
 *         difference.
 * @dev The readings come from `PriceGuard.secondaryReadings(asset)` (#4003),
 *      which reports each source's read as the quorum would see it. This
 *      library only judges them, so the judgement is unit-testable without a
 *      chain. How a source takes part:
 *        - not set (no source contract): not asked, nothing to judge;
 *        - Removed: not asked, by a delayed governance step, nothing to judge;
 *        - Counted: must Agree. Disagree, ReadFailed, NoReading and Unset
 *          (the asset has no pair name, so no source is asked) all differ;
 *        - Muted: its agreement no longer counts, by a governance step that
 *          emitted an event, so a muted source that cannot read is not a
 *          difference. Its disagreement still refuses a price, so a muted
 *          Disagree differs.
 */
library LaunchPriceSources {
    /// @notice Why one source differs for one asset, or None.
    enum Finding {
        None,
        Disagrees,
        ReadFails,
        NoReading,
        NotAsked
    }

    /// @notice The finding for one source's reading under its state.
    /// @param isSet Whether the guard names a contract for the source.
    function judge(bool isSet, PriceGuardState.SecondaryState state, PriceGuardState.SecondaryReading reading)
        internal
        pure
        returns (Finding)
    {
        if (!isSet || state == PriceGuardState.SecondaryState.Removed) return Finding.None;
        if (reading == PriceGuardState.SecondaryReading.Disagree) return Finding.Disagrees;
        if (state == PriceGuardState.SecondaryState.Muted) return Finding.None;
        if (reading == PriceGuardState.SecondaryReading.Agree) return Finding.None;
        if (reading == PriceGuardState.SecondaryReading.ReadFailed) return Finding.ReadFails;
        if (reading == PriceGuardState.SecondaryReading.NoReading) return Finding.NoReading;
        // Unset (no pair name) or Removed reported for a source the guard
        // still counts: the source was not asked for this asset.
        return Finding.NotAsked;
    }

    /// @notice The finding's words for the operator's detail line.
    function describe(Finding f) internal pure returns (string memory) {
        if (f == Finding.Disagrees) return "disagrees with the primary price";
        if (f == Finding.ReadFails) return "its read fails";
        if (f == Finding.NoReading) return "has no reading";
        if (f == Finding.NotAsked) return "is not asked (the asset has no pair name)";
        return "takes part";
    }
}
