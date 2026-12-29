// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibTestStorageSlots} from "./LibTestStorageSlots.sol";

/// @title  LibTestPriceDays
/// @notice Gives an asset a full record of finished price days on a test
///         Diamond, without recording 90 days of hourly prices.
/// @dev    A new asset has the first tier's cap and line until 30 days of
///         prices are on record (PRC-665). A suite that is about a deeper
///         tier's figures, and not about the record, writes the record here.
///
///         Every one of the ring's 96 entries is written, so the last 90 days
///         are on record whatever day it is, and the running day is set to
///         one that never ends, so no later day is entered as missing. Both
///         are read by `LibPriceDays`, whose own suite (`PriceRecordTest`)
///         writes records the ordinary way. A suite using this must run on
///         day 90 or later (`block.timestamp`), as the read looks no further
///         back than day 0.
library LibTestPriceDays {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev `asset` never moved more than 1% in a day: any tier's figures.
    function calm(address diamond, address asset) internal {
        swings(diamond, asset, 100);
    }

    /// @dev `asset` moved `swingBps` on every day of its record.
    function swings(address diamond, address asset, uint16 swingBps) internal {
        // An entry is the day's swing plus one.
        uint256 entry = uint256(swingBps) + 1;
        uint256 word;
        for (uint256 i; i < 16; ++i) word |= entry << (i * 16);
        uint256 ring = uint256(LibTestStorageSlots.finishedPriceDays(asset));
        for (uint256 i; i < 6; ++i) vm.store(diamond, bytes32(ring + i), bytes32(word));
        // `PriceDay.day`: bits 192-223 of its second word.
        vm.store(
            diamond,
            bytes32(uint256(LibTestStorageSlots.priceDay(asset)) + 1),
            bytes32(uint256(type(uint32).max) << 192)
        );
    }
}
