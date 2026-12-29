// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {RateReference} from "../src/oracle/reference/RateReference.sol";
import {RateReferenceReads} from "../src/oracle/reference/RateReferenceReads.sol";
import {IRateReference} from "../src/interfaces/IRateReference.sol";
import {MockRateSource} from "../src/oracle/reference/MockRateSource.sol";

/// @title RateReferenceFixedReadsDifferentialTest — #4173 check 1.
/// @notice Removing the floating-only parts of the rate reference must not
///         change any fixed-rate read. One recorded history (rate moves, a
///         market-unusual stretch, a new series opened over the live one) is
///         replayed, and every fixed-rate read at two moments (the term
///         average and its parts, both linked rates, the warning band,
///         "market unusual", the status, and the averaged windows) is folded
///         into one digest. `RECORDED_DIGEST` is the digest the same history
///         gave on the reference as it stood before #4173 (main at
///         9cfe517b576, which took the Diamond as a fourth constructor
///         argument and nothing else differs in this test), so a changed
///         figure anywhere fails here. Each figure is also logged, so a
///         failure names what moved under `-vv`.
contract RateReferenceFixedReadsDifferentialTest is Test {
    /// @dev The digest of the fixed-rate reads on the pre-#4173 reference.
    bytes32 internal constant RECORDED_DIGEST = 0x3b74437bed97ed04f092a3a79d4e53d6e497131355d3f830c0f2e9386d90a4db;

    RateReference internal rr;
    MockRateSource[5] internal src;
    address internal constant ASSET = address(0xA55E7);
    address internal owner = address(0xA11CE);
    uint256 internal constant PCT = 1e16;
    uint256 internal now_;
    bytes32 internal digest;

    function setUp() public {
        vm.chainId(31337);
        now_ = 1_800_000_000 - 1 hours;
        vm.warp(now_);
        rr = new RateReference(owner, address(0x6A2D), 0);
        for (uint256 i; i < 5; ++i) {
            src[i] = new MockRateSource(address(this));
            src[i].setRate(ASSET, 5 * PCT);
        }
    }

    function _cfg(uint256 n, uint16 step) internal view returns (IRateReference.SeriesConfig memory c) {
        c.sources = new IRateReference.Source[](n);
        for (uint256 i; i < n; ++i) {
            c.sources[i] = IRateReference.Source(address(src[i]), address(src[i]), bytes32(0));
        }
        c.interval = 1 hours;
        c.minSpacing = 15 minutes;
        c.stepBpsPerHour = step;
        c.toleranceBps = 300;
        c.ceilingBps = 10_000;
    }

    function _propose(uint256 n, uint16 step) internal {
        vm.prank(owner);
        rr.proposeSeries(ASSET, _cfg(n, step));
    }

    function _execute() internal {
        rr.executeChange(IRateReference.Kind.OpenSeries, bytes32(uint256(uint160(ASSET))));
    }

    /// @dev An update, with every source booking its interest in the same
    ///      moment, so a reading is exactly the rate it was given.
    function _update() internal {
        rr.update(ASSET);
        for (uint256 i; i < 5; ++i) {
            src[i].book(ASSET);
        }
    }

    function _setAll(uint256 r) internal {
        for (uint256 i; i < 5; ++i) {
            src[i].setRate(ASSET, r);
        }
    }

    function _fold(string memory what, bytes memory figure) internal {
        digest = keccak256(abi.encode(digest, figure));
        emit log_named_bytes(what, figure);
    }

    function _readAll() internal {
        RateReferenceReads rd = RateReferenceReads(rr.READS());
        uint256[4] memory terms = [uint256(7), 30, 90, 365];
        for (uint256 i; i < terms.length; ++i) {
            _fold("termAverage", abi.encode(rd.termAverage(ASSET, terms[i])));
            (uint256 r1, IRateReference.LinkRefusal f1) = rd.linkedRate(ASSET, terms[i], IRateReference.LinkKind.Reference);
            _fold("linkedRate reference", abi.encode(r1, f1));
            (uint256 r2, IRateReference.LinkRefusal f2) =
                rd.linkedRate(ASSET, terms[i], IRateReference.LinkKind.TermAverage);
            _fold("linkedRate term average", abi.encode(r2, f2));
            _fold("band 500", abi.encode(rd.band(ASSET, terms[i], 500)));
            _fold("band 900", abi.encode(rd.band(ASSET, terms[i], 900)));
        }
        _fold("unusual", abi.encode(rd.unusual(ASSET)));
        IRateReference.Status memory st = rd.status(ASSET);
        _fold(
            "status",
            abi.encode(st.referenceRate, st.index, st.held, st.lastUpdate, st.holding, st.holdingSince, st.stale, st.unusual)
        );
        uint256[5] memory windows = [uint256(1 hours), 24 hours, 7 days, 30 days, 90 days];
        for (uint256 i; i < windows.length; ++i) {
            (bool ok, uint256 avg, IRateReference.AvgReason why) = rr.averaged(ASSET, windows[i]);
            _fold("averaged", abi.encode(ok, avg, why));
        }
    }

    function test_FixedRateReadsMatchTheRecordedFigures() public {
        // The first figure is measured by the update after the proposal, so
        // each series is proposed an hour before the recorded history opens it.
        _propose(4, 50);
        now_ += 1 hours;
        vm.warp(now_);
        _update();
        _execute();
        for (uint256 h = 1; h <= 24 * 100; ++h) {
            if (h == 24 * 10) _setAll(6 * PCT);
            if (h == 24 * 25) _setAll(45 * PCT / 10);
            if (h == 24 * 40) _setAll(9 * PCT); // far from the averages: unusual
            if (h == 24 * 55) _setAll(55 * PCT / 10);
            if (h == 24 * 70 - 1) _propose(5, 100);
            if (h == 24 * 70) _execute(); // a new series over the live one
            if (h == 24 * 85 + 5) {
                // A two-hour gap with no update: held time.
                now_ += 2 hours;
                vm.warp(now_);
            }
            now_ += 1 hours;
            vm.warp(now_);
            _update();
            if (h == 24 * 45) _readAll();
        }
        _readAll();
        emit log_named_bytes32("digest", digest);
        assertEq(digest, RECORDED_DIGEST, "a fixed-rate read changed");
    }
}
