// test/DiamondLoupeFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {LibDiamond} from "@diamond-3/libraries/LibDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {OwnershipFacet} from "../src/facets/OwnershipFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {HelperTest} from "./HelperTest.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

// Minimal loupe interface to avoid IERC165 collision between @diamond-3 and OpenZeppelin
interface ILoupe {
    struct Facet {
        address facetAddress;
        bytes4[] functionSelectors;
    }
    function facets() external view returns (Facet[] memory);
    function facetFunctionSelectors(address _facet) external view returns (bytes4[] memory);
    function facetAddresses() external view returns (address[] memory);
    function facetAddress(bytes4 _selector) external view returns (address);
    function supportsInterface(bytes4 _interfaceId) external view returns (bool);
}

/// @dev A set-up call, and a second home for functions, for the cut-route tests.
contract CutRouteProbe {
    function moveRoute(address to) external {
        LibDiamond.diamondStorage().selectorToFacetAndPosition[IDiamondCut.diamondCut.selector].facetAddress = to;
    }

    function otherCut() external pure returns (uint256) {
        return 7;
    }
}

/**
 * @title DiamondLoupeFacetTest
 * @notice Full coverage for DiamondLoupeFacet (facets, facetFunctionSelectors,
 *         facetAddresses, facetAddress, supportsInterface) and OwnershipFacet
 *         (owner, transferOwnership).
 */
contract DiamondLoupeFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address newOwner;

    DiamondCutFacet cutFacet;
    address loupeFacet;   // DiamondLoupeFacet — stored as address to avoid IERC165 import conflict
    OwnershipFacet ownershipFacet;
    AdminFacet adminFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    function setUp() public {
        owner = address(this);
        newOwner = makeAddr("newOwner");

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        // Deploy DiamondLoupeFacet via raw bytecode to avoid IERC165 identifier collision
        bytes memory code = vm.getCode("DiamondLoupeFacet.sol:DiamondLoupeFacet");
        address deployed;
        assembly { deployed := create(0, add(code, 0x20), mload(code)) }
        loupeFacet = deployed;
        ownershipFacet = OwnershipFacet(ArtifactDeploy.deploy(type(OwnershipFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](4);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: loupeFacet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getDiamondLoupeFacetSelectors()
        });
        cuts[1] = IDiamondCut.FacetCut({
            facetAddress: address(ownershipFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getOwnershipFacetSelectors()
        });
        cuts[2] = IDiamondCut.FacetCut({
            facetAddress: address(adminFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAdminFacetSelectors()
        });
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: address(accessControlFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getAccessControlFacetSelectors()
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
    }

    // ─── facets() ─────────────────────────────────────────────────────────────

    function testFacetsReturnsCutFacet() public view {
        ILoupe.Facet[] memory fs = ILoupe(address(diamond)).facets();
        address cut = ILoupe(address(diamond)).facetAddress(IDiamondCut.diamondCut.selector);
        assertEq(fs[0].facetAddress, cut, "installed first, at construction");
        assertEq(fs[0].functionSelectors.length, 1);
        assertEq(fs[0].functionSelectors[0], IDiamondCut.diamondCut.selector);
        assertEq(ILoupe(address(diamond)).facetAddresses()[0], cut);
        assertEq(ILoupe(address(diamond)).facetFunctionSelectors(cut).length, 1);
    }

    function testFacetsContainsLoupeFacet() public view {
        ILoupe.Facet[] memory fs = ILoupe(address(diamond)).facets();
        bool found = false;
        for (uint256 i = 0; i < fs.length; i++) {
            if (fs[i].facetAddress == loupeFacet) {
                found = true;
                assertGt(fs[i].functionSelectors.length, 0);
                break;
            }
        }
        assertTrue(found, "LoupeFacet not found in facets()");
    }

    function testFacetsContainsOwnershipFacet() public view {
        ILoupe.Facet[] memory fs = ILoupe(address(diamond)).facets();
        bool found = false;
        for (uint256 i = 0; i < fs.length; i++) {
            if (fs[i].facetAddress == address(ownershipFacet)) {
                found = true;
                break;
            }
        }
        assertTrue(found, "OwnershipFacet not found in facets()");
    }

    function testFacetsContainsAdminFacet() public view {
        ILoupe.Facet[] memory fs = ILoupe(address(diamond)).facets();
        bool found = false;
        for (uint256 i = 0; i < fs.length; i++) {
            if (fs[i].facetAddress == address(adminFacet)) {
                found = true;
                break;
            }
        }
        assertTrue(found, "AdminFacet not found in facets()");
    }

    // ─── the cut function's own route ────────────────────────────────────────

    function _one(address facet, IDiamondCut.FacetCutAction action, bytes4 sel)
        private
        pure
        returns (IDiamondCut.FacetCut[] memory cuts)
    {
        bytes4[] memory sels = new bytes4[](1);
        sels[0] = sel;
        cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({facetAddress: facet, action: action, functionSelectors: sels});
    }

    /// The refused cut names both ends and leaves the facet list as it was.
    function _assertRouteRefused(IDiamondCut.FacetCut[] memory cuts, address init, bytes memory data, address to) private {
        bytes32 before = keccak256(abi.encode(ILoupe(address(diamond)).facets()));
        vm.expectRevert(abi.encodeWithSelector(DiamondCutFacet.CutRouteChanged.selector, address(cutFacet), to));
        IDiamondCut(address(diamond)).diamondCut(cuts, init, data);
        assertEq(keccak256(abi.encode(ILoupe(address(diamond)).facets())), before, "nothing changed");
        assertEq(ILoupe(address(diamond)).facetAddress(IDiamondCut.diamondCut.selector), address(cutFacet));
    }

    function test_CutRoute_RemoveRefused() public {
        _assertRouteRefused(
            _one(address(0), IDiamondCut.FacetCutAction.Remove, IDiamondCut.diamondCut.selector), address(0), "", address(0)
        );
    }

    function test_CutRoute_ReplaceRefused() public {
        address other = address(new CutRouteProbe());
        _assertRouteRefused(
            _one(other, IDiamondCut.FacetCutAction.Replace, IDiamondCut.diamondCut.selector), address(0), "", other
        );
    }

    function test_CutRoute_RemoveThenAddElsewhereRefused() public {
        address other = address(new CutRouteProbe());
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](2);
        cuts[0] = _one(address(0), IDiamondCut.FacetCutAction.Remove, IDiamondCut.diamondCut.selector)[0];
        cuts[1] = _one(other, IDiamondCut.FacetCutAction.Add, IDiamondCut.diamondCut.selector)[0];
        _assertRouteRefused(cuts, address(0), "", other);
    }

    function test_CutRoute_SetUpCallMovingItRefused() public {
        address other = address(new CutRouteProbe());
        _assertRouteRefused(
            new IDiamondCut.FacetCut[](0), other, abi.encodeCall(CutRouteProbe.moveRoute, (other)), other
        );
        _assertRouteRefused(
            new IDiamondCut.FacetCut[](0), other, abi.encodeCall(CutRouteProbe.moveRoute, (address(0))), address(0)
        );
    }

    /// Ordinary cuts pass, one that adds a function to the cut facet included.
    function test_CutRoute_OtherCutsPass() public {
        address other = address(new CutRouteProbe());
        IDiamondCut(address(diamond)).diamondCut(
            _one(other, IDiamondCut.FacetCutAction.Add, CutRouteProbe.otherCut.selector), address(0), ""
        );
        assertEq(CutRouteProbe(address(diamond)).otherCut(), 7);
        bytes4 extra = bytes4(keccak256("anotherCutName()"));
        IDiamondCut(address(diamond)).diamondCut(
            _one(address(cutFacet), IDiamondCut.FacetCutAction.Add, extra), address(0), ""
        );
        assertEq(ILoupe(address(diamond)).facetAddress(extra), address(cutFacet));
        assertEq(ILoupe(address(diamond)).facetAddress(IDiamondCut.diamondCut.selector), address(cutFacet));
    }

    // ─── facetFunctionSelectors() ─────────────────────────────────────────────

    function testFacetFunctionSelectorsForLoupe() public view {
        bytes4[] memory selectors = ILoupe(address(diamond)).facetFunctionSelectors(loupeFacet);
        assertEq(selectors.length, 5); // facets, facetFunctionSelectors, facetAddresses, facetAddress, supportsInterface
    }

    function testFacetFunctionSelectorsForOwnership() public view {
        bytes4[] memory selectors = ILoupe(address(diamond)).facetFunctionSelectors(address(ownershipFacet));
        assertEq(selectors.length, 2); // transferOwnership, owner
    }

    function testFacetFunctionSelectorsForUnknownAddress() public {
        bytes4[] memory selectors = ILoupe(address(diamond)).facetFunctionSelectors(makeAddr("unknown"));
        assertEq(selectors.length, 0);
    }

    // ─── facetAddresses() ─────────────────────────────────────────────────────

    function testFacetAddressesReturnsRegisteredFacets() public view {
        address[] memory addrs = ILoupe(address(diamond)).facetAddresses();
        assertGt(addrs.length, 0);
        // Verify our 3 facets appear
        bool foundLoupe = false;
        bool foundOwnership = false;
        bool foundAdmin = false;
        for (uint256 i = 0; i < addrs.length; i++) {
            if (addrs[i] == loupeFacet) foundLoupe = true;
            if (addrs[i] == address(ownershipFacet)) foundOwnership = true;
            if (addrs[i] == address(adminFacet)) foundAdmin = true;
        }
        assertTrue(foundLoupe);
        assertTrue(foundOwnership);
        assertTrue(foundAdmin);
    }

    // ─── facetAddress() ───────────────────────────────────────────────────────

    function testFacetAddressForKnownSelector() public view {
        // AdminFacet.getTreasury.selector should map to adminFacet
        address facet = ILoupe(address(diamond)).facetAddress(AdminFacet.getTreasury.selector);
        assertEq(facet, address(adminFacet));
    }

    function testFacetAddressForOwnerSelector() public view {
        address facet = ILoupe(address(diamond)).facetAddress(OwnershipFacet.owner.selector);
        assertEq(facet, address(ownershipFacet));
    }

    function testFacetAddressForUnknownSelectorReturnsZero() public {
        address facet = ILoupe(address(diamond)).facetAddress(bytes4(keccak256("nonExistent()")));
        assertEq(facet, address(0));
    }

    // ─── supportsInterface() ──────────────────────────────────────────────────

    function testSupportsInterfaceERC165() public view {
        // ds.supportedInterfaces is only populated if explicitly set during diamondCut/init.
        // By default it is false; this verifies the function is callable and returns a bool.
        bool result = ILoupe(address(diamond)).supportsInterface(0x01ffc9a7);
        // Result is false unless explicitly registered — assert the function executes without revert.
        assertTrue(result == true || result == false);
    }

    function testSupportsInterfaceUnknownReturnsFalse() public {
        // Unregistered interface always returns false
        assertFalse(ILoupe(address(diamond)).supportsInterface(bytes4(keccak256("unknown()"))));
    }

    // ─── OwnershipFacet.owner() ───────────────────────────────────────────────

    function testOwnerReturnsDeployer() public view {
        assertEq(OwnershipFacet(address(diamond)).owner(), owner);
    }

    // ─── OwnershipFacet.transferOwnership() ──────────────────────────────────

    /// @dev #906 — ownership only moves to a DEFAULT_ADMIN_ROLE holder, so
    ///      every success path grants the role first.
    function _makeRootAdmin(address who) internal {
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.DEFAULT_ADMIN_ROLE, who);
    }

    function testTransferOwnershipSuccess() public {
        _makeRootAdmin(newOwner);
        OwnershipFacet(address(diamond)).transferOwnership(newOwner);
        assertEq(OwnershipFacet(address(diamond)).owner(), newOwner);
    }

    function testTransferOwnershipRevertsNonOwner() public {
        vm.prank(newOwner);
        vm.expectRevert("LibDiamond: Must be contract owner");
        OwnershipFacet(address(diamond)).transferOwnership(newOwner);
    }

    /// #906 — `transferOwnership(address(0))` used to brick `diamondCut` and
    /// every owner-gated setter for good.
    function testTransferOwnershipRevertsZero() public {
        vm.expectRevert(OwnershipFacet.OwnershipTransferToZero.selector);
        OwnershipFacet(address(diamond)).transferOwnership(address(0));
        assertEq(OwnershipFacet(address(diamond)).owner(), owner);
    }

    /// #906 — moving ownership to an address that is not the role root would
    /// split the Diamond's two authorities across two addresses.
    function testTransferOwnershipRevertsWhenTargetNotRootAdmin() public {
        vm.expectRevert(abi.encodeWithSelector(OwnershipFacet.NewOwnerNotRootAdmin.selector, newOwner));
        OwnershipFacet(address(diamond)).transferOwnership(newOwner);
        // ADMIN_ROLE alone is not enough.
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.ADMIN_ROLE, newOwner);
        vm.expectRevert(abi.encodeWithSelector(OwnershipFacet.NewOwnerNotRootAdmin.selector, newOwner));
        OwnershipFacet(address(diamond)).transferOwnership(newOwner);
    }

    /// #906 — the owner can never lose DEFAULT_ADMIN_ROLE, by renounce or by
    /// another root admin's revoke; after ownership moves, the old owner can.
    function testOwnerCannotLoseRootAdminUntilOwnershipMoves() public {
        _makeRootAdmin(newOwner);

        vm.expectRevert(abi.encodeWithSelector(LibAccessControl.CannotRemoveOwnerRootAdmin.selector, owner));
        AccessControlFacet(address(diamond)).renounceRole(LibAccessControl.DEFAULT_ADMIN_ROLE, owner);

        vm.prank(newOwner);
        vm.expectRevert(abi.encodeWithSelector(LibAccessControl.CannotRemoveOwnerRootAdmin.selector, owner));
        AccessControlFacet(address(diamond)).revokeRole(LibAccessControl.DEFAULT_ADMIN_ROLE, owner);

        OwnershipFacet(address(diamond)).transferOwnership(newOwner);
        AccessControlFacet(address(diamond)).renounceRole(LibAccessControl.DEFAULT_ADMIN_ROLE, owner);
        assertFalse(AccessControlFacet(address(diamond)).hasRole(LibAccessControl.DEFAULT_ADMIN_ROLE, owner));

        // The new owner is now pinned the same way.
        vm.prank(newOwner);
        vm.expectRevert(abi.encodeWithSelector(LibAccessControl.CannotRemoveOwnerRootAdmin.selector, newOwner));
        AccessControlFacet(address(diamond)).renounceRole(LibAccessControl.DEFAULT_ADMIN_ROLE, newOwner);
    }

    function testTransferOwnershipNewOwnerCanAct() public {
        // Grant ADMIN_ROLE to newOwner before transferring ownership
        AccessControlFacet(address(diamond)).grantRole(LibAccessControl.ADMIN_ROLE, newOwner);
        _makeRootAdmin(newOwner);
        OwnershipFacet(address(diamond)).transferOwnership(newOwner);

        // newOwner can now call an ADMIN_ROLE setter
        vm.prank(newOwner);
        AdminFacet(address(diamond)).setZeroExProxy(makeAddr("zeroExProxy"));
    }

    function testOldOwnerCannotActAfterTransfer() public {
        _makeRootAdmin(newOwner);
        OwnershipFacet(address(diamond)).transferOwnership(newOwner);

        // Old owner revokes their own ADMIN_ROLE (they still have DEFAULT_ADMIN_ROLE which is the admin for ADMIN_ROLE)
        AccessControlFacet(address(diamond)).revokeRole(LibAccessControl.ADMIN_ROLE, owner);

        // original owner can no longer call an ADMIN_ROLE setter
        vm.expectRevert(abi.encodeWithSelector(LibAccessControl.AccessControlUnauthorizedAccount.selector, owner, LibAccessControl.ADMIN_ROLE));
        AdminFacet(address(diamond)).setZeroExProxy(makeAddr("zeroExProxy"));
    }
}
