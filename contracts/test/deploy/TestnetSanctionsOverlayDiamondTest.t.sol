// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "../SetupTest.t.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {TestnetSanctionsOverlay} from "../../src/compliance/TestnetSanctionsOverlay.sol";
import {MockSanctionsList} from "../mocks/MockSanctionsList.sol";

/**
 * @title  TestnetSanctionsOverlayDiamondTest
 * @notice #2439 — a real Diamond configured with the overlay screens exactly as
 *         it would against a real list: an overlay flag is seen by every step
 *         and refuses a Tier-1 entry point, and an upstream's flag or outage
 *         reaches opening steps alone (PLT-067).
 */
contract TestnetSanctionsOverlayDiamondTest is SetupTest {
    MockSanctionsList internal upstream;
    TestnetSanctionsOverlay internal overlay;
    address internal tester = makeAddr("overlay-flagged-tester");
    address internal clean = makeAddr("clean-wallet");

    function setUp() public {
        setupHelper();
        upstream = MockSanctionsList(deployCode("MockSanctionsList.sol:MockSanctionsList"));
        overlay = TestnetSanctionsOverlay(
            deployCode("TestnetSanctionsOverlay.sol:TestnetSanctionsOverlay", abi.encode(owner, address(upstream)))
        );
        ProfileFacet(address(diamond)).setSanctionsOracle(address(overlay));
    }

    function _profile() internal view returns (ProfileFacet) {
        return ProfileFacet(address(diamond));
    }

    function test_AnOverlayFlag_IsSeenByTheDiamond_AndClears() public {
        assertFalse(_profile().isSanctionedAddress(tester));
        overlay.setFlagged(tester, true);
        assertTrue(_profile().isSanctionedAddress(tester));
        overlay.setFlagged(tester, false);
        assertFalse(_profile().isSanctionedAddress(tester));
    }

    /// @notice An upstream is a second screen (PLT-067): the Diamond asks it
    ///         for an opening step and for nothing else.
    function test_AnUpstreamFlag_IsSeenByAnOpeningStepOnly() public {
        upstream.setFlagged(tester, true);
        assertEq(uint8(_profile().openingSanctionsStatus(tester)), uint8(LibVaipakam.SanctionsRead.Flagged));
        assertFalse(_profile().isSanctionedAddress(tester));
    }

    /// @notice The live-test purpose of the overlay: a wallet the admin flags
    ///         is refused at a Tier-1 entry point.
    function test_AnOverlayFlaggedWallet_IsRefusedAtVaultCreation() public {
        overlay.setFlagged(tester, true);
        vm.prank(tester);
        vm.expectRevert(abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, tester));
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(tester);
    }

    /// @notice ...and the same wallet, cleared, is not.
    function test_AClearedWallet_CreatesItsVault() public {
        overlay.setFlagged(tester, true);
        overlay.setFlagged(tester, false);
        vm.prank(tester);
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(tester);
        assertTrue(vault != address(0));
    }

    /// @notice An upstream outage makes an opening step's read unavailable,
    ///         and no other step's.
    function test_UpstreamOutage_StopsAnOpeningStepOnly() public {
        upstream.setRevertOnRead(true);
        assertEq(uint8(_profile().openingSanctionsStatus(clean)), uint8(LibVaipakam.SanctionsRead.Unavailable));
        assertFalse(_profile().isSanctionedAddress(clean));
    }

    /// @notice The registry sync asks the overlay's own flags alone, so an
    ///         upstream's flag is never recorded and its outage never stops
    ///         the sync.
    function test_RegistrySync_NeverAsksTheUpstream() public {
        upstream.setFlagged(tester, true);
        _profile().refreshSanctionsFlag(tester);
        assertFalse(_profile().isSanctionsConfirmedFlagged(tester));
        upstream.setRevertOnRead(true);
        _profile().refreshSanctionsFlag(tester);
        assertFalse(_profile().isSanctionsConfirmedFlagged(tester));
    }

    /// @notice The registry sync records an overlay flag like any other, so the
    ///         outage-time position restriction can be rehearsed live.
    function test_RegistrySync_RecordsAnOverlayFlag() public {
        overlay.setFlagged(tester, true);
        _profile().refreshSanctionsFlag(tester);
        assertTrue(_profile().isSanctionsConfirmedFlagged(tester));
        overlay.setFlagged(tester, false);
        _profile().refreshSanctionsFlag(tester);
        assertFalse(_profile().isSanctionsConfirmedFlagged(tester));
    }
}
