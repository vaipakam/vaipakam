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
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/// @title FeeLevelsTest
/// @notice The opening fee (#4226, #4536): the amount by the day under the
///         yearly limit, in the first period and after it, no step anywhere,
///         the four bounded settings (zero settable), the change event and the
///         one read that states the settings and their bounds. When a change
///         waits is `FeeRiseWaitTest`'s.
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
        (
            uint256 r1,
            uint256 n,
            uint256 y,
            uint256 limit,
            uint256 maxR1,
            uint256 minN,
            uint256 maxN,
            uint256 maxY,
            uint256 maxLimit
        ) = fees.getLoanInitiationFee();
        assertEq(r1, 20, "0.2% for the first period");
        assertEq(n, 30, "a 30-day first period");
        assertEq(y, 80, "0.8% a year after it");
        assertEq(limit, 120, "never more than 1.2% a year");
        assertEq(maxR1, 30);
        assertEq(minN, 7);
        assertEq(maxN, 90);
        assertEq(maxY, 120);
        assertEq(maxLimit, 180);
        (uint256 tFee, uint256 lFee) = config.getFeesConfig();
        assertEq(tFee, 1000, "interest share default is 10%");
        assertEq(lFee, 20, "the views' base rate is the first-period rate");
    }

    // ── The amount by the day ────────────────────────────────────────────

    /// @dev PRM-176 (#4536): the formula or the yearly limit by the day,
    ///      whichever is less. The two meet between 121 and 122 days.
    function test_amountByTheDay() public view {
        // Under the limit: P x 1.2% x t / 365.
        assertEq(_fee(1), (P * 120 * 1) / (365 * 10_000));
        assertEq(_fee(7), (P * 120 * 7) / (365 * 10_000)); // $2.30
        assertEq(_fee(30), (P * 120 * 30) / (365 * 10_000)); // $9.86
        assertEq(_fee(90), (P * 120 * 90) / (365 * 10_000)); // $29.59
        assertEq(_fee(122), (P * 120 * 122) / (365 * 10_000));
        // Past it, the formula: P x (0.2% + 0.8% x (t - 30) / 365).
        assertEq(_fee(123), (P * (20 * 365 + 80 * 93)) / (365 * 10_000));
        assertEq(_fee(180), (P * (20 * 365 + 80 * 150)) / (365 * 10_000)); // $52.88
        assertEq(_fee(365), (P * (20 * 365 + 80 * 335)) / (365 * 10_000)); // $93.42
        assertEq(_fee(395), 100e18); // 0.2% + 0.8% x 365 / 365 = 1%
        assertEq(_fee(730), (P * (20 * 365 + 80 * 700)) / (365 * 10_000));
    }

    /// The figures the owner approved, in cents on 10,000.
    function test_amountsAsApproved() public view {
        uint256 cent = 1e16;
        assertEq(_fee(7) / cent, 230);
        assertEq((_fee(30) + cent / 2) / cent, 986);
        assertEq(_fee(90) / cent, 2958);
        assertEq((_fee(180) + cent / 2) / cent, 5288);
        assertEq((_fee(365) + cent / 2) / cent, 9342);
    }

    function test_quotedRatesBracketTheExactRate() public view {
        (, uint256 down, uint256 up) = fees.quoteLoanInitiationFee(P, 73);
        assertEq(down, 24); // 120 x 73 / 365
        assertEq(up, 24);
        (, down, up) = fees.quoteLoanInitiationFee(P, 1);
        assertEq(down, 0); // 120 / 365 of a basis point
        assertEq(up, 1);
        (, down, up) = fees.quoteLoanInitiationFee(P, 365);
        assertEq(down, 93); // 34100 / 365 = 93.42…
        assertEq(up, 94);
    }

    /// The amount never falls as the term grows, and there is no step where
    /// the first period ends or where the limit stops binding: one more day
    /// adds at most the steepest of the daily rates.
    function test_noStepAndNonDecreasing() public view {
        uint256 prev = _fee(1);
        uint256 maxStep = (P * 120) / (365 * 10_000) + 1;
        for (uint256 t = 2; t <= 800; ++t) {
            uint256 f = _fee(t);
            assertGe(f, prev, "non-decreasing");
            assertLe(f - prev, maxStep, "no step");
            prev = f;
        }
    }

    /// An extension's added fee telescopes: the fee at the new total term
    /// less the fee already paid sums to one loan of the total term, also
    /// where the limit binds before and not after.
    function test_extensionsTelescope() public view {
        assertEq(_fee(20) + (_fee(45) - _fee(20)) + (_fee(400) - _fee(45)), _fee(400));
    }

    // ── Settings ─────────────────────────────────────────────────────────

    function test_setAndEmit() public {
        vm.expectEmit(address(diamond));
        emit LibFeeLevels.FeeLevelChanged(
            LibFeeLevels.Fee.OpeningFee, address(0), _four(20, 30, 80, 120), _four(10, 60, 110, 180)
        );
        fees.setLoanInitiationFee(10, 60, 110, 180);
        (uint256 r1, uint256 n, uint256 y, uint256 limit,,,,,) = fees.getLoanInitiationFee();
        assertEq(r1, 10);
        assertEq(n, 60);
        assertEq(y, 110);
        assertEq(limit, 180);
        assertEq(_fee(60), 10e18);
        assertEq(_fee(30), 5e18);
        (, uint256 lFee) = config.getFeesConfig();
        assertEq(lFee, 10);
    }

    /// Zero is a setting, not "the default": a zero fee is settable.
    function test_zeroIsSettable() public {
        fees.setLoanInitiationFee(0, 30, 0, 120);
        (uint256 r1,, uint256 y,,,,,,) = fees.getLoanInitiationFee();
        assertEq(r1, 0);
        assertEq(y, 0);
        assertEq(_fee(30), 0);
        assertEq(_fee(4385), 0);
        // A rate of zero for the first period only.
        fees.setLoanInitiationFee(0, 30, 80, 120);
        assertEq(_fee(30), 0);
        assertEq(_fee(395), 80e18);
        // A limit of zero charges nothing whatever the rates.
        fees.setLoanInitiationFee(20, 30, 80, 0);
        assertEq(_fee(365), 0);
    }

    function test_setIsAdminOnly() public {
        vm.prank(attacker);
        vm.expectRevert();
        fees.setLoanInitiationFee(20, 30, 80, 120);
    }

    function test_setBounds() public {
        _expectBad(31, 30, 80, 120, 0, 31, 0, 30); // first-period rate above 0.3%
        _expectBad(20, 6, 80, 120, 1, 6, 7, 90); // first period under 7 days
        _expectBad(20, 91, 80, 120, 1, 91, 7, 90); // first period over 90 days
        _expectBad(20, 30, 121, 120, 2, 121, 0, 120); // yearly rate above 1.2%
        _expectBad(20, 30, 80, 181, 3, 181, 0, 180); // yearly limit above 1.8%
        fees.setLoanInitiationFee(30, 7, 120, 180);
        fees.setLoanInitiationFee(0, 90, 0, 0);
    }

    /// At the widest settings the fee at the longest term the platform
    /// admits stays under the 50% ceiling every protocol fee shares, so the
    /// setter needs no separate ceiling check.
    function test_longestTermUnderFeeCeiling() public {
        fees.setLoanInitiationFee(30, 7, 120, 180);
        assertLe(_fee(4385), P / 2);
    }

    function _expectBad(
        uint16 r1,
        uint16 n,
        uint16 y,
        uint16 limit,
        uint256 part,
        uint256 value,
        uint256 min,
        uint256 max
    ) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector, LibFeeLevels.Fee.OpeningFee, part, value, min, max
            )
        );
        fees.setLoanInitiationFee(r1, n, y, limit);
    }

    function _four(uint256 a, uint256 b, uint256 c, uint256 d) private pure returns (uint256[] memory p) {
        p = new uint256[](4);
        (p[0], p[1], p[2], p[3]) = (a, b, c, d);
    }
}
