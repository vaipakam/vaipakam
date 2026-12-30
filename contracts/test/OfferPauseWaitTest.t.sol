// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {PlainOfferFixture} from "./helpers/PlainOfferFixture.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibTiming} from "../src/libraries/LibTiming.sol";
import {LibOfferMatch} from "../src/libraries/LibOfferMatch.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferBookFacet} from "../src/facets/OfferBookFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OfferPreviewFacet} from "../src/facets/OfferPreviewFacet.sol";
import {MatchPreviewFacet} from "../src/facets/MatchPreviewFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";

/// @title  OfferPauseWaitTest
/// @notice PLT-128 — an offer whose terms were set before the platform's last
///         pause ended can be filled only one hour after that end, so its
///         owner has time to change, close or cancel it. Terms set after the
///         pause, and a request to refinance an open loan, do not wait.
///         The Auto-lend half of the same rule is in `LenderIntentMatch`.
contract OfferPauseWaitTest is PlainOfferFixture {
    uint256 internal constant HOUR = LibTiming.PAUSE_WAIT;

    /// @dev Pause now for `length` seconds.
    /// @return endedAt When it ended, the present time.
    function _pauseFor(uint256 length) internal returns (uint256 endedAt) {
        AdminFacet(address(diamond)).pause();
        endedAt = vm.getBlockTimestamp() + length;
        vm.warp(endedAt);
        AdminFacet(address(diamond)).unpause();
    }

    function _wait(uint256 seconds_) internal returns (uint256 nowAt) {
        nowAt = vm.getBlockTimestamp() + seconds_;
        vm.warp(nowAt);
    }

    function _readyAt(uint256 id) internal view returns (uint256 readyAt) {
        bool pauseRunning;
        (readyAt, pauseRunning) = OfferBookFacet(address(diamond)).getOfferReadyAt(id);
        assertFalse(pauseRunning, "no pause runs");
    }

    /// @dev `id` is refused at every second before `readyAt` that the test
    ///      names, and fills at it. The view names the same second.
    function _assertAcceptOpensAt(uint256 id, uint256 readyAt) internal {
        assertEq(_readyAt(id), readyAt, "the view names the same moment");
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _termsAt(id, readyAt - 1);
        assertEq(
            uint256(OfferPreviewFacet(address(diamond)).previewAccept(id, borrower).errorCode),
            uint256(OfferAcceptFacet.AcceptError.TermsTooFresh),
            "the preview refuses it too"
        );
        vm.expectRevert(abi.encodeWithSelector(LibTiming.PauseEndedRecently.selector, readyAt));
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig);

        vm.warp(readyAt);
        assertEq(
            uint256(OfferPreviewFacet(address(diamond)).previewAccept(id, borrower).errorCode),
            uint256(OfferAcceptFacet.AcceptError.None),
            "the preview opens at the same second"
        );
        vm.prank(borrower);
        assertGt(OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig), 0, "fills from the end of the hour");
    }

    // ─── The hour ───────────────────────────────────────────────────

    function test_accept_waitsTheHourAfterAPause() public {
        uint256 id = _createLender(0);
        _wait(1 days);
        _assertAcceptOpensAt(id, _pauseFor(2 days) + HOUR);
    }

    function test_match_waitsTheHourForEitherLeg() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        uint256 lo = _createLender(0);
        _wait(1 days);
        uint256 endedAt = _pauseFor(1 days);
        // The borrower's request is new, so only the standing offer waits.
        uint256 bo = _createBorrower(0);

        vm.warp(endedAt + HOUR - 1);
        assertEq(
            uint256(
                MatchPreviewFacet(address(diamond)).previewMatch(lo, bo, address(this), address(this)).errorCode
            ),
            uint256(LibOfferMatch.MatchError.TermsTooFresh)
        );
        vm.expectRevert(abi.encodeWithSelector(LibTiming.PauseEndedRecently.selector, endedAt + HOUR));
        OfferMatchFacet(address(diamond)).matchOffers(lo, bo);

        vm.warp(endedAt + HOUR);
        assertGt(OfferMatchFacet(address(diamond)).matchOffers(lo, bo), 0);
    }

    /// @notice An auto-pause that nobody lifted ends by itself: the hour runs
    ///         from the end of its window, not from its start.
    function test_accept_hourRunsFromTheEndOfAnAutoPauseThatRanOut() public {
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.WATCHER_ROLE, address(this));
        uint256 id = _createLender(0);
        _wait(1 days);
        AdminFacet(address(diamond)).autoPause("anomaly");
        uint256 endsAt = AdminFacet(address(diamond)).pausedUntil();
        assertGt(endsAt, vm.getBlockTimestamp(), "a window is open");

        (, bool pauseRunning) = OfferBookFacet(address(diamond)).getOfferReadyAt(id);
        assertTrue(pauseRunning, "the view says a pause runs");
        vm.warp(endsAt);
        _assertAcceptOpensAt(id, endsAt + HOUR);
    }

    /// @notice Two pauses close together: the hour starts again after the
    ///         second, also for an offer posted between the two.
    function test_accept_theHourStartsAgainAfterASecondPause() public {
        uint256 id = _createLender(0);
        _wait(1 days);
        _pauseFor(1 hours);
        _wait(30 minutes);
        uint256 between = _createLender(0);
        assertEq(_readyAt(between), vm.getBlockTimestamp() + AGE, "new terms, no hour");
        uint256 endedAt = _pauseFor(10 minutes);
        assertEq(_readyAt(between), endedAt + HOUR, "posted before the second pause ended");
        _assertAcceptOpensAt(id, endedAt + HOUR);
    }

    /// @notice An old pause says nothing about an offer posted since.
    function test_accept_termsSetAfterThePauseWaitOnlyTheShortAge() public {
        _pauseFor(1 days);
        uint256 at = vm.getBlockTimestamp();
        uint256 id = _createLender(0);
        assertEq(_readyAt(id), at + AGE);
        (LibAcceptTerms.AcceptTerms memory t, bytes memory sig) = _termsAt(id, at + AGE);
        vm.prank(borrower);
        assertGt(OfferAcceptFacet(address(diamond)).acceptOffer(id, t, sig), 0);
    }

    // ─── What ends the wait, and what does not ──────────────────────

    /// @notice The owner looked at the terms after the pause, so they stand
    ///         as new ones from that edit.
    function test_accept_anEditInTheHourEndsTheWait() public {
        uint256 id = _createLender(0);
        _wait(1 days);
        _pauseFor(1 days);
        uint256 editedAt = _wait(10 minutes);
        vm.prank(lender);
        OfferMutateFacet(address(diamond)).setOfferRate(id, 600, 600, 0, 0, false, type(uint64).max);
        assertEq(_readyAt(id), editedAt + AGE);
    }

    /// @notice An owner can also take the offer back inside the hour.
    function test_cancel_worksInsideTheHour() public {
        uint256 id = _createLender(0);
        _wait(1 days);
        _pauseFor(1 days);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(id);
    }

    /// @notice A request to refinance an open loan does not wait the hour.
    function test_readyAt_refinanceRequestDoesNotWaitTheHour() public {
        uint256 id = _createBorrower(0);
        LibVaipakam.Offer memory o = OfferCancelFacet(address(diamond)).getOffer(id);
        _wait(1 days);
        uint256 endedAt = _pauseFor(1 days);
        assertEq(_readyAt(id), endedAt + HOUR, "an ordinary request waits");
        o.refinanceTargetLoanId = 7;
        TestMutatorFacet(address(diamond)).setOffer(id, o);
        assertEq(_readyAt(id), uint256(o.termsSetAt) + AGE, "a refinance request does not");
    }

    // ─── What the view says ─────────────────────────────────────────

    /// @notice While a manual pause runs its end is not known: the view says
    ///         a pause runs and gives only the short wait.
    function test_readyAt_saysAPauseRuns() public {
        uint256 at = vm.getBlockTimestamp();
        uint256 id = _createLender(0);
        _wait(1 days);
        AdminFacet(address(diamond)).pause();
        (uint256 readyAt, bool pauseRunning) = OfferBookFacet(address(diamond)).getOfferReadyAt(id);
        assertTrue(pauseRunning);
        assertEq(readyAt, at + AGE);
    }

    function test_readyAt_noSuchOfferIsZero() public {
        _pauseFor(1 days);
        assertEq(_readyAt(999_999), 0);
    }
}
