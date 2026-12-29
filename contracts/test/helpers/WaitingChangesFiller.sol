// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {LibBorrowing} from "../../src/libraries/LibBorrowing.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/// @title WaitingChangesFiller
/// @notice Test facet: gives one account the most waiting gathers, exit
///         changes and renewal raises its bounds allow, written as the
///         platform's own steps write them, so a lock's cancellation of all
///         of them can be measured without opening the borrowings one by one.
contract WaitingChangesFiller {
    using EnumerableSet for EnumerableSet.UintSet;

    /// @dev Ids far above any a test creates.
    uint256 internal constant BASE = 1_000_000;

    /// @notice Fill `owner`'s waiting changes up to the bound.
    function fillWaitingChanges(address owner) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        for (uint256 i = 1; i <= LibBorrowing.MAX_PENDING_PER_OWNER; ++i) {
            uint256 id = BASE + i;
            uint64 at = uint64(block.timestamp + 1 days);
            LibVaipakam.Borrowing storage br = s.borrowings[id];
            br.owner = owner;
            br.settingsVersion = 1;
            _fill(br.exitPending, br.extendCapsPending, at);
            br.exitPendingAt = at;
            br.extendCapsPendingAt = at;
            s.pendingExitChangesOf[owner].add(id);
            LibVaipakam.BorrowingEntry storage e = s.borrowingEntry[id];
            e.pendingTo = id;
            e.pendingAt = at;
            e.pendingTransferCount = 1;
            s.pendingGathersOf[owner].add(id);
        }
    }

    /// @notice How many of each `owner` has waiting.
    function waitingChanges(address owner) external view returns (uint256 gathers, uint256 exits) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.pendingGathersOf[owner].length(), s.pendingExitChangesOf[owner].length());
    }

    /// @dev Every slot of both pending records is non-zero.
    function _fill(
        LibVaipakam.ExitSettings storage x,
        LibVaipakam.BorrowerExtendLimits storage e,
        uint64 at
    ) private {
        x.form = 1;
        x.actInFastMarket = true;
        x.toleranceBps = 100;
        x.levelHf = 1;
        x.targetHf = 1;
        e.enabled = true;
        e.maxRateBps = 1_000;
        e.maxNewExpiry = at;
        e.maxExtensionFee = 1;
        e.setter = address(this);
    }
}
