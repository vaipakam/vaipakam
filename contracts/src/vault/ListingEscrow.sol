// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {VaultOutflowTypes} from "./VaultOutflowTypes.sol";

/// @dev #3431 — the one read a locker makes of its vault: the Seaport fixed
///      in the vault's code.
interface IEscrowVaultSeaport {
    function SEAPORT() external view returns (address);
}

/**
 * @title  ListingEscrow
 * @author Vaipakam Developer Team
 * @notice The locker of ONE ERC-1155 listing (#3205 part 2,
 *         `VaultOutflowPolicyDesign.md` §3.5 rule 3; VLT-350 to VLT-355). An
 *         operator-wide approval would cover every token id of a collection
 *         the vault holds, including ones backing other liens, so the vault
 *         never grants one. Instead the listed id and amount move into this
 *         locker, which holds nothing else: it is the listing's Seaport
 *         offerer, the only holder of the conduit approval, and it answers the
 *         order's ERC-1271 check from its vault's record of the listing.
 * @dev    Created by its vault with CREATE2 (the vault is `msg.sender` at
 *         construction, so a vault can predict its next locker's address and
 *         the order can name it as offerer before it exists). One listing,
 *         once: {end} is final, and a changed or repeated listing gets another
 *         locker. After it this contract approves nothing, takes nothing in
 *         and refuses every signature question; the steps left are {revoke},
 *         {sendBack} and {takeOut}, all to its own vault.
 *
 *         Each step is one plain act that reverts when the token refuses.
 *         `VaultListingLockers`, the vault's code for lockers, decides what a
 *         refusal means and measures what arrived.
 */
contract ListingEscrow is IERC1155Receiver, IERC1271 {
    using SafeERC20 for IERC20;

    /// @notice The vault that created this locker and owns what it holds.
    address public immutable vault;

    /// @notice The listed collection and id, set once at {open}.
    address public asset;
    uint256 public tokenId;
    /// @notice The conduit approved at {open}.
    address public conduit;
    /// @notice The listing this locker was made for has ended.
    bool public ended;

    error NotVault(address caller);
    error UnauthorizedSender(address operator);
    /// @dev A locker opens once, and nothing opens it again.
    error LockerUsed();
    /// @dev The listed collection's units go home only by {sendBack}.
    error ListedCollection(address asset);

    constructor() {
        vault = msg.sender;
    }

    modifier onlyVault() {
        if (msg.sender != vault) revert NotVault(msg.sender);
        _;
    }

    /// @notice Set what is listed and approve `conduit_` for it. The locker
    ///         holds only the one lot, so the approval reaches nothing else.
    function open(address asset_, uint256 tokenId_, address conduit_) external onlyVault {
        if (asset != address(0) || ended) revert LockerUsed();
        asset = asset_;
        tokenId = tokenId_;
        conduit = conduit_;
        IERC1155(asset_).setApprovalForAll(conduit_, true);
    }

    /// @notice The listing is over, for good. Calls no token, so no token can
    ///         hold it.
    function end() external onlyVault {
        ended = true;
    }

    /// @notice Withdraw the conduit's approval.
    function revoke() external onlyVault {
        IERC1155(asset).setApprovalForAll(conduit, false);
    }

    /// @notice Send everything held of the listed id to the vault.
    function sendBack() external onlyVault {
        uint256 held = IERC1155(asset).balanceOf(address(this), tokenId);
        if (held != 0) IERC1155(asset).safeTransferFrom(address(this), vault, tokenId, held, "");
    }

    /// @notice Send everything held of another asset, one somebody sent here,
    ///         to the vault. Never the listed collection.
    function takeOut(VaultOutflowTypes.AssetKind kind, address asset_, uint256 id) external onlyVault {
        if (asset_ == asset) revert ListedCollection(asset_);
        if (kind == VaultOutflowTypes.AssetKind.ERC20) {
            IERC20(asset_).safeTransfer(vault, IERC20(asset_).balanceOf(address(this)));
        } else if (kind == VaultOutflowTypes.AssetKind.ERC721) {
            IERC721(asset_).safeTransferFrom(address(this), vault, id);
        } else {
            IERC1155(asset_).safeTransferFrom(
                address(this), vault, id, IERC1155(asset_).balanceOf(address(this), id), ""
            );
        }
    }

    /// @notice ERC-1271, answered by the vault's own record of the listing
    ///         while the listing lives.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        // #3431 — the locker answers only Seaport (the vault's own constant),
        // and only with the vault's answer for an order the vault hashed.
        if (ended || msg.sender != IEscrowVaultSeaport(vault).SEAPORT()) return 0xffffffff;
        return IERC1271(vault).isValidSignature(hash, signature);
    }

    /// @dev Only the vault may put tokens here, and only while the listing
    ///      lives.
    function onERC1155Received(address operator, address, uint256, uint256, bytes calldata)
        external
        view
        returns (bytes4)
    {
        if (ended || operator != vault) revert UnauthorizedSender(operator);
        return IERC1155Receiver.onERC1155Received.selector;
    }

    /// @dev A lot is one id, so nothing arrives in a batch.
    function onERC1155BatchReceived(address operator, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert UnauthorizedSender(operator);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC1155Receiver).interfaceId || interfaceId == type(IERC1271).interfaceId
            || interfaceId == type(IERC165).interfaceId;
    }
}
