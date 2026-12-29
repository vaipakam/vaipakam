// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {LibOutflowBounds as B} from "./LibOutflowBounds.sol";

/**
 * @title  LibOwnLimitRule
 * @author Vaipakam Developer Team
 * @notice #4230 — what an owner's own withdrawal value means (VLT-094), one
 *         rule for the vault's line and the platform's: its bounds, which of
 *         two is looser, and the figure that applies. A value of 0 stands for
 *         the platform's own.
 */
library LibOwnLimitRule {
    /// @notice The three values an owner may set, and the trusted address.
    uint8 internal constant THRESHOLD = 0;
    uint8 internal constant DELAY = 1;
    uint8 internal constant ROOM = 2;
    uint8 internal constant TRUST = 3;

    /// @notice How a vault states one value or address to the platform, in
    ///         one word: the value (or a destination's generation), its change
    ///         number, whether the vault says it counts now, and whether it
    ///         states it at all.
    uint256 internal constant COUNTS = 1 << 192;
    uint256 internal constant STATED = 1 << 193;

    /// @notice The words of `VaultLimit.limitOwn`: for each of the three
    ///         values the waiting, the held and the firm one, then the trusted
    ///         address, then the vault's epoch with {VAULT_LOCKED}.
    uint256 internal constant WORDS = 11;
    uint256 internal constant W_TRUST = 9;
    uint256 internal constant W_EPOCH = 10;
    uint256 internal constant VAULT_LOCKED = 1 << 64;

    function pack(uint128 value, uint64 number, bool counts) internal pure returns (uint256) {
        return uint256(value) | (uint256(number) << 128) | STATED | (counts ? COUNTS : 0);
    }

    function valueOf(uint256 w) internal pure returns (uint128) {
        return uint128(w);
    }

    function numberOf(uint256 w) internal pure returns (uint64) {
        return uint64(w >> 128);
    }

    /// @notice The platform's own value of `kind`.
    function platformValue(uint8 kind, IOutflowLimitConfig.Limits memory l) internal pure returns (uint256) {
        if (kind == THRESHOLD) return l.threshold;
        return kind == DELAY ? l.delay : l.vaultCap;
    }

    /// @notice The range an owner may ask `kind` in. A room is never above the
    ///         platform's room for a vault now.
    function bounds(uint8 kind, IOutflowLimitConfig.Limits memory l) internal pure returns (uint256 min, uint256 max) {
        if (kind == THRESHOLD) return (B.MIN_THRESHOLD, B.MAX_THRESHOLD);
        if (kind == DELAY) return (B.MIN_DELAY, B.MAX_DELAY);
        return (B.MIN_VAULT_CAP, l.vaultCap);
    }

    /// @notice The figure `value` stands for now: the platform's own for 0,
    ///         else `value` inside its bounds, whoever states it. A room the
    ///         platform has since lowered binds at once.
    function effective(uint8 kind, uint256 value, IOutflowLimitConfig.Limits memory l) internal pure returns (uint256) {
        if (value == 0) return platformValue(kind, l);
        (uint256 min, uint256 max) = bounds(kind, l);
        if (value > max) return max;
        if (value >= min) return value;
        return min < max ? min : max;
    }

    /// @notice Whether `a` lets more out, or sooner, than `b`.
    function looser(uint8 kind, uint256 a, uint256 b) internal pure returns (bool) {
        return kind == DELAY ? a < b : a > b;
    }

    /// @notice `l` with the three figures in place.
    function set(IOutflowLimitConfig.Limits memory l, uint256 threshold, uint256 delay, uint256 room)
        internal
        pure
        returns (IOutflowLimitConfig.Limits memory)
    {
        l.threshold = threshold;
        l.delay = uint64(delay);
        l.vaultCap = uint128(room);
        return l;
    }
}
