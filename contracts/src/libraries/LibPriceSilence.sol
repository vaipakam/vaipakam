// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPriceGuard} from "./LibPriceGuard.sol";
import {IPriceGuardConfig} from "../interfaces/IPriceGuardConfig.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";

/**
 * @title  LibPriceSilence
 * @author Vaipakam Developer Team
 * @notice The Diamond's read of the guard's record that a source of an
 *         asset's price has ended ({IPriceSilence}, #3640), at the guard's
 *         version in force.
 * @dev    The answer is the guard's, worked out in this call and never
 *         stored. A read that fails, or finds too little gas, reverts with
 *         the guard's own error: it is never taken for either answer.
 */
library LibPriceSilence {
    /// @notice The record that stands for a source of `asset` now; every
    ///         field is zero when none does.
    function inForce(address asset) internal view returns (IPriceSilence.SilenceRecord memory) {
        return inForceAt(address(LibPriceGuard.guard()), asset);
    }

    /// @notice {inForce} at a guard the caller names by itself: a vault asks
    ///         the one its own code fixes (#4230).
    function inForceAt(address guard, address asset) internal view returns (IPriceSilence.SilenceRecord memory) {
        (uint64 g, uint64 r) = IPriceGuardConfig(guard).priceVersion();
        return IPriceSilence(guard).silenceRecord(asset, g, r);
    }

    /// @notice {inForceAt} for a step that must not be refused when the record
    ///         can't be read: `ok` is false then, and `rec` is empty.
    /// @dev    For a caller whose other answer gives the reader less, never
    ///         more: a read made to fail (too little gas included) must not be
    ///         worth making.
    function tryInForceAt(address guard, address asset)
        internal
        view
        returns (bool ok, IPriceSilence.SilenceRecord memory rec)
    {
        bytes memory ret;
        (ok, ret) = guard.staticcall(abi.encodeCall(IPriceGuardConfig.priceVersion, ()));
        if (!ok || ret.length < 64) return (false, rec);
        (uint256 g, uint256 r) = abi.decode(ret, (uint256, uint256));
        if (g > type(uint64).max || r > type(uint64).max) return (false, rec);
        (ok, ret) = guard.staticcall(abi.encodeCall(IPriceSilence.silenceRecord, (asset, uint64(g), uint64(r))));
        if (!ok || ret.length < 256) return (false, rec);
        rec = abi.decode(ret, (IPriceSilence.SilenceRecord));
    }
}
