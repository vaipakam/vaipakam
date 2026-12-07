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
}

/**
 * @title  PerSecondUtilisationRateReader
 * @author Vaipakam Developer Team
 * @notice Reader shape 2 for the rate reference (#3337 part 1,
 *         `RateReferenceDesign.md` section 3): a single-asset market that
 *         reports a borrowing rate per second, 1e18-scaled, at its current
 *         utilisation. The reader multiplies by a 365-day year to give the
 *         simple annual rate. No owner, no settings.
 * @dev    The market lends one asset, its `baseToken`; a binding whose asset
 *         is not that token reads as failed, as does `marketAssetId` other
 *         than zero, a revert, a reply of another shape or a zero rate.
 *         Each read is the price guard's safe read ({LibSafeRead}): a fixed
 *         bound, the reply taken only at its exact length and range, so an
 *         answer of another shape is a failed read and never a revert.
 */
contract PerSecondUtilisationRateReader is IRateSourceReader {
    /// @notice The gas each of the market's three reads is handed. All three
    ///         fit the rate reference's bound for one source.
    uint256 public constant MARKET_READ_GAS = 35_000;

    /// @inheritdoc IRateSourceReader
    function readRate(address asset, address market, bytes32 marketAssetId)
        external
        view
        returns (bool ok, uint256 rate1e18)
    {
        if (marketAssetId != bytes32(0) || market.code.length == 0) return (false, 0);
        (bool read, address base) =
            LibSafeRead.addressWord(market, abi.encodeCall(IUtilisationMarket.baseToken, ()), MARKET_READ_GAS);
        if (!read || base != asset) return (false, 0);
        uint256 u;
        (read, u) = LibSafeRead.uintWord(market, abi.encodeCall(IUtilisationMarket.getUtilization, ()), MARKET_READ_GAS, 256);
        if (!read) return (false, 0);
        uint256 perSecond;
        (read, perSecond) =
            LibSafeRead.uintWord(market, abi.encodeCall(IUtilisationMarket.getBorrowRate, (u)), MARKET_READ_GAS, 64);
        if (!read || perSecond == 0) return (false, 0);
        return (true, perSecond * 365 days);
    }
}
