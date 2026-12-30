// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title  IPastFeeds
 * @author Vaipakam Developer Team
 * @notice The price guard's answer to one question: from which feeds, and
 *         under which limits, may an asset's price at a past moment be read
 *         back (PRC-664)? The guard names them by the route it prices the
 *         asset on now and by its own settings, so a past price is never
 *         taken from a source, or at an age, the guard would not price from.
 */
interface IPastFeeds {
    /// @notice A feed and the limits its answers are held to.
    /// @param feed         The feed; zero when there is none.
    /// @param decimals     The feed's decimals.
    /// @param maxAge       The oldest an answer inside the peg may be, in
    ///                     seconds.
    /// @param maxAgeOffPeg The oldest any other answer may be, in seconds.
    /// @param minAnswer    The least answer that counts; 0 = no floor.
    /// @param pegLow       The lowest answer inside the peg.
    /// @param pegHigh      The highest answer inside the peg; 0 = no peg
    ///                     applies to this feed.
    struct PastFeed {
        address feed;
        uint8 decimals;
        uint40 maxAge;
        uint40 maxAgeOffPeg;
        int256 minAnswer;
        int256 pegLow;
        int256 pegHigh;
    }

    /// @notice The feeds behind `asset`'s price. `own` alone when the asset is
    ///         priced from one feed; with `eth`, the price is `own` (in ETH)
    ///         times `eth`. Both empty when a past price of the asset can't be
    ///         read back: it has no feed, it is priced through an exchange
    ///         rate, or its price rests on more than these.
    /// @dev    Refused by name when a source the guard needs for the answer
    ///         can't be read, so a failed read never says "no feed".
    function pastFeeds(address asset) external view returns (PastFeed memory own, PastFeed memory eth);
}
