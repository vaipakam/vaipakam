// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultListingLockers} from "../src/vault/VaultListingLockers.sol";
import {IVaultListingLockers} from "../src/interfaces/IVaultListingLockers.sol";
import {LibChangeLapse} from "../src/libraries/LibChangeLapse.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {Test, console} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {OwnerEpoch} from "../src/governance/OwnerEpoch.sol";
import {VaultBeacon} from "../src/VaultBeacon.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {HelperTest} from "./HelperTest.sol";
import {LibTestVaultEndpoints} from "./helpers/LibTestVaultEndpoints.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";

/// @dev A second vault version: the same code and layout, plus a marker.
contract VaultImplV2Marker is VaipakamVaultImplementation {
    constructor(VaultOutflowTypes.VaultEndpoints memory e, address codeSet) VaipakamVaultImplementation(address(0), e, codeSet) {}

    function versionMarker() external pure returns (uint256) {
        return 2;
    }
}

/// @dev A third version, so a pin can differ from the current one.
contract VaultImplV3Marker is VaipakamVaultImplementation {
    constructor(VaultOutflowTypes.VaultEndpoints memory e, address codeSet) VaipakamVaultImplementation(address(0), e, codeSet) {}

    function versionMarker() external pure returns (uint256) {
        return 3;
    }
}

/// @dev A contract that does not report the vault layout identity.
contract NotAVault {
    function vaultLayoutId() external pure returns (bytes32) {
        return keccak256("something else");
    }
}

/// @dev A test facet that writes any slot of the Diamond's storage, standing
///      for a faulty or malicious facet.
contract ArbitraryStorageFacet {
    function pokeSlot(bytes32 slot, bytes32 value) external {
        assembly {
            sstore(slot, value)
        }
    }
}

/**
 * @title VaultBeaconTest
 * @notice #3204 — the acceptance list of VaultCentralImplementationDesign §6:
 *         one central version every unpinned vault runs, the beacon's own
 *         code-change delay and the guardian's limits, pins held at the beacon
 *         under the owner's signature and the vault's pin delay, and the
 *         per-proxy resolution no facet can change.
 */
contract VaultBeaconTest is Test {
    /// @dev #3973 — every pin signature carries an expiry; these tests sign far ahead.
    uint64 internal constant EXP = type(uint64).max;

    VaipakamDiamond diamond;
    HelperTest helperTest;
    VaultBeacon beacon;
    ERC20Mock token;

    uint256 constant ALICE_KEY = 0xA11CE;
    uint256 constant BOB_KEY = 0xB0B;
    address alice;
    address bob;
    address guardian = makeAddr("guardian");
    address stranger = makeAddr("stranger");

    address v2;
    address v3;
    address vaultA;
    address vaultB;

    /// @dev Every version of the vault code keeps the endpoints of the one in
    ///      place, its pause record included: the registry refuses another
    ///      record.
    function _endpoints() internal view returns (VaultOutflowTypes.VaultEndpoints memory) {
        return LibTestVaultBeacon.endpointsOf(address(diamond));
    }

    function setUp() public {
        alice = vm.addr(ALICE_KEY);
        bob = vm.addr(BOB_KEY);
        helperTest = new HelperTest();
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](8);
        cuts[0] = _cut(type(VaultFactoryFacet).name, helperTest.getVaultFactoryFacetSelectorsExtended());
        cuts[1] = _cut(type(AdminFacet).name, helperTest.getAdminFacetSelectors());
        cuts[2] = _cut(type(ProfileFacet).name, helperTest.getProfileFacetSelectors());
        cuts[3] = _cut(type(AccessControlFacet).name, helperTest.getAccessControlFacetSelectors());
        cuts[4] = _cut(type(VaipakamNFTFacet).name, helperTest.getVaipakamNFTFacetSelectors());
        cuts[5] = _cut(type(ProtectedAccountFacet).name, helperTest.getProtectedAccountFacetSelectors());
        cuts[6] = _cut(type(VaultPayoutFacet).name, helperTest.getVaultPayoutFacetSelectors());
        cuts[7] = _cut(type(VaultDepositoryFacet).name, helperTest.getVaultDepositoryFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
        beacon = LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestPositionNFT.install(address(diamond), address(this));
        beacon.setGuardian(guardian);

        v2 = address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        v3 = address(new VaultImplV3Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        beacon.registerVersion(v2); // id 2
        beacon.registerVersion(v3); // id 3
        // Both have been visible a full code delay, so they may be pinned
        // (#3983); tests of a too-new version register their own.
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());

        vaultA = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(alice);
        vaultB = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(bob);

        token = new ERC20Mock("Token", "TKN", 18);
        token.mint(alice, 1_000 ether);
        vm.prank(alice);
        token.approve(address(diamond), type(uint256).max);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _cut(string memory name, bytes4[] memory sels) internal returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    bytes32 internal constant NOTE = keccak256("review note");

    function _marker(address vault) internal view returns (uint256) {
        (bool ok, bytes memory ret) = vault.staticcall(abi.encodeWithSignature("versionMarker()"));
        return ok ? abi.decode(ret, (uint256)) : 1;
    }

    function _setCurrent(uint256 id) internal {
        beacon.proposeCurrentVersion(id);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeCurrentVersion();
    }

    function _pinAlice(uint256 id) internal {
        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, id, EXP));
        vm.prank(alice);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, id, EXP, sig);
    }

    function _unpinAlice() internal {
        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 0, EXP));
        vm.prank(alice);
        VaultDepositoryFacet(address(diamond)).unpinVaultVersion(alice, EXP, sig);
    }

    // ─── One central version ─────────────────────────────────────────────

    /// One executed current-version proposal changes the code every unpinned vault runs.
    function test_executedProposalMovesEveryUnpinnedVault() public {
        assertEq(_marker(vaultA), 1);
        assertEq(_marker(vaultB), 1);
        _setCurrent(2);
        assertEq(_marker(vaultA), 2, "vault A runs version 2");
        assertEq(_marker(vaultB), 2, "vault B runs version 2");
        assertEq(beacon.resolvedVersionOf(vaultA), 2);
    }

    /// What the old owner proposed is void once the new one has accepted.
    function test_aChangeOfOwnerVoidsThePendingProposal() public {
        address newOwner = makeAddr("newOwner");
        beacon.proposeCurrentVersion(2);
        beacon.transferOwnership(newOwner);
        assertEq(beacon.waitingChanges(), 1, "the offer alone voids nothing");
        vm.prank(newOwner);
        beacon.acceptOwnership();
        (VaultBeacon.ProposalKind kind,,, uint64 at) = beacon.pendingProposal();
        assertEq(uint8(kind), uint8(VaultBeacon.ProposalKind.None));
        assertEq(at, 0);
        assertEq(beacon.waitingChanges(), 0);
        skip(7 days);
        vm.expectRevert(abi.encodeWithSelector(OwnerEpoch.ChangeFromEarlierOwner.selector, uint64(1), uint64(2)));
        beacon.executeCurrentVersion();
        vm.prank(guardian);
        vm.expectRevert(VaultBeacon.NoProposal.selector);
        beacon.cancelProposal();
        vm.prank(newOwner);
        beacon.proposeCurrentVersion(2); // it stands in nobody's way
        skip(7 days);
        beacon.executeCurrentVersion();
        assertEq(beacon.currentVersionId(), 2);
        assertEq(beacon.waitingChanges(), 0);
    }

    /// A proposal cannot execute before MIN_CODE_DELAY, nor after a cancel.
    function test_proposalWaitsTheBeaconsOwnDelay_andCancelEndsIt() public {
        beacon.proposeCurrentVersion(2);
        (, , , uint64 at) = beacon.pendingProposal();
        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.TooEarly.selector, uint256(at)));
        beacon.executeCurrentVersion();

        vm.prank(guardian);
        beacon.cancelProposal();
        vm.warp(at + 1);
        vm.expectRevert(VaultBeacon.NoProposal.selector);
        beacon.executeCurrentVersion();
        assertEq(beacon.currentVersionId(), 1);
    }

    /// #3421 — the code delay is 7 days, longer than the longest payout
    /// delay a protected account may choose, and the Diamond's pin-delay cap
    /// stays below it. If either side moves, this fails before a deploy does.
    /// @custom:spec VLT-223 unit
    function test_codeDelayOutlastsEveryProtectedPayoutDelay() public view {
        assertEq(beacon.MIN_CODE_DELAY(), 7 days, "the code delay");
        assertGt(beacon.MIN_CODE_DELAY(), uint256(LibProtectedAccount.MAX_DELAY),
            "the code delay must exceed the longest protected payout delay");
        assertLt(beacon.MAX_DIAMOND_PIN_DELAY(), beacon.MIN_CODE_DELAY(),
            "a pin requested at proposal time must mature before the change");
    }

    /// #3441 — escape period >= vault code delay: a vault fix registered when
    /// a pause starts is live before the pause's escape route opens.
    function test_escapePeriodNeverOpensBeforeAVaultFixCanLand() public view {
        assertGe(LibPausable.MIN_ESCAPE_GRACE, beacon.MIN_CODE_DELAY(),
            "the escape period's floor must be at least the vault code delay");
    }

    /// #3421 — a current-version change and a revoke each wait the full 7
    /// days: one second short is refused with the time it becomes due.
    /// @custom:spec VLT-223 unit
    /// @custom:spec VLT-223 functional
    function test_changeAndRevokeWaitSevenDays() public {
        uint256 proposedAt = vm.getBlockTimestamp();
        beacon.proposeCurrentVersion(2);
        (, , , uint64 at) = beacon.pendingProposal();
        assertEq(uint256(at), proposedAt + 7 days, "a change is due 7 days after its proposal");
        vm.warp(proposedAt + 7 days - 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.TooEarly.selector, uint256(at)));
        beacon.executeCurrentVersion();
        vm.warp(at);
        beacon.executeCurrentVersion();
        assertEq(beacon.currentVersionId(), 2);

        uint256 revokeProposedAt = vm.getBlockTimestamp();
        beacon.proposeRevoke(3, 0);
        (, , , uint64 revokeAt) = beacon.pendingProposal();
        assertEq(uint256(revokeAt), revokeProposedAt + 7 days, "a revoke is due 7 days after its proposal");
        vm.warp(revokeProposedAt + 7 days - 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.TooEarly.selector, uint256(revokeAt)));
        beacon.executeRevoke();
        vm.warp(revokeAt);
        beacon.executeRevoke();
    }

    /// The guardian can cancel but never propose, register or execute early.
    /// @custom:spec VLT-222 functional other-caller.pauser
    function test_guardianCannotProposeOrRegister() public {
        _refusedGovernanceSteps(guardian); // ends with governance's own proposal waiting

        vm.prank(guardian);
        vm.expectRevert();
        beacon.executeCurrentVersion(); // still early, whoever calls
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotOwnerOrGuardian.selector, stranger));
        beacon.cancelProposal();
    }

    /// Every governance step refused to `who`: register, propose a current
    /// version, propose a revoke (of a non-current version and of the current
    /// one with a successor), with nothing changed afterwards.
    function _refusedGovernanceSteps(address who) internal {
        address v4 = address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        bytes memory notOwner = abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", who);
        vm.startPrank(who);
        vm.expectRevert(notOwner);
        beacon.registerVersion(v4);
        vm.expectRevert(notOwner);
        beacon.proposeCurrentVersion(2);
        vm.expectRevert(notOwner);
        beacon.proposeRevoke(3, 0);
        vm.expectRevert(notOwner);
        beacon.proposeRevoke(1, 2);
        vm.stopPrank();
        (, , , uint64 waitingAt) = beacon.pendingProposal();
        assertEq(uint256(waitingAt), 0, "nothing waits");
        assertEq(beacon.currentVersionId(), 1, "current unchanged");
        // Governance itself may still take the step.
        beacon.proposeCurrentVersion(2);
    }

    /// @custom:spec VLT-222 functional other-caller.stranger
    function testVlt222_aStrangerTakesNoGovernanceStep() public {
        _refusedGovernanceSteps(stranger);
    }

    /// @custom:spec VLT-222 functional other-caller.platform
    function testVlt222_thePlatformTakesNoGovernanceStep() public {
        _refusedGovernanceSteps(address(diamond));
    }

    /// @custom:spec VLT-222 functional other-caller.genuine-vault
    function testVlt222_aVaultTakesNoGovernanceStep() public {
        _refusedGovernanceSteps(vaultA);
    }

    /// The beacon has no upgrade path: no UUPS or proxy entry answers.
    function test_beaconHasNoUpgradePath() public {
        (bool ok, ) = address(beacon).call(abi.encodeWithSignature("upgradeToAndCall(address,bytes)", v2, ""));
        assertFalse(ok, "upgradeToAndCall");
        (ok, ) = address(beacon).call(abi.encodeWithSignature("upgradeTo(address)", v2));
        assertFalse(ok, "upgradeTo");
        (ok, ) = address(beacon).call(abi.encodeWithSignature("proxiableUUID()"));
        assertFalse(ok, "proxiableUUID");
    }

    /// The registry can never be frozen by renouncing its ownership.
    function test_ownershipCannotBeRenounced() public {
        vm.expectRevert(VaultBeacon.RenounceDisabled.selector);
        beacon.renounceOwnership();
        assertEq(beacon.owner(), address(this));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", stranger));
        beacon.renounceOwnership();
    }

    // ─── Pins and revocation ─────────────────────────────────────────────

    /// A pinned vault keeps its version across a current-version change, and
    /// moves to the current one when its version is revoked.
    /// @custom:spec VLT-220 functional
    function test_pinHoldsAcrossAChange_andRevokeMovesIt() public {
        _pinAlice(3);
        assertEq(_marker(vaultA), 3, "pinned to 3");
        _setCurrent(2);
        assertEq(_marker(vaultA), 3, "still 3 after the change");
        assertEq(_marker(vaultB), 2, "unpinned vault moved");

        beacon.proposeRevoke(3, 0);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        assertEq(_marker(vaultA), 2, "revoked pin falls back to current");
        assertEq(beacon.pinnedVersion(vaultA), 3, "the pin record stays; it no longer resolves");
    }

    /// #3969 (VLT-232) — a pin change is a safety setting: pinning and
    /// unpinning stay open while the platform is paused, and a pin for a
    /// wallet with no vault is refused rather than creating one.
    function test_3969_pinAndUnpinStayOpenInAPause_noVaultRefused() public {
        AdminFacet(address(diamond)).pause();
        _pinAlice(3);
        assertEq(beacon.pinnedVersion(vaultA), 3, "pinned in a pause");
        _unpinAlice();
        assertEq(beacon.pinnedVersion(vaultA), 0, "unpinned in a pause");
        AdminFacet(address(diamond)).unpause();

        address nobody = makeAddr("noVaultYet");
        vm.prank(nobody);
        vm.expectRevert(abi.encodeWithSelector(VaultDepositoryFacet.NoVaultToPin.selector, nobody));
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(nobody, 3, EXP, "");
    }

    /// Revoking the current version needs a live successor, which becomes current.
    function test_revokingCurrentNeedsALiveSuccessor() public {
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionNotLive.selector, uint256(0)));
        beacon.proposeRevoke(1, 0);
        beacon.proposeRevoke(1, 2);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        assertEq(beacon.currentVersionId(), 2);
        assertEq(_marker(vaultB), 2);
        // Revocation is final: version 1 can never be made current again.
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionNotLive.selector, uint256(1)));
        beacon.proposeCurrentVersion(1);
    }

    /// The guardian's revoke works only while the Diamond is paused, and
    /// only onto a security version that patches the revoked one and has
    /// been registered a full code delay (#3536).
    function test_guardianRevokeOnlyWhilePaused_andOnlyOntoASeasonedPatch() public {
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 1, NOTE);

        vm.prank(guardian);
        vm.expectRevert(VaultBeacon.NotPaused.selector);
        beacon.guardianRevokeVersion(1, fix);

        AdminFacet(address(diamond)).pause();
        // Not a patch of 1: no such version, a feature version, no successor.
        vm.startPrank(guardian);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotASecurityPatch.selector, uint256(1), uint256(9)));
        beacon.guardianRevokeVersion(1, 9);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotASecurityPatch.selector, uint256(1), uint256(2)));
        beacon.guardianRevokeVersion(1, 2);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotASecurityPatch.selector, uint256(3), uint256(0)));
        beacon.guardianRevokeVersion(3, 0);
        // A patch of 1 is not a patch of 3.
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotASecurityPatch.selector, uint256(3), fix));
        beacon.guardianRevokeVersion(3, fix);

        // The patch was registered at this same moment: too new.
        uint256 usableAt = beacon.versionUsableAt(fix);
        assertEq(usableAt, block.timestamp + beacon.MIN_CODE_DELAY(), "usable a code delay after registration");
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionTooNew.selector, fix, usableAt));
        beacon.guardianRevokeVersion(1, fix);
        vm.stopPrank();
        vm.warp(usableAt);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotGuardian.selector, stranger));
        beacon.guardianRevokeVersion(1, fix);

        vm.prank(guardian);
        beacon.guardianRevokeVersion(1, fix);
        assertEq(beacon.currentVersionId(), fix);
        assertEq(_marker(vaultA), 2);
    }

    /// VLT-224: a waiting proposal that names the version the guardian revokes
    /// ends with the revoke, by event, and a new proposal can open at once.
    /// @custom:spec VLT-224 extra
    function test_guardianRevokeEndsAWaitingProposalNamingTheVersion() public {
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 3, NOTE);
        beacon.proposeCurrentVersion(3);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultCodeProposalCancelled(uint8(VaultBeacon.ProposalKind.CurrentVersion), 3, guardian);
        vm.prank(guardian);
        beacon.guardianRevokeVersion(3, fix);
        (VaultBeacon.ProposalKind kind,,,) = beacon.pendingProposal();
        assertEq(uint8(kind), uint8(VaultBeacon.ProposalKind.None), "the waiting change ended");
        beacon.proposeCurrentVersion(2); // the slot is free again
    }

    /// VLT-224: a waiting proposal to make current the version the guardian
    /// names as successor ends with the revoke (that version is current now).
    /// @custom:spec VLT-224 extra
    function test_guardianRevokeEndsAWaitingProposalForItsSuccessor() public {
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 1, NOTE);
        beacon.proposeCurrentVersion(fix);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        vm.prank(guardian);
        beacon.guardianRevokeVersion(1, fix);
        assertEq(beacon.currentVersionId(), fix);
        (VaultBeacon.ProposalKind kind,,,) = beacon.pendingProposal();
        assertEq(uint8(kind), uint8(VaultBeacon.ProposalKind.None), "the waiting change ended");
    }

    /// A waiting proposal that names neither version stays.
    function test_guardianRevokeKeepsAnUnrelatedWaitingProposal() public {
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 1, NOTE);
        beacon.proposeCurrentVersion(3);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        vm.prank(guardian);
        beacon.guardianRevokeVersion(1, fix);
        (VaultBeacon.ProposalKind kind, uint64 pid,,) = beacon.pendingProposal();
        assertEq(uint8(kind), uint8(VaultBeacon.ProposalKind.CurrentVersion), "still waiting");
        assertEq(pid, 3);
    }

    /// #3436 invariant 1: no version becomes current until a full code delay
    /// after its registration, on every path. A Timelock that registers code
    /// cannot have the guardian (or a short proposal) run it sooner.
    /// #3983 (VLT-231): an owner's pin to a version registered less than
    /// the code delay ago is refused with the time from which it can be
    /// pinned, and nothing changes; from that time the pin is accepted.
    function test_pinToATooNewVersion_refusedWithItsUsableTime() public {
        address v4 = address(new VaultImplV3Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        uint256 id4 = beacon.registerVersion(v4);
        uint256 usableAt = beacon.versionUsableAt(id4);
        uint256 nonceBefore = beacon.nonces(vaultA);
        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, id4, EXP));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionTooNew.selector, id4, usableAt));
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, id4, EXP, sig);
        assertEq(beacon.nonces(vaultA), nonceBefore, "nothing changes: the signature is not spent");
        assertEq(beacon.pinnedVersion(vaultA), 0, "no pin");

        vm.warp(usableAt - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionTooNew.selector, id4, usableAt));
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, id4, EXP, sig);

        vm.warp(usableAt);
        _pinAlice(id4);
        assertEq(beacon.pinnedVersion(vaultA), id4, "pinned once the version has waited");
    }

    /// #3436 invariant 1: no version becomes current, or is named as a
    /// successor, until a full code delay after its registration, on every
    /// path. A Timelock that registers code cannot have the guardian (or a
    /// short proposal) run it sooner.
    function test_noVersionBecomesCurrentBeforeItHasBeenVisibleACodeDelay() public {
        vm.warp(block.timestamp + 30 days);
        address v4 = address(new VaultImplV3Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        uint256 id4 = beacon.registerSecurityVersion(v4, 1, NOTE);
        uint256 usableAt = beacon.versionUsableAt(id4);
        assertEq(usableAt, block.timestamp + beacon.MIN_CODE_DELAY());

        // Guardian path: refused while too new, even while paused.
        AdminFacet(address(diamond)).pause();
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionTooNew.selector, id4, usableAt));
        beacon.guardianRevokeVersion(1, id4);
        vm.warp(usableAt - 1);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionTooNew.selector, id4, usableAt));
        beacon.guardianRevokeVersion(1, id4);
        vm.warp(usableAt);
        vm.prank(guardian);
        beacon.guardianRevokeVersion(1, id4);
        assertEq(beacon.currentVersionId(), id4);
        assertEq(beacon.versionUsableAt(99), 0, "no such version");
    }

    // ─── Security versions and successors (#3428, #3536) ─────────────────

    /// A security version records what it patches and its review note; a
    /// feature version records neither.
    function test_securityVersionRecordsItsLineage() public {
        address impl = address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        vm.expectRevert(VaultBeacon.NoReviewNote.selector);
        beacon.registerSecurityVersion(impl, 3, bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.VersionNotLive.selector, uint256(9)));
        beacon.registerSecurityVersion(impl, 9, NOTE);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", stranger));
        beacon.registerSecurityVersion(impl, 3, NOTE);

        vm.expectEmit(true, true, false, true, address(beacon));
        emit VaultBeacon.VaultVersionRegistered(4, impl, VaultBeacon.VersionClass.Security, 3, NOTE, impl.codehash);
        uint256 fix = beacon.registerSecurityVersion(impl, 3, NOTE);
        (VaultBeacon.VersionClass c, uint256 patches, bytes32 note, uint256 succ, uint256 at) =
            beacon.versionLineage(fix);
        assertEq(uint8(c), uint8(VaultBeacon.VersionClass.Security));
        assertEq(patches, 3);
        assertEq(note, NOTE);
        assertEq(succ, 0);
        assertEq(at, block.timestamp);
        (c, patches, note,,) = beacon.versionLineage(2);
        assertEq(uint8(c), uint8(VaultBeacon.VersionClass.Feature));
        assertEq(patches, 0);
        assertEq(note, bytes32(0));
    }

    /// Revoking a pinned version onto its security patch moves the pinned
    /// vaults to the patch, not to the current version; unpinned vaults are
    /// untouched. The proposal carries the successor's lineage.
    function test_revokedPinFollowsItsPatch_andKeepsThePinnedFeatures() public {
        _pinAlice(3);
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 3, NOTE);
        vm.expectEmit(true, true, false, true, address(beacon));
        emit VaultBeacon.VaultRevokeProposed(
            3, fix, block.timestamp + beacon.MIN_CODE_DELAY(), VaultBeacon.VersionClass.Security, 3, NOTE
        );
        beacon.proposeRevoke(3, fix);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        assertEq(beacon.resolvedVersionOf(vaultA), fix, "the pinned vault runs the patch");
        assertEq(beacon.resolvedVersionOf(vaultB), 1, "the unpinned vault stays on current");
        (,,, uint256 succ,) = beacon.versionLineage(3);
        assertEq(succ, fix);
    }

    /// A feature version can never be named as the successor of a version
    /// that is not current: it would override the pins on it.
    function test_aFeatureSuccessorNeverOverridesAPin() public {
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.BadSuccessor.selector, uint256(3), uint256(2)));
        beacon.proposeRevoke(3, 2);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.BadSuccessor.selector, uint256(3), uint256(3)));
        beacon.proposeRevoke(3, 3);
    }

    /// Revoking the current version onto a feature version moves the current
    /// pointer; a vault pinned to the old current runs the new current.
    function test_revokingCurrentOntoAFeatureVersionMovesCurrent() public {
        _pinAlice(1);
        beacon.proposeRevoke(1, 3);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        assertEq(beacon.currentVersionId(), 3);
        assertEq(beacon.resolvedVersionOf(vaultA), 3);
    }

    /// A pin follows a chain of patches (a patch revoked onto its own patch)
    /// to the live one.
    function test_revokedPinFollowsAChainOfPatches() public {
        _pinAlice(3);
        uint256 fix1 = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 3, NOTE);
        _revoke(3, fix1);
        uint256 fix2 = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), fix1, NOTE);
        _revoke(fix1, fix2);
        assertEq(beacon.resolvedVersionOf(vaultA), fix2);
        // Revoked with no successor named: the pin falls back to current.
        _revoke(fix2, 0);
        assertEq(beacon.resolvedVersionOf(vaultA), 1);
    }

    function _revoke(uint256 id, uint256 successorId) internal {
        beacon.proposeRevoke(id, successorId);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
    }

    // ─── Registration ────────────────────────────────────────────────────

    function test_registerRefusesANonVaultAndANonOwner() public {
        address notVault = address(new NotAVault());
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotAVaultImplementation.selector, notVault));
        beacon.registerVersion(notVault);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoCode.selector, stranger));
        beacon.registerVersion(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.AlreadyRegistered.selector, v2));
        beacon.registerVersion(v2);

        address v4 = address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", stranger));
        beacon.registerVersion(v4);
    }

    // ─── Per-proxy resolution ────────────────────────────────────────────

    /// A pin by Alice never affects Bob.
    function test_resolutionIsPerProxy() public {
        _pinAlice(3);
        assertEq(_marker(vaultA), 3);
        assertEq(_marker(vaultB), 1, "Bob's vault is untouched");
        assertEq(beacon.resolvedVersionOf(vaultB), 1);
    }

    /// No Diamond storage write changes which code a vault runs, and a pin
    /// request without the owner's signature is refused by the beacon.
    function test_arbitraryDiamondStorageWriteCannotChangeVaultCode() public {
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        bytes4[] memory sels = new bytes4[](1);
        sels[0] = ArbitraryStorageFacet.pokeSlot.selector;
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(new ArbitraryStorageFacet()),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        // Write a large span of the Diamond's main storage namespace, the
        // place a facet-held pointer would have lived.
        bytes32 base = keccak256("vaipakam.storage");
        for (uint256 i = 0; i < 64; ++i) {
            ArbitraryStorageFacet(address(diamond)).pokeSlot(bytes32(uint256(base) + i), bytes32(uint256(uint160(v3))));
        }
        assertEq(_marker(vaultA), 1, "vault A still runs version 1");
        assertEq(_marker(vaultB), 1, "vault B still runs version 1");

        // A pin carrying someone else's signature is refused at the beacon.
        bytes memory wrong = _sign(BOB_KEY, beacon.pinChangeDigest(vaultA, 3, EXP));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, alice));
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 3, EXP, wrong);
    }

    /// The Diamond itself cannot pin without the owner's signature, and a
    /// signature is single-use.
    function test_diamondCannotPinWithoutTheOwner_andSignaturesAreSingleUse() public {
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, alice));
        beacon.requestPin(vaultA, 3, EXP, "");

        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 3, EXP));
        vm.prank(address(diamond));
        beacon.requestPin(vaultA, 3, EXP, sig);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, alice));
        beacon.requestPin(vaultA, 3, EXP, sig); // the nonce moved

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotDiamond.selector, stranger));
        beacon.requestPin(vaultA, 2, EXP, sig);
    }

    /// #3349 — a vault whose owner is a contract wallet signs every beacon
    ///         step through ERC-1271: a pin change, a pin-delay change and a
    ///         cancel each pass with the wallet's answer, and a key the wallet
    ///         does not accept is refused naming the wallet.
    function test_aContractWalletOwnerSignsTheBeaconStepsThroughErc1271() public {
        uint256 walletKey = 0xC0FFEE;
        address wallet = address(new MockERC1271Wallet(vm.addr(walletKey)));
        address vaultW = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(wallet);
        assertEq(VaipakamVaultImplementation(vaultW).vaultOwner(), wallet, "the wallet owns the vault");

        // A key the wallet does not accept is refused.
        bytes memory wrong = _sign(BOB_KEY, beacon.pinDelayDigest(vaultW, 1 days, EXP));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultW, wallet));
        beacon.setPinDelay(vaultW, 1 days, EXP, wrong);

        // The pin delay, through the wallet's ERC-1271 answer.
        beacon.setPinDelay(vaultW, 1 days, EXP, _sign(walletKey, beacon.pinDelayDigest(vaultW, 1 days, EXP)));
        assertEq(beacon.pinDelay(vaultW), 1 days, "the delay is set");

        // A pin change waits the delay, then a cancel signed the same way ends it.
        bytes memory pin = _sign(walletKey, beacon.pinChangeDigest(vaultW, 3, EXP));
        vm.prank(address(diamond));
        beacon.requestPin(vaultW, 3, EXP, pin);
        beacon.cancelPin(vaultW, EXP, _sign(walletKey, beacon.cancelPinDigest(vaultW, EXP)));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultW));
        beacon.executePin(vaultW);
    }

    // ─── Protected mode: the pin delay ───────────────────────────────────

    function _protectAlice() internal {
        LibTestProtection.enable(address(diamond), alice, LibProtectedAccount.MIN_DELAY);
    }

    /// @dev Protected, with `id` pinned. The mode comes first: a marker
    ///      version names no Diamond, so its vault takes no protection step.
    function _protectAndPin(uint256 id) internal {
        _protectAlice();
        _pinAlice(id);
        vm.warp(vm.getBlockTimestamp() + beacon.pinDelay(vaultA));
        beacon.executePin(vaultA);
    }

    /// Under protected mode a first pin, a re-pin and an unpin each wait the
    /// delay, can be cancelled, and are refused while the account is locked.
    function test_protectedPinChangesWaitTheDelay_canBeCancelled_refusedWhileLocked() public {
        _protectAlice();
        uint256 d = beacon.pinDelay(vaultA);
        assertEq(d, beacon.MAX_DIAMOND_PIN_DELAY(), "protected mode raised the pin delay (capped)");

        // First pin waits.
        _pinAlice(3);
        assertEq(beacon.pinnedVersion(vaultA), 0, "not pinned yet");
        vm.expectRevert();
        beacon.executePin(vaultA);
        vm.warp(block.timestamp + d);
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 3);

        // Re-pin waits, and the Diamond's protected-mode cancel ends it.
        _pinAlice(2);
        vm.prank(alice);
        ProtectedAccountFacet(address(diamond)).cancelSettingChange(alice, 6);
        vm.warp(block.timestamp + d);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 3, "the cancelled re-pin never applied");

        // Unpin waits too.
        _unpinAlice();
        assertEq(beacon.pinnedVersion(vaultA), 3);
        vm.warp(block.timestamp + d);
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 0);

        // Locked: no pin request at all, and a lock cancels a pending one.
        _pinAlice(3);
        LibTestProtection.lock(address(diamond), alice, alice);
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0, "the lock cancelled the pending pin");
        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, alice));
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 2, EXP, sig);
    }

    /// #3522 seam 4 (in #3489): pin authority follows the vault's owner
    /// record. After a replacement the controller can unpin; the retired
    /// owner cannot unpin or change the pin delay, and a signature it gave
    /// before the recovery cannot be replayed.
    function test_pinAuthorityMovesToTheControllerOnReplacement() public {
        _protectAlice();
        // Pinned to the real vault code (version 1): the test markers carry no
        // protection code, and the replacement runs through the vault.
        _pinAlice(1);
        vm.warp(block.timestamp + beacon.pinDelay(vaultA));
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 1, "fixture: pinned");
        bytes memory preRecovery = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 0, EXP));
        // External review 2026-11-11: the old key leaves changes pending (an
        // unpin and a delay lowering) before the recovery; neither survives it.
        _unpinAlice();
        uint256 dBefore = beacon.pinDelay(vaultA);
        bytes memory lower = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, dBefore - 1, EXP));
        beacon.setPinDelay(vaultA, dBefore - 1, EXP, lower);
        (, uint256 pinAt) = beacon.pendingPinOf(vaultA);
        (, uint256 delayAt) = beacon.pendingPinDelayOf(vaultA);
        assertGt(pinAt, 0, "fixture: an unpin pending");
        assertGt(delayAt, 0, "fixture: a lowering pending");
        preRecovery = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 0, EXP));

        LibTestProtection.propose(address(diamond), alice, alice, bob);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.completeReplacement(address(diamond), alice);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY + 1); // past the cool-down
        (, pinAt) = beacon.pendingPinOf(vaultA);
        (, delayAt) = beacon.pendingPinDelayOf(vaultA);
        assertEq(pinAt, 0, "the old key's pending unpin died with the recovery");
        assertEq(delayAt, 0, "so did its pending delay lowering");
        assertEq(beacon.pinnedVersion(vaultA), 1, "the pin itself is untouched");

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, bob));
        VaultDepositoryFacet(address(diamond)).unpinVaultVersion(alice, EXP, preRecovery);
        bytes memory retired = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 0, EXP));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, bob));
        VaultDepositoryFacet(address(diamond)).unpinVaultVersion(alice, EXP, retired);
        uint256 d = beacon.pinDelay(vaultA);
        bytes memory retiredDelay = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, d + 1, EXP));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, bob));
        beacon.setPinDelay(vaultA, d + 1, EXP, retiredDelay);

        bytes memory controller = _sign(BOB_KEY, beacon.pinChangeDigest(vaultA, 0, EXP));
        vm.prank(bob);
        VaultDepositoryFacet(address(diamond)).unpinVaultVersion(alice, EXP, controller);
        // The retired key cannot cancel the controller's request.
        bytes memory oldCancel = _sign(ALICE_KEY, beacon.cancelPinDigest(vaultA, EXP));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.InvalidSignature.selector, vaultA, bob));
        beacon.cancelPin(vaultA, EXP, oldCancel);
        vm.warp(vm.getBlockTimestamp() + beacon.pinDelay(vaultA));
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 0, "the controller unpinned");

        // And it can pin again; the retired wallet cannot.
        vm.prank(alice);
        vm.expectRevert();
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 1, EXP, "");
        bytes memory again = _sign(BOB_KEY, beacon.pinChangeDigest(vaultA, 1, EXP));
        vm.prank(bob);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 1, EXP, again);
        vm.warp(vm.getBlockTimestamp() + beacon.pinDelay(vaultA));
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 1, "the controller pinned");
    }

    /// Codex #3489 r8 — applyProtection compares the vault's delay with the
    /// beacon's LIVE pin delay: one the owner lowered at the beacon on its own
    /// is raised again, though the delay the platform last recorded is equal.
    function test_applyRaisesAPinDelayLoweredAtTheBeacon() public {
        _protectAlice();
        uint256 raised = beacon.pinDelay(vaultA);
        assertEq(raised, beacon.MAX_DIAMOND_PIN_DELAY(), "fixture: protected mode raised it (capped)");
        // The owner lowers the beacon's pin delay on its own (waits the delay).
        bytes memory sig = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, EXP));
        beacon.setPinDelay(vaultA, 0, EXP, sig);
        vm.warp(block.timestamp + raised);
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinDelay(vaultA), 0, "fixture: lowered at the beacon");
        // The platform's recorded delay is unchanged, yet applying raises it.
        ProtectedAccountFacet(address(diamond)).applyProtection(alice);
        assertEq(beacon.pinDelay(vaultA), raised, "raised again to the vault's delay");
    }

    /// #3973 (PLT-112, VLT-183) — every pin signature states an expiry: it is
    /// accepted at that second, refused one second later and refused when
    /// zero. The owner's direct void refuses all three types after it, and a
    /// void and a use in one block each win only when first.
    function test_3973_pinSignaturesExpire_andTheOwnerVoidsThem() public {
        _protectAlice();
        uint64 exp = uint64(block.timestamp + 1 hours);

        // Pin change: zero refused, past refused, at the second accepted.
        bytes memory zero = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 3, 0));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.SignatureExpired.selector, uint64(0)));
        beacon.requestPin(vaultA, 3, 0, zero);
        bytes memory pin = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 3, exp));
        vm.warp(exp + 1);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.SignatureExpired.selector, exp));
        beacon.requestPin(vaultA, 3, exp, pin);
        vm.warp(exp);
        vm.prank(address(diamond));
        beacon.requestPin(vaultA, 3, exp, pin);

        // Cancel: past refused, at the second accepted.
        exp = uint64(block.timestamp + 1 hours);
        bytes memory cancel = _sign(ALICE_KEY, beacon.cancelPinDigest(vaultA, exp));
        vm.warp(exp + 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.SignatureExpired.selector, exp));
        beacon.cancelPin(vaultA, exp, cancel);
        vm.warp(exp);
        beacon.cancelPin(vaultA, exp, cancel);

        // Pin delay: zero refused.
        bytes memory delayZero = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, 0));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.SignatureExpired.selector, uint64(0)));
        beacon.setPinDelay(vaultA, 0, 0, delayZero);

        // The void refuses every type signed under the old nonce.
        bytes memory p2 = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 2, EXP));
        bytes memory c2 = _sign(ALICE_KEY, beacon.cancelPinDigest(vaultA, EXP));
        bytes memory d2 = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, EXP));
        uint256 n = beacon.nonces(vaultA);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotVaultOwner.selector, vaultA, bob));
        beacon.voidPinNonce(vaultA);
        vm.expectEmit(true, false, false, true, address(beacon));
        emit VaultBeacon.PinNonceVoided(vaultA, n);
        vm.prank(alice);
        beacon.voidPinNonce(vaultA);
        vm.prank(address(diamond));
        vm.expectRevert();
        beacon.requestPin(vaultA, 2, EXP, p2);
        vm.expectRevert();
        beacon.setPinDelay(vaultA, 0, EXP, d2);
        bytes memory fresh = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.prank(address(diamond));
        beacon.requestPin(vaultA, 2, EXP, fresh);
        vm.expectRevert();
        beacon.cancelPin(vaultA, EXP, c2);

        // Void and use in one block: whichever comes first wins.
        bytes memory raceUse = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 30 days, EXP));
        beacon.setPinDelay(vaultA, 30 days, EXP, raceUse);
        vm.prank(alice);
        beacon.voidPinNonce(vaultA);
        assertEq(beacon.pinDelay(vaultA), 30 days, "the use first landed");
        bytes memory raceVoid = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 30 days - 1, EXP));
        vm.prank(alice);
        beacon.voidPinNonce(vaultA);
        vm.expectRevert();
        beacon.setPinDelay(vaultA, 30 days - 1, EXP, raceVoid);
    }

    /// A facet calling the beacon directly with a valid owner signature can
    /// neither execute a pin before its time nor after a cancel, nor lower
    /// the pin delay before the current delay has passed.
    function test_validSignatureCannotSkipTheBeaconsDelay() public {
        _protectAlice();
        uint256 d = beacon.pinDelay(vaultA);
        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 3, EXP));
        vm.prank(address(diamond));
        beacon.requestPin(vaultA, 3, EXP, sig);
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.TooEarly.selector, at));
        beacon.executePin(vaultA);

        // The owner's own cancel at the beacon.
        bytes memory cancelSig = _sign(ALICE_KEY, beacon.cancelPinDigest(vaultA, EXP));
        beacon.cancelPin(vaultA, EXP, cancelSig);
        vm.warp(at + 1);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.executePin(vaultA);

        // Lowering the pin delay waits the current delay.
        bytes memory lowerSig = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, EXP));
        beacon.setPinDelay(vaultA, 0, EXP, lowerSig);
        assertEq(beacon.pinDelay(vaultA), d, "not lowered yet");
        vm.expectRevert();
        beacon.executePinDelay(vaultA);
        vm.warp(block.timestamp + d);
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinDelay(vaultA), 0);
    }

    /// A Diamond-driven raise is capped below the code delay, so a pin
    /// requested right after a code proposal executes before the change.
    function test_diamondRaiseIsCapped_soAPinBeatsAQueuedCodeChange() public {
        uint256 cap = beacon.MAX_DIAMOND_PIN_DELAY();
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.DelayAboveDiamondCap.selector, uint256(30 days), cap));
        beacon.raisePinDelay(vaultA, 30 days);
        vm.prank(address(diamond));
        beacon.raisePinDelay(vaultA, cap);

        // A code change is proposed; the owner pins at once.
        beacon.proposeCurrentVersion(2);
        (, , , uint64 codeAt) = beacon.pendingProposal();
        _pinAlice(1);
        (, uint256 pinAt) = beacon.pendingPinOf(vaultA);
        assertLt(pinAt, codeAt, "the pin matures first");
        vm.warp(pinAt);
        beacon.executePin(vaultA);
        vm.warp(codeAt);
        beacon.executeCurrentVersion();
        assertEq(_marker(vaultA), 1, "Alice stayed on the version she pinned");
        assertEq(_marker(vaultB), 2);

        // Only the owner's own signature may go above the cap.
        bytes memory sig = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 30 days, EXP));
        beacon.setPinDelay(vaultA, 30 days, EXP, sig);
        assertEq(beacon.pinDelay(vaultA), 30 days);
    }

    /// Every pin-delay path is bounded by MAX_PIN_DELAY: a delay of 2**64
    /// can never be set, so no later lowering can wrap its waiting time to
    /// zero; the boundary itself is accepted.
    function test_pinDelayIsBounded_noOverflowToZero() public {
        uint256 huge = uint256(1) << 64;
        uint256 max = beacon.MAX_PIN_DELAY();
        bytes memory sig = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, huge, EXP));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.DelayTooLong.selector, huge, max));
        beacon.setPinDelay(vaultA, huge, EXP, sig);

        bytes memory over = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, max + 1, EXP));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.DelayTooLong.selector, max + 1, max));
        beacon.setPinDelay(vaultA, max + 1, EXP, over);

        bytes memory atMax = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, max, EXP));
        beacon.setPinDelay(vaultA, max, EXP, atMax);
        assertEq(beacon.pinDelay(vaultA), max, "the boundary is accepted");

        // A lowering from the maximum still waits the full current delay.
        bytes memory lower = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, EXP));
        beacon.setPinDelay(vaultA, 0, EXP, lower);
        (, uint256 at) = beacon.pendingPinDelayOf(vaultA);
        assertEq(at, block.timestamp + max, "the lowering waits the 30-day delay, not zero");
    }

    /// Switching protection off cancels a pin change waiting at the beacon,
    /// so switching it on again does not revive the old request.
    function test_switchingProtectionOffCancelsAPendingPin() public {
        _protectAlice();
        uint256 t0 = block.timestamp;
        LibTestProtection.requestDisable(address(diamond), alice, alice);
        vm.warp(t0 + 1 days);
        _pinAlice(3);
        (, uint256 pinAt) = beacon.pendingPinOf(vaultA);
        assertGt(pinAt, 0, "a pin change is pending");
        vm.warp(t0 + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.applySettings(address(diamond), alice);
        (, uint256 after_) = beacon.pendingPinOf(vaultA);
        assertEq(after_, 0, "the switch-off cancelled it at the beacon");

        _protectAlice();
        vm.warp(pinAt);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 0, "the old request never applied");
    }

    /// A pin-delay lowering requested while a switch-off waits is voided by
    /// the switch-off, so re-enabling protection cannot let it mature.
    function test_switchOffVoidsAPendingDelayLowering() public {
        _protectAlice();
        uint256 d = beacon.pinDelay(vaultA);
        uint256 t0 = block.timestamp;
        LibTestProtection.requestDisable(address(diamond), alice, alice);
        bytes memory lower = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, EXP));
        beacon.setPinDelay(vaultA, 0, EXP, lower);
        (, uint256 lowerAt) = beacon.pendingPinDelayOf(vaultA);
        assertGt(lowerAt, 0, "a lowering is pending");

        vm.warp(t0 + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.applySettings(address(diamond), alice);
        (, uint256 after_) = beacon.pendingPinDelayOf(vaultA);
        assertEq(after_, 0, "the switch-off voided the lowering");

        _protectAlice();
        vm.warp(lowerAt);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoDelayChange.selector, vaultA));
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinDelay(vaultA), d, "the delay stays where protection set it");
    }

    /// Switching protection on voids a pending lowering even when the delay
    /// already equals the protection delay, so no raise was needed.
    function test_equalDelayReEnableStillVoidsAPendingLowering() public {
        uint256 cap = beacon.MAX_DIAMOND_PIN_DELAY();
        bytes memory set = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, cap, EXP));
        beacon.setPinDelay(vaultA, cap, EXP, set);
        bytes memory lower = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 0, EXP));
        beacon.setPinDelay(vaultA, 0, EXP, lower);
        (, uint256 lowerAt) = beacon.pendingPinDelayOf(vaultA);
        assertGt(lowerAt, 0, "a lowering is pending");

        _protectAlice(); // MIN_DELAY == cap: no raise is needed
        assertEq(beacon.pinDelay(vaultA), cap, "no numerical raise happened");
        (, uint256 after_) = beacon.pendingPinDelayOf(vaultA);
        assertEq(after_, 0, "switching on voided the lowering anyway");
        vm.warp(lowerAt);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoDelayChange.selector, vaultA));
        beacon.executePinDelay(vaultA);
    }

    /// Only the Diamond may void pending changes.
    function test_voidPendingIsDiamondOnly() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NotDiamond.selector, stranger));
        beacon.voidPending(vaultA);
    }

    /// A pending pin to a version revoked meanwhile lapses instead of
    /// holding the vault's pin slot.
    function test_pendingPinToARevokedVersionLapses() public {
        _protectAlice();
        _pinAlice(3);
        beacon.proposeRevoke(3, 0);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 0, "not pinned to revoked code");
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0, "the slot is free again");
    }

    /// A waiting pin to a version revoked since reads as lapsed: the pending
    /// read shows nothing, a cancel finds nothing, and a new ask clears it.
    /// @custom:spec VLT-231 extra
    function test_aWaitingPinToARevokedVersionReadsAsLapsed() public {
        _protectAlice();
        _pinAlice(3);
        (uint256 target, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(target, 3);
        assertGt(at, 0, "the pin waits the delay");
        beacon.proposeRevoke(3, 0);
        vm.warp(block.timestamp + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();

        (target, at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0, "a waiting pin to revoked code reads as none");
        assertEq(target, 0);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.cancelPin(vaultA, EXP, "");

        bytes memory sig = _sign(ALICE_KEY, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinCancelled(vaultA, 3, address(beacon));
        vm.prank(alice);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 2, EXP, sig);
        (target, at) = beacon.pendingPinOf(vaultA);
        assertEq(target, 2, "the new ask waits in its place");
        assertGt(at, 0);
    }

    /// A waiting removal ends when the pin it removes is revoked with no patch
    /// to follow; a waiting change of that pin goes on as a first pin.
    /// @custom:spec VLT-233 extra
    function test_aRevokedPin_endsAWaitingRemoval_andAWaitingChangeGoesOn() public {
        _protectAndPin(3);
        _unpinAlice();
        beacon.proposeRevoke(3, 0);
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0, "the removal reads as none");
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.cancelPin(vaultA, EXP, "");
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinCancelled(vaultA, 0, address(beacon));
        beacon.executePin(vaultA);
        // A change of the pin asked now waits and applies as a first pin.
        _pinAlice(2);
        vm.warp(vm.getBlockTimestamp() + beacon.pinDelay(vaultA));
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 2);
    }

    /// While the revoked pin still runs a patch of its own version, a waiting
    /// removal keeps its meaning and applies.
    function test_aRevokedPinThatFollowsAPatch_keepsItsWaitingRemoval() public {
        _protectAndPin(3);
        address patch = address(new VaultImplV3Marker(_endpoints(), LibTestVaultEndpoints.codeSet()));
        uint256 id = beacon.registerSecurityVersion(patch, 3, NOTE);
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        _unpinAlice();
        beacon.proposeRevoke(3, id);
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        beacon.executeRevoke();
        assertEq(beacon.resolvedVersionOf(vaultA), id, "the pin follows its patch");
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertGt(at, 0, "the removal still waits to apply");
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 0);
        assertEq(beacon.resolvedVersionOf(vaultA), 1);
    }

    /// @dev The three owner-signed steps at the beacon, each refused with `err`.
    function _refusesEveryPinStep(uint256 key, bytes memory err) internal {
        uint256 d = beacon.pinDelay(vaultA);
        uint256[3] memory delays = [d - 1, d, d + 1];
        for (uint256 i; i < 3; ++i) {
            bytes memory sig = _sign(key, beacon.pinDelayDigest(vaultA, delays[i], EXP));
            vm.expectRevert(err);
            beacon.setPinDelay(vaultA, delays[i], EXP, sig);
        }
        // The platform's own word for the vault changes nothing.
        bytes memory pin = _sign(key, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.prank(address(diamond));
        vm.expectRevert(err);
        beacon.requestPin(vaultA, 2, EXP, pin);
        bytes memory unpin = _sign(key, beacon.pinChangeDigest(vaultA, 0, EXP));
        vm.prank(address(diamond));
        vm.expectRevert(err);
        beacon.requestUnpin(vaultA, EXP, unpin);
        assertEq(beacon.pinDelay(vaultA), d);
    }

    /// While the vault is locked no pin change and no change of the pin delay
    /// is asked or applied, a raise included; a cancel stays open, and the
    /// vault goes on running.
    /// @custom:spec VLT-233 extra
    function test_aLockedVaultTakesNoPinChangeAndNoDelayChange() public {
        _protectAlice();
        uint256 d = beacon.pinDelay(vaultA);
        _pinAlice(3);
        beacon.setPinDelay(vaultA, d - 1, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, d - 1, EXP)));
        vm.warp(vm.getBlockTimestamp() + d);
        // The vault answers that it is locked while both still wait here.
        _answerProtection(true, 0);
        bytes memory locked = abi.encodeWithSelector(VaultBeacon.VaultIsLocked.selector, vaultA);
        vm.expectRevert(locked);
        beacon.executePin(vaultA);
        vm.expectRevert(locked);
        beacon.executePinDelay(vaultA);
        assertEq(beacon.resolvedVersionOf(vaultA), 1, "it runs what it ran");

        beacon.cancelPin(vaultA, EXP, _sign(ALICE_KEY, beacon.cancelPinDigest(vaultA, EXP)));
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0);
        assertEq(_lowering(), 0, "one cancel ends both");
        _refusesEveryPinStep(ALICE_KEY, locked);
        vm.clearMockedCalls();
        _pinAlice(3); // open again once it is not locked
    }

    /// The same through a real lock of the vault, which ends what waited.
    function test_aRealLock_refusesEveryPinStep() public {
        _protectAlice();
        LibTestProtection.lock(address(diamond), alice, alice);
        _refusesEveryPinStep(ALICE_KEY, abi.encodeWithSelector(VaultBeacon.VaultIsLocked.selector, vaultA));
    }

    /// In a new owner's cool-down the same steps are refused, with the time it
    /// ends; from that second they are open.
    /// @custom:spec VLT-233 extra
    function test_aCoolingVaultTakesNoPinChange_untilItEnds() public {
        _protectAlice();
        LibTestProtection.propose(address(diamond), alice, alice, bob);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.completeReplacement(address(diamond), alice);
        uint256 until = vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY;
        _refusesEveryPinStep(BOB_KEY, abi.encodeWithSelector(VaultBeacon.VaultCoolingDown.selector, vaultA, until));
        vm.warp(until - 1);
        _refusesEveryPinStep(BOB_KEY, abi.encodeWithSelector(VaultBeacon.VaultCoolingDown.selector, vaultA, until));
        vm.warp(until);
        bytes memory sig = _sign(BOB_KEY, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.prank(bob);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 2, EXP, sig);
        (uint256 target,) = beacon.pendingPinOf(vaultA);
        assertEq(target, 2, "the replacement owner pins");
    }

    /// A vault whose posture cannot be read takes no pin change, and still runs.
    function test_anUnreadableVaultTakesNoPinChange_andStillRuns() public {
        _protectAlice();
        _pinAlice(3);
        vm.warp(vm.getBlockTimestamp() + beacon.pinDelay(vaultA));
        bytes4 read = VaipakamVaultImplementation.protectionState.selector;
        vm.mockCall(vaultA, abi.encodeWithSelector(read), "");
        vm.expectRevert();
        beacon.executePin(vaultA);
        vm.mockCallRevert(vaultA, abi.encodeWithSelector(read), "x");
        vm.expectRevert();
        beacon.executePin(vaultA);
        (address first,) = beacon.versionOf(1);
        vm.prank(vaultA);
        assertEq(beacon.implementation(), first);
    }

    /// The answer to a vault's own call never asks the vault anything.
    function test_implementationAsksTheVaultNothing() public {
        _pinAlice(3);
        vm.expectCall(vaultA, "", 0);
        vm.prank(vaultA);
        assertEq(beacon.implementation(), v3);
    }

    function _answerProtection(bool locked, uint64 cooldownUntil) internal {
        vm.mockCall(
            vaultA,
            abi.encodeWithSelector(VaipakamVaultImplementation.protectionState.selector),
            abi.encode(true, locked, uint32(2 days), cooldownUntil, address(0), new address[](0), new address[](0))
        );
    }

    /// A signer ends a waiting shorter pin delay, alone or with a waiting pin,
    /// through the account's one cancel; a stranger ends nothing.
    /// @custom:spec VLT-233 extra
    function test_aSignerCancelsAWaitingShorterPinDelay() public {
        _protectAlice();
        LibTestProtection.addSigner(address(diamond), alice, alice, bob, LibProtectedAccount.MIN_DELAY);
        uint256 d = beacon.pinDelay(vaultA);
        for (uint256 i; i < 2; ++i) {
            if (i == 1) _pinAlice(3);
            beacon.setPinDelay(vaultA, d - 1, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, d - 1, EXP)));
            vm.prank(stranger);
            vm.expectRevert();
            ProtectedAccountFacet(address(diamond)).cancelSettingChange(alice, 6);
            vm.expectEmit(true, true, true, true, address(beacon));
            emit VaultBeacon.VaultPinDelayLowerCancelled(vaultA, d - 1, address(diamond));
            vm.prank(bob);
            ProtectedAccountFacet(address(diamond)).cancelSettingChange(alice, 6);
            assertEq(_lowering(), 0);
            (, uint256 at) = beacon.pendingPinOf(vaultA);
            assertEq(at, 0);
        }
        vm.prank(bob);
        vm.expectRevert(LibProtectedAccount.ChangeNotRequested.selector);
        ProtectedAccountFacet(address(diamond)).cancelSettingChange(alice, 6);
    }

    /// A pin delay above the platform's cap is its owner's own choice: for the
    /// wallet that replaces that owner the cap counts instead, until it sets
    /// its own.
    function test_aDelayAboveTheCapCountsOnlyForTheOwnerWhoSetIt() public {
        _protectAlice();
        uint256 cap = beacon.MAX_DIAMOND_PIN_DELAY();
        beacon.setPinDelay(vaultA, 30 days, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 30 days, EXP)));
        assertEq(beacon.pinDelay(vaultA), 30 days);
        LibTestProtection.propose(address(diamond), alice, alice, bob);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.completeReplacement(address(diamond), alice);
        assertEq(beacon.pinDelay(vaultA), cap, "the cap, not the old owner's figure");
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);

        bytes memory sig = _sign(BOB_KEY, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.prank(bob);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 2, EXP, sig);
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, vm.getBlockTimestamp() + cap);

        bytes memory raise = _sign(BOB_KEY, beacon.pinDelayDigest(vaultA, 10 days, EXP));
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinDelaySet(vaultA, cap, 10 days);
        beacon.setPinDelay(vaultA, 10 days, EXP, raise);
        assertEq(beacon.pinDelay(vaultA), 10 days, "its own figure counts");
    }

    /// A shorter delay asked while another waits takes its place, and the one
    /// it ends is recorded.
    function test_aSecondLoweringRecordsTheOneItEnds() public {
        beacon.setPinDelay(vaultA, 5 days, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 5 days, EXP)));
        beacon.setPinDelay(vaultA, 3 days, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 3 days, EXP)));
        bytes memory sig = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 1 days, EXP));
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinDelayLowerCancelled(vaultA, 3 days, address(this));
        beacon.setPinDelay(vaultA, 1 days, EXP, sig);
        (uint256 delay,) = beacon.pendingPinDelayOf(vaultA);
        assertEq(delay, 1 days);
    }

    // ─── A version is the code it was registered with ────────────────────

    /// Each place a version is about to run compares its code with what was
    /// registered.
    function test_changedCodeIsRefusedWhereverAVersionIsAboutToRun() public {
        bytes32 was = v3.codehash;
        assertEq(beacon.versionCodeHash(3), was);
        assertEq(beacon.versionCodeHash(99), bytes32(0));
        _protectAlice();
        _pinAlice(3);
        vm.warp(vm.getBlockTimestamp() + beacon.pinDelay(vaultA));
        bytes memory code = v3.code;
        vm.etch(v3, v2.code);
        bytes memory changed =
            abi.encodeWithSelector(VaultBeacon.VersionCodeChanged.selector, uint256(3), was, v2.codehash);
        vm.expectRevert(changed);
        beacon.executePin(vaultA);
        bytes memory sig = _sign(BOB_KEY, beacon.pinChangeDigest(vaultB, 3, EXP));
        vm.prank(bob);
        vm.expectRevert(changed);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(bob, 3, EXP, sig);
        // Made current.
        beacon.proposeCurrentVersion(3);
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        vm.expectRevert(changed);
        beacon.executeCurrentVersion();
        beacon.cancelProposal();
        // Named to follow the current one.
        beacon.proposeRevoke(1, 3);
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        vm.expectRevert(changed);
        beacon.executeRevoke();
        vm.etch(v3, code);
        beacon.executeRevoke();
        assertEq(beacon.currentVersionId(), 3);
    }

    function test_aDelegatedWalletIsNotRegistered() public {
        address wallet = makeAddr("delegated wallet");
        vm.etch(wallet, abi.encodePacked(hex"ef0100", v2));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.DelegatedWallet.selector, wallet));
        beacon.registerVersion(wallet);
    }

    // ─── A proposal lapses ───────────────────────────────────────────────

    /// A proposal applies until fourteen days after its wait, that second
    /// included; then it reads as none, and a new one takes the slot.
    function test_aProposalLapses() public {
        for (uint256 i; i < 2; ++i) {
            if (i == 0) beacon.proposeCurrentVersion(3);
            else beacon.proposeRevoke(2, 0);
            (VaultBeacon.ProposalKind kind, uint64 id,, uint64 at) = beacon.pendingProposal();
            uint256 last = uint256(at) + LibChangeLapse.LIFETIME;
            assertEq(beacon.proposalLapsesAt(), last);
            vm.warp(last);
            uint256 snap = vm.snapshotState();
            if (i == 0) beacon.executeCurrentVersion();
            else beacon.executeRevoke();
            assertEq(beacon.proposalLapsesAt(), 0);
            vm.revertToState(snap);

            vm.warp(last + 1);
            bytes memory lapsed = abi.encodeWithSelector(LibChangeLapse.ChangeLapsed.selector, last);
            vm.expectRevert(lapsed);
            if (i == 0) beacon.executeCurrentVersion();
            else beacon.executeRevoke();
            (VaultBeacon.ProposalKind none,,, uint64 none_) = beacon.pendingProposal();
            assertEq(uint8(none), 0);
            assertEq(none_, 0);
            assertEq(beacon.proposalLapsesAt(), 0);
            // It counts as waiting until it is cancelled or replaced, so the
            // handover can be made to go on by either.
            assertEq(beacon.waitingChanges(), 1);
            snap = vm.snapshotState();
            beacon.cancelProposal();
            assertEq(beacon.waitingChanges(), 0);
            vm.expectRevert(VaultBeacon.NoProposal.selector);
            beacon.cancelProposal();
            vm.revertToState(snap);
            vm.expectEmit(true, true, true, true, address(beacon));
            emit VaultBeacon.VaultCodeProposalCancelled(uint8(kind), id, address(beacon));
            beacon.proposeCurrentVersion(2);
            assertEq(beacon.waitingChanges(), 1, "the new one alone");
            beacon.cancelProposal();
            assertEq(beacon.waitingChanges(), 0);
        }
        assertEq(beacon.currentVersionId(), 1);
    }

    /// VLT-224: a waiting revoke that names nothing to follow its version ends
    /// when the guardian's revoke makes that version the current one.
    /// @custom:spec VLT-224 extra
    function test_guardianRevokeEndsAWaitingRevokeOfTheVersionItMakesCurrent() public {
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 1, NOTE);
        beacon.proposeRevoke(fix, 0);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultCodeProposalCancelled(uint8(VaultBeacon.ProposalKind.Revoke), fix, guardian);
        vm.prank(guardian);
        beacon.guardianRevokeVersion(1, fix);
        beacon.proposeCurrentVersion(3); // the slot is free
    }

    /// The same waiting revoke stays when the version is not made current.
    function test_guardianRevokeKeepsAWaitingRevokeThatStillApplies() public {
        uint256 fix = beacon.registerSecurityVersion(address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), 3, NOTE);
        beacon.proposeRevoke(fix, 0);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        vm.prank(guardian);
        beacon.guardianRevokeVersion(3, fix);
        beacon.executeRevoke();
        (, VaultBeacon.VersionStatus status) = beacon.versionOf(fix);
        assertEq(uint8(status), uint8(VaultBeacon.VersionStatus.Revoked));
    }

    function _patch(uint256 target) internal returns (uint256) {
        return beacon.registerSecurityVersion(
            address(new VaultImplV2Marker(_endpoints(), LibTestVaultEndpoints.codeSet())), target, NOTE
        );
    }

    /// Nine versions withdrawn in a row, the ninth by the guardian: no revoke
    /// is refused for the length of the line, and a pin to the first lands on
    /// the tenth.
    function test_nineRevokesInARow_theOldestPinLandsOnTheTenth() public {
        _pinAlice(3);
        uint256 at = 3;
        for (uint256 i; i < 8; ++i) {
            uint256 next = _patch(at);
            assertEq(beacon.patchesInto(at), i);
            _revoke(at, next);
            at = next;
        }
        uint256 tenth = _patch(at);
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + beacon.MIN_CODE_DELAY());
        vm.prank(guardian);
        beacon.guardianRevokeVersion(at, tenth);
        assertEq(beacon.patchesInto(tenth), 9);
        assertEq(beacon.resolvedVersionOf(vaultA), tenth);
    }

    /// A pin follows the longest line it may; one patch more and the vault
    /// runs the current version, with the revoke still accepted.
    function test_pastTheLongestLine_theVaultRunsTheCurrentVersion() public {
        _pinAlice(3);
        uint256 max = beacon.MAX_SUCCESSOR_HOPS();
        uint256 at = 3;
        for (uint256 i; i < max; ++i) {
            uint256 next = _patch(at);
            _revoke(at, next);
            at = next;
        }
        assertEq(beacon.resolvedVersionOf(vaultA), at);
        uint256 last = _patch(at);
        _revoke(at, last);
        assertEq(beacon.patchesInto(last), max + 1);
        assertEq(beacon.resolvedVersionOf(vaultA), 1);
    }

    /// What waited when the vault was locked never resumes, though the
    /// platform's own void has not run: after the unlock it reads as none,
    /// changes nothing when applied, cannot be cancelled and blocks no new ask.
    /// @custom:spec VLT-233 extra
    function test_whatWaitedBeforeALockNeverResumes() public {
        _protectAlice();
        uint256 d = beacon.pinDelay(vaultA);
        _pinAlice(3);
        beacon.setPinDelay(vaultA, d - 1, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, d - 1, EXP)));
        uint64 epoch = VaipakamVaultImplementation(vaultA).protectionEpoch();
        vm.mockCall(
            vaultA,
            abi.encodeWithSelector(VaipakamVaultImplementation.protectionEpoch.selector),
            abi.encode(epoch + 1)
        );
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0);
        assertEq(_lowering(), 0);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.cancelPin(vaultA, 0, "");
        vm.warp(vm.getBlockTimestamp() + d);

        uint256 snap = vm.snapshotState();
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinCancelled(vaultA, 3, address(beacon));
        beacon.executePin(vaultA);
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinDelayLowerCancelled(vaultA, d - 1, address(beacon));
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 0, "not pinned");
        assertEq(beacon.pinDelay(vaultA), d, "not lowered");
        vm.revertToState(snap);

        _pinAlice(2);
        beacon.setPinDelay(vaultA, d - 2, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, d - 2, EXP)));
        vm.warp(vm.getBlockTimestamp() + d);
        beacon.executePin(vaultA);
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 2);
        assertEq(beacon.pinDelay(vaultA), d - 2);
    }

    /// @dev A pin to 3 and a shorter delay wait for `vaultA`, and the
    ///      platform's own void does nothing from here on.
    function _askWithNoPlatformVoid() internal returns (uint256 d) {
        _protectAlice();
        d = beacon.pinDelay(vaultA);
        _pinAlice(3);
        beacon.setPinDelay(vaultA, d - 1, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, d - 1, EXP)));
        vm.mockCall(address(beacon), abi.encodeWithSelector(VaultBeacon.voidPending.selector, vaultA), "");
    }

    /// @dev Both rows are dead: read as none before anyone clears them, and
    ///      applying each changes nothing but the row, by an event that says it
    ///      was dropped.
    function _assertBothDead(uint256 d) internal {
        (, uint256 at) = beacon.pendingPinOf(vaultA);
        assertEq(at, 0, "the pin reads as none");
        assertEq(_lowering(), 0, "the shorter delay reads as none");
        vm.warp(vm.getBlockTimestamp() + d);
        uint256 snap = vm.snapshotState();
        uint256 pinned = beacon.pinnedVersion(vaultA);
        uint256 nonce = beacon.nonces(vaultA);
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinCancelled(vaultA, 3, address(beacon));
        beacon.executePin(vaultA);
        vm.expectEmit(true, true, true, true, address(beacon));
        emit VaultBeacon.VaultPinDelayLowerCancelled(vaultA, d - 1, address(beacon));
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), pinned);
        assertEq(beacon.pinDelay(vaultA), d);
        assertEq(beacon.nonces(vaultA), nonce);
        vm.revertToState(snap);
    }

    /// @dev A new ask takes the dead rows' places at once.
    function _assertNewAskWorks(uint256 key, address owner, uint256 d) internal {
        bytes memory sig = _sign(key, beacon.pinChangeDigest(vaultA, 2, EXP));
        vm.prank(owner);
        VaultDepositoryFacet(address(diamond)).pinVaultVersion(alice, 2, EXP, sig);
        beacon.setPinDelay(vaultA, d - 2, EXP, _sign(key, beacon.pinDelayDigest(vaultA, d - 2, EXP)));
        vm.warp(vm.getBlockTimestamp() + d);
        beacon.executePin(vaultA);
        beacon.executePinDelay(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 2);
        assertEq(beacon.pinDelay(vaultA), d - 2);
    }

    /// @custom:spec VLT-233 extra
    function test_aLockEndsWhatWaits_withoutThePlatform() public {
        uint256 d = _askWithNoPlatformVoid();
        LibTestProtection.lock(address(diamond), alice, alice);
        _assertBothDead(d);
        LibTestProtection.requestUnlock(address(diamond), alice, alice);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.applySettings(address(diamond), alice);
        _assertBothDead(d);
        _assertNewAskWorks(ALICE_KEY, alice, d);
    }

    /// @custom:spec VLT-233 extra
    function test_aReplacementEndsWhatWaits_withoutThePlatform() public {
        uint256 d = _askWithNoPlatformVoid();
        LibTestProtection.propose(address(diamond), alice, alice, bob);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.completeReplacement(address(diamond), alice);
        _assertBothDead(d);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        _assertNewAskWorks(BOB_KEY, bob, d);
    }

    /// @custom:spec VLT-233 extra
    function test_aSwitchOffEndsWhatWaits_withoutThePlatform() public {
        uint256 d = _askWithNoPlatformVoid();
        LibTestProtection.requestDisable(address(diamond), alice, alice);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.applySettings(address(diamond), alice);
        _assertBothDead(d);
        _assertNewAskWorks(ALICE_KEY, alice, d);
    }

    /// An epoch that cannot be read never counts as the same: nothing applies.
    function test_anUnreadableEpochAppliesNothing() public {
        uint256 d = _askWithNoPlatformVoid();
        vm.warp(vm.getBlockTimestamp() + d);
        bytes4 read = VaipakamVaultImplementation.protectionEpoch.selector;
        for (uint256 i; i < 2; ++i) {
            if (i == 0) vm.mockCall(vaultA, abi.encodeWithSelector(read), "");
            else vm.mockCallRevert(vaultA, abi.encodeWithSelector(read), "x");
            vm.expectRevert();
            beacon.executePin(vaultA);
            vm.expectRevert();
            beacon.executePinDelay(vaultA);
        }
        assertEq(beacon.pinnedVersion(vaultA), 0);
        assertEq(beacon.pinDelay(vaultA), d);
    }

    /// The same by the real steps: ask, lock, unlock, wait.
    function test_askLockUnlockWait_appliesNothing_andANewAskWorks() public {
        _protectAlice();
        uint256 d = beacon.pinDelay(vaultA);
        _pinAlice(3);
        LibTestProtection.lock(address(diamond), alice, alice);
        LibTestProtection.requestUnlock(address(diamond), alice, alice);
        vm.warp(vm.getBlockTimestamp() + LibProtectedAccount.MIN_DELAY);
        LibTestProtection.applySettings(address(diamond), alice);
        vm.warp(vm.getBlockTimestamp() + d);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.NoPinChange.selector, vaultA));
        beacon.executePin(vaultA);
        _pinAlice(2);
        vm.warp(vm.getBlockTimestamp() + d);
        beacon.executePin(vaultA);
        assertEq(beacon.pinnedVersion(vaultA), 2);
    }

    /// The platform's own steps only tighten, so they stay open while the
    /// vault is locked: its void, its cancel and its capped raise.
    function test_thePlatformsTighteningStepsStayOpenUnderALock() public {
        _protectAndPin(2);
        _pinAlice(3);
        _answerProtection(true, 0);
        vm.startPrank(address(diamond));
        beacon.cancelPin(vaultA, 0, "");
        beacon.voidPending(vaultA);
        vm.expectRevert(abi.encodeWithSelector(VaultBeacon.DelayNotHigher.selector, uint256(2 days), uint256(2 days)));
        beacon.raisePinDelay(vaultA, 2 days);
        vm.stopPrank();
        vm.mockCall(
            vaultB,
            abi.encodeWithSelector(VaipakamVaultImplementation.protectionState.selector),
            abi.encode(true, true, uint32(2 days), uint64(0), address(0), new address[](0), new address[](0))
        );
        vm.prank(address(diamond));
        beacon.raisePinDelay(vaultB, 2 days);
        assertEq(beacon.pinDelay(vaultB), 2 days);
    }

    function _lowering() internal view returns (uint256 at) {
        (, at) = beacon.pendingPinDelayOf(vaultA);
    }

    /// A raise, or an equal figure, that ends a waiting lowering records it.
    function test_aRaiseRecordsTheLoweringItEnds() public {
        uint256[2] memory next = [uint256(3 days), uint256(5 days)];
        beacon.setPinDelay(vaultA, 3 days, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 3 days, EXP)));
        for (uint256 i; i < 2; ++i) {
            beacon.setPinDelay(vaultA, 1 days, EXP, _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, 1 days, EXP)));
            bytes memory sig = _sign(ALICE_KEY, beacon.pinDelayDigest(vaultA, next[i], EXP));
            vm.expectEmit(true, true, true, true, address(beacon));
            emit VaultBeacon.VaultPinDelayLowerCancelled(vaultA, 1 days, address(this));
            beacon.setPinDelay(vaultA, next[i], EXP, sig);
            assertEq(_lowering(), 0);
        }
    }

    // ─── The vault itself ────────────────────────────────────────────────

    /// Every vault still refuses a non-Diamond caller, on every version.
    function test_vaultRefusesNonDiamondOnEveryVersion() public {
        for (uint256 id = 1; id <= 3; ++id) {
            if (id != 1) _setCurrent(id);
            vm.prank(alice);
            vm.expectRevert(abi.encodeWithSelector(VaultListingLockers.LockersNotDiamond.selector, alice));
            IVaultListingLockers(vaultA).closeListingEscrow(bytes32(uint256(1)));
        }
        assertEq(VaipakamVaultImplementation(vaultA).vaultOwner(), alice);
    }

    /// Gas: the beacon lookup each vault call pays, reported for the PR.
    function test_gas_vaultCallThroughBeacon() public {
        vm.startPrank(address(diamond));
        uint256 g = gasleft();
        VaipakamVaultImplementation(vaultA).vaultOwner();
        uint256 viaBeacon = g - gasleft();
        vm.stopPrank();
        (address impl, ) = beacon.versionOf(1);
        g = gasleft();
        VaipakamVaultImplementation(impl).vaultOwner();
        uint256 direct = g - gasleft();
        console.log("vault view call through the beacon (gas):", viaBeacon);
        console.log("same call on the implementation directly (gas):", direct);
        console.log("beacon lookup overhead (gas):", viaBeacon - direct);
    }
}
