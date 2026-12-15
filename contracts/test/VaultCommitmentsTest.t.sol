// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultLienRows} from "../src/vault/LibVaultLienRows.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibPermit2} from "../src/libraries/LibPermit2.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockPermit2} from "./mocks/MockPermit2.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {LibTestProtection as P} from "./helpers/LibTestProtection.sol";
import {MockApprovingWallet} from "./mocks/MockApprovingWallet.sol";

contract CommitNft721 is ERC721 {
    constructor() ERC721("C721", "C721") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

contract CommitNft1155 is ERC1155 {
    constructor() ERC1155("") {}

    function mint(address to, uint256 id, uint256 amount) external {
        _mint(to, id, amount, "");
    }
}

/// @dev A contract that calls a vault's receive hook directly, reporting the
///      owner as both the operator and the sender.
contract LyingNft {
    function lie(address vault, address owner, uint256 id, bytes32 commitment) external {
        IERC721Receiver(vault).onERC721Received(owner, owner, id, abi.encode(commitment));
    }
}

/// @dev A contract-wallet owner: ERC-1271 over its signer's key. With `hostile`
///      set it tries to write during the check, which a static call refuses.
contract CommitWallet {
    address public immutable signer;
    bool public hostile;
    uint256 public writes;

    constructor(address signer_) {
        signer = signer_;
    }

    function setHostile(bool h) external {
        hostile = h;
    }

    function isValidSignature(bytes32 digest, bytes calldata sig) external returns (bytes4) {
        if (hostile) writes += 1;
        (bytes32 r, bytes32 s, uint8 v) = abi.decode(sig, (bytes32, bytes32, uint8));
        return ecrecover(digest, v, r, s) == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function call(address to, bytes calldata data) external {
        (bool ok, bytes memory ret) = to.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}

/// @dev Drives one transaction from the test body as ONE call: transient
///      storage does not survive between a test's top-level calls.
contract OneTxDriver is Test {
    function authorizeThenSpend(address vault, address owner, address diamond, uint8 kind, bytes calldata terms)
        external
        returns (bytes32)
    {
        bytes32 h = T.structHash(kind, terms);
        vm.prank(owner);
        VaultCommitments(vault).authorize(h);
        vm.prank(diamond);
        return VaultCommitments(vault).openCommitted(kind, terms, 0, 0, 0, "");
    }

    function authorizeThenOpen(
        address vault,
        address owner,
        address diamond,
        uint8 kind,
        bytes calldata terms,
        uint8 class_,
        uint256 ref
    ) external returns (bytes32) {
        bytes32 h = T.structHash(kind, terms);
        vm.prank(owner);
        VaultCommitments(vault).authorize(h);
        vm.prank(diamond);
        return VaultCommitments(vault).openCommitted(kind, terms, class_, ref, 0, "");
    }

    function authorizeOnly(address vault, address owner, bytes32 h) external {
        vm.prank(owner);
        VaultCommitments(vault).authorize(h);
    }
}

/**
 * @title  VaultCommitmentsTest
 * @notice #3379 Stage B3 part 2a — the four proofs of a commitment, the
 *         once-only use, the NFT hooks moved into `VaultCommitments`, and the
 *         rule that a token contract can commit only its own token.
 */
contract VaultCommitmentsTest is SetupTest {
    uint256 internal constant OWNER_KEY = 0xC0FFEE;
    address internal acct;
    VaipakamVaultImplementation internal vault;
    VaultCommitments internal vc;
    ERC20Mock internal token;
    CommitNft721 internal nft;
    CommitNft1155 internal multi;
    OneTxDriver internal driver;

    function setUp() public {
        setupHelper();
        acct = vm.addr(OWNER_KEY);
        vault = P.vaultOf(address(diamond), acct);
        vc = VaultCommitments(address(vault));
        token = new ERC20Mock("T", "T", 18);
        nft = new CommitNft721();
        multi = new CommitNft1155();
        driver = new OneTxDriver();
    }

    // ─── helpers ──────────────────────────────────────────────────────

    function _terms(uint256 nonce, address asset, uint256 tokenId, uint256 amount)
        internal
        view
        returns (bytes memory)
    {
        return abi.encode(nonce, block.timestamp + 1 days, asset, tokenId, amount);
    }

    function _sig(uint256 key, address v, bytes32 h) internal view returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                v
            )
        );
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, h)));
        return abi.encode(r, s, vv);
    }

    function _rsv(uint256 key, address v, bytes32 h) internal view returns (bytes memory) {
        (bytes32 r, bytes32 s, uint8 vv) = abi.decode(_sig(key, v, h), (bytes32, bytes32, uint8));
        return abi.encodePacked(r, s, vv);
    }

    function _figures(address asset, uint256 id) internal returns (uint256, uint256, uint256) {
        return abi.decode(vault.ledger(abi.encodeCall(VaultLedger.figures, (asset, id))), (uint256, uint256, uint256));
    }

    function _spend(bytes memory terms, uint8 proof, bytes memory sig) internal returns (bytes32) {
        vm.prank(address(diamond));
        return vc.openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, proof, sig);
    }

    // ─── the code refuses outside a vault ──────────────────────────────

    function test_directCall_refused() public {
        VaultCommitments code = VaultCommitments(vault.COMMITMENTS());
        vm.expectRevert(VaultCommitments.NotDelegateCall.selector);
        code.authorize(bytes32(uint256(1)));
    }

    function test_unknownSelector_refusedByCommitmentsCode() public {
        (bool ok,) = address(vault).call(abi.encodeWithSignature("noSuchEntry()"));
        assertFalse(ok, "an unknown selector refuses");
    }

    function test_domainMatchesProtectionDomain() public view {
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                address(vault)
            )
        );
        assertEq(vc.commitmentDomain(), expected);
    }

    // ─── proof 0: the owner's authorize call, this transaction only ─────

    function test_authorizeThenSpend_inOneTransaction() public {
        bytes memory terms = _terms(1, address(token), 0, 5e18);
        bytes32 h = driver.authorizeThenSpend(address(vault), acct, address(diamond), T.KIND_SET_ASIDE, terms);
        assertEq(h, T.structHash(T.KIND_SET_ASIDE, terms));
        assertTrue(vc.isUsed(h));
    }

    function test_authorize_doesNotOutliveItsTransaction() public {
        bytes memory terms = _terms(2, address(token), 0, 5e18);
        driver.authorizeOnly(address(vault), acct, T.structHash(T.KIND_SET_ASIDE, terms));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentNotProven.selector, T.structHash(T.KIND_SET_ASIDE, terms), uint8(0)
            )
        );
        _spend(terms, 0, "");
    }

    function test_authorize_onlyOwner() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotOwner.selector, makeAddr("stranger")));
        vc.authorize(bytes32(uint256(7)));
    }

    // ─── proof 1: the owner's signature ─────────────────────────────────

    function test_signature_spendsOnce() public {
        bytes memory terms = _terms(3, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        bytes memory sig = _rsv(OWNER_KEY, address(vault), h);
        _spend(terms, 1, sig);
        assertTrue(vc.isUsed(h));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentUsedAlready.selector, h));
        _spend(terms, 1, sig);
    }

    function test_signature_ofAnotherKey_refused() public {
        bytes memory terms = _terms(4, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, uint8(1)));
        _spend(terms, 1, _rsv(0xBAD, address(vault), h));
    }

    function test_signature_forAnotherVault_refused() public {
        bytes memory terms = _terms(5, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, uint8(1)));
        _spend(terms, 1, _rsv(OWNER_KEY, makeAddr("otherVault"), h));
    }

    function test_expired_refused() public {
        bytes memory terms = abi.encode(uint256(6), block.timestamp, address(token), uint256(0), uint256(1e18));
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        bytes memory sig = _rsv(OWNER_KEY, address(vault), h);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentExpired.selector, h, block.timestamp - 1));
        _spend(terms, 1, sig);
    }

    function test_onlyDiamond_spends() public {
        bytes memory terms = _terms(7, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        bytes memory sig = _rsv(OWNER_KEY, address(vault), h);
        vm.prank(acct);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotDiamond.selector, acct));
        vc.openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, 1, sig);
    }

    function test_malformedTerms_refused() public {
        bytes memory terms = abi.encode(uint256(8), block.timestamp + 1, address(token), uint256(0));
        vm.expectRevert(
            abi.encodeWithSelector(T.CommitmentTermsMalformed.selector, T.KIND_SET_ASIDE, uint256(128))
        );
        _spend(terms, 1, "");
    }

    function test_unknownKind_refused() public {
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(T.CommitmentKindUnknown.selector, uint8(0)));
        vc.openCommitted(0, _terms(9, address(token), 0, 1), 0, 0, 1, "");
    }

    function test_revoke_thenSpend_refused() public {
        bytes memory terms = _terms(10, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        bytes memory sig = _rsv(OWNER_KEY, address(vault), h);
        vm.prank(acct);
        vc.revoke(h);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentUsedAlready.selector, h));
        _spend(terms, 1, sig);
    }

    // ─── ERC-1271 owner, asked by static call ───────────────────────────

    function test_contractWalletOwner_signs() public {
        CommitWallet w = new CommitWallet(vm.addr(0xD00D));
        VaipakamVaultImplementation wv = P.vaultOf(address(diamond), address(w));
        bytes memory terms = _terms(11, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(address(diamond));
        VaultCommitments(address(wv)).openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, 1, _sig(0xD00D, address(wv), h));
        assertTrue(VaultCommitments(address(wv)).isUsed(h));
    }

    function test_contractWalletOwner_cannotWriteDuringCheck() public {
        CommitWallet w = new CommitWallet(vm.addr(0xD00D));
        w.setHostile(true);
        VaipakamVaultImplementation wv = P.vaultOf(address(diamond), address(w));
        bytes memory terms = _terms(12, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, uint8(1)));
        VaultCommitments(address(wv)).openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, 1, _sig(0xD00D, address(wv), h));
        assertEq(w.writes(), 0, "the static call held");
    }

    /// @dev Codex #4601 r3: a contract wallet's own approval of a digest is
    ///      no call proof for any kind but an acceptance. The call proof of
    ///      every other kind stays this transaction's authorization only.
    function test_contractWalletApproval_isNoCallProofOutsideAnAcceptance() public {
        MockApprovingWallet w = new MockApprovingWallet();
        VaipakamVaultImplementation wv = P.vaultOf(address(diamond), address(w));
        bytes memory terms = _terms(13, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        w.approveDigest(_digestOf(address(wv), h));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_CALL));
        VaultCommitments(address(wv)).openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, T.PROOF_CALL, "");
    }

    function _digestOf(address v, bytes32 h) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                v
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, h));
    }

    // ─── proof 2: the owner's own NFT send ──────────────────────────────

    function test_ownerSend721_namingCommitment_authorizesOnce() public {
        nft.mint(acct, 42);
        bytes memory terms = _terms(13, address(nft), 42, 1);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(acct);
        nft.safeTransferFrom(acct, address(vault), 42, abi.encode(h));
        (address a, uint256 id, uint256 amt) = vc.nftSendOf(h, address(nft));
        assertEq(a, address(nft));
        assertEq(id, 42);
        assertEq(amt, 1);
        (uint256 tracked,,) = _figures(address(nft), 42);
        assertEq(tracked, 1, "the owner's send is in the record");
        _spend(terms, 2, "");
        assertTrue(vc.isUsed(h));
        (a,,) = vc.nftSendOf(h, address(nft));
        assertEq(a, address(0), "the send is consumed");
    }

    function test_ownerSend721_noData_isFreeBalanceOnly() public {
        nft.mint(acct, 43);
        vm.prank(acct);
        nft.safeTransferFrom(acct, address(vault), 43);
        (uint256 tracked,,) = _figures(address(nft), 43);
        assertEq(tracked, 1);
        bytes memory terms = _terms(14, address(nft), 43, 1);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, uint8(2)));
        _spend(terms, 2, "");
    }

    function test_ownerSend1155_coversOnlyWhatArrived() public {
        multi.mint(acct, 7, 10);
        bytes memory terms = _terms(15, address(multi), 7, 11);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(acct);
        multi.safeTransferFrom(acct, address(vault), 7, 10, abi.encode(h));
        vm.expectRevert(
            abi.encodeWithSelector(VaultCommitments.CommitmentNftMismatch.selector, h, address(multi), 7, 10)
        );
        _spend(terms, 2, "");
    }

    function test_thirdPartySend_refused() public {
        address stranger = makeAddr("stranger");
        nft.mint(stranger, 44);
        vm.prank(stranger);
        vm.expectRevert(VaultCommitments.UnauthorizedNFTSender.selector);
        nft.safeTransferFrom(stranger, address(vault), 44, abi.encode(bytes32(uint256(1))));
    }

    function test_operatorSendForOwner_refused() public {
        // The owner made someone an operator; that operator's transfer of the
        // owner's token is not the owner's own send.
        address op = makeAddr("operator");
        nft.mint(acct, 45);
        vm.prank(acct);
        nft.setApprovalForAll(op, true);
        vm.prank(op);
        vm.expectRevert(VaultCommitments.UnauthorizedNFTSender.selector);
        nft.safeTransferFrom(acct, address(vault), 45, abi.encode(bytes32(uint256(2))));
    }

    /// @dev Design ask 1: a contract that calls the hook itself and reports
    ///      the owner as sender and operator, with a real commitment hash,
    ///      commits only its own "token": a spend of a commitment that draws a
    ///      real NFT the vault holds is refused.
    function test_lyingTokenContract_commitsOnlyItsOwnToken() public {
        // The vault really holds the owner's NFT 46, as free balance.
        nft.mint(acct, 46);
        vm.prank(acct);
        nft.safeTransferFrom(acct, address(vault), 46);
        bytes memory terms = _terms(16, address(nft), 46, 1);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        LyingNft liar = new LyingNft();
        liar.lie(address(vault), acct, 46, h);
        (address a,,) = vc.nftSendOf(h, address(liar));
        assertEq(a, address(liar), "the send is kept under the caller's own contract");
        (a,,) = vc.nftSendOf(h, address(nft));
        assertEq(a, address(0), "nothing is recorded for the real collection");
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, uint8(2)));
        _spend(terms, 2, "");
    }

    /// @dev A contract that calls the hook itself after the owner's genuine
    ///      send, naming the same commitment, cannot replace that send's
    ///      record: records are kept per reporting contract.
    function test_lyingTokenContract_cannotOverwriteAGenuineSend() public {
        nft.mint(acct, 48);
        bytes memory terms = _terms(18, address(nft), 48, 1);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(acct);
        nft.safeTransferFrom(acct, address(vault), 48, abi.encode(h));
        LyingNft liar = new LyingNft();
        liar.lie(address(vault), acct, 48, h);
        (address a, uint256 id,) = vc.nftSendOf(h, address(nft));
        assertEq(a, address(nft), "the genuine send stands");
        assertEq(id, 48);
        _spend(terms, 2, "");
        assertTrue(vc.isUsed(h));
    }

    function test_ownerTookTokenBack_refused() public {
        nft.mint(acct, 47);
        LibVaipakam.CreateOfferParams memory p;
        bytes memory terms = abi.encode(uint256(17), block.timestamp + 1 days, address(nft), uint256(47), uint256(1), p);
        bytes32 h = T.structHash(T.KIND_OFFER_POST, terms);
        vm.prank(acct);
        nft.safeTransferFrom(acct, address(vault), 47, abi.encode(h));
        // The token leaves the record (a withdrawal books the figure down).
        vm.prank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (0, address(nft), 47, 1, false)));
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotFree.selector, h, uint256(0), uint256(1)));
        vc.openCommitted(T.KIND_OFFER_POST, terms, LT.OFFER_PRINCIPAL, 5, T.PROOF_NFT, "");
    }

    // ─── 2c: the lien opens from the commitment's own terms ─────────────

    function _offerTerms(uint256 nonce, uint256 amount) internal view returns (bytes memory) {
        LibVaipakam.CreateOfferParams memory p;
        p.lendingAsset = address(token);
        p.amount = amount;
        return abi.encode(nonce, block.timestamp + 1 days, address(token), uint256(0), amount, p);
    }

    function _fund(uint256 amount) internal {
        token.mint(address(vault), amount);
        vm.prank(address(diamond));
        vault.ledger(abi.encodeCall(VaultLedger.adjust, (0, address(token), 0, amount, true)));
    }

    function test_openCommitted_opensTheLienFromTheHeader() public {
        _fund(5e18);
        bytes memory terms = _offerTerms(30, 4e18);
        bytes32 h = T.structHash(T.KIND_OFFER_POST, terms);
        vm.prank(address(diamond));
        vc.openCommitted(T.KIND_OFFER_POST, terms, LT.OFFER_PRINCIPAL, 9, T.PROOF_SIG, _rsv(OWNER_KEY, address(vault), h));
        LT.Lien memory r = abi.decode(
            vault.ledger(abi.encodeCall(VaultLedger.lienOf, (LT.OFFER_PRINCIPAL, uint256(9)))), (LT.Lien)
        );
        assertEq(r.asset, address(token));
        assertEq(r.amount, 4e18, "the header's amount, nothing the Diamond passed beside it");
        assertEq(r.commitment, h, "the row names the commitment it opened under");
        (, uint256 liened,) = _figures(address(token), 0);
        assertEq(liened, 4e18);
    }

    function test_openCommitted_byOwnersCall_inOneTransaction() public {
        _fund(2e18);
        bytes memory terms = _offerTerms(31, 2e18);
        driver.authorizeThenOpen(address(vault), acct, address(diamond), T.KIND_OFFER_POST, terms, LT.OFFER_PRINCIPAL, 4);
        LT.Lien memory r = abi.decode(
            vault.ledger(abi.encodeCall(VaultLedger.lienOf, (LT.OFFER_PRINCIPAL, uint256(4)))), (LT.Lien)
        );
        assertEq(r.amount, 2e18);
    }

    function test_openCommitted_refusesAClassTheKindDoesNotOpen() public {
        bytes memory terms = _terms(32, address(token), 0, 1);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaultCommitments.CommitmentClassRefused.selector, T.KIND_SET_ASIDE, LT.COLLATERAL)
        );
        vc.openCommitted(T.KIND_SET_ASIDE, terms, LT.COLLATERAL, 1, T.PROOF_SIG, "");
        bytes memory offer = _offerTerms(33, 1);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaultCommitments.CommitmentClassRefused.selector, T.KIND_OFFER_POST, LT.COLLATERAL)
        );
        vc.openCommitted(T.KIND_OFFER_POST, offer, LT.COLLATERAL, 1, T.PROOF_SIG, "");
    }

    function test_openCommitted_refusesMoreThanIsFree() public {
        _fund(1e18);
        bytes memory terms = _offerTerms(34, 3e18);
        bytes32 h = T.structHash(T.KIND_OFFER_POST, terms);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotFree.selector, h, uint256(1e18), uint256(3e18)));
        vc.openCommitted(T.KIND_OFFER_POST, terms, LT.OFFER_PRINCIPAL, 2, T.PROOF_SIG, _rsv(OWNER_KEY, address(vault), h));
    }

    function test_openCommitted_isNeverATopUp() public {
        _fund(3e18);
        bytes memory a = _offerTerms(35, 1e18);
        bytes memory b = _offerTerms(36, 1e18);
        vm.startPrank(address(diamond));
        vc.openCommitted(
            T.KIND_OFFER_POST, a, LT.OFFER_PRINCIPAL, 6, T.PROOF_SIG,
            _rsv(OWNER_KEY, address(vault), T.structHash(T.KIND_OFFER_POST, a))
        );
        vm.expectRevert(abi.encodeWithSelector(LibVaultLienRows.LienExists.selector, LT.key(LT.OFFER_PRINCIPAL, 6)));
        vc.openCommitted(
            T.KIND_OFFER_POST, b, LT.OFFER_PRINCIPAL, 6, T.PROOF_SIG,
            _rsv(OWNER_KEY, address(vault), T.structHash(T.KIND_OFFER_POST, b))
        );
        vm.stopPrank();
    }

    function test_permitProof_ofNothing_provesNothing() public {
        bytes memory terms = _terms(37, address(token), 0, 0);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(address(diamond));
        vm.expectRevert(abi.encodeWithSelector(VaultCommitments.CommitmentNotProven.selector, h, T.PROOF_PERMIT));
        vc.openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, T.PROOF_PERMIT, hex"01");
    }

    function test_offerPostType_coversEveryOfferField() public pure {
        LibVaipakam.CreateOfferParams memory p;
        assertEq(abi.encode(p).length, T.OFFER_FIELDS * 32, "one word per CreateOfferParams field");
        assertEq(T.OFFER_POST_TYPEHASH, keccak256(bytes(T.OFFER_POST_TYPE)));
    }

    function test_owner1155Batch_namingCommitment_refused() public {
        multi.mint(acct, 8, 2);
        multi.mint(acct, 9, 1);
        // Two ids: a batch of one is delivered through the single hook.
        uint256[] memory ids = new uint256[](2);
        uint256[] memory vals = new uint256[](2);
        ids[0] = 8;
        vals[0] = 2;
        ids[1] = 9;
        vals[1] = 1;
        vm.prank(acct);
        vm.expectRevert(VaultCommitments.CommitmentBatchSend.selector);
        multi.safeBatchTransferFrom(acct, address(vault), ids, vals, abi.encode(bytes32(uint256(3))));
    }

    function test_diamondDelivery_stillAccepted() public {
        nft.mint(address(diamond), 48);
        vm.prank(address(diamond));
        nft.safeTransferFrom(address(diamond), address(vault), 48);
        assertEq(nft.ownerOf(48), address(vault));
    }

    // ─── proof 3: the vault's own Permit2 witness pull ──────────────────

    function test_pullCommitted_vaultIsSpender_witnessIsCommitment() public {
        if (LibPermit2.PERMIT2.code.length == 0) vm.etch(LibPermit2.PERMIT2, address(new MockPermit2()).code);
        token.mint(acct, 3e18);
        vm.prank(acct);
        token.approve(LibPermit2.PERMIT2, type(uint256).max);
        bytes memory terms = _terms(18, address(token), 0, 3e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        vm.prank(address(diamond));
        vc.openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, T.PROOF_PERMIT, hex"01");
        assertEq(token.balanceOf(address(vault)), 3e18, "pulled into the vault, never the Diamond");
        assertEq(MockPermit2(LibPermit2.PERMIT2).lastWitness(), h);
        assertEq(MockPermit2(LibPermit2.PERMIT2).lastWitnessTypeString(), T.SET_ASIDE_WITNESS);
        assertEq(
            T.SET_ASIDE_WITNESS,
            "SetAside witness)SetAside(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId,"
            "uint256 setAsideAmount)TokenPermissions(address token,uint256 amount)"
        );
        assertEq(MockPermit2(LibPermit2.PERMIT2).lastOwner(), acct);
        (, uint256 pNonce, uint256 pDeadline) = MockPermit2(LibPermit2.PERMIT2).lastPermit();
        assertEq(pNonce, 18, "the permit nonce is the commitment's");
        assertEq(pDeadline, block.timestamp + 1 days, "the permit deadline is the commitment's");
        (uint256 tracked,,) = _figures(address(token), 0);
        assertEq(tracked, 3e18, "the vault booked its own pull");
        assertTrue(vc.isUsed(h));
    }

    // ─── what the vault says: its events and its sender rule ────────────

    function test_events_authorizeRevokeAndUse() public {
        bytes32 a = bytes32(uint256(0xA11));
        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultCommitments.CommitmentAuthorized(a);
        vm.prank(acct);
        vc.authorize(a);

        bytes32 r = bytes32(uint256(0xB22));
        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultCommitments.CommitmentRevoked(r);
        vm.prank(acct);
        vc.revoke(r);
        assertTrue(vc.isUsed(r), "a revoked commitment can never be used");

        bytes memory terms = _terms(31, address(token), 0, 1e18);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, terms);
        bytes memory sig = _rsv(OWNER_KEY, address(vault), h);
        vm.expectEmit(true, false, false, true, address(vault));
        emit VaultCommitments.CommitmentUsed(h, T.KIND_SET_ASIDE, T.PROOF_SIG);
        _spend(terms, T.PROOF_SIG, sig);
    }

    function test_ownerNftSend_namesTheCommitmentItCarries() public {
        nft.mint(acct, 44);
        bytes32 h = T.structHash(T.KIND_SET_ASIDE, _terms(32, address(nft), 44, 1));
        vm.expectEmit(true, true, false, true, address(vault));
        emit VaultCommitments.OwnerNftSent(address(nft), 44, 1, h);
        vm.prank(acct);
        nft.safeTransferFrom(acct, address(vault), 44, abi.encode(h));
    }

    function test_permitPull_refusesAShortArrival() public {
        if (LibPermit2.PERMIT2.code.length == 0) vm.etch(LibPermit2.PERMIT2, address(new MockPermit2()).code);
        FeeOnTransferERC20Mock fot = new FeeOnTransferERC20Mock("F", "F", 18);
        fot.setFeeBps(100);
        fot.mint(acct, 3e18);
        vm.prank(acct);
        fot.approve(LibPermit2.PERMIT2, type(uint256).max);
        bytes memory terms = _terms(33, address(fot), 0, 3e18);
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(VaultCommitments.CommitmentPullShort.selector, address(fot), 3e18, 3e18 - 3e16)
        );
        vc.openCommitted(T.KIND_SET_ASIDE, terms, 0, 0, T.PROOF_PERMIT, hex"01");
    }

    function test_acceptsNftFrom_onlyThePlatformAndItself() public {
        assertTrue(vault.acceptsNftFrom(address(diamond)), "the Diamond delivers");
        assertTrue(vault.acceptsNftFrom(address(vault)), "the vault itself delivers");
        assertFalse(vault.acceptsNftFrom(makeAddr("stranger")), "a stranger does not");
        assertFalse(vault.acceptsNftFrom(acct), "the owner's own send is checked by the commitment hook, not here");
    }
}
