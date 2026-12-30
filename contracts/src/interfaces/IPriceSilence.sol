// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IPriceSilence
 * @author Vaipakam Developer Team
 * @notice The {PriceGuard}'s record that a source of an asset's price has
 *         stopped answering (#3640, PRC-353, PRC-357). The guard keeps the
 *         one copy; the Diamond and every vault read it here. It is kept by
 *         the source: it stands for every asset and every price version that
 *         names that source, and a change of any other setting leaves it.
 *
 *         A second record is kept by the asset: the guard vouches for no
 *         price of it, whatever the reason (a source that is refused for
 *         good, sources that disagree, a stop, no source at all, a token
 *         whose decimals can't be read). It has a much longer wait of its
 *         own, and the first price the guard vouches for ends it.
 * @dev    A record of a source is about the source itself, never about the
 *         guard's opinion of its answers: sources that disagree, a missing
 *         confirming reading, a mute and an outage of the network make none.
 *         A confirming reading that is missing never makes a record of the
 *         asset either: the look is refused until one is brought.
 */
interface IPriceSilence {
    /// @notice A record that a source of `asset`, as one price version routes
    ///         it, gives no answer, or that the guard vouches for no price of
    ///         `asset`. Every field is zero when none stands.
    /// @param recordedAt    When it was recorded.
    /// @param confirmedAt   When it was confirmed; 0 until then.
    /// @param countedFor    Seconds since `recordedAt`, outages of the network
    ///                      and their recovery windows left out. The guard
    ///                      can't see a pause of the platform.
    /// @param waitFor       The wait before the source counts as ended, in
    ///                      seconds, as it was when recorded.
    /// @param saleFor       The last sale's length in seconds, as it was when
    ///                      recorded.
    /// @param source        The source that gives no answer; zero for a
    ///                      record of the asset itself.
    /// @param ended         The record is confirmed, the source has not
    ///                      answered since, the network's sequencer is up,
    ///                      and the guard vouches for no price of the asset
    ///                      now, neither at this version nor at the version
    ///                      in force. A token whose decimals can't be read
    ///                      has no price that is vouched for.
    /// @param halvings      How often the last sale's price halves in its
    ///                      first third, as it was when recorded.
    struct SilenceRecord {
        uint64 recordedAt;
        uint64 confirmedAt;
        uint64 countedFor;
        uint32 waitFor;
        uint32 saleFor;
        address source;
        bool ended;
        uint8 halvings;
    }

    /// @notice No source of the asset is silent and the guard vouches for a
    ///         price of it, or no record of it stands.
    error NoSilence(address asset);
    /// @notice The record has not stood for its whole wait yet.
    error SilenceWaitNotOver(address asset, uint256 counted, uint256 waitFor);
    /// @notice The record is confirmed already.
    error SilenceAlreadyConfirmed(address asset);
    /// @notice The source gives no time now, so its silence may be noted or
    ///         confirmed only by a transaction sent straight to the guard.
    error SilenceNeedsOwnCall(address asset);

    /// @notice The record that stands for a source of `asset` at a price
    ///         version: a confirmed one before others, one of a source before
    ///         the asset's own, and the oldest of two alike. `ended` is worked
    ///         out in the call, never stored. A read that finds too little
    ///         gas reverts, and so does one at an unknown or retired version,
    ///         or one that lacks a confirming reading its caller should bring.
    function silenceRecord(address asset, uint64 guardEpoch, uint64 registryEpoch)
        external
        view
        returns (SilenceRecord memory);

    /// @notice Look at every source of `asset` at a price version, and at
    ///         whether the guard vouches for a price of it now, and record
    ///         what is found, one event for each: a new record, a further
    ///         sighting, or the end of a record. Anyone may call. A source is
    ///         never named by the caller. Refused when nothing is found.
    function noteSilence(address asset, uint64 guardEpoch, uint64 registryEpoch) external;

    /// @notice Confirm a record that has stood for its whole wait, the one
    ///         with the least of it left. Anyone may
    ///         call. Refused when the source has answered since, or when the
    ///         guard vouches for a price at that version or at the one in
    ///         force.
    function confirmSilence(address asset, uint64 guardEpoch, uint64 registryEpoch) external;
}
