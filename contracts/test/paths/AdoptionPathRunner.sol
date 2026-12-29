// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "../SetupTest.t.sol";
import {MockRentableNFT721} from "../mocks/MockRentableNFT721.sol";
import {MockSanctionsList} from "../mocks/MockSanctionsList.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {IVaipakamErrors} from "../../src/interfaces/IVaipakamErrors.sol";
import {ProfileFacet} from "../../src/facets/ProfileFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";

/**
 * @title  AdoptionPathRunner
 * @notice The forge half of the path runner for the two adoption models in
 *         docs/CanonicalSpec/vault.md, `Model: an untracked asset` and
 *         `Model: a vault's adoption ban` (#3949, CanonicalSpecDesign §10.3).
 *         One vault, one NFT collection, one screen; one driver per step of
 *         either model; `_runPath` compares the model's state and five figures
 *         after every step with the reference model's (reference/*.py). Each
 *         model's runner supplies its own state reader and figures.
 *
 *         The steps run through the real entries: a stranger's plain transfer
 *         for an arrival, `VaultDepositoryFacet.adoptUntracked` signed by the
 *         owner's own key with a clean or a flagged source, `disownUntracked`,
 *         and the screen ceasing to flag the source that banned the vault (no
 *         one's step). A refused adoption must revert with the reason its
 *         statement names (VLT-171 more than the untracked amount, or the
 *         owner screened as flagged under VLT-173's ban) and change nothing.
 */
abstract contract AdoptionPathRunner is SetupTest {
    // Steps of `Model: an untracked asset`, on the asset `ID`.
    uint8 internal constant ARRIVE = 0;
    uint8 internal constant ADOPT_CLEAN = 1;
    uint8 internal constant DISOWN = 2;
    // Steps of `Model: a vault's adoption ban`, on any asset of the vault.
    uint8 internal constant BAN_ADOPT_CLEAN = 3;
    uint8 internal constant BAN_ADOPT_FLAGGED = 4;
    uint8 internal constant BAN_DISOWN = 5;
    uint8 internal constant SOURCE_CLEARED = 6;

    uint8 internal constant K721 = uint8(LibVaipakam.AssetType.ERC721);
    uint256 internal constant FIGURES = 5;
    /// @dev The asset `Model: an untracked asset` follows.
    uint256 internal constant ID = 7;
    /// @dev Another asset of the vault, untracked from the start and never
    ///      adopted: the one a ban-model disown marks, and the one a refused
    ///      ban-model adoption names.
    uint256 internal constant OTHER_ID = 8;

    /// @dev One step of a path and the figures the reference model expects after it.
    struct Step {
        uint8 step;
        bool refused;
        uint8 to;
        uint256 f0;
        uint256 f1;
        uint256 f2;
        uint256 f3;
        uint256 f4;
    }

    uint256 internal constant PATH_OWNER_KEY = 0xA11CE;
    address internal pathOwner;
    address internal pathStranger = makeAddr("pathStranger");
    address internal cleanSource = makeAddr("pathCleanSource");
    MockRentableNFT721 internal pathNft;
    MockSanctionsList internal pathScreen;
    address internal pathVault;
    /// @dev Every token id minted into the vault, for the vault-wide figures.
    uint256[] internal vaultIds;
    uint256 internal nextId = 100;
    uint256 internal flaggedSources;

    function setUp() public {
        setupHelper();
        pathOwner = vm.addr(PATH_OWNER_KEY);
        pathScreen = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(pathScreen));
        pathNft = new MockRentableNFT721();
        pathNft.mint(pathStranger, ID);
        pathVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(pathOwner);
        pathNft.mint(pathVault, OTHER_ID);
        vaultIds.push(ID);
        vaultIds.push(OTHER_ID);
    }

    function _state() internal view virtual returns (uint8);

    function _snapshot() internal view virtual returns (uint256[FIGURES] memory);

    // ─── The runner ──────────────────────────────────────────────────────

    function _runPath(uint8 start, uint256[FIGURES] memory startFigures, Step[] memory steps) internal {
        _expect(start, 0, startFigures);
        for (uint256 i; i < steps.length; ++i) {
            Step memory s = steps[i];
            uint256[FIGURES] memory before = _snapshot();
            _take(s.step, s.refused);
            if (s.refused) {
                uint256[FIGURES] memory afterRefusal = _snapshot();
                for (uint256 k; k < FIGURES; ++k) assertEq(afterRefusal[k], before[k], "a refused step changed a figure");
            }
            _expect(s.to, i + 1, [s.f0, s.f1, s.f2, s.f3, s.f4]);
        }
    }

    function _expect(uint8 want, uint256 at, uint256[FIGURES] memory figures) internal view {
        string memory after_ = string.concat(" after step ", vm.toString(at));
        assertEq(_state(), want, string.concat("state", after_));
        uint256[FIGURES] memory got = _snapshot();
        for (uint256 k; k < FIGURES; ++k) {
            assertEq(got[k], figures[k], string.concat("figure ", vm.toString(k), after_));
        }
    }

    function _take(uint8 step, bool refused) internal {
        if (step == ARRIVE) _arrive(refused);
        else if (step == ADOPT_CLEAN) _adopt(ID, cleanSource, refused);
        else if (step == DISOWN) _disown(ID, refused);
        else if (step == BAN_ADOPT_CLEAN) _adopt(refused ? OTHER_ID : _freshAsset(), cleanSource, refused);
        else if (step == BAN_ADOPT_FLAGGED) _adopt(refused ? OTHER_ID : _freshAsset(), _newFlaggedSource(), refused);
        else if (step == BAN_DISOWN) _disown(OTHER_ID, refused);
        else _clearSource(refused);
    }

    // ─── Shared readers ──────────────────────────────────────────────────

    function _screened() internal view returns (uint256) {
        return ProfileFacet(address(diamond)).isSanctionedAddress(pathOwner) ? 1 : 0;
    }

    function _nonce() internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).adoptionNonce(pathOwner);
    }

    function _tracked(uint256 id) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(pathOwner, address(pathNft), id);
    }

    // ─── One driver per step ─────────────────────────────────────────────

    /// @dev A stranger's plain transfer. Refused once the vault holds the
    ///      token: the stranger no longer has it to send.
    function _arrive(bool refused) internal {
        vm.prank(pathStranger);
        if (refused) vm.expectRevert();
        pathNft.transferFrom(pathStranger, pathVault, ID);
    }

    /// @dev Another asset reaches the vault outside a step, untracked.
    function _freshAsset() internal returns (uint256 id) {
        id = nextId++;
        pathNft.mint(pathVault, id);
        vaultIds.push(id);
    }

    function _newFlaggedSource() internal returns (address source) {
        source = makeAddr(string.concat("pathFlaggedSource", vm.toString(++flaggedSources)));
        pathScreen.setFlagged(source, true);
    }

    function _adopt(uint256 id, address source, bool refused) internal {
        VaultDepositoryFacet depo = VaultDepositoryFacet(address(diamond));
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest =
            depo.adoptionDigest(pathOwner, K721, address(pathNft), id, source, 1, _nonce(), deadline);
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(PATH_OWNER_KEY, digest);
        if (refused) {
            if (_screened() == 1) {
                // VLT-173: the owner is screened as flagged while the source is.
                vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, pathOwner));
            } else {
                // VLT-171: more than the untracked amount.
                vm.expectRevert(
                    abi.encodeWithSelector(IVaipakamErrors.RecoveryAmountExceedsUnsolicited.selector, 1, 0)
                );
            }
        }
        vm.prank(pathOwner);
        depo.adoptUntracked(pathOwner, K721, address(pathNft), id, 1, source, deadline, abi.encodePacked(r, sg, v));
    }

    /// @dev VLT-176: a mark that moves nothing. Refused where the vault holds
    ///      none of the asset untracked: there is nothing to disown.
    function _disown(uint256 id, bool refused) internal {
        if (refused) vm.expectRevert(IVaipakamErrors.RecoveryAmountZero.selector);
        vm.prank(pathOwner);
        VaultDepositoryFacet(address(diamond)).disownUntracked(pathOwner, K721, address(pathNft), id);
    }

    /// @dev VLT-173: the screen stops flagging the source that banned the
    ///      vault; no one takes a step. With no ban in force there is nothing
    ///      to lift, and the screen is left as it is.
    function _clearSource(bool refused) internal {
        if (refused) return;
        pathScreen.setFlagged(VaultDepositoryFacet(address(diamond)).vaultBannedSource(pathOwner), false);
    }
}
