// src/libraries/LibGraceSchedule.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibGraceSchedule
 * @notice The grace schedules: how long after a due date a borrower may still
 *         repay, by the length of the term.
 * @dev    A schedule has a NUMBER and is never rewritten. Number 0 is the
 *         schedule in this code; every schedule the settings role stores takes
 *         the next number. A loan records the number in force when it opens
 *         (`Loan.graceSchedule`), and every date of that loan is looked up in
 *         that schedule for its whole life. So a change of the schedule
 *         reaches only loans opened after it.
 *
 *         {period} always takes the number, so no caller can leave open which
 *         schedule it means. A step on an open loan passes the loan's own
 *         number, never {current}; `check-grace-schedule.mjs` lists
 *         the few places that may ask for the one in force now.
 */
library LibGraceSchedule {
    /// @notice No schedule with this number was ever set.
    error UnknownGraceSchedule(uint32 number);

    /// @notice The grace after a term of `durationDays` whole days, in
    ///         seconds, by schedule `number`.
    /// @dev    The first row whose `maxDurationDays` is above the term gives
    ///         the grace; the last row (`maxDurationDays == 0`) covers every
    ///         longer term. The setter admits no schedule without that row, so
    ///         the walk ends without one only for a number never set.
    function period(uint256 durationDays, uint32 number) internal view returns (uint256) {
        if (number == 0) {
            if (durationDays < 7) return 1 hours;
            if (durationDays < 30) return 1 days;
            if (durationDays < 90) return 3 days;
            if (durationDays < 180) return 1 weeks;
            if (durationDays < 365) return 2 weeks;
            return 30 days;
        }
        LibVaipakam.GraceBucket[] storage rows_ = LibVaipakam.storageSlot().graceSchedules[number];
        uint256 n = rows_.length;
        for (uint256 i; i < n; ++i) {
            uint256 maxDays = rows_[i].maxDurationDays;
            if (maxDays == 0 || durationDays < maxDays) return rows_[i].graceSeconds;
        }
        revert UnknownGraceSchedule(number);
    }

    /// @notice The number of the schedule a loan opened now records.
    function current() internal view returns (uint32) {
        return LibVaipakam.storageSlot().graceScheduleCurrent;
    }

    /// @notice The rows of schedule `number`; those of the code for 0.
    function rows(uint32 number) internal view returns (LibVaipakam.GraceBucket[] memory r) {
        if (number != 0) {
            r = LibVaipakam.storageSlot().graceSchedules[number];
            if (r.length == 0) revert UnknownGraceSchedule(number);
            return r;
        }
        uint16[6] memory maxDays = [7, 30, 90, 180, 365, 0];
        r = new LibVaipakam.GraceBucket[](6);
        for (uint256 i; i < 6; ++i) {
            // A row covers the terms below its bound, so a term one day short
            // of it (any long one for the last row) reads that row's grace.
            uint256 term = maxDays[i] == 0 ? type(uint16).max : maxDays[i] - 1;
            r[i] = LibVaipakam.GraceBucket({maxDurationDays: maxDays[i], graceSeconds: period(term, 0)});
        }
    }

    /// @notice Store `newRows` under the next number and put it in force. The
    ///         caller has checked the rows ({ConfigFacet.setGraceBuckets}).
    /// @dev    Counts on from the highest number ever used, so a schedule set
    ///         after a return to number 0 never takes a used number.
    function set(LibVaipakam.GraceBucket[] calldata newRows) internal returns (uint32 number) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        number = ++s.graceScheduleHighest;
        LibVaipakam.GraceBucket[] storage dst = s.graceSchedules[number];
        for (uint256 i; i < newRows.length; ++i) {
            dst.push(newRows[i]);
        }
        s.graceScheduleCurrent = number;
    }

    /// @notice Put the schedule in the code, number 0, in force again.
    function reset() internal {
        LibVaipakam.storageSlot().graceScheduleCurrent = 0;
    }
}
