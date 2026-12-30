// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {LibTestSettingsVersion} from "./helpers/LibTestSettingsVersion.sol";
import {LibWalletPayAuth} from "../src/libraries/LibWalletPayAuth.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {VaultOutflowTypes} from "../src/vault/VaultOutflowTypes.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibTestNftSend} from "./helpers/LibTestNftSend.sol";
import {LibVaultWaiting} from "../src/vault/LibVaultWaiting.sol";
import {LibVaultProtectionStorage} from "../src/vault/LibVaultProtectionStorage.sol";
import {VaultProtectionReads} from "../src/vault/VaultProtectionReads.sol";
import {VaultReplacement} from "../src/vault/VaultReplacement.sol";
import {LibTestListCase} from "./helpers/LibTestListCase.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {LibTestOutflow} from "./helpers/LibTestOutflow.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {Vm} from "forge-std/Vm.sol";
import {Test} from "forge-std/Test.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {VaipakamDiamond} from "../src/VaipakamDiamond.sol";
import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {DiamondCutFacet} from "../src/facets/DiamondCutFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {SignedOfferFacet} from "../src/facets/SignedOfferFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {ProtectedAccountFacet} from "../src/facets/ProtectedAccountFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultNftArrival} from "../src/vault/VaultNftArrival.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibDepositoryLedger} from "../src/libraries/LibDepositoryLedger.sol";
import {LibPositionNFT} from "../src/libraries/LibPositionNFT.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {HelperTest} from "./HelperTest.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockERC1271Wallet} from "./mocks/MockERC1271Wallet.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";
import {VaultProtection} from "../src/vault/VaultProtection.sol";
import {VaultOwnLimits} from "../src/vault/VaultOwnLimits.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {WaitingChangesFiller} from "./helpers/WaitingChangesFiller.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";

/**
 * @title ProtectedVaultTest
 * @notice The depository vault (deposit, withdraw, adopt, disown, pin), the
 *         tracked ledger across asset kinds, and protected account mode (the
 *         payout delay, allowlist, signers, lock, replacement of the primary,
 *         the escape route and the position-NFT owner lock).
 */
contract ProtectedVaultTest is Test {
    VaipakamDiamond diamond;
    HelperTest helperTest;
    ERC20Mock token;
    ERC1155Mock multi;
    MockRentableNFT721 nft;
    MockSanctionsList sanctionsList;

    uint256 constant USER_KEY = 0xA11CE;
    address user;
    address friend = makeAddr("friend");
    address thief = makeAddr("thief");
    address source = makeAddr("source");
    address s1 = makeAddr("signer1");
    address s2 = makeAddr("signer2");
    address s3 = makeAddr("signer3");
    address nominee = makeAddr("nominee");
    address keeper = makeAddr("keeper");

    uint32 constant DELAY = 2 days;
    uint8 constant K20 = uint8(LibVaipakam.AssetType.ERC20);
    uint8 constant K721 = uint8(LibVaipakam.AssetType.ERC721);
    uint8 constant K1155 = uint8(LibVaipakam.AssetType.ERC1155);

    function setUp() public {
        user = vm.addr(USER_KEY);
        helperTest = new HelperTest();
        DiamondCutFacet cutFacet = DiamondCutFacet(ArtifactDeploy.deploy(type(DiamondCutFacet).name));
        diamond = new VaipakamDiamond(address(this), address(cutFacet));

        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](10);
        cuts[0] = _cut(type(VaultFactoryFacet).name, helperTest.getVaultFactoryFacetSelectorsExtended());
        cuts[1] = _cut(type(AdminFacet).name, helperTest.getAdminFacetSelectors());
        cuts[2] = _cut(type(ProfileFacet).name, helperTest.getProfileFacetSelectors());
        cuts[3] = _cut(type(AccessControlFacet).name, helperTest.getAccessControlFacetSelectors());
        cuts[4] = _cut(type(VaipakamNFTFacet).name, helperTest.getVaipakamNFTFacetSelectors());
        cuts[5] = _cut(type(ProtectedAccountFacet).name, helperTest.getProtectedAccountFacetSelectors());
        cuts[6] = _cut(type(VaultPayoutFacet).name, helperTest.getVaultPayoutFacetSelectors());
        cuts[7] = _cut(type(VaultDepositoryFacet).name, helperTest.getVaultDepositoryFacetSelectors());
        // #3344 — the depository withdraw reads a protected account's Ready.
        cuts[8] = _cut(type(ReadyBalanceFacet).name, helperTest.getReadyBalanceFacetSelectors());
        // A step that names the settings version is one batch (VLT-752).
        cuts[9] = _cut(type(MulticallFacet).name, helperTest.getMulticallFacetSelectors());
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");

        AccessControlFacet(address(diamond)).initializeAccessControl();
        AdminFacet(address(diamond)).unpause();
        LibTestVaultBeacon.install(address(diamond), address(this));
        LibTestPositionNFT.install(address(diamond), address(this));
        sanctionsList = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(sanctionsList));

        token = new ERC20Mock("Token", "TKN", 18);
        multi = new ERC1155Mock();
        nft = new MockRentableNFT721();
        token.mint(user, 1_000 ether);
        nft.mint(user, 7);
        multi.mint(user, 3, 10);
        vm.startPrank(user);
        token.approve(address(diamond), type(uint256).max);
        nft.setApprovalForAll(address(diamond), true);
        multi.setApprovalForAll(address(diamond), true);
        vm.stopPrank();
    }

    // ─── Helpers ─────────────────────────────────────────────────────────

    function _cut(string memory name, bytes4[] memory sels) internal returns (IDiamondCut.FacetCut memory) {
        return IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
    }

    function _depo() internal view returns (VaultDepositoryFacet) {
        return VaultDepositoryFacet(address(diamond));
    }

    function _prot() internal view returns (ProtectedAccountFacet) {
        return ProtectedAccountFacet(address(diamond));
    }

    function _pay() internal view returns (VaultPayoutFacet) {
        return VaultPayoutFacet(address(diamond));
    }

    function _nftFacet() internal view returns (VaipakamNFTFacet) {
        return VaipakamNFTFacet(address(diamond));
    }

    function _core() internal view returns (PositionNFT) {
        return LibTestPositionNFT.core(address(diamond));
    }

    function _mintTo(address to, uint256 id) internal {
        vm.prank(address(diamond));
        _nftFacet().mintNFT(to, id, id, 0, true, LibVaipakam.LoanPositionStatus.OfferCreated);
    }

    function _vault(address u) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(u);
    }

    function _tracked(address u, address asset, uint256 id) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(u, asset, id);
    }

    function _deposit20(uint256 amount) internal {
        LibTestSettingsVersion.deposit(address(diamond), user, K20, address(token), 0, amount);
    }

    /// @dev #3379 B2 — protected mode is the vault's own record: the owner
    ///      switches it on there (with NFT protection, as the old
    ///      `enableProtectedMode(DELAY, true)` did) and the platform applies it.
    function _enable() internal {
        P.enableWithNfts(address(diamond), user, DELAY);
    }

    /// @dev `user`'s vault, where its protected record lives.
    function _v() internal returns (VaipakamVaultImplementation) {
        return P.vaultOf(address(diamond), user);
    }

    function _locked() internal returns (bool locked) {
        (, locked,,,) = _v().protectionCore();
    }

    function _enabled() internal returns (bool enabled) {
        (enabled,,,,) = _v().protectionCore();
    }

    /// @dev A direct vault write `key` makes, expected to revert with `err`.
    ///      The vault is resolved first so the expectation binds to the write.
    function _expectProtectRevert(address key, bytes memory data, bytes memory err) internal {
        VaipakamVaultImplementation v = _v();
        vm.prank(key);
        vm.expectRevert(err);
        v.protect(data);
    }

    /// @dev The wallet that holds the account now.
    function _owner() internal returns (address) {
        return _v().vaultOwner();
    }

    /// @dev The owner's step on a waiting change, or the nominee's, expected
    ///      to revert with `err`.
    function _expectFinalizeRevert(bytes memory data, bytes memory err) internal {
        VaipakamVaultImplementation v = _v();
        vm.prank(bytes4(data) == VaultReplacement.completeReplacement.selector ? nominee : v.vaultOwner());
        vm.expectRevert(err);
        v.protect(data);
    }

    function _queue(uint256 amount, address to) internal returns (uint256 id) {
        vm.prank(user);
        id = _depo().withdrawFromVault(user, K20, address(token), 0, amount, to, amount);
    }

    function _adoptSig(address asset, uint8 kind, uint256 id, address src, uint256 amount, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        uint256 nonce = _depo().adoptionNonce(user);
        bytes32 d = _depo().adoptionDigest(user, kind, asset, id, src, amount, nonce, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(USER_KEY, d);
        return abi.encodePacked(r, s, v);
    }

    function _addSigner(address signer) internal {
        P.addSigner(address(diamond), user, user, signer, DELAY);
    }

    function _threeSigners() internal {
        _addSigner(s1);
        _addSigner(s2);
        _addSigner(s3);
    }

    // ─── Depository: deposit and withdraw ────────────────────────────────

    /// @dev An NFT comes in by its owner's own send.
    function _sendNfts() internal {
        LibTestNftSend.send(address(diamond), user, LibVaipakam.AssetType.ERC721, address(nft), 7, 1);
        LibTestNftSend.send(address(diamond), user, LibVaipakam.AssetType.ERC1155, address(multi), 3, 4);
    }

    function testDepositAndWithdrawEveryAssetKind() public {
        _deposit20(100 ether);
        _sendNfts();
        address v = _vault(user);
        assertEq(_tracked(user, address(token), 0), 100 ether);
        assertEq(_tracked(user, address(nft), 7), 1);
        assertEq(_tracked(user, address(multi), 3), 4);
        assertEq(nft.ownerOf(7), v);

        // #3205 part 2 — without protected mode a withdrawal pays only the
        // owner's own wallet: another recipient is refused.
        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSelector(VaultDepositoryFacet.RecipientNotOwnWallet.selector, user, friend));
        _depo().withdrawFromVault(user, K20, address(token), 0, 40 ether, friend, 40 ether);
        uint256 walletBefore = token.balanceOf(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 40 ether, user, 40 ether);
        _depo().withdrawFromVault(user, K721, address(nft), 7, 0, user, 1);
        _depo().withdrawFromVault(user, K1155, address(multi), 3, 4, user, 4);
        vm.stopPrank();
        assertEq(token.balanceOf(friend), 0, "nothing reached another address");
        assertEq(token.balanceOf(user) - walletBefore, 40 ether, "the owner's own wallet received it");
        assertEq(_tracked(user, address(token), 0), 60 ether);
        assertEq(nft.ownerOf(7), user);
        assertEq(_tracked(user, address(nft), 7), 0);
        assertEq(multi.balanceOf(user, 3), 10);
        assertEq(_tracked(user, address(multi), 3), 0);
    }

    function testDepositedAssetsAreListedOnceAndStayListed() public {
        _deposit20(100 ether);
        _sendNfts();
        vm.startPrank(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 100 ether, user, 100 ether);
        vm.stopPrank();
        _deposit20(1 ether); // a second credit of a listed asset adds nothing

        (address[] memory all, uint256 total) = _depo().getDepositoryAssets(user, 0, 10);
        assertEq(total, 3);
        assertEq(all.length, 3);
        assertEq(all[0], address(token));
        assertEq(all[1], address(nft));
        assertEq(all[2], address(multi));

        (address[] memory page, uint256 t2) = _depo().getDepositoryAssets(user, 1, 1);
        assertEq(t2, 3);
        assertEq(page.length, 1);
        assertEq(page[0], address(nft));
        (address[] memory none,) = _depo().getDepositoryAssets(user, 5, 1);
        assertEq(none.length, 0);
        (address[] memory empty, uint256 t3) = _depo().getDepositoryAssets(friend, 0, 10);
        assertEq(t3, 0);
        assertEq(empty.length, 0);
    }

    function testUntrackedAssetCannotBeWithdrawnUntilAdopted() public {
        token.mint(_vault(user), 50 ether);
        assertEq(_depo().untrackedHolding(user, K20, address(token), 0), 50 ether);
        assertEq(_depo().freeHolding(user, K20, address(token), 0), 0);
        vm.prank(user);
        vm.expectRevert();
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
    }

    /// @custom:spec VLT-032 functional stranger
    function testOnlyTheOwnerWithdraws() public {
        _deposit20(10 ether);
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, thief));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, thief, 1 ether);
    }

    // ─── Adopt and disown ────────────────────────────────────────────────

    function testWithdrawalToASanctionedRecipientIsRefused() public {
        _deposit20(10 ether);
        sanctionsList.setFlagged(thief, true);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, thief));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, thief, 1 ether);
    }

    function testAdoptCreditsLedgerAndThenWithdraws() public {
        token.mint(_vault(user), 50 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 30 ether, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 30 ether, source, deadline, sig);
        assertEq(_tracked(user, address(token), 0), 30 ether);
        assertEq(_depo().untrackedHolding(user, K20, address(token), 0), 20 ether);
        assertEq(_depo().adoptionNonce(user), 1);
        vm.prank(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 30 ether, user, 30 ether);
        assertEq(token.balanceOf(user), 1_030 ether);
    }

    function testAdoptAnNftThatArrivedByPlainTransfer() public {
        address v = _vault(user);
        vm.prank(user);
        nft.transferFrom(user, v, 7);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(nft), K721, 7, user, 1, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K721, address(nft), 7, 1, user, deadline, sig);
        assertEq(_tracked(user, address(nft), 7), 1);
    }

    function testAdoptCannotReachTrackedHolding() public {
        _deposit20(100 ether);
        token.mint(_vault(user), 5 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 6 ether, deadline);
        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(IVaipakamErrors.RecoveryAmountExceedsUnsolicited.selector, 6 ether, 5 ether)
        );
        _depo().adoptUntracked(user, K20, address(token), 0, 6 ether, source, deadline, sig);
    }

    function testAdoptFromSanctionedSourceBansAndCreditsNothing() public {
        token.mint(_vault(user), 50 ether);
        sanctionsList.setFlagged(source, true);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 50 ether, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 50 ether, source, deadline, sig);
        assertEq(_tracked(user, address(token), 0), 0);
        assertEq(_depo().vaultBannedSource(user), source);
        assertTrue(ProfileFacet(address(diamond)).isSanctionedAddress(user));
        sanctionsList.setFlagged(source, false);
        assertFalse(ProfileFacet(address(diamond)).isSanctionedAddress(user));
    }

    /// @dev PLT-067: an adoption asks the whole screen about its source. One
    ///      only the second screen flags, or cannot answer for, is refused with
    ///      no ban and no confirmed flag; one the own list flags bans.
    function testAdoptSourceAskedOfTheWholeScreen_onlyTheOwnListBans() public {
        token.mint(_vault(user), 50 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 50 ether, deadline);
        sanctionsList.setSecondFlagged(source, true);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, source));
        _depo().adoptUntracked(user, K20, address(token), 0, 50 ether, source, deadline, sig);
        sanctionsList.setSecondRevertFor(source, true);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 50 ether, source, deadline, sig);
        assertEq(_depo().vaultBannedSource(user), address(0), "no ban");
        assertFalse(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(source), "no confirmed flag");
        sanctionsList.setFlagged(source, true);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 50 ether, source, deadline, sig);
        assertEq(_depo().vaultBannedSource(user), source, "the own list bans");
        assertTrue(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(source));
        assertEq(_tracked(user, address(token), 0), 0, "nothing credited");
    }

    function testAdoptRefusesReplayExpiryAndOracleOutage() public {
        token.mint(_vault(user), 50 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 10 ether, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, sig);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, sig);

        bytes memory late = _adoptSig(address(token), K20, 0, source, 10 ether, deadline);
        vm.warp(deadline + 1);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.RecoveryDeadlineExpired.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, late);

        deadline = vm.getBlockTimestamp() + 1 hours;
        sig = _adoptSig(address(token), K20, 0, source, 10 ether, deadline);
        sanctionsList.setRevertOnRead(true);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, sig);
    }

    // ─── #3973: the signer voids an unused adoption acknowledgement ─────

    /// @dev Cuts in the one void entry this hand-built Diamond needs.
    function _cutAdoptionVoid() internal {
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        bytes4[] memory sels = new bytes4[](1);
        sels[0] = SignedOfferFacet.voidAdoptionNonce.selector;
        cuts[0] = _cut(type(SignedOfferFacet).name, sels);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// @dev Void first: the acknowledgement signed before the void is refused,
    ///      and the void is open while the platform is paused.
    function test3973_voidedAdoptionNonceRefusesTheAcknowledgement() public {
        _cutAdoptionVoid();
        token.mint(_vault(user), 50 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 10 ether, deadline);

        AdminFacet(address(diamond)).pause();
        vm.expectEmit(true, false, false, true, address(diamond));
        emit SignedOfferFacet.AdoptionNonceVoided(user, 0);
        vm.prank(user);
        SignedOfferFacet(address(diamond)).voidAdoptionNonce();
        AdminFacet(address(diamond)).unpause();
        assertEq(_depo().adoptionNonce(user), 1, "nonce moved on");

        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, sig);
    }

    /// @dev Use first: the adoption stands and a later void moves only the
    ///      next nonce on.
    function test3973_adoptThenVoid() public {
        _cutAdoptionVoid();
        token.mint(_vault(user), 50 ether);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 10 ether, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, sig);
        vm.expectEmit(true, false, false, true, address(diamond));
        emit SignedOfferFacet.AdoptionNonceVoided(user, 1);
        vm.prank(user);
        SignedOfferFacet(address(diamond)).voidAdoptionNonce();
        assertEq(_tracked(user, address(token), 0), 10 ether, "adoption stands");
        assertEq(_depo().adoptionNonce(user), 2);
    }

    // ─── VLT-173 / PLT-065: the banned source through an outage ─────────

    /// @dev An adoption from a flagged source registers the SOURCE as
    ///      confirmed flagged, so while the screen cannot be read the account
    ///      still cannot move a position; an opening step is refused as an
    ///      outage. Clearing the source lifts it.
    function testBannedSourceHoldsThroughOutageAndLiftsWhenCleared() public {
        _deposit20(20 ether);
        token.mint(_vault(user), 50 ether);
        sanctionsList.setFlagged(source, true);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(token), K20, 0, source, 50 ether, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 50 ether, source, deadline, sig);
        assertTrue(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(source), "source registered");
        assertFalse(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(user), "the wallet's own entry untouched");
        _mintTo(user, 1);

        sanctionsList.setRevertOnRead(true);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
        _core().transferFrom(user, friend, 1);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _depo().depositToVault(K20, address(token), 0, 1 ether);

        sanctionsList.setRevertOnRead(false);
        sanctionsList.setFlagged(source, false);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(source);
        assertFalse(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(source), "source cleared");
        sanctionsList.setRevertOnRead(true);
        vm.prank(user);
        _core().transferFrom(user, friend, 1);
        assertEq(_core().ownerOf(1), friend);
    }

    /// @dev PLT-065: a wallet's own withdrawal stays open while the screen
    ///      cannot be read; a deposit (new money in) is refused.
    function testOutageRefusesDepositButNotWithdrawal() public {
        _deposit20(20 ether);
        sanctionsList.setRevertOnRead(true);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        _depo().depositToVault(K20, address(token), 0, 1 ether);
        uint256 before = token.balanceOf(user);
        _queue(5 ether, user);
        assertEq(token.balanceOf(user), before + 5 ether, "withdrawal paid");
    }

    // ─── #3780: a contract wallet adopts through ERC-1271 ────────────────

    uint256 constant WALLET_OWNER_KEY = 0xB0B;

    /// @dev An adoption acknowledgement for `who`, signed by `key`.
    function _adoptSigFor(address who, uint256 key, uint256 amount, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        uint256 nonce = _depo().adoptionNonce(who);
        bytes32 d = _depo().adoptionDigest(who, K20, address(token), 0, source, amount, nonce, deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, d);
        return abi.encodePacked(r, s, v);
    }

    /// @dev A contract wallet with a vault holding 50 untracked tokens.
    function _walletWithUntracked() internal returns (address wallet) {
        wallet = address(new MockERC1271Wallet(vm.addr(WALLET_OWNER_KEY)));
        token.mint(_vault(wallet), 50 ether);
    }

    function testContractWalletAdoptsWithItsOwnSignature() public {
        address wallet = _walletWithUntracked();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSigFor(wallet, WALLET_OWNER_KEY, 30 ether, deadline);
        vm.prank(wallet);
        _depo().adoptUntracked(wallet, K20, address(token), 0, 30 ether, source, deadline, sig);
        assertEq(_tracked(wallet, address(token), 0), 30 ether);
        assertEq(_depo().untrackedHolding(wallet, K20, address(token), 0), 20 ether);
        assertEq(_depo().adoptionNonce(wallet), 1);
    }

    function testContractWalletRefusesAnotherKeysSignature() public {
        address wallet = _walletWithUntracked();
        uint256 deadline = block.timestamp + 1 hours;
        // Signed by a key the wallet does not accept: its ERC-1271 answer
        // refuses, and nothing is credited.
        bytes memory sig = _adoptSigFor(wallet, USER_KEY, 30 ether, deadline);
        vm.prank(wallet);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        _depo().adoptUntracked(wallet, K20, address(token), 0, 30 ether, source, deadline, sig);
        assertEq(_tracked(wallet, address(token), 0), 0);
        assertEq(_depo().adoptionNonce(wallet), 0);
    }

    function testContractWalletReplayIsRefused() public {
        address wallet = _walletWithUntracked();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSigFor(wallet, WALLET_OWNER_KEY, 10 ether, deadline);
        vm.prank(wallet);
        _depo().adoptUntracked(wallet, K20, address(token), 0, 10 ether, source, deadline, sig);
        // The nonce moved on, so the same signature no longer matches.
        vm.prank(wallet);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        _depo().adoptUntracked(wallet, K20, address(token), 0, 10 ether, source, deadline, sig);
        assertEq(_tracked(wallet, address(token), 0), 10 ether);
    }

    function testPlainKeyStillAdoptsAndAMalformedSignatureIsRefusedByName() public {
        token.mint(_vault(user), 50 ether);
        uint256 deadline = block.timestamp + 1 hours;
        // A plain key's own signature adopts exactly as before.
        bytes memory sig = _adoptSigFor(user, USER_KEY, 30 ether, deadline);
        vm.prank(user);
        _depo().adoptUntracked(user, K20, address(token), 0, 30 ether, source, deadline, sig);
        assertEq(_tracked(user, address(token), 0), 30 ether);
        // A key's signature over this digest by someone else, and a
        // malformed one, both refuse with the adoption's own error.
        bytes memory other = _adoptSigFor(user, WALLET_OWNER_KEY, 10 ether, deadline);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, other);
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        _depo().adoptUntracked(user, K20, address(token), 0, 10 ether, source, deadline, hex"1234");
    }

    function testDisownEmitsTheObservedUntrackedAmount() public {
        token.mint(_vault(user), 9 ether);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit VaultDepositoryFacet.UntrackedDisowned(user, address(token), 0, 9 ether, block.number);
        vm.prank(user);
        _depo().disownUntracked(user, K20, address(token), 0);
    }

    /// @dev Nothing untracked, nothing to disown: no record is written.
    /// @custom:spec VLT-176 extra
    function testDisownIsRefusedWhenNothingIsUntracked() public {
        _deposit20(5 ether);
        vm.expectRevert(IVaipakamErrors.RecoveryAmountZero.selector);
        vm.prank(user);
        _depo().disownUntracked(user, K20, address(token), 0);
    }

    /// @dev Only the account's manager states anything about its vault: the
    ///      wallet that was replaced is refused.
    /// @custom:spec VLT-175 extra
    function testDisownIsRefusedForAReplacedWallet() public {
        _enable();
        token.mint(_vault(user), 9 ether);
        _replaceWithNominee();
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, user));
        vm.prank(user);
        _depo().disownUntracked(user, K20, address(token), 0);
    }

    // ─── Protected mode: the payout delay ────────────────────────────────

    /// @custom:spec VLT-050 functional protected
    function testProtectedWithdrawQueuesAndReleasesAfterDelay() public {
        _deposit20(100 ether);
        _enable();
        uint256 id = _queue(40 ether, user);
        assertGt(id, 0);
        assertEq(_pay().getPayoutEarmark(user, address(token), 0), 40 ether);
        assertEq(_depo().freeHolding(user, K20, address(token), 0), 60 ether);

        vm.expectRevert();
        _pay().releasePayout(id);

        vm.warp(block.timestamp + DELAY);
        uint256 delivered = _pay().releasePayout(id);
        assertEq(delivered, 40 ether);
        assertEq(token.balanceOf(user), 940 ether);
        assertEq(_tracked(user, address(token), 0), 60 ether);
        assertEq(_pay().getPayoutEarmark(user, address(token), 0), 0);
    }

    /// @custom:spec VLT-031 functional queued-payout.not-asked.ask-a-payout.owner
    function testProtectedWithdrawRefusesUnlistedRecipient() public {
        _deposit20(100 ether);
        _enable();
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.RecipientNotAllowlisted.selector, user, thief));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, thief, 1 ether);
    }

    function testAllowlistAdditionWaitsTheDelay() public {
        _deposit20(100 ether);
        _enable();
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        _expectFinalizeRevert(
            P.applyData(LibVaultProtectionStorage.CHANGE_DESTINATION_ADD, friend, _owner()),
            abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, uint64(block.timestamp + DELAY))
        );
        vm.warp(block.timestamp + DELAY);
        P.applyAllowed(address(diamond), user, friend);
        _queue(1 ether, friend);
    }

    /// @dev #3379 B2 — each pending addition is read per entry from the
    ///      vault: its ready time until it is applied or cancelled.
    function testPendingAdditionsAreReadableUntilAppliedOrCancelled() public {
        _enable();
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (thief, P.direct(user))));
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s1, P.direct(user)))
        );
        assertEq(VaultProtectionReads(address(_v())).allowEntry(friend).readyAt, block.timestamp + DELAY);
        assertEq(VaultProtectionReads(address(_v())).allowEntry(thief).readyAt, block.timestamp + DELAY);
        assertEq(VaultProtectionReads(address(_v())).signerEntry(s1).addAt, block.timestamp + DELAY);
        assertFalse(VaultProtectionReads(address(_v())).signerEntry(s1).accepted);

        // A cancelled addition reads as none; an applied one becomes active.
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.cancelAllowlisted, (thief, P.direct(user))));
        assertEq(VaultProtectionReads(address(_v())).allowEntry(thief).readyAt, 0);
        vm.warp(block.timestamp + DELAY);
        P.applyAllowed(address(diamond), user, friend);
        assertTrue(VaultProtectionReads(address(_v())).allowEntry(friend).active);
        assertEq(VaultProtectionReads(address(_v())).allowEntry(friend).readyAt, 0);
        (,,,,,, address[] memory allowlist) = _v().protectionState();
        assertEq(allowlist.length, 1);
        assertEq(allowlist[0], friend);
    }

    /// @dev #3379 B2 — the vault caps the allowlist at MAX_ALLOWLIST active
    ///      destinations: an addition is refused once that many are active.
    function testAllowlistIsCapped() public {
        _enable();
        VaipakamVaultImplementation v = _v();
        uint256 max = VaultProtection(v.PROTECTION()).MAX_ALLOWLIST();
        for (uint256 i; i < max; ++i) {
            P.call(
                address(diamond),
                user,
                user,
                abi.encodeCall(VaultOwnLimits.addAllowlisted, (address(uint160(0xD000 + i)), P.direct(user)))
            );
        }
        // Asking again for one already pending is not a new entry.
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (address(0xD000), P.direct(user)))
        );
        vm.warp(block.timestamp + DELAY);
        for (uint256 i; i < max; ++i) {
            P.applyAllowed(address(diamond), user, address(uint160(0xD000 + i)));
        }
        _expectProtectRevert(
            user,
            abi.encodeCall(VaultOwnLimits.addAllowlisted, (address(0xDEAD), P.direct(user))),
            abi.encodeWithSelector(VaultProtectionBase.TooMany.selector)
        );
    }

    function testAllowlistAdditionExpiresOneDelayAfterItMatures() public {
        _enable();
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        uint64 at = VaultProtectionReads(address(_v())).allowEntry(friend).readyAt;
        vm.warp(at + DELAY + 1);
        _expectFinalizeRevert(
            P.applyData(LibVaultProtectionStorage.CHANGE_DESTINATION_ADD, friend, _owner()),
            abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, at + DELAY)
        );
    }

    function testLockVoidsPendingAllowlistAndSignerChanges() public {
        _enable();
        _addSigner(s1);
        // Say a thief asked for these.
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s2, P.direct(user)))
        );
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user)))
        );
        P.call(address(diamond), user, s2, abi.encodeCall(VaultProtection.signerChange, (uint8(2), s2, P.direct(s2))));

        P.lock(address(diamond), user, s1);
        // None can be finalized once the account unlocks, though all would
        // have matured by then.
        P.requestUnlock(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), user);
        assertFalse(_locked());

        bytes memory notRequested = abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0));
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_DESTINATION_ADD, friend, _owner()), notRequested);
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_SIGNER_ADD, s2, _owner()), notRequested);
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_SIGNER_REMOVE, s1, _owner()), notRequested);
        assertTrue(VaultProtectionReads(address(_v())).signerEntry(s1).active, "the voided removal left s1 a signer");

        // They can be asked for again, and then wait a fresh delay.
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        assertEq(VaultProtectionReads(address(_v())).allowEntry(friend).readyAt, block.timestamp + DELAY);
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s2, P.direct(user)))
        );
    }

    function testSwitchOffVoidsPendingChangesForALaterReEnable() public {
        _enable();
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s2, P.direct(user)))
        );
        P.requestDisable(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), user);
        assertFalse(_enabled());

        _enable();
        bytes memory notRequested = abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0));
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_DESTINATION_ADD, friend, _owner()), notRequested);
        // The old nominee's acceptance belongs to the cleared posture: it is
        // refused, and the addition can never be applied.
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(s2);
        vm.expectRevert(LibVaultProtectionStorage.NotRequested.selector);
        v.protect(abi.encodeCall(VaultProtection.signerChange, (uint8(2), s2, P.direct(s2))));
        vm.warp(block.timestamp + DELAY);
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_SIGNER_ADD, s2, _owner()), notRequested);
    }

    /// @dev A due co-sign switch-off applies while a payout row is open, and a
    ///      requested switch-off does not stand in its way.
    function testWaitingSwitchOffDoesNotHoldBackOtherDueChanges() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        vm.prank(user);
        _prot().setRequireCosign(user, false);
        P.requestDisable(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        vm.prank(user);
        _prot().finalizeSettingChanges(user);
        (, , uint64 pendingOff) = _prot().getProtection(user);
        assertEq(pendingOff, 0, "the co-sign switch-off applied");
        assertTrue(_enabled());
        _pay().releasePayout(id);
        P.applySettings(address(diamond), user);
        assertFalse(_enabled());
    }

    /// @custom:spec VLT-012 functional queued-payout.not-asked.ask-a-payout.owner
    function testEarmarkStopsQueueingMoreThanIsFree() public {
        _deposit20(10 ether);
        _enable();
        _queue(8 ether, user);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AmountExceedsFree.selector, 3 ether, 2 ether));
        _depo().withdrawFromVault(user, K20, address(token), 0, 3 ether, user, 3 ether);
    }

    function testProtocolPayoutToOwnerWalletIsQueuedNotPaid() public {
        _deposit20(10 ether);
        _enable();
        // A settlement route paying the owner's own wallet is gated ...
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), user, address(token), user, 4 ether);
        assertEq(token.balanceOf(user), 990 ether);
        assertEq(_pay().getPendingPayoutIds(user).length, 1);
        // ... while a payment to a counterparty passes untouched.
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), user, address(token), friend, 1 ether);
        assertEq(token.balanceOf(friend), 1 ether);
    }

    function testCancelledPayoutLeavesAssetInVault() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(5 ether, user);
        vm.prank(user);
        _pay().cancelPayout(id);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.RowNotQueued.selector, id));
        _pay().releasePayout(id);
        assertEq(_depo().freeHolding(user, K20, address(token), 0), 10 ether);
    }

    /// @dev #3361 — the global open-payout set holds exactly the queued ids:
    ///      a queue adds, a cancel, a release and a lock's cancel-all remove.
    function testOpenPayoutSetTracksQueueCancelReleaseAndLock() public {
        _deposit20(100 ether);
        _enable();
        _addSigner(s1);
        uint256 a = _queue(10 ether, user);
        uint256 b = _queue(10 ether, user);
        uint256 c = _queue(10 ether, user);
        assertEq(_pay().getOpenPayoutCount(), 3);
        uint256[] memory page = _pay().getOpenPayoutIds(1, 5);
        assertEq(page.length, 2, "a page stops at the end of the set");
        assertEq(_pay().getOpenPayoutIds(3, 5).length, 0, "an offset past the end is empty");

        vm.prank(user);
        _pay().cancelPayout(a);
        assertEq(_pay().getOpenPayoutCount(), 2);

        vm.warp(block.timestamp + DELAY);
        _pay().releasePayout(b);
        uint256[] memory open = _pay().getOpenPayoutIds(0, 10);
        assertEq(open.length, 1);
        assertEq(open[0], c);

        P.lock(address(diamond), user, s1);
        assertEq(_pay().getOpenPayoutCount(), 0, "a lock's cancel-all empties it");
    }

    // ─── Signers, co-sign and the lock ───────────────────────────────────

    function testSignerNeedsItsOwnAcceptance() public {
        _enable();
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s1, P.direct(user)))
        );
        vm.warp(block.timestamp + DELAY);
        _expectFinalizeRevert(
            P.applyData(LibVaultProtectionStorage.CHANGE_SIGNER_ADD, s1, _owner()),
            abi.encodeWithSelector(LibVaultProtectionStorage.NotRequested.selector)
        );
        // Only the nominee's own key accepts.
        _expectProtectRevert(
            user,
            abi.encodeCall(VaultProtection.signerChange, (uint8(2), s1, P.direct(user))),
            abi.encodeWithSelector(LibVaultProtectionStorage.NotRequested.selector)
        );
    }

    function testCosignRequiredForRelease() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        uint256 id = _queue(5 ether, user);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.CosignRequired.selector, id));
        _pay().releasePayout(id);
        vm.prank(s1);
        _pay().cosignPayout(id);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user), 995 ether);
    }

    /// @dev Two signers, the co-sign setting on, one payout past its wait.
    function _cosignFixture() internal returns (uint256 id) {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        _addSigner(s2);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        id = _queue(1 ether, user);
        vm.warp(vm.getBlockTimestamp() + DELAY);
    }

    function _cosign(address by, uint256 id) internal {
        vm.prank(by);
        _pay().cosignPayout(id);
    }

    function _removeSigner(address who) internal {
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), who, P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySigner(address(diamond), user, who);
    }

    function _expectNeedsCosign(uint256 id) internal {
        assertFalse(_pay().getPendingPayout(id).cosigned, "the read says it does not count");
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.CosignRequired.selector, id));
        _pay().releasePayout(id);
    }

    /// @dev VLT-522 — a co-signature stops counting when its giver stops
    ///      being a signer; another signer's then lets the payout go.
    function testCosignOfARemovedSignerDoesNotCount() public {
        uint256 id = _cosignFixture();
        _cosign(s1, id);
        assertTrue(_pay().getPendingPayout(id).cosigned, "it counts while given by a signer");
        _removeSigner(s1);
        _expectNeedsCosign(id);
        _cosign(s2, id);
        uint256 before = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - before, 1 ether);
    }

    /// @dev Both signed: one leaving, or one flagged, never hides the other's.
    function testASecondCosignStandsOnItsOwn() public {
        uint256 id = _cosignFixture();
        _cosign(s1, id);
        _cosign(s2, id);
        sanctionsList.setFlagged(s1, true);
        assertTrue(_pay().getPendingPayout(id).cosigned, "the other one counts");
        sanctionsList.setFlagged(s1, false);
        _removeSigner(s2);
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 2, "released on the one left");
    }

    /// @dev VLT-522 — flagged since, or a list that cannot be read: it does
    ///      not count, and it counts again once the signer reads clean. A
    ///      flagged signer gives none.
    function testCosignCountsOnlyWhileItsGiverReadsClean() public {
        uint256 id = _cosignFixture();
        sanctionsList.setFlagged(s1, true);
        vm.prank(s1);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, s1));
        _pay().cosignPayout(id);
        sanctionsList.setFlagged(s1, false);
        _cosign(s1, id);
        sanctionsList.setFlagged(s1, true);
        _expectNeedsCosign(id);
        sanctionsList.setFlagged(s1, false);
        sanctionsList.setRevertOnRead(true);
        _expectNeedsCosign(id);
        assertEq(_pay().getPendingPayout(id).amount, 1 ether, "still queued, whole");
        sanctionsList.setRevertOnRead(false);
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 2);
    }

    /// @dev With no list set, a co-signature counts.
    function testCosignCountsWithNoListSet() public {
        uint256 id = _cosignFixture();
        _cosign(s1, id);
        ProfileFacet(address(diamond)).setSanctionsOracle(address(0));
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 2);
    }

    /// @dev VLT-511 — a flagged wallet releases nothing; the payout waits for
    ///      anyone else. A dead row stays anyone's to cancel, that wallet's
    ///      too. With the list unreadable a payout that needs no co-signature
    ///      still goes.
    function testAFlaggedCallerReleasesNothingButMayCancelADeadRow() public {
        _deposit20(10 ether);
        _enable();
        P.allow(address(diamond), user, user, friend, DELAY);
        uint256 id = _queue(1 ether, user);
        uint256 toFriend = _queue(1 ether, friend);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        sanctionsList.setFlagged(thief, true);
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, thief));
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 1, "still queued");

        P.removeAllowed(address(diamond), user, user, friend);
        vm.prank(thief);
        _pay().releasePayout(toFriend);
        assertEq(_pay().getPendingPayout(toFriend).state, 3, "cancelled, nothing left the vault");

        sanctionsList.setRevertOnRead(true);
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 2);
    }

    /// @dev A signer that is also a payout destination cannot co-sign a payout
    ///      to itself: the co-signature is a second key approving a payout to
    ///      someone else.
    function testASignerCannotCosignAPayoutToItself() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        _addSigner(s2);
        P.allow(address(diamond), user, user, s1, DELAY);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        uint256 id = _queue(1 ether, s1);
        vm.prank(s1);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.CannotCosignOwnPayout.selector, id));
        _pay().cosignPayout(id);
        // Another signer may.
        vm.prank(s2);
        _pay().cosignPayout(id);
        assertTrue(_pay().getPendingPayout(id).cosigned, "co-signed by the other signer");
    }

    /// @dev #3415 — a payout to an allowlisted destination that has not
    ///      verified itself needs a secondary signer's co-sign whenever the
    ///      account has signers, though the account's own co-sign setting is
    ///      off. Once the destination verifies itself, a fresh row to it
    ///      releases without one.
    function test3415_unverifiedDestinationNeedsACosignUntilItVerifies() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        P.allow(address(diamond), user, user, friend, DELAY);
        assertTrue(VaultProtectionReads(address(_v())).allowEntry(friend).active);
        assertFalse(VaultProtectionReads(address(_v())).allowEntry(friend).verified);
        (, bool requireCosign,) = _prot().getProtection(user);
        assertFalse(requireCosign, "the account's own co-sign setting is off");

        uint256 id = _queue(2 ether, friend);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.CosignRequired.selector, id));
        _pay().releasePayout(id);
        vm.prank(user);
        _pay().cancelPayout(id);

        P.verify(address(diamond), user, friend);
        assertTrue(VaultProtectionReads(address(_v())).allowEntry(friend).verified);
        uint256 id2 = _queue(3 ether, friend);
        vm.warp(block.timestamp + DELAY);
        _pay().releasePayout(id2);
        assertEq(token.balanceOf(friend), 3 ether, "a verified destination is paid without a co-sign");
    }

    /// @custom:spec VLT-422 functional queued-payout.not-asked.ask-a-payout.owner
    function testSignerLockCancelsRowsAndBlocksNewOnes() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        uint256 id = _queue(5 ether, user);
        P.lock(address(diamond), user, s1);
        assertEq(_pay().getPendingPayout(id).state, LibProtectedAccount.ROW_CANCELLED);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, user));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        // A settlement payout to the owner is held in the vault, not refused.
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), user, address(token), user, 1 ether);
        assertEq(token.balanceOf(user), 990 ether);

        P.requestUnlock(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), user);
        assertFalse(_locked());
    }

    function testKeeperWithTheLockBitLocks() public {
        _enable();
        vm.startPrank(user);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
        vm.stopPrank();
        vm.prank(keeper);
        _prot().lockVaultFor(user);
        assertTrue(_locked());
    }

    // ─── Keeper stop list (#4325, VLT-420) ───────────────────────────────

    function _approveLockKeeper() internal {
        vm.startPrank(user);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
        vm.stopPrank();
    }

    function testStoppedKeeperCannotLockAVault() public {
        _enable();
        _approveLockKeeper();
        AdminFacet(address(diamond)).stopKeeper(keeper);
        assertTrue(AdminFacet(address(diamond)).isKeeperStopped(keeper));
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.KeeperAccessRequired.selector);
        _prot().lockVaultFor(user);
        assertFalse(_locked());
    }

    function testUnstoppedKeeperLocksAgain() public {
        _enable();
        _approveLockKeeper();
        AdminFacet(address(diamond)).stopKeeper(keeper);
        AdminFacet(address(diamond)).unstopKeeper(keeper);
        assertFalse(AdminFacet(address(diamond)).isKeeperStopped(keeper));
        vm.prank(keeper);
        _prot().lockVaultFor(user);
        assertTrue(_locked());
    }

    function testApprovingAStoppedKeeperIsRefused() public {
        AdminFacet(address(diamond)).stopKeeper(keeper);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.KeeperStopped.selector, keeper));
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
    }

    function testPauserStopsButOnlyTheAdminLiftsAStop() public {
        address pauser = makeAddr("pauser");
        AccessControlFacet(address(diamond)).grantRole(keccak256("PAUSER_ROLE"), pauser);
        vm.prank(pauser);
        AdminFacet(address(diamond)).stopKeeper(keeper);
        assertTrue(AdminFacet(address(diamond)).isKeeperStopped(keeper));
        vm.prank(pauser);
        vm.expectRevert();
        AdminFacet(address(diamond)).unstopKeeper(keeper);
        assertTrue(AdminFacet(address(diamond)).isKeeperStopped(keeper));
    }

    /// @notice #4325: a stop and its lift each emit KeeperStopSet, naming
    ///         the keeper, the new state and who changed it.
    function testStopAndUnstopEmitKeeperStopSet() public {
        address pauser = makeAddr("pauser");
        AccessControlFacet(address(diamond)).grantRole(keccak256("PAUSER_ROLE"), pauser);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit AdminFacet.KeeperStopSet(keeper, true, pauser);
        vm.prank(pauser);
        AdminFacet(address(diamond)).stopKeeper(keeper);

        vm.expectEmit(true, true, false, true, address(diamond));
        emit AdminFacet.KeeperStopSet(keeper, false, address(this));
        AdminFacet(address(diamond)).unstopKeeper(keeper);
        assertFalse(AdminFacet(address(diamond)).isKeeperStopped(keeper));
    }

    function testOthersCannotStopAKeeper() public {
        vm.prank(thief);
        vm.expectRevert();
        AdminFacet(address(diamond)).stopKeeper(keeper);
        assertFalse(AdminFacet(address(diamond)).isKeeperStopped(keeper));
    }

    function testStoppedKeeperDoesNotFillTheApprovedCap() public {
        vm.startPrank(user);
        uint256 cap = LibVaipakam.MAX_APPROVED_KEEPERS;
        for (uint256 i; i < cap; ++i) {
            ProfileFacet(address(diamond)).approveKeeper(
                makeAddr(string(abi.encodePacked("k", vm.toString(i)))), LibVaipakam.KEEPER_ACTION_LOCK_VAULT
            );
        }
        address extra = makeAddr("extra");
        vm.expectRevert();
        ProfileFacet(address(diamond)).approveKeeper(extra, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
        vm.stopPrank();
        AdminFacet(address(diamond)).stopKeeper(makeAddr("k0"));
        vm.prank(user);
        ProfileFacet(address(diamond)).approveKeeper(extra, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
    }

    function testKeeperWithoutTheLockBitCannotLock() public {
        _enable();
        vm.prank(keeper);
        vm.expectRevert(IVaipakamErrors.KeeperAccessRequired.selector);
        _prot().lockVaultFor(user);
    }

    // ─── Replacement of the primary ──────────────────────────────────────

    /// @custom:spec VLT-032 functional former-owner
    function testSignerMajorityReplacesPrimaryAndPayoutsFollow() public {
        _deposit20(10 ether);
        _enable();
        _replaceWithNominee();

        assertEq(_v().vaultOwner(), nominee, "the vault's owner record moved");
        assertEq(_prot().getRetiredAccountsOf(nominee).length, 1);
        assertEq(_prot().getRetiredAccountsOf(nominee)[0], user);

        // The old wallet has lost the account.
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, user));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);

        // The controller withdraws through the delay; loosening waits out the cool-down.
        vm.prank(nominee);
        uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 4 ether, nominee, 4 ether);
        _expectProtectRevert(
            nominee,
            // A loosening change (here a signer addition) waits the new
            // owner's cool-down. (A replaced account takes no payout
            // destination at all: testAReplacedAccountTakesNoPayoutDestination.)
            abi.encodeCall(VaultProtection.signerChange, (uint8(1), s3, P.direct(nominee))),
            abi.encodeWithSelector(VaultProtectionBase.InCooldown.selector, uint64(block.timestamp + DELAY))
        );
        vm.warp(block.timestamp + DELAY);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(nominee), 4 ether);
    }

    /// @dev #3719 — every protection event names the account first, and each
    ///      role change (signer added, nominee proposed, owner replaced,
    ///      nominee cleared) also emits one ProtectionRoleChanged.
    function testProtectionEventsNameTheAccountAndReportRoleChanges() public {
        _enable();
        vm.recordLogs();
        _replaceWithNominee();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        address vault = address(_v());
        bytes32 roleTopic = keccak256("ProtectionRoleChanged(address,uint8,address,address)");
        bytes32 accountTopic = bytes32(uint256(uint160(user)));
        uint256 signers;
        uint256 nominees;
        uint256 owners;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != vault) continue;
            assertEq(logs[i].topics[1], accountTopic, "every vault event names the account");
            if (logs[i].topics[0] != roleTopic) continue;
            uint8 role = uint8(uint256(logs[i].topics[2]));
            (address oldAddr, address newAddr) = abi.decode(logs[i].data, (address, address));
            if (role == 1) {
                ++signers;
                assertEq(oldAddr, address(0));
            } else if (role == 2) {
                ++nominees;
            } else {
                ++owners;
                assertEq(oldAddr, user, "the old owner");
                assertEq(newAddr, nominee, "the new owner");
            }
        }
        assertEq(signers, 3, "three signers added");
        assertEq(nominees, 2, "nominee proposed, then cleared at completion");
        assertEq(owners, 1, "one owner change");
    }

    function testReplacementDropsEveryPendingChangeTheOldKeyRequested() public {
        _enable();
        _threeSigners();
        // The outgoing primary asks for loosening changes just before it is
        // replaced: a signer removal, an allowlist addition, co-sign off and
        // NFT protection off.
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        P.call(
            address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s3, P.direct(user)))
        );
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (thief, P.direct(user))));
        vm.prank(user);
        _prot().setRequireCosign(user, false);
        // ...and asks to unlock its position tokens (#3205).
        P.requestTokenUnlock(address(diamond), user, user);

        P.propose(address(diamond), user, s1, nominee);
        P.approve(address(diamond), user, s2, nominee);
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), user);
        // Past the new owner's cool-down, so what refuses is the change itself.
        (,,, uint64 cooldownUntil,,,) = _v().protectionState();
        vm.warp(cooldownUntil);

        // Nothing the old key asked for survives the handover.
        (, bool requireCosign, uint64 pendingCosignOffAt) = _prot().getProtection(user);
        assertEq(pendingCosignOffAt, 0);
        assertEq(
            VaultProtectionReads(address(_v())).changeAskedAt(LibVaultProtectionStorage.CHANGE_POSITION_UNLOCK, address(0)),
            0,
            "the replacement ended the position unlock"
        );
        bytes memory notRequested = abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0));
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_SIGNER_REMOVE, s3, _owner()), notRequested);
        _expectFinalizeRevert(P.applyData(LibVaultProtectionStorage.CHANGE_DESTINATION_ADD, thief, _owner()), notRequested);
        assertTrue(VaultProtectionReads(address(_v())).signerEntry(s3).active, "the voided removal left s3 a signer");
        vm.prank(nominee);
        vm.expectRevert(notRequested);
        _prot().finalizeSettingChanges(user);
        assertTrue(requireCosign);
        assertTrue(_core().isLocked(user), "positions stay locked");
    }

    function _replaceWithNominee() internal {
        _threeSigners();
        P.propose(address(diamond), user, s1, nominee);
        P.approve(address(diamond), user, s2, nominee);
        vm.warp(block.timestamp + DELAY);
        P.completeReplacement(address(diamond), user);
    }

    function testRetiredWalletCannotLockOrAdoptButTheControllerLocks() public {
        (, uint256 nomineePk) = makeAddrAndKey("nominee");
        _enable();
        _replaceWithNominee();
        // The replaced wallet no longer manages the account: no lock in its
        // name, no adoption into the vault it lost.
        vm.prank(user);
        vm.expectRevert(IVaipakamErrors.KeeperAccessRequired.selector);
        _prot().lockVaultFor(user);
        address v = _vault(user);
        vm.prank(user);
        nft.transferFrom(user, v, 7);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _adoptSig(address(nft), K721, 7, user, 1, deadline);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, user));
        _depo().adoptUntracked(user, K721, address(nft), 7, 1, user, deadline, sig);
        // The wallet that replaced it adopts for the account by its own
        // signature, disowns, and nobody else does either (VLT-175).
        bytes32 d = _depo().adoptionDigest(user, K721, address(nft), 7, nominee, 1, _depo().adoptionNonce(user), deadline);
        (uint8 sv, bytes32 r, bytes32 ss) = vm.sign(nomineePk, d);
        bytes memory own = abi.encodePacked(r, ss, sv);
        bytes memory refused = abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, thief);
        vm.startPrank(thief);
        vm.expectRevert(refused);
        _depo().adoptUntracked(user, K721, address(nft), 7, 1, nominee, deadline, own);
        vm.expectRevert(refused);
        _depo().disownUntracked(user, K721, address(nft), 7);
        vm.expectRevert(refused);
        _depo().pinVaultVersion(user, 1, uint64(deadline), own);
        vm.stopPrank();
        // It names the version of the account's settings it was shown.
        uint64 version = LibTestSettingsVersion.present(address(diamond), user);
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](2);
        calls[0].callData = abi.encodeCall(VaultFactoryFacet.nameSettingsVersion, (user, version));
        calls[1].callData = abi.encodeCall(
            VaultDepositoryFacet.adoptUntracked, (user, K721, address(nft), 7, 1, user, deadline, sig)
        );
        vm.startPrank(nominee);
        vm.expectRevert(IVaipakamErrors.RecoverySignatureInvalid.selector);
        MulticallFacet(address(diamond)).multicall(calls);
        _depo().disownUntracked(user, K721, address(nft), 7);
        calls[1].callData = abi.encodeCall(
            VaultDepositoryFacet.adoptUntracked, (user, K721, address(nft), 7, 1, nominee, deadline, own)
        );
        MulticallFacet(address(diamond)).multicall(calls);
        vm.stopPrank();
        assertEq(_depo().getDepositoryHolding(user, address(nft), 7), 1, "the account's, by its owner wallet in force");
        // The controller can lock the account it now manages.
        vm.prank(nominee);
        _prot().lockVaultFor(user);
        assertTrue(_locked());
    }

    function testTwoSignersCannotRecover() public {
        _enable();
        _addSigner(s1);
        _addSigner(s2);
        _expectProtectRevert(
            s1,
            abi.encodeCall(VaultReplacement.replacement, (uint8(1), nominee, P.direct(s1))),
            abi.encodeWithSelector(VaultProtectionBase.NotEnoughSigners.selector, 2, 3)
        );
    }

    function testOwnerCannotCancelReplacementUnderSignerLock() public {
        _enable();
        _threeSigners();
        P.lock(address(diamond), user, s1);
        P.propose(address(diamond), user, s1, nominee);
        _expectProtectRevert(
            user,
            abi.encodeCall(VaultReplacement.replacement, (uint8(3), nominee, P.direct(user))),
            abi.encodeWithSelector(VaultProtectionBase.OwnerBlockedBySignerLock.selector)
        );
    }

    // ─── Switching off ───────────────────────────────────────────────────

    /// @dev #3379 B2 — the switch-off waits the delay. (The "no open rows"
    ///      half of the old test is not enforced by the vault's switch-off;
    ///      see the port report.)
    function testDisableWaitsTheDelayAndNeedsNoOpenRows() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        P.requestDisable(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY - 1);
        _expectFinalizeRevert(
            P.applyData(LibVaultProtectionStorage.CHANGE_DISABLE, address(0), user),
            abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, uint64(block.timestamp + 1))
        );
        assertTrue(_enabled(), "not before the delay");
        vm.warp(block.timestamp + 1);
        // The switch-off waits while a row is queued: it was the one change
        // due, so it says so rather than succeed doing nothing.
        address v = address(P.vaultOf(address(diamond), user));
        vm.expectRevert(VaultProtectionBase.PendingRowsExist.selector);
        P.applySettings(address(diamond), user);
        assertTrue(_enabled(), "not while a row is queued");
        _pay().releasePayout(id);
        P.applySettings(address(diamond), user);
        assertFalse(_enabled());
    }

    // ─── Safety steps in a pause (#3969, VLT-413) ────────────────────────

    /// @dev A pause leaves open every step that only tightens: the NFT lock
    ///      and turning the co-sign requirement on. Asking to turn it off is
    ///      a loosening change and is refused.
    function test3969_tighteningStepsStayOpenInAPause_looseningRefused() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        AdminFacet(address(diamond)).pause();

        vm.prank(user);
        _prot().lockPositionNfts(user);
        (bool locked,,,,, , ) = _core().lockOf(user);
        assertTrue(locked, "NFT lock taken in a pause");

        vm.prank(user);
        _prot().setRequireCosign(user, true);
        (, bool cosign,) = _prot().getProtection(user);
        assertTrue(cosign, "co-sign turned on in a pause");

        vm.prank(user);
        vm.expectRevert(LibPausable.EnforcedPause.selector);
        _prot().setRequireCosign(user, false);
    }

    // ─── The escape route ────────────────────────────────────────────────

    function testEscapeOpensOnlyAfterTheGraceOfAManualPause() public {
        _deposit20(10 ether);
        AdminFacet(address(diamond)).pause();
        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibProtectedAccount.EscapeClosed.selector, block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT
            )
        );
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);

        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        assertTrue(_pay().isEscapeOpen());
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        assertEq(token.balanceOf(user), 1_000 ether);
    }

    function testAutoPauseDuringAManualPauseDoesNotRestartTheEscapeGrace() public {
        _deposit20(10 ether);
        AccessControlFacet(address(diamond)).grantRole(keccak256("WATCHER_ROLE"), address(this));
        AdminFacet(address(diamond)).pause();
        uint256 start = block.timestamp;
        // A watcher fires twice during the manual pause; each restamps the
        // pause boundary, but the escape grace runs from the manual pause.
        vm.warp(start + 1 days);
        AdminFacet(address(diamond)).autoPause("probe");
        vm.warp(start + 2 days + 12 hours);
        AdminFacet(address(diamond)).autoPause("probe again");
        vm.warp(start + LibPausable.ESCAPE_GRACE_DEFAULT);
        assertTrue(_pay().isEscapeOpen());
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        assertEq(token.balanceOf(user), 1_000 ether);
    }

    function testProtectedPayoutStillReleasesDuringEscape() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(3 ether, user);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + DELAY);
        uint256 opensAt = _pay().escapeOpensAt();
        assertGt(opensAt, block.timestamp, "the escape is not open yet");
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.PausedUntilEscape.selector, opensAt));
        _pay().releasePayout(id);
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user), 993 ether);
    }

    /// @dev A pause stops releases, not requests: a payout asked in one moves
    ///      nothing and is queued behind the delay, until the escape opens,
    ///      which pays the recovery address in force at once and adds no row.
    ///      A locked vault asks for neither.
    /// @custom:spec VLT-502 extra
    function test3968_aPayoutIsAskedInAPause_andTheEscapePaysAtOnce() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(3 ether, user);
        AdminFacet(address(diamond)).pause();
        uint256 opensAt = _pay().escapeOpensAt();
        uint256 inPause = _queue(1 ether, user);
        assertEq(_pay().getPendingPayout(inPause).releaseAt, block.timestamp + DELAY, "it waits the delay");
        assertEq(token.balanceOf(user), 990 ether, "nothing left the vault");

        vm.warp(opensAt);
        uint256 rowsBefore = _pay().getPendingPayoutIds(user).length;
        address recovery = P.recoveryOf(user);
        vm.prank(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, recovery, 1 ether);
        assertEq(_pay().getPendingPayoutIds(user).length, rowsBefore, "no row queued in the escape");
        assertEq(token.balanceOf(recovery), 1 ether, "the escape paid the recovery address");

        AdminFacet(address(diamond)).unpause();
        _pay().releasePayout(id);
        _pay().releasePayout(inPause);
        assertEq(token.balanceOf(user), 994 ether, "both released after the resume");
    }

    /// @dev A locked vault pays nothing out, in the escape too.
    /// @custom:spec VLT-422 extra
    function testALockedVaultMakesNoEscapeWithdrawal() public {
        _deposit20(10 ether);
        _enable();
        P.lock(address(diamond), user, user);
        bytes memory locked = abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, user);
        vm.prank(user);
        vm.expectRevert(locked);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(_pay().escapeOpensAt());
        vm.prank(user);
        vm.expectRevert(locked);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
    }

    /// @dev A co-sign switch-off that waited is applied by the owner alone and
    ///      lapses one further delay later, as every waiting change does.
    /// @custom:spec VLT-521 extra
    function testCosignOffIsAppliedByTheOwnerOnlyAndLapses() public {
        _enable();
        _addSigner(s1);
        vm.startPrank(user);
        _prot().setRequireCosign(user, true);
        _prot().setRequireCosign(user, false);
        vm.stopPrank();
        (,, uint64 at) = _prot().getProtection(user);
        assertEq(at, block.timestamp + DELAY);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.StillWaiting.selector, at));
        _prot().finalizeSettingChanges(user);
        vm.warp(at);
        vm.prank(s1);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, s1));
        _prot().finalizeSettingChanges(user);
        vm.warp(uint256(at) + DELAY + 1);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, at + uint64(DELAY)));
        _prot().finalizeSettingChanges(user);
        vm.prank(s1);
        vm.expectRevert(LibProtectedAccount.ChangeNotRequested.selector);
        _prot().cancelSettingChange(user, 4);
        (, bool on, uint64 left) = _prot().getProtection(user);
        assertTrue(on, "still required");
        assertEq(left, 0);
        vm.startPrank(user);
        _prot().setRequireCosign(user, false);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _prot().finalizeSettingChanges(user);
        vm.stopPrank();
        (, on,) = _prot().getProtection(user);
        assertFalse(on);
    }

    // ─── The escape period knob (#3173) ──────────────────────────────────

    function testEscapePeriodDefaultsToTheVaultCodeDelay() public view {
        (uint256 nextPause, uint256 currentPause) = AdminFacet(address(diamond)).getEscapeGraceSeconds();
        assertEq(nextPause, 7 days);
        assertEq(currentPause, 0);
        assertEq(_pay().escapeOpensAt(), 0);
    }

    /// @dev #3441 — the rule "escape period >= vault code delay": a vault code
    ///      fix registered when a pause starts is live before the escape opens.
    ///      `VaultBeaconTest` pins the floor against the beacon's code delay.
    function testEscapePeriodDefaultIsTheFloorAndStaysUnderTheVaultExit() public pure {
        assertEq(LibPausable.ESCAPE_GRACE_DEFAULT, LibPausable.MIN_ESCAPE_GRACE);
        assertLt(LibPausable.MAX_ESCAPE_GRACE, 14 days, "the vault-side exit (#3424) stays the longest wait");
    }

    function testEscapePeriodBoundsAndZeroRestoresTheDefault() public {
        AdminFacet admin = AdminFacet(address(diamond));
        uint32 justUnder = uint32(LibPausable.MIN_ESCAPE_GRACE - 1);
        vm.expectRevert(abi.encodeWithSelector(
            LibPausable.InvalidEscapeGrace.selector, justUnder, LibPausable.MIN_ESCAPE_GRACE, LibPausable.MAX_ESCAPE_GRACE));
        admin.setEscapeGraceSeconds(justUnder);
        uint32 justOver = uint32(LibPausable.MAX_ESCAPE_GRACE + 1);
        vm.expectRevert(abi.encodeWithSelector(
            LibPausable.InvalidEscapeGrace.selector, justOver, LibPausable.MIN_ESCAPE_GRACE, LibPausable.MAX_ESCAPE_GRACE));
        admin.setEscapeGraceSeconds(justOver);

        vm.expectEmit(address(diamond));
        emit LibPausable.EscapeGraceSet(10 days);
        admin.setEscapeGraceSeconds(10 days);
        (uint256 nextPause,) = admin.getEscapeGraceSeconds();
        assertEq(nextPause, 10 days);
        admin.setEscapeGraceSeconds(7 days);
        (nextPause,) = admin.getEscapeGraceSeconds();
        assertEq(nextPause, 7 days);
        admin.setEscapeGraceSeconds(0);
        (nextPause,) = admin.getEscapeGraceSeconds();
        assertEq(nextPause, 7 days);
    }

    function testOnlyTheAdminSetsTheEscapePeriod() public {
        vm.prank(thief);
        vm.expectRevert();
        AdminFacet(address(diamond)).setEscapeGraceSeconds(9 days);
        (uint256 nextPause,) = AdminFacet(address(diamond)).getEscapeGraceSeconds();
        assertEq(nextPause, 7 days);
    }

    function testAChangeDuringAPauseDoesNotMoveItsEscape() public {
        _deposit20(10 ether);
        AdminFacet admin = AdminFacet(address(diamond));
        admin.setEscapeGraceSeconds(10 days);
        admin.pause();
        uint256 start = block.timestamp;
        assertEq(_pay().escapeOpensAt(), start + 10 days);

        // Shortening the period mid-pause does not open the escape early...
        admin.setEscapeGraceSeconds(7 days);
        assertEq(_pay().escapeOpensAt(), start + 10 days);
        (uint256 nextPause, uint256 currentPause) = admin.getEscapeGraceSeconds();
        assertEq(nextPause, 7 days);
        assertEq(currentPause, 10 days);
        vm.warp(start + 7 days);
        assertFalse(_pay().isEscapeOpen());
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.EscapeClosed.selector, start + 10 days));
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);

        // A repeat pause inside the same manual pause is a new pause for an
        // unpause that names one, and keeps the period and its start.
        (, uint64 epoch) = admin.pauseState();
        admin.pause();
        (, uint64 repeated) = admin.pauseState();
        assertEq(repeated, epoch + 1);
        assertEq(_pay().escapeOpensAt(), start + 10 days);
        vm.warp(start + 10 days);
        assertTrue(_pay().isEscapeOpen());
    }

    function testLengtheningDuringAPauseDoesNotCloseItsEscape() public {
        _deposit20(10 ether);
        AdminFacet admin = AdminFacet(address(diamond));
        admin.pause();
        uint256 start = block.timestamp;
        assertEq(_pay().escapeOpensAt(), start + 7 days);
        admin.setEscapeGraceSeconds(10 days);
        assertEq(_pay().escapeOpensAt(), start + 7 days);
        vm.warp(start + 7 days);
        assertTrue(_pay().isEscapeOpen());
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        assertEq(token.balanceOf(user), 1_000 ether);
    }

    function testTheNextPauseUsesTheNewPeriod() public {
        _deposit20(10 ether);
        AdminFacet admin = AdminFacet(address(diamond));
        admin.setEscapeGraceSeconds(9 days);
        admin.pause();
        uint256 start = block.timestamp;
        assertEq(_pay().escapeOpensAt(), start + 9 days);
        vm.warp(start + 9 days - 1);
        assertFalse(_pay().isEscapeOpen());
        vm.warp(start + 9 days);
        assertTrue(_pay().isEscapeOpen());
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        assertEq(token.balanceOf(user), 1_000 ether);

        // Once unpaused there is no escape time; a later pause stamps afresh.
        admin.unpause();
        assertEq(_pay().escapeOpensAt(), 0);
        (, uint256 currentPause) = admin.getEscapeGraceSeconds();
        assertEq(currentPause, 0);
        admin.setEscapeGraceSeconds(0);
        admin.pause();
        assertEq(_pay().escapeOpensAt(), block.timestamp + 7 days);
    }

    // ─── Implementation pin ──────────────────────────────────────────────

    // ─── Position NFTs ───────────────────────────────────────────────────

    /// @dev #3205 — a protected account's positions sit under the
    ///      PositionNFT core's holder lock, and a NEW position minted to it
    ///      is locked from the start: no transfer, no approval.
    function testProtectedAccountsNewPositionIsMintedLocked() public {
        _enable();
        _mintTo(user, 1);
        assertTrue(_core().isLocked(user));
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderIsLocked.selector, user));
        _core().transferFrom(user, friend, 1);
        vm.prank(user);
        vm.expectRevert(PositionNFT.OperatorApprovalRefused.selector);
        _core().setApprovalForAll(friend, true);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderIsLocked.selector, user));
        _core().approve(friend, 1);
    }

    /// @dev Enabling raises the core lock delay toward the account's delay
    ///      (capped at the core's Diamond cap). The unlock is asked at the
    ///      vault and waits the vault's delay, after which the position moves
    ///      freely.
    function testHolderUnlocksAtTheVaultThenMoves() public {
        _mintTo(user, 1);
        _enable();
        (, uint256 delay, , , , , ) = _core().lockOf(user);
        uint256 cap = _core().MAX_DIAMOND_LOCK_DELAY();
        assertEq(delay, DELAY > cap ? cap : DELAY, "lock delay follows the protected delay");
        P.requestTokenUnlock(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applyChange(address(diamond), user, LibVaultProtectionStorage.CHANGE_POSITION_UNLOCK, address(0));
        assertFalse(_core().isLocked(user));
        vm.prank(user);
        _core().transferFrom(user, friend, 1);
        assertEq(_core().ownerOf(1), friend);
    }

    /// @dev A waiting unlock is ended by a protected-mode lock, by a
    ///      switch-off, and by a re-enable: none matures under the next posture.
    function testPendingUnlockIsVoidedByLockSwitchOffAndReEnable() public {
        _mintTo(user, 1);
        _enable();
        uint8 kind = LibVaultProtectionStorage.CHANGE_POSITION_UNLOCK;
        VaultProtectionReads reads = VaultProtectionReads(address(_v()));
        // 1. A lock ends it (and keeps the tokens locked).
        P.requestTokenUnlock(address(diamond), user, user);
        assertGt(reads.changeAskedAt(kind, address(0)), 0);
        P.lock(address(diamond), user, user);
        assertEq(reads.changeAskedAt(kind, address(0)), 0, "lock ends the waiting unlock");
        assertTrue(_core().isLocked(user));
        // Unlock the protected vault again (its own delayed path).
        P.requestUnlock(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), user);
        // 2. A switch-off ends it.
        P.requestTokenUnlock(address(diamond), user, user);
        P.requestDisable(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applyChange(address(diamond), user, LibVaultProtectionStorage.CHANGE_DISABLE, address(0));
        assertFalse(_enabled());
        assertEq(reads.changeAskedAt(kind, address(0)), 0, "switch-off ends the waiting unlock");
        assertTrue(_core().isLocked(user), "and unlocks nothing");
        // 3. A re-enable voids one asked at the core meanwhile.
        vm.prank(user);
        _core().requestUnlock();
        (, , uint256 at, , , , ) = _core().lockOf(user);
        assertGt(at, 0);
        _enable();
        (, , at, , , , ) = _core().lockOf(user);
        assertEq(at, 0, "re-enable voids the pending unlock");
        assertTrue(_core().isLocked(user));
    }

    /// @dev The Diamond can lock a holder and raise the lock delay (capped),
    ///      and void a pending change, but it has no path that unlocks a
    ///      holder or lowers a delay.
    function testTheDiamondCannotUnlockOrLowerTheDelay() public {
        _mintTo(user, 1);
        _enable();
        PositionNFT c = _core();
        (, uint256 delay, , , , , ) = c.lockOf(user);
        // A protected holder's unlock is its vault's alone: the core refuses
        // everyone else, the Diamond too.
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderVaultDecides.selector, user));
        c.executeUnlock(user);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.NotHolderVault.selector, user, address(diamond)));
        c.unlockByVault(user);
        // The Diamond's own requestUnlock acts on the Diamond's address only.
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderNotLocked.selector, address(diamond)));
        c.requestUnlock();
        // Its raise only raises, and never past its cap.
        uint256 cap = c.MAX_DIAMOND_LOCK_DELAY();
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.DelayNotHigher.selector, delay, delay));
        c.raiseLockDelay(user, delay);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.DelayAboveDiamondCap.selector, cap + 1, cap));
        c.raiseLockDelay(user, cap + 1);
        // Lowering the delay is the holder's own setLockDelay; the Diamond
        // calling it changes only the Diamond's own (unlocked) record.
        vm.prank(address(diamond));
        c.setLockDelay(0);
        (bool locked, uint256 after_, , , , , ) = c.lockOf(user);
        assertTrue(locked);
        assertEq(after_, delay);
        // And no one but the Diamond may use its lock powers.
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.NotDiamond.selector, thief));
        c.voidPending(user);
    }

    function testALockVoidsTheOwnersReplacementProposal() public {
        _enable();
        _addSigner(s1);
        P.propose(address(diamond), user, user, nominee);
        P.lock(address(diamond), user, s1);
        vm.warp(block.timestamp + DELAY);
        _expectFinalizeRevert(
            abi.encodeCall(VaultReplacement.completeReplacement, (P.direct(nominee))),
            abi.encodeWithSelector(VaultProtectionBase.NoProposal.selector)
        );
    }

    // ─── The depository ledger ───────────────────────────────────────────

    /// @dev A balance the protocol puts in `who`'s vault for its own purpose
    ///      (an offer escrow, a rental prepayment, a claim): tracked, never
    ///      credited to the depository ledger.
    ///      A payment never makes the payee's vault, so it is made first.
    function _protocolPlaces20(address who, uint256 amount) internal {
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(who);
        token.mint(who, amount);
        vm.prank(who);
        token.approve(address(diamond), type(uint256).max);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).vaultDepositERC20(who, address(token), amount);
    }

    function testProtocolPlacedBalanceIsNotWithdrawable() public {
        _protocolPlaces20(user, 50 ether);
        assertEq(_depo().freeHolding(user, K20, address(token), 0), 50 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 0);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AmountExceedsFree.selector, 1, 0));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1, user, 1);

        _deposit20(10 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 10 ether);
        vm.prank(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 10 ether, user, 10 ether);
        assertEq(_depo().getDepositoryHolding(user, address(token), 0), 0);
        assertEq(_tracked(user, address(token), 0), 50 ether);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AmountExceedsFree.selector, 1, 0));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1, user, 1);
    }

    function testProtocolPlacedNftIsNotWithdrawable() public {
        // An NFT that reached the vault inside a step of the platform (a
        // delivery from another vault) and is not the owner's to take out:
        // the vault's record alone holds it.
        address v = _vault(user);
        vm.prank(user);
        nft.transferFrom(user, v, 7);
        vm.prank(address(diamond));
        VaipakamVaultImplementation(v).ledger(abi.encodeCall(VaultLedger.adjust, (0, address(nft), 7, 1, true)));
        assertEq(_tracked(user, address(nft), 7), 1);
        assertEq(_depo().withdrawableNow(user, K721, address(nft), 7), 0);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AmountExceedsFree.selector, 1, 0));
        _depo().withdrawFromVault(user, K721, address(nft), 7, 1, user, 1);
    }

    function testPayoutKeptInLockedVaultBecomesTheOwners() public {
        _protocolPlaces20(user, 10 ether);
        _enable();
        P.lock(address(diamond), user, user);
        // A settlement paying the locked owner's wallet stays in the vault ...
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), user, address(token), user, 4 ether);
        // ... and is theirs to withdraw once unlocked.
        assertEq(_depo().getDepositoryHolding(user, address(token), 0), 4 ether);
        P.requestUnlock(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), user);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 4 ether);
    }

    function testCancelledProtocolPayoutIsCreditedToTheOwner() public {
        _protocolPlaces20(user, 10 ether);
        _enable();
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), user, address(token), user, 4 ether);
        uint256 id = _pay().getPendingPayoutIds(user)[0];
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 0);
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 4 ether);
    }

    function testCancelledOwnWithdrawalIsCreditedBack() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(6 ether, user);
        assertEq(_depo().getDepositoryHolding(user, address(token), 0), 4 ether);
        vm.prank(user);
        _pay().cancelPayout(id);
        assertEq(_depo().getDepositoryHolding(user, address(token), 0), 10 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 10 ether);
    }

    function testPaymentToProtectedWalletIsCreditedToItsVault() public {
        _protocolPlaces20(friend, 5 ether);
        _enable();
        address userVault = _vault(user);
        vm.expectEmit(address(diamond));
        emit LibProtectedAccount.PaymentCreditedToVault(user, address(token), 0, 5 ether, 5 ether);
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC20(address(diamond), friend, address(token), user, 5 ether);
        assertEq(token.balanceOf(user), 1_000 ether);
        assertEq(token.balanceOf(userVault), 5 ether);
        assertEq(_tracked(friend, address(token), 0), 0);
        assertEq(_tracked(user, address(token), 0), 5 ether);
        assertEq(_depo().withdrawableNow(user, K20, address(token), 0), 5 ether);
    }

    function testNftPaidToProtectedWalletIsCreditedToItsVault() public {
        nft.mint(friend, 8);
        LibTestNftSend.send(address(diamond), friend, LibVaipakam.AssetType.ERC721, address(nft), 8, 1);
        _enable();
        vm.prank(address(diamond));
        LibTestOutflow.withdrawERC721(address(diamond), friend, address(nft), 8, user);
        assertEq(nft.ownerOf(8), _vault(user));
        assertEq(_tracked(user, address(nft), 8), 1);
        assertEq(_depo().withdrawableNow(user, K721, address(nft), 8), 1);
    }

    function testVaultAcceptsAnNftFromAnotherVaipakamVaultOnly() public {
        address mine = _vault(user);
        address other = _vault(friend);
        assertEq(_depo().getVaultOwner(other), friend);
        assertEq(_depo().getVaultOwner(friend), address(0));
        assertEq(
            VaultNftArrival(mine).onERC721Received(other, other, 1, ""),
            IERC721Receiver.onERC721Received.selector
        );
        assertEq(
            VaultNftArrival(mine).onERC1155Received(other, other, 1, 5, ""),
            IERC1155Receiver.onERC1155Received.selector
        );
        vm.expectRevert(VaultNftArrival.UnauthorizedNFTSender.selector);
        VaultNftArrival(mine).onERC721Received(friend, friend, 1, "");
    }

    function testEscapeIsBoundedByTheDepositoryLedger() public {
        _protocolPlaces20(user, 10 ether);
        _deposit20(3 ether);
        AdminFacet(address(diamond)).pause();
        vm.warp(block.timestamp + LibPausable.ESCAPE_GRACE_DEFAULT);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.AmountExceedsFree.selector, 10 ether, 3 ether));
        _pay().escapeWithdraw(K20, address(token), 0, 10 ether, user);
        vm.prank(user);
        _pay().escapeWithdraw(K20, address(token), 0, 3 ether, user);
        // The 3 deposited came back; the 10 the protocol placed stayed.
        assertEq(token.balanceOf(user), 1_000 ether);
        assertEq(_tracked(user, address(token), 0), 10 ether);
    }

    function testEverySpendIsBoundedByTheDepositoryLedger() public {
        DepositoryLedgerHarness h = new DepositoryLedgerHarness();
        h.credit(user, address(token), 0, 10);
        h.debit(user, address(token), 0, 4);
        assertEq(h.holding(user, address(token), 0), 6);
        vm.expectRevert(abi.encodeWithSelector(LibDepositoryLedger.DepositoryHoldingExceeded.selector, 100, 6));
        h.debit(user, address(token), 0, 100);
        h.debit(user, address(token), 0, 6);
        assertEq(h.holding(user, address(token), 0), 0);
        assertEq(h.withdrawable(user, address(token), 0, 5), 0);
        h.credit(user, address(token), 0, 9);
        assertEq(h.withdrawable(user, address(token), 0, 5), 5);
        vm.expectRevert(abi.encodeWithSelector(LibDepositoryLedger.DepositoryHoldingExceeded.selector, 10, 9));
        h.debit(user, address(token), 0, 10);
    }

    // ─── Round-1 review fixes ────────────────────────────────────────────

    function testRepeatLockByOwnerKeepsTheSignerOrigin() public {
        _enable();
        _threeSigners();
        P.lock(address(diamond), user, s1);
        P.lock(address(diamond), user, user);
        (,,,, address lockedBy,,) = _v().protectionState();
        assertEq(lockedBy, s1);
        _expectProtectRevert(
            user,
            abi.encodeCall(VaultReplacement.replacement, (uint8(1), friend, P.direct(user))),
            abi.encodeWithSelector(VaultProtectionBase.OwnerBlockedBySignerLock.selector)
        );
    }

    function testApprovalsOfAClearedRoundDoNotCarryOver() public {
        _enable();
        _threeSigners();
        P.propose(address(diamond), user, s1, nominee);
        (,,, uint32 firstRound,) = VaultProtectionReads(address(_v())).replacementProposal();

        // Switching off clears the account; switching on again starts over.
        P.requestDisable(address(diamond), user, user);
        vm.warp(block.timestamp + DELAY);
        P.applySettings(address(diamond), user);
        assertFalse(_enabled());
        _enable();
        _threeSigners();

        P.propose(address(diamond), user, s2, friend);
        (,, uint64 readyAt, uint32 round,) = VaultProtectionReads(address(_v())).replacementProposal();
        assertGt(round, firstRound);
        assertEq(readyAt, 0, "one of three is no majority");
        // s1's approval of the cleared round does not count for this one:
        // s1 may approve, and only now is the majority reached.
        P.approve(address(diamond), user, s1, friend);
        (,, readyAt,,) = VaultProtectionReads(address(_v())).replacementProposal();
        assertTrue(readyAt != 0);
    }

    function testRetiredAccountProtectsPositionNftsEvenIfNotChosen() public {
        _mintTo(user, 1);
        P.enable(address(diamond), user, DELAY);
        assertFalse(_core().isLocked(user));
        _replaceWithNominee();
        // The old wallet still holds the token but can no longer move it: its
        // vault says so. Its own lock at the token contract stays as it was.
        assertFalse(_core().isLocked(user));
        (bool held, bool own, bool byVault, bool unread) = _core().holdOf(user);
        assertTrue(held && byVault && !own && !unread, "held by the vault");
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PositionNFT.HolderHeldByVault.selector, user));
        _core().transferFrom(user, thief, 1);
    }

    // ─── Codex #3489 round 1 ─────────────────────────────────────────────

    /// @dev A second replacement is a handover too: the outgoing controller's
    ///      pending co-sign switch-off dies with it and can never apply.
    function testSecondReplacementDropsTheOutgoingControllersPendingChanges() public {
        _deposit20(10 ether);
        _enable();
        // #3246 part 2 — a replacement drops a recovery address still
        // waiting; let it come into force first so a signer can be added.
        vm.warp(vm.getBlockTimestamp() + 4 days);
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1); // past the cool-down
        P.addSigner(address(diamond), user, nominee, s1, DELAY);
        vm.startPrank(nominee);
        _prot().setRequireCosign(user, true);
        _prot().setRequireCosign(user, false);
        vm.stopPrank();
        (,, uint64 offAt) = _prot().getProtection(user);
        assertGt(offAt, 0, "fixture: the controller's switch-off is pending");

        address nominee2 = makeAddr("nominee2");
        P.propose(address(diamond), user, nominee, nominee2);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        (,, offAt) = _prot().getProtection(user);
        assertEq(offAt, 0, "the handover dropped it");
        assertEq(_prot().getRetiredAccountsOf(nominee2).length, 1, "the new controller is recorded");
        assertEq(_prot().getRetiredAccountsOf(nominee2)[0], user, "the new controller is recorded");
        assertEq(_prot().getRetiredAccountsOf(nominee).length, 0, "the outgoing one is not");
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.prank(nominee2);
        vm.expectRevert(abi.encodeWithSelector(LibVaultWaiting.NothingWaiting.selector, uint64(0)));
        _prot().finalizeSettingChanges(user);
    }

    /// @dev Every platform-side loosening waits out a new owner's cool-down.
    function testCosignOffIsRefusedDuringTheNewOwnersCooldown() public {
        _enable();
        _addSigner(s1);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.prank(nominee);
        vm.expectRevert(
            abi.encodeWithSelector(LibProtectedAccount.PrimaryInCooldown.selector, vm.getBlockTimestamp() + DELAY)
        );
        _prot().setRequireCosign(user, false);
    }

    /// @dev Removing the last signer leaves nobody to co-sign: the requirement
    ///      stops binding at once and is cleared when applied.
    function testRemovingTheLastSignerClearsTheCosignRequirement() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySigner(address(diamond), user, s1);
        uint256 id = _queue(1 ether, user);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        // Before anyone applies the platform side, the stored flag is still
        // set: every reader uses the effective rule, so nothing waits on a
        // co-signature nobody can give.
        assertFalse(_pay().payoutNeedsCosign(id), "the view: no co-sign needed");
        (, bool inForce,) = _prot().getProtection(user);
        assertFalse(inForce, "reported as it binds");
        uint256 before = token.balanceOf(user);
        _pay().releasePayout(id); // no co-sign: no signer is left to give one
        assertEq(token.balanceOf(user) - before, 1 ether, "paid without a co-sign");
        _prot().applyProtection(user);
        (, bool requireCosign,) = _prot().getProtection(user);
        assertFalse(requireCosign, "cleared on apply");
    }

    /// @dev Codex #3489 r14 — removing the last signer clears the co-sign
    ///      requirement for good: a signer added afterwards, with no
    ///      application in between, does not revive it, and an application
    ///      after that clears the stored flag.
    function testANewSignerNeverRevivesAClearedCosignRequirement() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySigner(address(diamond), user, s1);
        _addSigner(s2);
        (, bool inForce,) = _prot().getProtection(user);
        assertFalse(inForce, "a new signer does not revive the requirement");
        uint256 id = _queue(1 ether, user);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        assertFalse(_pay().payoutNeedsCosign(id), "the owner's payout needs no co-sign");
        uint256 before = token.balanceOf(user);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(user) - before, 1 ether, "paid without a co-sign");
        _prot().applyProtection(user);
        // Switching it on again is the owner's own act, under the new count.
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        (, inForce,) = _prot().getProtection(user);
        assertTrue(inForce, "switched on again, it binds");
    }

    /// @dev Codex #3489 r2 — one co-sign rule, read per row: the view agrees
    ///      with the release, the account's setting binds only while it has a
    ///      signer, and an unverified destination needs a co-sign with the
    ///      setting off.
    function testPayoutNeedsCosignFollowsTheReleaseRule() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        P.allow(address(diamond), user, user, friend, DELAY);
        uint256 toFriend = _queue(1 ether, friend);
        uint256 toUser = _queue(1 ether, user);
        assertTrue(_pay().payoutNeedsCosign(toFriend), "unverified destination, setting off");
        assertFalse(_pay().payoutNeedsCosign(toUser), "the owner's wallet, setting off");
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.CosignRequired.selector, toFriend));
        _pay().releasePayout(toFriend);

        vm.prank(user);
        _prot().setRequireCosign(user, true);
        assertTrue(_pay().payoutNeedsCosign(toUser), "setting on, a signer to give it");
        (, bool on,) = _prot().getProtection(user);
        assertTrue(on);
        // The last signer leaves: the setting stops binding before anyone applies.
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.applySigner(address(diamond), user, s1);
        assertFalse(_pay().payoutNeedsCosign(toUser), "no signer left");
        (, on,) = _prot().getProtection(user);
        assertFalse(on, "reported as it binds");
        _pay().releasePayout(toUser);
        assertFalse(_pay().payoutNeedsCosign(toUser), "not queued any more");
    }

    /// @dev Codex #3489 r11 — removing a destination kills the payouts queued
    ///      to it for good: re-adding the same address starts a new generation
    ///      that never revives them.
    function testReAddingADestinationNeverRevivesItsCancelledPayouts() public {
        _deposit20(10 ether);
        _enable();
        P.allow(address(diamond), user, user, friend, DELAY);
        uint256 old = _queue(1 ether, friend);
        P.removeAllowed(address(diamond), user, user, friend);
        vm.warp(vm.getBlockTimestamp() + 1);
        P.allow(address(diamond), user, user, friend, DELAY); // re-added and finalized
        assertFalse(_pay().payoutNeedsCosign(old), "a row the release cancels needs no co-sign");
        _pay().releasePayout(old);
        assertEq(_pay().getPendingPayout(old).state, 3, "the old row is cancelled, not paid");
        assertEq(token.balanceOf(friend), 0, "nothing reached the destination");
        // A row queued to the new activation pays.
        uint256 fresh = _queue(1 ether, friend);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _pay().releasePayout(fresh);
        assertEq(token.balanceOf(friend), 1 ether, "the new activation pays");
    }

    /// @dev Codex #3489 r10 — a replacement finalized straight on the vault
    ///      holds the retired wallet's positions in the same transaction, with
    ///      no separate application: there is no window to move them.
    function testAReplacementHoldsThePositionsInItsOwnTransaction() public {
        P.enable(address(diamond), user, DELAY); // NFTs not locked by the owner
        (bool heldBefore,,,) = LibTestPositionNFT.core(address(diamond)).holdOf(user);
        assertFalse(heldBefore, "fixture: positions not held yet");
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        (bool held,, bool byVault,) = LibTestPositionNFT.core(address(diamond)).holdOf(user);
        assertTrue(held && byVault, "held by the vault from the finalize itself");
        assertEq(_prot().protectionManagerOf(user), nominee);
    }

    /// @dev Codex #3489 r9 — a vault lock lands its platform side with it: a
    ///      pending co-sign switch-off is voided by the lock's own application.
    function testAVaultLockAppliesItsPlatformSide() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        vm.prank(user);
        _prot().setRequireCosign(user, true);
        vm.prank(user);
        _prot().setRequireCosign(user, false);
        uint256 id = _queue(1 ether, user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        (,, uint64 offAt) = _prot().getProtection(user);
        assertEq(offAt, 0, "the switch-off died with the lock");
        assertEq(_pay().getPendingPayout(id).state, 3, "the queued row was cancelled at once");
    }

    /// @dev #3489 (alpha05 e2e) — a lock sent with the least gas it succeeds
    ///      with, which is what `eth_estimateGas` finds, still lands its
    ///      platform side: a gas limit that would starve the best-effort
    ///      application is refused instead of locking without it.
    function testTheLeastGasALockSucceedsWithStillAppliesIt() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        bytes memory call = abi.encodeCall(v.protect, (abi.encodeCall(VaultProtection.lock, (P.direct(user)))));
        uint256 lo = 50_000;
        uint256 hi = 3_000_000;
        uint256 snap = vm.snapshotState();
        vm.prank(user);
        (bool okHi,) = address(v).call{gas: hi}(call);
        assertTrue(okHi, "fixture: the lock succeeds with ample gas");
        vm.revertToState(snap);
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            snap = vm.snapshotState();
            vm.prank(user);
            (bool ok,) = address(v).call{gas: mid}(call);
            vm.revertToState(snap);
            if (ok) hi = mid;
            else lo = mid;
        }
        vm.prank(user);
        (bool okMin,) = address(v).call{gas: hi}(call);
        assertTrue(okMin, "the least gas succeeds");
        assertEq(_pay().getPendingPayout(id).state, 3, "and the platform side landed with it");
    }

    /// @dev Codex #3489 r16 — a raised delay applies its platform side in its
    ///      own transaction, and a raise whose platform delays are already as
    ///      long (they were never lowered with the vault's) still lands.
    function testARaisedDelayLandsWhenThePlatformHasNothingToApply() public {
        P.enable(address(diamond), user, 5 days);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.setDelay, (uint32(2 days), P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + 5 days);
        P.applySettings(address(diamond), user);
        // The platform keeps its longer delays; raising the vault to 3 days
        // has nothing to apply there, and lands.
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.setDelay, (uint32(3 days), P.direct(user))));
        (,, uint32 delay,,,,) = v.protectionState();
        assertEq(delay, 3 days, "raised");
        vm.expectRevert(LibProtectedAccount.ChangeNotRequested.selector);
        _prot().applyProtection(user);
    }

    /// @dev VLT-184 — a lock is never refused for the platform's side: the
    ///      vault locks, says the platform's side is waiting, and the row it
    ///      still holds cannot be paid. Anyone then brings it in line.
    function testALockLandsWhenItsPlatformSideIsRefused() public {
        _assertALockLandsAlone(abi.encodeWithSignature("ReentrancyGuardReentrantCall()"));
    }

    /// @dev The same where the platform refuses without saying why.
    function testALockLandsWhenThePlatformRefusesWithoutAReason() public {
        _assertALockLandsAlone("");
    }

    /// @dev A refusal of three words is read as its first four bytes only.
    function testALockLandsWhenThePlatformsRefusalIsLong() public {
        _assertALockLandsAlone(abi.encodeWithSignature("Error(string)", "a reason longer than one word, on purpose"));
    }

    function _assertALockLandsAlone(bytes memory refusal) internal {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user), refusal
        );
        vm.expectEmit(address(v));
        emit VaultProtectionBase.LockPlatformSideWaiting(user, 1, bytes4(refusal));
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        vm.clearMockedCalls();
        assertTrue(_locked(), "the lock landed");
        assertEq(_pay().getPendingPayout(id).state, 1, "the platform's side waits");
        vm.warp(vm.getBlockTimestamp() + 30 days);
        // A release of the row the lock left behind cancels it and pays nothing.
        uint256 wallet = token.balanceOf(user);
        uint256 snap = vm.snapshotState();
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 3, "cancelled by its release");
        assertEq(token.balanceOf(user), wallet, "and nothing left the vault");
        vm.revertToState(snap);
        // Anyone brings the platform in line.
        vm.prank(thief);
        _prot().applyProtection(user);
        assertEq(_pay().getPendingPayout(id).state, 3, "cancelled");
    }

    /// @dev A platform that burns everything it is given cannot stop a lock.
    function testALockLandsWhenThePlatformBurnsItsGas() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        GasBurner burner = new GasBurner();
        vm.mockFunction(
            address(diamond), address(burner), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user)
        );
        vm.expectEmit(address(v));
        emit VaultProtectionBase.LockPlatformSideWaiting(user, 1, bytes4(0));
        vm.prank(user);
        v.protect{gas: 6_000_000}(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        assertTrue(_locked(), "the lock landed");
        assertEq(_pay().getPendingPayout(id).state, 1, "the platform's side waits");
    }

    /// @dev Where the platform's side fails and the lock was sent with less
    ///      than the platform's whole budget, the lock is refused by name, so
    ///      the sender's gas never decides that the platform's side waits.
    function testALockWithTooLittleGasForThePlatformIsRefusedWhole() public {
        _enable();
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        GasBurner burner = new GasBurner();
        vm.mockFunction(
            address(diamond), address(burner), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user)
        );
        vm.prank(user);
        vm.expectRevert(VaultProtectionBase.PlatformApplyOutOfGas.selector);
        v.protect{gas: 1_500_000}(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        assertFalse(_locked(), "nothing is locked");
    }

    /// @dev The same for a platform that plainly refuses: below the whole
    ///      budget its answer cannot be told from the sender's gas running
    ///      out, so the lock is refused by name.
    function testALockWithTooLittleGasIsRefusedWholeOnAPlainRefusalToo() public {
        _enable();
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user),
            abi.encodeWithSignature("ReentrancyGuardReentrantCall()")
        );
        vm.prank(user);
        vm.expectRevert(VaultProtectionBase.PlatformApplyOutOfGas.selector);
        v.protect{gas: 1_500_000}(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        assertFalse(_locked(), "nothing is locked");
    }

    /// @dev At the least gas with which a lock lands beside a platform that
    ///      burns all it is given, the lock still finishes: the account is
    ///      locked and the report is made.
    function testTheLeastGasThatLocksBesideABurningPlatformFinishesTheLock() public {
        _enable();
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        GasBurner burner = new GasBurner();
        vm.mockFunction(
            address(diamond), address(burner), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user)
        );
        bytes memory lockStep = abi.encodeCall(VaultProtection.lock, (P.direct(user)));
        uint256 low = 1_500_000;
        uint256 least = 6_000_000;
        while (least - low > 64) {
            uint256 mid = (low + least) / 2;
            uint256 snap = vm.snapshotState();
            vm.prank(user);
            (bool ok,) = address(v).call{gas: mid}(abi.encodeCall(v.protect, (lockStep)));
            vm.revertToState(snap);
            if (ok) least = mid;
            else low = mid;
        }
        assertGt(least, LOCK_BUDGET, "never with less than the platform's budget");
        vm.expectEmit(address(v));
        emit VaultProtectionBase.LockPlatformSideWaiting(user, 1, bytes4(0));
        vm.prank(user);
        v.protect{gas: least}(lockStep);
        assertTrue(_locked(), "the lock landed");
    }

    /// @dev A lock whose platform side lands needs only the gas it uses, not
    ///      the whole budget.
    function testALockThatLandsWholeNeedsNoSpareBudget() public {
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(user);
        v.protect{gas: 1_500_000}(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        assertTrue(_locked(), "the lock landed");
        assertEq(_pay().getPendingPayout(id).state, 3, "with its platform side");
    }

    /// @dev What the platform still held when a lock landed alone is gone
    ///      before the vault opens: the unlock applies it or is refused. A
    ///      payout asked after the unlock is untouched by a later application.
    function testTheUnlockClearsWhatALockLeftWaiting() public {
        _addFiller();
        _deposit20(10 ether);
        _enable();
        uint256 id = _queue(1 ether, user);
        WaitingChangesFiller(address(diamond)).fillWaitingChanges(user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        bytes memory refusal = abi.encodeWithSignature("ReentrancyGuardReentrantCall()");
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user), refusal
        );
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.requestUnlock, (P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.expectRevert(refusal);
        P.applySettings(address(diamond), user);
        assertTrue(_locked(), "still locked");
        vm.clearMockedCalls();
        P.applySettings(address(diamond), user);
        assertFalse(_locked(), "unlocked with the platform's side");
        assertEq(_pay().getPendingPayout(id).state, 3, "the old row is cancelled");
        (uint256 gathers, uint256 exits) = WaitingChangesFiller(address(diamond)).waitingChanges(user);
        assertEq(gathers + exits, 0, "nothing waiting from before the lock is left");
        uint256 later = _queue(1 ether, user);
        vm.expectRevert(LibProtectedAccount.ChangeNotRequested.selector);
        _prot().applyProtection(user);
        assertEq(_pay().getPendingPayout(later).state, 1, "a later payout stands");
    }

    /// @dev The fixed budget covers the most one account can have waiting: a
    ///      full payout queue over as many assets, and every gather, exit
    ///      change and renewal raise its bounds allow, all read cold.
    function testTheLockBudgetCoversAFullAccount() public {
        _addFiller();
        _enable();
        for (uint256 i; i < LibProtectedAccount.MAX_OPEN_ROWS; ++i) {
            ERC20Mock t = new ERC20Mock("T", "T", 18);
            t.mint(user, 1 ether);
            vm.prank(user);
            t.approve(address(diamond), type(uint256).max);
            LibTestSettingsVersion.deposit(address(diamond), user, K20, address(t), 0, 1 ether);
            vm.prank(user);
            _depo().withdrawFromVault(user, K20, address(t), 0, 1 ether, user, 1 ether);
        }
        WaitingChangesFiller(address(diamond)).fillWaitingChanges(user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        uint256 snap = vm.snapshotState();
        bytes memory refusal = "";
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user), refusal
        );
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        vm.clearMockedCalls();
        vm.cool(address(diamond));
        vm.cool(address(v));
        vm.cool(address(_core()));
        _prot().applyProtection(user);
        uint256 worst = vm.lastCallGas().gasTotalUsed;
        emit log_named_uint("the platform's side, everything waiting", worst);
        assertLt(worst * 5, LOCK_BUDGET * 4, "at least a fifth of the budget to spare");
        vm.revertToState(snap);
        // And it lands with the lock at the budget itself.
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        (uint256 gathers, uint256 exits) = WaitingChangesFiller(address(diamond)).waitingChanges(user);
        assertEq(gathers + exits, 0, "all of it cancelled with the lock");
    }

    /// @dev `VaultProtectionBase.LOCK_APPLY_GAS`.
    uint256 internal constant LOCK_BUDGET = 4_000_000;

    function _addFiller() internal {
        bytes4[] memory sels = new bytes4[](2);
        sels[0] = WaitingChangesFiller.fillWaitingChanges.selector;
        sels[1] = WaitingChangesFiller.waitingChanges.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = IDiamondCut.FacetCut({
            facetAddress: address(new WaitingChangesFiller()),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sels
        });
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// @dev Owner security review of #3489 — an unlock never lands without
    ///      its platform side either.
    function testAnUnlockIsRefusedWhenItsPlatformSideIsRefused() public {
        _enable();
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.requestUnlock, (P.direct(user))));
        vm.warp(vm.getBlockTimestamp() + DELAY);
        bytes memory refusal = abi.encodeWithSignature("ReentrancyGuardReentrantCall()");
        vm.mockCallRevert(
            address(diamond), abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user), refusal
        );
        vm.expectRevert(refusal);
        P.applySettings(address(diamond), user);
        vm.clearMockedCalls();
        (, bool locked,,,,,) = v.protectionState();
        assertTrue(locked, "still locked");
        P.applySettings(address(diamond), user);
        (, locked,,,,,) = v.protectionState();
        assertFalse(locked, "unlocked with its platform side");
        vm.expectRevert(LibProtectedAccount.ChangeNotRequested.selector);
        _prot().applyProtection(user);
    }

    /// @dev The one answer the application may give without reverting the
    ///      vault's change: nothing to apply (the platform already matches).
    function testNothingToApplyDoesNotBlockTheVaultsChange() public {
        _enable();
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.mockCallRevert(
            address(diamond),
            abi.encodeWithSelector(ProtectedAccountFacet.applyProtection.selector, user),
            abi.encodeWithSelector(LibProtectedAccount.ChangeNotRequested.selector)
        );
        vm.prank(user);
        v.protect(abi.encodeCall(VaultProtection.lock, (P.direct(user))));
        (, bool locked,,,,,) = v.protectionState();
        assertTrue(locked, "the lock landed");
    }

    /// @dev Codex #3489 r7 — neither of the account's own wallets may become
    ///      its signer: after a replacement the original wallet cannot be
    ///      nominated, and a nomination made before it became an account
    ///      wallet cannot be finalized.
    function testTheAccountsOwnWalletsCannotBecomeSigners() public {
        _enable();
        // #3246 part 2 — a replacement drops a recovery address still
        // waiting; let it come into force first so a signer can be added.
        vm.warp(vm.getBlockTimestamp() + 4 days);
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1); // past the cool-down
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NomineeIsAccountWallet.selector, user));
        v.protect(abi.encodeCall(VaultProtection.signerChange, (uint8(1), user, P.direct(nominee))));
        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NomineeIsAccountWallet.selector, nominee));
        v.protect(abi.encodeCall(VaultProtection.signerChange, (uint8(1), nominee, P.direct(nominee))));
        // An ordinary signer can still be added.
        P.addSigner(address(diamond), user, nominee, s1, DELAY);
        assertTrue(VaultProtectionReads(address(v)).signerEntry(s1).active);
    }

    /// @dev Codex #3489 r6 — a replaced account pays only its manager: the
    ///      new wallet cannot add a payout destination, not even the original
    ///      wallet, and the readers admit no destination but the manager.
    function testAReplacedAccountTakesNoPayoutDestination() public {
        _enable();
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1); // past the cool-down
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(nominee);
        vm.expectRevert(VaultProtectionBase.RetiredAccount.selector);
        v.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (user, P.direct(nominee))));
        vm.prank(nominee);
        vm.expectRevert(VaultProtectionBase.RetiredAccount.selector);
        v.protect(abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(nominee))));
    }

    /// @dev Codex #3489 r6 — a signer may withdraw its own nomination but
    ///      never cancel its own removal; the owner or another signer may.
    function testASignerCannotCancelItsOwnRemoval() public {
        _enable();
        _addSigner(s1);
        _addSigner(s2);
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(s1);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.CannotCancelOwnRemoval.selector, s1));
        v.protect(abi.encodeCall(VaultProtection.signerChange, (uint8(4), s1, P.direct(s1))));
        assertGt(VaultProtectionReads(address(v)).signerEntry(s1).removeAt, 0, "still being removed");
        P.call(address(diamond), user, s2, abi.encodeCall(VaultProtection.signerChange, (uint8(4), s1, P.direct(s2))));
        assertEq(VaultProtectionReads(address(v)).signerEntry(s1).removeAt, 0, "another signer may cancel it");
        // A nominee still withdraws its own pending nomination.
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s3, P.direct(user))));
        P.call(address(diamond), user, s3, abi.encodeCall(VaultProtection.signerChange, (uint8(4), s3, P.direct(s3))));
        assertEq(VaultProtectionReads(address(v)).signerEntry(s3).addAt, 0, "nomination withdrawn");
    }

    /// @dev Codex #3489 r4 — a replacement may not name the account's own
    ///      wallet: the creation owner (which would undo the retirement) or
    ///      the wallet holding it now.
    function testAReplacementBackToTheAccountsOwnWalletIsRefused() public {
        _enable();
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NomineeIsAccountWallet.selector, user));
        v.protect(abi.encodeCall(VaultReplacement.replacement, (uint8(1), user, P.direct(nominee))));
        vm.prank(nominee);
        vm.expectRevert(abi.encodeWithSelector(VaultProtectionBase.NomineeIsAccountWallet.selector, nominee));
        v.protect(abi.encodeCall(VaultReplacement.replacement, (uint8(1), nominee, P.direct(nominee))));
    }

    /// @dev Codex #3489 r4/r5 — after A→B→C the account stays retired,
    ///      protected and routed through its vault; a switch-off is refused.
    function testRetirementIsPermanentAcrossReplacementsAndASwitchOff() public {
        _deposit20(10 ether);
        _enable();
        address third = makeAddr("third");
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1);
        P.propose(address(diamond), user, nominee, third);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1);
        _expectProtectRevert(
            third,
            abi.encodeCall(VaultProtection.requestDisable, (P.direct(third))),
            abi.encodeWithSelector(VaultProtectionBase.RetiredAccount.selector)
        );
        (bool on,,,, bool retired) = P.vaultOf(address(diamond), user).protectionCore();
        assertTrue(on, "a retired account cannot be switched off");
        assertTrue(retired, "still retired");
        assertTrue(_prot().isProtectionOn(user), "still governed");
        assertEq(_prot().protectionManagerOf(user), third, "managed by the latest wallet");
        vm.prank(user);
        vm.expectRevert();
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        vm.prank(third);
        uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, third, 1 ether);
        assertEq(token.balanceOf(third), 0, "queued through the vault");
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(third), 1 ether, "paid to the latest wallet");
    }

    /// @dev Codex #3489 r3 — a row the release would cancel (its destination
    ///      removed) is not reported as waiting on a co-signature, so a
    ///      keeper's release settles it.
    function testARowTheReleaseWouldCancelNeedsNoCosign() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        P.allow(address(diamond), user, user, friend, DELAY);
        uint256 id = _queue(1 ether, friend);
        assertTrue(_pay().payoutNeedsCosign(id), "fixture: unverified destination");
        P.removeAllowed(address(diamond), user, user, friend);
        assertFalse(_pay().payoutNeedsCosign(id), "the release cancels it first");
        _pay().releasePayout(id);
        assertEq(_pay().getPendingPayout(id).state, 3, "cancelled by the release");
    }

    /// @dev Codex #3489 r3 — a removal voided by a lock or a replacement
    ///      reads as not pending, and a fresh one can be requested.
    function testAVoidedSignerRemovalReadsAsNotPending() public {
        _enable();
        _addSigner(s1);
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        assertGt(VaultProtectionReads(address(v)).signerEntry(s1).removeAt, 0, "fixture: removal pending");
        P.lock(address(diamond), user, user);
        assertEq(VaultProtectionReads(address(v)).signerEntry(s1).removeAt, 0, "a lock voids it");
        assertTrue(VaultProtectionReads(address(v)).signerEntry(s1).active, "still a signer");
    }

    function testAVoidedSignerRemovalCanBeAskedAgainAfterAReplacement() public {
        _enable();
        _addSigner(s1);
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        VaipakamVaultImplementation v = P.vaultOf(address(diamond), user);
        assertEq(VaultProtectionReads(address(v)).signerEntry(s1).removeAt, 0, "the replacement voids it");
        vm.warp(vm.getBlockTimestamp() + DELAY + 1); // past the new owner's cool-down
        P.call(address(diamond), user, nominee, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(nominee))));
        assertGt(VaultProtectionReads(address(v)).signerEntry(s1).removeAt, 0, "asked again");
    }

    /// @dev Codex #3489 r3 — a replacement's routing is permanent: after the
    ///      new wallet switches protected mode off, the retired wallet's
    ///      payouts still go through the vault to the new wallet.
    /// @dev Codex #3489 r5 — a replaced account's protection cannot be
    ///      switched off, so its payouts keep both the vault routing and the
    ///      delay: a withdrawal queues and pays the new wallet only after it.
    function testARetiredAccountCannotBeSwitchedOff_andKeepsItsDelay() public {
        _deposit20(10 ether);
        _enable();
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        vm.warp(vm.getBlockTimestamp() + DELAY + 1);
        _expectProtectRevert(
            nominee,
            abi.encodeCall(VaultProtection.requestDisable, (P.direct(nominee))),
            abi.encodeWithSelector(VaultProtectionBase.RetiredAccount.selector)
        );
        uint256 before = token.balanceOf(user);
        vm.prank(nominee);
        uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, nominee, 1 ether);
        assertEq(token.balanceOf(nominee), 0, "queued, not paid at once");
        vm.expectRevert();
        _pay().releasePayout(id); // not before the delay
        assertEq(token.balanceOf(user), before, "the retired wallet got nothing");
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(nominee), 1 ether, "paid to the new wallet");
    }

    /// @dev Codex #3489 r5 — a manager with protected mode on in its OWN
    ///      account is paid a retired account's payout into its own vault,
    ///      so its own delay and lock still hold that money.
    function testAProtectedManagerIsPaidIntoItsOwnVault() public {
        _deposit20(10 ether);
        _enable();
        P.enable(address(diamond), nominee, DELAY);
        P.propose(address(diamond), user, user, nominee);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        P.completeReplacement(address(diamond), user);
        address managerVault = address(P.vaultOf(address(diamond), nominee));
        uint256 before = token.balanceOf(managerVault);
        vm.prank(nominee);
        uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 2 ether, nominee, 2 ether);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(managerVault) - before, 2 ether, "landed in the manager's own vault");
        assertEq(token.balanceOf(nominee), 0, "not in the manager's wallet");
    }

    /// @dev An allowlisted destination that has protected mode on is paid
    ///      into its own vault, which the paying vault accepts.
    function testAllowlistedProtectedDestinationIsPaidIntoItsVault() public {
        _deposit20(10 ether);
        _enable();
        P.enable(address(diamond), friend, DELAY);
        P.allow(address(diamond), user, user, friend, DELAY);
        P.verify(address(diamond), user, friend);
        address friendVault = address(P.vaultOf(address(diamond), friend));
        uint256 before = token.balanceOf(friendVault);
        uint256 id = _queue(2 ether, friend);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _pay().releasePayout(id);
        assertEq(token.balanceOf(friendVault) - before, 2 ether, "landed in the destination's vault");
        assertEq(token.balanceOf(friend), 0, "not in its wallet");
    }

    // ─── VLT-032: a withdrawal of the account by each other kind of caller ─

    /// @dev `who` asks a withdrawal of `user`'s account to its own wallet:
    ///      refused as not the account's manager, and nothing moves.
    function _refusedWithdrawalBy(address who) internal {
        address v = _vault(user);
        uint256 before = token.balanceOf(v);
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.NotAccountManager.selector, user, who));
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, who, 1 ether);
        assertEq(token.balanceOf(v), before, "nothing moved");
    }

    /// #4380 — with the queue at its most, the owner's next payout is refused
    /// with the most, nothing moves and nothing is queued; it queues again
    /// once a row is released, and again once a row is cancelled.
    /// @custom:spec VLT-530 functional queued-payout.not-asked.ask-a-payout.owner
    function testVlt530_aFullQueueRefusesWithItsMost() public {
        _deposit20(100 ether);
        _enable();
        uint256 most = 16;
        uint256[] memory ids = new uint256[](most);
        for (uint256 i; i < most; ++i) {
            vm.prank(user);
            ids[i] = _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        }
        address v = _vault(user);
        uint256 held = token.balanceOf(v);
        uint256 holding = _depo().getDepositoryHolding(user, address(token), 0);
        bytes memory full = abi.encodeWithSelector(LibProtectedAccount.TooManyPendingRows.selector, most);
        vm.prank(user);
        vm.expectRevert(full);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        assertEq(token.balanceOf(v), held, "nothing moved");
        assertEq(_depo().getDepositoryHolding(user, address(token), 0), holding, "nothing debited or queued");

        // One released: the same payout queues, and the queue is full again.
        vm.warp(vm.getBlockTimestamp() + DELAY);
        _pay().releasePayout(ids[0]);
        vm.prank(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
        vm.prank(user);
        vm.expectRevert(full);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);

        // One cancelled: the same payout queues.
        vm.prank(user);
        _pay().cancelPayout(ids[1]);
        vm.prank(user);
        _depo().withdrawFromVault(user, K20, address(token), 0, 1 ether, user, 1 ether);
    }

    /// @notice A signer in force may not withdraw the account.
    /// @custom:spec VLT-032 functional signer
    function testVlt032_aSignerCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        _refusedWithdrawalBy(s1);
    }

    /// @notice A wallet whose addition as a signer waits may not withdraw.
    /// @custom:spec VLT-032 functional nominee
    function testVlt032_aNomineeCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(1), s1, P.direct(user))));
        P.call(address(diamond), user, s1, abi.encodeCall(VaultProtection.signerChange, (uint8(2), s1, P.direct(s1))));
        _refusedWithdrawalBy(s1);
    }

    /// @notice A destination in force may be paid, but may not withdraw.
    /// @custom:spec VLT-032 functional destination
    function testVlt032_aDestinationCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        P.allow(address(diamond), user, user, friend, DELAY);
        _refusedWithdrawalBy(friend);
    }

    /// @notice A destination still waiting its delay may not withdraw.
    /// @custom:spec VLT-032 functional waiting-destination
    function testVlt032_aWaitingDestinationCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        P.call(address(diamond), user, user, abi.encodeCall(VaultOwnLimits.addAllowlisted, (friend, P.direct(user))));
        _refusedWithdrawalBy(friend);
    }

    /// @notice A destination that was removed may not withdraw.
    /// @custom:spec VLT-032 functional former-destination
    function testVlt032_aFormerDestinationCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        P.allow(address(diamond), user, user, friend, DELAY);
        P.removeAllowed(address(diamond), user, user, friend);
        _refusedWithdrawalBy(friend);
    }

    /// @notice The recovery address in force may not withdraw the account.
    /// @custom:spec VLT-032 functional recovery-address
    function testVlt032_theRecoveryAddressCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1); // waits for the recovery address to come into force
        (address inForce,,,,) = _v().protectionRecovery();
        assertEq(inForce, P.recoveryOf(user), "in force");
        _refusedWithdrawalBy(inForce);
    }

    /// @notice A recovery address still waiting to come into force may not withdraw.
    /// @custom:spec VLT-032 functional waiting-recovery-address
    function testVlt032_aWaitingRecoveryAddressCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        (address inForce, address pending,,,) = _v().protectionRecovery();
        assertEq(inForce, address(0), "not yet in force");
        assertEq(pending, P.recoveryOf(user), "waiting");
        _refusedWithdrawalBy(pending);
    }

    /// @notice A recovery address replaced by a later one may not withdraw.
    /// @custom:spec VLT-032 functional former-recovery-address
    function testVlt032_aFormerRecoveryAddressCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        address first = P.recoveryOf(user);
        uint256 nextKey = 0xBEEF02;
        P.requestRecovery(address(diamond), user, user, nextKey);
        vm.warp(block.timestamp + 30 days);
        (address inForce,,,,) = _v().protectionRecovery();
        assertEq(inForce, vm.addr(nextKey), "the later address is in force");
        _refusedWithdrawalBy(first);
    }

    /// @notice A keeper approved only for locking may lock, but not withdraw.
    /// @custom:spec VLT-032 functional lock-keeper
    function testVlt032_aLockKeeperCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        vm.startPrank(user);
        ProfileFacet(address(diamond)).setKeeperAccess(true);
        ProfileFacet(address(diamond)).approveKeeper(keeper, LibVaipakam.KEEPER_ACTION_LOCK_VAULT);
        vm.stopPrank();
        _refusedWithdrawalBy(keeper);
    }

    /// @notice The wallet proposed to replace the owner, before the replacement
    ///         completes, may not withdraw.
    /// @custom:spec VLT-032 functional waiting-owner
    function testVlt032_aWaitingOwnerCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        _threeSigners();
        P.propose(address(diamond), user, s1, nominee);
        P.approve(address(diamond), user, s2, nominee);
        _refusedWithdrawalBy(nominee);
    }

    /// @notice A signer whose removal has applied may not withdraw.
    /// @custom:spec VLT-032 functional former-signer
    function testVlt032_aFormerSignerCannotWithdraw() public {
        _deposit20(10 ether);
        _enable();
        _addSigner(s1);
        P.call(address(diamond), user, user, abi.encodeCall(VaultProtection.signerChange, (uint8(3), s1, P.direct(user))));
        vm.warp(block.timestamp + DELAY);
        P.applySigner(address(diamond), user, s1);
        _refusedWithdrawalBy(s1);
    }

    // ─── Every withdrawal uses the same screen ────────────────────────────

    /// @dev The list cases seed a recovery's declared source directly.
    function _cutListCases() internal {
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = TestMutatorFacet.setVaultBannedSourceRaw.selector;
        IDiamondCut.FacetCut[] memory cuts = new IDiamondCut.FacetCut[](1);
        cuts[0] = _cut(type(TestMutatorFacet).name, sel);
        IDiamondCut(address(diamond)).diamondCut(cuts, address(0), "");
    }

    /// @dev Protected mode on, with `friend` on the account's allowlist.
    function _enableWithFriend() internal {
        _deposit20(10 ether);
        _enable();
        P.allow(address(diamond), user, user, friend, DELAY);
        _cutListCases();
    }

    /// @notice An address on the account's list is paid only under the
    ///         withdrawal limit's permission; with none, nothing leaves.
    function test_aListedAddressIsNotPaidWithoutThePermission() public {
        _enableWithFriend();
        VaultOutflowTypes.Outflow memory o;
        o.kind = VaultOutflowTypes.AssetKind.ERC20;
        o.asset = address(token);
        o.amount = 3 ether;
        o.to = friend;
        o.class_ = VaultOutflowTypes.OutflowClass.OwnerAllowlisted;
        o.reason = OutflowReason.PAYOUT_RELEASE;
        LibTestGuard.hold(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                LibWalletPayAuth.WalletPaymentWithoutLimit.selector, user, address(token), uint256(0), 3 ether
            )
        );
        vm.prank(address(diamond));
        VaultOutflowFacet(address(diamond)).vaultOutflow(user, o);
        LibTestGuard.release(address(diamond));
    }

    /// @notice A payout to another trusted wallet is screened on its owner too:
    ///         one confirmed listed cannot ask for it while the list cannot be
    ///         read, any other can.
    /// @custom:spec PLT-065 functional
    function test_requestToATrustedWallet_confirmedOwnerRemembered() public {
        _enableWithFriend();
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            bool barred = LibTestListCase.put(address(diamond), user, LibTestListCase.Case(c));
            if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
            vm.prank(user);
            uint256 id = _depo().withdrawFromVault(user, K20, address(token), 0, 3 ether, friend, 3 ether);
            assertEq(id != 0, !barred, "queued only when not barred");
            vm.revertToState(snap);
        }
    }

    /// @notice A payout queued before the outage is not released for an owner
    ///         confirmed listed: its row stays queued and the vault keeps the
    ///         money. For any other owner it is paid.
    /// @custom:spec PLT-065 functional
    function test_releaseOfAQueuedPayout_confirmedOwnerRemembered() public {
        _enableWithFriend();
        address[2] memory to = [friend, user];
        address vault = _vault(user);
        for (uint256 i; i < to.length; ++i) {
            for (uint8 c; c < LibTestListCase.COUNT; ++c) {
                uint256 snap = vm.snapshotState();
                uint256 id = _queue(3 ether, to[i]);
                vm.warp(vm.getBlockTimestamp() + DELAY);
                uint256 paidBefore = token.balanceOf(to[i]);
                uint256 heldBefore = token.balanceOf(vault);
                bool barred = LibTestListCase.put(address(diamond), user, LibTestListCase.Case(c));
                if (barred) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
                _pay().releasePayout(id);
                uint256 paid = barred ? 0 : 3 ether;
                assertEq(token.balanceOf(to[i]) - paidBefore, paid, "what arrived");
                assertEq(heldBefore - token.balanceOf(vault), paid, "what left the vault");
                assertEq(
                    _pay().getPendingPayout(id).state == LibProtectedAccount.ROW_QUEUED, barred, "the row stays queued"
                );
                vm.revertToState(snap);
            }
        }
    }

    /// @notice The escape's ordinary Withdraw, with a recovery address in
    ///         force: the owner is read on its own listing, as every escape
    ///         reads it, so its own confirmation refuses and a declared
    ///         source's does not (the recovery address is the one paid).
    /// @custom:spec PLT-065 functional
    /// @custom:spec VLT-091 functional
    function test_withdrawDuringEscapeToRecovery_readsTheOwnersOwnListing() public {
        _deposit20(10 ether);
        address recovery = P.recoveryOf(user);
        P.requestRecovery(address(diamond), user, user, P.recoveryKey(user));
        vm.warp(vm.getBlockTimestamp() + 2 * DELAY);
        _enable();
        _cutListCases();
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + LibPausable.ESCAPE_GRACE_DEFAULT);
        for (uint8 c; c < LibTestListCase.COUNT; ++c) {
            uint256 snap = vm.snapshotState();
            uint256 before = token.balanceOf(recovery);
            LibTestListCase.put(address(diamond), user, LibTestListCase.Case(c));
            bool refused = LibTestListCase.Case(c) == LibTestListCase.Case.ConfirmedListed;
            if (refused) vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, user));
            vm.prank(user);
            _depo().withdrawFromVault(user, K20, address(token), 0, 3 ether, recovery, 3 ether);
            assertEq(token.balanceOf(recovery) - before, refused ? 0 : 3 ether, "the recovery address");
            vm.revertToState(snap);
        }
    }
}

/// @dev Exposes `LibDepositoryLedger` on its own storage for the unit test.
contract DepositoryLedgerHarness {
    function credit(address u, address a, uint256 id, uint256 n) external {
        LibDepositoryLedger.credit(u, a, id, n);
    }

    function debit(address u, address a, uint256 id, uint256 n) external {
        LibDepositoryLedger.debit(u, a, id, n);
    }

    function holding(address u, address a, uint256 id) external view returns (uint256) {
        return LibDepositoryLedger.holding(u, a, id);
    }

    function withdrawable(address u, address a, uint256 id, uint256 free) external view returns (uint256) {
        return LibDepositoryLedger.withdrawable(u, a, id, free);
    }
}

/// @dev Burns every unit of gas it is given.
contract GasBurner {
    fallback() external {
        assembly ("memory-safe") {
            invalid()
        }
    }
}
