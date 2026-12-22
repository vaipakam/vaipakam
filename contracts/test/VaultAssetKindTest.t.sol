// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPermit2} from "../src/libraries/LibPermit2.sol";
import {LendingBalanceFacet} from "../src/facets/LendingBalanceFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {EarlyWithdrawalFacet} from "../src/facets/EarlyWithdrawalFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {MockPermit2} from "./mocks/MockPermit2.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {OfferPostCommit} from "../script/lib/OfferPostCommit.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibTestOfferPost, TestOfferPoster} from "./helpers/TestOfferPoster.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";

contract KindNft721 is ERC721 {
    constructor() ERC721("K721", "K721") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

contract KindNft1155 is ERC1155 {
    constructor() ERC1155("") {}

    function mint(address to, uint256 id, uint256 amount) external {
        _mint(to, id, amount, "");
    }
}

/// @dev Moves like an ERC-20 and answers ERC-165 for whichever ids it is told
///      to: an asset that answers as two kinds.
contract TwoKindToken is ERC20 {
    mapping(bytes4 => bool) public supportsInterface;

    constructor(bytes4 id) ERC20("Two", "TWO") {
        supportsInterface[id] = true;
    }

    function set(bytes4 id, bool on) external {
        supportsInterface[id] = on;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev An ERC-20 whose `supportsInterface` spends all the gas it is given,
///      and one whose answer is shorter than a word: neither answers.
contract BurningToken is ERC20Mock {
    constructor() ERC20Mock("Burn", "BRN", 18) {}

    function supportsInterface(bytes4) external pure returns (bool) {
        while (true) {}
        return true;
    }
}

contract ShortAnswerToken is ERC20Mock {
    constructor() ERC20Mock("Short", "SHT", 18) {}

    fallback() external {
        assembly ("memory-safe") {
            mstore(0, not(0))
            return(0, 4)
        }
    }
}

/**
 * @title  VaultAssetKindTest
 * @notice How an NFT may enter a vault, and that none enters as an amount of
 *         tokens. An NFT enters only when the Diamond (or a genuine vault, or
 *         the vault's own listing locker) delivers it: every send from a
 *         wallet is refused, the owner's own included, with or without a
 *         commitment named. And every step that takes in or opens on an asset
 *         counted in amounts refuses one that answers as an NFT.
 * @dev    Selectors are written out, not imported, so this suite also runs
 *         against code that lacks them.
 */
contract VaultAssetKindTest is SetupTest {
    bytes4 internal constant ID_721 = 0x80ac58cd;
    bytes4 internal constant ID_1155 = 0xd9b67a26;
    uint8 internal constant K20 = 0;
    uint8 internal constant K721 = 1;
    uint8 internal constant K1155 = 2;
    /// @dev The proof number an owner's NFT send once had.
    uint8 internal constant PROOF_NFT_SEND = 2;

    address internal acct;
    uint256 internal acctPk;
    address internal vault;
    KindNft721 internal nft;
    KindNft1155 internal multi;

    function setUp() public {
        setupHelper();
        (acct, acctPk) = makeAddrAndKey("kindOwner");
        vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(acct);
        vm.prank(acct);
        ProfileFacet(address(diamond)).setUserCountry("US");
        nft = new KindNft721();
        multi = new KindNft1155();
        mockOracleLiquidity(address(nft), LibVaipakam.LiquidityStatus.Illiquid);
        vm.startPrank(acct);
        nft.setApprovalForAll(address(diamond), true);
        multi.setApprovalForAll(address(diamond), true);
        vm.stopPrank();
    }

    // ─── helpers ──────────────────────────────────────────────────────

    function _depo() internal view returns (VaultDepositoryFacet) {
        return VaultDepositoryFacet(address(diamond));
    }

    function _notFungible(address asset) internal pure returns (bytes memory) {
        return abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", asset, K20);
    }

    function _tracked(address asset, uint256 id) internal view returns (uint256) {
        return VaultFactoryFacet(address(diamond)).getTrackedHolding(acct, asset, id);
    }

    function _etchPermit2() internal {
        if (LibPermit2.PERMIT2.code.length == 0) vm.etch(LibPermit2.PERMIT2, address(new MockPermit2()).code);
    }

    function _params() internal view returns (LibVaipakam.CreateOfferParams memory p) {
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

    /// @dev A rental offer of `nft` #`id`.
    function _rental(uint256 id) internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p = _params();
        p.lendingAsset = address(nft);
        p.amount = 10;
        p.interestRateBps = 0;
        p.collateralAsset = address(0);
        p.collateralAmount = 0;
        p.assetType = LibVaipakam.AssetType.ERC721;
        p.tokenId = id;
    }

    /// @dev A borrow request pledging `nft` #`id`.
    function _nftCollateral(uint256 id) internal view returns (LibVaipakam.CreateOfferParams memory p) {
        p = _params();
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.collateralAsset = address(nft);
        p.collateralAssetType = LibVaipakam.AssetType.ERC721;
        p.collateralTokenId = id;
        p.collateralAmount = 0;
    }

    /// @dev One stated value on each axis: every range's top is its floor.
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

    function _post(LibVaipakam.CreateOfferParams memory p) internal returns (uint256) {
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(acct);
        return poster.createOffer(address(diamond), _single(p), type(uint64).max);
    }

    function _refusePost(LibVaipakam.CreateOfferParams memory p, address asset) internal {
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(acct);
        vm.expectRevert(_notFungible(asset));
        poster.createOffer(address(diamond), _single(p), type(uint64).max);
    }

    // ─── every wallet's send is refused, the owner's own included ───────

    function _refuseSends(bytes memory data) internal {
        bytes4 err = VaultCommitments.UnauthorizedNFTSender.selector;
        nft.mint(acct, 42);
        multi.mint(acct, 7, 10);
        multi.mint(acct, 8, 4);
        vm.startPrank(acct);
        vm.expectRevert(err);
        nft.safeTransferFrom(acct, vault, 42, data);
        vm.expectRevert(err);
        multi.safeTransferFrom(acct, vault, 7, 10, data);
        (uint256[] memory ids, uint256[] memory vals) = (new uint256[](2), new uint256[](2));
        (ids[0], vals[0], ids[1], vals[1]) = (7, 2, 8, 4);
        vm.expectRevert(err);
        multi.safeBatchTransferFrom(acct, vault, ids, vals, data);
        vm.stopPrank();
        assertEq(nft.ownerOf(42), acct, "the ERC-721 stays in the wallet");
        assertEq(multi.balanceOf(acct, 7), 10, "the lot stays in the wallet");
        assertEq(_tracked(address(nft), 42), 0, "nothing recorded");
    }

    function test_ownerSend_noData_refused() public {
        _refuseSends("");
    }

    function test_ownerSend_namingACommitment_refused() public {
        _refuseSends(abi.encode(OfferPostCommit.commitment(address(diamond), _rental(42), false, 1, block.timestamp)));
    }

    /// @dev The send can't be the way round a deposit's checks: a flagged
    ///      owner, a screen that can't be read, and a paused platform refuse
    ///      the deposit, and the send is refused whatever they say.
    function test_ownerSend_isNoWayRoundTheDepositChecks() public {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        list.setFlagged(acct, true);
        _refuseSends("");
        list.setFlagged(acct, false);
        vm.mockCallRevert(address(list), abi.encodeWithSelector(list.isSanctioned.selector), "");
        bytes4 err = VaultCommitments.UnauthorizedNFTSender.selector;
        vm.prank(acct);
        vm.expectRevert(err);
        nft.safeTransferFrom(acct, vault, 42);
        vm.clearMockedCalls();
        AdminFacet(address(diamond)).pause();
        vm.prank(acct);
        vm.expectRevert(err);
        nft.safeTransferFrom(acct, vault, 42);
    }

    /// @dev What a deposit brings in is on every ledger, so it comes out.
    function test_depositedNfts_comeOut() public {
        nft.mint(acct, 5);
        multi.mint(acct, 7, 10);
        vm.startPrank(acct);
        _depo().depositToVault(K721, address(nft), 5, 0);
        _depo().depositToVault(K1155, address(multi), 7, 10);
        assertEq(_depo().getDepositoryHolding(acct, address(nft), 5), 1);
        _depo().withdrawFromVault(acct, K721, address(nft), 5, 1, acct);
        _depo().withdrawFromVault(acct, K1155, address(multi), 7, 10, acct);
        vm.stopPrank();
        assertEq(nft.ownerOf(5), acct);
        assertEq(multi.balanceOf(acct, 7), 10);
    }

    // ─── a post proves itself no other way ──────────────────────────────

    /// @dev Proof 2 is unknown: a post with it is refused, whether or not the
    ///      token is in the wallet, so no post can stand on an NFT the vault
    ///      doesn't hold.
    function test_postWithAnNftSendProof_refused() public {
        nft.mint(acct, 9);
        T.VaultProof memory proof =
            T.VaultProof({proof: PROOF_NFT_SEND, nonce: 3, deadline: block.timestamp + 1 days, sig: ""});
        LibVaipakam.CreateOfferParams[2] memory ps = [_rental(9), _nftCollateral(9)];
        for (uint256 i; i < 2; ++i) {
            LibVaipakam.CreateOfferParams memory p = _single(ps[i]);
            vm.prank(acct);
            vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentProofUnknown.selector, PROOF_NFT_SEND));
            OfferCreateFacet(address(diamond)).createOffer(p, type(uint64).max, proof);
        }
        assertEq(nft.ownerOf(9), acct, "the refused post took nothing");
    }

    /// @dev NFT posts by the Diamond's own pull still work on both sides, and
    ///      the token comes out after the offer is cancelled.
    function test_nftPostsByPull_thenOut() public {
        nft.mint(acct, 9);
        nft.mint(acct, 10);
        LibVaipakam.CreateOfferParams[2] memory ps = [_rental(9), _nftCollateral(10)];
        for (uint256 i; i < 2; ++i) {
            uint256 id = 9 + i;
            uint256 offerId = _post(ps[i]);
            assertEq(nft.ownerOf(id), vault, "in the vault");
            // Not `block.timestamp`: the compiler may reuse one read of it.
            vm.warp(vm.getBlockTimestamp() + 1 days);
            vm.startPrank(acct);
            OfferCancelFacet(address(diamond)).cancelOffer(offerId);
            _depo().withdrawFromVault(acct, K721, address(nft), id, 1, acct);
            vm.stopPrank();
            assertEq(nft.ownerOf(id), acct, "back in the wallet");
        }
    }

    // ─── no NFT is taken in as an amount of tokens ──────────────────────

    /// @dev Token #1 moved by an ERC-20 pull of 1 changes the vault's balance
    ///      by exactly 1: only the kind check tells it apart.
    function test_lendingBalance_byPermit_refusesAnNft() public {
        _etchPermit2();
        nft.mint(acct, 1);
        vm.prank(acct);
        nft.setApprovalForAll(LibPermit2.PERMIT2, true);
        T.VaultProof memory proof =
            T.VaultProof({proof: T.PROOF_PERMIT, nonce: 4, deadline: block.timestamp + 1 days, sig: hex"01"});
        vm.prank(acct);
        vm.expectRevert(_notFungible(address(nft)));
        LendingBalanceFacet(address(diamond)).addLendingBalance(address(nft), 1, 0, false, 0, proof);
        assertEq(nft.ownerOf(1), acct);
    }

    function test_lendingBalance_byApproval_refusesAnNft() public {
        nft.mint(acct, 1);
        LibTestOfferPost.poster();
        vm.prank(acct);
        vm.expectRevert(_notFungible(address(nft)));
        LibTestOfferPost.addLendingBalance(address(diamond), address(nft), 1);
    }

    /// @dev Token #0 of a collection the vault already holds is recorded under
    ///      the same key as an amount of an ERC-20. Nothing is pulled here, so
    ///      a check on the arrival alone would miss it.
    function test_lendingBalance_fromTheVault_refusesTokenZero() public {
        nft.mint(acct, 0);
        multi.mint(acct, 0, 5);
        vm.startPrank(acct);
        _depo().depositToVault(K721, address(nft), 0, 1);
        _depo().depositToVault(K1155, address(multi), 0, 5);
        vm.stopPrank();
        LibTestOfferPost.poster();
        vm.prank(acct);
        vm.expectRevert(_notFungible(address(nft)));
        LibTestOfferPost.addLendingBalance(address(diamond), address(nft), 1);
        vm.prank(acct);
        vm.expectRevert(_notFungible(address(multi)));
        LibTestOfferPost.addLendingBalance(address(diamond), address(multi), 5);
    }

    /// @dev The vault's own pull refuses it too, whatever step asks.
    function test_vaultPull_refusesAnNft() public {
        _etchPermit2();
        nft.mint(acct, 1);
        vm.prank(acct);
        nft.setApprovalForAll(LibPermit2.PERMIT2, true);
        bytes memory terms = abi.encode(uint256(5), block.timestamp + 1 days, address(nft), uint256(0), uint256(1));
        vm.prank(address(diamond));
        vm.expectRevert(_notFungible(address(nft)));
        VaultCommitments(vault).openCommitted(T.KIND_SET_ASIDE, terms, LT.NONE, 0, T.PROOF_PERMIT, hex"01");
    }

    function test_deposits_refuseAnNftStatedAsTokens() public {
        nft.mint(acct, 1);
        // Money goes straight to Ready only on a protected account.
        LibTestProtection.enable(address(diamond), acct, 2 days);
        vm.startPrank(acct);
        vm.expectRevert(_notFungible(address(nft)));
        _depo().depositToVault(K20, address(nft), 0, 1);
        vm.expectRevert(_notFungible(address(nft)));
        ReadyBalanceFacet(address(diamond)).depositToReady(address(nft), 1);
        vm.stopPrank();
        // The counter-only entry a permit pull is booked through.
        vm.prank(address(diamond));
        vm.expectRevert(_notFungible(address(nft)));
        VaultFactoryFacet(address(diamond)).recordVaultDepositERC20(acct, address(nft), 1);
    }

    function test_adoption_refusesAnNftStatedAsTokens() public {
        ProfileFacet(address(diamond)).setSanctionsOracle(address(new MockSanctionsList()));
        nft.mint(acct, 3);
        vm.prank(acct);
        nft.transferFrom(acct, vault, 3);
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = _depo().adoptionDigest(acct, K20, address(nft), 0, acct, 1, _depo().adoptionNonce(acct), deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(acctPk, digest);
        vm.prank(acct);
        vm.expectRevert(_notFungible(address(nft)));
        _depo().adoptUntracked(K20, address(nft), 0, 1, acct, deadline, abi.encodePacked(r, s, v));
    }

    function test_offers_refuseAnNftStatedAsTokens() public {
        nft.mint(acct, 1);
        LibVaipakam.CreateOfferParams memory p = _params();
        p.lendingAsset = address(nft);
        p.amount = 1;
        _refusePost(p, address(nft));
        p = _params();
        p.collateralAsset = address(nft);
        _refusePost(p, address(nft));
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.collateralAmount = 1;
        _refusePost(p, address(nft));
        p = _rental(1);
        p.prepayAsset = address(multi);
        _refusePost(p, address(multi));
    }

    // ─── what the check reads, and where it never stands ────────────────

    function _deposit20(address asset) internal {
        vm.startPrank(acct);
        ERC20(asset).approve(address(diamond), 10);
        _depo().depositToVault(K20, asset, 0, 10);
        vm.stopPrank();
        assertEq(_tracked(asset, 0), 10);
    }

    function test_anAssetThatAnswersAsTwoKinds_refused() public {
        bytes4[2] memory ids = [ID_721, ID_1155];
        for (uint256 i; i < 2; ++i) {
            TwoKindToken two = new TwoKindToken(ids[i]);
            two.mint(acct, 10);
            vm.startPrank(acct);
            two.approve(address(diamond), 10);
            vm.expectRevert(_notFungible(address(two)));
            _depo().depositToVault(K20, address(two), 0, 10);
            vm.stopPrank();
        }
    }

    /// @dev An asset that doesn't answer, answers no, answers short or spends
    ///      its gas is no NFT.
    function test_anAssetThatDoesNotAnswer_passes() public {
        TwoKindToken no = new TwoKindToken(0x01ffc9a7);
        no.mint(acct, 10);
        _deposit20(address(no));
        ERC20Mock[3] memory ts =
            [new ERC20Mock("P", "P", 18), ERC20Mock(address(new BurningToken())), ERC20Mock(address(new ShortAnswerToken()))];
        for (uint256 i; i < 3; ++i) {
            ts[i].mint(acct, 10);
            _deposit20(address(ts[i]));
        }
    }

    /// @dev Repayments and other payments to a party go through the
    ///      cross-payer deposit: it never asks, so an asset that changes its
    ///      answer after a loan opened can't block paying the loan down.
    function test_aPaymentIsNeverRefusedForTheKind() public {
        TwoKindToken t = new TwoKindToken(ID_721);
        t.mint(borrower, 10);
        vm.prank(borrower);
        t.approve(address(diamond), 10);
        vm.prank(address(diamond));
        VaultFactoryFacet(address(diamond)).vaultDepositERC20From(borrower, acct, address(t), 10);
        assertEq(_tracked(address(t), 0), 10);
    }

    function acceptAsBorrower(uint256 offerId) external returns (uint256) {
        return _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function buyListing(address who, uint256 pk, uint256 listing, uint256 loanId) external returns (uint256) {
        return _signAndAcceptOffer(who, pk, listing, true, loanId);
    }

    /// @dev Every new loan asks about both its sides, whatever its offer said
    ///      when it was posted; an open loan is never asked again. The answer
    ///      changes between the post and the accept, then while the loan runs.
    function test_everyNewLoanAsks_andAnOpenLoanIsNeverAskedAgain() public {
        LibVaipakam.CreateOfferParams memory p = _params();
        p.collateralAmount = 2000 ether;
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(lender);
        uint256 offerId = poster.createOffer(address(diamond), _single(p), type(uint64).max);
        bytes memory ask = abi.encodeWithSignature("supportsInterface(bytes4)", ID_721);
        vm.mockCall(mockERC20, ask, abi.encode(true));
        vm.expectRevert(_notFungible(mockERC20));
        this.acceptAsBorrower(offerId);
        vm.mockCall(mockERC20, ask, abi.encode(false));
        uint256 loanId = this.acceptAsBorrower(offerId);

        vm.mockCall(mockERC20, ask, abi.encode(true));
        vm.mockCall(mockCollateralERC20, ask, abi.encode(true));
        ERC20Mock(mockCollateralERC20).mint(borrower, 10 ether);
        ERC20Mock(mockERC20).mint(borrower, 2000 ether);
        vm.startPrank(borrower);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        AddCollateralFacet(address(diamond)).addCollateral(loanId, 10 ether);
        vm.warp(block.timestamp + 1 days);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(loanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "topped up and repaid while the assets answer as NFTs"
        );
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev A lender can still list their loan for sale after its asset changes
    ///      its answer: the listing takes no asset in. The buyer pays with their
    ///      own money, so the buyer's payment is asked and refused.
    function test_aSaleListingIsNeverAsked_theBuyersPaymentIs() public {
        LibVaipakam.CreateOfferParams memory p = _params();
        p.collateralAmount = 2000 ether;
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(lender);
        uint256 offerId = poster.createOffer(address(diamond), _single(p), type(uint64).max);
        uint256 loanId = this.acceptAsBorrower(offerId);

        bytes memory ask = abi.encodeWithSignature("supportsInterface(bytes4)", ID_721);
        vm.mockCall(mockERC20, ask, abi.encode(true));
        vm.mockCall(mockCollateralERC20, ask, abi.encode(true));
        vm.prank(lender);
        EarlyWithdrawalFacet(address(diamond))
            .createLoanSaleOffer(loanId, 500, true, 7 days, 0, type(uint256).max, type(uint64).max);
        uint256 listing = offerId + 1;
        assertEq(OfferCancelFacet(address(diamond)).getOffer(listing).creator, lender, "listed");

        (address buyer, uint256 buyerPk) = makeAddrAndKey("sale buyer");
        ERC20Mock(mockERC20).mint(buyer, 2000 ether);
        vm.prank(buyer);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
        vm.expectRevert(_notFungible(mockERC20));
        this.buyListing(buyer, buyerPk, listing, loanId);
    }

    // ─── an asset stated as an NFT must answer as that standard ─────────

    function test_anNftStatedAsAnotherStandard_refused() public {
        multi.mint(acct, 7, 10);
        nft.mint(acct, 5);
        address mute = address(new ERC20Mock("P", "P", 18));
        vm.startPrank(acct);
        vm.expectRevert(abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", address(multi), K721));
        _depo().depositToVault(K721, address(multi), 7, 1);
        vm.expectRevert(abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", address(nft), K1155));
        _depo().depositToVault(K1155, address(nft), 5, 1);
        vm.expectRevert(abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", mute, K721));
        _depo().depositToVault(K721, mute, 1, 1);
        vm.stopPrank();
    }

    /// @dev An asset silent, or short, on the ERC-721 question that says yes to
    ///      ERC-1155 passes as a token, so it is refused as an NFT: no asset is
    ///      taken as two kinds. One that says yes to both is an ERC-721 only.
    function test_noAssetIsTakenAsTwoKinds() public {
        multi.mint(acct, 7, 10);
        bytes memory ask = abi.encodeWithSignature("supportsInterface(bytes4)", ID_721);
        bytes memory refusal = abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", address(multi), K1155);
        vm.mockCallRevert(address(multi), ask, "");
        vm.prank(acct);
        vm.expectRevert(refusal);
        _depo().depositToVault(K1155, address(multi), 7, 1);
        vm.mockCall(address(multi), ask, hex"01");
        vm.prank(acct);
        vm.expectRevert(refusal);
        _depo().depositToVault(K1155, address(multi), 7, 1);
        vm.mockCall(address(multi), ask, abi.encode(true));
        vm.prank(acct);
        vm.expectRevert(refusal);
        _depo().depositToVault(K1155, address(multi), 7, 1);
        vm.mockCall(address(multi), ask, abi.encode(false));
        vm.prank(acct);
        _depo().depositToVault(K1155, address(multi), 7, 1);
        assertEq(_tracked(address(multi), 7), 1, "a plain ERC-1155 goes in");
    }

    // ─── a stated NFT side is asked, whoever pays in the other side ─────

    /// @dev The creator brings no NFT here: a lender asks for one as
    ///      collateral, a renter asks for one to rent. Their own money would
    ///      wait on an offer nobody could fill.
    function test_anOfferAskingForAnNft_isAskedItsKind() public {
        LibVaipakam.CreateOfferParams memory p = _nftCollateral(5);
        p.offerType = LibVaipakam.OfferType.Lender;
        p.collateralAsset = address(multi);
        _refusePostAs(p, address(multi), K721);
        p.collateralAsset = mockCollateralERC20;
        _refusePostAs(p, mockCollateralERC20, K721);

        p = _rental(5);
        p.offerType = LibVaipakam.OfferType.Borrower;
        p.lendingAsset = address(multi);
        _refusePostAs(p, address(multi), K721);
        p.assetType = LibVaipakam.AssetType.ERC1155;
        p.lendingAsset = address(nft);
        p.quantity = 1;
        _refusePostAs(p, address(nft), K1155);
    }

    function _refusePostAs(LibVaipakam.CreateOfferParams memory p, address asset, uint8 kind) internal {
        TestOfferPoster poster = LibTestOfferPost.poster();
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", asset, kind));
        poster.createOffer(address(diamond), _single(p), type(uint64).max);
    }

    /// @dev An NFT that stops answering between its deposit and the opening:
    ///      the loan does not open, and the token still comes out.
    function test_anNftThatStopsAnswering_opensNoLoan_andComesOut() public {
        nft.mint(acct, 11);
        uint256 offerId = _post(_rental(11));
        bytes memory ask = abi.encodeWithSignature("supportsInterface(bytes4)", ID_721);
        vm.mockCall(address(nft), ask, abi.encode(false));
        vm.expectRevert(abi.encodeWithSignature("AssetNotOfStatedKind(address,uint8)", address(nft), K721));
        this.acceptAsBorrower(offerId);
        vm.warp(block.timestamp + 1 days);
        vm.startPrank(acct);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        _depo().withdrawFromVault(acct, K721, address(nft), 11, 1, acct);
        vm.stopPrank();
        assertEq(nft.ownerOf(11), acct, "back in the wallet");
    }

    // ─── raising an offer is the creator's own money, and is asked ──────

    function _modify(uint256 amount, uint256 collateral, uint256 rate)
        internal
        pure
        returns (LibVaipakam.OfferModifyParams memory m)
    {
        m.amount = amount;
        m.amountMax = amount;
        m.interestRateBps = rate;
        m.interestRateBpsMax = rate;
        m.collateralAmount = collateral;
        m.collateralAmountMax = collateral;
    }

    function test_raisingAnOffer_isAsked_aCutIsNot() public {
        OfferMutateFacet m = OfferMutateFacet(address(diamond));
        TestOfferPoster poster = LibTestOfferPost.poster();
        LibVaipakam.CreateOfferParams memory p = _params();
        p.collateralAmount = 2000 ether;
        vm.prank(lender);
        uint256 lent = poster.createOffer(address(diamond), _single(p), type(uint64).max);
        p.offerType = LibVaipakam.OfferType.Borrower;
        vm.prank(borrower);
        uint256 asked = poster.createOffer(address(diamond), _single(p), type(uint64).max);
        p = _rental(5);
        p.offerType = LibVaipakam.OfferType.Borrower;
        vm.prank(borrower);
        uint256 rent = poster.createOffer(address(diamond), _single(p), type(uint64).max);

        bytes memory ask = abi.encodeWithSignature("supportsInterface(bytes4)", ID_721);
        vm.mockCall(mockERC20, ask, abi.encode(true));
        vm.mockCall(mockCollateralERC20, ask, abi.encode(true));

        // Principal, alone and in a combined edit.
        vm.startPrank(lender);
        vm.expectRevert(_notFungible(mockERC20));
        m.setOfferAmount(lent, 1010 ether, 1010 ether, type(uint64).max);
        vm.expectRevert(_notFungible(mockERC20));
        m.modifyOffer(lent, _modify(1010 ether, 2000 ether, 600), type(uint64).max);
        m.setOfferAmount(lent, 990 ether, 990 ether, type(uint64).max);
        vm.stopPrank();
        assertEq(OfferCancelFacet(address(diamond)).getOffer(lent).amount, 990 ether, "a cut goes through");

        // Collateral, alone and in a combined edit; then a rental's prepayment.
        vm.startPrank(borrower);
        vm.expectRevert(_notFungible(mockCollateralERC20));
        m.setOfferCollateral(asked, 2010 ether, 2010 ether, type(uint64).max);
        vm.expectRevert(_notFungible(mockCollateralERC20));
        m.modifyOffer(asked, _modify(990 ether, 2010 ether, 500), type(uint64).max);
        m.setOfferCollateral(asked, 1990 ether, 1990 ether, type(uint64).max);
        vm.expectRevert(_notFungible(mockERC20));
        m.setOfferAmount(rent, 12, 12, type(uint64).max);
        m.setOfferAmount(rent, 8, 8, type(uint64).max);
        vm.stopPrank();
    }
}
