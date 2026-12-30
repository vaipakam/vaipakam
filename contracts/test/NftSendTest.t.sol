// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDepositoryLedger} from "../src/libraries/LibDepositoryLedger.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {VaultNftArrival} from "../src/vault/VaultNftArrival.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {OfferPostCommit} from "../script/lib/OfferPostCommit.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockRentableNFT721} from "./mocks/MockRentableNFT721.sol";
import {ERC1155Mock} from "./mocks/ERC1155Mock.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {LibTestNftSend} from "./helpers/LibTestNftSend.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {LibTestOfferPost, TestOfferPoster} from "./helpers/TestOfferPoster.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";

/// @dev Tells the vault of an ERC-721 it never moved.
contract LyingNft721 {
    address public owner;

    constructor() {
        owner = msg.sender;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x80ac58cd || id == 0x01ffc9a7;
    }

    function ownerOf(uint256) external view returns (address) {
        return owner;
    }

    function report(address from, address vault, uint256 id) external {
        IERC721Receiver(vault).onERC721Received(from, from, id, "");
    }
}

/// @dev Moves four units and tells the vault of ten.
contract LyingNft1155 is ERC1155Mock {
    function report(address from, address vault, uint256 id) external {
        this.forceMint(vault, id, 4);
        IERC1155Receiver(vault).onERC1155Received(from, from, id, 10, "");
    }
}

/**
 * @title  NftSendTest
 * @notice An NFT enters a vault from a wallet in one way: its owner sends it.
 *         The send is booked on every ledger or refused whole, and it may name
 *         one commitment, which it authorizes once.
 */
contract NftSendTest is SetupTest {
    uint256 internal constant ID = 42;
    uint32 internal constant DELAY = 2 days;

    LibVaipakam.AssetType internal constant E721 = LibVaipakam.AssetType.ERC721;
    LibVaipakam.AssetType internal constant E1155 = LibVaipakam.AssetType.ERC1155;

    address internal acct;
    uint256 internal acctPk;
    address internal stranger = makeAddr("stranger");
    address internal vault;
    VaultCommitments internal vc;
    MockRentableNFT721 internal nft;
    ERC1155Mock internal multi;

    function setUp() public {
        setupHelper();
        (acct, acctPk) = makeAddrAndKey("nftOwner");
        vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(acct);
        vc = VaultCommitments(vault);
        vm.prank(acct);
        ProfileFacet(address(diamond)).setUserCountry("US");
        nft = new MockRentableNFT721();
        multi = new ERC1155Mock();
        nft.mint(acct, ID);
        multi.mint(acct, 7, 10);
        multi.mint(acct, 8, 4);
        mockOracleLiquidity(address(nft), LibVaipakam.LiquidityStatus.Illiquid);
        mockOracleLiquidity(address(multi), LibVaipakam.LiquidityStatus.Illiquid);
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _depo() internal view returns (VaultDepositoryFacet) {
        return VaultDepositoryFacet(address(diamond));
    }

    function _tracked(address asset, uint256 id) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(acct, asset, id);
    }

    /// @dev On every ledger: the vault's record, and the owner's to withdraw.
    function _booked(address asset, uint256 id, uint256 amount) internal view {
        assertEq(_tracked(asset, id), amount, "the vault's record");
        assertEq(_depo().getDepositoryHolding(acct, asset, id), amount, "the owner's to withdraw");
    }

    function _send(bytes memory data) internal {
        LibTestNftSend.sendWith(address(diamond), acct, E721, address(nft), ID, 1, data);
    }

    function _name(bytes32 h) internal {
        _send(abi.encode(h));
    }

    /// @dev The owner's two sends are refused with `err` and nothing moves.
    function _refused(bytes memory err) internal {
        vm.prank(acct);
        vm.expectRevert(err);
        nft.safeTransferFrom(acct, vault, ID);
        vm.prank(acct);
        vm.expectRevert(err);
        multi.safeTransferFrom(acct, vault, 7, 3, "");
        assertEq(nft.ownerOf(ID), acct, "the ERC-721 stays in the wallet");
        assertEq(multi.balanceOf(acct, 7), 10, "the ERC-1155s stay in the wallet");
        _booked(address(nft), ID, 0);
        _booked(address(multi), 7, 0);
    }

    function _base() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 1000 ether;
        p.interestRateBps = 500;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 1800 ether;
        p.durationDays = 30;
        p.assetType = LibVaipakam.AssetType.ERC20;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.collateralAssetType = LibVaipakam.AssetType.ERC20;
        p.fillMode = LibVaipakam.FillMode.Aon;
        p.maxLiqDiscountBps = 10_000;
    }

    /// @dev A rental offer of `nft` #`ID`.
    function _rental() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p = _base();
        p.lendingAsset = address(nft);
        p.amount = 10;
        p.interestRateBps = 0;
        p.collateralAsset = address(0);
        p.collateralAmount = 0;
        p.assetType = E721;
        p.tokenId = ID;
        return _single(p);
    }

    /// @dev A borrow request pledging `nft` #`ID`.
    function _pledge() internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p = _base();
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.collateralAsset = address(nft);
        p.collateralAssetType = E721;
        p.collateralTokenId = ID;
        p.collateralAmount = 0;
        return _single(p);
    }

    function _single(LibVaipakam.CreateOfferParams memory p)
        internal
        pure
        returns (LibVaipakam.CreateOfferParams memory)
    {
        p.amountMax = p.amount;
        p.interestRateBpsMax = p.interestRateBps;
        p.collateralAmountMax = p.collateralAmount;
        return p;
    }

    /// @dev The commitment a post of `p` is, under nonce `n`.
    function _hash(LibVaipakam.CreateOfferParams memory p, uint256 n, uint256 deadline)
        internal
        view
        returns (bytes32)
    {
        return OfferPostCommit.commitment(address(diamond), p, false, n, deadline);
    }

    function _post(LibVaipakam.CreateOfferParams memory p, uint256 n, uint256 deadline) internal returns (uint256) {
        vm.prank(acct);
        return OfferCreateFacet(address(diamond)).createOffer(
            p, type(uint64).max, T.VaultProof({proof: T.PROOF_SEND, nonce: n, deadline: deadline, sig: ""})
        );
    }

    /// @dev `acct`'s signature of commitment `h` for its own vault.
    function _sign(bytes32 h) internal view returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                vault
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(acctPk, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        return abi.encodePacked(r, s, v);
    }

    function _notProven(bytes32 h) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_SEND);
    }

    // ─── What arrives is booked ─────────────────────────────────────────

    function test_aSingleErc721_isBooked_andComesOut() public {
        vm.expectEmit(true, true, false, true, address(diamond));
        emit VaultDepositoryFacet.VaultDeposited(acct, address(nft), uint8(E721), ID, 1);
        vm.prank(acct);
        nft.safeTransferFrom(acct, vault, ID);
        assertEq(nft.ownerOf(ID), vault);
        _booked(address(nft), ID, 1);
        vm.prank(acct);
        _depo().withdrawFromVault(acct, uint8(E721), address(nft), ID, 1, acct, 1);
        assertEq(nft.ownerOf(ID), acct);
        _booked(address(nft), ID, 0);
    }

    function test_erc1155_singlesAndABatch_areBooked_andComeOut() public {
        vm.startPrank(acct);
        multi.safeTransferFrom(acct, vault, 7, 3, "");
        _booked(address(multi), 7, 3);
        multi.safeTransferFrom(acct, vault, 7, 2, "");
        _booked(address(multi), 7, 5);
        // The same id twice in one batch is booked as what arrived in all.
        (uint256[] memory ids, uint256[] memory vals) = (new uint256[](3), new uint256[](3));
        (ids[0], vals[0], ids[1], vals[1], ids[2], vals[2]) = (7, 1, 8, 4, 7, 2);
        multi.safeBatchTransferFrom(acct, vault, ids, vals, "");
        _booked(address(multi), 7, 8);
        _booked(address(multi), 8, 4);
        _depo().withdrawFromVault(acct, uint8(E1155), address(multi), 7, 8, acct, 8);
        _depo().withdrawFromVault(acct, uint8(E1155), address(multi), 8, 4, acct, 4);
        vm.stopPrank();
        assertEq(multi.balanceOf(acct, 7), 10);
        assertEq(multi.balanceOf(acct, 8), 4);
    }

    /// @dev A send naming nothing only raises the free balance: the post that
    ///      follows needs its own proof.
    function test_anUnnamedSend_authorizesNothing() public {
        _send("");
        uint256 deadline = block.timestamp + 1 days;
        LibVaipakam.CreateOfferParams memory p = _rental();
        bytes32 h = _hash(p, 1, deadline);
        vm.prank(acct);
        vm.expectRevert(_notProven(h));
        OfferCreateFacet(address(diamond)).createOffer(
            p, type(uint64).max, T.VaultProof({proof: T.PROOF_SEND, nonce: 1, deadline: deadline, sig: ""})
        );
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(acct);
        poster.createOffer(address(diamond), p, type(uint64).max);
        assertEq(_depo().getDepositoryHolding(acct, address(nft), ID), 0, "set aside for the offer");
        assertEq(_tracked(address(nft), ID), 1);
    }

    /// @dev A transfer that asks no receiver is booked nowhere.
    function test_aPlainTransfer_isUntracked() public {
        vm.prank(acct);
        nft.transferFrom(acct, vault, ID);
        assertEq(nft.ownerOf(ID), vault);
        _booked(address(nft), ID, 0);
    }

    // ─── What a send is refused for ─────────────────────────────────────

    function test_aFlaggedOwner_andAnUnreadableList_refuse() public {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(acct, true);
        _refused(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, acct));
        list.setFlagged(acct, false);
        list.setRevertOnRead(true);
        vm.prank(acct);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        nft.safeTransferFrom(acct, vault, ID);
        assertEq(nft.ownerOf(ID), acct);
        list.setRevertOnRead(false);
        _send("");
        _booked(address(nft), ID, 1);
    }

    function test_aPause_refuses() public {
        AdminFacet(address(diamond)).pause();
        _refused(abi.encodeWithSelector(LibPausable.EnforcedPause.selector));
    }

    /// @dev Only the token's holder brings it in: neither a wallet it
    ///      approved nor the Diamond with an approval, nor a mint.
    function test_onlyTheHoldersOwnSend_bringsItIn() public {
        bytes4 err = VaultNftArrival.UnauthorizedNFTSender.selector;
        address[2] memory approved = [stranger, address(diamond)];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(acct);
            nft.setApprovalForAll(approved[i], true);
            multi.setApprovalForAll(approved[i], true);
            vm.stopPrank();
            vm.startPrank(approved[i]);
            vm.expectRevert(err);
            nft.safeTransferFrom(acct, vault, ID);
            vm.expectRevert(err);
            multi.safeTransferFrom(acct, vault, 7, 1, "");
            vm.stopPrank();
        }
        // Another wallet's own NFT is not taken either.
        nft.mint(stranger, 99);
        vm.prank(stranger);
        vm.expectRevert(err);
        nft.safeTransferFrom(stranger, vault, 99);
        // Minted straight into the vault.
        vm.expectRevert(err);
        multi.mint(vault, 7, 1);
        _booked(address(nft), ID, 0);
        _booked(address(multi), 7, 0);
    }

    function test_theBookingEntry_takesOnlyAGenuineVault() public {
        (uint256[] memory ids, uint256[] memory one) = (new uint256[](1), new uint256[](1));
        (ids[0], one[0]) = (ID, 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(VaultDepositoryFacet.NotGenuineVault.selector, stranger));
        _depo().creditNftArrival(uint8(E721), address(nft), ids, one, 0);
        // The deposit entry takes no NFT, approved or not.
        vm.startPrank(acct);
        nft.setApprovalForAll(address(diamond), true);
        vm.expectRevert(abi.encodeWithSelector(VaultDepositoryFacet.NftIsSentToVault.selector, address(nft), ID));
        _depo().depositToVault(uint8(E721), address(nft), ID, 1);
        vm.expectRevert(abi.encodeWithSelector(VaultDepositoryFacet.NftIsSentToVault.selector, address(multi), 7));
        _depo().depositToVault(uint8(E1155), address(multi), 7, 1);
        vm.stopPrank();
    }

    /// @dev The record rises by what the token contract shows arrived, never
    ///      by what it says in the receive call.
    function test_aTokenThatMisreports_isRefused() public {
        LyingNft721 liar = new LyingNft721();
        vm.expectRevert(
            abi.encodeWithSelector(VaultNftArrival.NftArrivalShort.selector, address(liar), 5, 1, 0)
        );
        liar.report(acct, vault, 5);
        LyingNft1155 liar2 = new LyingNft1155();
        vm.expectRevert(
            abi.encodeWithSelector(VaultNftArrival.NftArrivalShort.selector, address(liar2), 5, 10, 4)
        );
        liar2.report(acct, vault, 5);
        _booked(address(liar2), 5, 0);
    }

    function test_dataThatNamesNoOneCommitment_isRefused() public {
        vm.startPrank(acct);
        vm.expectRevert(abi.encodeWithSelector(VaultNftArrival.NftSendDataUnknown.selector, 3));
        nft.safeTransferFrom(acct, vault, ID, "abc");
        (uint256[] memory ids, uint256[] memory vals) = (new uint256[](2), new uint256[](2));
        (ids[0], vals[0], ids[1], vals[1]) = (7, 1, 8, 1);
        vm.expectRevert(abi.encodeWithSelector(VaultNftArrival.NftSendDataUnknown.selector, 32));
        multi.safeBatchTransferFrom(acct, vault, ids, vals, abi.encode(keccak256("two")));
        vm.stopPrank();
    }

    // ─── A named send authorizes once ───────────────────────────────────

    function test_aNamedSend_postsOnBothSides_once() public {
        LibVaipakam.CreateOfferParams[2] memory ps = [_rental(), _pledge()];
        for (uint256 i; i < 2; ++i) {
            uint256 deadline = vm.getBlockTimestamp() + 1 days;
            bytes32 h = _hash(ps[i], i + 1, deadline);
            vm.expectEmit(true, true, true, true, vault);
            emit VaultNftArrival.CommitmentNamedBySend(h, address(nft), ID, 1);
            vm.prank(acct);
            nft.safeTransferFrom(acct, vault, ID, abi.encode(h));
            (uint256 id, uint256 amount, bool counts) = VaultNftArrival(address(vault)).nftSendOf(h, address(nft));
            assertEq(id, ID);
            assertEq(amount, 1);
            assertTrue(counts);
            vm.expectEmit(true, false, false, true, vault);
            emit VaultCommitments.CommitmentUsed(h, T.KIND_OFFER_POST, T.PROOF_SEND);
            uint256 offerId = _post(ps[i], i + 1, deadline);
            (,, counts) = VaultNftArrival(address(vault)).nftSendOf(h, address(nft));
            assertFalse(counts, "used");
            assertEq(_depo().getDepositoryHolding(acct, address(nft), ID), 0, "set aside for the offer");

            vm.warp(vm.getBlockTimestamp() + 1 days);
            vm.startPrank(acct);
            OfferCancelFacet(address(diamond)).cancelOffer(offerId);
            _depo().withdrawFromVault(acct, uint8(E721), address(nft), ID, 1, acct, 1);
            // A used commitment is never named again.
            vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentUsedAlready.selector, h));
            nft.safeTransferFrom(acct, vault, ID, abi.encode(h));
            vm.stopPrank();
            assertEq(nft.ownerOf(ID), acct, "back in the wallet");
        }
    }

    /// @dev For the token, the id and the terms it named, and nothing else.
    function test_aNamedSend_provesNothingElse() public {
        uint256 deadline = block.timestamp + 1 days;
        LibVaipakam.CreateOfferParams memory p = _rental();
        _name(_hash(p, 1, deadline));
        LibVaipakam.CreateOfferParams memory other = _rental();
        other.durationDays = 60;
        bytes32 h = _hash(other, 1, deadline);
        vm.expectRevert(_notProven(h));
        this.postAs(other, 1, deadline);
        // Another id that is in the vault too.
        nft.mint(acct, 43);
        LibTestNftSend.send(address(diamond), acct, E721, address(nft), 43, 1);
        other = _rental();
        other.tokenId = 43;
        h = _hash(other, 1, deadline);
        vm.expectRevert(_notProven(h));
        this.postAs(other, 1, deadline);
    }

    function postAs(LibVaipakam.CreateOfferParams memory p, uint256 n, uint256 deadline) external {
        _post(p, n, deadline);
    }

    function test_aNamedSend_endsAtItsDeadline() public {
        uint256 deadline = block.timestamp + 1 days;
        LibVaipakam.CreateOfferParams memory p = _rental();
        _name(_hash(p, 1, deadline));
        vm.warp(deadline + 1);
        vm.expectPartialRevert(VaultCommitments.CommitmentExpired.selector);
        this.postAs(p, 1, deadline);
        _booked(address(nft), ID, 1);
    }

    /// @dev Taken back and sent again without a name, the old naming is dead.
    function test_aNamedSend_endsWhenTheTokenLeaves() public {
        uint256 deadline = block.timestamp + 1 days;
        LibVaipakam.CreateOfferParams memory p = _rental();
        bytes32 h = _hash(p, 1, deadline);
        _name(h);
        vm.prank(acct);
        _depo().withdrawFromVault(acct, uint8(E721), address(nft), ID, 1, acct, 1);
        (,, bool counts) = VaultNftArrival(address(vault)).nftSendOf(h, address(nft));
        assertFalse(counts);
        _send("");
        vm.expectRevert(_notProven(h));
        this.postAs(p, 1, deadline);
    }

    /// @dev Used by another offer meanwhile, the token is not set aside twice.
    function test_aNamedSend_neverSetsATokenAsideTwice() public {
        uint256 deadline = block.timestamp + 1 days;
        LibVaipakam.CreateOfferParams memory p = _rental();
        _name(_hash(p, 1, deadline));
        TestOfferPoster poster = LibTestOfferPost.poster();
        LibVaipakam.CreateOfferParams memory other = _pledge();
        vm.prank(acct);
        poster.createOffer(address(diamond), other, type(uint64).max);
        vm.expectRevert(abi.encodeWithSelector(LibDepositoryLedger.DepositoryHoldingExceeded.selector, 1, 0));
        this.postAs(p, 1, deadline);
    }

    // ─── An acceptance on a named send, with an empty signature ─────────

    /// @dev `poster` posts `p`; `acct` accepts it with its named send alone.
    function _acceptByNamedSend(LibVaipakam.CreateOfferParams memory p) internal returns (uint256 loanId) {
        address maker = p.offerType == LibVaipakam.OfferType.Lender ? lender : borrower;
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(maker);
        uint256 offerId = poster.createOffer(address(diamond), p, type(uint64).max);
        LibAcceptTerms.AcceptTerms memory t =
            LibAcceptTestSigner.buildTerms(address(diamond), acct, offerId, true, 0);
        bytes32 h = LibAcceptTerms.commitmentHash(t);
        _name(h);
        vm.expectEmit(true, false, false, true, vault);
        emit VaultCommitments.CommitmentUsed(h, T.KIND_ACCEPT, T.PROOF_SEND);
        vm.prank(acct);
        loanId = OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, "");
        assertEq(nft.ownerOf(ID), vault);
        assertEq(_depo().getDepositoryHolding(acct, address(nft), ID), 0, "set aside for the loan");
    }

    function test_aBorrower_acceptsByItsNamedSend() public {
        LibVaipakam.CreateOfferParams memory p = _pledge();
        p.offerType = LibVaipakam.OfferType.Lender;
        uint256 loanId = _acceptByNamedSend(p);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.borrower, acct);
        assertEq(loan.collateralTokenId, ID);
    }

    function test_aRentalLender_acceptsByItsNamedSend() public {
        LibVaipakam.CreateOfferParams memory p = _rental();
        p.offerType = LibVaipakam.OfferType.Borrower;
        uint256 loanId = _acceptByNamedSend(p);
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        assertEq(loan.lender, acct);
        assertEq(loan.tokenId, ID);
    }

    // ─── A protected account ────────────────────────────────────────────

    /// @dev Its resting NFT is not committed at once by its key; the send that
    ///      brings one from the wallet commits it.
    /// @custom:spec VLT-321 extra
    function test_aProtectedAccount_commitsAnNftOnlyByItsSend() public {
        _send("");
        P.enable(address(diamond), acct, DELAY);
        LibVaipakam.CreateOfferParams memory p = _rental();
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(acct);
        vm.expectPartialRevert(VaultCommitments.CommitmentNeedsSend.selector);
        poster.createOffer(address(diamond), p, type(uint64).max);

        // Its key's signature commits it no more than its key's call does,
        // though the signature itself is good.
        uint256 deadline = block.timestamp + 1 days;
        bytes32 h = _hash(p, 8, deadline);
        T.VaultProof memory signed = T.VaultProof({proof: T.PROOF_SIG, nonce: 8, deadline: deadline, sig: _sign(h)});
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNeedsSend.selector, h));
        OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, signed);
        assertEq(nft.ownerOf(ID), vault, "it rests in the vault, free");

        nft.mint(acct, 43);
        p.tokenId = 43;
        LibTestNftSend.sendNaming(address(diamond), acct, E721, address(nft), 43, 1, _hash(p, 9, deadline));
        uint256 offerId = _post(p, 9, deadline);
        assertGt(offerId, 0);
    }
}
