// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PauseRecord} from "../src/governance/PauseRecord.sol";

/// @dev A platform whose pause the test sets. {set} starts another pause (or
///      none); {setPause} names its number too. `spoken` is the one caller it
///      tells the truth, when set.
contract PauseSourceMock {
    uint256 internal opensAt;
    uint64 internal number;
    address internal spoken;

    function set(uint256 v) external {
        opensAt = v;
        if (v != 0) ++number;
    }

    function setPause(uint256 v, uint64 n) external {
        opensAt = v;
        number = n;
    }

    function speakOnlyTo(address who) external {
        spoken = who;
    }

    function escapePause() external view returns (uint256, uint64) {
        if (spoken != address(0) && msg.sender != spoken) return (0, 0);
        return (opensAt, opensAt == 0 ? 0 : number);
    }
}

/// @dev Answers one word where two are due.
contract ShortSourceMock {
    function escapePause() external pure returns (uint256) {
        return 1;
    }
}

/// @notice The record of the platform's manual pauses (#4230): it keeps its
///         own time, so no answer of the platform's dates a pause back.
contract PauseRecordTest is Test {
    PauseSourceMock internal platform;
    PauseRecord internal rec;
    uint256 internal t0 = 1_800_000_000;

    function setUp() public {
        vm.warp(t0);
        platform = new PauseSourceMock();
        rec = new PauseRecord(address(platform));
    }

    function _expect(uint256 seen, uint256 since, uint256 total) internal view {
        (uint64 s,, uint64 at, uint64 sum) = rec.recorded();
        assertEq(s, seen, "seen");
        assertEq(at, since, "since");
        assertEq(sum, total, "total");
    }

    function test_nothingRecordedWhileLive() public {
        rec.note();
        _expect(0, 0, 0);
        assertEq(rec.pausedFor(), 0);
    }

    function test_aPauseIsTimedByTheRecord() public {
        platform.set(t0 + 7 days);
        rec.note();
        _expect(t0 + 7 days, t0, 0);
        vm.warp(t0 + 3 days);
        vm.prank(address(0xBEEF));
        rec.note();
        _expect(t0 + 7 days, t0, 0);
        assertEq(rec.pausedFor(), 3 days);
        assertEq(rec.pausedTotal(), 3 days);
        platform.set(0);
        assertEq(rec.pausedFor(), 0, "the platform no longer says so");
        assertEq(rec.pausedTotal(), 3 days, "the total doesn't step back before the end is noted");
        rec.note();
        _expect(0, 0, 3 days);
        assertEq(rec.pausedTotal(), 3 days);
    }

    /// @notice A platform that claims a pause which began long ago gets the
    ///         time it is first seen.
    function test_aPauseIsNeverDatedBack() public {
        platform.set(1);
        assertEq(rec.pausedFor(), 0, "not on record");
        rec.note();
        assertEq(rec.pausedFor(), 0);
        vm.warp(t0 + 1 hours);
        assertEq(rec.pausedFor(), 1 hours);
    }

    /// @notice A pause noted late counts from the note.
    function test_aLateNoteOnlyOpensLater() public {
        platform.set(t0 + 7 days);
        vm.warp(t0 + 1 days);
        rec.note();
        vm.warp(t0 + 7 days);
        assertEq(rec.pausedFor(), 6 days);
    }

    /// @notice An unpause nobody noted: the next pause starts its own time.
    function test_aMissedUnpauseHelpsNoLaterPause() public {
        platform.set(t0 + 7 days);
        rec.note();
        platform.set(0);
        vm.warp(t0 + 20 days);
        assertEq(rec.pausedFor(), 0);
        platform.set(t0 + 27 days);
        assertEq(rec.pausedFor(), 0, "another pause than the one on record");
        rec.note();
        _expect(t0 + 27 days, t0 + 20 days, 20 days);
        assertEq(rec.pausedFor(), 0);
    }

    /// @notice Two pauses that open the escape at the same second are two: the
    ///         second starts its own time although the first's end was missed.
    function test_twoPausesWithOneOpeningTimeAreTwo() public {
        platform.setPause(t0 + 10 days, 4);
        rec.note();
        vm.warp(t0 + 3 days);
        platform.setPause(t0 + 10 days, 5);
        assertEq(rec.pausedFor(), 0, "not the one on record");
        rec.note();
        _expect(t0 + 10 days, t0 + 3 days, 3 days);
        (, uint64 number,,) = rec.recorded();
        assertEq(number, 5);
    }

    /// @notice A total read in the middle of a pause includes it, so what is
    ///         added later is only the time after the read.
    function test_theTotalIncludesTheRunningPause() public {
        platform.set(t0 + 7 days);
        rec.note();
        vm.warp(t0 + 2 days);
        uint256 asked = rec.pausedTotal();
        vm.warp(t0 + 5 days);
        platform.set(0);
        rec.note();
        vm.warp(t0 + 9 days);
        assertEq(rec.pausedTotal() - asked, 3 days);
    }

    /// @notice A platform that answers only the record: it is the record's
    ///         own time that counts, and everybody reads the record.
    function test_anAnswerForTheRecordAloneIsOnRecord() public {
        platform.set(t0 + 7 days);
        platform.speakOnlyTo(address(rec));
        rec.note();
        vm.warp(t0 + 1 days);
        assertEq(rec.pausedFor(), 1 days);
        (uint64 s,,,) = rec.recorded();
        assertEq(s, t0 + 7 days, "readable by all");
    }

    /// @notice Too little gas for the platform's answer changes nothing.
    function test_aNoteWithTooLittleGasNotesNothing() public {
        platform.set(t0 + 7 days);
        rec.note();
        platform.set(0);
        for (uint256 g = 1_000; g < 60_000; g += 500) {
            (bool ok,) = address(rec).call{gas: g}(abi.encodeCall(PauseRecord.note, ()));
            (uint64 s,, uint64 since, uint64 total) = rec.recorded();
            if (ok) {
                assertEq(s, 0, "the end, whole");
                assertEq(total, 0);
                return;
            }
            assertEq(s, t0 + 7 days, "as it was");
            assertEq(since, t0);
        }
        revert("never noted");
    }

    function test_aShortAnswerNotesNothing() public {
        PauseRecord r = new PauseRecord(address(new ShortSourceMock()));
        vm.expectRevert();
        r.note();
    }

    function test_noAnswerNotesNothing() public {
        platform.set(uint256(type(uint64).max) + 1);
        vm.expectRevert();
        rec.note();
        _expect(0, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(PauseRecord.PauseRecordPlatformInvalid.selector, address(1)));
        new PauseRecord(address(1));
    }
}
