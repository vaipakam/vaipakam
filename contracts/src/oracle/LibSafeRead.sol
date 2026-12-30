// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibSafeRead
 * @author Vaipakam Developer Team
 * @notice The one rule by which the price guard reads an outside contract
 *         (#4003): the register of feeds, every primary and peg feed, a rate
 *         source, the sequencer's state, the cross-check and every secondary
 *         source. Each read is a static call handed a fixed gas bound, whose
 *         reply is taken in only when it is exactly the length the caller
 *         expects; each decoder then checks every word fits its type. Any
 *         other outcome (a revert, another length, a word out of range, no
 *         reply) is a failed read, reported as `ok == false` and never as a
 *         revert of the read that asked. What a failed read means is the
 *         caller's to say, source by source.
 * @dev    A read that could not be handed its whole bound is not a failed
 *         read: it reverts {PriceReadOutOfGas} by name before the call, so
 *         a caller's gas limit can never turn a source into "no answer".
 *         The selector equals the Diamond's own `LibPriceGuard.PriceReadOutOfGas`,
 *         so the Diamond passes it on as the same error.
 *
 *         Why not `try ... returns (...)`: Solidity catches a revert of the
 *         call, but not a failure to decode a successful call's reply, which
 *         reverts in the caller. A source that answers in another shape then
 *         fails the guard's whole read. And a `bytes memory` reply copies all
 *         of it, so a source that answers at great length costs the reader
 *         without bound. Here nothing is copied unless its length is the one
 *         expected.
 */
library LibSafeRead {
    /// @notice Too little gas was left to give a source read its whole
    ///         bound. Raise the transaction's gas limit; nothing was read.
    error PriceReadOutOfGas();

    /// @dev The cost of the call itself that the 63/64 rule is applied after
    ///      (a cold account, the calldata and memory), rounded up.
    uint256 internal constant CALL_OVERHEAD_GAS = 10_000;

    /// @notice Revert {PriceReadOutOfGas} unless a call capped at `cap`, made
    ///         now, is sure to receive all of it.
    function requireGas(uint256 cap) internal view {
        if (gasleft() < (cap * 64) / 63 + CALL_OVERHEAD_GAS) revert PriceReadOutOfGas();
    }

    /// @notice A static call to `target` with exactly `cap` gas, whose reply
    ///         is taken only when it is `len` bytes long.
    /// @param  target The outside contract. One with no code fails the read.
    /// @param  data   The ABI-encoded call.
    /// @param  cap    The gas the call is handed.
    /// @param  len    The exact length of a well-shaped reply.
    /// @return ok     Whether the call returned a reply of exactly `len` bytes.
    /// @return ret    That reply, or empty.
    function read(address target, bytes memory data, uint256 cap, uint256 len)
        internal
        view
        returns (bool ok, bytes memory ret)
    {
        requireGas(cap);
        // A call to an account with no code "succeeds" with no reply; the
        // length check below refuses it, but a reply of length zero is never
        // expected, so the check is stated here as well.
        if (target.code.length == 0) return (false, ret);
        bool success;
        uint256 size;
        assembly ("memory-safe") {
            success := staticcall(cap, target, add(data, 0x20), mload(data), 0, 0)
            size := returndatasize()
        }
        if (!success || size != len) return (false, ret);
        ret = new bytes(len);
        assembly ("memory-safe") {
            returndatacopy(add(ret, 0x20), 0, len)
        }
        ok = true;
    }

    /// @notice A static call to `target` with exactly `cap` gas that reports
    ///         whether it returned and the length of its reply, copying at
    ///         most `maxLen` bytes of it. For a check made once when a source
    ///         is set, which tells a source that answers in another shape
    ///         from one that refuses the question asked.
    function readUpTo(address target, bytes memory data, uint256 cap, uint256 maxLen)
        internal
        view
        returns (bool success, uint256 size, bytes memory ret)
    {
        requireGas(cap);
        assembly ("memory-safe") {
            success := staticcall(cap, target, add(data, 0x20), mload(data), 0, 0)
            size := returndatasize()
        }
        uint256 n = size < maxLen ? size : maxLen;
        ret = new bytes(n);
        assembly ("memory-safe") {
            returndatacopy(add(ret, 0x20), 0, n)
        }
    }

    // ─── Word decoders ───────────────────────────────────────────────────
    //
    // Each reads one 32-byte word of a reply `read` accepted, at word index
    // `i`, and says whether it fits its type exactly as the ABI encodes it.

    function word(bytes memory ret, uint256 i) internal pure returns (bytes32 w) {
        assembly ("memory-safe") {
            w := mload(add(add(ret, 0x20), mul(i, 0x20)))
        }
    }

    /// @dev An unsigned word of at most `bits` bits.
    function asUint(bytes memory ret, uint256 i, uint256 bits) internal pure returns (bool ok, uint256 v) {
        v = uint256(word(ret, i));
        ok = bits == 256 || v >> bits == 0;
    }

    /// @dev A signed word of `bits` bits, sign-extended to 256 as the ABI
    ///      encodes it.
    function asInt(bytes memory ret, uint256 i, uint256 bits) internal pure returns (bool ok, int256 v) {
        v = int256(uint256(word(ret, i)));
        if (bits == 256) return (true, v);
        int256 lim = int256(1) << (bits - 1);
        ok = v >= -lim && v < lim;
    }

    /// @dev An address word: its upper 96 bits are zero.
    function asAddress(bytes memory ret, uint256 i) internal pure returns (bool ok, address a) {
        uint256 v;
        (ok, v) = asUint(ret, i, 160);
        // safe: `v` fits 160 bits when `ok`; otherwise `a` is not used.
        // forge-lint: disable-next-line(unsafe-typecast)
        a = address(uint160(v));
    }

    // ─── Shapes the guard reads ──────────────────────────────────────────

    /// @dev A Chainlink round: `(uint80 roundId, int256 answer, uint256
    ///      startedAt, uint256 updatedAt, uint80 answeredInRound)`, 160 bytes.
    struct Round {
        uint80 roundId;
        int256 answer;
        uint256 startedAt;
        uint256 updatedAt;
        uint80 answeredInRound;
    }

    uint256 internal constant ROUND_LEN = 5 * 32;

    /// @notice `latestRoundData()` or `getRoundData(id)` of `feed`, read
    ///         with `cap` gas.
    function round(address feed, bytes memory data, uint256 cap) internal view returns (bool ok, Round memory r) {
        bytes memory ret;
        (ok, ret) = read(feed, data, cap, ROUND_LEN);
        if (!ok) return (false, r);
        (bool a, uint256 id) = asUint(ret, 0, 80);
        (bool b, uint256 inRound) = asUint(ret, 4, 80);
        if (!a || !b) return (false, r);
        // safe: both fit 80 bits, checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        r.roundId = uint80(id);
        r.answer = int256(uint256(word(ret, 1)));
        r.startedAt = uint256(word(ret, 2));
        r.updatedAt = uint256(word(ret, 3));
        // forge-lint: disable-next-line(unsafe-typecast)
        r.answeredInRound = uint80(inRound);
    }

    /// @notice Whether a round is one the platform may use at all: a positive
    ///         answer, dated, not in the future, answered in its own round.
    ///         The feed registry admits a feed and the price guard reads it
    ///         by this one rule.
    function usable(Round memory r) internal view returns (bool) {
        return r.answer > 0 && r.updatedAt != 0 && r.updatedAt <= block.timestamp && r.roundId == r.answeredInRound;
    }

    /// @notice One word read with `cap` gas that fits `bits` unsigned bits:
    ///         a `decimals()`, an `epoch()`, a rate.
    function uintWord(address target, bytes memory data, uint256 cap, uint256 bits)
        internal
        view
        returns (bool ok, uint256 v)
    {
        bytes memory ret;
        (ok, ret) = read(target, data, cap, 32);
        if (!ok) return (false, 0);
        (ok, v) = asUint(ret, 0, bits);
        if (!ok) v = 0;
    }

    /// @notice One address word read with `cap` gas: a registry's feed.
    function addressWord(address target, bytes memory data, uint256 cap) internal view returns (bool ok, address a) {
        bytes memory ret;
        (ok, ret) = read(target, data, cap, 32);
        if (!ok) return (false, address(0));
        (ok, a) = asAddress(ret, 0);
        if (!ok) a = address(0);
    }
}
