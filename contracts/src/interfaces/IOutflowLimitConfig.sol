// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IOutflowLimitConfig
 * @author Vaipakam Developer Team
 * @notice The read the Diamond makes of the outflow limit settings (#3206):
 *         every live value in one call. The settings live in the standalone
 *         `OutflowLimitConfig`, named by the protocol registry's
 *         `OUTFLOW_LIMIT` pointer, so no facet can change them.
 */
interface IOutflowLimitConfig {
    /// @notice The live settings. Every value is in the unit of account,
    ///         1e18-scaled, except the times.
    /// @param threshold      A vault's valued withdrawals to a wallet in the
    ///                       trailing 24 hours, plus its queued withdrawals,
    ///                       above which a withdrawal waits {delay}.
    /// @param delay          How long such a withdrawal waits, in seconds.
    /// @param vaultCap       The room one vault has for one asset when full.
    /// @param vaultRefill    Seconds for that room to refill from empty.
    /// @param platformCap    The room all vaults together have for one asset.
    /// @param platformRefill Seconds for the platform room to refill from empty.
    /// @param nftCap         How many NFTs (one per token id withdrawn) one
    ///                       vault may send to a wallet when its count is full.
    /// @param nftRefill      Seconds for that count to refill from empty.
    /// @param numeraire      The unit of account the values are stated in
    ///                       (the price guard's `NUMERAIRE_SYMBOL`).
    struct Limits {
        uint256 threshold;
        uint64 delay;
        uint128 vaultCap;
        uint64 vaultRefill;
        uint128 platformCap;
        uint64 platformRefill;
        uint64 nftCap;
        uint64 nftRefill;
        bytes32 numeraire;
    }

    /// @notice Every live setting.
    function limits() external view returns (Limits memory);
}
