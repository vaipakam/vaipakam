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
 *         ONLY by `VaultCommitments` and `VaultNftArrival`, the code every
 *         vault delegatecalls for these steps. APPEND-ONLY, like every layout
 *         that survives a code change.
 */
library LibVaultCommitmentsStorage {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.commitments.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0x7193bc787bfb97e4b08aa4c3f2dfb00794dcd4ccffaa2253d65a5a4d9391a400;

    /// @notice An NFT the owner sent to this vault naming a commitment
    ///         (§3.7.1): the token contract, the id, how many arrived, and
    ///         how often that id had left this vault when it arrived
    ///         (`nftExits`). The naming counts only while that figure stands,
    ///         so it lapses when the owner takes the token back.
    struct NftSend {
        address asset;
        uint256 tokenId;
        uint256 amount;
        uint256 exits;
    }

    struct Layout {
        /// @notice A commitment already used to record a step, or revoked by
        ///         the owner. Either way it can never be used again.
        mapping(bytes32 commitment => bool) used;
        /// @notice The NFT the owner's own send named each commitment with
        ///         (VLT-182), kept per reporting token contract: a contract that
        ///         calls the receive hook itself writes only under its own
        ///         address, so it can never replace or pre-empt the record of
        ///         another collection's send. It authorizes that commitment
        ///         once, for that token and amount only.
        mapping(bytes32 commitment => mapping(address asset => NftSend)) nftSend;
        /// @notice How often units of an NFT id have left this vault, or were
        ///         approved to leave it.
        mapping(address asset => mapping(uint256 tokenId => uint256)) nftExits;
    }

    /// @notice Units of `asset` #`tokenId` leave this vault, or are approved to.
    function noteExit(address asset, uint256 tokenId) internal {
        unchecked {
            ++layout().nftExits[asset][tokenId];
        }
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }
}
