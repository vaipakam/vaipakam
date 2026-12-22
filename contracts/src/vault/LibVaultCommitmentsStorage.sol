// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibVaultCommitmentsStorage
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — what a vault records of its owner's
 *         commitments (VaultOutflowPolicyDesign §3.7.1, §3.7.2 item 2): which
 *         commitments have been used or revoked.
 * @dev    Lives in each vault's OWN storage (a BeaconProxy), at an ERC-7201
 *         namespace, so the vault's sequential layout is untouched. Written
 *         ONLY by `VaultCommitments`, the code every vault delegatecalls for
 *         these steps. APPEND-ONLY, like every layout that survives a code
 *         change.
 */
library LibVaultCommitmentsStorage {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.commitments.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0x7193bc787bfb97e4b08aa4c3f2dfb00794dcd4ccffaa2253d65a5a4d9391a400;

    /// @notice Reserved, never written yet: an NFT the owner sent to this
    ///         vault naming a commitment (§3.7.1), the token contract, the id
    ///         and how many arrived.
    struct NftSend {
        address asset;
        uint256 tokenId;
        uint256 amount;
    }

    struct Layout {
        /// @notice A commitment already used to record a step, or revoked by
        ///         the owner. Either way it can never be used again.
        mapping(bytes32 commitment => bool) used;
        /// @notice Reserved for the owner's own NFT send (B3 part 3): nothing
        ///         writes or reads it yet. The NFT that the send named each
        ///         commitment with, kept per reporting token contract: a contract that
        ///         calls the receive hook itself writes only under its own
        ///         address, so it can never replace or pre-empt the record of
        ///         another collection's send. It authorizes that commitment
        ///         once, for that token and amount only.
        mapping(bytes32 commitment => mapping(address asset => NftSend)) nftSend;
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }
}
