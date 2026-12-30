// src/libraries/LibAutoList.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibAutoList
 * @author Vaipakam Developer Team
 * @notice The arithmetic the grace-period NFT sale (#3334) shares with the
 *         listings it replaces: the least a sale ends at, and what a recorded
 *         marketplace order asks at a given second. Pure, so it is tested by
 *         itself.
 */
library LibAutoList {
    /// @notice The least an ask may end at: what a repayment owes, raised by
    ///         the listing buffer.
    /// @dev    The same arithmetic as the listing facet's own floor check, so a
    ///         listing the borrower side posts at the floor and the end of the
    ///         sale are the same figure. The buffer's setter bounds it, so the
    ///         sum cannot overflow.
    /// @param floor     What a repayment owes now, treasury share included.
    /// @param bufferBps The configured listing buffer.
    function askAtFloor(uint256 floor, uint256 bufferBps) internal pure returns (uint256) {
        return (floor * (10_000 + bufferBps)) / 10_000;
    }

    /// @notice What an order that goes evenly from `start` to `end` asks at
    ///         `nowTs`, rounded up exactly as Seaport rounds a payment.
    ///         A fixed price passes the same figure twice.
    function proceedsAt(uint256 start, uint256 end, uint256 startTime, uint256 auctionEndTime, uint256 nowTs)
        internal
        pure
        returns (uint256)
    {
        if (start == end || nowTs <= startTime) return start;
        if (nowTs >= auctionEndTime) return end;
        uint256 duration = auctionEndTime - startTime;
        uint256 elapsed = nowTs - startTime;
        uint256 total = start * (duration - elapsed) + end * elapsed;
        return (total + duration - 1) / duration;
    }
}
