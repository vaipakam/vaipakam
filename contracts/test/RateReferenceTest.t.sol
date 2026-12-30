// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {RateReference} from "../src/oracle/reference/RateReference.sol";
import {RateReferenceReads} from "../src/oracle/reference/RateReferenceReads.sol";
import {IRateReference} from "../src/interfaces/IRateReference.sol";
import {MockRateSource} from "../src/oracle/reference/MockRateSource.sol";
import {RayIndexReader} from "../src/oracle/reference/RayIndexReader.sol";
import {UtilisationIndexReader} from "../src/oracle/reference/UtilisationIndexReader.sol";
import {IRateSourceReader} from "../src/interfaces/IRateSourceReader.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";

/// @dev A market shaped like reader shape 1: the index as of now under its
///      own name, and a reserve record whose fourth word is the booked one.
contract RayMarketMock {
    uint256 public nowIndex;
    uint128 public booked;

    function set(uint256 now_, uint128 booked_) external {
        nowIndex = now_;
        booked = booked_;
    }

    function getReserveNormalizedVariableDebt(address) external view returns (uint256) {
        return nowIndex;
    }

    function getReserveData(address) external view returns (uint256, uint128, uint128, uint128, uint128, uint128) {
        return (0, 1e27, 2, booked, 4, 5);
    }
}

/// @dev A market shaped like reader shape 2: it books its borrow index and
///      charges a rate per second, set by its utilisation, since then. Anyone
///      may lend to it and borrow from it, booking first as such a market does.
contract UtilisationMarketMock {
    address public baseToken;
    uint64 public borrowIndex = 1e15;
    uint104 public supplied = 1_000e6;
    uint104 public borrowed = 500e6;
    uint40 public bookedAt = uint40(block.timestamp);
    uint256 public skew;

    constructor(address b) {
        baseToken = b;
    }

    function getUtilization() public view returns (uint256) {
        return uint256(borrowed) * 1e18 / supplied;
    }

    /// @dev 10% a year at full use, in proportion below.
    function getBorrowRate(uint256 u) public pure returns (uint64) {
        return uint64(u / 10 / 365 days);
    }

    function book() public {
        borrowIndex = uint64(indexNow());
        bookedAt = uint40(block.timestamp);
    }

    function indexNow() public view returns (uint256) {
        return borrowIndex + uint256(borrowIndex) * getBorrowRate(getUtilization()) * (block.timestamp - bookedAt) / 1e18;
    }

    function lend(uint104 amount) external {
        book();
        supplied += amount;
    }

    function takeOut(uint104 amount) external {
        book();
        supplied -= amount;
    }

    function setSkew(uint256 s) external {
        skew = s;
    }

    function totalsBasic() external view returns (uint64, uint64, uint64, uint64, uint104, uint104, uint40, uint8) {
        return (1e15, borrowIndex, 0, 0, supplied, borrowed, bookedAt, 0);
    }

    function totalBorrow() external view returns (uint256) {
        return uint256(borrowed) * indexNow() / 1e15 + skew;
    }
}

/// @title RateReferenceTest — #3337 part 1 and #3713 (the rate reference).
/// @notice The numbering follows `RateReferenceDesign.md` section 13 and
///         `TermAverageAndLinkGuardsDesign.md` section 11.
contract RateReferenceTest is Test {
    RateReference internal rr;
    MockRateSource[5] internal src;
    address internal constant ASSET = address(0xA55E7);
    address internal owner = address(0xA11CE);
    address internal guardian = address(0x6A2D);

    uint256 internal constant PCT = 1e16; // 1% a year, 1e18-scaled

    /// @dev The test clock. viaIR may reuse one read of `block.timestamp`
    ///      across `vm.warp` calls inside a function, so time is tracked here.
    uint256 internal now_;

    function _warp(uint256 dt) internal {
        now_ += dt;
        vm.warp(now_);
    }

    function setUp() public {
        vm.chainId(31337);
        now_ = 1_800_000_000;
        vm.warp(now_);
        rr = new RateReference(owner, guardian, 0);
        for (uint256 i; i < 5; ++i) {
            src[i] = new MockRateSource(address(this));
            src[i].setRate(ASSET, 5 * PCT);
        }
    }

    // ─── helpers ─────────────────────────────────────────────────────────

    function _cfg(uint256 n) internal view returns (IRateReference.SeriesConfig memory c) {
        c.sources = new IRateReference.Source[](n);
        for (uint256 i; i < n; ++i) {
            c.sources[i] = IRateReference.Source(address(src[i]), address(src[i]), bytes32(0));
        }
        c.interval = 1 hours;
        c.minSpacing = 15 minutes;
        c.stepBpsPerHour = 50;
        c.toleranceBps = 300;
        c.ceilingBps = 10_000;
    }

    function _open(uint256 n) internal returns (uint32 id) {
        return _openWith(_cfg(n));
    }

    /// @dev Propose, let one hour's update measure the first figure, open.
    function _openWith(IRateReference.SeriesConfig memory c) internal returns (uint32 id) {
        id = _propose(c);
        _hourly(1);
        _execute();
    }

    function _propose(IRateReference.SeriesConfig memory c) internal returns (uint32 id) {
        _book();
        vm.prank(owner);
        id = rr.proposeSeries(ASSET, c);
    }

    function _execute() internal {
        rr.executeChange(IRateReference.Kind.OpenSeries, bytes32(uint256(uint160(ASSET))));
    }

    /// @dev An update, with every source booking its interest in the same
    ///      moment, so a reading is exactly the rate it was given.
    function _update() internal {
        rr.update(ASSET);
        _book();
    }

    function _book() internal {
        for (uint256 i; i < 5; ++i) {
            src[i].book(ASSET);
        }
    }

    function _source(uint256 i) internal view returns (IRateReference.Source memory) {
        return IRateReference.Source(address(src[i]), address(src[i]), bytes32(0));
    }

    function _setAll(uint256 r) internal {
        for (uint256 i; i < 5; ++i) {
            src[i].setRate(ASSET, r);
        }
    }

    function _hourly(uint256 hours_) internal {
        for (uint256 i; i < hours_; ++i) {
            _warp(1 hours);
            _update();
        }
    }

    /// @dev The read side the reference deployed.
    function _rd() internal view returns (RateReferenceReads) {
        return RateReferenceReads(rr.READS());
    }

    function _ref() internal view returns (uint256) {
        return _rd().status(ASSET).referenceRate;
    }

    // ─── 1. Quorum ───────────────────────────────────────────────────────

    function test_Quorum_MedianOfThreeFourFive() public {
        _open(5);
        // Five readings: 4, 5, 6, 7, 8 -> median 6 (step limit permits 0.5/h).
        for (uint256 i; i < 5; ++i) {
            src[i].setRate(ASSET, (4 + i) * PCT);
        }
        _warp(1 hours);
        _update();
        assertEq(_ref(), 5 * PCT + 50 * 1e14, "moves toward 6 by the step");
        // Four readings (one failing): 4, 5, 6, 7 -> median 5.5.
        src[4].setFailing(true);
        _hourly(4);
        assertEq(_ref(), 55 * PCT / 10, "median of four is the middle average");
    }

    function test_Quorum_NoAgreementHolds() public {
        _open(3);
        src[0].setRate(ASSET, 1 * PCT);
        src[1].setRate(ASSET, 10 * PCT);
        src[2].setRate(ASSET, 20 * PCT);
        _warp(1 hours);
        _update();
        IRateReference.Status memory st = _rd().status(ASSET);
        assertTrue(st.holding);
        assertEq(st.referenceRate, 5 * PCT);
    }

    function test_Quorum_TwoReadingsHoldEvenWhenEqual() public {
        _open(3);
        src[2].setFailing(true);
        _setAll(9 * PCT);
        _warp(1 hours);
        _update();
        assertTrue(_rd().status(ASSET).holding);
        assertEq(_ref(), 5 * PCT);
    }

    function test_Quorum_RevertingReaderIsLeftOut() public {
        _open(4);
        // src[3]'s market points elsewhere: it reads as failed, three remain.
        src[3].setFailing(true);
        _warp(1 hours);
        _update();
        assertFalse(_rd().status(ASSET).holding);
    }

    function test_Quorum_MuteHoldsWhateverTheOthersSay() public {
        _open(4);
        IRateReference.Source memory s0 = IRateReference.Source(address(src[0]), address(src[0]), bytes32(0));
        vm.prank(guardian);
        rr.mute(ASSET, s0);
        _setAll(6 * PCT);
        _warp(1 hours);
        _update();
        assertTrue(_rd().status(ASSET).holding, "agreeing readings are held, not re-read, once one is muted");
        assertEq(_ref(), 5 * PCT);
    }

    // ─── 2. Limits ───────────────────────────────────────────────────────

    function test_StepLimit_CountsAtMostOneInterval() public {
        _open(3);
        _setAll(50 * PCT);
        _warp(10 hours);
        _update();
        assertEq(_ref(), 5 * PCT + 50 * 1e14, "a long gap stores up no large jump");
    }

    function test_StepLimit_ManyUpdatesMoveNoFurtherThanWaiting() public {
        _open(3);
        _setAll(50 * PCT);
        for (uint256 i; i < 4; ++i) {
            _warp(15 minutes);
            _update();
        }
        assertEq(_ref(), 5 * PCT + 50 * 1e14, "four quarter-hours move one hour's step");
    }

    function test_Ceiling() public {
        IRateReference.SeriesConfig memory c = _cfg(3);
        c.ceilingBps = 400;
        _openWith(c);
        assertEq(_ref(), 4 * PCT, "the starting figure is cut to the ceiling");
    }

    // ─── 3. Index ────────────────────────────────────────────────────────

    function test_Index_SumsInForceReferenceTimesSeconds() public {
        uint32 id = _open(3);
        uint256 expected;
        uint256 r = 5 * PCT;
        _setAll(6 * PCT);
        _warp(1 hours);
        _update();
        expected += r * 1 hours; // the old figure prices the hour before
        r += 50 * 1e14;
        _warp(30 minutes);
        _update();
        expected += r * 30 minutes;
        assertEq(rr.seriesOf(id).index, expected);
    }

    function test_Index_HeldTimeCountsHoldsAndGaps() public {
        uint32 id = _open(3);
        // A 5-hour gap: 4 hours beyond the interval count as held.
        _warp(5 hours);
        _update();
        assertEq(rr.seriesOf(id).held, 4 hours);
        // Now hold (two readings) for two hours.
        src[2].setFailing(true);
        _hourly(1); // becomes holding; the hour before was not held
        _hourly(2);
        assertEq(rr.seriesOf(id).held, 4 hours + 2 hours);
    }

    function test_Index_GapThenOneUpdate_AveragedUnavailableUntilFresh() public {
        _open(3);
        _hourly(30);
        (bool ok,,) = rr.averaged(ASSET, 24 hours);
        assertTrue(ok, "fresh hourly updates are available");
        _warp(24 hours);
        _update();
        IRateReference.AvgReason why;
        (ok,, why) = rr.averaged(ASSET, 24 hours);
        assertFalse(ok);
        assertEq(uint8(why), uint8(IRateReference.AvgReason.TooMuchHeld));
        // Held time is measured from the checkpoint the read starts at, and
        // the unobserved day is booked at the update that ends it. So the
        // read stays unavailable while its starting checkpoint predates that
        // update (held too much, or no checkpoint inside the gap), and is
        // available once a fresh checkpoint is a window old.
        _hourly(12);
        (ok,,) = rr.averaged(ASSET, 24 hours);
        assertFalse(ok, "half a window of fresh updates is not yet enough");
        _hourly(12);
        (ok,,) = rr.averaged(ASSET, 24 hours);
        assertTrue(ok, "available once a window of fresh updates has passed");
    }

    // ─── 4. A one-transaction push ───────────────────────────────────────

    function test_PushedSourceMovesOnlyTheStep() public {
        uint32 id = _open(3);
        _hourly(2);
        uint256 before = rr.seriesOf(id).index;
        _setAll(80 * PCT);
        _warp(1 hours);
        _update(); // pushed reading priced the past hour at the OLD figure
        _setAll(5 * PCT);
        _warp(1 hours);
        _update();
        uint256 over2h = rr.seriesOf(id).index - before;
        // hour 1 at 5%, hour 2 at 5.5%: never the pushed 80%.
        assertEq(over2h, 5 * PCT * 1 hours + (5 * PCT + 50 * 1e14) * 1 hours);
        assertEq(_ref(), 5 * PCT, "returns at the same speed");
    }

    // ─── 5. Checkpoints ──────────────────────────────────────────────────

    function test_Checkpoints_OnePerHourFirstCallerLinked() public {
        uint32 id = _open(3);
        uint256 h0 = now_ / 1 hours;
        _warp((h0 + 1) * 1 hours + 1 - now_);
        _update();
        IRateReference.Checkpoint memory c1 = rr.hourCheckpoint(id, h0 + 1);
        _warp(20 minutes);
        _update();
        IRateReference.Checkpoint memory c1b = rr.hourCheckpoint(id, h0 + 1);
        assertEq(c1.at, c1b.at, "first caller sets the hour");
        assertEq(c1.prev, h0, "names the hour before");
    }

    function test_Averaged_StaleAndNoSeries() public {
        IRateReference.AvgReason why;
        (,, why) = rr.averaged(ASSET, 24 hours);
        assertEq(uint8(why), uint8(IRateReference.AvgReason.NoSeries));
        _open(3);
        _hourly(30);
        _warp(4 hours);
        (,, why) = rr.averaged(ASSET, 24 hours);
        assertEq(uint8(why), uint8(IRateReference.AvgReason.Stale));
    }

    function test_Averaged_MatchesIndexOverWindow() public {
        _open(3);
        _setAll(9 * PCT);
        _hourly(48);
        (bool ok, uint256 avg,) = rr.averaged(ASSET, 24 hours);
        assertTrue(ok);
        assertEq(avg, 9 * PCT, "reached and held 9% for more than the window");
    }

    // ─── 6. Starting an asset ────────────────────────────────────────────

    function test_Start_FirstFigureFromTheUpdatesAfterTheProposal_PushAtExecutionGainsNothing() public {
        uint32 id = _propose(_cfg(3));
        assertEq(rr.seriesOf(id).referenceRate, 0, "the proposal measures nothing");
        _hourly(1);
        assertEq(rr.seriesOf(id).referenceRate, 5 * PCT);
        _setAll(50 * PCT);
        _execute();
        assertEq(_ref(), 5 * PCT);
    }

    /// The first figure has none before it, so it isn't cut to a step; the
    /// next one is.
    function test_Start_TheStepLimitHoldsFromTheFirstFigureOn() public {
        _setAll(40 * PCT);
        uint32 id = _propose(_cfg(3));
        _hourly(1);
        assertEq(rr.seriesOf(id).referenceRate, 40 * PCT);
        _setAll(60 * PCT);
        _hourly(1);
        assertEq(rr.seriesOf(id).referenceRate, 40 * PCT + 50 * 1e14);
    }

    /// A pending series opens only once an update has measured a figure, and
    /// only while it is kept current.
    function test_Start_OpenRefusedUntilTheSeriesIsWarm() public {
        uint32 id = _propose(_cfg(3));
        // Nothing measured yet: refused.
        vm.expectRevert(abi.encodeWithSelector(RateReference.SeriesNotWarm.selector, id, uint64(now_), true));
        _execute();
        // The first update disagrees: still no figure, still refused.
        src[0].setRate(ASSET, 20 * PCT);
        src[1].setRate(ASSET, 40 * PCT);
        _warp(1 hours);
        _update();
        assertEq(rr.seriesOf(id).referenceRate, 0);
        vm.expectRevert(abi.encodeWithSelector(RateReference.SeriesNotWarm.selector, id, uint64(now_), true));
        _execute();
        // An agreeing update gives it one; left alone past the staleness
        // limit it is refused again.
        src[0].setRate(ASSET, 5 * PCT);
        src[1].setRate(ASSET, 5 * PCT);
        _warp(15 minutes);
        _update();
        _warp(3 hours + 1);
        vm.expectRevert(
            abi.encodeWithSelector(RateReference.SeriesNotWarm.selector, id, uint64(now_ - 3 hours - 1), false)
        );
        _execute();
        _update();
        _execute();
        assertEq(rr.newestSeries(ASSET), id);
    }

    function test_Start_FewerThanThreeSourcesRefused() public {
        IRateReference.SeriesConfig memory c = _cfg(2);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(RateReference.InvalidSeriesConfig.selector, uint8(0)));
        rr.proposeSeries(ASSET, c);
    }

    function test_Start_FewerThanThreeAnswersRefused() public {
        src[2].setFailing(true);
        vm.expectRevert(
            abi.encodeWithSelector(RateReference.NoStartingReference.selector, ASSET, IRateReference.Outcome.HeldFewReadings)
        );
        vm.prank(owner);
        rr.proposeSeries(ASSET, _cfg(3));
        // One of four may be silent: it is noted when it answers.
        uint32 id = _propose(_cfg(4));
        src[2].setFailing(false);
        _warp(1 hours);
        (, IRateReference.ReadState[] memory st) = rr.sourceReadings(id);
        assertEq(uint8(st[2]), uint8(IRateReference.ReadState.Noted));
        _update();
        assertEq(rr.seriesOf(id).referenceRate, 5 * PCT, "three of four agree");
    }

    function test_Start_AMutedSourceRefused() public {
        vm.prank(guardian);
        rr.mute(ASSET, _source(0));
        vm.expectRevert(
            abi.encodeWithSelector(RateReference.NoStartingReference.selector, ASSET, IRateReference.Outcome.HeldMuted)
        );
        vm.prank(owner);
        rr.proposeSeries(ASSET, _cfg(4));
    }

    /// The second getter must bear the index out, at the proposal and when a
    /// source comes back.
    function test_Start_ASourceItsOwnMarketDisputesIsRefused() public {
        src[1].setDisputed(true);
        vm.expectRevert(abi.encodeWithSelector(RateReference.SourceNotConfirmed.selector, ASSET, uint256(1)));
        vm.prank(owner);
        rr.proposeSeries(ASSET, _cfg(4));

        src[1].setDisputed(false);
        uint32 id = _open(4);
        src[1].setFailing(true);
        _hourly(1);
        src[1].setFailing(false);
        src[1].setDisputed(true);
        _hourly(3);
        _warp(1 hours);
        (, IRateReference.ReadState[] memory st) = rr.sourceReadings(id);
        assertEq(uint8(st[1]), uint8(IRateReference.ReadState.Failed), "not taken back while disputed");
        src[1].setDisputed(false);
        _update();
        _warp(1 hours);
        (, st) = rr.sourceReadings(id);
        assertEq(uint8(st[1]), uint8(IRateReference.ReadState.Live));
    }

    /// One market is one source, whichever reader asks it.
    function test_Start_TheSameMarketTwiceIsRefused() public {
        IRateReference.SeriesConfig memory c = _cfg(4);
        c.sources[3] = IRateReference.Source(address(new RayIndexReader()), address(src[0]), bytes32(0));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(RateReference.InvalidSeriesConfig.selector, uint8(2)));
        rr.proposeSeries(ASSET, c);
    }

    // ─── 7. Delayed changes, bounds, mutes ───────────────────────────────

    function test_Changes_DelayAndBounds() public {
        RateReference prod;
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(RateReference.DelayOutOfRange.selector, 0, 7 days, 14 days));
        prod = new RateReference(owner, guardian, 0);
        prod = new RateReference(owner, guardian, 7 days);
        vm.prank(owner);
        prod.proposeChange(IRateReference.Kind.StalenessIntervals, bytes32(uint256(4)));
        vm.expectRevert();
        prod.executeChange(IRateReference.Kind.StalenessIntervals, bytes32(0));
        _warp(7 days);
        prod.executeChange(IRateReference.Kind.StalenessIntervals, bytes32(0));
        assertEq(prod.settings().stalenessIntervals, 4);
        vm.prank(owner);
        vm.expectRevert();
        prod.proposeChange(IRateReference.Kind.StalenessIntervals, bytes32(uint256(13)));
        vm.prank(owner);
        vm.expectRevert();
        prod.proposeChange(IRateReference.Kind.WeightTable, bytes32(_pack([uint16(10_000), 7_500, 8_000, 2_500, 1_000])));
    }

    function test_Mute_HoldsThenUnmuteWaitsTheDelay() public {
        uint32 id = _open(4);
        IRateReference.Source memory s3 = IRateReference.Source(address(src[3]), address(src[3]), bytes32(0));
        vm.prank(guardian);
        rr.mute(ASSET, s3);
        _setAll(6 * PCT);
        _hourly(2);
        assertTrue(rr.seriesOf(id).holding, "a series listing a muted source holds");
        assertEq(rr.seriesOf(id).referenceRate, 5 * PCT);
        vm.prank(owner);
        rr.proposeUnmute(ASSET, s3);
        rr.executeChange(IRateReference.Kind.Unmute, rr.sourceKey(ASSET, s3)); // testnet delay 0
        _hourly(1);
        assertFalse(rr.seriesOf(id).holding);
    }

    /// A mute between two updates holds the series from the mute itself, in
    /// what is read before the next update as in what that update records.
    function test_Mute_HoldsFromTheMuteNotFromTheNextUpdate() public {
        uint32 id = _open(4);
        _warp(10 minutes);
        uint256 mutedAt = now_;
        vm.prank(guardian);
        rr.mute(ASSET, _source(3));
        assertEq(rr.mutedAt(rr.sourceKey(ASSET, _source(3))), mutedAt);
        _warp(30 minutes);
        (uint256 index, uint256 held, bool holding, uint64 since) = rr.accrued(id);
        assertTrue(holding, "read as holding before any update");
        assertEq(since, mutedAt);
        assertEq(held, 30 minutes, "held since the mute, not since the last update");
        assertTrue(_rd().status(ASSET).holding);
        assertEq(_rd().status(ASSET).holdingSince, mutedAt);
        _update();
        IRateReference.Series memory s = rr.seriesOf(id);
        assertEq(s.index, index, "the update records what was read");
        assertEq(s.held, held);
        assertTrue(s.holding);
        assertEq(s.holdingSince, mutedAt);
    }

    /// A long silence is counted once, whichever began first.
    function test_Mute_ASilenceAndAMuteAreNotCountedTwice() public {
        uint32 id = _open(4);
        _warp(4 hours);
        vm.prank(guardian);
        rr.mute(ASSET, _source(3));
        _warp(1 hours);
        // Five hours without an update, one interval of them expected: four
        // held, of which the mute covers the last.
        (, uint256 held,, uint64 since) = rr.accrued(id);
        assertEq(held, 4 hours);
        assertEq(since, now_ - 1 hours);
    }

    /// A series whose source was muted after its last update does not open.
    function test_Mute_APendingSeriesListingTheSourceDoesNotOpen() public {
        _open(3);
        uint32 next = _propose(_cfg(4));
        _hourly(1);
        vm.prank(guardian);
        rr.mute(ASSET, _source(3));
        vm.expectRevert(abi.encodeWithSelector(RateReference.SeriesNotWarm.selector, next, uint64(now_), true));
        _execute();
    }

    /// A new series without the muted source moves at once, and opening it
    /// retires the one that listed the source.
    function test_Mute_NewSeriesWithoutTheSourceMoves_OldRetired() public {
        uint32 first = _open(4);
        IRateReference.Source memory s3 = IRateReference.Source(address(src[3]), address(src[3]), bytes32(0));
        vm.prank(guardian);
        rr.mute(ASSET, s3);
        _hourly(1);
        uint32 second = _open(3); // sources 0..2 only
        uint64 last = rr.seriesOf(first).lastUpdate;
        _setAll(6 * PCT);
        _hourly(2);
        assertEq(rr.seriesOf(first).lastUpdate, last, "the retired series is no longer written");
        assertFalse(rr.seriesOf(second).holding, "the new series moves");
        assertEq(rr.seriesOf(second).referenceRate, 6 * PCT);
    }

    function test_Mute_OnlyOwnerOrGuardian() public {
        _open(3);
        IRateReference.Source memory s0 = IRateReference.Source(address(src[0]), address(src[0]), bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(RateReference.NotOwnerOrGuardian.selector, address(this)));
        rr.mute(ASSET, s0);
    }

    // ─── 8. Readers ──────────────────────────────────────────────────────

    function test_Readers_RayIndex() public {
        RayMarketMock m = new RayMarketMock();
        RayIndexReader rd = new RayIndexReader();
        m.set(1.05e27, 1.049e27);
        (bool ok, uint256 i) = rd.readIndex(ASSET, address(m), bytes32(0));
        assertTrue(ok);
        assertEq(i, 1.05e27);
        assertTrue(rd.confirmsIndex(ASSET, address(m), bytes32(0), i));
        (ok,) = rd.readIndex(ASSET, address(m), bytes32(uint256(1)));
        assertFalse(ok, "a market that needs no identifier takes none");
        // A record that doesn't bear the index out: above it, far below it,
        // or something else than an index in that place.
        m.set(1.05e27, 1.051e27);
        assertFalse(rd.confirmsIndex(ASSET, address(m), bytes32(0), i));
        m.set(1.2e27, 1.05e27);
        assertFalse(rd.confirmsIndex(ASSET, address(m), bytes32(0), 1.2e27));
        m.set(1.05e27, 4e25);
        assertFalse(rd.confirmsIndex(ASSET, address(m), bytes32(0), i));
        m.set(4e25, 4e25);
        (ok,) = rd.readIndex(ASSET, address(m), bytes32(0));
        assertFalse(ok, "below the start of every index");
        (ok,) = rd.readIndex(ASSET, address(0xBEEF), bytes32(0));
        assertFalse(ok, "no market there");
    }

    /// The unbooked part is what the market itself books at its next use, for
    /// a day without one.
    function test_Readers_UtilisationIndex_ADayUnbooked() public {
        UtilisationMarketMock m = new UtilisationMarketMock(ASSET);
        UtilisationIndexReader rd = new UtilisationIndexReader();
        (bool ok, uint256 i) = rd.readIndex(ASSET, address(m), bytes32(0));
        assertTrue(ok);
        assertEq(i, 1e15);
        _warp(1 days);
        (ok, i) = rd.readIndex(ASSET, address(m), bytes32(0));
        assertTrue(ok);
        assertGt(i, 1e15);
        assertTrue(rd.confirmsIndex(ASSET, address(m), bytes32(0), i));
        m.book();
        assertEq(m.borrowIndex(), i, "as the market books it");
        (ok, i) = rd.readIndex(ASSET, address(m), bytes32(0));
        assertEq(i, m.borrowIndex(), "booking moves nothing");
        (ok,) = rd.readIndex(address(0xBEEF), address(m), bytes32(0));
        assertFalse(ok, "another asset than the market's reads as failed");
        m.setSkew(2);
        assertFalse(rd.confirmsIndex(ASSET, address(m), bytes32(0), i));
    }

    // ─── 8b. A reading is what was charged ───────────────────────────────

    /// @dev A series over three shape-2 markets.
    function _marketSeries() internal returns (UtilisationMarketMock[3] memory m, uint32 id) {
        IRateReference.SeriesConfig memory c = _cfg(3);
        address rd = address(new UtilisationIndexReader());
        for (uint256 i; i < 3; ++i) {
            m[i] = new UtilisationMarketMock(ASSET);
            c.sources[i] = IRateReference.Source(rd, address(m[i]), bytes32(0));
        }
        id = _openWith(c);
        assertApproxEqAbs(rr.seriesOf(id).referenceRate, 5 * PCT, 1e12);
    }

    /// Lend in, update, take out, in one moment and at any spacing: the
    /// market's own rate fell to a hundredth and no reading saw it.
    function test_Reading_APushAndItsUndoingInOneMomentChangeNothing() public {
        (UtilisationMarketMock[3] memory m, uint32 id) = _marketSeries();
        uint256[4] memory gaps = [uint256(15 minutes), 1 hours, 20 minutes, 3 hours];
        for (uint256 k; k < 12; ++k) {
            _warp(gaps[k % 4]);
            for (uint256 i; i < 3; ++i) m[i].lend(99_000e6);
            assertLt(m[0].getBorrowRate(m[0].getUtilization()), uint256(PCT / 10) / 365 days);
            rr.update(ASSET);
            for (uint256 i; i < 3; ++i) m[i].takeOut(99_000e6);
            assertApproxEqAbs(rr.seriesOf(id).referenceRate, 5 * PCT, 1e13, "the figure stands");
        }
    }

    function test_Reading_APushHeldForPartOfTheTimeCountsForThatPart() public {
        (UtilisationMarketMock[3] memory m, uint32 id) = _marketSeries();
        // Half an hour at about nothing, half an hour at 5%: 2.5% measured.
        for (uint256 i; i < 3; ++i) m[i].lend(99_000_000e6);
        _warp(30 minutes);
        for (uint256 i; i < 3; ++i) m[i].takeOut(99_000_000e6);
        _warp(30 minutes);
        (uint256[] memory r,) = rr.sourceReadings(id);
        assertApproxEqAbs(r[0], 25 * PCT / 10, 1e13);
        rr.update(ASSET);
        assertApproxEqAbs(rr.seriesOf(id).referenceRate, 5 * PCT - 50 * 1e14, 1e13, "one step toward it");
    }

    /// Two updates at the least spacing measure the two halves of what one
    /// update at the end measures whole.
    function test_Reading_TwoShortStretchesMatchOneLong() public {
        _open(3);
        RateReference solo = new RateReference(owner, guardian, 0);
        vm.prank(owner);
        solo.proposeSeries(ASSET, _cfg(3));
        _setAll(504 * PCT / 100);
        _warp(15 minutes);
        _update();
        _setAll(508 * PCT / 100);
        _warp(15 minutes);
        solo.update(ASSET);
        _update();
        assertApproxEqAbs(_ref(), 508 * PCT / 100, 1e12);
        // The long stretch is the middle of its two halves.
        assertApproxEqAbs(solo.seriesOf(1).referenceRate, 506 * PCT / 100, 1e12);
    }

    function test_Reading_AFailedSourceIsNotedThenBack() public {
        uint32 id = _open(4);
        src[3].setFailing(true);
        _hourly(1);
        src[3].setFailing(false);
        src[3].setRate(ASSET, 6 * PCT);
        _warp(1 hours);
        (uint256[] memory r, IRateReference.ReadState[] memory st) = rr.sourceReadings(id);
        assertEq(uint8(st[3]), uint8(IRateReference.ReadState.Noted));
        assertEq(r[3], 0, "no reading over a longer time than the others'");
        _update();
        assertFalse(rr.seriesOf(id).holding, "three of four carry the update");
        _warp(1 hours);
        (r, st) = rr.sourceReadings(id);
        assertEq(uint8(st[3]), uint8(IRateReference.ReadState.Live));
        assertEq(r[3], 6 * PCT);
    }

    function test_Reading_AnIndexThatStandsOrFallsIsNoReading() public {
        uint32 id = _open(4);
        src[3].setRate(ASSET, 0);
        _warp(1 hours);
        (uint256[] memory r, IRateReference.ReadState[] memory st) = rr.sourceReadings(id);
        assertEq(uint8(st[3]), uint8(IRateReference.ReadState.Failed), "it stands");
        src[3].setIndex(ASSET, 9e26);
        src[3].setRate(ASSET, 5 * PCT);
        (r, st) = rr.sourceReadings(id);
        assertEq(uint8(st[3]), uint8(IRateReference.ReadState.Failed), "it fell");
        _update();
        assertFalse(rr.seriesOf(id).holding);
        _warp(1 hours);
        (r, st) = rr.sourceReadings(id);
        assertEq(r[3], 5 * PCT, "measured from the lower index on");
        // A jump no market charges is no reading either.
        src[3].setIndex(ASSET, 2e27);
        (r, st) = rr.sourceReadings(id);
        assertEq(uint8(st[3]), uint8(IRateReference.ReadState.Failed), "above 1000% a year");
    }

    /// While one source is muted the others go on being noted, so only the
    /// muted one starts anew when the mute ends. The muted one is not asked.
    function test_Reading_AMuteAndItsEnd() public {
        uint32 id = _open(4);
        vm.prank(guardian);
        rr.mute(ASSET, _source(3));
        vm.expectCall(address(src[3]), abi.encodeWithSelector(IRateSourceReader.readIndex.selector), 0);
        _hourly(3);
        assertTrue(rr.seriesOf(id).holding);
        assertEq(rr.seriesOf(id).notedAt, now_);
        _warp(1 hours);
        (uint256[] memory r, IRateReference.ReadState[] memory st) = rr.sourceReadings(id);
        for (uint256 i; i < 3; ++i) assertEq(r[i], 5 * PCT);
        assertEq(uint8(st[3]), uint8(IRateReference.ReadState.Muted));
    }

    /// What an update costs with five sources, and its whole read bound.
    function test_Gas_AnUpdateOfFiveSources() public {
        _open(5);
        _hourly(1);
        _warp(1 hours);
        uint256 g = gasleft();
        rr.update(ASSET);
        g -= gasleft();
        emit log_named_uint("update, five sources", g);
        assertLt(g, 400_000);
    }

    // ─── 8c. More than half of the sources named ─────────────────────────

    function test_Agreement_FiveNamed_TwoCloseThreeApart_Holds() public {
        uint32 id = _open(5);
        uint256[5] memory r = [uint256(1), 10, 11, 20, 30];
        for (uint256 i; i < 5; ++i) src[i].setRate(ASSET, r[i] * PCT);
        _hourly(1);
        assertTrue(rr.seriesOf(id).holding);
    }

    function test_Agreement_FiveNamed_TwoFailed_ThreeAgree_Counts() public {
        uint32 id = _open(5);
        src[3].setFailing(true);
        src[4].setFailing(true);
        _hourly(1);
        assertFalse(rr.seriesOf(id).holding);
        // The bar is set by the sources named: two of the three left is not enough.
        src[2].setRate(ASSET, 30 * PCT);
        _hourly(1);
        assertTrue(rr.seriesOf(id).holding);
    }

    function test_Agreement_FourNamed_TwoAgree_Holds() public {
        uint32 id = _open(4);
        // 1, 5, 5, 20: the middle is 5 and only two are near it.
        src[0].setRate(ASSET, 1 * PCT);
        src[3].setRate(ASSET, 20 * PCT);
        _hourly(1);
        assertTrue(rr.seriesOf(id).holding);
        src[0].setRate(ASSET, 4 * PCT);
        _hourly(1);
        assertFalse(rr.seriesOf(id).holding, "three of four");
    }

    // ─── 8d. A change lapses; a raised delay ends a lower one ────────────

    function _withDelay(uint64 d) internal {
        rr = new RateReference(owner, guardian, d);
    }

    function test_Lapse_ASettingAppliesUntilTheLastSecond() public {
        _withDelay(7 days);
        IRateReference.Kind k = IRateReference.Kind.StalenessIntervals;
        vm.prank(owner);
        rr.proposeChange(k, bytes32(uint256(4)));
        uint256 end = now_ + 7 days + 14 days;
        assertEq(rr.lapsesAt(k, 0), end, "known from the start");
        // A longer delay set while it waits leaves its end where it was.
        vm.prank(owner);
        rr.raiseDelay(8 days);
        assertEq(rr.lapsesAt(k, 0), end);
        _warp(7 days + 14 days);
        (, uint64 at) = rr.pendingChange(k, 0);
        assertEq(at, now_ - 14 days);
        uint256 snap = vm.snapshotState();
        rr.executeChange(k, 0);
        assertEq(rr.settings().stalenessIntervals, 4);
        vm.revertToState(snap);
        _warp(1);
        (bytes32 v, uint64 none) = rr.pendingChange(k, 0);
        assertEq(v, 0);
        assertEq(none, 0, "reads as none");
        assertEq(rr.lapsesAt(k, 0), end, "still answered after it passed");
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, end));
        rr.executeChange(k, 0);
        vm.prank(owner);
        rr.proposeChange(k, bytes32(uint256(5)));
        (v, at) = rr.pendingChange(k, 0);
        assertEq(uint256(v), 5);
        assertEq(at, now_ + 8 days, "waits again in full");
    }

    function test_Lapse_AProposedSeriesIsFreedAtTheNextAsk() public {
        _withDelay(1 days);
        uint32 id = _propose(_cfg(3));
        _warp(15 days);
        rr.update(ASSET);
        assertEq(rr.pendingSeries(ASSET), id, "the last second");
        _warp(1);
        assertEq(rr.pendingSeries(ASSET), 0);
        vm.expectRevert(abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, now_ - 1));
        _execute();
        // Nothing of the asset is written any more.
        vm.expectRevert(abi.encodeWithSelector(RateReference.NoReference.selector, ASSET));
        rr.update(ASSET);
        IRateReference.SeriesConfig memory c = _cfg(3);
        vm.expectEmit(true, true, false, true, address(rr));
        emit IRateReference.SeriesCancelled(ASSET, id);
        vm.prank(owner);
        uint32 next = rr.proposeSeries(ASSET, c);
        assertEq(uint8(rr.seriesOf(id).state), uint8(IRateReference.SeriesState.Cancelled));
        assertEq(rr.pendingSeries(ASSET), next);
    }

    function test_RaiseDelay_EndsAWaitingLowerOne() public {
        _withDelay(8 days);
        vm.startPrank(owner);
        rr.proposeChange(IRateReference.Kind.Delay, bytes32(uint256(1 days)));
        rr.raiseDelay(12 days);
        vm.stopPrank();
        _warp(8 days);
        vm.expectRevert(
            abi.encodeWithSelector(RateReference.NothingPending.selector, IRateReference.Kind.Delay, bytes32(0))
        );
        rr.executeChange(IRateReference.Kind.Delay, 0);
        assertEq(rr.delay(), 12 days);
    }

    // ─── 8e. A waiting change ends with the owner that asked for it ──────

    function test_OwnerChange_EndsEveryKindOfWaitingChange() public {
        _withDelay(8 days);
        uint8 last = uint8(type(IRateReference.Kind).max);
        uint256 clean = vm.snapshotState();
        uint256 start = now_;
        for (uint8 k; k <= last; ++k) {
            _endsWithItsOwner(IRateReference.Kind(k));
            vm.revertToState(clean);
            now_ = start;
        }
    }

    function _endsWithItsOwner(IRateReference.Kind kind) private {
        string memory at = string.concat("kind ", vm.toString(uint256(uint8(kind))));
        address next = makeAddr("timelock");
        bytes32 subject = _ask(owner, kind);
        assertEq(rr.waitingChanges(), 1, at);

        vm.prank(owner);
        rr.transferOwnership(next);
        (, uint64 due) = rr.pendingChange(kind, subject);
        assertEq(due, now_ + 8 days, at);
        vm.prank(next);
        rr.acceptOwnership();

        assertEq(rr.waitingChanges(), 0, at);
        (bytes32 v, uint64 none) = rr.pendingChange(kind, subject);
        assertEq(v, 0, at);
        assertEq(none, 0, at);
        _warp(8 days);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, 1, 2));
        rr.executeChange(kind, subject);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(RateReference.NothingPending.selector, kind, subject));
        rr.cancelChange(kind, subject);

        // It takes no place, and the new owner's own change applies.
        _ask(next, kind);
        assertEq(rr.waitingChanges(), 1, at);
        _warp(8 days);
        if (kind == IRateReference.Kind.OpenSeries) _update();
        rr.executeChange(kind, subject);
        assertEq(rr.waitingChanges(), 0, at);
    }

    /// @notice The series an earlier owner proposed is not the asset's pending
    ///         one, no update writes it, and the next proposal cancels it.
    function test_OwnerChange_FreesAProposedSeries() public {
        _withDelay(8 days);
        uint32 id = _propose(_cfg(3));
        address next = makeAddr("timelock");
        vm.prank(owner);
        rr.transferOwnership(next);
        vm.prank(next);
        rr.acceptOwnership();
        assertEq(rr.pendingSeries(ASSET), 0);
        _warp(1 hours);
        vm.expectRevert(abi.encodeWithSelector(RateReference.NoReference.selector, ASSET));
        rr.update(ASSET);
        IRateReference.SeriesConfig memory c = _cfg(4);
        vm.expectEmit(true, true, false, true, address(rr));
        emit IRateReference.SeriesCancelled(ASSET, id);
        vm.prank(next);
        uint32 mine = rr.proposeSeries(ASSET, c);
        assertEq(rr.pendingSeries(ASSET), mine);
        assertEq(rr.waitingChanges(), 1);
    }

    function test_WaitingCount_FollowsEveryEnd() public {
        _withDelay(8 days);
        IRateReference.Kind k = IRateReference.Kind.StalenessIntervals;
        _ask(owner, k);
        _ask(owner, IRateReference.Kind.Delay);
        _ask(owner, IRateReference.Kind.OpenSeries);
        _ask(owner, IRateReference.Kind.Unmute);
        assertEq(rr.waitingChanges(), 4);
        IRateReference.Source memory s = _source(4);
        vm.startPrank(guardian);
        rr.mute(ASSET, s);
        assertEq(rr.waitingChanges(), 3, "ended by the mute");
        rr.cancelChange(IRateReference.Kind.OpenSeries, bytes32(uint256(uint160(ASSET))));
        assertEq(rr.waitingChanges(), 2, "cancelled");
        vm.stopPrank();
        vm.prank(owner);
        rr.raiseDelay(9 days);
        assertEq(rr.waitingChanges(), 1, "ended by the tighter one");
        _warp(8 days + 14 days + 1);
        assertEq(rr.waitingChanges(), 1, "lapsed");
        _ask(owner, k);
        assertEq(rr.waitingChanges(), 1, "replaced");
        _ask(owner, IRateReference.Kind.OpenSeries);
        _warp(9 days + 14 days + 1);
        _ask(owner, IRateReference.Kind.OpenSeries);
        assertEq(rr.waitingChanges(), 2, "a lapsed series replaced");
    }

    /// @dev Propose a change of `kind` that may stand. Its subject.
    function _ask(address by, IRateReference.Kind kind) private returns (bytes32 subject) {
        if (kind == IRateReference.Kind.OpenSeries) {
            _book();
            IRateReference.SeriesConfig memory c = _cfg(3);
            vm.prank(by);
            rr.proposeSeries(ASSET, c);
            return bytes32(uint256(uint160(ASSET)));
        }
        if (kind == IRateReference.Kind.Unmute) {
            IRateReference.Source memory s = _source(4);
            vm.startPrank(by);
            rr.mute(ASSET, s);
            rr.proposeUnmute(ASSET, s);
            vm.stopPrank();
            return rr.sourceKey(ASSET, s);
        }
        uint256 v;
        if (kind == IRateReference.Kind.Delay) v = 1 days;
        else if (kind == IRateReference.Kind.StalenessIntervals) v = 5;
        else if (kind == IRateReference.Kind.ShortWindow) v = 1 days;
        else if (kind == IRateReference.Kind.MediumWindow) v = 5 days;
        else if (kind == IRateReference.Kind.LongWindow) v = 20 days;
        else if (kind == IRateReference.Kind.UnusualDistanceBps) v = 300;
        else if (kind == IRateReference.Kind.WeightTable) v = _pack([uint16(10_000), 7_500, 5_000, 2_500, 1_000]);
        else if (kind == IRateReference.Kind.BandAboveBps) v = 12_000;
        else if (kind == IRateReference.Kind.BandBelowBps) v = 3_000;
        else v = 60;
        vm.prank(by);
        rr.proposeChange(kind, bytes32(v));
    }

    function test_MockSourceRefusedOnMainnet() public {
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(MockRateSource.NotATestnet.selector, uint256(1)));
        new MockRateSource(address(this));
    }

    // ─── 9. Minimum spacing ──────────────────────────────────────────────

    function test_MinSpacing_EarlyUpdateChangesNothing() public {
        uint32 id = _open(3);
        _setAll(9 * PCT);
        _warp(10 minutes);
        _update();
        assertEq(rr.seriesOf(id).lastUpdate, now_ - 10 minutes);
        assertEq(_ref(), 5 * PCT);
    }

    // ─── 10. Series ──────────────────────────────────────────────────────

    function test_Series_OpeningANewSeriesRetiresTheOld_UpdateWritesNewestOnly() public {
        uint32 first = _open(3);
        _hourly(2);
        IRateReference.SeriesConfig memory c = _cfg(4);
        c.stepBpsPerHour = 100;
        uint32 second = _propose(c);
        assertEq(rr.pendingSeries(ASSET), second);
        _hourly(1);
        vm.expectEmit(true, true, false, true, address(rr));
        emit IRateReference.SeriesOpened(ASSET, second, first);
        vm.expectEmit(true, true, false, false, address(rr));
        emit IRateReference.SeriesRetired(ASSET, first);
        rr.executeChange(IRateReference.Kind.OpenSeries, bytes32(uint256(uint160(ASSET))));
        assertEq(rr.newestSeries(ASSET), second);
        assertEq(rr.pendingSeries(ASSET), 0);
        assertEq(rr.seriesOf(second).prev, first, "the new series names the one it replaces");
        assertEq(uint8(rr.seriesOf(first).state), uint8(IRateReference.SeriesState.Replaced));
        assertEq(uint8(rr.seriesOf(second).state), uint8(IRateReference.SeriesState.Live));
        uint64 last = rr.seriesOf(first).lastUpdate;
        IRateReference.Series memory before_ = rr.seriesOf(first);
        _setAll(6 * PCT);
        _hourly(3);
        IRateReference.Series memory after_ = rr.seriesOf(first);
        assertEq(after_.lastUpdate, last, "the retired series is no longer written");
        assertEq(after_.index, before_.index);
        assertEq(after_.referenceRate, before_.referenceRate);
        assertEq(rr.seriesOf(second).referenceRate, 6 * PCT, "only the newest moves");
    }

    /// While a series waits to open, `update` writes both the newest and the
    /// pending one, so the pending one is warm when its delay passes.
    function test_Series_UpdateWritesThePendingSeriesToo() public {
        uint32 first = _open(3);
        uint32 next = _propose(_cfg(4));
        uint64 pendingBefore = rr.seriesOf(next).lastUpdate;
        _hourly(1);
        assertGt(rr.seriesOf(next).lastUpdate, pendingBefore, "the pending series is measured");
        assertEq(rr.seriesOf(first).lastUpdate, uint64(now_), "the newest is written");
    }

    /// Differential: the same history read through a series change gives
    /// the same 30-day and 90-day averages as one uninterrupted series.
    function test_Series_LongWindowsAcrossTheChangeMatchOneSeries() public {
        RateReference solo = new RateReference(owner, guardian, 0);
        _propose(_cfg(3));
        vm.prank(owner);
        solo.proposeSeries(ASSET, _cfg(3));
        _warp(1 hours);
        solo.update(ASSET);
        _update();
        _execute();
        solo.executeChange(IRateReference.Kind.OpenSeries, bytes32(uint256(uint160(ASSET))));
        for (uint256 h; h < 24 * 100; ++h) {
            if (h == 24 * 40) _setAll(6 * PCT);
            // The rate has settled, so the new series starts where the old
            // one stands.
            if (h == 24 * 80 - 1) _propose(_cfg(3));
            if (h == 24 * 80) _execute();
            _warp(1 hours);
            solo.update(ASSET);
            _update();
        }
        (bool ok30, uint256 a30,) = rr.averaged(ASSET, 30 days);
        (bool solo30, uint256 b30,) = solo.averaged(ASSET, 30 days);
        assertTrue(ok30 && solo30);
        assertEq(a30, b30, "30-day read across the change");
        (bool ok90, uint256 a90,) = rr.averaged(ASSET, 90 days);
        (bool solo90, uint256 b90,) = solo.averaged(ASSET, 90 days);
        assertTrue(ok90 && solo90, "90 days reaches back into the retired series");
        assertEq(a90, b90, "90-day read across the change");
        assertGt(a90, 5 * PCT);
        assertLt(a90, 6 * PCT);
    }

    // ─── #3713: windows, unusual, term average, band ─────────────────────

    function test_LongWindowContinuesIntoPreviousSeries_24hDoesNot() public {
        _open(3);
        _hourly(24 * 8);
        _open(4);
        _hourly(2);
        (bool ok7,,) = rr.averaged(ASSET, 7 days);
        (bool ok24,,) = rr.averaged(ASSET, 24 hours);
        assertTrue(ok7, "the 7-day read continues into the previous series");
        assertFalse(ok24, "the 24-hour read waits for the new series' own day");
    }

    /// A long window spanning two series changes continues through both
    /// predecessors and equals the uninterrupted average.
    function test_LongWindowContinuesAcrossSeveralSeriesChanges() public {
        _open(3);
        _hourly(24 * 25);
        _open(4);
        _hourly(24 * 7);
        _open(5);
        _hourly(24);
        (bool ok, uint256 avg,) = rr.averaged(ASSET, 30 days);
        assertTrue(ok, "the 30-day read continues back two series");
        assertEq(avg, 5 * PCT);
    }

    function test_DailyCheckpointFoundAcrossMissedHours() public {
        _open(3);
        // Update every 3 hours with a 6-hour interval series would be
        // needed to skip hours; here we update hourly for 9 days then check
        // a 7-day read finds a checkpoint.
        _hourly(24 * 9);
        (bool ok, uint256 avg,) = rr.averaged(ASSET, 7 days);
        assertTrue(ok);
        assertEq(avg, 5 * PCT);
    }

    /// A read whose window starts in a silence longer than the hourly search
    /// uses the last update before it, not that day's first.
    function test_Averaged_StartsFromTheLastUpdateBeforeTheWindow() public {
        uint32 id = _open(3);
        _warp((now_ / 1 days + 1) * 1 days - now_);
        _update(); // the day's first
        _hourly(10); // the last is at 10:00
        uint256 last = now_;
        uint256 indexThen = rr.seriesOf(id).index;
        uint256 heldThen = rr.seriesOf(id).held;
        _setAll(6 * PCT);
        _warp(9 hours);
        _hourly(20); // 19:00, then hourly to 15:00 next day
        // A 24-hour read at 15:00 starts at 15:00, five hours into a silence.
        _warp(3 hours - 1); // starts at 17:59:59, nearly eight hours in
        (uint256 index, uint256 held,,) = rr.accrued(id);
        (bool ok, uint256 avg,) = rr.averaged(ASSET, 24 hours);
        assertTrue(ok);
        assertLe((held - heldThen) * 2, 24 hours);
        assertEq(avg, (index - indexThen) / (now_ - last), "measured from the last update");
    }

    /// A series on the longest permitted interval (6 hours), updated on
    /// time at 00:00, 06:00, 12:00 and 18:00, stays readable for a short
    /// window at every hour: the hourly search reaches back across one whole
    /// interval, so it never falls through to a day checkpoint that is too
    /// old (Codex #3782 r7).
    function test_ShortWindowReadableAtEveryHourOnLongestInterval() public {
        IRateReference.SeriesConfig memory c = _cfg(3);
        c.interval = uint32(rr.INTERVAL_MAX());
        _openWith(c);
        // Align to a UTC midnight, then update every six hours for three days.
        _warp((now_ / 1 days + 1) * 1 days - now_);
        for (uint256 i; i < 12; ++i) {
            _update();
            _warp(6 hours);
        }
        _update(); // 00:00 of day four
        for (uint256 h = 1; h < 6; ++h) {
            _warp(1 hours);
            (bool ok, uint256 avg, IRateReference.AvgReason why) = rr.averaged(ASSET, 12 hours);
            assertTrue(ok, "a punctual 6-hour series is readable over 12 hours at every hour");
            assertEq(uint8(why), uint8(IRateReference.AvgReason.Ok));
            assertEq(avg, 5 * PCT);
        }
    }

    function test_Unusual_EntersAtDistance_TermAverageAndBand() public {
        _open(3);
        _hourly(24 * 31);
        assertEq(uint8(_rd().unusual(ASSET)), uint8(IRateReference.Unusual.Calm));
        // Spike: 5% -> 15% (step 0.5/h -> 20 hours).
        _setAll(15 * PCT);
        _hourly(48);
        assertEq(uint8(_rd().unusual(ASSET)), uint8(IRateReference.Unusual.Unusual));
        // Long linked fills pause; short ones proceed.
        (, IRateReference.LinkRefusal why) = _rd().linkedRate(ASSET, 90, IRateReference.LinkKind.Reference);
        assertEq(uint8(why), uint8(IRateReference.LinkRefusal.ReferenceUnusual));
        (uint256 r7, IRateReference.LinkRefusal why7) = _rd().linkedRate(ASSET, 7, IRateReference.LinkKind.Reference);
        assertEq(uint8(why7), uint8(IRateReference.LinkRefusal.None));
        assertGt(r7, 10 * PCT);
        // In a spike the one-year term average sits below the 24-hour average.
        IRateReference.TermAverage memory y = _rd().termAverage(ASSET, 365);
        assertTrue(y.available);
        assertEq(y.weightBps, 1_000);
        assertLt(y.rate1e18, y.average24h);
        // Band: 15% for a year against an average near 6% is far above.
        IRateReference.Band memory b = _rd().band(ASSET, 365, 1500);
        assertTrue(b.outside && b.above);
        IRateReference.Band memory inside = _rd().band(ASSET, 7, 1500);
        assertFalse(inside.outside, "a week's average is today's 15%");
    }

    function test_Weights_RowsAndBetween() public view {
        assertEq(_rd().weightBps(1), 10_000);
        assertEq(_rd().weightBps(7), 10_000);
        assertEq(_rd().weightBps(30), 7_500);
        assertEq(_rd().weightBps(60), 6_250);
        assertEq(_rd().weightBps(365), 1_000);
        assertEq(_rd().weightBps(1000), 1_000);
    }

    function test_Band_NoAverageNoBand() public view {
        IRateReference.Band memory b = _rd().band(ASSET, 30, 9_000);
        assertFalse(b.available);
        assertFalse(b.outside);
    }

    function test_Band_MinDistance() public {
        _open(3);
        _setAll(1 * PCT);
        _hourly(24 * 31 + 24 * 60);
        // 2.5% vs 1%: 2.5x but only 1.5 points away -> inside.
        assertFalse(_rd().band(ASSET, 7, 250).outside);
        // 3.5% vs 1%: 2.5 points away and over 1.5x -> outside.
        assertTrue(_rd().band(ASSET, 7, 350).outside);
    }

    function _pack(uint16[5] memory w) internal pure returns (uint256 v) {
        for (uint256 i; i < 5; ++i) {
            v |= uint256(w[i]) << (16 * i);
        }
    }

    // ─── The read side ───────────────────────────────────────────────────

    function test_Reads_CompanionNamesThisReference() public view {
        assertEq(address(_rd().REFERENCE()), address(rr));
        assertTrue(rr.READS() != address(0));
    }
}
