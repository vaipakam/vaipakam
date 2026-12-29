// test/TreasuryFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {OutflowLimitFacet} from "../src/facets/OutflowLimitFacet.sol";
import {TreasuryFeeFacet} from "../src/facets/TreasuryFeeFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";

/**
 * @title TreasuryFacetTest
 * @notice Full coverage for TreasuryFacet: claimTreasuryFees and getTreasuryBalance.
 */
contract TreasuryFacetTest is Test {
    VaipakamDiamond diamond;
    address owner;
    address user;
    address mockERC20;

    DiamondCutFacet cutFacet;
    TreasuryFacet treasuryFacet;
    AdminFacet adminFacet;
    AccessControlFacet accessControlFacet;
    HelperTest helperTest;

    function setUp() public {
        owner = address(this);
        user = makeAddr("user");

        mockERC20 = address(new ERC20Mock("Token", "TKN", 18));

        cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(owner, address(cutFacet));
        treasuryFacet = TreasuryFacet(ArtifactDeploy.deploy(type(TreasuryFacet).name));
        adminFacet = AdminFacet(ArtifactDeploy.deploy(type(AdminFacet).name));
        accessControlFacet = AccessControlFacet(ArtifactDeploy.deploy(type(AccessControlFacet).name));
        TestMutatorFacet testMutatorFacet = new TestMutatorFacet();
        helperTest = new HelperTest();

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](7);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(treasuryFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFacetSelectors()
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
        cuts[3] = IDiamondCut.FacetCut({
            facetAddress: address(testMutatorFacet),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTestMutatorFacetSelectors()
        });
        // #3379 B2 — every payout to a wallet first asks whether the payee is
        // in protected mode, through this facet's `isProtectionOn`.
        cuts[4] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(ProtectedAccountFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getProtectedAccountFacetSelectors()
        });
        // Money leaving the platform goes out through the fee host.
        cuts[5] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(type(TreasuryFeeFacet).name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: helperTest.getTreasuryFeeFacetSelectors()
        });
        // ... which counts it in the platform's part of the outflow limit.
        cuts[6].facetAddress = ArtifactDeploy.deploy(type(OutflowLimitFacet).name);
        cuts[6].functionSelectors = new bytes4[](1);
        cuts[6].functionSelectors[0] = OutflowLimitFacet.countPlatformOutflow.selector;
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();

    }

    // ─── getTreasuryBalance ───────────────────────────────────────────────────

    function testGetTreasuryBalanceZeroInitially() public view {
        assertEq(TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20), 0);
    }

    function testGetTreasuryBalanceReflectsDeposit() public {
        // Seed treasury balance via storage slot (simulate fee accumulation)
        // The treasuryBalances mapping is at storageSlot + some offset
        // Easiest: deal tokens to diamond and set balance via deal + vm.store approach.
        // Use deal to directly give diamond tokens and set balance in storage.
        ERC20Mock(mockERC20).mint(address(diamond), 1000 ether);

        // Manually seed treasuryBalances by writing to storage
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, 500 ether);

        assertEq(TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20), 500 ether);
    }

    // ─── claimTreasuryFees ────────────────────────────────────────────────────

    function testClaimTreasuryFeesSuccess() public {
        // Set up: mint tokens to diamond and seed treasuryBalances
        ERC20Mock(mockERC20).mint(address(diamond), 1000 ether);
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, 1000 ether);

        address claimant = makeAddr("claimant");
        uint256 claimantBefore = ERC20(mockERC20).balanceOf(claimant);

        vm.expectEmit(true, false, true, true);
        emit TreasuryFacet.TreasuryFeesClaimed(mockERC20, 1000 ether, claimant);
        TreasuryFacet(address(diamond)).claimTreasuryFees(mockERC20, claimant);

        assertEq(ERC20(mockERC20).balanceOf(claimant) - claimantBefore, 1000 ether);
        assertEq(TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20), 0);
    }

    function testClaimTreasuryFeesRevertsZeroBalance() public {
        vm.expectRevert(TreasuryFacet.ZeroAmount.selector);
        TreasuryFacet(address(diamond)).claimTreasuryFees(mockERC20, makeAddr("claimant"));
    }

    function testClaimTreasuryFeesRevertsZeroClaimant() public {
        // Seed some balance first
        ERC20Mock(mockERC20).mint(address(diamond), 100 ether);
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, 100 ether);

        vm.expectRevert(IVaipakamErrors.InvalidAddress.selector);
        TreasuryFacet(address(diamond)).claimTreasuryFees(mockERC20, address(0));
    }

    function testClaimTreasuryFeesRevertsNonOwner() public {
        ERC20Mock(mockERC20).mint(address(diamond), 100 ether);
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, 100 ether);

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibAccessControl.AccessControlUnauthorizedAccount.selector, user, LibAccessControl.ADMIN_ROLE));
        TreasuryFacet(address(diamond)).claimTreasuryFees(mockERC20, user);
    }

    function testClaimTreasuryFeesResetsBalance() public {
        ERC20Mock(mockERC20).mint(address(diamond), 200 ether);
        TestMutatorFacet(address(diamond)).setTreasuryBalanceRaw(mockERC20, 200 ether);

        TreasuryFacet(address(diamond)).claimTreasuryFees(mockERC20, owner);
        assertEq(TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20), 0);
    }
}
