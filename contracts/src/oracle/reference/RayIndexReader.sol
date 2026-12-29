// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IRateSourceReader} from "../../interfaces/IRateSourceReader.sol";
import {LibSafeRead} from "../LibSafeRead.sol";

/// @dev The one-word read of a reserve market: what one unit of debt opened
///      at the reserve's start has grown to by now, scaled by 1e27.
interface IReserveMarket {
    function getReserveNormalizedVariableDebt(address asset) external view returns (uint256);
}

/**
 * @title  RayIndexReader
 * @author Vaipakam Developer Team
 * @notice Reader shape 1 for the rate reference (#3337 part 1,
 *         `RateReferenceDesign.md` section 3): a market that lends many
 *         assets and answers, per asset, its variable borrowing index as of
 *         now, scaled by 1e27. No owner, no settings.
 * @dev    The asset is the market's identifier, so `marketAssetId` must be
 *         zero. A short or reverting answer, or an index below the 1e27 every
 *         reserve starts at, reads as failed.
 *
 *         The second getter is the reserve record `getReserveData(address)`:
 *         its fourth word is the index as last booked. The index as of now is
 *         that one with the interest since, so it is never below it, and
 *         never above it by more than {MAX_UNBOOKED_BPS}. The record is read
 *         as raw words and only as far as that word, so a market whose record
 *         carries more fields reads the same, and one whose record has
 *         another order there is not confirmed.
 */
contract RayIndexReader is IRateSourceReader {
    /// @notice The index every reserve starts at.
    uint256 public constant RAY = 1e27;
    /// @notice The word of the reserve record holding the booked index.
    uint256 public constant BOOKED_INDEX_WORD = 3;
    /// @notice The most unbooked interest a confirmed index may carry over the
    ///         booked one: 10%, months of it at an ordinary rate.
    uint256 public constant MAX_UNBOOKED_BPS = 1_000;
    /// @notice The gas each read of the market is handed: well inside the
    ///         rate reference's bound for one source.
    uint256 public constant MARKET_READ_GAS = 100_000;

    /// @inheritdoc IRateSourceReader
    function readIndex(address asset, address market, bytes32 marketAssetId)
        external
        view
        returns (bool ok, uint256 index)
    {
        if (marketAssetId != bytes32(0)) return (false, 0);
        (ok, index) = LibSafeRead.uintWord(
            market, abi.encodeCall(IReserveMarket.getReserveNormalizedVariableDebt, (asset)), MARKET_READ_GAS, 256
        );
        if (!ok || index < RAY) return (false, 0);
    }

    /// @inheritdoc IRateSourceReader
    function confirmsIndex(address asset, address market, bytes32 marketAssetId, uint256 index)
        external
        view
        returns (bool)
    {
        if (marketAssetId != bytes32(0) || market.code.length == 0) return false;
        // Only the words up to the booked index are copied, however long the record.
        uint256 need = (BOOKED_INDEX_WORD + 1) * 32;
        (bool success, uint256 size, bytes memory data) = LibSafeRead.readUpTo(
            market, abi.encodeWithSignature("getReserveData(address)", asset), MARKET_READ_GAS, need
        );
        if (!success || size < need) return false;
        (bool fits, uint256 booked) = LibSafeRead.asUint(data, BOOKED_INDEX_WORD, 128);
        return fits && booked >= RAY && index >= booked && index - booked <= (booked * MAX_UNBOOKED_BPS) / 10_000;
    }
}
