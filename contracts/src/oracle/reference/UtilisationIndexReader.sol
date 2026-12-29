// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IRateSourceReader} from "../../interfaces/IRateSourceReader.sol";
import {LibSafeRead} from "../LibSafeRead.sol";

/// @dev The read surface of a single-asset market that prices borrowing by
///      its utilisation.
interface IUtilisationMarket {
    function baseToken() external view returns (address);
    function getUtilization() external view returns (uint256);
    function getBorrowRate(uint256 utilization) external view returns (uint64);
    /// @dev The booked totals, eight words: supply index, borrow index, two
    ///      tracking indexes, supplied and borrowed principal, the time of
    ///      the last booking, pause flags.
    function totalsBasic()
        external
        view
        returns (uint64, uint64, uint64, uint64, uint104, uint104, uint40, uint8);
    /// @dev All debt as of now, with the interest since the last booking.
    function totalBorrow() external view returns (uint256);
}

/**
 * @title  UtilisationIndexReader
 * @author Vaipakam Developer Team
 * @notice Reader shape 2 for the rate reference (#3337 part 1,
 *         `RateReferenceDesign.md` section 3): a single-asset market that
 *         books a borrowing index scaled by 1e15 and charges, since that
 *         booking, a rate per second (1e18-scaled) set by its utilisation.
 *         The reader adds that unbooked part the way the market itself does
 *         at its next booking. No owner, no settings.
 * @dev    The market lends one asset, its `baseToken`; a binding whose asset
 *         is not that token reads as failed, as does `marketAssetId` other
 *         than zero, a revert or a reply of another shape. Each read is the
 *         price guard's safe read ({LibSafeRead}): a fixed bound, the reply
 *         taken only at its exact length and range, so an answer of another
 *         shape is a failed read and never a revert.
 *
 *         The second getter is `totalBorrow()`: all debt as of now, which
 *         must be the borrowed principal of the totals times the index.
 */
contract UtilisationIndexReader is IRateSourceReader {
    /// @notice The scale of the market's index, and the index it starts at.
    uint256 public constant INDEX_SCALE = 1e15;
    /// @notice The gas each of the market's four reads is handed. All four
    ///         fit the rate reference's bound for one source.
    uint256 public constant MARKET_READ_GAS = 30_000;
    /// @dev The length of the totals record.
    uint256 private constant TOTALS_LEN = 8 * 32;

    /// @inheritdoc IRateSourceReader
    function readIndex(address asset, address market, bytes32 marketAssetId)
        external
        view
        returns (bool ok, uint256 index)
    {
        if (marketAssetId != bytes32(0)) return (false, 0);
        (bool read, address base) =
            LibSafeRead.addressWord(market, abi.encodeCall(IUtilisationMarket.baseToken, ()), MARKET_READ_GAS);
        if (!read || base != asset) return (false, 0);
        uint256 booked;
        uint256 since;
        (read, booked,, since) = _totals(market);
        if (!read) return (false, 0);
        if (since == block.timestamp) return (true, booked);
        uint256 u;
        (read, u) = LibSafeRead.uintWord(market, abi.encodeCall(IUtilisationMarket.getUtilization, ()), MARKET_READ_GAS, 256);
        if (!read) return (false, 0);
        uint256 perSecond;
        (read, perSecond) =
            LibSafeRead.uintWord(market, abi.encodeCall(IUtilisationMarket.getBorrowRate, (u)), MARKET_READ_GAS, 64);
        if (!read) return (false, 0);
        // No overflow: 64 bits each for the index and the rate, 40 for the time.
        return (true, booked + (booked * perSecond * (block.timestamp - since)) / 1e18);
    }

    /// @inheritdoc IRateSourceReader
    function confirmsIndex(address, address market, bytes32 marketAssetId, uint256 index)
        external
        view
        returns (bool)
    {
        if (marketAssetId != bytes32(0)) return false;
        (bool read,, uint256 principal,) = _totals(market);
        // A market nobody owes cannot bear its index out.
        if (!read || principal == 0 || index > type(uint128).max) return false;
        uint256 debt;
        (read, debt) = LibSafeRead.uintWord(market, abi.encodeCall(IUtilisationMarket.totalBorrow, ()), MARKET_READ_GAS, 256);
        // The market rounds a debt up or down by one unit.
        uint256 stated = (principal * index) / INDEX_SCALE;
        return read && (debt > stated ? debt - stated : stated - debt) <= 1;
    }

    /// @dev The booked borrow index, the borrowed principal it applies to and
    ///      the time of the booking. An index below its start or a booking in
    ///      the future is no answer.
    function _totals(address market) private view returns (bool ok, uint256 booked, uint256 principal, uint256 since) {
        bytes memory ret;
        (ok, ret) = LibSafeRead.read(market, abi.encodeCall(IUtilisationMarket.totalsBasic, ()), MARKET_READ_GAS, TOTALS_LEN);
        if (!ok) return (false, 0, 0, 0);
        bool a;
        bool b;
        (ok, booked) = LibSafeRead.asUint(ret, 1, 64);
        (a, principal) = LibSafeRead.asUint(ret, 5, 104);
        (b, since) = LibSafeRead.asUint(ret, 6, 40);
        ok = ok && a && b && booked >= INDEX_SCALE && since <= block.timestamp;
    }
}
