// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {LibVaultCommitmentTypes} from "../src/vault/LibVaultCommitmentTypes.sol";

/**
 * @title DiamondBornPausedTest
 * @notice Pins the post-rehearsal hardening from
 *         `docs/internal/ContractFollowupsFromRehearsal-2026-05-06.md`
 *         Item 2: the Diamond MUST be paused at construction time.
 *         Since #945 the deploy script no longer unpauses at all: the
 *         Diamond stays paused until `Launch.s.sol` has read every launch
 *         readiness check off the chain (on production, until the
 *         Timelock executes the unpause).
 *
 *         Why it matters: the deploy script lands two `diamondCut`
 *         transactions (split because the full 32-facet cut blows
 *         the gas cap). Between cut 1/2 and cut 2/2 the Diamond is
 *         in a half-cut state — half-2 selectors are unmapped.
 *         Today they revert via `FunctionDoesNotExist`, but a future
 *         fallback that swallows revert reasons would turn that
 *         window into a foot-gun. Born-paused defends in depth: any
 *         half-cut selector with `whenNotPaused` reverts
 *         {EnforcedPause} regardless of the fallback's behavior.
 *
 *         The matching contract surface is at
 *         {VaipakamDiamond.constructor} (last write before exit),
 *         {DeployDiamond.s.sol} step 5e (which now leaves it paused) and
 *         `Launch.s.sol` (`test/deploy/LaunchTest.t.sol`).
 */
contract DiamondBornPausedTest is Test {
    VaipakamDiamond internal diamond;
    HelperTest internal helper;

    function setUp() public {
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));
        helper = new HelperTest();
    }

    /// @notice Right out of the constructor — before any facet cut
    ///         lands beyond DiamondCutFacet — the Diamond reports
    ///         paused == true. That's the half-cut-window guard
    ///         this test pins.
    function test_diamondBornPaused_beforeAnyCut() public view {
        // Read directly via LibPausable's namespaced storage. We
        // can't go through `AdminFacet.paused()` here because the
        // AdminFacet hasn't been cut yet — that's the whole point.
        // A storage-slot read confirms the constructor wrote `true`.
        assertTrue(_pausedDirect(), "diamond must be born paused");
    }

    /// @notice After AdminFacet is cut + AccessControl is initialized,
    ///         the public `paused()` view also reports true. Confirms
    ///         the constructor's storage write is observed via the
    ///         normal post-cut accessor — same fact, two windows.
    function test_diamondBornPaused_afterAdminCut() public {
        _addAccessControlAndAdmin();
        AccessControlFacet(address(diamond)).initializeAccessControl();
        assertTrue(
            AdminFacet(address(diamond)).paused(),
            "paused() must return true post-cut"
        );
    }

    /// @notice The deploy-script's final step calls
    ///         {AdminFacet.unpause}; this test pins that the call
    ///         lands the bit back to false. Mirrors `DeployDiamond.s.sol`
    ///         step 5e exactly.
    function test_unpauseFlipsTheBit() public {
        _addAccessControlAndAdmin();
        AccessControlFacet(address(diamond)).initializeAccessControl();
        assertTrue(AdminFacet(address(diamond)).paused());

        AdminFacet(address(diamond)).unpause();

        assertFalse(
            AdminFacet(address(diamond)).paused(),
            "post-unpause paused() must be false"
        );
    }

    /// @notice Off the named test networks no unpause opens a platform that
    ///         was never open: the first opening is `launch`.
    function test_firstOpeningIsTheLaunch_offTestNetworks() public {
        _addAccessControlAndAdmin();
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet admin = AdminFacet(address(diamond));
        (bool paused_, uint64 epoch) = admin.pauseState();
        assertTrue(paused_);

        vm.chainId(8453);
        vm.expectRevert(IVaipakamErrors.NotLaunched.selector);
        admin.unpause();
        vm.expectRevert(IVaipakamErrors.NotLaunched.selector);
        admin.unpauseIfPauseEpoch(epoch);
        assertTrue(admin.paused());

        // Once opened, every later pause is lifted by the ordinary unpauses.
        vm.chainId(84532);
        admin.unpauseIfPauseEpoch(epoch);
        vm.chainId(8453);
        admin.pause();
        (, epoch) = admin.pauseState();
        admin.unpauseIfPauseEpoch(epoch);
        admin.pause();
        admin.unpause();
        assertFalse(admin.paused());
    }

    /// @notice A Diamond with no owner, or whose cut facet has no code, could
    ///         never gain a facet, so neither can be built.
    function test_constructorRefusesNoOwnerAndNoCutFacetCode() public {
        address cutFacet = ArtifactDeploy.deploy(type(DiamondCutFacet).name);
        vm.expectRevert(VaipakamDiamond.ZeroOwner.selector);
        new VaipakamDiamond(address(0), cutFacet);
        address empty = makeAddr("no code");
        vm.expectRevert(abi.encodeWithSelector(VaipakamDiamond.CutFacetHasNoCode.selector, empty));
        new VaipakamDiamond(address(this), empty);
    }

    /// @notice While in the born-paused state, any facet selector
    ///         gated by `whenNotPaused` must revert
    ///         `LibPausable.EnforcedPause`. Uses {OfferCreateFacet.createOffer}
    ///         as the canary — its modifier ordering hits
    ///         `whenNotPaused` first, before any role / oracle /
    ///         input-validation work, so the revert is observable
    ///         even with a default-zero argument struct.
    function test_whenNotPausedReverts_inBornPausedState() public {
        _addAccessControlAndAdmin();
        AccessControlFacet(address(diamond)).initializeAccessControl();

        bytes4[] memory selectors = helper.getOfferCreateFacetSelectors();
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(OfferCreateFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        LibVaipakam.CreateOfferParams memory params;
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        // The pause refuses before any proof is looked at, so an empty one serves.
        LibVaultCommitmentTypes.VaultProof memory none;
        OfferCreateFacet(address(diamond)).createOffer(params, type(uint64).max, none);
    }

    // ─── helpers ────────────────────────────────────────────────────────────

    function _addAccessControlAndAdmin() internal {
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AccessControlFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getAccessControlFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(AdminFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helper.getAdminFacetSelectors()
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// @dev Read `LibPausable.PausableStorage.paused` directly via the
    ///      namespaced storage slot. Used to assert the
    ///      constructor's write before any facet that exposes
    ///      `paused()` has been added.
    function _pausedDirect() internal view returns (bool result) {
        // keccak256(abi.encode(uint256(keccak256("vaipakam.storage.Pausable")) - 1)) & ~bytes32(uint256(0xff))
        bytes32 slot =
            0x2160e84a745d8897ad2778886d40d3563c8bc30c059c5f2173e21e9d47057400;
        bytes32 raw = vm.load(address(diamond), slot);
        // First field of `PausableStorage` is `bool paused` — packed
        // in the low byte of slot 0.
        return uint256(raw) & 0xff != 0;
    }
}
