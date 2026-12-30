// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {PriceGuard} from "../src/oracle/PriceGuard.sol";
import {PriceGuardState} from "../src/oracle/PriceGuardState.sol";
import {PriceGuardReader} from "../src/oracle/PriceGuardReader.sol";
import {SequencerOutageRecord} from "../src/oracle/SequencerOutageRecord.sol";
import {IPriceGuard} from "../src/interfaces/IPriceGuard.sol";
import {IPriceSilence} from "../src/interfaces/IPriceSilence.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {VaipakamFeedRegistry} from "../src/oracle/VaipakamFeedRegistry.sol";
import {PriceGuardDeployment} from "../script/lib/PriceGuardDeployment.sol";
import {VersionFeed, VersionToken} from "./PriceGuardVersionTest.t.sol";
import {SetRateReader} from "./PriceGuardRateTest.t.sol";
import {MockSequencerUptimeFeed} from "./mocks/MockSequencerUptimeFeed.sol";

/**
 * @title  PriceGuardSilenceTest
 * @notice #3640: the guard's record that a source of an asset's price has
 *         stopped answering (PRC-353, PRC-354, PRC-357). The record is about
 *         the source itself; one answer ends it; it counts no outage; it is
 *         confirmed once, after its whole wait; and it reads "ended" only
 *         while the guard vouches for no price of the asset.
 */
contract PriceGuardSilenceTest is Test {
    address internal constant USD = 0x0000000000000000000000000000000000000348;
    address internal constant ETH = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;

    VaipakamFeedRegistry internal reg;
    PriceGuard internal guard;
    VersionFeed internal linkUsd;
    MockSequencerUptimeFeed internal seq;
    SetRateReader internal reader;
    address internal link;
    address internal wrapped;
    address internal eoa = makeAddr("eoa");
    uint64 internal g;
    uint64 internal r;
    bool internal _nilEveryDay;

    event SilenceRecorded(
        address indexed asset, address indexed source, uint32 waitFor, uint32 saleFor, uint8 halvings
    );
    event SilenceSeen(address indexed asset, address indexed source);
    event SilenceCleared(address indexed asset, address indexed source, uint64 recordedAt);
    event SilenceConfirmed(address indexed asset, address indexed source, uint64 recordedAt);

    function setUp() public {
        vm.chainId(84532);
        vm.warp(1_800_000_000);
        reg = new VaipakamFeedRegistry(address(this), address(this));
        reg.setDelay(0);
        VersionFeed ethUsd = new VersionFeed("ETH / USD", 8, 3000e8);
        link = address(new VersionToken());
        wrapped = address(new VersionToken());
        // A feed with rounds: an outage is kept by the round that began it.
        seq = new MockSequencerUptimeFeed(0, _now());
        PriceGuardState.Change[] memory c = new PriceGuardState.Change[](3);
        c[0] = PriceGuardState.Change(PriceGuardState.Kind.FeedRegistry, 0, _w(address(reg)));
        c[1] = PriceGuardState.Change(PriceGuardState.Kind.EthNumeraireFeed, 0, _w(address(ethUsd)));
        c[2] = PriceGuardState.Change(PriceGuardState.Kind.SequencerFeed, 0, _w(address(seq)));
        PriceGuardState.Identity memory id = PriceGuardState.Identity({
            numeraireDenominator: USD,
            numeraireSymbol: bytes32("usd"),
            padDenominator: address(0),
            ethDenominator: ETH
        });
        guard = PriceGuard(PriceGuardDeployment.build(address(this), address(this), id, 0, c));
        linkUsd = new VersionFeed("LINK / USD", 8, 10e8);
        _setFeed(link, address(0), address(linkUsd));
        vm.warp(_now() + 2 hours);
        linkUsd.touch();
        (g, r) = guard.priceVersion();
    }

    // ─── The record ──────────────────────────────────────────────────────

    /// @custom:spec PRC-353 unit
    function test_ASourceSilentForLongerThanAnyAcceptedAgeIsRecorded() public {
        vm.warp(_now() + 25 hours);
        // Exactly the longest accepted age is not the source's silence yet.
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, link));
        guard.noteSilence(link, g, r);
        assertEq(_rec().recordedAt, 0);

        vm.warp(_now() + 1);
        vm.expectEmit(address(guard));
        emit SilenceRecorded(link, address(linkUsd), 30 days, 72 hours, 10);
        guard.noteSilence(link, g, r);

        IPriceSilence.SilenceRecord memory s = _rec();
        assertEq(s.recordedAt, _now());
        assertEq(s.confirmedAt, 0);
        assertEq(s.countedFor, 0);
        assertEq(s.waitFor, 30 days);
        assertEq(s.saleFor, 72 hours);
        assertEq(s.source, address(linkUsd));
        assertEq(s.halvings, 10);
        assertFalse(s.ended);
        vm.warp(_now() + 5 days);
        assertEq(_rec().countedFor, 5 days);
        vm.expectEmit(address(guard));
        emit SilenceSeen(link, address(linkUsd));
        guard.noteSilence(link, g, r);
        assertEq(_rec().countedFor, 5 days, "another look does not start the count again");
    }

    /// @notice Only its own record can be made, and that in a call of its own.
    function test_AnAssetWithNoSourceHasNoneToEnd() public {
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, wrapped));
        guard.noteSilence(wrapped, g, r);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.NoSilence.selector, wrapped));
        guard.confirmSilence(wrapped, g, r);
    }

    function test_AVersionThatDoesNotExistIsRefused() public {
        bytes memory e = abi.encodeWithSelector(IPriceGuard.UnknownPriceVersion.selector, g + 1, r);
        vm.expectRevert(e);
        guard.silenceRecord(link, g + 1, r);
        vm.expectRevert(e);
        guard.noteSilence(link, g + 1, r);
    }

    /// @notice An answer of nil with a new time is an answer.
    function test_ANilAnswerWithANewTimeIsNoSilence() public {
        vm.warp(_now() + 30 days);
        linkUsd.set(0);
        vm.prank(eoa, eoa);
        vm.expectEmit(address(guard));
        emit SilenceRecorded(link, address(0), 180 days, 72 hours, 10);
        guard.noteSilence(link, g, r);
        assertEq(_rec().source, address(0), "no source is recorded, only that there is no price");
    }

    /// @notice PRC-357: one answer dated after the record ends it, whatever it
    ///         says, without a clearing step; the count starts again.
    /// @custom:spec PRC-357 extra
    function test_OneAnswerEndsTheRecordAndTheCountStartsAgain() public {
        _record();
        uint64 at = uint64(_now());
        vm.warp(_now() + 29 days);
        linkUsd.set(0);
        assertEq(_rec().recordedAt, 0, "read as no record in the same block");
        vm.warp(_now() + 2 days);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.NoSilence.selector, link));
        guard.confirmSilence(link, g, r);
        vm.expectEmit(address(guard));
        emit SilenceCleared(link, address(linkUsd), at);
        guard.noteSilence(link, g, r);
        // Silent again: a new record, with its own thirty days.
        guard.noteSilence(link, g, r);
        assertEq(_rec().countedFor, 0);
    }

    // ─── The confirmation ────────────────────────────────────────────────

    function test_ConfirmedOnceAfterTheWholeWait() public {
        _record();
        uint64 at = uint64(_now());
        vm.warp(_now() + 30 days - 1);
        vm.expectRevert(
            abi.encodeWithSelector(IPriceSilence.SilenceWaitNotOver.selector, link, 30 days - 1, 30 days)
        );
        guard.confirmSilence(link, g, r);
        vm.warp(_now() + 1);
        assertFalse(_rec().ended, "nobody confirmed it");
        vm.expectEmit(address(guard));
        emit SilenceConfirmed(link, address(linkUsd), at);
        guard.confirmSilence(link, g, r);
        assertTrue(_rec().ended);
        assertEq(_rec().confirmedAt, _now());
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceAlreadyConfirmed.selector, link));
        guard.confirmSilence(link, g, r);
        vm.warp(_now() + 200 days);
        assertTrue(_rec().ended, "a confirmed record does not lapse");
        linkUsd.touch();
        assertEq(_rec().recordedAt, 0, "one answer ends a confirmed one too");
    }

    /// @custom:spec PRC-353 extra
    function test_ARecordNobodyConfirmsLapsesAfterTwiceItsWait() public {
        _record();
        vm.warp(_now() + 60 days);
        assertEq(_rec().countedFor, 60 days);
        vm.warp(_now() + 1);
        assertEq(_rec().recordedAt, 0);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.NoSilence.selector, link));
        guard.confirmSilence(link, g, r);
        guard.noteSilence(link, g, r);
    }

    // ─── What is not counted ─────────────────────────────────────────────

    /// @notice PLT-090: an outage and its recovery window are left out, no
    ///         record is made in one, and none reads as ended in one.
    function test_AnOutageIsNeitherSilenceNorCounted() public {
        _record();
        SequencerOutageRecord log = PriceGuardReader(guard.READER()).CLOCK().RECORD();
        vm.warp(_now() + 10 days);
        log.record();
        seq.setStatus(1, _now()); // down
        vm.warp(_now() + 3 days);
        log.record();
        vm.expectRevert(IPriceGuard.SequencerDown.selector);
        guard.noteSilence(link, g, r);
        assertEq(_rec().countedFor, 10 days);
        seq.setStatus(0, _now()); // up again: the recovery window is left out too
        vm.warp(_now() + 1 hours - 1);
        vm.expectRevert(IPriceGuard.SequencerDown.selector);
        guard.noteSilence(link, g, r);
        vm.warp(_now() + 1 + 2 days);
        log.record();
        assertEq(_rec().countedFor, 12 days);
        guard.noteSilence(link, g, r);
    }

    function test_NothingReadsAsEndedDuringAnOutage() public {
        _confirmed();
        seq.setStatus(1, _now());
        assertFalse(_rec().ended);
        assertGt(_rec().confirmedAt, 0, "the record itself stands");
    }

    // ─── Ended only while no price is vouched for ────────────────────────

    /// @notice A new source at the version in force ends the last resort for a
    ///         call that names the old version too.
    function test_APriceAtTheVersionInForceMeansNotEnded() public {
        _confirmed();
        VersionFeed next = new VersionFeed("LINK / USD", 8, 11e8);
        _setFeed(link, address(linkUsd), address(next));
        assertFalse(_rec().ended, "the version in force has a price");
        assertGt(_rec().confirmedAt, 0);
        vm.warp(_now() + 3 days);
        assertTrue(_rec().ended, "and then it has none either");
    }

    /// @notice The confirmation asks the same question: a price at the version
    ///         in force refuses it, for a call that names the old version too.
    function test_APriceAtTheVersionInForceRefusesTheConfirmation() public {
        _record();
        vm.warp(_now() + 30 days);
        VersionFeed next = new VersionFeed("LINK / USD", 8, 11e8);
        _setFeed(link, address(linkUsd), address(next));
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.NoSilence.selector, link));
        guard.confirmSilence(link, g, r);
        vm.warp(_now() + 3 days);
        guard.confirmSilence(link, g, r);
        assertTrue(_rec().ended);
    }

    /// @notice A read of the price that only lacks a confirming reading is
    ///         passed on as that refusal, at the version named and at the one
    ///         in force: it is never taken for "no price".
    function test_AMissingConfirmingReadingIsNeverEnded() public {
        _confirmed();
        bytes memory e = abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, link, bytes32("x"));
        vm.mockCallRevert(address(guard), abi.encodeCall(IPriceGuard.getAssetPriceAt, (link, g, r)), e);
        vm.expectRevert(e);
        guard.silenceRecord(link, g, r);
        vm.clearMockedCalls();
        vm.mockCallRevert(address(guard), abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (link)), e);
        vm.expectRevert(e);
        guard.silenceRecord(link, g, r);
    }

    /// @notice PRC-041: a starved read is a refusal, never "ended".
    /// @custom:spec PRC-041 extra
    function test_AStarvedReadIsNeverEnded() public {
        _confirmed();
        for (uint256 gas_ = 150_000; gas_ < 1_500_000; gas_ += 75_000) {
            (bool ok, bytes memory ret) = address(guard).staticcall{gas: gas_}(
                abi.encodeCall(IPriceSilence.silenceRecord, (link, g, r))
            );
            if (ok) assertTrue(abi.decode(ret, (IPriceSilence.SilenceRecord)).ended);
        }
        vm.warp(_now() + 1);
        VersionFeed next = new VersionFeed("LINK / USD", 8, 11e8);
        _setFeed(link, address(linkUsd), address(next));
        for (uint256 gas_ = 150_000; gas_ < 1_500_000; gas_ += 25_000) {
            (bool ok, bytes memory ret) = address(guard).staticcall{gas: gas_}(
                abi.encodeCall(IPriceSilence.silenceRecord, (link, g, r))
            );
            if (ok) assertFalse(abi.decode(ret, (IPriceSilence.SilenceRecord)).ended, "a starved read said ended");
        }
    }

    // ─── A source that gives no time ─────────────────────────────────────

    function test_ASourceWithoutTimesNeedsACallOfItsOwn() public {
        _bindReader();
        reader.set(0);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, wrapped));
        guard.noteSilence(wrapped, g, r);
        // A plain account that starts the transaction but calls through code.
        vm.etch(eoa, hex"ef01000000000000000000000000000000000000000001");
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, wrapped));
        vm.prank(eoa, eoa);
        guard.noteSilence(wrapped, g, r);
        vm.etch(eoa, "");
        _look();
        assertEq(guard.silenceRecord(wrapped, g, r).source, address(reader));
    }

    function test_ASourceWithoutTimesMustBeSeenSilentEveryDay() public {
        _bindReader();
        reader.set(0);
        _look();
        for (uint256 i; i < 29; ++i) {
            vm.warp(_now() + 24 hours);
            linkUsd.touch();
            _look();
        }
        assertEq(guard.silenceRecord(wrapped, g, r).countedFor, 29 days);
        vm.warp(_now() + 24 hours);
        linkUsd.touch();
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, wrapped));
        guard.confirmSilence(wrapped, g, r);
        vm.prank(eoa, eoa);
        guard.confirmSilence(wrapped, g, r);
        assertTrue(guard.silenceRecord(wrapped, g, r).ended);

        // One gap over 24 hours and the thirty days start again.
        vm.warp(_now() + 24 hours + 1);
        linkUsd.touch();
        assertEq(guard.silenceRecord(wrapped, g, r).recordedAt, 0);
        _look();
        IPriceSilence.SilenceRecord memory s = guard.silenceRecord(wrapped, g, r);
        assertEq(s.countedFor, 0);
        assertEq(s.confirmedAt, 0);
        // Anyone clears it in any call that finds the source answering.
        reader.set(1.1e18);
        guard.noteSilence(wrapped, g, r);
    }

    /// @notice A feed that can't be read gives no time either, so its silence
    ///         rests on the daily looks; once it can be read again, its own
    ///         time proves the silence whole.
    function test_AFeedThatCannotBeReadGivesNoTime() public {
        vm.warp(_now() + 26 hours);
        bytes memory q = abi.encodeWithSignature("latestRoundData()");
        vm.mockCallRevert(address(linkUsd), q, "gone");
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, link));
        guard.noteSilence(link, g, r);
        vm.prank(eoa, eoa);
        guard.noteSilence(link, g, r);
        vm.warp(_now() + 25 hours);
        assertEq(_rec().recordedAt, 0, "not seen for more than a day");
        vm.clearMockedCalls();
        assertEq(_rec().countedFor, 25 hours, "its newest answer is older than the record");
    }

    /// @notice A rate's underlying and its market feed are sources too.
    function test_TheUnderlyingsSourceIsASourceOfTheToken() public {
        _bindReader();
        vm.warp(_now() + 26 hours);
        guard.noteSilence(wrapped, g, r);
        assertEq(guard.silenceRecord(wrapped, g, r).source, address(linkUsd));
    }

    /// @notice A rate feed and a market feed with a window of their own: no
    ///         record of silence starts while the token still has a price, nor
    ///         before the general limit; and a new answer of nil distrusts the
    ///         price but is an answer, so the feed has no record of silence.
    function test_AWindowedFeedIsSilentOnlyAfterThePriceRefuses() public {
        VersionFeed rf = new VersionFeed("wLINK / LINK", 18, 1.1e18);
        VersionFeed mf = new VersionFeed("LINK / USD", 8, 11e8);
        uint32[2] memory windows = [uint32(1 hours), 24 hours];
        for (uint256 i; i < 2; ++i) {
            _touchAll(rf, mf);
            _bindFeeds(rf, mf, windows[i]);
            for (uint256 k; k < 2; ++k) {
                VersionFeed silent = k == 0 ? rf : mf;
                _touchAll(rf, mf);
                vm.warp(_now() + 25 hours);
                (k == 0 ? mf : rf).touch();
                linkUsd.touch();
                // At 25 hours the 24-hour feed still counts; the 1-hour one
                // stopped long ago. Neither is silent yet.
                assertEq(
                    uint8(_statusOf(wrapped)),
                    uint8(i == 0 ? IPriceGuard.PriceStatus.Divergent : IPriceGuard.PriceStatus.Priced)
                );
                assertEq(_noted(), address(0), "no record before the general limit");
                vm.warp(_now() + 1);
                assertEq(uint8(_statusOf(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent));
                assertEq(_noted(), address(silent), "silent only now");
                vm.warp(_now() + 1);
                silent.touch();
                assertEq(uint8(_statusOf(wrapped)), uint8(IPriceGuard.PriceStatus.Priced));
                assertEq(_noted(), address(0), "its answer ends the record");

                vm.warp(_now() + 1);
                silent.set(0);
                assertEq(uint8(_statusOf(wrapped)), uint8(IPriceGuard.PriceStatus.Divergent), "nil is no price");
                assertEq(_noted(), address(0), "but it is an answer");
                silent.set(k == 0 ? int256(1.1e18) : int256(11e8));
            }
        }
    }

    // ─── Kept by the source ──────────────────────────────────────────────

    /// @notice One record serves every price version and every asset that
    ///         names the source; a version that names another has none.
    /// @custom:spec PRC-353 functional
    function test_TheRecordIsTheSourcesAndOutlivesOtherSettings() public {
        _record();
        uint64 at = _rec().recordedAt;
        vm.warp(_now() + 10 days);
        _set(PriceGuardState.Kind.PythMaxStaleness, 120);
        _bindReader(); // a later version, and an asset that rests on the same feed
        IPriceSilence.SilenceRecord memory s = _rec();
        assertEq(s.recordedAt, at, "another setting changed, not the source");
        assertEq(s.countedFor, 10 days);
        assertEq(guard.silenceRecord(wrapped, g, r).recordedAt, at, "the token rests on the same source");

        (uint64 g0, uint64 r0) = (g, r);
        VersionFeed next = new VersionFeed("LINK / USD", 8, 11e8);
        _setFeed(link, address(linkUsd), address(next));
        (g, r) = guard.priceVersion();
        assertEq(_rec().recordedAt, 0, "the new version names another source");
        assertEq(guard.silenceRecord(link, g0, r0).recordedAt, at, "the old one keeps its record");
    }

    /// @notice Two silent sources of one asset each have their own record,
    ///         made in one look; the confirmed one speaks for the asset.
    function test_EachSilentSourceHasItsOwnRecord() public {
        _bindReader();
        vm.warp(_now() + 26 hours);
        reader.set(0);
        vm.expectEmit(address(guard));
        emit SilenceRecorded(wrapped, address(reader), 30 days, 72 hours, 10);
        vm.expectEmit(address(guard));
        emit SilenceRecorded(wrapped, address(linkUsd), 30 days, 72 hours, 10);
        _look();
        // Nobody looks at the reader again; the feed's own time carries its.
        vm.warp(_now() + 30 days);
        guard.confirmSilence(wrapped, g, r);
        IPriceSilence.SilenceRecord memory s = guard.silenceRecord(wrapped, g, r);
        assertEq(s.source, address(linkUsd));
        assertTrue(s.ended);
        _look(); // the reader's days start again, and change nothing here
        s = guard.silenceRecord(wrapped, g, r);
        assertEq(s.source, address(linkUsd));
        assertTrue(s.ended);
    }

    // ─── No price, whatever the reason ───────────────────────────────────

    /// @notice A source that answers nil for good: the asset counts as ended
    ///         once it has been seen without a price every day of its long
    ///         wait and that is confirmed. A stop of any kind counts too: the
    ///         record asks for the price alone.
    function test_long_NoPriceForTheWholeLongWait() public {
        _nil();
        uint64 at = uint64(_now());
        _daily(link, 179);
        assertEq(_rec().waitFor, 180 days);
        assertEq(_rec().countedFor, 179 days);
        vm.prank(eoa, eoa);
        vm.expectRevert(
            abi.encodeWithSelector(IPriceSilence.SilenceWaitNotOver.selector, link, 179 days, 180 days)
        );
        guard.confirmSilence(link, g, r);
        vm.warp(_now() + 24 hours);
        linkUsd.set(0);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceNeedsOwnCall.selector, link));
        guard.confirmSilence(link, g, r);
        assertFalse(_rec().ended, "nobody confirmed it");
        vm.expectEmit(address(guard));
        emit SilenceConfirmed(link, address(0), at);
        vm.prank(eoa, eoa);
        guard.confirmSilence(link, g, r);
        assertTrue(_rec().ended);
        assertEq(_rec().source, address(0));
        assertEq(_rec().halvings, 10);
        linkUsd.set(10e8);
        assertFalse(_rec().ended, "a price, and it is over in the same block");
        vm.expectEmit(address(guard));
        emit SilenceCleared(link, address(0), at);
        guard.noteSilence(link, g, r);
        assertEq(_rec().recordedAt, 0);
    }

    function test_long_AGapOverADayStartsTheDaysAgain() public {
        _nil();
        _daily(link, 100);
        vm.warp(_now() + 24 hours + 1);
        assertEq(_rec().recordedAt, 0);
        _lookAt(link);
        assertEq(_rec().countedFor, 0);
    }

    /// @notice A confirmed record needs its daily sighting too.
    function test_long_AConfirmedRecordLapsesUnseen() public {
        _longEnded(link);
        vm.warp(_now() + 24 hours + 1);
        assertFalse(_rec().ended);
        assertEq(_rec().recordedAt, 0);
    }

    /// @notice The guard has a price, but nobody can use it: the token's
    ///         decimals can't be read. It has no price that is vouched for,
    ///         and once they can be read again the record is over.
    function test_long_ATokenWhoseDecimalsCannotBeReadHasNoPrice() public {
        bytes memory q = abi.encodeWithSignature("decimals()");
        vm.mockCallRevert(link, q, "gone");
        for (uint256 i; i < 180; ++i) {
            _lookAt(link);
            vm.warp(_now() + 24 hours);
            linkUsd.touch();
        }
        vm.prank(eoa, eoa);
        guard.confirmSilence(link, g, r);
        (uint256 price,) = guard.getAssetPrice(link);
        assertGt(price, 0, "the source answers");
        assertTrue(_rec().ended);
        uint256 most = LibNumeraireValue.MAX_TOKEN_DECIMALS;
        vm.mockCall(link, q, abi.encode(most + 1));
        assertTrue(_rec().ended, "more than the platform values anywhere");
        vm.mockCall(link, q, abi.encode(most));
        assertFalse(_rec().ended, "the same limit as every valuation");
        vm.clearMockedCalls();
        assertFalse(_rec().ended);
    }

    /// @notice The record of a source comes first: it is confirmed after its
    ///         own wait, and the longer one beside it neither holds that up
    ///         nor speaks for the asset.
    function test_long_ASourcesRecordGoesFirst() public {
        vm.warp(_now() + 25 hours + 1);
        _lookAt(link);
        assertEq(_rec().source, address(linkUsd));
        _daily(link, 30);
        vm.prank(eoa, eoa);
        guard.confirmSilence(link, g, r);
        assertTrue(_rec().ended);
        assertEq(_rec().source, address(linkUsd));
        vm.prank(eoa, eoa);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.SilenceAlreadyConfirmed.selector, link));
        guard.confirmSilence(link, g, r);
        // It answers, but nothing of use: the asset's own days ran on.
        linkUsd.set(0);
        assertEq(_rec().source, address(0));
        assertEq(_rec().countedFor, 30 days);
        assertFalse(_rec().ended);
    }

    /// @notice A look that lacks a confirming reading says nothing: it makes
    ///         no record, and ends none.
    function test_long_AMissingConfirmingReadingIsNoSighting() public {
        bytes memory e = abi.encodeWithSelector(IPriceGuard.CrossCheckReadingNeeded.selector, link, bytes32("x"));
        vm.mockCallRevert(address(guard), abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (link)), e);
        vm.prank(eoa, eoa);
        vm.expectRevert(e);
        guard.noteSilence(link, g, r);
        vm.clearMockedCalls();
        linkUsd.set(0);
        _lookAt(link);
        vm.mockCallRevert(address(guard), abi.encodeCall(IPriceGuard.getAssetPriceCloseOut, (link)), e);
        vm.prank(eoa, eoa);
        vm.expectRevert(e);
        guard.noteSilence(link, g, r);
        assertEq(_rec().recordedAt, _now(), "it stands");
        // A silent source is still recorded beside it.
        vm.warp(_now() + 25 hours + 1);
        guard.noteSilence(link, g, r);
        assertEq(_rec().source, address(linkUsd));
    }

    /// @notice The record is the asset's and reads the version in force: a
    ///         call that names an older version can neither make nor end it.
    function test_long_TheVersionACallNamesChangesNothing() public {
        VersionFeed next = new VersionFeed("LINK / USD", 8, 11e8);
        _setFeed(link, address(linkUsd), address(next));
        linkUsd.set(0);
        vm.prank(eoa, eoa);
        vm.expectRevert(abi.encodeWithSelector(IPriceSilence.NoSilence.selector, link));
        guard.noteSilence(link, g, r);
        linkUsd.set(10e8);
        next.set(0);
        _lookAt(link);
        (g, r) = guard.priceVersion();
        assertEq(_rec().recordedAt, _now());
    }

    function test_long_AnOutageIsNotCounted() public {
        _nil();
        SequencerOutageRecord log = PriceGuardReader(guard.READER()).CLOCK().RECORD();
        _daily(link, 10);
        log.record();
        seq.setStatus(1, _now());
        vm.warp(_now() + 23 hours);
        log.record();
        linkUsd.set(0);
        seq.setStatus(0, _now());
        vm.warp(_now() + 1 hours);
        log.record();
        assertEq(_rec().countedFor, 10 days);
        linkUsd.set(0);
        _lookAt(link);
        assertEq(_rec().countedFor, 10 days);
    }

    function test_long_AnOpenRecordKeepsItsWait() public {
        linkUsd.set(0);
        _lookAt(link);
        _set(PriceGuardState.Kind.LongWait, 120 days);
        assertEq(_rec().waitFor, 180 days);
        linkUsd.set(10e8);
        guard.noteSilence(link, g, r);
        linkUsd.set(0);
        _lookAt(link);
        assertEq(_rec().waitFor, 120 days);
    }

    // ─── The figures ─────────────────────────────────────────────────────

    /// @notice PRM-140 to PRM-142: changed by the delayed change inside their
    ///         ranges; a record keeps the figures it began with.
    function test_AnOpenRecordKeepsTheFiguresItBeganWith() public {
        _record();
        _set(PriceGuardState.Kind.LastResortWait, 21 days);
        _set(PriceGuardState.Kind.LastSaleLength, 7 days);
        _set(PriceGuardState.Kind.LastSaleHalvings, 6);
        (uint64 g2,) = guard.priceVersion();
        assertEq(g2, g, "they are timings, not price settings");
        IPriceSilence.SilenceRecord memory s = _rec();
        assertEq(s.waitFor, 30 days);
        assertEq(s.saleFor, 72 hours);
        assertEq(s.halvings, 10);
        vm.warp(_now() + 1);
        linkUsd.touch();
        guard.noteSilence(link, g, r);
        vm.warp(_now() + 26 hours);
        guard.noteSilence(link, g, r);
        s = _rec();
        assertEq(s.waitFor, 21 days);
        assertEq(s.saleFor, 7 days);
        assertEq(s.halvings, 6);
    }

    function test_TheFiguresStayInsideTheirRanges() public {
        _refused(PriceGuardState.Kind.LastResortWait, 21 days - 1);
        _refused(PriceGuardState.Kind.LastResortWait, 90 days + 1);
        _refused(PriceGuardState.Kind.LastSaleLength, 24 hours - 1);
        _refused(PriceGuardState.Kind.LastSaleLength, 7 days + 1);
        _refused(PriceGuardState.Kind.LastSaleHalvings, 5);
        _refused(PriceGuardState.Kind.LastSaleHalvings, 13);
        _refused(PriceGuardState.Kind.LongWait, 120 days - 1);
        _refused(PriceGuardState.Kind.LongWait, 365 days + 1);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _record() internal {
        vm.warp(_now() + 25 hours + 1);
        guard.noteSilence(link, g, r);
    }

    function _confirmed() internal {
        _record();
        vm.warp(_now() + 30 days);
        guard.confirmSilence(link, g, r);
        assertTrue(_rec().ended);
    }

    function _look() internal {
        _lookAt(wrapped);
    }

    function _lookAt(address asset) internal {
        vm.prank(eoa, eoa);
        guard.noteSilence(asset, g, r);
    }

    /// @dev One look now, and one after each of `days_` days.
    function _daily(address asset, uint256 days_) internal {
        _lookAt(asset);
        for (uint256 i; i < days_; ++i) {
            vm.warp(_now() + 24 hours);
            if (_nilEveryDay) linkUsd.set(0);
            _lookAt(asset);
        }
    }

    /// @dev LINK's source answers nil from now on, each day anew.
    function _nil() internal {
        linkUsd.set(0);
        _nilEveryDay = true;
    }

    function _longEnded(address asset) internal {
        _nil();
        _daily(asset, 180);
        vm.prank(eoa, eoa);
        guard.confirmSilence(asset, g, r);
        assertTrue(_rec().ended);
    }

    function _bindReader() internal {
        reader = new SetRateReader();
        reader.set(1.1e18);
        guard.proposeRateBinding(
            wrapped,
            PriceGuardState.RateBinding({
                underlying: link,
                source: address(reader),
                sourceIsReader: true,
                rateHeartbeat: 0,
                marketFeed: address(0),
                marketHeartbeat: 0,
                maxRiseBpsPerDay: 50,
                maxFallBps: 500
            })
        );
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        (g, r) = guard.priceVersion();
    }

    /// @dev WRAPPED priced by the rate feed `rf` with the market feed `mf`,
    ///      both publishing at least every `window` seconds.
    function _bindFeeds(VersionFeed rf, VersionFeed mf, uint32 window) internal {
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](2);
        bool again = guard.isRatePriced(wrapped);
        cs[0] = VaipakamFeedRegistry.Change({
            base: wrapped,
            quote: link,
            kind: VaipakamFeedRegistry.EntryKind.Rate,
            expectedFeed: again ? address(rf) : address(0),
            feed: address(rf),
            feedDecimals: 18,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: window,
            pair: "wLINK / LINK"
        });
        cs[1] = VaipakamFeedRegistry.Change({
            base: wrapped,
            quote: USD,
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: again ? address(mf) : address(0),
            feed: address(mf),
            feedDecimals: 8,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: window,
            pair: "LINK / USD"
        });
        reg.execute(reg.propose(cs, keccak256("directory"), 20261115), cs);
        guard.proposeRateBinding(
            wrapped,
            PriceGuardState.RateBinding({
                underlying: link,
                source: address(rf),
                sourceIsReader: false,
                rateHeartbeat: window,
                marketFeed: address(mf),
                marketHeartbeat: window,
                maxRiseBpsPerDay: 50,
                maxFallBps: 500
            })
        );
        guard.executeChange(PriceGuardState.Kind.RateBinding, _w(wrapped));
        (g, r) = guard.priceVersion();
    }

    function _touchAll(VersionFeed rf, VersionFeed mf) internal {
        rf.touch();
        mf.touch();
        linkUsd.touch();
    }

    function _statusOf(address asset) internal view returns (IPriceGuard.PriceStatus s) {
        (s,,) = guard.getAssetPriceStatus(asset);
    }

    /// @dev Look for WRAPPED through a contract, so only a named source can be
    ///      recorded; the source of the open record, zero for none.
    function _noted() internal returns (address) {
        try guard.noteSilence(wrapped, g, r) {} catch {}
        IPriceSilence.SilenceRecord memory s = guard.silenceRecord(wrapped, g, r);
        return s.recordedAt == 0 ? address(0) : s.source;
    }

    function _set(PriceGuardState.Kind k, uint256 v) internal {
        guard.proposeChange(k, 0, bytes32(v));
        guard.executeChange(k, 0);
    }

    function _refused(PriceGuardState.Kind k, uint256 v) internal {
        vm.expectRevert(
            abi.encodeWithSelector(PriceGuardState.InvalidChange.selector, k, bytes32(0), bytes32(v))
        );
        guard.proposeChange(k, 0, bytes32(v));
    }

    function _rec() internal view returns (IPriceSilence.SilenceRecord memory) {
        return guard.silenceRecord(link, g, r);
    }

    function _setFeed(address base, address expected, address feed) internal {
        VaipakamFeedRegistry.Change[] memory cs = new VaipakamFeedRegistry.Change[](1);
        cs[0] = VaipakamFeedRegistry.Change({
            base: base,
            quote: USD,
            kind: VaipakamFeedRegistry.EntryKind.Price,
            expectedFeed: expected,
            feed: feed,
            feedDecimals: 8,
            category: VaipakamFeedRegistry.Category.Low,
            heartbeat: 3600,
            pair: "LINK / USD"
        });
        reg.execute(reg.propose(cs, keccak256("directory"), 20261115), cs);
    }

    function _w(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    function _now() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }
}
