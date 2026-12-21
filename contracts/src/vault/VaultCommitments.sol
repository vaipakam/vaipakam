// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LibVaultCommitmentsStorage as C} from "./LibVaultCommitmentsStorage.sol";
import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {LibVaultCommitmentTypes as T} from "./LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes as LT} from "./LibVaultLienTypes.sol";
import {LibVaultLienRows as R} from "./LibVaultLienRows.sol";
import {ISignatureTransfer, LibPermit2} from "../libraries/LibPermit2.sol";

/// @dev The vault reads this code runs on, through the vault's own entries.
interface ICommitmentsVaultSelf {
    function vaultOwner() external view returns (address);
    function vaultDiamond() external view returns (address);
    function acceptsNftFrom(address operator) external view returns (bool);
}

/**
 * @title  VaultCommitments
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — what an owner commits its vault to, and the
 *         proof that it did (VaultOutflowPolicyDesign §3.7.1). A commitment is
 *         typed data of a kind `LibVaultCommitmentTypes` defines; the Diamond
 *         records a step only by having the vault use a commitment its owner
 *         proved, once. Four proofs, one rule:
 *           - a direct call from the owner's wallet to the vault's `authorize`
 *             earlier in the same transaction (a wallet that sends several
 *             calls as one);
 *           - the owner's EIP-712 signature over the commitment in the vault's
 *             own domain (ERC-1271, by static call, for a contract wallet);
 *           - the owner's own send of an NFT to the vault, naming the
 *             commitment in the transfer's data;
 *           - a Permit2 witness transfer from the owner's wallet in which this
 *             vault is the spender and the commitment is the witness, so a
 *             pull that succeeds proves the owner signed that commitment.
 *         It also hosts the vault's NFT receive hooks, which the vault reaches
 *         through its fallback.
 * @dev    Stateless and not upgradeable; every vault delegatecalls it, so it
 *         writes the calling vault's own storage, and a direct call refuses.
 *         Its address is fixed in the vault code, like `VaultLedger`, so
 *         changing these rules is new vault code through the beacon's delay.
 */
contract VaultCommitments {
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant NAME_HASH = keccak256("Vaipakam Vault");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    /// @dev Transient tag for an `authorize` held for this transaction.
    bytes32 internal constant AUTHORIZED_TAG = keccak256("vaipakam.vault.commitments.authorized");

    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice The owner authorized `commitment` for this transaction.
    event CommitmentAuthorized(bytes32 indexed commitment);
    /// @notice The owner revoked `commitment` before it was used.
    event CommitmentRevoked(bytes32 indexed commitment);
    /// @notice `commitment` of `kind` was used to record a step, with `proof`.
    event CommitmentUsed(bytes32 indexed commitment, uint8 kind, uint8 proof);
    /// @notice The owner sent `amount` of `asset` #`tokenId` to its vault; a
    ///         non-zero `commitment` is the one the send authorizes.
    event OwnerNftSent(address indexed asset, uint256 indexed tokenId, uint256 amount, bytes32 commitment);

    /// @notice A call that reached this code outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice A step only the vault's Diamond may ask for.
    error CommitmentNotDiamond(address caller);
    /// @notice The Diamond named row `ref` for a commitment that names its
    ///         own row, `own`.
    error CommitmentRefMismatch(bytes32 commitment, uint256 ref, uint256 own);
    /// @notice A step only the vault's owner may take, by its own call.
    error CommitmentNotOwner(address caller);
    /// @notice The commitment was already used or revoked.
    error CommitmentUsedAlready(bytes32 commitment);
    /// @notice The commitment's deadline has passed.
    error CommitmentExpired(bytes32 commitment, uint256 deadline);
    /// @notice No proof of the commitment: no authorize call, a signature
    ///         that is not the owner's, or no NFT send naming it.
    error CommitmentNotProven(bytes32 commitment, uint8 proof);
    /// @notice A proof kind other than call, signature, NFT send or Permit2.
    error CommitmentProofUnknown(uint8 proof);
    /// @notice A lien class the commitment's kind may not open.
    error CommitmentClassRefused(uint8 kind, uint8 class_);
    /// @notice The NFT send that names the commitment does not cover what the
    ///         commitment sets aside.
    error CommitmentNftMismatch(bytes32 commitment, address asset, uint256 tokenId, uint256 amount);
    /// @notice What the commitment sets aside is not free in the vault.
    error CommitmentNotFree(bytes32 commitment, uint256 free, uint256 amount);
    /// @notice A Permit2 pull delivered other than the committed amount.
    error CommitmentPullShort(address asset, uint256 expected, uint256 received);
    /// @notice An NFT from a sender this vault does not accept (the same
    ///         error the vault's own hooks raised before they moved here).
    error UnauthorizedNFTSender();
    /// @notice An owner's batch send that names a commitment: only a single
    ///         send may name one.
    error CommitmentBatchSend();

    constructor() {
        SELF = address(this);
    }

    modifier delegated() {
        if (address(this) == SELF) revert NotDelegateCall();
        _;
    }

    // ─── The owner's own steps ──────────────────────────────────────────

    /**
     * @notice Authorize `commitment` for the rest of this transaction. Only the
     *         owner's wallet, by its own call to the vault, typically the first
     *         call of a batch whose next call is the action that uses it.
     */
    function authorize(bytes32 commitment) external delegated {
        _onlyOwner();
        bytes32 slot = _authorizedSlot(commitment);
        assembly {
            tstore(slot, 1)
        }
        emit CommitmentAuthorized(commitment);
    }

    /// @notice Revoke `commitment` before it is used. Only the owner, by its
    ///         own call. A used commitment is changed through the step it
    ///         recorded, not here.
    function revoke(bytes32 commitment) external delegated {
        _onlyOwner();
        C.Layout storage c = C.layout();
        if (c.used[commitment]) revert CommitmentUsedAlready(commitment);
        // A send record that names it can never be used now (it is keyed by
        // the reporting token contract, so it is not cleared here).
        c.used[commitment] = true;
        emit CommitmentRevoked(commitment);
    }

    // ─── The Diamond's use of a commitment ──────────────────────────────

    /**
     * @notice Use a commitment of `kind` with `terms` (its ABI encoding), which
     *         the owner proved with `proof`, once; and open the lien of
     *         `class_` for `ref` that it sets aside (`LibVaultLienTypes.NONE`:
     *         record the commitment, open no lien). Only the vault's Diamond.
     *
     *         The vault rebuilds the commitment's hash from `terms` and takes
     *         the lien's asset, id and amount from the same terms' header, in
     *         this one call: the Diamond passes no figure beside the terms,
     *         only the lien's class (which the kind must allow) and its
     *         reference. What the lien holds must be free in the vault.
     *
     *         A kind that holds for a later lien (`heldClass`: an accept)
     *         used with `NONE` holds what its header sets aside until the
     *         next new lien of that class opens in this transaction, which
     *         then opens under the commitment as exactly that, from the free
     *         balance (`LibVaultLienRows.hold`).
     *
     *         With `PROOF_PERMIT` the vault first pulls the header's amount
     *         of its asset from the owner's wallet through Permit2, with
     *         itself as the spender, the commitment as the witness and the
     *         header's nonce and deadline as the permit's, and books the
     *         arrival in its own record.
     * @param  sig The owner's signature, for a signature or Permit2 proof.
     * @return commitment The commitment's EIP-712 struct hash.
     */
    function openCommitted(
        uint8 kind,
        bytes calldata terms,
        uint8 class_,
        uint256 ref,
        uint8 proof,
        bytes calldata sig
    ) external delegated returns (bytes32 commitment) {
        _onlyDiamond();
        if (!T.allowsClass(kind, class_)) revert CommitmentClassRefused(kind, class_);
        C.Layout storage c = C.layout();
        (bytes32 h, address asset, uint256 tokenId, uint256 amount) = _open(c, kind, terms);
        commitment = h;
        // Used before any outside call: a re-entry cannot use it twice.
        c.used[h] = true;
        if (proof == T.PROOF_PERMIT) _pull(kind, terms, h, asset, tokenId, amount, sig);
        else proof = _prove(c, kind, h, asset, tokenId, amount, proof, sig);
        emit CommitmentUsed(h, kind, proof);
        if (class_ == LT.NONE) {
            // An accept proves its commitment before the loan it opens has
            // an id: what it sets aside waits for that lien, which opens
            // under it later in this transaction (`LibVaultLienRows`), with
            // the loan terms it signs (#3379 B3 part 2c-3c).
            uint8 held = T.heldClass(kind);
            if (kind == T.KIND_BASKET_ACCEPT) {
                // A basket acceptance holds its legs, each checked free
                // when the basket lien opens under it (#4537 part B).
                LT.Leg[] memory legs = T.basketStakeOf(terms);
                if (legs.length != 0) R.holdBasket(h, held, legs, T.obligationOf(kind, terms));
            } else if (held != LT.NONE && amount != 0) {
                R.hold(h, held, asset, tokenId, amount, T.obligationOf(kind, terms));
            }
        } else {
            // A kind that names its own row (a lending balance's asset, a
            // reserve's borrowing) opens only that row.
            (bool named, uint256 own) = T.refOf(kind, terms);
            if (named ? own != ref : (kind == T.KIND_RESERVE && uint8(ref) != own)) {
                revert CommitmentRefMismatch(h, ref, own);
            }
            L.Layout storage l = L.layout();
            // #4534 — a refill rule sets nothing aside: it records the
            // owner's bound on later refills of that reserve row.
            if (kind == T.KIND_RESERVE_REFILL) {
                R.setRefill(l, LT.key(class_, ref), T.refillOf(terms, h), _owner());
                return commitment;
            }
            uint256 free = L.freeOf(l, asset, tokenId);
            if (free < amount) revert CommitmentNotFree(h, free, amount);
            if (T.widens(kind)) R.widen(l, class_, ref, asset, tokenId, amount, h, T.standingOf(kind, terms));
            else R.open(l, class_, ref, asset, tokenId, amount, h);
        }
    }

    // ─── Reads ──────────────────────────────────────────────────────────

    /// @notice Whether `commitment` was used or revoked.
    function isUsed(bytes32 commitment) external view returns (bool) {
        return C.layout().used[commitment];
    }

    /// @notice The send of a token of `collection` that names `commitment`,
    ///         if any.
    function nftSendOf(bytes32 commitment, address collection)
        external
        view
        returns (address asset, uint256 tokenId, uint256 amount)
    {
        C.NftSend storage s = C.layout().nftSend[commitment][collection];
        return (s.asset, s.tokenId, s.amount);
    }

    /// @notice The EIP-712 domain separator commitments are signed in.
    function commitmentDomain() external view returns (bytes32) {
        return _domainSeparator();
    }

    // ─── NFT receive hooks (moved off the vault code) ───────────────────

    /**
     * @notice An ERC-721 arrives. The owner's own send (the token contract
     *         reports the owner as both the operator and the sender) adds the
     *         token to the owner's free balance, and with a 32-byte commitment
     *         hash as data also authorizes that commitment for this token
     *         only. Otherwise the vault's existing acceptance rule applies.
     */
    function onERC721Received(address operator, address from, uint256 tokenId, bytes calldata data)
        external
        delegated
        returns (bytes4)
    {
        _receive(operator, from, tokenId, 1, data);
        return IERC721Receiver.onERC721Received.selector;
    }

    /// @notice An ERC-1155 arrives; as {onERC721Received}, for `value`.
    function onERC1155Received(address operator, address from, uint256 id, uint256 value, bytes calldata data)
        external
        delegated
        returns (bytes4)
    {
        _receive(operator, from, id, value, data);
        return IERC1155Receiver.onERC1155Received.selector;
    }

    /// @notice A batch of ERC-1155s arrives. The owner's own batch adds to its
    ///         free balance but may name no commitment.
    function onERC1155BatchReceived(
        address operator,
        address from,
        uint256[] calldata ids,
        uint256[] calldata values,
        bytes calldata data
    ) external delegated returns (bytes4) {
        if (_isOwnerSend(operator, from)) {
            if (data.length != 0) revert CommitmentBatchSend();
            L.Layout storage l = L.layout();
            for (uint256 i; i < ids.length; ++i) {
                L.raiseTracked(l, msg.sender, ids[i], values[i]);
                emit OwnerNftSent(msg.sender, ids[i], values[i], bytes32(0));
            }
        } else if (!ICommitmentsVaultSelf(address(this)).acceptsNftFrom(operator)) {
            revert UnauthorizedNFTSender();
        }
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    // ─── Internals ──────────────────────────────────────────────────────

    /// @dev The commitment's hash and header, refused if used or expired.
    function _open(C.Layout storage c, uint8 kind, bytes calldata terms)
        private
        view
        returns (bytes32 h, address asset, uint256 tokenId, uint256 amount)
    {
        h = T.structHash(kind, terms);
        if (c.used[h]) revert CommitmentUsedAlready(h);
        uint256 deadline;
        (, deadline, asset, tokenId, amount) = T.header(terms);
        if (block.timestamp > deadline) revert CommitmentExpired(h, deadline);
    }

    /// @dev The owner's proof of `h` by its call, signature or NFT send.
    ///      Returns the proof actually used, which differs from `proof` only
    ///      for an acceptance a contract wallet approved in its own state.
    function _prove(
        C.Layout storage c,
        uint8 kind,
        bytes32 h,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint8 proof,
        bytes calldata sig
    ) private returns (uint8 used) {
        used = proof;
        if (proof == T.PROOF_CALL) {
            bytes32 slot = _authorizedSlot(h);
            uint256 held;
            assembly {
                held := tload(slot)
                tstore(slot, 0)
            }
            if (held == 0) {
                // An acceptance alone keeps the signature check's old reach:
                // with nothing authorized in this transaction, a contract
                // wallet that approved the acceptance in its own state is
                // asked through ERC-1271 with an empty signature (by static
                // call; an owner without code never passes), and the proof
                // recorded is the signature. Every other kind's call proof
                // stays this transaction's authorization only.
                if (!T.isAccept(kind) || !SignatureChecker.isValidERC1271SignatureNow(_owner(), _digest(h), "")) {
                    revert CommitmentNotProven(h, proof);
                }
                used = T.PROOF_SIG;
            }
        } else if (proof == T.PROOF_SIG) {
            // An ERC-1271 owner is asked by static call, so it cannot re-enter.
            if (!SignatureChecker.isValidSignatureNow(_owner(), _digest(h), sig)) revert CommitmentNotProven(h, proof);
        } else if (proof == T.PROOF_NFT) {
            C.NftSend memory s = c.nftSend[h][asset];
            if (s.asset == address(0)) revert CommitmentNotProven(h, proof);
            if (s.asset != asset || s.tokenId != tokenId || amount == 0 || amount > s.amount) {
                revert CommitmentNftMismatch(h, s.asset, s.tokenId, s.amount);
            }
            delete c.nftSend[h][asset];
        } else {
            revert CommitmentProofUnknown(proof);
        }
    }

    /// @dev The vault's own Permit2 witness pull of the header's amount: a
    ///      pull that succeeds proves the owner signed `h`.
    function _pull(
        uint8 kind,
        bytes calldata terms,
        bytes32 h,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bytes calldata sig
    ) private {
        // Only an ERC-20 is pulled, and a pull of nothing proves nothing.
        if (tokenId != 0 || amount == 0) revert CommitmentNotProven(h, T.PROOF_PERMIT);
        (uint256 nonce, uint256 deadline,,,) = T.header(terms);
        uint256 before = IERC20(asset).balanceOf(address(this));
        ISignatureTransfer(LibPermit2.PERMIT2).permitWitnessTransferFrom(
            ISignatureTransfer.PermitTransferFrom({
                permitted: ISignatureTransfer.TokenPermissions({token: asset, amount: amount}),
                nonce: nonce,
                deadline: deadline
            }),
            ISignatureTransfer.SignatureTransferDetails({to: address(this), requestedAmount: amount}),
            _owner(),
            h,
            T.witnessOf(kind),
            sig
        );
        uint256 received = IERC20(asset).balanceOf(address(this)) - before;
        if (received != amount) revert CommitmentPullShort(asset, amount, received);
        L.raiseTracked(L.layout(), asset, 0, amount);
    }

    function _receive(address operator, address from, uint256 tokenId, uint256 amount, bytes calldata data) private {
        if (_isOwnerSend(operator, from)) {
            // The token contract is the witness: whatever it reports, the asset
            // is the contract itself, so it can commit only its own token.
            L.raiseTracked(L.layout(), msg.sender, tokenId, amount);
            bytes32 h;
            if (data.length == 32) {
                h = bytes32(data);
                C.Layout storage c = C.layout();
                if (c.used[h]) revert CommitmentUsedAlready(h);
                c.nftSend[h][msg.sender] = C.NftSend({asset: msg.sender, tokenId: tokenId, amount: amount});
            }
            emit OwnerNftSent(msg.sender, tokenId, amount, h);
            return;
        }
        if (!ICommitmentsVaultSelf(address(this)).acceptsNftFrom(operator)) revert UnauthorizedNFTSender();
    }

    function _isOwnerSend(address operator, address from) private view returns (bool) {
        address owner = _owner();
        return operator == owner && from == owner;
    }

    function _onlyOwner() private view {
        if (msg.sender != _owner()) revert CommitmentNotOwner(msg.sender);
    }

    function _onlyDiamond() private view {
        if (msg.sender != ICommitmentsVaultSelf(address(this)).vaultDiamond()) revert CommitmentNotDiamond(msg.sender);
    }

    function _owner() private view returns (address) {
        return ICommitmentsVaultSelf(address(this)).vaultOwner();
    }

    /// @dev The typed-data digest of commitment `h` in this vault's domain.
    function _digest(bytes32 h) private view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", _domainSeparator(), h));
    }

    function _domainSeparator() private view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    function _authorizedSlot(bytes32 commitment) private pure returns (bytes32) {
        return keccak256(abi.encode(AUTHORIZED_TAG, commitment));
    }
}
