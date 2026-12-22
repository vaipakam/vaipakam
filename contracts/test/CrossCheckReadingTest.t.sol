// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {MisbehavingPriceSource} from "./mocks/MisbehavingPriceSource.sol";
import {MockPythNewest} from "./mocks/MockPythNewest.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";

/**
 * @title  CrossCheckReadingTest
 * @notice The per-asset cross-check reading (#4009, PRC-111, PRC-112) and the
 *         close-outs' announced silence (rule set B, approved 2026-12-03),
 *         on the price guard alone.
 *         - A reading counts only while fresh, positive and sure of itself;
 *           one that differs refuses the answer at any age.
 *         - An answer older than the general limit needs a counting reading
 *           that agrees: refused {CrossCheckReadingNeeded}, a distrusted
 *           price, never a missing one (PRC-112). A mute lifts neither
 *           refusal and a muted reading still confirms (PRC-122); a removal
 *           lifts both (PRC-213).
 *         - A close-out may use the primary alone from one wait after an
 *           announced silence to two waits after it (PRC-113); a valid
 *           reading published after the notice ends it, a replayed or unsure
 *           one does not, and time in a sequencer outage does not count
 *           (PRC-115). The ordinary read never does; a differing reading is
 *           never lifted by time (PRC-114).
 */
contract CrossCheckReadingTest is Test {
    PriceGuard internal g;
    MisbehavingPriceSource internal registry;
    MisbehavingPriceSource internal feed;
    MockPythNewest internal pyth;

    address internal asset = makeAddr("asset");
    bytes32 internal constant ID = bytes32("ASSET/USD");
    address internal constant USD = LibTestPriceGuard.USD;

    /// @dev $100 at 8 decimals; Pyth's expo -8 reads at the same scale.
    int256 internal constant PRICE = 100e8;
    int64 internal constant P100 = 100e8;

    function setUp() public {
        vm.warp(10_000_000);
        g = LibTestPriceGuard.deployGuard(address(this));
        registry = new MisbehavingPriceSource(0, 0, 8);
        feed = new MisbehavingPriceSource(PRICE, block.timestamp, 8);
        registry.setFeed(asset, USD, address(feed));
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.FeedRegistry, address(registry));
        pyth = new MockPythNewest();
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.PythOracle, address(pyth));
        vm.etch(asset, hex"00"); // a cross-check is set for a token, a contract
        _set(PriceGuardState.Kind.CrossCheckFeed, _w(asset), ID);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _set(PriceGuardState.Kind kind, bytes32 subject, bytes32 value) internal {
        LibTestPriceGuard.setOn(g, kind, subject, value);
    }

    function _w(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    /// @dev The primary answered `age` seconds ago, at $100.
    function _primaryAge(uint256 age) internal {
        feed.setRound(PRICE, block.timestamp - age);
    }

    /// @dev Older than the general limit (1 hour), inside the feed's own
    ///      update window (2 hours).
    function _oldPrimary() internal {
        _primaryAge(70 minutes);
    }

    function _reading(int64 price, uint64 conf, uint256 publishTime) internal {
        pyth.push(ID, price, conf, -8, publishTime);
    }

    function _needed() internal view returns (bytes memory) {
        return abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, asset, ID);
    }

    function _status() internal view returns (IPriceGuard.PriceStatus st) {
        (st,,) = g.getAssetPriceStatus(asset);
    }

    // ─── PRC-112: when a reading is needed ───────────────────────────────

    function test_FreshPrimary_NoReading_Priced() public {
        _primaryAge(10 minutes);
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE));
    }

    /// @custom:spec PRC-112 extra
    function test_OldPrimary_NoReading_RefusedAsDistrustedNeverMissing() public {
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
        assertEq(uint8(_status()), uint8(IPriceGuard.PriceStatus.Divergent), "distrusted, never no price");
        (bool needed, bytes32 id, uint64 maxAge, uint64 newest) = g.crossCheckNeeded(asset);
        assertTrue(needed);
        assertEq(id, ID);
        assertEq(maxAge, 60, "PRM-038 default");
        assertEq(newest, 0, "nothing brought");
    }

    /// @custom:spec PRC-111 extra
    /// @custom:spec PRC-112 extra
    function test_OldPrimary_ConfirmingReading_Priced() public {
        _oldPrimary();
        _reading(100_50000000, 0, block.timestamp);
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE), "the reading confirms; it never supplies the price");
        (bool needed,,,) = g.crossCheckNeeded(asset);
        assertFalse(needed);
    }

    /// @custom:spec PRC-111 extra
    function test_ReadingTooOld_DoesNotConfirm() public {
        _oldPrimary();
        _reading(P100, 0, block.timestamp - 61);
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
    }

    /// @custom:spec PRC-111 extra
    function test_ReadingTooUnsure_DoesNotConfirm() public {
        _oldPrimary();
        _reading(P100, 2e8, block.timestamp); // 2% > the 1% bound
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
    }

    /// @custom:spec PRC-111 unit
    function test_NonPositiveReading_DoesNotConfirm() public {
        _oldPrimary();
        _reading(0, 0, block.timestamp);
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
    }

    function test_StableAnswerOnItsPeg_IsExempt() public {
        feed.setRound(1e8, block.timestamp - 70 minutes); // $1.00
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, 1e8);
    }

    // ─── PRC-111: a counting reading that differs ────────────────────────

    /// @custom:spec PRC-111 extra
    function test_DifferingFreshReading_RefusesAtAnyAge() public {
        _primaryAge(1 minutes);
        _reading(120e8, 0, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPrice(asset);
        assertEq(uint8(_status()), uint8(IPriceGuard.PriceStatus.Divergent));
    }

    /// @custom:spec PRC-114 extra
    function test_DifferingReading_NoCloseOutWaitEverLetsItThrough() public {
        _oldPrimary();
        g.noteCrossCheckWait(asset);
        vm.warp(block.timestamp + 61 minutes);
        _oldPrimary();
        _reading(120e8, 0, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPriceCloseOut(asset);
    }

    /// @notice No silence can be announced while a differing reading counts
    ///         (PRC-114): the announcement is refused, so no wait starts.
    /// @custom:spec PRC-114 extra
    function test_Divergence_AnnouncementRefusedWhileItCounts() public {
        _oldPrimary();
        _reading(120e8, 0, block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.CrossCheckWaitNotAllowed.selector, asset));
        g.noteCrossCheckWait(asset);
        assertEq(g.crossCheckState(asset).waitNotedAt, 0, "no wait started");
    }

    /// @notice A removal under its wait lifts the refusal of a source that
    ///         would have disagreed (PRC-114, PRC-122); the ordinary read is
    ///         priced again.
    /// @custom:spec PRC-122 extra
    /// @custom:spec PRC-114 extra
    function test_Removal_LiftsADifferingReading() public {
        _primaryAge(1 minutes);
        _reading(120e8, 0, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPrice(asset);
        uint64 at = _proposeRemoval();
        vm.warp(at);
        // Still differing, freshly read, the instant the removal is due.
        _primaryAge(1 minutes);
        _reading(120e8, 0, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPrice(asset);
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE));
    }

    /// @custom:spec PRC-111 extra
    function test_OlderReadingNeverDisplacesNewer() public {
        _oldPrimary();
        _reading(P100, 0, block.timestamp);
        // A diverging reading published earlier is brought after: dropped.
        _reading(200e8, 0, block.timestamp - 5);
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE));
        IPriceGuard.CrossCheckState memory st = g.crossCheckState(asset);
        assertEq(st.reading, uint256(PRICE), "the newer reading stands");
    }

    // ─── The mute and the removal ────────────────────────────────────────

    /// @custom:spec PRC-114 extra
    /// @custom:spec PRC-122 extra
    function test_Mute_DifferingReadingStillRefuses_PRC114() public {
        _primaryAge(1 minutes);
        _reading(120e8, 0, block.timestamp);
        g.muteCrossCheck(asset);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPrice(asset);
    }

    /// @custom:spec PRC-122 unit
    function test_Mute_DoesNotLiftTheNeed() public {
        g.muteCrossCheck(asset);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
        // A muted cross-check's differing reading confirms nothing, and
        // still refuses.
        _reading(120e8, 0, block.timestamp);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPrice(asset);
    }

    /// @custom:spec PRC-112 extra
    /// @custom:spec PRC-122 extra
    function test_Mute_ReadingStillConfirms() public {
        g.muteCrossCheck(asset);
        _oldPrimary();
        _reading(P100, 0, block.timestamp);
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE));
    }

    function test_Mute_OwnerOrGuardianOnly_UnmuteWaitsTheDelay() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.NotOwnerOrGuardian.selector, makeAddr("stranger")));
        g.muteCrossCheck(asset);
        vm.expectEmit(address(g));
        emit PriceGuardState.CrossCheckMuted(asset, address(this));
        g.muteCrossCheck(asset);
        // A second mute changes nothing and announces nothing.
        vm.recordLogs();
        g.muteCrossCheck(asset);
        assertEq(vm.getRecordedLogs().length, 0, "a repeated mute is silent");
        assertTrue(g.crossCheckMuted(asset));
        _set(PriceGuardState.Kind.CrossCheckEnabled, _w(asset), bytes32(uint256(1)));
        assertFalse(g.crossCheckMuted(asset));
    }

    /// @custom:spec PRC-112 extra
    function test_Removal_LiftsTheNeed() public {
        uint64 at = _proposeRemoval();
        vm.warp(at);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE));
    }

    // ─── PRC-213: the removal's own wait, its cancel, its reach ──────────

    /// @dev The owner proposes removing the asset's cross-check; returns
    ///      when it may be carried out.
    function _proposeRemoval() internal returns (uint64 at) {
        g.proposeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset), bytes32(0));
        (, uint256 when) = g.pendingChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        // safe: a timestamp.
        // forge-lint: disable-next-line(unsafe-typecast)
        at = uint64(when);
    }

    /// @notice A removal waits its own fixed 48 hours (PRM-040), not the
    ///         guard's delay, which is raised here past it: one second
    ///         before, it is refused and the reading is still needed; at the
    ///         wait's end it is carried out. The proposal is announced with
    ///         the asset and the time it may be carried out, which the
    ///         notice to an open loan's parties is built from.
    /// @custom:spec PRC-213 unit
    function test_Removal_WaitsItsOwnFixedTime_NotTheDelay() public {
        g.raiseDelay(10 days);
        uint64 at = uint64(vm.getBlockTimestamp()) + 48 hours;
        vm.expectEmit(address(g));
        emit PriceGuardState.ChangeProposed(PriceGuardState.Kind.CrossCheckFeed, _w(asset), bytes32(0), at);
        assertEq(_proposeRemoval(), at, "48 hours, not the delay");
        vm.warp(at - 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                PriceGuardState.NotReady.selector, PriceGuardState.Kind.CrossCheckFeed, _w(asset), at
            )
        );
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
        vm.warp(at);
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        _oldPrimary();
        (uint256 p,) = g.getAssetPrice(asset);
        assertEq(p, uint256(PRICE));
    }

    /// @notice A restore of a removed cross-check waits the guard's delay
    ///         (PRM-039), not the removal's 48 hours.
    /// @custom:spec PRC-213 unit
    function test_Restore_WaitsTheDelay() public {
        vm.warp(_proposeRemoval());
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        _primaryAge(1 minutes);
        assertEq(g.crossCheckState(asset).feedId, bytes32(0), "removed");
        g.raiseDelay(10 days);
        g.proposeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset), ID);
        (, uint256 when) = g.pendingChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        assertEq(when, vm.getBlockTimestamp() + 10 days);
    }

    /// @notice The guardian may cancel a removal until it is carried out:
    ///         the need for a reading stays.
    /// @custom:spec PRC-213 unit
    function test_Removal_GuardianCancels() public {
        address guard_ = makeAddr("guardian");
        g.setGuardian(guard_);
        uint64 at = _proposeRemoval();
        vm.warp(at); // due, not carried out
        vm.prank(guard_);
        g.cancelChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        vm.expectRevert(
            abi.encodeWithSelector(
                PriceGuardState.NothingPending.selector, PriceGuardState.Kind.CrossCheckFeed, _w(asset)
            )
        );
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);
    }

    /// @notice A removal reaches every price version at once: a read pinned
    ///         to the version before it no longer needs a reading.
    /// @custom:spec PRC-213 unit
    function test_Removal_ReachesEveryPriceVersion() public {
        vm.mockCall(address(registry), abi.encodeWithSelector(bytes4(0x900cf0cf)), abi.encode(uint256(1)));
        uint64 before = g.epoch();
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceAt(asset, before, 1);
        uint64 at = _proposeRemoval();
        vm.warp(at);
        g.executeChange(PriceGuardState.Kind.CrossCheckFeed, _w(asset));
        assertGt(g.epoch(), before, "a new version");
        _oldPrimary();
        (uint256 p,) = g.getAssetPriceAt(asset, before, 1);
        assertEq(p, uint256(PRICE), "the older version reads no cross-check");
    }

    // ─── Rule set B: the announced silence, close-outs only ─────────────

    /// @custom:spec PRC-113 unit
    function test_Wait_NotAllowedWhileNoReadingIsNeeded() public {
        _primaryAge(1 minutes);
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.CrossCheckWaitNotAllowed.selector, asset));
        g.noteCrossCheckWait(asset);
    }

    /// @custom:spec PRC-113 extra
    function test_Wait_NotAllowedWhileAReadingCounts() public {
        _oldPrimary();
        _reading(P100, 0, block.timestamp); // counts and confirms: nothing to announce
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.CrossCheckWaitNotAllowed.selector, asset));
        g.noteCrossCheckWait(asset);
    }

    /// @custom:spec PRC-113 extra
    /// @custom:spec PRC-115 extra
    function test_Wait_CloseOutProceedsAfterOneWait_NotBefore_NotAfterTwo() public {
        _oldPrimary();
        uint64 t = uint64(block.timestamp);
        vm.expectEmit(address(g));
        emit PriceGuardState.CrossCheckWaitNoted(asset, ID, t, t + 1 hours, t + 2 hours);
        g.noteCrossCheckWait(asset);

        vm.warp(t + 1 hours - 1);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);

        vm.warp(t + 1 hours);
        _oldPrimary();
        (uint256 p,) = g.getAssetPriceCloseOut(asset);
        assertEq(p, uint256(PRICE), "a close-out may use the primary alone");
        // New borrowing and withdrawals read the ordinary answer: never.
        vm.expectRevert(_needed());
        g.getAssetPrice(asset);

        vm.warp(t + 2 hours);
        _oldPrimary();
        g.getAssetPriceCloseOut(asset);

        vm.warp(t + 2 hours + 1);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
    }

    /// @custom:spec PRC-113 extra
    function test_Wait_ValidReadingAfterTheNoticeVoidsIt() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        _reading(P100, 0, t + 10);
        vm.warp(t + 1 hours + 1);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
        // The silence may be announced again, from now.
        g.noteCrossCheckWait(asset);
        assertEq(g.crossCheckWaitAt(asset), block.timestamp);
    }

    /// @notice Any reading published at or after the notice ends the
    ///         announcement (PRC-113: "the cross-check has published nothing
    ///         since the announcement"), an unsure one included: the close-out
    ///         is refused, and the silence may be announced again from now.
    /// @custom:spec PRC-113 unit
    function test_Wait_InvalidReadingAfterTheNoticeEndsIt() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        _reading(P100, 50e8, t + 10); // far too unsure to confirm anything
        vm.warp(t + 1 hours);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
        g.noteCrossCheckWait(asset);
        assertEq(g.crossCheckWaitAt(asset), block.timestamp, "announced again, from now");
    }

    /// @notice Codex #4405 r3: a counting reading after the notice ends the
    ///         announcement, and a newer unsure reading does not revive it.
    ///         Here the counting reading differs; the unsure one that replaces
    ///         it must not let a close-out through on the primary alone.
    /// @custom:spec PRC-113 extra
    /// @custom:spec PRC-114 extra
    function test_Wait_EndedAnnouncementIsNotRevivedByANewerUnsureReading() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        _reading(120e8, 0, t + 10); // counts and differs: ends the silence
        vm.warp(t + 1 hours);
        _oldPrimary();
        _reading(P100, 50e8, t + 1 hours); // newer, unsure: replaces it
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
        assertFalse(g.crossCheckState(asset).waitOpen, "no wait is open");
    }

    /// @notice The same when the reading after the notice confirmed.
    /// @custom:spec PRC-113 extra
    function test_Wait_ConfirmedThenUnsureReadingDoesNotReviveIt() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        _reading(P100, 0, t + 10); // counts and confirms
        vm.warp(t + 1 hours);
        _oldPrimary();
        _reading(P100, 50e8, t + 1 hours);
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
    }

    /// @notice Bringing the source's last stale reading again after the
    ///         notice cancels nothing: it was published before the notice.
    /// @custom:spec PRC-113 extra
    function test_Wait_ReplayedStaleReadingDoesNotCancelIt() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        _reading(P100, 0, t - 2 hours); // the source's last reading, stale
        g.noteCrossCheckWait(asset);
        _reading(P100, 0, t - 2 hours); // brought again
        _reading(P100, 0, t - 1 hours); // or an older-than-notice one
        vm.warp(t + 1 hours);
        _oldPrimary();
        (uint256 p,) = g.getAssetPriceCloseOut(asset);
        assertEq(p, uint256(PRICE), "the announcement stands");
    }

    /// @notice A reading after the notice that differs refuses (PRC-111),
    ///         and keeps refusing while it counts, wait or no wait.
    /// @custom:spec PRC-113 extra
    function test_Wait_DifferingReadingAfterTheNoticeRefuses() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        vm.warp(t + 1 hours);
        _oldPrimary();
        _reading(120e8, 0, t + 1 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                IPriceGuard.OracleCrossCheckDivergence.selector, asset, uint256(PRICE), uint256(120e8), 2000, 500
            )
        );
        g.getAssetPriceCloseOut(asset);
    }

    /// @notice The primary must still be inside its own feed's update
    ///         window: the wait never lets a stale primary through (PRC-113).
    /// @custom:spec PRC-113 extra
    function test_Wait_PrimaryOutsideItsWindow_Refused() public {
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        vm.warp(t + 1 hours);
        _primaryAge(30 days);
        vm.expectRevert();
        g.getAssetPriceCloseOut(asset);
    }

    /// @custom:spec PRC-113 unit
    function test_Wait_CannotBeRenotedWhileItStands() public {
        _oldPrimary();
        g.noteCrossCheckWait(asset);
        vm.warp(block.timestamp + 30 minutes);
        _oldPrimary();
        vm.expectRevert(abi.encodeWithSelector(PriceGuardState.CrossCheckWaitNotAllowed.selector, asset));
        g.noteCrossCheckWait(asset);
    }

    /// @custom:spec PRC-115 unit
    /// @custom:spec PRC-115 extra
    function test_Wait_TimeInASequencerOutageDoesNotCount() public {
        MockSequencerUptimeFeed seq = new MockSequencerUptimeFeed(0, block.timestamp - 3 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        _oldPrimary();
        uint256 t = vm.getBlockTimestamp(); // via-IR may re-read block.timestamp after a warp
        g.noteCrossCheckWait(asset);
        // The sequencer went down 5 minutes after the notice and came back up
        // 20 minutes after it. Both rounds are on the record: a feed with no
        // readable round before the latest counts the unread time as outage
        // too (PLT-091), which test_Wait_WalkBoundCountsUnreadHistoryAsOutage
        // covers on its own.
        vm.warp(t + 1 hours + 21 minutes); // past the recovery grace
        seq.setStatus(1, t + 5 minutes);
        seq.setStatus(0, t + 20 minutes);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
        // PRC-115: the outage window after the notice (its 15 minutes down
        // and its recovery grace) moves both waits later by its length.
        (uint256 downAt, uint256 windowEnd) = g.sequencerOutageWindow();
        assertEq(downAt, t + 5 minutes, "the window starts when the sequencer went down");
        uint256 shift = windowEnd - (t + 5 minutes);
        IPriceGuard.CrossCheckState memory st = g.crossCheckState(asset);
        assertEq(st.waitOpensAt, t + 1 hours + shift, "the first wait, outage time not counted");
        assertEq(st.waitClosesAt, t + 2 hours + shift, "the second wait too");
        vm.warp(t + 1 hours + shift);
        _oldPrimary();
        g.getAssetPriceCloseOut(asset);
        vm.warp(t + 2 hours + shift + 1);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
    }

    /// @notice An outage inside the second wait (PRC-115): the close-out
    ///         span already open closes later by the outage window's length,
    ///         so a close-out after the unshifted end is still priced and one
    ///         after the shifted end is refused.
    /// @custom:spec PRC-115 extra
    function test_Wait_OutageInsideTheSecondWait() public {
        MockSequencerUptimeFeed seq = new MockSequencerUptimeFeed(0, block.timestamp - 3 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        _oldPrimary();
        uint256 t = vm.getBlockTimestamp();
        g.noteCrossCheckWait(asset);
        vm.warp(t + 1 hours + 5 minutes);
        _oldPrimary();
        g.getAssetPriceCloseOut(asset); // inside the span, no outage yet
        // The sequencer goes down 10 minutes into the span and is back up 20
        // minutes into it; both rounds are on the record (see
        // test_Wait_TimeInASequencerOutageDoesNotCount).
        vm.warp(t + 1 hours + 20 minutes);
        seq.setStatus(1, t + 1 hours + 10 minutes);
        seq.setStatus(0, t + 1 hours + 20 minutes);
        (uint256 downAt, uint256 windowEnd) = g.sequencerOutageWindow();
        assertEq(downAt, t + 1 hours + 10 minutes, "the window starts when the sequencer went down");
        uint256 shift = windowEnd - (t + 1 hours + 10 minutes);
        assertGt(shift, 0);
        // At the shifted end (an instant past the unshifted one), with a
        // primary older than the general limit but answered after the
        // sequencer came back: still priced; one second later, refused.
        vm.warp(t + 2 hours + shift);
        _primaryAge(61 minutes);
        IPriceGuard.CrossCheckState memory st = g.crossCheckState(asset);
        assertEq(st.waitClosesAt, t + 2 hours + shift, "the second wait, outage time not counted");
        assertGt(block.timestamp, windowEnd, "checked after the outage window");
        (uint256 p,) = g.getAssetPriceCloseOut(asset);
        assertEq(p, uint256(PRICE));
        vm.warp(t + 2 hours + shift + 1);
        _primaryAge(61 minutes);
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
    }

    /// @notice Two outages after the notice (PRC-115): the waits move later by
    ///         the time in BOTH outage windows, not by the latest one alone.
    ///         Each window runs from the round that went down through an
    ///         hour's recovery grace after the round that came back: 5 to 70
    ///         minutes and 90 to 160 minutes after the notice, 135 minutes in
    ///         all, where the latest window alone is 70.
    /// @custom:spec PRC-115 extra
    function test_Wait_EveryOutageSinceTheNoticeCounts() public {
        uint256 t = vm.getBlockTimestamp();
        MockSequencerUptimeFeed seq = new MockSequencerUptimeFeed(0, t - 3 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        _oldPrimary();
        g.noteCrossCheckWait(asset);
        vm.warp(t + 3 hours);
        seq.setStatus(1, t + 5 minutes);
        seq.setStatus(0, t + 10 minutes);
        seq.setStatus(1, t + 90 minutes);
        seq.setStatus(0, t + 100 minutes);
        _oldPrimary();
        IPriceGuard.CrossCheckState memory st = g.crossCheckState(asset);
        assertEq(st.waitOpensAt, t + 1 hours + 135 minutes, "the first wait, both outages not counted");
        assertEq(st.waitClosesAt, t + 2 hours + 135 minutes, "the second wait too");
        // Under the latest window alone the span would be open now.
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
        vm.warp(t + 1 hours + 135 minutes);
        _oldPrimary();
        g.getAssetPriceCloseOut(asset);
        vm.warp(t + 2 hours + 135 minutes + 1);
        _oldPrimary();
        vm.expectRevert(_needed());
        g.getAssetPriceCloseOut(asset);
    }

    /// @notice More rounds after the notice than the walk reads (PRC-115):
    ///         the time from the notice to the oldest round read counts as
    ///         outage, so the wait opens later than the exact total, never
    ///         sooner. Four outages, a minute each, from 1 to 8 minutes after
    ///         the notice: the walk reads the six newest rounds, down at 3
    ///         minutes the oldest, so the counted block runs from the notice
    ///         to 68 minutes (the last recovery grace), where the exact union
    ///         starts at 1 minute.
    /// @custom:spec PRC-115 extra
    function test_Wait_WalkBoundCountsUnreadHistoryAsOutage() public {
        uint256 t = vm.getBlockTimestamp();
        MockSequencerUptimeFeed seq = new MockSequencerUptimeFeed(0, t - 3 hours);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        _oldPrimary();
        g.noteCrossCheckWait(asset);
        vm.warp(t + 2 hours);
        for (uint256 i; i < 4; ++i) {
            seq.setStatus(1, t + (2 * i + 1) * 1 minutes);
            seq.setStatus(0, t + (2 * i + 2) * 1 minutes);
        }
        _oldPrimary();
        IPriceGuard.CrossCheckState memory st = g.crossCheckState(asset);
        assertEq(st.waitOpensAt, t + 1 hours + 68 minutes, "unread history counted as outage");
    }

    /// @custom:spec PRC-115 unit
    function test_Wait_NotAllowedDuringAnOutage() public {
        MisbehavingPriceSource seq = new MisbehavingPriceSource(0, block.timestamp - 10 minutes, 0);
        LibTestPriceGuard.setAddressOn(g, PriceGuardState.Kind.SequencerFeed, address(seq));
        _oldPrimary();
        vm.expectRevert(); // the primary itself is refused in the recovery grace
        g.noteCrossCheckWait(asset);
    }

    function test_Wait_StateViewReportsTheWindow() public {
        _oldPrimary();
        uint64 t = uint64(block.timestamp);
        IPriceGuard.CrossCheckState memory st = g.crossCheckState(asset);
        assertTrue(st.needed && st.waitNoteable && !st.waitOpen);
        g.noteCrossCheckWait(asset);
        vm.warp(t + 1 hours);
        _oldPrimary();
        st = g.crossCheckState(asset);
        assertEq(st.waitNotedAt, t);
        assertEq(st.waitOpensAt, t + 1 hours);
        assertEq(st.waitClosesAt, t + 2 hours);
        assertTrue(st.waitOpen && !st.waitNoteable);
    }

    // ─── Divergence hold events ──────────────────────────────────────────

    /// @custom:spec PRC-114 extra
    function test_DivergenceHold_StartsContinuesEnds() public {
        _primaryAge(1 minutes);
        _reading(120e8, 0, block.timestamp);
        uint64 t = uint64(block.timestamp);
        vm.expectEmit(address(g));
        emit PriceGuardState.CrossCheckDivergenceHeld(asset, t, uint256(PRICE), 120e8, 2000, false);
        g.noteCrossCheckDivergence(asset);

        vm.warp(t + 30);
        _primaryAge(1 minutes);
        vm.expectEmit(address(g));
        emit PriceGuardState.CrossCheckDivergenceHeld(asset, t, uint256(PRICE), 120e8, 2000, false);
        g.noteCrossCheckDivergence(asset);

        _reading(P100, 0, block.timestamp);
        vm.expectEmit(address(g));
        emit PriceGuardState.CrossCheckDivergenceEnded(asset, t);
        g.noteCrossCheckDivergence(asset);
        assertEq(g.crossCheckDivergentSince(asset), 0);
    }

    // ─── Settings ────────────────────────────────────────────────────────

    function test_Settings_Bounded() public {
        vm.expectRevert();
        g.proposeChange(PriceGuardState.Kind.CrossCheckReadingMaxAge, 0, bytes32(uint256(61)));
        vm.expectRevert();
        g.proposeChange(PriceGuardState.Kind.CrossCheckWaitCap, 0, bytes32(uint256(29 minutes)));
        vm.expectRevert();
        g.proposeChange(PriceGuardState.Kind.CrossCheckWaitCap, 0, bytes32(uint256(6 hours + 1)));
        vm.expectRevert();
        g.proposeChange(PriceGuardState.Kind.CrossCheckNeedAfter, 0, bytes32(uint256(2 hours + 1)));
        vm.expectRevert();
        g.proposeChange(PriceGuardState.Kind.CrossCheckFeed, 0, ID);
        _set(PriceGuardState.Kind.CrossCheckWaitCap, 0, bytes32(uint256(30 minutes)));
        _oldPrimary();
        uint256 t = block.timestamp;
        g.noteCrossCheckWait(asset);
        vm.warp(t + 30 minutes);
        _oldPrimary();
        g.getAssetPriceCloseOut(asset);
    }

    function test_FeedChange_IsAPriceSetting() public {
        uint64 before = g.epoch();
        _set(PriceGuardState.Kind.CrossCheckFeed, _w(asset), bytes32("OTHER"));
        assertEq(g.epoch(), before + 1, "a new version");
    }
}
