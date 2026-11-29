// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibVaultCommitmentTypes
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — the one source of what an owner commits to
 *         (VaultOutflowPolicyDesign §3.7.1, §3.7.2 item 2). The vault code,
 *         the Diamond and the apps' signer all read the type hashes here, so
 *         the typed data a wallet shows is exactly what the vault enforces.
 *
 *         Every commitment is EIP-712 typed data in the vault's own domain
 *         ("Vaipakam Vault", "1", the chain, the vault's address). Every kind
 *         starts with the same five fields, the HEADER:
 *           uint256 nonce     a free salt: a commitment is used once by its
 *                             hash, so nonces have no order;
 *           uint256 deadline  the last second the commitment may be used;
 *           address asset     what the commitment sets aside (or the zero
 *                             address where it sets nothing aside);
 *           uint256 tokenId   its id (0 for an ERC-20);
 *           uint256 amount    how much (0 where nothing is set aside).
 *         The kind's own fields follow. Every field is a static 32-byte word,
 *         so a commitment's ABI encoding IS its EIP-712 data encoding, and
 *         its struct hash is `keccak256(typeHash ‖ terms)`.
 * @dev    Pure. The kinds are numbered; a number is never reused for another
 *         type. Part 2a ships the mechanics and the TEST kind; the opening
 *         kinds (posting, accepting, the lending mandate, the reserves, the
 *         due-date plan and the refinance request) are added with the
 *         openings that use them.
 */
library LibVaultCommitmentTypes {
    /// @notice Words in the header every kind starts with.
    uint256 internal constant HEADER_WORDS = 5;

    /// @notice Kind 0 is never valid, so an unset kind refuses.
    uint8 internal constant KIND_NONE = 0;
    /// @notice A header-only commitment: sets aside `amount` of the asset and
    ///         nothing else. Used by the mechanics' tests and by nothing in
    ///         production.
    uint8 internal constant KIND_SET_ASIDE = 1;

    bytes32 internal constant SET_ASIDE_TYPEHASH = keccak256(
        "SetAside(uint256 nonce,uint256 deadline,address asset,uint256 tokenId,uint256 amount)"
    );

    /// @notice The Permit2 witness type string for each kind: the kind's own
    ///         type, named in the witness slot, then Permit2's
    ///         `TokenPermissions`, in EIP-712's alphabetical order.
    string internal constant SET_ASIDE_WITNESS =
        "SetAside witness)SetAside(uint256 nonce,uint256 deadline,address asset,uint256 tokenId,uint256 amount)TokenPermissions(address token,uint256 amount)";

    /// @notice An unknown kind.
    error CommitmentKindUnknown(uint8 kind);
    /// @notice Terms that are not the header plus the kind's own words.
    error CommitmentTermsMalformed(uint8 kind, uint256 length);

    /// @notice The EIP-712 type hash of `kind`, and how many 32-byte words its
    ///         terms carry.
    function typeOf(uint8 kind) internal pure returns (bytes32 typeHash, uint256 words) {
        if (kind == KIND_SET_ASIDE) return (SET_ASIDE_TYPEHASH, HEADER_WORDS);
        revert CommitmentKindUnknown(kind);
    }

    /// @notice The Permit2 witness type string of `kind`.
    function witnessOf(uint8 kind) internal pure returns (string memory) {
        if (kind == KIND_SET_ASIDE) return SET_ASIDE_WITNESS;
        revert CommitmentKindUnknown(kind);
    }

    /// @notice The EIP-712 struct hash of a commitment of `kind` with `terms`
    ///         (its ABI encoding), after checking the terms' length.
    function structHash(uint8 kind, bytes memory terms) internal pure returns (bytes32) {
        (bytes32 typeHash, uint256 words) = typeOf(kind);
        if (terms.length != words * 32) revert CommitmentTermsMalformed(kind, terms.length);
        return keccak256(bytes.concat(typeHash, terms));
    }

    /// @notice The header of `terms`, already length-checked by {structHash}.
    function header(bytes memory terms)
        internal
        pure
        returns (uint256 nonce, uint256 deadline, address asset, uint256 tokenId, uint256 amount)
    {
        (nonce, deadline, asset, tokenId, amount) = abi.decode(terms, (uint256, uint256, address, uint256, uint256));
    }
}
