// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibPriceCache
 * @author Vaipakam Developer Team
 * @notice One price per asset per transaction (#3987): the first answer the
 *         price guard gave for an asset in this transaction, kept in
 *         transient storage and used by every later read of that asset in
 *         the same transaction while the guard's {IPriceGuard.answerStamp}
 *         is unchanged.
 * @dev    The rule, as approved (security and design, 2026-12-02):
 *         - An answer is kept only by {warm}, which a state-changing entry
 *           calls in its own frame before it prices anything. Reads never
 *           write: a view reaches the guard through a static call, where
 *           TSTORE reverts, so a view may USE a kept answer and never keeps
 *           one.
 *         - What is kept is the guard's whole answer: a price, or the
 *           guard's own refusal with its revert data. A kept refusal stays
 *           refused for the rest of the transaction (it fails closed), even
 *           if an outside source a caller can move (a Pyth push) would cure
 *           it later in the transaction. "The first answer the guard gave in
 *           this transaction" is the rule, by decision.
 *         - {warm} keeps nothing unless the full guarded read completed under
 *           the ordinary gas checks: a PriceReadOutOfGas, an empty or
 *           oversized revert, or a malformed reply keeps nothing.
 *         - The answer is kept with the guard's stamp and compared on every
 *           use. A stamp read that fails, is malformed or is starved is a
 *           miss, never a hit; a miss reads the guard as before.
 *         - Keyed by (domain, guard, asset), so two guards (a unit-of-account
 *           change) never share an answer, and the slots are clear of the
 *           reentrancy guard's and the fill lock's.
 *         - Versioned reads (`getAssetPriceStatusAt`) are not kept.
 *         Transient storage clears itself when the transaction ends.
 */
library LibPriceCache {
    /// @dev The namespace every kept answer's slots are hashed from.
    bytes32 private constant DOMAIN = keccak256("vaipakam.price.cache.v1");

    /// @dev Set once any answer is kept in this transaction ({warmed}).
    bytes32 private constant WARMED = keccak256("vaipakam.price.cache.warmed.v1");

    /// @notice The gas the guard's stamp read is given: the guard's epoch
    ///         and the feed registry's epoch, read by the guard's safe read,
    ///         rounded up well past their cost.
    uint256 internal constant STAMP_READ_GAS = 60_000;

    /// @notice The longest refusal kept: the selector and up to four words.
    ///         Every refusal of the guard's reader fits; a longer one is not
    ///         the reader's and keeps nothing.
    uint256 internal constant MAX_REFUSAL = 4 + 4 * 32;

    // Slot layout from the key `k`:
    //   k + 0: the stamp the answer was kept with (0 = nothing kept)
    //   k + 1: bit 0 priced, bits 8..15 decimals, bits 16..31 refusal length
    //   k + 2: the price
    //   k + 3..: the refusal's revert data, in words

    /// @notice The guard's answer for `asset` could not be kept for this
    ///         transaction (#3987): the guard could not be found, its stamp
    ///         could not be read, or the read did not complete. Nothing was
    ///         priced; nothing moved.
    error PriceNotKept(address asset);

    /// @dev `OracleFacet.warmPrices(address[])`, named by signature so a
    ///      facet that warms does not compile the oracle facet in.
    bytes4 private constant WARM_SELECTOR = bytes4(keccak256("warmPrices(address[])"));

    /// @notice Keep the guard's answers for the two assets of a loan before
    ///         an entry prices anything, through the oracle facet's one
    ///         warm entry; revert {PriceNotKept} naming the asset when one
    ///         could not be kept. For a state-changing entry only.
    function warmPair(address a, address b) internal {
        address[] memory xs = new address[](2);
        xs[0] = a;
        xs[1] = b;
        (bool ok, bytes memory ret) = address(this).call(abi.encodeWithSelector(WARM_SELECTOR, xs));
        if (!ok) bubble(ret);
        bool[] memory kept = abi.decode(ret, (bool[]));
        if (!kept[0]) revert PriceNotKept(a);
        if (!kept[1]) revert PriceNotKept(b);
    }

    /// @notice A kept answer.
    struct Kept {
        bool hit;
        bool priced;
        uint8 decimals;
        uint256 price;
        bytes refusal;
    }

    /// @notice Keep the guard's answer for `asset` for the rest of the
    ///         transaction, unless an answer kept with the current stamp is
    ///         already there. Must run in a state-changing frame.
    /// @return kept False when the guard exists but nothing could be kept
    ///         honestly (its stamp or the read could not complete); the
    ///         caller then refuses by name or skips what needed the price.
    ///         True when an answer with the current stamp is kept, or when
    ///         there is no usable guard at all (every read then refuses by
    ///         the guard lookup's own name).
    function warm(address asset) internal returns (bool kept) {
        // No asset, nothing to price: the zero address is never read.
        if (asset == address(0)) return true;
        // No usable guard (no registry, no pointer, another numeraire): there
        // is no answer to keep, and every read refuses by its own name
        // (`LibPriceGuard.guard`), so the entry is not left to a cold read
        // that could run out of gas unexplained.
        (bool found, IPriceGuard g) = LibPriceGuard.tryGuardForRead();
        if (!found) return true;
        // The lookup just checked the guard's numeraire (or found it checked
        // earlier in this transaction): keep it, so later lookups skip it.
        LibPriceGuard.markNumeraireSeen(address(g), LibVaipakam.storageSlot().numeraireSymbol);
        (bool stamped, uint256 stamp) = _stamp(g);
        if (!stamped) return false;
        bytes32 k = _key(address(g), asset);
        uint256 have;
        assembly ("memory-safe") {
            have := tload(k)
        }
        if (have == stamp) return true;
        // The read gets its whole budget or nothing is read.
        if (gasleft() < (LibPriceGuard.GUARD_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS) return false;
        (bool ok, bytes memory ret) = address(g).staticcall{gas: LibPriceGuard.GUARD_READ_GAS}(
            abi.encodeCall(IPriceGuard.getAssetPrice, (asset))
        );
        uint256 meta;
        uint256 price;
        if (ok) {
            if (ret.length != 64) return false;
            uint256 d;
            (price, d) = abi.decode(ret, (uint256, uint256));
            if (d > type(uint8).max) return false;
            meta = 1 | (d << 8);
        } else {
            if (ret.length < 4 || ret.length > MAX_REFUSAL) return false;
            if (bytes4(ret) == LibPriceGuard.PriceReadOutOfGas.selector) return false;
            meta = ret.length << 16;
        }
        bytes32 w = WARMED;
        assembly ("memory-safe") {
            tstore(w, 1)
            tstore(k, stamp)
            tstore(add(k, 1), meta)
            tstore(add(k, 2), price)
            if iszero(ok) {
                let len := mload(ret)
                let words := div(add(len, 31), 32)
                for { let i := 0 } lt(i, words) { i := add(i, 1) } {
                    tstore(add(add(k, 3), i), mload(add(add(ret, 32), mul(i, 32))))
                }
            }
        }
        return true;
    }

    /// @notice Whether this transaction has kept any guard answer: reads in
    ///         it may then be answered from a kept answer, so a caller holds
    ///         only {LibPriceGuard.KEPT_SELF_READ_GAS} before a self-call that
    ///         reads prices ({LibPriceRead}). A read that turns out to be a
    ///         miss still requires the whole budget and reverts by name.
    function warmed() internal view returns (bool w) {
        bytes32 slot = WARMED;
        assembly ("memory-safe") {
            w := tload(slot)
        }
    }

    /// @notice The answer kept for `asset` from guard `g`, if one was kept
    ///         with the guard's current stamp. Never writes.
    function read(IPriceGuard g, address asset) internal view returns (Kept memory r) {
        bytes32 k = _key(address(g), asset);
        uint256 have;
        assembly ("memory-safe") {
            have := tload(k)
        }
        if (have == 0) return r;
        (bool stamped, uint256 stamp) = _stamp(g);
        if (!stamped || stamp != have) return r;
        uint256 meta;
        uint256 price;
        assembly ("memory-safe") {
            meta := tload(add(k, 1))
            price := tload(add(k, 2))
        }
        r.hit = true;
        if (meta & 1 == 1) {
            r.priced = true;
            r.decimals = uint8(meta >> 8);
            r.price = price;
            return r;
        }
        uint256 len = (meta >> 16) & 0xffff;
        bytes memory refusal = new bytes(len);
        assembly ("memory-safe") {
            let words := div(add(len, 31), 32)
            for { let i := 0 } lt(i, words) { i := add(i, 1) } {
                mstore(add(add(refusal, 32), mul(i, 32)), tload(add(add(k, 3), i)))
            }
        }
        r.refusal = refusal;
    }

    /// @notice Whether a kept refusal reads as "no price" (the guard names
    ///         no source for the asset) rather than a distrusted price: the
    ///         guard's own classification of the same revert data.
    function refusalIsUnavailable(bytes memory refusal) internal pure returns (bool) {
        return refusal.length == 4 && bytes4(refusal) == IPriceGuard.NoPriceFeed.selector;
    }

    /// @notice Revert with a kept refusal, exactly as the guard did.
    function bubble(bytes memory refusal) internal pure {
        assembly ("memory-safe") {
            revert(add(refusal, 32), mload(refusal))
        }
    }

    /// @dev The guard's stamp, read with a fixed budget. A failed, malformed
    ///      or starved read, or a zero stamp, is `ok == false`.
    function _stamp(IPriceGuard g) private view returns (bool ok, uint256 stamp) {
        if (gasleft() < (STAMP_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS) return (false, 0);
        bytes memory ret;
        (ok, ret) = address(g).staticcall{gas: STAMP_READ_GAS}(abi.encodeCall(IPriceGuard.answerStamp, ()));
        if (!ok || ret.length != 32) return (false, 0);
        stamp = abi.decode(ret, (uint256));
        if (stamp == 0) return (false, 0);
    }

    function _key(address g, address asset) private pure returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, g, asset));
    }
}
