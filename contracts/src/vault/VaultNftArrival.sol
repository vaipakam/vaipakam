// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {LibVaultCommitmentsStorage as C} from "./LibVaultCommitmentsStorage.sol";
import {LibVaultLockersStorage} from "./LibVaultLockersStorage.sol";
import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";

/// @dev The vault reads this code runs on, through the vault's own entries.
interface INftArrivalVaultSelf {
    function vaultOwner() external view returns (address);
    function vaultDiamond() external view returns (address);
    function acceptsNftFrom(address operator) external view returns (bool);
}

/// @dev The Diamond's half of an NFT's arrival: every check a deposit asks,
///      and the owner's depository record (`VaultDepositoryFacet`).
interface INftArrival {
    function creditNftArrival(
        uint8 kind,
        address asset,
        uint256[] calldata tokenIds,
        uint256[] calldata amounts,
        uint256 shown
    ) external;
}

/**
 * @title  VaultNftArrival
 * @author Vaipakam Developer Team
 * @notice The vault's NFT receive hooks, which the vault reaches through its
 *         fallback. An NFT enters a vault only by a send its holder makes
 *         itself: the vault's owner, which is the one way an NFT comes in from
 *         a wallet (VLT-081) and is booked here by {_arrive}, or a delivery
 *         inside a step of the platform (VLT-161). A send made by anyone on
 *         another's behalf is refused. A send may name one commitment, which
 *         `VaultCommitments` then takes as the owner's proof of it (VLT-182);
 *         both write the one record in `LibVaultCommitmentsStorage`.
 * @dev    Stateless and not upgradeable; every vault delegatecalls it, so it
 *         writes the calling vault's own storage, and a direct call refuses.
 *         Created by the vault code's constructor and fixed in it, so changing
 *         these rules is new vault code through the beacon's delay. A code
 *         contract of its own for the contract size limit.
 */
contract VaultNftArrival {
    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice A call that reached this code outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice The commitment a send names was already used or revoked.
    error CommitmentUsedAlready(bytes32 commitment);
    /// @notice The token contract shows fewer units arrived than it reported.
    error NftArrivalShort(address asset, uint256 tokenId, uint256 stated, uint256 arrived);
    /// @notice A send's data is empty, the hash of one commitment for the one
    ///         id sent, or that hash (0 for none) and the settings version.
    error NftSendDataUnknown(uint256 length);
    /// @notice An NFT from a sender this vault does not accept.
    error UnauthorizedNFTSender();

    /// @notice The owner's send of `amount` of `asset` #`tokenId` named
    ///         `commitment`, which it authorizes once.
    event CommitmentNamedBySend(
        bytes32 indexed commitment, address indexed asset, uint256 indexed tokenId, uint256 amount
    );

    constructor() {
        SELF = address(this);
    }

    modifier delegated() {
        if (address(this) == SELF) revert NotDelegateCall();
        _;
    }

    /**
     * @notice An ERC-721 arrives. The owner's own send is booked ({_arrive});
     *         `data` is empty; the hash of the commitment it authorizes; or
     *         that hash (0 for none) followed by the version of the owner's
     *         settings it was shown (VLT-752). A
     *         delivery inside a step of the platform is accepted and left to
     *         that step to book. Any other send is refused.
     */
    function onERC721Received(address operator, address from, uint256 tokenId, bytes calldata data)
        external
        delegated
        returns (bytes4)
    {
        if (_ownersSend(operator, from)) {
            uint256[] memory ids = new uint256[](1);
            uint256[] memory amounts = new uint256[](1);
            ids[0] = tokenId;
            amounts[0] = 1;
            _arrive(LibVaipakam.AssetType.ERC721, ids, amounts, data);
        }
        return IERC721Receiver.onERC721Received.selector;
    }

    /// @notice An ERC-1155 arrives; as {onERC721Received}.
    function onERC1155Received(address operator, address from, uint256 tokenId, uint256 amount, bytes calldata data)
        external
        delegated
        returns (bytes4)
    {
        if (_ownersSend(operator, from)) {
            uint256[] memory ids = new uint256[](1);
            uint256[] memory amounts = new uint256[](1);
            ids[0] = tokenId;
            amounts[0] = amount;
            _arrive(LibVaipakam.AssetType.ERC1155, ids, amounts, data);
        }
        return IERC1155Receiver.onERC1155Received.selector;
    }

    /// @notice A batch of ERC-1155s arrives; as {onERC721Received}. A batch
    ///         of more than one id names no commitment.
    function onERC1155BatchReceived(
        address operator,
        address from,
        uint256[] calldata tokenIds,
        uint256[] calldata amounts,
        bytes calldata data
    ) external delegated returns (bytes4) {
        if (_ownersSend(operator, from)) _arrive(LibVaipakam.AssetType.ERC1155, tokenIds, amounts, data);
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    /// @notice The NFT the owner's send named `commitment` with, as reported
    ///         by `asset`, and whether that naming still counts: unused, and
    ///         the token has not left since. The commitment's own deadline is
    ///         checked when it is used.
    function nftSendOf(bytes32 commitment, address asset)
        external
        view
        returns (uint256 tokenId, uint256 amount, bool counts)
    {
        C.Layout storage c = C.layout();
        C.NftSend memory n = c.nftSend[commitment][asset];
        counts = n.amount != 0 && !c.used[commitment] && n.exits == c.nftExits[asset][n.tokenId];
        return (n.tokenId, n.amount, counts);
    }

    // ─── Internals ──────────────────────────────────────────────────────

    /**
     * @dev The one step by which an NFT comes into this vault from a wallet:
     *      its owner's own send. `msg.sender` is the token contract.
     *
     *      What arrived is read from the token contract, beside what this
     *      vault already records and what its listing lockers hold, and
     *      never taken from the figures of the receive call alone. This
     *      vault's record rises by it, and in the same call the Diamond asks
     *      every check a deposit asks and credits the owner's depository
     *      record; if it refuses, the token stays in the wallet.
     *
     *      A send that names a commitment authorizes it once, for this token
     *      contract, id and amount only. The token contract is the witness of
     *      who sent what, so one that misreports a send can commit only its
     *      own token.
     */
    function _arrive(
        LibVaipakam.AssetType kind,
        uint256[] memory tokenIds,
        uint256[] memory amounts,
        bytes calldata data
    ) private {
        address asset = msg.sender;
        L.Layout storage l = L.layout();
        C.Layout storage c = C.layout();
        for (uint256 i; i < tokenIds.length; ++i) {
            uint256 id = tokenIds[i];
            uint256 held = kind == LibVaipakam.AssetType.ERC721
                ? (IERC721(asset).ownerOf(id) == address(this) ? 1 : 0)
                : LibVaultLockersStorage.unitsHeld(asset, id);
            uint256 booked = l.tracked[asset][id];
            uint256 arrived = held > booked ? held - booked : 0;
            if (arrived < amounts[i]) revert NftArrivalShort(asset, id, amounts[i], arrived);
            L.raiseTracked(l, asset, id, amounts[i]);
        }
        // The version named, plus one (0 = none), and the commitment.
        uint256 shown;
        bytes32 h;
        if (data.length != 0) {
            if (data.length != 32 && data.length != 64) revert NftSendDataUnknown(data.length);
            h = bytes32(data);
            if (data.length == 64) {
                uint256 version = uint256(bytes32(data[32:]));
                if (version > type(uint64).max) revert NftSendDataUnknown(data.length);
                shown = version + 1;
            }
        }
        if (h != 0 || data.length == 32) {
            if (tokenIds.length != 1) revert NftSendDataUnknown(data.length);
            if (c.used[h]) revert CommitmentUsedAlready(h);
            c.nftSend[h][asset] = C.NftSend(asset, tokenIds[0], amounts[0], c.nftExits[asset][tokenIds[0]]);
            emit CommitmentNamedBySend(h, asset, tokenIds[0], amounts[0]);
        }
        INftArrival(INftArrivalVaultSelf(address(this)).vaultDiamond()).creditNftArrival(
            uint8(kind), asset, tokenIds, amounts, shown
        );
    }

    /// @dev Whether an NFT arriving now is the owner's own send. Any other
    ///      send is refused here unless a party of the platform delivers what
    ///      is its own to deliver (`acceptsNftFrom`). A send is accepted only
    ///      from the token's holder itself: an approval someone gave, to the
    ///      Diamond included, never brings an NFT in.
    function _ownersSend(address operator, address from) private view returns (bool) {
        if (operator != from) revert UnauthorizedNFTSender();
        if (from == INftArrivalVaultSelf(address(this)).vaultOwner()) return true;
        if (!INftArrivalVaultSelf(address(this)).acceptsNftFrom(from)) revert UnauthorizedNFTSender();
        return false;
    }
}
