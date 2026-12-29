// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {VaipakamTimelock} from "../src/governance/VaipakamTimelock.sol";

/// @dev A stand-in for anything the timelock governs.
contract TimelockEventsTarget {
    uint256 public calls;

    function setFee(uint256) external {
        ++calls;
    }
}

/**
 * @notice The four events the timelock's two waits add: StandardDelayChange,
 *         UrgentApproved, UrgentApprovalWithdrawn and UrgentApprovalSpent.
 *         Each test checks that the event carries the figures of the change
 *         it reports, and that it is emitted only when that change happens.
 *         The waits themselves are covered by VaipakamTimelockTwoWaitsTest.
 */
contract VaipakamTimelockEventsTest is Test {
    event StandardDelayChange(uint256 oldDuration, uint256 newDuration);
    event UrgentApproved(bytes32 indexed id, address indexed approver, bytes32 predecessor, bytes32 salt);
    event UrgentApprovalWithdrawn(bytes32 indexed id, address indexed approver);
    event UrgentApprovalSpent(bytes32 indexed id);

    VaipakamTimelock internal tl;
    TimelockEventsTarget internal target;
    address internal proposer = makeAddr("governanceSafe");
    address internal pauser = makeAddr("pauserSafe");
    address internal secondPauser = makeAddr("secondPauserSafe");

    uint256 internal constant RESTART = 48 hours;
    uint256 internal constant STANDARD = 7 days;

    function setUp() public {
        target = new TimelockEventsTarget();
        tl = _deploy(STANDARD);
    }

    // ─── helpers ─────────────────────────────────────────────────────────

    function _deploy(uint256 standard) internal returns (VaipakamTimelock) {
        address[] memory proposers = new address[](1);
        proposers[0] = proposer;
        address[] memory executors = new address[](1); // address(0): anyone executes
        address[] memory cancellers = new address[](1);
        cancellers[0] = pauser;
        address[] memory approvers = new address[](2);
        approvers[0] = pauser;
        approvers[1] = secondPauser;
        return new VaipakamTimelock(RESTART, standard, address(target), proposers, executors, cancellers, approvers);
    }

    function _setFee(uint256 fee) internal pure returns (bytes memory) {
        return abi.encodeCall(TimelockEventsTarget.setFee, (fee));
    }

    function _id(bytes memory data) internal view returns (bytes32) {
        return tl.hashOperation(address(target), 0, data, bytes32(0), bytes32(0));
    }

    /// @dev How many logs in `logs` carry `topic0` and, when non-zero, `id`
    ///      as their first indexed argument.
    function _count(Vm.Log[] memory logs, bytes32 topic0, bytes32 id) internal view returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(tl) || logs[i].topics.length == 0) continue;
            if (logs[i].topics[0] != topic0) continue;
            if (id != bytes32(0) && (logs[i].topics.length < 2 || logs[i].topics[1] != id)) continue;
            ++n;
        }
    }

    // ─── StandardDelayChange ─────────────────────────────────────────────

    /// @dev The constructor reports the standard delay it starts with, from zero.
    function testConstructorReportsTheStartingStandardDelay() public {
        vm.expectEmit(false, false, false, true);
        emit StandardDelayChange(0, 9 days);
        VaipakamTimelock fresh = _deploy(9 days);
        assertEq(fresh.standardDelay(), 9 days);
    }

    /// @dev A queued change of the standard delay reports the old and new
    ///      figures when it runs, and the read follows it.
    function testStandardDelayChangeReportsOldAndNew() public {
        bytes memory data = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (10 days));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, data, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);

        vm.expectEmit(false, false, false, true, address(tl));
        emit StandardDelayChange(STANDARD, 10 days);
        tl.execute(address(tl), 0, data, bytes32(0), bytes32(0));
        assertEq(tl.standardDelay(), 10 days);
    }

    /// @dev A refused change reports nothing.
    function testRefusedStandardDelayChangeReportsNothing() public {
        bytes memory data = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (STANDARD - 1));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, data, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);

        vm.recordLogs();
        vm.expectRevert();
        tl.execute(address(tl), 0, data, bytes32(0), bytes32(0));
        assertEq(_count(vm.getRecordedLogs(), StandardDelayChange.selector, bytes32(0)), 0);
        assertEq(tl.standardDelay(), STANDARD);
    }

    // ─── UrgentApproved ──────────────────────────────────────────────────

    /// @dev An approval names the operation and the approver who gave it.
    function testApprovalReportsTheOperationAndItsApprover() public {
        bytes32 id = _id(_setFee(1));
        vm.expectEmit(true, true, false, true, address(tl));
        emit UrgentApproved(id, secondPauser, bytes32(0), bytes32(0));
        vm.prank(secondPauser);
        tl.approveUrgent(address(target), 0, _setFee(1), bytes32(0), bytes32(0));
    }

    /// @dev A refused approval (the operation is already scheduled) reports nothing.
    function testRefusedApprovalReportsNothing() public {
        bytes memory data = _setFee(1);
        bytes32 id = _id(data);
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), STANDARD);

        vm.recordLogs();
        vm.prank(pauser);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.UrgentApprovalForScheduledOperation.selector, id));
        tl.approveUrgent(address(target), 0, _setFee(1), bytes32(0), bytes32(0));
        assertEq(_count(vm.getRecordedLogs(), UrgentApproved.selector, id), 0);
    }

    // ─── UrgentApprovalWithdrawn ─────────────────────────────────────────

    /// @dev A withdrawal names the operation and the approver who withdrew it,
    ///      who may be a different approver from the one who gave it.
    function testWithdrawalReportsTheOperationAndWhoWithdrew() public {
        bytes32 id = _id(_setFee(1));
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, _setFee(1), bytes32(0), bytes32(0));

        vm.expectEmit(true, true, false, true, address(tl));
        emit UrgentApprovalWithdrawn(id, secondPauser);
        vm.prank(secondPauser);
        tl.withdrawUrgentApproval(id);
        (address approver,) = tl.urgentApproval(id);
        assertEq(approver, address(0));
    }

    /// @dev Withdrawing an approval that is not there reports nothing.
    function testWithdrawingNothingReportsNothing() public {
        bytes32 id = _id(_setFee(1));
        vm.recordLogs();
        vm.prank(pauser);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.UrgentApprovalNotPending.selector, id));
        tl.withdrawUrgentApproval(id);
        assertEq(_count(vm.getRecordedLogs(), UrgentApprovalWithdrawn.selector, id), 0);
    }

    // ─── UrgentApprovalSpent ─────────────────────────────────────────────

    /// @dev Scheduling an approved operation spends the approval and says so,
    ///      once, for that operation.
    function testSchedulingSpendsALiveApproval() public {
        bytes memory data = _setFee(1);
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, _setFee(1), bytes32(0), bytes32(0));

        vm.recordLogs();
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), RESTART);
        assertEq(_count(vm.getRecordedLogs(), UrgentApprovalSpent.selector, id), 1);
        (address approver,) = tl.urgentApproval(id);
        assertEq(approver, address(0));
    }

    /// @dev The batch path spends the approval the same way.
    function testSchedulingABatchSpendsALiveApproval() public {
        address[] memory targets = new address[](2);
        targets[0] = address(target);
        targets[1] = address(target);
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = _setFee(1);
        payloads[1] = _setFee(2);
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), bytes32(0));
        vm.prank(pauser);
        tl.approveUrgentBatch(targets, values, payloads, bytes32(0), bytes32(0));

        vm.expectEmit(true, false, false, true, address(tl));
        emit UrgentApprovalSpent(id);
        vm.prank(proposer);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), bytes32(0), RESTART);
    }

    /// @dev A lapsed approval is cleared when its operation is scheduled at the
    ///      standard delay, but it was not used, so no spend is reported.
    function testALapsedApprovalIsClearedWithoutASpend() public {
        bytes memory data = _setFee(1);
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, _setFee(1), bytes32(0), bytes32(0));
        vm.warp(block.timestamp + tl.URGENT_APPROVAL_WINDOW() + 1);
        assertFalse(tl.isUrgentApproved(id));

        vm.recordLogs();
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), STANDARD);
        assertEq(_count(vm.getRecordedLogs(), UrgentApprovalSpent.selector, id), 0);
        (address approver,) = tl.urgentApproval(id);
        assertEq(approver, address(0));
    }

    /// @dev An operation with no approval reports no spend.
    function testSchedulingWithoutAnApprovalReportsNoSpend() public {
        bytes memory data = _setFee(1);
        vm.recordLogs();
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), STANDARD);
        assertEq(_count(vm.getRecordedLogs(), UrgentApprovalSpent.selector, bytes32(0)), 0);
    }
}
