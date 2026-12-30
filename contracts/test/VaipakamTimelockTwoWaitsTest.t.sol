// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {VaipakamTimelock} from "../src/governance/VaipakamTimelock.sol";

/// @dev A stand-in for anything the timelock governs.
contract TwoWaitsTarget {
    uint256 public calls;
    bool public paused = true;
    uint64 public count = 3;

    function setState(bool paused_, uint64 count_) external {
        (paused, count) = (paused_, count_);
    }

    function pauseState() external view returns (bool, uint64) {
        return (paused, count);
    }

    function assetPauseState(address) external view returns (bool, uint64) {
        return (paused, count);
    }

    function featureStopState(uint8 feature, address subject) external view returns (bool, uint64) {
        // One venue is stopped; every other switch and subject runs.
        return (paused && feature == 1 && subject == address(0xBEEF), count);
    }

    function restartFeature(uint8, address, uint64) external {
        ++calls;
    }

    function unpause() external {
        ++calls;
    }

    function unpauseAssetIfPauseCount(address, uint64, bytes32) external {
        ++calls;
    }

    function unpauseAsset(address, bytes32) external {
        ++calls;
    }

    function unpauseIfPauseEpoch(uint64) external {
        ++calls;
    }

    function setFee(uint256) external {
        ++calls;
    }
}

/**
 * @notice The timelock's two waits (owner decision 2026-11-19, option A):
 *         every operation waits the standard delay, except one whose every
 *         call is on the fixed restart list, or one whose exact id the urgent
 *         approver (the pause multisig) approved before it was scheduled.
 */
contract VaipakamTimelockTwoWaitsTest is Test {
    VaipakamTimelock internal tl;
    TwoWaitsTarget internal target;
    address internal proposer = makeAddr("governanceSafe");
    address internal pauser = makeAddr("pauserSafe");
    address internal stranger = makeAddr("stranger");

    uint256 internal constant RESTART = 48 hours;
    uint256 internal constant STANDARD = 7 days;

    function setUp() public {
        target = new TwoWaitsTarget();
        address[] memory proposers = new address[](1);
        proposers[0] = proposer;
        address[] memory executors = new address[](1); // address(0): anyone executes
        address[] memory pausers = new address[](1);
        pausers[0] = pauser;
        tl = new VaipakamTimelock(RESTART, STANDARD, address(target), proposers, executors, pausers, pausers);
    }

    // ─── helpers ─────────────────────────────────────────────────────────

    function _setFee() internal pure returns (bytes memory) {
        return abi.encodeCall(TwoWaitsTarget.setFee, (1));
    }

    /// @dev The unpause of the pause in force: its count is 3.
    function _unpause() internal pure returns (bytes memory) {
        return abi.encodeCall(TwoWaitsTarget.unpauseIfPauseEpoch, (3));
    }

    function _unpauseAsset(uint64 count) internal pure returns (bytes memory) {
        return abi.encodeCall(TwoWaitsTarget.unpauseAssetIfPauseCount, (address(0xBEEF), count, keccak256("lift")));
    }

    function _restartFeature(uint8 feature, address subject, uint64 count) internal pure returns (bytes memory) {
        return abi.encodeCall(TwoWaitsTarget.restartFeature, (feature, subject, count));
    }

    function _schedule(bytes memory data, uint256 delay) internal {
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), delay);
    }

    function _id(bytes memory data) internal view returns (bytes32) {
        return tl.hashOperation(address(target), 0, data, bytes32(0), bytes32(0));
    }

    // ─── the waits ───────────────────────────────────────────────────────

    function testReadsReportBothWaits() public view {
        assertEq(tl.getMinDelay(), RESTART);
        assertEq(tl.standardDelay(), STANDARD);
        assertEq(tl.MIN_DELAY_FLOOR(), RESTART);
        assertEq(tl.STANDARD_DELAY_FLOOR(), STANDARD);
    }

    function testOrdinaryChangeBelowStandardIsRefused() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), RESTART);
    }

    function testOrdinaryChangeAtStandardRunsAfterSevenDays() public {
        bytes memory data = _setFee();
        _schedule(data, STANDARD);
        vm.warp(block.timestamp + STANDARD - 1);
        vm.expectRevert();
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        vm.warp(block.timestamp + 1);
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        assertEq(target.calls(), 1);
    }

    function testEachRestartCallWaitsOnlyTheRestartDelay() public {
        bytes[3] memory calls = [_unpause(), _unpauseAsset(3), _restartFeature(1, address(0xBEEF), 3)];
        for (uint256 i; i < calls.length; ++i) {
            assertTrue(tl.isRestartCall(address(target), 0, calls[i]));
            _schedule(calls[i], RESTART);
        }
        vm.warp(block.timestamp + RESTART);
        for (uint256 i; i < calls.length; ++i) {
            tl.execute(address(target), 0, calls[i], bytes32(0), bytes32(0));
        }
        assertEq(target.calls(), 3);
    }

    /// @dev A feature's restart asks about that feature and that subject, and
    ///      names the stop by its count.
    function testFeatureRestartNamesTheStopInForce() public {
        assertTrue(tl.isRestartCall(address(target), 0, _restartFeature(1, address(0xBEEF), 3)));
        assertFalse(tl.isRestartCall(address(target), 0, _restartFeature(1, address(0xBEEF), 2)), "an older stop");
        assertFalse(tl.isRestartCall(address(target), 0, _restartFeature(1, address(0xBEEF), 4)), "a later stop");
        assertFalse(tl.isRestartCall(address(target), 0, _restartFeature(1, address(0xCAFE), 3)), "another venue");
        assertFalse(tl.isRestartCall(address(target), 0, _restartFeature(0, address(0xBEEF), 3)), "another switch");
        bytes memory padded = abi.encodePacked(_restartFeature(1, address(0xBEEF), 3), uint256(0));
        assertFalse(tl.isRestartCall(address(target), 0, padded));
        target.setState(false, 3);
        assertFalse(tl.isRestartCall(address(target), 0, _restartFeature(1, address(0xBEEF), 3)), "it runs");
    }

    /// @dev An unpause is a restart only while the pause it names is in force
    ///      under that very count.
    function testRestartNamesThePauseInForce() public {
        // A count nobody has reached yet can't be queued ahead.
        assertFalse(tl.isRestartCall(address(target), 0, abi.encodeCall(TwoWaitsTarget.unpauseIfPauseEpoch, (4))));
        assertFalse(tl.isRestartCall(address(target), 0, _unpauseAsset(4)));
        // Nor one already past.
        assertFalse(tl.isRestartCall(address(target), 0, abi.encodeCall(TwoWaitsTarget.unpauseIfPauseEpoch, (2))));
        // Not paused: nothing to lift.
        target.setState(false, 3);
        assertFalse(tl.isRestartCall(address(target), 0, _unpause()));
        assertFalse(tl.isRestartCall(address(target), 0, _unpauseAsset(3)));
        // A newer pause: the call that names the older one waits the standard.
        target.setState(true, 4);
        bytes memory stale = _unpause();
        assertFalse(tl.isRestartCall(address(target), 0, stale));
        vm.prank(proposer);
        vm.expectRevert(
            abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, _id(stale), RESTART, STANDARD)
        );
        tl.schedule(address(target), 0, stale, bytes32(0), bytes32(0), RESTART);
    }

    /// @dev The unpauses that name no pause wait the standard delay.
    function testBareUnpausesAreNotRestarts() public view {
        assertFalse(tl.isRestartCall(address(target), 0, abi.encodeCall(TwoWaitsTarget.unpause, ())));
        assertFalse(tl.isRestartCall(address(target), 0, abi.encodeCall(TwoWaitsTarget.unpauseAsset, (address(1), keccak256("lift")))));
    }

    /// @dev An answer that can't be read is not a pause in force.
    function testUnreadablePauseStateIsNotARestart() public {
        vm.mockCallRevert(address(target), abi.encodeCall(TwoWaitsTarget.pauseState, ()), "");
        assertFalse(tl.isRestartCall(address(target), 0, _unpause()));
        vm.mockCall(address(target), abi.encodeCall(TwoWaitsTarget.pauseState, ()), abi.encode(true));
        assertFalse(tl.isRestartCall(address(target), 0, _unpause()));
    }

    function testPaddedOrValueCarryingRestartIsNotARestart() public view {
        assertFalse(tl.isRestartCall(address(target), 0, abi.encodePacked(_unpause(), uint256(0))));
        assertFalse(tl.isRestartCall(address(target), 1, _unpause()));
        assertFalse(tl.isRestartCall(address(target), 0, _setFee()));
        assertFalse(tl.isRestartCall(address(target), 0, ""));
        // #3978: the asset lift carries its notice; the old one-argument
        // shape and a padded lift are not restarts.
        bytes memory lift = abi.encodeCall(TwoWaitsTarget.unpauseAsset, (address(0xBEEF), keccak256("lift")));
        assertFalse(tl.isRestartCall(address(target), 0, abi.encodePacked(lift, uint256(0))));
        assertFalse(
            tl.isRestartCall(address(target), 0, abi.encodeWithSignature("unpauseAsset(address)", address(0xBEEF)))
        );
        assertFalse(
            tl.isRestartCall(
                address(target), 0, abi.encodeWithSelector(TwoWaitsTarget.unpauseIfPauseEpoch.selector, uint64(3), uint256(0))
            )
        );
    }

    function testBatchIsARestartOnlyWhenEveryCallIs() public {
        address[] memory targets = new address[](2);
        targets[0] = address(target);
        targets[1] = address(target);
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = _unpause();
        payloads[1] = _setFee();
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), bytes32(0));

        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.scheduleBatch(targets, values, payloads, bytes32(0), bytes32(0), RESTART);

        payloads[1] = _unpauseAsset(3);
        vm.prank(proposer);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), bytes32(0), RESTART);
    }

    // ─── urgent fixes ────────────────────────────────────────────────────

    function testUrgentFixNeedsThePausersApprovalOfThatExactOperation() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);

        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        assertTrue(tl.isUrgentApproved(id));

        _schedule(data, RESTART);
        assertFalse(tl.isUrgentApproved(id), "scheduling spends the approval");
        vm.warp(block.timestamp + RESTART);
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        assertEq(target.calls(), 1);
    }

    function testApprovalOfOneOperationDoesNotShortenAnother() public {
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, _setFee(), bytes32(0), bytes32(0));

        bytes memory other = abi.encodeCall(TwoWaitsTarget.setFee, (2));
        bytes32 otherId = _id(other);
        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, otherId, RESTART, STANDARD));
        tl.schedule(address(target), 0, other, bytes32(0), bytes32(0), RESTART);
    }

    function testOnlyAnUrgentApproverMayApprove() public {
        bytes32 role = tl.URGENT_APPROVER_ROLE();
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? proposer : stranger;
            vm.prank(who);
            vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who, role));
            tl.approveUrgent(address(target), 0, _setFee(), bytes32(0), bytes32(0));
        }
    }

    function testApprovalCannotShortenAnAlreadyScheduledOperation() public {
        bytes memory data = _setFee();
        _schedule(data, STANDARD);
        bytes32 id = _id(data);
        vm.prank(pauser);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.UrgentApprovalForScheduledOperation.selector, id));
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
    }

    function testWithdrawnApprovalNoLongerShortens() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.startPrank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        tl.withdrawUrgentApproval(id);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.UrgentApprovalNotPending.selector, id));
        tl.withdrawUrgentApproval(id);
        vm.stopPrank();

        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), RESTART);
    }

    function testRequiredDelayView() public {
        bytes memory fee = _setFee();
        address[] memory targets = new address[](1);
        targets[0] = address(target);
        uint256[] memory values = new uint256[](1);
        bytes[] memory payloads = new bytes[](1);
        payloads[0] = fee;
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), bytes32(0));
        assertEq(tl.requiredDelay(id, targets, values, payloads), STANDARD);
        vm.prank(pauser);
        tl.approveUrgentBatch(targets, values, payloads, bytes32(0), bytes32(0));
        assertEq(tl.requiredDelay(id, targets, values, payloads), RESTART);
        payloads[0] = _unpause();
        bytes32 id2 = tl.hashOperationBatch(targets, values, payloads, bytes32(0), bytes32(0));
        assertEq(tl.requiredDelay(id2, targets, values, payloads), RESTART);
    }

    // ─── keeping the two parties apart ──────────────────────────────────

    function testProposerCanNeverBecomeAnUrgentApprover() public {
        bytes memory grant = abi.encodeCall(IAccessControl.grantRole, (tl.URGENT_APPROVER_ROLE(), proposer));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, grant, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.ProposerCannotApproveUrgent.selector, proposer));
        tl.execute(address(tl), 0, grant, bytes32(0), bytes32(0));
    }

    function testUrgentApproverCanNeverBecomeAProposer() public {
        bytes memory grant = abi.encodeCall(IAccessControl.grantRole, (tl.PROPOSER_ROLE(), pauser));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, grant, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.ProposerCannotApproveUrgent.selector, pauser));
        tl.execute(address(tl), 0, grant, bytes32(0), bytes32(0));
    }

    function testConstructorRefusesAnApproverWhoProposes() public {
        address[] memory both = new address[](1);
        both[0] = proposer;
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.ProposerCannotApproveUrgent.selector, proposer));
        new VaipakamTimelock(RESTART, STANDARD, address(0), both, new address[](1), new address[](0), both);
    }

    // ─── the floors ──────────────────────────────────────────────────────

    function testStandardDelayCanRiseButNeverFallBelowItsFloor() public {
        bytes memory raise = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (10 days));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, raise, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);
        tl.execute(address(tl), 0, raise, bytes32(0), bytes32(0));
        assertEq(tl.standardDelay(), 10 days);

        bytes memory lower = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (STANDARD - 1));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, lower, bytes32(0), bytes32(0), 10 days);
        vm.warp(block.timestamp + 10 days);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.StandardDelayOutOfRange.selector, STANDARD - 1, STANDARD));
        tl.execute(address(tl), 0, lower, bytes32(0), bytes32(0));
    }

    function testOnlyTheTimelockMayChangeTheStandardDelay() public {
        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(TimelockController.TimelockUnauthorizedCaller.selector, proposer));
        tl.updateStandardDelay(10 days);
    }

    function testRestartDelayNeverRisesAboveTheStandard() public {
        bytes memory raise = abi.encodeCall(TimelockController.updateDelay, (STANDARD + 1));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, raise, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.RestartDelayAboveStandard.selector, STANDARD + 1, STANDARD));
        tl.execute(address(tl), 0, raise, bytes32(0), bytes32(0));
    }

    function testConstructorRefusesAStandardBelowTheRestart() public {
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.StandardDelayOutOfRange.selector, RESTART - 1, RESTART));
        new VaipakamTimelock(RESTART, RESTART - 1, address(0), new address[](0), new address[](0), new address[](0), new address[](0));
    }

    // ─── the restart list is (target, selector) pairs ────────────────────

    function testRestartListIsFixedSelectorsOnTheOneTarget() public view {
        assertEq(tl.RESTART_TARGET(), address(target));
        bytes4[] memory sels = tl.restartSelectors();
        assertEq(sels.length, 3);
        assertEq(sels[0], bytes4(keccak256("unpauseIfPauseEpoch(uint64)")));
        assertEq(sels[1], bytes4(keccak256("unpauseAssetIfPauseCount(address,uint64,bytes32)")));
        bytes4[] memory reads = tl.restartReadSelectors();
        assertEq(sels[2], bytes4(keccak256("restartFeature(uint8,address,uint64)")));
        assertEq(reads.length, 3);
        assertEq(reads[2], bytes4(keccak256("featureStopState(uint8,address)")));
        assertEq(reads[0], bytes4(keccak256("pauseState()")));
        assertEq(reads[1], bytes4(keccak256("assetPauseState(address)")));
    }

    /// @dev The same unpause on any other contract waits the standard delay:
    ///      only the Diamond named at deploy has a 48-hour route.
    function testRestartSelectorOnAnotherTargetIsNotARestart() public {
        TwoWaitsTarget other = new TwoWaitsTarget();
        bytes memory data = _unpause();
        assertTrue(tl.isRestartCall(address(target), 0, data));
        assertFalse(tl.isRestartCall(address(other), 0, data));
        bytes32 id = tl.hashOperation(address(other), 0, data, bytes32(0), bytes32(0));
        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.schedule(address(other), 0, data, bytes32(0), bytes32(0), RESTART);
    }

    /// @dev With no restart target, nothing is a restart.
    function testNoTargetMeansAnEmptyRestartList() public {
        address[] memory proposers = new address[](1);
        proposers[0] = proposer;
        VaipakamTimelock bare =
            new VaipakamTimelock(RESTART, STANDARD, address(0), proposers, new address[](1), new address[](0), new address[](0));
        assertFalse(bare.isRestartCall(address(0), 0, _unpause()));
        assertFalse(bare.isRestartCall(address(target), 0, _unpause()));
    }

    // ─── an approval is bound to its approver and to a window ────────────

    function testApprovalRecordsItsApproverAndTime() public {
        bytes32 id = _id(_setFee());
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, _setFee(), bytes32(0), bytes32(0));
        (address approver, uint64 at) = tl.urgentApproval(id);
        assertEq(approver, pauser);
        assertEq(at, uint64(block.timestamp));
    }

    /// @dev Revoking a rotated or compromised approver voids every approval
    ///      it left behind: the operation waits the standard delay again.
    function testRevokingTheApproverVoidsItsApprovals() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        bytes32 role = tl.URGENT_APPROVER_ROLE();
        vm.prank(address(tl));
        tl.revokeRole(role, pauser);
        assertFalse(tl.isUrgentApproved(id));

        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), RESTART);
    }

    /// @dev Granting the role back to the same account does not revive an
    ///      approval it gave under its earlier grant; a fresh approval does.
    function testRegrantingTheApproverDoesNotReviveItsApprovals() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        bytes32 role = tl.URGENT_APPROVER_ROLE();
        vm.startPrank(address(tl));
        tl.revokeRole(role, pauser);
        tl.grantRole(role, pauser);
        vm.stopPrank();
        assertTrue(tl.hasRole(role, pauser));
        assertFalse(tl.isUrgentApproved(id), "old grant's approval stays void");

        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), RESTART);

        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        assertTrue(tl.isUrgentApproved(id), "a fresh approval counts");
        _schedule(data, RESTART);
    }

    /// @dev An approval lapses after the window; until then it holds.
    function testApprovalLapsesAfterItsWindow() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        uint256 window = tl.URGENT_APPROVAL_WINDOW();

        uint256 t0 = block.timestamp;
        vm.warp(t0 + window);
        assertTrue(tl.isUrgentApproved(id), "still inside the window");
        vm.warp(t0 + window + 1);
        assertFalse(tl.isUrgentApproved(id), "lapsed");

        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayBelowRequired.selector, id, RESTART, STANDARD));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), RESTART);

        // Approving again opens a fresh window.
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        _schedule(data, RESTART);
    }

    /// @dev A lapsed approval does not block an ordinary schedule, and is
    ///      cleared by it.
    function testLapsedApprovalIsClearedByAStandardSchedule() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        vm.warp(block.timestamp + tl.URGENT_APPROVAL_WINDOW() + 1);
        _schedule(data, STANDARD);
        (address approver,) = tl.urgentApproval(id);
        assertEq(approver, address(0));
    }

    // ─── the standard delay is capped ────────────────────────────────────

    function testStandardDelayCannotRiseAboveTheCap() public {
        uint256 cap = tl.MAX_STANDARD_DELAY();
        uint256 t0 = block.timestamp;
        bytes memory tooHigh = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (cap + 1));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, tooHigh, bytes32(0), bytes32(0), STANDARD);
        vm.warp(t0 + STANDARD);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.StandardDelayAboveMax.selector, cap + 1, cap));
        tl.execute(address(tl), 0, tooHigh, bytes32(0), bytes32(0));

        bytes memory atCap = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (cap));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, atCap, bytes32(0), bytes32("cap"), STANDARD);
        vm.warp(t0 + 2 * STANDARD);
        tl.execute(address(tl), 0, atCap, bytes32(0), bytes32("cap"));
        assertEq(tl.standardDelay(), cap);
    }

    function testConstructorRefusesAStandardAboveTheCap() public {
        uint256 cap = 30 days;
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.StandardDelayAboveMax.selector, cap + 1, cap));
        new VaipakamTimelock(
            RESTART, cap + 1, address(0), new address[](0), new address[](0), new address[](0), new address[](0)
        );
    }

    // ─── what the record shows (test gap report, #3880) ─────────────────

    /// @dev The constructor announces the standard delay it starts with, and
    ///      a change says old and new.
    function testStandardDelayIsAnnouncedAtStartAndOnChange() public {
        address[] memory proposers = new address[](1);
        proposers[0] = proposer;
        address[] memory executors = new address[](1);
        address[] memory pausers = new address[](1);
        pausers[0] = pauser;
        vm.expectEmit(true, true, true, true);
        emit VaipakamTimelock.StandardDelayChange(0, STANDARD);
        VaipakamTimelock fresh =
            new VaipakamTimelock(RESTART, STANDARD, address(target), proposers, executors, pausers, pausers);
        assertEq(fresh.standardDelay(), STANDARD);

        bytes memory raise = abi.encodeCall(VaipakamTimelock.updateStandardDelay, (10 days));
        vm.prank(proposer);
        tl.schedule(address(tl), 0, raise, bytes32(0), bytes32(0), STANDARD);
        vm.warp(block.timestamp + STANDARD);
        vm.expectEmit(true, true, true, true, address(tl));
        emit VaipakamTimelock.StandardDelayChange(STANDARD, 10 days);
        tl.execute(address(tl), 0, raise, bytes32(0), bytes32(0));
    }

    /// @dev An approval, its withdrawal and its use are each announced with
    ///      the operation id (and who approved or withdrew).
    function testUrgentApprovalLifecycleIsAnnounced() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.expectEmit(true, true, true, true, address(tl));
        emit VaipakamTimelock.UrgentApproved(id, pauser, bytes32(0), bytes32(0));
        vm.expectEmit(true, true, true, true, address(tl));
        emit VaipakamTimelock.UrgentCallApproved(id, 0, address(target), 0, data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));

        vm.expectEmit(true, true, true, true, address(tl));
        emit VaipakamTimelock.UrgentApprovalWithdrawn(id, pauser);
        vm.prank(pauser);
        tl.withdrawUrgentApproval(id);

        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        vm.expectEmit(true, true, true, true, address(tl));
        emit VaipakamTimelock.UrgentApprovalSpent(id);
        _schedule(data, RESTART);
    }

    /// @dev A lapsed approval is cleared by the schedule that follows it but
    ///      is not announced as spent: it shortened nothing.
    function testLapsedApprovalIsNotAnnouncedAsSpent() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, data, bytes32(0), bytes32(0));
        vm.warp(block.timestamp + tl.URGENT_APPROVAL_WINDOW() + 1);
        vm.recordLogs();
        _schedule(data, STANDARD);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != VaipakamTimelock.UrgentApprovalSpent.selector, "not spent");
        }
    }

    // ─── a queued operation lapses ───────────────────────────────────────

    function testOperationLapsesFourteenDaysAfterItIsReady() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        uint256 eta = vm.getBlockTimestamp() + STANDARD;
        _schedule(data, STANDARD);
        assertEq(tl.lapsesAt(id), eta + 14 days);

        vm.warp(eta + 14 days);
        assertTrue(tl.isOperationReady(id), "the last second still runs");
        assertFalse(tl.hasLapsed(id));
        vm.warp(eta + 14 days + 1);
        assertFalse(tl.isOperationReady(id));
        assertFalse(tl.isOperation(id), "reads as not queued");
        assertEq(tl.getPendingProposalsCount(), 1, "still listed");
        assertTrue(tl.hasLapsed(id));
        VaipakamTimelock.PendingProposal[] memory page = tl.getPendingProposals(0, 1);
        assertFalse(page[0].ready);
        assertEq(page[0].lapsesAt, eta + 14 days);

        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationLapsed.selector, id, eta + 14 days));
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));

        // It can be queued again with no cancel first, with a full wait, and
        // is listed once.
        uint256 again = eta + 14 days + 1;
        _schedule(data, STANDARD);
        assertEq(tl.getPendingProposalsCount(), 1, "listed once");
        assertEq(tl.lapsesAt(id), again + STANDARD + 14 days);
        vm.expectRevert();
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        vm.warp(again + STANDARD);
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        assertEq(target.calls(), 1);
        assertEq(tl.lapsesAt(id), 0, "executed: nothing left to lapse");
        assertEq(tl.getPendingProposalsCount(), 0);
    }

    /// @dev Cancelling a lapsed operation takes it off the list, is the
    ///      canceller's alone, works once, and never makes it runnable.
    function testALapsedOperationCanBeClearedFromTheList() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        uint256 eta = vm.getBlockTimestamp() + STANDARD;
        _schedule(data, STANDARD);
        vm.warp(eta + 14 days + 1);

        vm.expectRevert();
        tl.cancel(id);
        vm.expectEmit(true, true, true, true, address(tl));
        emit TimelockController.Cancelled(id);
        vm.prank(proposer);
        tl.cancel(id);
        assertEq(tl.getPendingProposalsCount(), 0);
        assertFalse(tl.isOperationReady(id));
        vm.expectRevert();
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        vm.prank(proposer);
        vm.expectRevert();
        tl.cancel(id);
        _schedule(data, STANDARD);
        assertEq(tl.getPendingProposalsCount(), 1);
    }

    function testBatchLapsesToo() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) = _feeBatch();
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), bytes32(0));
        uint256 eta = vm.getBlockTimestamp() + STANDARD;
        vm.prank(proposer);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), bytes32(0), STANDARD);
        vm.warp(eta + 14 days + 1);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationLapsed.selector, id, eta + 14 days));
        tl.executeBatch(targets, values, payloads, bytes32(0), bytes32(0));
    }

    /// @dev An operation that waited on a lapsed one never runs.
    function testLapsedPredecessorHoldsItsSuccessor() public {
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        uint256 eta = vm.getBlockTimestamp() + STANDARD;
        _schedule(data, STANDARD);
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, id, bytes32("next"), STANDARD + 10 days);
        vm.warp(eta + 14 days + 1);
        vm.expectRevert(abi.encodeWithSelector(TimelockController.TimelockUnexecutedPredecessor.selector, id));
        tl.execute(address(target), 0, data, id, bytes32("next"));
    }

    function testAWaitAboveTheCapIsRefused() public {
        bytes memory data = _setFee();
        uint256 cap = tl.MAX_STANDARD_DELAY();
        vm.prank(proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.DelayAboveMax.selector, _id(data), cap + 1, cap));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), cap + 1);
        _schedule(data, cap);
    }

    // ─── an approval states what it approves ─────────────────────────────

    function testBatchApprovalNamesEveryCall() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory payloads) = _feeBatch();
        bytes32 id = tl.hashOperationBatch(targets, values, payloads, bytes32(0), bytes32("s"));
        vm.expectEmit(true, true, true, true, address(tl));
        emit VaipakamTimelock.UrgentApproved(id, pauser, bytes32(0), bytes32("s"));
        for (uint256 i; i < 2; ++i) {
            vm.expectEmit(true, true, true, true, address(tl));
            emit VaipakamTimelock.UrgentCallApproved(id, i, address(target), 0, payloads[i]);
        }
        vm.prank(pauser);
        assertEq(tl.approveUrgentBatch(targets, values, payloads, bytes32(0), bytes32("s")), id);
        assertTrue(tl.isUrgentApproved(id));
    }

    function testMismatchedBatchApprovalIsRefused() public {
        (address[] memory targets,, bytes[] memory payloads) = _feeBatch();
        vm.prank(pauser);
        vm.expectRevert(abi.encodeWithSelector(TimelockController.TimelockInvalidOperationLength.selector, 2, 2, 1));
        tl.approveUrgentBatch(targets, new uint256[](1), payloads, bytes32(0), bytes32(0));
    }

    function testConstructorRefusesAZeroApprover() public {
        vm.expectRevert(VaipakamTimelock.ZeroUrgentApprover.selector);
        new VaipakamTimelock(
            RESTART, STANDARD, address(0), new address[](0), new address[](0), new address[](0), new address[](1)
        );
    }

    // ─── the timelock always keeps its roles ─────────────────────────────

    /// @dev Each role this timelock can't run without keeps a holder, by a
    ///      revoke or by a renounce; with a second holder either may go.
    function testTheLastHolderOfAVitalRoleStays() public {
        address other = makeAddr("other");
        bytes32[2] memory roles = [tl.PROPOSER_ROLE(), tl.EXECUTOR_ROLE()];
        address[2] memory holders = [proposer, address(0)];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(address(tl));
            vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.LastRoleHolder.selector, roles[i], holders[i]));
            tl.revokeRole(roles[i], holders[i]);
            tl.grantRole(roles[i], other);
            tl.grantRole(roles[i], other); // a repeated grant counts once
            tl.revokeRole(roles[i], holders[i]);
            vm.stopPrank();
            vm.prank(other);
            vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.LastRoleHolder.selector, roles[i], other));
            tl.renounceRole(roles[i], other);
            assertTrue(tl.hasRole(roles[i], other));
        }
    }

    function testTheLastCancellerStays() public {
        bytes32 role = tl.CANCELLER_ROLE();
        // The proposer and the pauser both hold it: one may go.
        vm.startPrank(address(tl));
        tl.revokeRole(role, proposer);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.LastRoleHolder.selector, role, pauser));
        tl.revokeRole(role, pauser);
        // Revoking one who does not hold it changes nothing.
        tl.revokeRole(role, stranger);
        vm.stopPrank();
    }

    function testOnlyTheTimelockAdministersRoles() public {
        bytes32 role = tl.DEFAULT_ADMIN_ROLE();
        vm.startPrank(address(tl));
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OutsideAdminRefused.selector, stranger));
        tl.grantRole(role, stranger);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.LastRoleHolder.selector, role, address(tl)));
        tl.renounceRole(role, address(tl));
        vm.stopPrank();
    }

    function _feeBatch()
        internal
        view
        returns (address[] memory targets, uint256[] memory values, bytes[] memory payloads)
    {
        targets = new address[](2);
        (targets[0], targets[1]) = (address(target), address(target));
        values = new uint256[](2);
        payloads = new bytes[](2);
        (payloads[0], payloads[1]) = (_setFee(), abi.encodeCall(TwoWaitsTarget.setFee, (2)));
    }

    // ─── an operation counts only under the right it was queued under ─────

    function _roleCall(bytes4 sel, address who) internal view returns (bytes memory) {
        return abi.encodeWithSelector(sel, tl.PROPOSER_ROLE(), who);
    }

    /// @dev Queues and runs, as one batch by `proposer`, "grant `next`, revoke `proposer`".
    function _rotateProposer(address next) internal {
        address[] memory targets = new address[](2);
        targets[0] = targets[1] = address(tl);
        bytes[] memory payloads = new bytes[](2);
        payloads[0] = _roleCall(IAccessControl.grantRole.selector, next);
        payloads[1] = _roleCall(IAccessControl.revokeRole.selector, proposer);
        uint256[] memory values = new uint256[](2);
        vm.prank(proposer);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), bytes32("rotate"), STANDARD);
        vm.warp(vm.getBlockTimestamp() + STANDARD);
        tl.executeBatch(targets, values, payloads, bytes32(0), bytes32("rotate"));
    }

    function _runSelf(address by, bytes memory data, bytes32 salt) internal {
        vm.prank(by);
        tl.schedule(address(tl), 0, data, bytes32(0), salt, STANDARD);
        vm.warp(vm.getBlockTimestamp() + STANDARD);
        tl.execute(address(tl), 0, data, bytes32(0), salt);
    }

    /// The operation that takes its own proposer's role away runs to its end,
    /// and what that wallet left waiting is void, also after a new grant.
    function test_AnOperationIsVoidOnceItsProposerLosesTheRole() public {
        bytes memory data = _setFee();
        _schedule(data, STANDARD);
        bytes32 id = _id(data);
        assertFalse(tl.isOperationVoid(id));
        assertEq(tl.queuedBy(id), proposer);

        address next = makeAddr("nextGovernanceSafe");
        _rotateProposer(next);
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), proposer));
        assertTrue(tl.isOperationVoid(id));
        assertTrue(tl.isOperationReady(id), "the library's own read knows the wait alone");
        VaipakamTimelock.PendingProposal[] memory page = tl.getPendingProposals(0, 10);
        assertEq(page.length, 1);
        assertTrue(page[0].void_);
        assertFalse(page[0].ready);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationVoid.selector, id, proposer));
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));

        _runSelf(next, _roleCall(IAccessControl.grantRole.selector, proposer), bytes32("back"));
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), proposer));
        assertTrue(tl.isOperationVoid(id), "a new grant revives nothing");
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationVoid.selector, id, proposer));
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        assertEq(target.calls(), 0);

        // The same change under the new grant, with a new salt.
        vm.prank(proposer);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32("again"), STANDARD);
        vm.warp(vm.getBlockTimestamp() + STANDARD);
        tl.execute(address(target), 0, data, bytes32(0), bytes32("again"));
        assertEq(target.calls(), 1);
    }

    function test_ASingleRevokeOfTheOwnRoleRuns() public {
        address next = makeAddr("nextGovernanceSafe");
        _runSelf(proposer, _roleCall(IAccessControl.grantRole.selector, next), bytes32("grant"));
        _runSelf(proposer, _roleCall(IAccessControl.revokeRole.selector, proposer), bytes32("revoke"));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), proposer));
    }

    /// Another proposer's operations are not touched.
    function test_OnlyTheRemovedWalletsOperationsAreVoid() public {
        address next = makeAddr("nextGovernanceSafe");
        _runSelf(proposer, _roleCall(IAccessControl.grantRole.selector, next), bytes32("grant"));
        bytes memory data = _setFee();
        vm.prank(next);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), STANDARD);
        _runSelf(proposer, _roleCall(IAccessControl.revokeRole.selector, proposer), bytes32("revoke"));
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        assertEq(target.calls(), 1);
    }

    /// A void restart is refused as any other; an urgent approval, spent at
    /// the scheduling, carries nothing.
    function test_AVoidRestartAndAVoidUrgentFixAreRefused() public {
        _schedule(_unpause(), RESTART);
        vm.prank(pauser);
        tl.approveUrgent(address(target), 0, _setFee(), bytes32(0), bytes32(0));
        _schedule(_setFee(), RESTART);
        _rotateProposer(makeAddr("nextGovernanceSafe"));
        bytes32 id = _id(_unpause());
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationVoid.selector, id, proposer));
        tl.execute(address(target), 0, _unpause(), bytes32(0), bytes32(0));
        id = _id(_setFee());
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationVoid.selector, id, proposer));
        tl.execute(address(target), 0, _setFee(), bytes32(0), bytes32(0));
    }

    function test_AnyoneClearsAVoidOperationAndNothingElse() public {
        bytes memory data = _setFee();
        _schedule(data, STANDARD);
        bytes32 id = _id(data);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationNotVoid.selector, id));
        tl.clearVoid(id);
        _rotateProposer(makeAddr("nextGovernanceSafe"));
        vm.expectEmit(true, true, false, true, address(tl));
        emit VaipakamTimelock.VoidOperationCleared(id, proposer);
        vm.prank(stranger);
        tl.clearVoid(id);
        assertEq(tl.getPendingProposalsCount(), 0);
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationNotVoid.selector, id));
        tl.clearVoid(id);
        // Off the list, and still never executable.
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationVoid.selector, id, proposer));
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        // Cancelled by a canceller, the same id can be queued again.
        vm.prank(pauser);
        tl.cancel(id);
        assertFalse(tl.isOperationVoid(id));
        vm.prank(makeAddr("nextGovernanceSafe"));
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), STANDARD);
        assertEq(tl.queuedBy(id), makeAddr("nextGovernanceSafe"));
    }

    /// Void and lapsed at once: refused as void, cleared like any other, and
    /// the same change with the same salt runs again only under the new
    /// wallet's own right and a full wait.
    function test_AVoidOperationThatLapsedIsQueuedAgainByTheNewWallet() public {
        address next = makeAddr("nextGovernanceSafe");
        bytes memory data = _setFee();
        bytes32 id = _id(data);
        _schedule(data, STANDARD);
        _rotateProposer(next);
        vm.warp(vm.getBlockTimestamp() + 15 days);
        assertTrue(tl.hasLapsed(id));
        assertTrue(tl.isOperationVoid(id));
        vm.expectRevert(abi.encodeWithSelector(VaipakamTimelock.OperationVoid.selector, id, proposer));
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        tl.clearVoid(id);
        assertEq(tl.getPendingProposalsCount(), 0);

        vm.prank(next);
        tl.schedule(address(target), 0, data, bytes32(0), bytes32(0), STANDARD);
        assertFalse(tl.isOperationVoid(id));
        assertEq(tl.getPendingProposalsCount(), 1);
        vm.warp(vm.getBlockTimestamp() + STANDARD);
        tl.execute(address(target), 0, data, bytes32(0), bytes32(0));
        assertEq(target.calls(), 1);
        assertEq(tl.queuedBy(id), address(0));
    }

    /// An operation that waits for a void one is never shown as ready.
    function test_AnOperationBehindAVoidOneIsNotReady() public {
        address next = makeAddr("nextGovernanceSafe");
        _runSelf(proposer, _roleCall(IAccessControl.grantRole.selector, next), bytes32("grant"));
        _schedule(_setFee(), STANDARD);
        bytes32 first = _id(_setFee());
        vm.prank(next);
        tl.schedule(address(target), 0, _setFee(), first, bytes32("second"), STANDARD);
        _runSelf(next, _roleCall(IAccessControl.revokeRole.selector, proposer), bytes32("revoke"));
        VaipakamTimelock.PendingProposal[] memory page = tl.getPendingProposals(0, 10);
        assertEq(page.length, 2);
        for (uint256 i; i < 2; ++i) {
            assertFalse(page[i].ready);
            assertEq(page[i].void_, page[i].id == first);
            assertEq(page[i].predecessor, page[i].id == first ? bytes32(0) : first);
        }
    }
}
