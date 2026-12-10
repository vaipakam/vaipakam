// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  RegistryKeys
 * @author Vaipakam Developer Team
 * @notice The names of the entries {ProtocolRegistry} holds. A key names
 *         either a single pointer or a membership set, and no name is used
 *         for both. Adding an entry is adding a constant here, never a change to
 *         the registry's code.
 */
library RegistryKeys {
    /// @notice Pointer: the standalone price guard every price read goes
    ///         through, on the Diamond and in every vault (#3272).
    bytes32 internal constant PRICE_GUARD = keccak256("vaipakam.registry.priceGuard");

    /// @notice Pointer: the standalone rate reference, the per-asset market
    ///         borrowing rate, its index, the averaged reads and the term
    ///         average (#3337 part 1, #3713). Unset on a chain that has none:
    ///         a market-linked limit is then refused and no rate is checked
    ///         against a band.
    bytes32 internal constant RATE_REFERENCE = keccak256("vaipakam.registry.rateReference");

    // #3569 — the TREASURY pointer is retired. The treasury is written in
    // one place only, the vault code's immutable `TREASURY` (#3431), which
    // the Diamond reads through `LibTreasury`; a registry copy could only
    // disagree with it.

    // #3391 — three keys are retired (one went with the platform's own
    // lending vault, #4137; SWAP_ADAPTERS and CONDUITS). Since #3431 ("check
    // outcomes, not identities") the vault reads no registry: the order
    // protocol and the default conduit are constants
    // of the vault code, a swap-out is bounded by its own max-in and min-out,
    // and the Diamond keeps its swap adapters in its own storage. A key that
    // nothing reads would only invite a seeding nobody checks.

    /// @notice Pointer: the withdrawal limit settings, `OutflowLimitConfig`
    ///         (#3206). Every withdrawal to a wallet reads it; a Diamond whose
    ///         registry names none refuses withdrawals rather than paying
    ///         them unlimited.
    bytes32 internal constant OUTFLOW_LIMIT = keccak256("vaipakam.registry.outflowLimit");
}
