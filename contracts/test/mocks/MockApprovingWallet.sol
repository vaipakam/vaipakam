// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @dev A contract wallet that approves digests in its own state (the
///      ERC-1271 "pre-approved hash" style): it answers the magic value for an
///      approved digest with an EMPTY signature, and refuses anything else. It
///      can also run calls in its own name, so a test can drive a batch (the
///      vault's `authorize`, then the accept) from one wallet transaction.
contract MockApprovingWallet {
    bytes4 internal constant MAGIC = 0x1626ba7e;

    mapping(bytes32 digest => bool) public approved;

    function approveDigest(bytes32 digest) external {
        approved[digest] = true;
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        return approved[digest] && signature.length == 0 ? MAGIC : bytes4(0xffffffff);
    }

    /// @dev Runs `calls` in order as this wallet, bubbling the first revert.
    function batch(address[] calldata targets, bytes[] calldata calls) external returns (bytes[] memory out) {
        out = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory ret) = targets[i].call(calls[i]);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
            out[i] = ret;
        }
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }
}
