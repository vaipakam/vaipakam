// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev The VPFI hard supply cap (230M VPFI), stated once. The canonical
///      token's `TOTAL_SUPPLY_CAP` is this value, and the reward mesh bounds a
///      chain's daily recycled attribution by it (#2045).
uint256 constant VPFI_TOTAL_SUPPLY_CAP = 230_000_000 ether;

/**
 * @title IVPFIToken
 * @author Vaipakam Developer Team
 * @notice External interface for the Vaipakam DeFi Token (VPFI) on the
 *         canonical chain (Base mainnet / Base Sepolia testnet).
 * @dev Phase 1 tokenomics — see docs/TokenomicsTechSpec.md. The live
 *      canonical implementation at contracts/src/token/VPFIToken.sol is
 *      a UUPS upgradeable ERC20 (Capped + Burnable + Pausable +
 *      Ownable2Step) deployed behind an ERC1967Proxy, matching the
 *      project policy that contracts outside the Diamond are UUPS
 *      upgradeable (cf. VaipakamVaultImplementation).
 *
 *      Cross-chain semantics: this interface describes the CANONICAL
 *      token, which is paired with a CCIP `LockReleaseTokenPool`. On
 *      mirror chains (Polygon / Arbitrum / Optimism / Ethereum
 *      mainnet + Sepolia testnet) the token is `VPFIMirrorToken`, a
 *      Chainlink CCIP CCT (Cross-Chain Token) paired with a
 *      `BurnMintTokenPool` which implements only the IERC20 subset — no
 *      `mint()` / `minter()` / `TOTAL_SUPPLY_CAP()` surface, because
 *      supply on mirror chains flows in exclusively via the CCIP CCT
 *      token-pool lane and the global cap is enforced by the canonical
 *      lock/release backing. Callers needing cross-chain-safe reads should go through
 *      VPFITokenFacet's view functions rather than binding to this
 *      interface directly on mirror deployments.
 */
interface IVPFIToken is IERC20 {
    // ─── Events ──────────────────────────────────────────────────────────────

    /// @notice Emitted whenever the privileged minter address is rotated.
    /// @param previousMinter The minter immediately prior to this change.
    /// @param newMinter      The minter effective after this change.
    /// @custom:event-category informational/config
    event MinterUpdated(address indexed previousMinter, address indexed newMinter);

    /// @notice Emitted for every successful `mint(...)` call.
    /// @dev ERC20 itself emits Transfer(address(0), to, amount); this event
    ///      exists so indexers can filter mint events without scanning all
    ///      transfers from the zero address.
    /// @custom:event-category state-change/vault-mutation
    event Minted(address indexed to, uint256 amount);

    // ─── Errors ──────────────────────────────────────────────────────────────

    /// @notice Caller of `mint(...)` is not the current minter.
    error NotMinter();

    // ─── Mint / Minter Management ────────────────────────────────────────────

    /// @notice Mint `amount` VPFI to `to`. Caller must equal `minter()`.
    /// @dev Reverts with NotMinter if the caller is not the configured
    ///      minter, with InvalidAddress on zero `to`, InvalidAmount on zero
    ///      `amount`, ERC20ExceededCap on cap breach, and EnforcedPause when
    ///      the contract is paused.
    function mint(address to, uint256 amount) external;

    /// @notice Set a new minter. Owner-only.
    /// @dev The owner is expected to be a Gnosis Safe with timelock, and the
    ///      minter is expected to be the TreasuryFacet (or a dedicated
    ///      distributor contract). Reverts with InvalidAddress on zero.
    function setMinter(address newMinter) external;

    /// @notice The address currently authorized to call `mint(...)`.
    function minter() external view returns (address);

    // ─── Supply Constants ────────────────────────────────────────────────────

    /// @notice Hard cap on total supply across all mints.
    /// @return 230_000_000 * 1e18.
    // forge-lint: disable-next-line(mixed-case-function)
    function TOTAL_SUPPLY_CAP() external view returns (uint256);

    /// @notice Initial one-time mint at deployment (10% of cap).
    /// @return 23_000_000 * 1e18.
    // forge-lint: disable-next-line(mixed-case-function)
    function INITIAL_MINT() external view returns (uint256);
}
