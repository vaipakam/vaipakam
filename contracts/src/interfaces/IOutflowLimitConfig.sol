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
    /// @param lastWait       The longest further wait of a held withdrawal,
    ///                       in seconds after its own release time. Kept in
    ///                       the withdrawal's row when it is made.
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
        uint64 lastWait;
    }

    /// @notice The two rooms one ERC-20 may have in its own units, on top of
    ///         those in the unit of account: what one vault, and all vaults
    ///         together, may send of it to wallets when full, and the seconds
    ///         each takes to refill from empty. All zero = the asset has none.
    struct UnitRoom {
        uint128 vaultCap;
        uint64 vaultRefill;
        uint128 platformCap;
        uint64 platformRefill;
    }

    /// @notice The rooms of `asset` in its own units, all zero for none.
    function unitRoom(address asset) external view returns (UnitRoom memory);

    /// @notice Every live setting.
    function limits() external view returns (Limits memory);

    /// @notice How many trusted withdrawal addresses one vault may hold.
    function trustedMost() external view returns (uint64);
}
