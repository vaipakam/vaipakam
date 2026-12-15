// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

/// @title FeeLevelsTest
/// @notice #4226 — the simple opening fee: the amount by the day in the
///         first period and after it, no step at the first period's end, the
///         three bounded settings (zero settable), the setter's event and the
///         one read that states the settings and their bounds.
contract FeeLevelsTest is Test {
    VaipakamDiamond diamond;
    FeeLevelsFacet fees;
    ConfigFacet config;
    address attacker = makeAddr("attacker");

    uint256 constant P = 10_000e18;

    function setUp() public {
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));
        HelperTest h = new HelperTest();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AccessControlFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: h.getAccessControlFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ConfigFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: h.getConfigFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeLevelsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: h.getFeeLevelsFacetSelectors()
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        // Diamond born paused (LibPausable); clear it directly.
        vm.store(
            address(diamond),
            bytes32(uint256(0x2160e84a745d8897ad2778886d40d3563c8bc30c059c5f2173e21e9d47057400)),
            bytes32(0)
        );
        fees = FeeLevelsFacet(address(diamond));
        config = ConfigFacet(address(diamond));
    }

    function _fee(uint256 termDays) internal view returns (uint256 f) {
        (f,,) = fees.quoteLoanInitiationFee(P, termDays);
    }

    // ── Defaults ─────────────────────────────────────────────────────────

    function test_defaults() public view {
        (uint256 r1, uint256 n, uint256 y, uint256 maxR1, uint256 minN, uint256 maxN, uint256 maxY) =
            fees.getLoanInitiationFee();
        assertEq(r1, 20, "0.2% for the first period");
        assertEq(n, 30, "a 30-day first period");
        assertEq(y, 80, "0.8% a year after it");
        assertEq(maxR1, 50);
        assertEq(minN, 7);
        assertEq(maxN, 90);
        assertEq(maxY, 200);
        (uint256 tFee, uint256 lFee) = config.getFeesConfig();
        assertEq(tFee, 1000, "interest share default is 10%");
        assertEq(lFee, 20, "the views' base rate is the first-period rate");
    }

    // ── The amount by the day ────────────────────────────────────────────

    function test_amountByTheDay() public view {
        // First period: P x 0.2% x t / 30.
        assertEq(_fee(1), (P * 20 * 1) / (30 * 10_000));
        assertEq(_fee(15), 10e18);
        assertEq(_fee(30), 20e18);
        // After it: P x (0.2% + 0.8% x (t - 30) / 365).
        assertEq(_fee(31), (P * (20 * 365 + 80 * 1)) / (365 * 10_000));
        assertEq(_fee(365), (P * (20 * 365 + 80 * 335)) / (365 * 10_000));
        assertEq(_fee(395), 100e18); // 0.2% + 0.8% x 365 / 365 = 1%
        assertEq(_fee(730), (P * (20 * 365 + 80 * 700)) / (365 * 10_000));
    }

    function test_quotedRatesBracketTheExactRate() public view {
        (, uint256 down, uint256 up) = fees.quoteLoanInitiationFee(P, 15);
        assertEq(down, 10);
        assertEq(up, 10);
        (, down, up) = fees.quoteLoanInitiationFee(P, 1);
        assertEq(down, 0); // 20 / 30 of a basis point
        assertEq(up, 1);
        (, down, up) = fees.quoteLoanInitiationFee(P, 365);
        assertEq(down, 93); // 34100 / 365 = 93.42…
        assertEq(up, 94);
    }

    /// The amount never falls as the term grows, and there is no step at the
    /// first period's end: one more day adds at most the steeper of the two
    /// daily rates.
    function test_noStepAndNonDecreasing() public view {
        uint256 prev = _fee(1);
        uint256 maxStep = (P * 20) / (30 * 10_000) + 1; // 0.2% / 30 a day > 0.8% / 365
        for (uint256 t = 2; t <= 800; ++t) {
            uint256 f = _fee(t);
            assertGe(f, prev, "non-decreasing");
            assertLe(f - prev, maxStep, "no step");
            prev = f;
        }
    }

    /// An extension's added fee telescopes: the fee at the new total term
    /// less the fee already paid sums to one loan of the total term.
    function test_extensionsTelescope() public view {
        assertEq(_fee(20) + (_fee(45) - _fee(20)) + (_fee(400) - _fee(45)), _fee(400));
    }

    // ── Settings ─────────────────────────────────────────────────────────

    function test_setAndEmit() public {
        vm.expectEmit(true, false, false, true, address(diamond));
        emit FeeLevelsFacet.LoanInitiationFeeSet(address(this), 20, 30, 80, 10, 60, 150);
        fees.setLoanInitiationFee(10, 60, 150);
        (uint256 r1, uint256 n, uint256 y,,,,) = fees.getLoanInitiationFee();
        assertEq(r1, 10);
        assertEq(n, 60);
        assertEq(y, 150);
        assertEq(_fee(60), 10e18);
        assertEq(_fee(30), 5e18);
        (, uint256 lFee) = config.getFeesConfig();
        assertEq(lFee, 10);
    }

    /// Zero is a setting, not "the default": a zero fee is settable.
    function test_zeroIsSettable() public {
        fees.setLoanInitiationFee(0, 30, 0);
        (uint256 r1,, uint256 y,,,,) = fees.getLoanInitiationFee();
        assertEq(r1, 0);
        assertEq(y, 0);
        assertEq(_fee(30), 0);
        assertEq(_fee(4385), 0);
        // A rate of zero for the first period only.
        fees.setLoanInitiationFee(0, 30, 80);
        assertEq(_fee(30), 0);
        assertEq(_fee(395), 80e18);
    }

    function test_setIsAdminOnly() public {
        vm.prank(attacker);
        vm.expectRevert();
        fees.setLoanInitiationFee(20, 30, 80);
    }

    function test_setBounds() public {
        _expectBad(51, 30, 80); // first-period rate above 0.5%
        _expectBad(20, 6, 80); // first period under 7 days
        _expectBad(20, 91, 80); // first period over 90 days
        _expectBad(20, 30, 201); // yearly rate above 2%
        fees.setLoanInitiationFee(50, 7, 200);
        fees.setLoanInitiationFee(0, 90, 0);
    }

    /// At the widest settings the fee at the longest term the platform
    /// admits stays under the 50% ceiling every protocol fee shares, so the
    /// setter needs no separate ceiling check.
    function test_longestTermUnderFeeCeiling() public {
        fees.setLoanInitiationFee(50, 7, 200);
        assertLe(_fee(4385), P / 2);
    }

    function _expectBad(uint16 r1, uint16 n, uint16 y) internal {
        vm.expectRevert(
            abi.encodeWithSelector(FeeLevelsFacet.InvalidLoanInitiationFee.selector, uint256(r1), uint256(n), uint256(y))
        );
        fees.setLoanInitiationFee(r1, n, y);
    }
}
