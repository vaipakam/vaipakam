// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IPriceGuard
 * @author Vaipakam Developer Team
 * @notice The read surface of {PriceGuard} (#3272): the one price source the
 *         Diamond and every vault read. The Diamond finds it through the
 *         `ProtocolRegistry` pointer `RegistryKeys.PRICE_GUARD`; a vault never
 *         reads a mutable registry (#3431), so it holds the address in its
 *         own code (#3268).
 * @dev    The errors are the ones the Diamond's oracle has always raised, with
 *         the same names and parameters, so their selectors are unchanged and
 *         a caller that reads a refusal by selector reads it the same way.
 */
interface IPriceGuard {
    /// @notice What a price read found. `Priced`: a price every rule accepts.
    ///         `Unavailable`: no price, because the settings name no source
    ///         for the asset. `Divergent`: a price the guard does not trust
    ///         (#666, #4003): the sources contradict, or a source the read
    ///         relies on failed to answer, answered in another shape, is
    ///         stale or reads zero, or the sequencer is down. A distrusted
    ///         price is never read as a missing one.
    enum PriceStatus {
        Priced,
        Unavailable,
        Divergent
    }

    error NoPriceFeed();
    error StalePriceData();
    error ZeroPrice(address asset);
    error OraclePriceDivergence();
    /// @notice A counting cross-check reading differs from the primary answer
    ///         by more than the tolerance (#4009): a distrusted price. Names
    ///         the asset the read was for.
    error OracleCrossCheckDivergence(
        address asset,
        uint256 chainlinkPrice,
        uint256 pythPrice,
        uint256 deviationBps,
        uint256 maxDeviationBps
    );
    /// @notice The cross-check is set for `asset`, its primary answer is
    ///         older than the general limit, and no counting reading confirms
    ///         it (#4009, PRC-112): a distrusted price of the unconfirmed kind,
    ///         never a missing one. Bring a fresh reading of `feedId` to the
    ///         cross-check source and try again.
    error CrossCheckReadingNeeded(address asset, bytes32 feedId);
    error SequencerDown();
    error SequencerGracePeriod();
    /// @notice The network reports its sequencer's state and the feed could
    ///         not be read at its full bound (#4003): the guard vouches for
    ///         no price until it can be read again.
    error SequencerUnreadable();
    error PadNumeraireRateUnavailable();
    /// @notice A rate-priced token's price is distrusted (#3683): its rate
    ///         source is muted, or its rate fell past the binding's bound and
    ///         the new level is not confirmed yet. Read as a distrusted
    ///         price, never as a missing one.
    error RatePriceDistrusted(address token);
    /// @notice The price version does not exist on this guard (#3437).
    error UnknownPriceVersion(uint64 guardEpoch, uint64 registryEpoch);
    /// @notice The price version is below the guard's floor (#3437): it was
    ///         retired, and no read is answered at it.
    error PriceVersionRetired(uint64 guardEpoch, uint64 registryEpoch);

    /// @notice The asset's numeraire price and its decimals. Reverts with one
    ///         of the errors above when no accepted price exists.
    function getAssetPrice(address asset) external view returns (uint256 price, uint8 decimals);

    /// @notice {getAssetPrice} as a status, never reverting.
    function getAssetPriceStatus(address asset)
        external
        view
        returns (PriceStatus status, uint256 price, uint8 decimals);

    /// @notice {getAssetPrice} as a success flag, never reverting. `ok` is
    ///         false for a missing and for a distrusted price alike.
    function tryGetAssetPrice(address asset) external view returns (bool ok, uint256 price, uint8 decimals);

    /// @notice The live secondary sources for `asset`, split by whether each
    ///         agrees with the primary, as the quorum counts them: a muted
    ///         source's agreement is not counted, its disagreement is.
    ///         Reverts only when the primary read does.
    function countLiveSecondaryOracleFeeds(address asset)
        external
        view
        returns (uint8 agreeing, uint8 disagreeing);

    /// @notice Whether the L2 sequencer is up and past its grace period. True
    ///         when no sequencer feed is configured (an L1); false while the
    ///         feed cannot be read (#4003).
    function sequencerHealthy() external view returns (bool);

    /// @notice Whether a record of the sequencer's state now would close an
    ///         unreadable-sequencer episode: one is open for the current feed
    ///         and the feed reads up (#4003).
    function sequencerRecoveryPending() external view returns (bool);

    /// @notice Record the sequencer's state (#4003). Permissionless. A failed
    ///         read of the feed at its full bound opens an unreadable episode
    ///         when none is open; the first good read after closes it. A
    ///         caller that cannot hand the read its bound is refused
    ///         {LibSafeRead.PriceReadOutOfGas} and records nothing.
    function recordSequencerState() external returns (uint8 finding);

    /// @notice #3410 — the latest L2 sequencer outage and its recovery
    ///         window, read from the uptime feed, for a caller that moves a
    ///         deadline out of an outage. `windowEnd` is the end of the
    ///         recovery grace ({sequencerHealthy} turns true there): the
    ///         recovery time plus the grace while the sequencer is up, now
    ///         plus the grace while it is down or the feed cannot be read.
    ///         `downAt` is when that outage began: the feed's previous round
    ///         while it is up, the current one while it is down. Where the
    ///         start cannot be read (no earlier round, a broken feed) it is
    ///         the recovery time, so only the recovery grace counts. Both are
    ///         zero when no feed is configured (an L1).
    ///         An unreadable-sequencer episode (#4003) counts as an outage
    ///         from its first recorded failure (from now while a failure is
    ///         not yet recorded) through the recovery grace after its first
    ///         recorded good read (now plus the grace until one is recorded),
    ///         and never past the first failure plus the guard's
    ///         `sequencerUnknownCap`. When it and the feed's own outage
    ///         overlap, the window spans both; otherwise the later one is
    ///         reported.
    function sequencerOutageWindow() external view returns (uint256 downAt, uint256 windowEnd);

    /// @notice The cross-check of one asset as the guard reads it now (#4009).
    struct CrossCheckState {
        bytes32 feedId; //            the source's id for the asset (0: not set)
        bool needed; //               a step on this answer is refused without a counting reading
        bool readingCounts; //        the newest reading is fresh, positive and sure of itself
        bool diverging; //            it counts and differs beyond the tolerance
        bool muted; //                the cross-check is muted for the asset (refuses no less, PRC-122)
        uint64 newestPublishTime; //  the newest reading the source holds (0: none read)
        uint64 readingMaxAge; //      how fresh a reading must be to count
        uint64 primaryUpdatedAt; //   the oldest update behind the primary answer
        uint256 primary; //           the primary answer
        uint256 reading; //           the reading, at the primary's scale (0: none)
        uint256 deviationBps; //      their difference
        uint64 waitNotedAt; //        the announced silence (0: none)
        uint64 waitOpensAt; //        a close-out may use the primary from here
        uint64 waitClosesAt; //       until here
        bool waitOpen; //             a close-out may use the primary now
        bool waitNoteable; //         {noteCrossCheckWait} would record a silence now
    }

    /// @notice {getAssetPrice} for a close-out (a liquidation, a time-based
    ///         default and the fallback split inside them, #4009): the same
    ///         answer, except that an answer refused only for a missing
    ///         cross-check reading stands while an announced silence of the
    ///         source is open ({CrossCheckState.waitOpen}).
    function getAssetPriceCloseOut(address asset) external view returns (uint256 price, uint8 decimals);

    /// @notice Whether a step on `asset`'s answer needs a cross-check reading
    ///         now (#4009): the source's id, how fresh a reading must be, and
    ///         the newest reading the source holds. Reverts as {getAssetPrice}
    ///         does when the primary cannot be read.
    function crossCheckNeeded(address asset)
        external
        view
        returns (bool needed, bytes32 feedId, uint64 maxAgeSec, uint64 newestPublishTime);

    /// @notice The whole cross-check of `asset` now; see {CrossCheckState}.
    function crossCheckState(address asset) external view returns (CrossCheckState memory);

    /// @notice One Chainlink answer judged by the guard's freshness rule,
    ///         never reverting: the rule the price read applies, for a caller
    ///         that reads a feed itself (the liquidity probe).
    function readFeed(address feed, bool allowStablePeg)
        external
        view
        returns (bool ok, uint256 price, uint8 decimals);

    // ─── As-of reads (#3437) ──────────────────────────────────────────────
    //
    // A price version is the guard's config epoch together with the feed
    // registry's epoch. Every read below answers with the settings that
    // version had. It reverts {UnknownPriceVersion} or {PriceVersionRetired}
    // before anything is read, also in the status and success-flag forms, so
    // a retired version can never read as a missing price.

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

    /// @notice {getAssetPrice} at a price version.
    function getAssetPriceAt(address asset, uint64 guardEpoch, uint64 registryEpoch)
        external
        view
        returns (uint256 price, uint8 decimals);

    /// @notice {getAssetPriceStatus} at a price version.
    function getAssetPriceStatusAt(address asset, uint64 guardEpoch, uint64 registryEpoch)
        external
        view
        returns (PriceStatus status, uint256 price, uint8 decimals);

    /// @notice {tryGetAssetPrice} at a price version.
    function tryGetAssetPriceAt(address asset, uint64 guardEpoch, uint64 registryEpoch)
        external
        view
        returns (bool ok, uint256 price, uint8 decimals);

    /// @notice The total time from `from` to `to` (never past now) inside
    ///         any sequencer outage window: every outage the uptime feed's
    ///         rounds show in that span and the unreadable-sequencer episode,
    ///         merged, each with its recovery window (#4404). Zero where the
    ///         network has no sequencer feed. The feed's rounds are read back
    ///         a bounded number; history in the span left unread counts as
    ///         outage, so the figure is never less than the true one.
    function sequencerOutageBetween(uint256 from, uint256 to) external view returns (uint256);

    /// @notice {sequencerOutageWindow} at a guard epoch (the uptime feed is
    ///         guard config; the registry plays no part).
    function sequencerOutageWindowAt(uint64 guardEpoch) external view returns (uint256 downAt, uint256 windowEnd);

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
