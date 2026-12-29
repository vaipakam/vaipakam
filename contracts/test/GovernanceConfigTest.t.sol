// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";

/// @title GovernanceConfigTest
/// @notice Targeted coverage for the Phase-1 governance-config additions:
///         fallback-split storage + setter + bounds, the zero-fallback
///         default semantics for the two new fields, and the bundle
///         returned by `getFallbackSplit`. The bigger tests — rollup
///         accumulator, loan-init snapshot, yield-fee time-weighted
///         path — live alongside their respective facets' test suites so
///         the full-stack flow can drive them.
contract GovernanceConfigTest is Test {
    VaipakamDiamond diamond;
    ConfigFacet configFacet;
    AccessControlFacet accessControlFacet;
    DiamondCutFacet cutFacet;
    HelperTest helperTest;
    address owner;
    address attacker;

    function setUp() public {
        owner = address(this);
        attacker = makeAddr("attacker");

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        configFacet = ConfigFacet(ArtifactDeploy.deploy(type(ConfigFacet).name));
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(configFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getConfigFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(FeeLevelsFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getFeeLevelsFacetSelectors()
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        // Diamond born paused (LibPausable). Clear via direct
        // storage write since this fixture doesn't cut AdminFacet.
        vm.store(address(diamond), bytes32(uint256(0x2160e84a745d8897ad2778886d40d3563c8bc30c059c5f2173e21e9d47057400)), bytes32(0));
    }

    // ─── Defaults (zero-fallback semantics) ──────────────────────────────

    function testFallbackSplitDefaultsBeforeSet() public view {
        (uint256 lenderBonus, uint256 treasury) =
            ConfigFacet(address(diamond)).getFallbackSplit();
        // Defaults mirror LibVaipakam.FALLBACK_LENDER_BONUS_BPS / TREASURY_BPS.
        assertEq(lenderBonus, 300, "default lender bonus");
        assertEq(treasury, 200, "default treasury");
    }

    // ─── Access control ──────────────────────────────────────────────────

    function testSetFallbackSplitRevertsForNonAdmin() public {
        vm.prank(attacker);
        vm.expectRevert();
        FeeLevelsFacet(address(diamond)).setFallbackSplit(250, 150);
    }

    /// @dev Two smaller parts are no rise, so they apply at once.
    function testSetFallbackSplitSucceedsForAdmin() public {
        FeeLevelsFacet(address(diamond)).setFallbackSplit(250, 150);
        _assertSplit(250, 150);
    }

    function testSetFallbackSplitZeroRestoresDefault() public {
        LibTestFees.setFallbackSplit(address(diamond), 500, 100);
        LibTestFees.setFallbackSplit(address(diamond), 0, 0);
        _assertSplit(300, 200);
        // Each part on its own.
        LibTestFees.setFallbackSplit(address(diamond), 0, 100);
        _assertSplit(300, 100);
    }

    // ─── Limits: 5% to the lender, 3% to the platform (#4525) ────────────

    function testSetFallbackSplitRevertsAboveEitherLimit() public {
        vm.expectRevert(_outOfRange(0, 501, 500));
        FeeLevelsFacet(address(diamond)).setFallbackSplit(501, 100);
        vm.expectRevert(_outOfRange(1, 301, 300));
        FeeLevelsFacet(address(diamond)).setFallbackSplit(100, 301);
        // A 0 stands for the default and does not lift the other's limit.
        vm.expectRevert(_outOfRange(1, 1400, 300));
        FeeLevelsFacet(address(diamond)).setFallbackSplit(0, 1400);
    }

    function testSetFallbackSplitAcceptsBothLimits() public {
        LibTestFees.setFallbackSplit(address(diamond), 500, 300);
        _assertSplit(500, 300);
    }

    // ─── Event emission ──────────────────────────────────────────────────

    /// @dev One smaller and one larger part is a rise: the whole change is
    ///      announced with its date, and the old split applies until then.
    function testSetFallbackSplitMixedChangeIsAnnounced() public {
        // The Diamond has been opened once, so a rise waits (an hour on this
        // test network).
        vm.store(address(diamond), LibPausable.FIRST_UNPAUSE_SLOT, bytes32(uint256(uint160(address(this)))));
        uint64 at = uint64(block.timestamp + 1 hours);
        vm.expectEmit(address(diamond));
        emit LibFeeLevels.FeeRiseAnnounced(
            LibFeeLevels.Fee.FallbackSplit, address(0), _pair(300, 200), _pair(350, 100), at
        );
        FeeLevelsFacet(address(diamond)).setFallbackSplit(350, 100);
        vm.warp(at - 1);
        _assertSplit(300, 200);
        vm.warp(at);
        _assertSplit(350, 100);
    }

    function _assertSplit(uint256 lenderBps, uint256 treasuryBps) private view {
        (uint256 l, uint256 t) = ConfigFacet(address(diamond)).getFallbackSplit();
        assertEq(l, lenderBps, "lender extra");
        assertEq(t, treasuryBps, "platform part");
    }

    function _pair(uint256 a, uint256 b) private pure returns (uint256[] memory p) {
        p = new uint256[](2);
        (p[0], p[1]) = (a, b);
    }

    function _outOfRange(uint256 part, uint256 value, uint256 max) private pure returns (bytes memory) {
        return abi.encodeWithSelector(
            FeeLevelsFacet.FeeOutOfRange.selector, LibFeeLevels.Fee.FallbackSplit, part, value, 0, max
        );
    }
}
