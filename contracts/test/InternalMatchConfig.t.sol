// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/**
 * @title InternalMatchConfig.t.sol
 * @notice PR3 of the internal-match scaffold work
 *         (`docs/DesignsAndPlans/InternalLiquidationLedger.md`).
 *         Covers the config surface and its range bounds:
 *           - default kill-switch state (`false`),
 *           - default values for the priority window + bot incentive,
 *           - boundary acceptance (at the cap) for both tunables,
 *           - revert paths above each cap,
 *           - kill-switch effect on the `getMatchEligibleLoans` view.
 *         The matching execution body lands in PR4+; this suite is
 *         purely about the governance / view surface.
 *
 *         Inherits from `SetupTest` so the diamond comes pre-wired
 *         with `ConfigFacet`, `MetricsFacet`, and the per-tier
 *         liquidation pin from setUp (8500 across all tiers).
 */
contract InternalMatchConfigTest is SetupTest {
    function _one(uint256 v) private pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = v;
    }

    function setUp() public {
        setupHelper();
    }

    function test_defaultStateIsDisabled() public view {
        (bool enabled, uint256 incentive, bool incentiveSet) =
            ConfigFacet(address(diamond)).getInternalMatchConfigBundle();
        assertFalse(enabled, "kill-switch defaults to false");
        assertFalse(incentiveSet, "the fee rate was never set, so it reads as the default");
        // Disabled state returns the EFFECTIVE values (overrides OR
        // library defaults) so the frontend can still surface what
        // would apply once the flag flips.
        assertEq(incentive, uint256(LibVaipakam.DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG));
    }

    function test_setInternalMatchEnabled_flipsFlag() public {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        (bool enabled,,) = ConfigFacet(address(diamond)).getInternalMatchConfigBundle();
        assertTrue(enabled, "flag should be true after setter");

        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(false);
        (enabled,,) = ConfigFacet(address(diamond)).getInternalMatchConfigBundle();
        assertFalse(enabled, "flag flips back to false");
    }

    /// @notice #4131 — the default fee rate is 150 BPS (1.5% per leg).
    function test_defaultFeeRateIs150Bps() public pure {
        assertEq(uint256(LibVaipakam.DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG), 150, "the default is 1.5%");
    }

    /// @notice #4131 (design ruling 2026-12-01) — a fee rate of 0 is a real
    ///         setting: the getter reads 0 and reports it as set.
    function test_setInternalMatchFeeBps_zeroFeeIsReachable() public {
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 0);
        (, uint256 incentive, bool incentiveSet) =
            ConfigFacet(address(diamond)).getInternalMatchConfigBundle();
        assertEq(incentive, 0, "a fee of exactly zero");
        assertTrue(incentiveSet, "reported as set, not as the default");
    }

    /// @notice #4131 — setting the default's own figure reads the same figure
    ///         and reports it as set; the event carries the real rate.
    function test_setInternalMatchFeeBps_150ReadsAsSet() public {
        vm.expectEmit(address(diamond));
        emit LibFeeLevels.FeeLevelChanged(LibFeeLevels.Fee.MatchFee, address(0), _one(150), _one(150));
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), 150);
        (, uint256 incentive, bool incentiveSet) = ConfigFacet(address(diamond)).getInternalMatchConfigBundle();
        assertEq(incentive, 150, "the rate set");
        assertTrue(incentiveSet, "reported as set");
    }

    function test_setInternalMatchFeeBps_acceptsBoundary() public {
        // At-cap values must be accepted (≤ cap, not strict <).
        vm.prank(owner);
        LibTestFees.setInternalMatchFeeBps(address(diamond), LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG
        );
        (, uint256 incentive,) =
            ConfigFacet(address(diamond)).getInternalMatchConfigBundle();
        assertEq(incentive, uint256(LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG));
    }

    function test_setInternalMatchFeeBps_revertsIncentiveAboveCap() public {
        uint16 over = LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG + 1;
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector,
                LibFeeLevels.Fee.MatchFee,
                0,
                uint256(over),
                0,
                uint256(LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG)
            )
        );
        LibTestFees.setInternalMatchFeeBps(address(diamond), over);
    }

    function test_setInternalMatchEnabled_notAdminReverts() public {
        // Caller without ADMIN_ROLE must be rejected.
        address notAdmin = address(0xBEEF);
        vm.prank(notAdmin);
        vm.expectRevert();
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
    }

    function test_setInternalMatchFeeBps_notAdminReverts() public {
        address notAdmin = address(0xBEEF);
        vm.prank(notAdmin);
        vm.expectRevert();
        LibTestFees.setInternalMatchFeeBps(address(diamond), 100);
    }

    function test_getMatchEligibleLoans_emptyWhileDisabled() public view {
        // With kill-switch off (default), the view returns empty
        // even for permissive filter bounds.
        (uint256[] memory loanIds, uint256 nextIdx) =
            MetricsFacet(address(diamond)).getMatchEligibleLoans(0, 10_000, 0, 100);
        assertEq(loanIds.length, 0, "view returns empty while disabled");
        assertEq(nextIdx, 0, "nextIdx is 0 on disabled-path early exit");
    }

    function test_getMatchEligibleLoans_emptyOnDegenerateFilter() public {
        // Enable, then pass an inverted filter (min > max) — view
        // should return empty with `nextIdx == startIdx` (degenerate
        // input bypasses the iteration entirely).
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        (uint256[] memory loanIds, uint256 nextIdx) =
            MetricsFacet(address(diamond)).getMatchEligibleLoans(9_000, 5_000, 7, 50);
        assertEq(loanIds.length, 0);
        assertEq(nextIdx, 7, "nextIdx echoes startIdx on degenerate filter");
    }

    function test_getMatchEligibleLoans_emptyOnMaxScanZero() public {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        (uint256[] memory loanIds, uint256 nextIdx) =
            MetricsFacet(address(diamond)).getMatchEligibleLoans(0, 10_000, 3, 0);
        assertEq(loanIds.length, 0);
        assertEq(nextIdx, 3, "nextIdx echoes startIdx on maxScan == 0");
    }
    /// @dev Five active loans, every one reading 99% LTV.
    function _scaffoldFiveHighLtvLoans() internal {
        vm.prank(owner);
        ConfigFacet(address(diamond)).setInternalMatchEnabled(true);
        for (uint256 id = 1; id <= 5; ++id) {
            LibVaipakam.Loan memory l;
            l.id = id;
            l.lender = lender;
            l.borrower = borrower;
            l.status = LibVaipakam.LoanStatus.Active;
            l.collateralAmount = 1e18;
            l.liquidationLtvBpsAtInit = 8_500;
            l.startTime = uint64(block.timestamp);
            l.durationDays = 30;
            TestMutatorFacet(address(diamond)).scaffoldActiveLoan(id, l);
        }
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(uint256(9_900))
        );
    }

    /// @dev #2751 — one call reads at most `maxScan` rows, whatever the band
    ///      matches: a band no loan falls in costs `maxScan` rows (the
    ///      match's test of the loan reads the LTV once, the band once), not
    ///      a walk of the whole list.
    function test_getMatchEligibleLoans_readsAtMostMaxScanRows() public {
        _scaffoldFiveHighLtvLoans();
        vm.expectCall(
            address(diamond), abi.encodeWithSelector(RiskFacet.calculateLTV.selector), 4
        );
        (uint256[] memory ids, uint256 nextIdx) =
            MetricsFacet(address(diamond)).getMatchEligibleLoans(0, 5_000, 0, 2);
        assertEq(ids.length, 0, "no row matched");
        assertEq(nextIdx, 2, "the empty page still advanced by maxScan rows");
    }

    /// @dev #2751 — empty pages advance the cursor to the end, and a call
    ///      from the end makes no progress, which is how a caller stops.
    function test_getMatchEligibleLoans_cursorReachesTheEnd() public {
        _scaffoldFiveHighLtvLoans();
        (uint256[] memory ids, uint256 nextIdx) =
            MetricsFacet(address(diamond)).getMatchEligibleLoans(0, 5_000, 2, 2);
        assertEq(ids.length, 0);
        assertEq(nextIdx, 4);
        (ids, nextIdx) = MetricsFacet(address(diamond)).getMatchEligibleLoans(0, 5_000, 4, 2);
        assertEq(nextIdx, 5, "the scan stops at the list's end");
        (ids, nextIdx) = MetricsFacet(address(diamond)).getMatchEligibleLoans(0, 5_000, 5, 2);
        assertEq(ids.length, 0);
        assertEq(nextIdx, 5, "a call from the end makes no progress: the caller stops");

        // An oversized maxScan reads to the end instead of overflowing, and
        // a matching band returns every row it read.
        (ids, nextIdx) = MetricsFacet(address(diamond)).getMatchEligibleLoans(
            0, 10_000, 1, type(uint256).max
        );
        assertEq(ids.length, 4);
        assertEq(ids[0], 2);
        assertEq(nextIdx, 5);
    }
}
