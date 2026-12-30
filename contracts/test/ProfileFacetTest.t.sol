// test/ProfileFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

/**
 * @title ProfileFacetTest
 * @notice Full coverage for ProfileFacet: keeper access and access control.
 */
contract ProfileFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address user1;
    address user2;

    DiamondCutFacet cutFacet;
    ProfileFacet profileFacet;
    AdminFacet adminFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    function setUp() public {
        owner = address(this);
        user1 = makeAddr("user1");
        user2 = makeAddr("user2");

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        profileFacet = ProfileFacet(ArtifactDeploy.deploy(type(ProfileFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](3);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(profileFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getProfileFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(adminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAdminFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

    }

    // ─── Keeper Access ────────────────────────────────────────────────────────

    function testKeeperAccessDefaultOff() public view {
        assertFalse(ProfileFacet(address(diamond)).getKeeperAccess(user1));
    }

    function testSetKeeperAccessEnable() public {
        vm.prank(user1);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        assertTrue(ProfileFacet(address(diamond)).getKeeperAccess(user1));
    }

    function testSetKeeperAccessDisable() public {
        vm.prank(user1);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        vm.prank(user1);
        ProfileFacet(address(diamond)).setKeeperAccess(false);
        assertFalse(ProfileFacet(address(diamond)).getKeeperAccess(user1));
    }

    function testSetKeeperAccessEmitsEvent() public {
        vm.expectEmit(true, false, false, true);
        emit ProfileFacet.KeeperAccessUpdated(user1, true);
        vm.prank(user1);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
    }

    // ─── Phase 6: Per-keeper per-action bitmask ─────────────────────────────

    function testApproveKeeperRevertsOnZeroActions() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).approveKeeper(k, 0);
    }

    function testApproveKeeperRevertsOnOutOfRangeActions() public {
        // #393 v1-d.2 filled the original uint8 bitmask (KEEPER_ACTION_ALL =
        // 0xFF, AUTO_ROLL = 0x80 the last bit). #1221 widened the container to
        // uint16 so bits 8–15 are physically available for future actions, but
        // KEEPER_ACTION_ALL covers only DEFINED bits — 0x140 since #3042 retired
        // bit 4 (0x10, the old REFINANCE delegation) and K1 / K2 (#3790)
        // retired bits 0–3 (sale, offset, listing, early close) and K3 (#3934)
        // retired bits 5 and 7 (extension, auto-roll) — so the validator
        // (`_requireValidKeeperActions`) must reject any undefined bit, high or
        // retired. This is the regression guard for the widening and for the
        // retirement: an undefined action can never be granted.
        address k = makeAddr("keeperA");
        // 0x40 (SIGNED_FILL) — a defined bit — is accepted.
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(k, 0x40);
        assertEq(
            ProfileFacet(address(diamond)).getKeeperActions(user1, k),
            0x40,
            "SIGNED_FILL bit accepted"
        );
        // The empty action set still reverts.
        address k2 = makeAddr("keeperB");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).approveKeeper(k2, 0x00);
        // Bit 9 (0x200) — EXPRESSIBLE in the uint16 param but NOT in
        // KEEPER_ACTION_ALL — must be rejected as an undefined action. Before
        // the widening a high bit couldn't even be passed (uint8 capped at
        // 0xFF); the validator's `~KEEPER_ACTION_ALL` mask now catches it.
        // (Bit 8, 0x100, is DEFINED since #3088: KEEPER_ACTION_LOCK_VAULT.)
        address k3 = makeAddr("keeperC");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).approveKeeper(k3, 0x200);
        // #3042 — the retired REFINANCE bit (0x10) is undefined now and must be
        // rejected, alone or mixed with a defined bit: a refinance is accepted
        // by a lender on the borrower's own offer, never driven by a keeper.
        address k5 = makeAddr("keeperE");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).approveKeeper(k5, 0x10);
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).approveKeeper(k5, LibVaipakam.KEEPER_ACTION_SIGNED_FILL | 0x10);
        assertEq(
            LibVaipakam.KEEPER_ACTION_ALL,
            0x140,
            "ALL is every defined bit: SIGNED_FILL 0x40 and LOCK_VAULT 0x100"
        );
        // K1 / K2 (#3790) — the four retired bits (sale completion, offset
        // completion, listing, early close) grant nothing, and K3 (#3934)
        // retired EXTEND (0x20) and AUTO_ROLL (0x80), whose steps are open to
        // anyone now; each is refused, alone or beside a defined bit, by
        // approveKeeper and setKeeperActions.
        address k6 = makeAddr("keeperF");
        uint16[6] memory retired = [uint16(0x01), 0x02, 0x04, 0x08, 0x20, 0x80];
        for (uint256 i; i < retired.length; i++) {
            vm.prank(user1);
            vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
            ProfileFacet(address(diamond)).approveKeeper(k6, retired[i]);
            vm.prank(user1);
            vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
            ProfileFacet(address(diamond)).approveKeeper(k6, retired[i] | LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
        }
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(k6, LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
        for (uint256 i; i < retired.length; i++) {
            vm.prank(user1);
            vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
            ProfileFacet(address(diamond)).setKeeperActions(k6, retired[i] | LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
        }
        // A mix of a defined low bit and an undefined high bit is also rejected
        // (partial-validity must not slip through).
        address k4 = makeAddr("keeperD");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).approveKeeper(
            k4,
            LibVaipakam.KEEPER_ACTION_SIGNED_FILL | 0x200
        );
    }

    function testApproveKeeperRecordsBitmask() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(
            k,
            LibVaipakam.KEEPER_ACTION_SIGNED_FILL |
                LibVaipakam.KEEPER_ACTION_LOCK_VAULT
        );
        uint16 actions = ProfileFacet(address(diamond)).getKeeperActions(user1, k);
        assertEq(
            actions,
            LibVaipakam.KEEPER_ACTION_SIGNED_FILL |
                LibVaipakam.KEEPER_ACTION_LOCK_VAULT,
            "bitmask must match what was supplied to approveKeeper"
        );
        assertTrue(ProfileFacet(address(diamond)).isApprovedKeeper(user1, k));
    }

    function testApproveKeeperRevertsWhenAlreadyApproved() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(k, LibVaipakam.KEEPER_ACTION_ALL);
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.KeeperAlreadyApproved.selector);
        ProfileFacet(address(diamond)).approveKeeper(k, LibVaipakam.KEEPER_ACTION_SIGNED_FILL);
    }

    function testSetKeeperActionsUpdatesBitmask() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(
            k,
            LibVaipakam.KEEPER_ACTION_SIGNED_FILL
        );
        vm.prank(user1);
        ProfileFacet(address(diamond)).setKeeperActions(
            k,
            LibVaipakam.KEEPER_ACTION_LOCK_VAULT
        );
        assertEq(
            ProfileFacet(address(diamond)).getKeeperActions(user1, k),
            LibVaipakam.KEEPER_ACTION_LOCK_VAULT,
            "bitmask replaced, not OR-ed"
        );
    }

    function testSetKeeperActionsRevertsOnZero() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(k, LibVaipakam.KEEPER_ACTION_ALL);
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.InvalidKeeperActions.selector);
        ProfileFacet(address(diamond)).setKeeperActions(k, 0);
    }

    function testSetKeeperActionsRevertsOnUnapprovedKeeper() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.KeeperNotApproved.selector);
        ProfileFacet(address(diamond)).setKeeperActions(k, LibVaipakam.KEEPER_ACTION_ALL);
    }

    function testRevokeKeeperClearsBitmask() public {
        address k = makeAddr("keeperA");
        vm.prank(user1);
        ProfileFacet(address(diamond)).approveKeeper(k, LibVaipakam.KEEPER_ACTION_ALL);
        vm.prank(user1);
        ProfileFacet(address(diamond)).revokeKeeper(k);
        assertEq(
            ProfileFacet(address(diamond)).getKeeperActions(user1, k),
            0,
            "bitmask cleared on revoke"
        );
        assertFalse(ProfileFacet(address(diamond)).isApprovedKeeper(user1, k));
    }

    function testApproveKeeperMaxWhitelist() public {
        // Per LibVaipakam.MAX_APPROVED_KEEPERS = 5. Sixth add must revert.
        for (uint256 i; i < 5; i++) {
            address k = makeAddr(string.concat("keeper", vm.toString(i)));
            vm.prank(user1);
            ProfileFacet(address(diamond)).approveKeeper(k, LibVaipakam.KEEPER_ACTION_ALL);
        }
        address k6 = makeAddr("keeper6");
        vm.prank(user1);
        vm.expectRevert(IVaipakamErrors.KeeperWhitelistFull.selector);
        ProfileFacet(address(diamond)).approveKeeper(k6, LibVaipakam.KEEPER_ACTION_ALL);
    }
}
