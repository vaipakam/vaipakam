// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LoanFiguresFacet} from "../src/facets/LoanFiguresFacet.sol";

/**
 * @title  LoanFigureSettingsTest
 * @notice The settings behind a new loan's figures: each keeps its own range,
 *         and no change of any one of them may leave a cap closer to its
 *         liquidation line than the margin (PRC-618), a least cap at or above
 *         a tier's cap (PRM-083), or a closing line too low for the highest
 *         line (PRM-170). Every case stands one unit inside and one outside.
 */
contract LoanFigureSettingsTest is SetupTest {
    LoanFiguresFacet internal f;

    function setUp() public {
        setupHelper();
        // The platform's own lines, not the ones the shared setup pins.
        TestMutatorFacet(address(diamond)).setTierLiquidationLtvBpsAllRaw(0, 0, 0);
        f = LoanFiguresFacet(address(diamond));
    }

    // ─── Helpers ──────────────────────────────────────────────────────────

    function _outOfRange(bytes32 name, uint256 value, uint256 least, uint256 most)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeWithSelector(IVaipakamErrors.ParameterOutOfRange.selector, name, value, least, most);
    }

    function _tooClose(uint8 tier, uint256 cap, uint256 most) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(LoanFiguresFacet.CapAboveLineLessMargin.selector, tier, cap, most);
    }

    // ─── What is in force with nothing set ────────────────────────────────

    function test_defaults() public view {
        (uint16 margin, uint16 least, uint16 lending, uint16 line, uint16 target, uint256 small) =
            f.getLoanFigureSettings();
        assertEq(margin, 1_000, "ten points below the line");
        assertEq(least, 2_000);
        assertEq(lending, 500, "five times the depth size");
        assertEq(line, 9_500);
        assertEq(target, 10_500);
        assertEq(small, 1_000e18);
    }

    // ─── The margin between a cap and its line (PRC-618) ──────────────────

    /// @dev Tier 3's ceiling, 75%, stands exactly ten points below its line.
    function test_margin_mayNotGrowIntoACeiling() public {
        vm.startPrank(owner);
        vm.expectRevert(_tooClose(3, 7_500, 7_499));
        f.setCapLimits(1_001, 0);
        f.setCapLimits(1_000, 0);
        vm.stopPrank();
    }

    function test_ceilings_stayBelowTheirLines() public {
        vm.startPrank(owner);
        // Each cap also stays at or below its tier's ceiling, so the ceilings
        // go to their own limits first.
        f.setTierLtvParams(6_500, 0, 7_000, 0, 7_500, 0);
        vm.expectRevert(_tooClose(1, 6_501, 6_500));
        f.setTierLtvParams(6_501, 0, 6_900, 0, 7_500, 0);
        vm.expectRevert(_tooClose(2, 7_001, 7_000));
        f.setTierLtvParams(5_500, 0, 7_001, 0, 7_500, 0);
        vm.expectRevert(abi.encodeWithSelector(LoanFiguresFacet.TierLtvCeilTooHigh.selector, uint8(3), 7_501, 7_500));
        f.setTierLtvParams(5_500, 0, 6_900, 0, 7_501, 0);
        f.setTierLtvParams(6_500, 0, 7_000, 0, 7_500, 0);
        vm.stopPrank();
    }

    function test_defaultCaps_stayBelowTheirLines() public {
        vm.startPrank(owner);
        // Ceilings at the margin, so the line alone answers for each cap.
        f.setTierLtvParams(6_500, 0, 7_000, 0, 7_500, 0);
        vm.expectRevert(_tooClose(1, 6_501, 6_500));
        f.setTierMaxInitLtvBps(6_501, 6_600, 6_700);
        vm.expectRevert(_tooClose(2, 7_001, 7_000));
        f.setTierMaxInitLtvBps(6_000, 7_001, 7_100);
        f.setTierMaxInitLtvBps(6_500, 7_000, 7_500);
        vm.stopPrank();
    }

    function test_lines_mayNotFallOntoACap() public {
        vm.startPrank(owner);
        vm.expectRevert(_tooClose(3, 7_500, 7_499));
        f.setTierLiquidationLtvBps(0, 0, 8_499);
        vm.expectRevert(_tooClose(2, 6_900, 6_899));
        f.setTierLiquidationLtvBps(0, 7_899, 0);
        // Tier 1's ceiling, 55%, is ten points below the lowest line it may have.
        f.setTierLiquidationLtvBps(6_500, 7_900, 8_500);
        // With that ceiling raised, the same line is refused.
        f.setTierLiquidationLtvBps(0, 0, 0);
        f.setTierLtvParams(5_501, 0, 6_900, 0, 7_500, 0);
        vm.expectRevert(_tooClose(1, 5_501, 5_500));
        f.setTierLiquidationLtvBps(6_500, 7_900, 8_500);
        vm.stopPrank();
    }

    function test_lines_eachInItsTiersRange() public {
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(LoanFiguresFacet.TierLiquidationLtvBpsTooLow.selector, 6_499, 6_500));
        f.setTierLiquidationLtvBps(6_499, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(LoanFiguresFacet.TierLiquidationLtvBpsTooHigh.selector, 8_801, 8_800));
        f.setTierLiquidationLtvBps(0, 0, 8_801);
        vm.expectRevert(
            abi.encodeWithSelector(LoanFiguresFacet.NonMonotoneTierLiquidationLtvBps.selector, 8_000, 7_950, 8_500)
        );
        f.setTierLiquidationLtvBps(8_000, 7_950, 0);
        vm.stopPrank();
    }

    // ─── The least cap ────────────────────────────────────────────────────

    function test_leastCap_belowEveryTiersCap() public {
        vm.startPrank(owner);
        f.setCapLimits(0, 4_000);
        vm.expectRevert(_outOfRange("leastCap", 4_000, 1_000, 3_999));
        f.setTierMaxInitLtvBps(4_000, 6_000, 6_500);
        f.setTierMaxInitLtvBps(4_001, 6_000, 6_500);
        vm.stopPrank();
    }

    function test_capLimits_ranges() public {
        vm.startPrank(owner);
        vm.expectRevert(_outOfRange("capLineMargin", 499, 500, 3_000));
        f.setCapLimits(499, 0);
        vm.expectRevert(_outOfRange("capLineMargin", 3_001, 500, 3_000));
        f.setCapLimits(3_001, 0);
        vm.expectRevert(_outOfRange("leastCap", 999, 1_000, 4_000));
        f.setCapLimits(0, 999);
        vm.expectRevert(_outOfRange("leastCap", 4_001, 1_000, 4_000));
        f.setCapLimits(0, 4_001);
        vm.expectEmit(address(diamond));
        emit LoanFiguresFacet.CapLimitsSet(500, 1_000);
        f.setCapLimits(500, 1_000);
        vm.stopPrank();
    }

    // ─── The closing line and the target ──────────────────────────────────

    /// @dev The highest line over the closing line is at most 94%, whichever
    ///      of the two is changed.
    function test_closingLine_andHighestLine_eitherChanged() public {
        vm.startPrank(owner);
        f.setClosingFigures(9_200, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(LoanFiguresFacet.ClosingLineTooLow.selector, 9_200, 8_649));
        f.setTierLiquidationLtvBps(0, 0, 8_649);
        f.setTierLiquidationLtvBps(0, 0, 8_648);

        f.setClosingFigures(0, 0, 0);
        f.setTierLiquidationLtvBps(0, 0, 8_800);
        vm.expectRevert(abi.encodeWithSelector(LoanFiguresFacet.ClosingLineTooLow.selector, 9_361, 8_800));
        f.setClosingFigures(9_361, 0, 0);
        f.setClosingFigures(9_362, 0, 0);
        vm.stopPrank();
    }

    function test_closingFigures_ranges() public {
        vm.startPrank(owner);
        vm.expectRevert(_outOfRange("closingLine", 9_199, 9_200, 9_800));
        f.setClosingFigures(9_199, 0, 0);
        vm.expectRevert(_outOfRange("closingLine", 9_801, 9_200, 9_800));
        f.setClosingFigures(9_801, 0, 0);
        vm.expectRevert(_outOfRange("closingTarget", 10_199, 10_200, 12_000));
        f.setClosingFigures(0, 10_199, 0);
        vm.expectRevert(_outOfRange("closingTarget", 12_001, 10_200, 12_000));
        f.setClosingFigures(0, 12_001, 0);
        vm.expectRevert(_outOfRange("verySmallDebt", 99, 100, 10_000));
        f.setClosingFigures(0, 0, 99);
        vm.expectRevert(_outOfRange("verySmallDebt", 10_001, 100, 10_000));
        f.setClosingFigures(0, 0, 10_001);
        vm.expectEmit(address(diamond));
        emit LoanFiguresFacet.ClosingFiguresSet(9_800, 12_000, 10_000);
        f.setClosingFigures(9_800, 12_000, 10_000);
        vm.stopPrank();
    }

    /// @dev Ethereum's very small debt is its own default.
    function test_verySmallDebt_onEthereum() public {
        vm.chainId(1);
        (,,,,, uint256 small) = f.getLoanFigureSettings();
        assertEq(small, 5_000e18);
    }

    // ─── The lending limit ────────────────────────────────────────────────

    /// @dev Never above the exposure limit in force, whichever is changed.
    function test_lendingLimit_neverAboveTheExposureLimit() public {
        CollateralConcentrationFacet c = CollateralConcentrationFacet(address(diamond));
        vm.startPrank(owner);
        vm.expectRevert(_outOfRange("lendingLimit", 99, 100, 500));
        f.setLendingLimit(99);
        vm.expectRevert(_outOfRange("lendingLimit", 501, 100, 500));
        f.setLendingLimit(501);
        c.setExposureLimit(2_000);
        vm.expectRevert(_outOfRange("lendingLimit", 2_001, 100, 2_000));
        f.setLendingLimit(2_001);
        vm.expectEmit(address(diamond));
        emit LoanFiguresFacet.LendingLimitSet(2_000);
        f.setLendingLimit(2_000);
        c.setExposureLimit(400);
        vm.stopPrank();
        (,, uint16 lending,,,) = f.getLoanFigureSettings();
        assertEq(lending, 400, "an exposure limit lowered later binds it too");
    }

    // ─── Who may change them ──────────────────────────────────────────────

    function test_settings_adminOnly() public {
        bytes[6] memory calls = [
            abi.encodeCall(f.setCapLimits, (0, 0)),
            abi.encodeCall(f.setClosingFigures, (0, 0, 0)),
            abi.encodeCall(f.setLendingLimit, (0)),
            abi.encodeCall(f.setTierLiquidationLtvBps, (0, 0, 0)),
            abi.encodeCall(f.setTierMaxInitLtvBps, (0, 0, 0)),
            abi.encodeCall(f.setTierLtvParams, (5_500, 0, 6_900, 0, 7_500, 0))
        ];
        for (uint256 i; i < calls.length; ++i) {
            vm.prank(borrower);
            (bool ok,) = address(diamond).call(calls[i]);
            assertFalse(ok, "only the admin");
            vm.prank(owner);
            (ok,) = address(diamond).call(calls[i]);
            assertTrue(ok, "the admin may restore every default");
        }
    }
}
