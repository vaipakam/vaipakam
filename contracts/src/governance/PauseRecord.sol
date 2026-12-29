// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IPauseRecord, IPauseSource} from "../interfaces/IPauseRecord.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/**
 * @title  PauseRecord
 * @author Vaipakam Developer Team
 * @notice A witness of the platform's manual pauses that keeps its own time.
 *         A vault asks it how long a pause has lasted before it lets a
 *         withdrawal through as an escape (VLT-091, VLT-730): the platform
 *         can say that it is paused, but no answer of the platform's can date
 *         a pause back, because every time here is this contract's own block
 *         time. A pause is known by its number as well as its time, so a new
 *         one never takes the place of one that ended.
 *
 *         It has no owner, no key and no upgrade, and the platform it reads is
 *         fixed when it is created. {note} is open to anyone; the platform
 *         calls it in the transaction that pauses or unpauses, and a pause
 *         noted late only opens the vaults' escape later, never earlier.
 * @dev    It is a witness, not a second source: the deadlines of loans keep
 *         reading the platform's own pause log. An automatic pause window is
 *         not in it, because `escapeOpensAt` is zero during one.
 */
contract PauseRecord is IPauseRecord {
    using SafeCast for uint256;

    /// @inheritdoc IPauseRecord
    address public immutable PLATFORM;

    /// @dev One slot: the pause seen (when its escape opens, and its number),
    ///      when it was first seen, and the length of the pauses that ended.
    uint64 private _seen;
    uint64 private _number;
    uint64 private _since;
    uint64 private _total;

    /// @notice A platform address without code can answer nothing.
    error PauseRecordPlatformInvalid(address platform);

    /// @notice A manual pause was seen for the first time. `opensAt` is the
    ///         platform's `escapeOpensAt`, `number` the pause's own, `since`
    ///         this contract's time.
    event PauseNoted(uint64 indexed number, uint64 opensAt, uint64 since);
    /// @notice The recorded pause is over, seen at `endedAt`. `total` is the
    ///         length of all the pauses that ended, this one included.
    event PauseEndNoted(uint64 indexed number, uint64 opensAt, uint64 since, uint64 endedAt, uint64 total);

    /// @param platform The platform's address, for good.
    constructor(address platform) {
        if (platform.code.length == 0) revert PauseRecordPlatformInvalid(platform);
        PLATFORM = platform;
    }

    /// @inheritdoc IPauseRecord
    /// @dev Reverts, and changes nothing, when the platform doesn't answer: a
    ///      failed, short or unfinished answer is never read as "no pause".
    function note() external {
        (uint64 live, uint64 number) = _live();
        uint64 seen = _seen;
        if (live == seen && number == _number) return;
        uint64 now_ = block.timestamp.toUint64();
        if (seen != 0) {
            uint64 since = _since;
            uint64 total = _total + (now_ - since);
            _total = total;
            emit PauseEndNoted(_number, seen, since, now_, total);
        }
        _seen = live;
        _number = number;
        _since = live == 0 ? 0 : now_;
        if (live != 0) emit PauseNoted(number, live, now_);
    }

    /// @inheritdoc IPauseRecord
    function recorded() external view returns (uint64 opensAt, uint64 number, uint64 since, uint64 total) {
        return (_seen, _number, _since, _total);
    }

    /// @inheritdoc IPauseRecord
    /// @dev Reverts when the platform doesn't answer: a reader that must not
    ///      be stopped by that treats the revert as "no pause on record".
    function pausedFor() external view returns (uint256) {
        uint64 seen = _seen;
        if (seen == 0) return 0;
        (uint64 live, uint64 number) = _live();
        if (live != seen || number != _number) return 0;
        return block.timestamp - _since;
    }

    /// @inheritdoc IPauseRecord
    function pausedTotal() external view returns (uint256) {
        return uint256(_total) + (_seen == 0 ? 0 : block.timestamp - _since);
    }

    /// @dev The platform's pause in force; no pause has no number.
    function _live() private view returns (uint64 opensAt, uint64 number) {
        uint256 at;
        (at, number) = IPauseSource(PLATFORM).escapePause();
        opensAt = at.toUint64();
        if (opensAt == 0) number = 0;
    }
}
