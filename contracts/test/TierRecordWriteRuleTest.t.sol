// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {TierRecordHarness, TierRecordReferenceWriter, TierBalanceVaultStub} from "./helpers/TierRecordHarness.sol";

/// @title TierRecordWriteRuleTest
/// @notice #4184 — the tier record writes only what a read needs.
///         Differential: three harnesses run the SAME accumulator facet
///         reads over the same balance history and differ only in the
///         write rule:
///         - `neu`: the #4184 rule, driven by the history as it comes;
///         - `ref`: the rule before #4184, with a refresh run just before
///           each change of balance — every tier read must EQUAL it;
///         - `old`: the rule before #4184, driven by the history as it
///           comes — every tier read must be NEVER MORE GENEROUS than it.
contract TierRecordWriteRuleTest is Test {
    TierRecordHarness internal neu;
    TierRecordHarness internal ref;
    TierRecordHarness internal old;
    TierBalanceVaultStub internal stub;
    address internal user = makeAddr("holder");
    uint256 internal now_;
    uint256[] internal stamped;

    function setUp() public {
        address facet = ArtifactDeploy.deploy(type(VPFIDiscountAccumulatorFacet).name);
        address refWriter = address(new TierRecordReferenceWriter());
        neu = new TierRecordHarness(facet, address(0), true);
        ref = new TierRecordHarness(facet, refWriter, true);
        old = new TierRecordHarness(facet, refWriter, true);
        stub = new TierBalanceVaultStub();
        neu.setVault(user, address(stub));
        ref.setVault(user, address(stub));
        old.setVault(user, address(stub));
        now_ = 400 days + 3 hours;
        vm.warp(now_);
    }

    // ─── Drivers ────────────────────────────────────────────────────────

    function _warp(uint256 by) internal {
        now_ += by;
        vm.warp(now_);
    }

    /// @dev A change of balance (or none, when `bal` equals the current
    ///      one): the reference gets its refresh first.
    function _setBalance(uint256 bal) internal {
        ref.refresh(user);
        stub.set(bal);
        ref.refresh(user);
        neu.refresh(user);
        old.refresh(user);
    }

    /// @dev A refresh with no change of balance (a loan start, a poke).
    function _refresh() internal {
        ref.refresh(user);
        neu.refresh(user);
        old.refresh(user);
    }

    function _stamp(uint256 loanId) internal {
        neu.stamp(loanId, user, false);
        ref.stamp(loanId, user, false);
        old.stamp(loanId, user, false);
        stamped.push(loanId);
    }

    function _view(TierRecordHarness h) internal view returns (VPFIDiscountAccumulatorFacet) {
        return VPFIDiscountAccumulatorFacet(address(h));
    }

    /// @dev Every tier read: equal to the reference, never above `old`.
    function _check(string memory at) internal view {
        (uint8 nt, uint16 nb) = neu.tier(user);
        (uint8 rt, uint16 rb) = ref.tier(user);
        (uint8 ot, uint16 ob) = old.tier(user);
        assertEq(nt, rt, string.concat(at, ": tier equals the reference"));
        assertEq(nb, rb, string.concat(at, ": discount equals the reference"));
        assertLe(nt, ot, string.concat(at, ": tier never above the old rule"));
        assertLe(nb, ob, string.concat(at, ": discount never above the old rule"));
        assertEq(
            abi.encode(_view(neu).explainTier(user)),
            abi.encode(_view(ref).explainTier(user)),
            string.concat(at, ": explanation equals the reference")
        );
        for (uint256 i; i < stamped.length; ++i) {
            VPFIDiscountAccumulatorFacet.LenderHoldView memory n = _view(neu).lenderHoldDiscountView(stamped[i], user);
            assertEq(
                abi.encode(n),
                abi.encode(_view(ref).lenderHoldDiscountView(stamped[i], user)),
                string.concat(at, ": lender entry reading equals the reference")
            );
            assertLe(
                n.holdBps,
                _view(old).lenderHoldDiscountView(stamped[i], user).holdBps,
                string.concat(at, ": lender hold discount never above the old rule")
            );
        }
    }

    // ─── Differential fuzz ──────────────────────────────────────────────

    function _pickBalance(uint256 r, uint256 cur) internal pure returns (uint256) {
        uint256 k = r % 11;
        if (k == 0) return 0;
        if (k == 1) return cur; // a "change" that changes nothing
        if (k == 2) return 50e18; // under tier 1
        if (k == 3) return 100e18; // tier 1 edge
        if (k == 4) return 999e18;
        if (k == 5) return 1_000e18; // tier 2 edge
        if (k == 6) return 5_000e18; // tier 3 edge
        if (k == 7) return 25_000e18; // tier 4
        if (k == 8) return cur + 1; // dust rise
        if (k == 9) return cur > 1 ? cur - 1 : 0; // dust fall
        return (r >> 8) % 30_000e18;
    }

    function _pickWarp(uint256 r) internal pure returns (uint256) {
        uint256 k = r % 8;
        if (k == 0) return 1 hours;
        if (k == 1) return 6 hours;
        if (k == 2) return 23 hours;
        if (k == 3) return 1 days;
        if (k == 4) return 2 days;
        if (k == 5) return 4 days;
        if (k == 6) return 13 days;
        return 31 days;
    }

    /// forge-config: default.fuzz.runs = 300
    function testFuzz_EveryTierReadEqualsTheReference_NeverAboveTheOldRule(uint256 seed) public {
        uint256 cur;
        for (uint256 step; step < 40; ++step) {
            uint256 r = uint256(keccak256(abi.encode(seed, step)));
            uint256 op = r % 12;
            if (op < 4) {
                _warp(_pickWarp(r >> 16));
            } else if (op < 9) {
                cur = _pickBalance(r >> 16, cur);
                _setBalance(cur);
            } else if (op < 11) {
                _refresh();
            } else {
                _stamp(step + 1);
            }
            _check(vm.toString(step));
        }
        // Let the whole history age out through the look-backs.
        for (uint256 i; i < 6; ++i) {
            _warp(6 days);
            _check("aging");
        }
    }

    // ─── The named histories ───────────────────────────────────────────

    /// @dev A holding well past the minimum holding period, at tier 2.
    function _settledHolding() internal {
        _setBalance(1_000e18);
        _warp(10 days);
        _check("settled");
    }

    function test_UnchangedRefreshThenRiseSameDay() public {
        _settledHolding();
        _warp(1 days);
        _refresh();
        _check("refresh");
        _warp(1 hours);
        _setBalance(6_000e18);
        _check("rise");
        (,,, LibVaipakam.DaySnapshot memory d) = neu.record(user);
        assertEq(d.dayMin, 1_000e18, "the day's lowest is the balance carried in");
        assertEq(d.dayClose, 6_000e18);
    }

    function test_RiseAsTheDaysFirstWrite_CountsTheCarriedBalance() public {
        _settledHolding();
        _warp(1 days);
        _setBalance(6_000e18);
        _check("rise");
        (,,, LibVaipakam.DaySnapshot memory n) = neu.record(user);
        (,,, LibVaipakam.DaySnapshot memory o) = old.record(user);
        assertEq(n.dayMin, 1_000e18, "#4184: the carried balance is the day's lowest");
        assertEq(o.dayMin, 6_000e18, "the old rule recorded the rise as the day's lowest");
        // Later, after the TWA has caught up, the old rule reaches tier 3 one
        // day early; the new rule waits for the rise's own day to leave the
        // look-back, as the reference does.
        for (uint256 i; i < 32; ++i) {
            _warp(1 days);
            _check("after the rise");
        }
    }

    function test_FallAsTheDaysFirstWrite() public {
        _settledHolding();
        _warp(1 days);
        _setBalance(200e18);
        _check("fall");
        (,,, LibVaipakam.DaySnapshot memory n) = neu.record(user);
        assertEq(n.dayMin, 200e18);
        assertEq(n.dayClose, 200e18);
        (uint8 t,) = neu.tier(user);
        assertEq(t, 1, "a fall caps the tier the same day");
    }

    function test_FirstStake_WritesOnlyTodaysRow() public {
        // A refresh with nothing held writes nothing.
        vm.record();
        neu.refresh(user);
        (, bytes32[] memory writes) = vm.accesses(address(neu));
        assertEq(writes.length, 0, "no balance, no write");

        ref.refresh(user);
        stub.set(1_000e18);
        ref.refresh(user);
        old.refresh(user);
        vm.record();
        neu.refresh(user);
        (, writes) = vm.accesses(address(neu));
        // Today's row, the day marker, the holding's start day and second,
        // and the holder registry's three words: no row before its day.
        assertLe(writes.length, 7, "a first stake writes no rows before its day");
        (uint16 lastUpdate, uint40 startSec, uint16 startDay, LibVaipakam.DaySnapshot memory d) = neu.record(user);
        uint16 today = uint16(now_ / 1 days);
        assertEq(lastUpdate, today);
        assertEq(startSec, now_);
        assertEq(startDay, today);
        assertEq(d.dayId, today);
        assertEq(d.dayMin, 1_000e18, "a first stake records the new balance");
        assertEq(d.dayClose, 1_000e18);
        for (uint256 i; i < 5; ++i) {
            _warp(1 days);
            _check("after the first stake");
        }
    }

    function test_UnchangedRefresh_WritesNothing() public {
        _settledHolding();
        _warp(3 days);
        vm.record();
        neu.refresh(user);
        (, bytes32[] memory writes) = vm.accesses(address(neu));
        assertEq(writes.length, 0, "an unchanged balance writes no row and no marker");
        _check("unchanged");
    }

    function test_EndThenRestartSameDay() public {
        _settledHolding();
        _warp(1 days);
        _setBalance(0);
        _check("ended");
        _warp(2 hours);
        _setBalance(2_000e18);
        _check("restarted");
        for (uint256 i; i < 5; ++i) {
            _warp(1 days);
            _check("after the restart");
        }
    }

    function test_ProjectedExpiry_StaysTheSentinel() public {
        _settledHolding();
        assertEq(_view(neu).getTierExpirySec(user), type(uint40).max);
    }

    // ─── Rule 1: a network that is not the canonical one ───────────────

    function test_NonCanonical_KeepsNoHistory_QueuesNothing() public {
        TierRecordHarness mirror = new TierRecordHarness(address(neu.facet()), address(0), false);
        mirror.setVault(user, address(stub));
        mirror.setRewardMessenger(makeAddr("messenger"));
        stub.set(5_000e18);
        vm.expectCall(address(mirror), abi.encodeWithSignature("protocolBroadcastTierUpdate(address)", user), 0);
        vm.record();
        mirror.refresh(user);
        (, bytes32[] memory writes) = vm.accesses(address(mirror));
        assertEq(writes.length, 0, "no rows, no markers, nothing queued");
        (uint16 lastUpdate, uint40 startSec,,) = mirror.record(user);
        assertEq(lastUpdate, 0);
        assertEq(startSec, 0);
    }
}
