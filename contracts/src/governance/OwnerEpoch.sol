// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {LibChangeLapse} from "../libraries/LibChangeLapse.sol";

/**
 * @title  OwnerEpoch
 * @author Vaipakam Developer Team
 * @notice The one rule for a waiting change when the owner changes: it is
 *         void. A change that waits before it applies is the decision of the
 *         owner that asked for it, so a new owner (the Timelock at the
 *         handover) starts with nothing of the old one's still to come, and
 *         asks again for what it wants.
 *
 * @dev    {ownerEpoch} is 1 after construction and goes up by one each time
 *         ownership has MOVED: at the acceptance of the two-step transfer,
 *         never at the offer. A contract that holds waiting changes
 *         - calls {_openWait} when one is asked for and stores the epoch it
 *           returns in the row;
 *         - reads a row from an earlier epoch, and one that lapsed
 *           ({LibChangeLapse}), as none ({_waits}), so it blocks no new
 *           request;
 *         - refuses to apply one ({_requireThisOwner},
 *           {LibChangeLapse.requireOpen});
 *         - calls {_closeWait} when one of this epoch ({_counts}) is applied,
 *           cancelled or replaced, a lapsed one included.
 *         The rows are not walked or cleared, so the acceptance costs the
 *         same whatever waits, and an owner that comes back does not revive
 *         what it asked for before.
 *
 *         {waitingChanges} says how many wait, the same read on every such
 *         contract, so the handover can refuse to start while one does
 *         instead of voiding it unseen. Which ones is in the contract's own
 *         events and reads.
 *
 *         `VaipakamFeedRegistry` holds the same rule per ACCOUNT, because
 *         there others than the owner may ask too: a proposal ends when its
 *         own maker loses its power, by ownership moving or by removal.
 */
abstract contract OwnerEpoch is Ownable2Step {
    /// @notice How many owners this contract has had, the first included. A
    ///         waiting change counts only in the epoch it was asked in.
    uint64 public ownerEpoch;

    /// @notice How many changes the owner in force has waiting. One whose time
    ///         has come but that nobody applied still counts, and so does one
    ///         that lapsed: it is counted out when it is cancelled or replaced. So a caller that
    ///         refuses while this is not zero (the handover) must ask for each
    ///         one to be applied OR cancelled; cancelling also ends a lapsed
    ///         one.
    uint64 public waitingChanges;

    /// @notice Ownership moved, so owner number `epoch`'s term ended and the
    ///         `voided` changes it still had waiting are void. A void change
    ///         gets no event of its own.
    event OwnerTermEnded(uint64 indexed epoch, address indexed owner, uint64 voided);

    /// @notice The change was asked for by an earlier owner, so it is void.
    error ChangeFromEarlierOwner(uint64 askedIn, uint64 current);

    /// @inheritdoc Ownable2Step
    function _transferOwnership(address newOwner) internal virtual override {
        address previous = owner();
        if (newOwner != previous) {
            if (previous != address(0)) emit OwnerTermEnded(ownerEpoch, previous, waitingChanges);
            ++ownerEpoch;
            waitingChanges = 0;
        }
        super._transferOwnership(newOwner);
    }

    /// @dev Count a change that starts to wait. Returns the epoch to store in
    ///      its row.
    function _openWait() internal returns (uint64) {
        ++waitingChanges;
        return ownerEpoch;
    }

    /// @dev Count one of this epoch's changes as applied, cancelled or
    ///      replaced. Never called for a row of an earlier epoch, which was
    ///      counted out with its owner.
    function _closeWait() internal {
        --waitingChanges;
    }

    /// @dev Whether a row stored in `epoch` was asked for by the owner in force.
    function _ofThisOwner(uint64 epoch) internal view returns (bool) {
        return epoch == ownerEpoch;
    }

    /// @dev Whether a row ready at `readyAt`, stored in `epoch`, is still in
    ///      {waitingChanges}: asked for by the owner in force and neither
    ///      applied, cancelled nor replaced. A lapsed one is.
    function _counts(uint64 readyAt, uint64 epoch) internal view returns (bool) {
        return readyAt != 0 && _ofThisOwner(epoch);
    }

    /// @dev Whether that row can still be applied, now or later. One that
    ///      can't reads as none and blocks no new request.
    function _waits(uint64 readyAt, uint64 epoch) internal view returns (bool) {
        return _ofThisOwner(epoch) && LibChangeLapse.waiting(readyAt);
    }

    /// @dev Refuse a row an earlier owner asked for.
    function _requireThisOwner(uint64 epoch) internal view {
        if (epoch != ownerEpoch) revert ChangeFromEarlierOwner(epoch, ownerEpoch);
    }
}
