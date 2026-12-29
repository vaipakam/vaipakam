// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";

/// @dev The one Diamond entry the send needs: a new owner's vault.
interface INftSendVaults {
    function getOrCreateUserVault(address user) external returns (address);
}

/**
 * @title  LibTestNftSend
 * @notice An NFT enters a vault only by its owner's own send (VLT-081,
 *         VLT-161). The tests' poster and accept signer send an NFT stake
 *         through {give} before the step that uses it, as a wallet does; a test
 *         of the send itself calls {send} or {sendNaming}.
 */
library LibTestNftSend {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice `owner` sends `amount` of `asset` #`tokenId` to its own vault,
    ///         if its wallet holds that much. A refused send leaves the token
    ///         in the wallet and returns false, so the step that follows shows
    ///         its own refusal. An ERC-20 is never sent.
    function give(
        address diamond,
        address owner,
        LibVaipakam.AssetType kind,
        address asset,
        uint256 tokenId,
        uint256 amount
    ) internal returns (bool sent) {
        if (kind == LibVaipakam.AssetType.ERC20 || asset.code.length == 0) return false;
        if (!_holds(owner, kind, asset, tokenId, amount)) return false;
        (bool ok, bytes memory ret) = diamond.call(abi.encodeCall(INftSendVaults.getOrCreateUserVault, (owner)));
        if (!ok || ret.length != 32) return false;
        bytes memory data = _transfer(kind, owner, abi.decode(ret, (address)), tokenId, amount, "");
        vm.prank(owner);
        (sent,) = asset.call(data);
    }

    /// @notice `owner` sends to its own vault; the refusal, if any, surfaces.
    function send(
        address diamond,
        address owner,
        LibVaipakam.AssetType kind,
        address asset,
        uint256 tokenId,
        uint256 amount
    ) internal {
        sendWith(diamond, owner, kind, asset, tokenId, amount, "");
    }

    /// @notice As {send}, naming `commitment`.
    function sendNaming(
        address diamond,
        address owner,
        LibVaipakam.AssetType kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bytes32 commitment
    ) internal {
        sendWith(diamond, owner, kind, asset, tokenId, amount, abi.encode(commitment));
    }

    function sendWith(
        address diamond,
        address owner,
        LibVaipakam.AssetType kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bytes memory named
    ) internal {
        bytes memory data =
            _transfer(kind, owner, INftSendVaults(diamond).getOrCreateUserVault(owner), tokenId, amount, named);
        vm.prank(owner);
        (bool ok, bytes memory ret) = asset.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    function _transfer(
        LibVaipakam.AssetType kind,
        address owner,
        address vault,
        uint256 tokenId,
        uint256 amount,
        bytes memory named
    ) private pure returns (bytes memory) {
        return kind == LibVaipakam.AssetType.ERC721
            ? abi.encodeWithSignature("safeTransferFrom(address,address,uint256,bytes)", owner, vault, tokenId, named)
            : abi.encodeWithSignature(
                "safeTransferFrom(address,address,uint256,uint256,bytes)", owner, vault, tokenId, amount, named
            );
    }

    function _holds(address owner, LibVaipakam.AssetType kind, address asset, uint256 tokenId, uint256 amount)
        private
        view
        returns (bool)
    {
        (bool ok, bytes memory ret) = asset.staticcall(
            kind == LibVaipakam.AssetType.ERC721
                ? abi.encodeWithSignature("ownerOf(uint256)", tokenId)
                : abi.encodeWithSignature("balanceOf(address,uint256)", owner, tokenId)
        );
        if (!ok || ret.length != 32) return false;
        uint256 answer = abi.decode(ret, (uint256));
        return kind == LibVaipakam.AssetType.ERC721 ? answer == uint256(uint160(owner)) : amount != 0 && answer >= amount;
    }
}
