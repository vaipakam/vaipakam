// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IPriceGuardConfig
 * @author Vaipakam Developer Team
 * @notice What every contract that runs over a {PriceGuard}'s storage shares:
 *         the price version, and the settings the Diamond reads for its own
 *         rules. {IPriceGuard} adds the price reads and their errors; callers
 *         use that one.
 */
interface IPriceGuardConfig {

    // ─── Price versions (#3437) ───────────────────────────────────────────
    //
    // A price version is the guard's config epoch together with the feed
    // registry's epoch.

    /// @notice The current price version: the one a new loan takes.
    function priceVersion() external view returns (uint64 guardEpoch, uint64 registryEpoch);

    /// @notice #3987 — a stamp that changes whenever an answer of the guard
    ///         may change other than by an outside source moving: the guard
    ///         epoch, the registry epoch and the guard's write count. A
    ///         reader that keeps an answer for the rest of a transaction
    ///         keeps it with this stamp and uses it only while the stamp is
    ///         unchanged.
    function answerStamp() external view returns (uint256 stamp);

    /// @notice The lowest price version the guard still answers (#3437): a
    ///         read is refused when its guard epoch is below `guardEpoch`, or
    ///         when its registry is `registry` and its registry epoch is below
    ///         `registryEpoch`. All zero while nothing is retired.
    function priceFloor() external view returns (uint64 guardEpoch, address registry, uint64 registryEpoch);

    /// @notice Whether `asset` is priced from an exchange rate at the current
    ///         version (#3683). Such a token may be collateral only, never
    ///         the lending asset.
    function isRatePriced(address asset) external view returns (bool);

    // ─── Config the Diamond reads for its own rules (#3272 part 2) ───────
    //
    // The liquidity classification stays in the Diamond, and routes its pool
    // probes over WETH and sizes them with the ETH reference feed. It reads
    // those from here, so the guard is the one place they are set.

    /// @notice The numeraire's Chainlink denominator, fixed at construction.
    function NUMERAIRE_DENOMINATOR() external view returns (address);

    /// @notice The numeraire's lower-case ASCII symbol (`"usd"`), fixed at
    ///         construction. The unit of every numeraire-denominated
    ///         threshold the Diamond holds.
    function NUMERAIRE_SYMBOL() external view returns (bytes32);

    /// @notice The denominator asset prices are read in before any pivot,
    ///         fixed at construction (the numeraire's own on retail).
    function PAD_DENOMINATOR() external view returns (address);

    /// @notice The Chainlink ETH denominator, fixed at construction.
    function ETH_DENOMINATOR() external view returns (address);

    /// @notice The chain's feed registry; zero while unset.
    function feedRegistry() external view returns (address);

    /// @notice The chain's WETH, priced from the ETH reference feed; zero
    ///         while unset.
    function weth() external view returns (address);

    /// @notice `asset`'s direct asset/<numeraire> feed, read before the PAD
    ///         pivot on an industrial guard; zero while unset, and never set
    ///         on a retail guard. The route rule is {LibPriceRoute}.
    function assetDirectFeed(address asset) external view returns (address);

    /// @notice The ETH/<numeraire> feed; zero while unset.
    function ethNumeraireFeed() external view returns (address);

    /// @notice The L2 sequencer uptime feed; zero on an L1.
    function sequencerFeed() external view returns (address);
}
