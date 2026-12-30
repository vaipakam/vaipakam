// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IProtocolRegistryReader} from "../interfaces/IProtocolRegistryReader.sol";
import {RegistryKeys} from "../governance/RegistryKeys.sol";

/**
 * @title  LibPriceGuard
 * @author Vaipakam Developer Team
 * @notice How the Diamond finds the price guard (#3272 part 2): through the
 *         Timelock-owned `ProtocolRegistry`, whose address the Diamond
 *         records once at deploy, and the registry's `PRICE_GUARD` pointer.
 *         Never from a price setting in Diamond storage: the Diamond holds
 *         none, so it cannot change what a price is.
 * @dev    The registry is read on every call rather than cached, so a guard
 *         swapped in by the registry's delayed pointer change is used from
 *         the block it lands, as long as it prices in the numeraire the
 *         Diamond recorded. Every read fails closed: an unrecorded registry,
 *         an unset pointer or a guard in another numeraire reverts, never
 *         reading as "no price".
 */
library LibPriceGuard {
    /// @notice The Diamond has not recorded its protocol registry yet.
    error ProtocolRegistryUnset();

    /// @notice The guard the registry points at prices in a different
    ///         numeraire from the one the Diamond recorded at deploy.
    error PriceGuardNumeraireMismatch(address guard, bytes32 recorded, bytes32 guardNumeraire);

    /// @notice The protocol registry the Diamond records; reverts
    ///         {ProtocolRegistryUnset} until the deploy records one.
    function registry() internal view returns (address r) {
        r = LibVaipakam.storageSlot().protocolRegistry;
        if (r == address(0)) revert ProtocolRegistryUnset();
    }

    /// @notice The price guard the registry points at now. Reverts when the
    ///         registry is unrecorded, names no guard, or names a guard in a
    ///         numeraire other than the one the Diamond recorded.
    /// @dev    The numeraire check is what keeps the Diamond's thresholds and
    ///         its prices in one unit (owner decision 2026-11-09, "Fix
    ///         numeraire at deploy"): a guard swap may replace feeds, never
    ///         the unit. It reads one immutable, so it costs one warm call.
    function guard() internal view returns (IPriceGuard g) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address r = s.protocolRegistry;
        if (r == address(0)) revert ProtocolRegistryUnset();
        g = IPriceGuard(IProtocolRegistryReader(r).requirePointer(RegistryKeys.PRICE_GUARD));
        if (numeraireSeen(address(g)) == s.numeraireSymbol && s.numeraireSymbol != bytes32(0)) return g;
        bytes32 n = g.NUMERAIRE_SYMBOL();
        if (n != s.numeraireSymbol) revert PriceGuardNumeraireMismatch(address(g), s.numeraireSymbol, n);
    }

    // ─── The numeraire seen this transaction (#3987) ────────────────────
    //
    // A guard's `NUMERAIRE_SYMBOL` is an immutable, so what one guard
    // address answered once in a transaction it answers for the rest of it.
    // {markNumeraireSeen} keeps that answer in transient storage, keyed by
    // the guard's address; {guard} and {tryGuard} then compare the KEPT
    // symbol with the one the Diamond records now and skip the call when
    // they match. The registry pointer is still read on every lookup, so a
    // guard swapped in mid-transaction is found as before, and a change of
    // the recorded numeraire mid-transaction no longer matches and is
    // checked by a fresh call. Only a state-changing frame writes the mark
    // (the price warm); a view only reads it.

    /// @dev The namespace the per-guard numeraire marks are hashed from.
    bytes32 private constant NUMERAIRE_SEEN_DOMAIN = keccak256("vaipakam.price.guard.numeraire-seen.v1");

    /// @notice The numeraire symbol guard `g` answered earlier in this
    ///         transaction, or zero when none was kept.
    function numeraireSeen(address g) internal view returns (bytes32 n) {
        bytes32 k = keccak256(abi.encode(NUMERAIRE_SEEN_DOMAIN, g));
        assembly ("memory-safe") {
            n := tload(k)
        }
    }

    /// @notice Keep guard `g`'s numeraire symbol `n` for the rest of the
    ///         transaction. `n` must be what `g.NUMERAIRE_SYMBOL()` just
    ///         answered. Must run in a state-changing frame.
    function markNumeraireSeen(address g, bytes32 n) internal {
        bytes32 k = keccak256(abi.encode(NUMERAIRE_SEEN_DOMAIN, g));
        assembly ("memory-safe") {
            tstore(k, n)
        }
    }

    /// @notice A token priced by an exchange rate (#3683) may be collateral,
    ///         never the asset lent.
    error RatePricedLendingAsset(address asset);

    /// @notice Refuse `asset` as a loan's or offer's principal when the guard
    ///         prices it by an exchange rate (#3683). The rate's rise is
    ///         capped, so a debt in such a token could be valued below what
    ///         it is redeemable for, which overstates every health factor
    ///         against it. With no reachable guard nothing is priced at all,
    ///         rate-priced or not, so there is nothing to refuse.
    function requireNotRatePricedLending(address asset) internal view {
        (bool ok, IPriceGuard g) = tryGuard();
        if (ok && g.isRatePriced(asset)) revert RatePricedLendingAsset(asset);
    }

    /// @notice {guard} without the revert, for a best-effort reader that
    ///         treats a missing guard as an unset feed. `ok` is false
    ///         whenever {guard} would revert.
    function tryGuard() internal view returns (bool ok, IPriceGuard g) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address r = s.protocolRegistry;
        if (r == address(0)) return (false, g);
        address a;
        try IProtocolRegistryReader(r).pointer(RegistryKeys.PRICE_GUARD) returns (address p) {
            a = p;
        } catch {
            return (false, g);
        }
        if (a.code.length == 0) return (false, g);
        if (numeraireSeen(a) == s.numeraireSymbol && s.numeraireSymbol != bytes32(0)) return (true, IPriceGuard(a));
        try IPriceGuard(a).NUMERAIRE_SYMBOL() returns (bytes32 n) {
            if (n != s.numeraireSymbol) return (false, g);
        } catch {
            return (false, g);
        }
        return (true, IPriceGuard(a));
    }

    /// @notice The chain's WETH, as the guard has it (zero while unset).
    ///         The liquidity probe routes over it.
    function weth() internal view returns (address) {
        return guard().weth();
    }

    // ─── Budgeted reads (#3504) ─────────────────────────────────────────
    //
    // The guard reads each outside source (the sequencer feed, Pyth, the
    // secondary quorum) inside its own try/catch, and several Diamond
    // readers catch a refused price and carry on without it. A read that
    // runs out of gas is caught the same way, so whoever sets a
    // transaction's gas limit could otherwise choose to have a source, or
    // the whole price, read as missing. Every read of a price or of the
    // sequencer from the Diamond therefore gives the guard exactly
    // {GUARD_READ_GAS}: it first checks it holds enough to pass all of it
    // on, and reverts {PriceReadOutOfGas} by name when it does not. What
    // the guard answers then depends on the chain's state and the guard's
    // config, never on the caller's gas limit.

    /// @notice The gas the guard is given for one read: exactly this much,
    ///         never more and never less. It is the guard's own
    ///         `GUARD_ENTRY_GAS` (#4003), rounded up: inside, every outside
    ///         source is read with a fixed bound of its own, and the bounds
    ///         of every read one
    ///         price read can make, with the read's own work, fit in what this
    ///         hands it, so no source can leave another without its bound.
    ///         A whole `getAssetPrice` costs far less than this (45,000-57,000
    ///         gas on Base Sepolia, 2026-11-11); the figure is the headroom a
    ///         caller must hold, not what a read spends. A guard built with a
    ///         larger entry figure refuses every read from a Diamond that
    ///         hands less (fail closed) until a facet refresh raises it;
    ///         PriceGuardReadBudgetTest holds this at or above the guard's
    ///         figure, by less than 5,000.
    uint256 internal constant GUARD_READ_GAS = 1_190_000;

    /// @dev The cost of the call itself that the 63/64 rule is applied
    ///      after (base and cold-account charges, the calldata), rounded up.
    uint256 internal constant CALL_OVERHEAD_GAS = 20_000;

    /// @dev What the guard lookup ({guard} / {tryGuard}: the registry
    ///      pointer and the numeraire check) may spend before the read,
    ///      rounded up well past its cost.
    uint256 internal constant GUARD_LOOKUP_GAS = 40_000;

    /// @notice Too little gas was left to give a price read its whole
    ///         budget. Raise the transaction's gas limit; nothing was read.
    error PriceReadOutOfGas();

    /// @notice The gas one read of an outside contract that feeds a price or
    ///         liquidity verdict is given ({venueRead}): a pool's `slot0`,
    ///         `liquidity` or `observe`, a factory's `getPool`, a token's
    ///         `decimals`, a peer market's collateral factors. Exactly this
    ///         much, never more and never less. A cold `observe` on a full
    ///         Uniswap V3 observation ring is a binary search of about 16
    ///         cold slots, near 45,000 gas; the rest cost a few thousand. A
    ///         contract that needs more than this reads as failing the
    ///         probe (fail closed), the same verdict for every caller.
    uint256 internal constant VENUE_READ_GAS = 150_000;

    /// @dev The furthest tick from zero a v3-style pool can stand at.
    int256 private constant MAX_POOL_TICK = 887272;

    /// @notice A static call to an outside contract whose failure the caller
    ///         reads as a fact about that contract (no pool, no oracle
    ///         history, unreadable decimals). Reverts {PriceReadOutOfGas}
    ///         unless the call is sure to receive {VENUE_READ_GAS}, then
    ///         makes it with exactly that.
    /// @dev    Without the cap, a failed call that ran out of gas reads the
    ///         same as one the contract refused, so an asset could read as
    ///         illiquid, or a value as unpriced, only because the
    ///         transaction's gas limit was low. The cheaper path that
    ///         follows succeeds, and a gas estimate then finds the limit at
    ///         which the probe is skipped, below the one at which the
    ///         transaction does what it was sent to do (#3504, found by the
    ///         app's offer-seeding e2e). With the cap the probe's answer
    ///         depends on the chain's state only.
    /// @param  target The outside contract.
    /// @param  data   The ABI-encoded call.
    /// @return ok     Whether the call returned.
    /// @return ret    What it returned, or its revert data.
    function venueRead(address target, bytes memory data) internal view returns (bool ok, bytes memory ret) {
        if (gasleft() < (VENUE_READ_GAS * 64) / 63 + CALL_OVERHEAD_GAS) revert PriceReadOutOfGas();
        (ok, ret) = target.staticcall{gas: VENUE_READ_GAS}(data);
    }

    // ─── Venue returns, read by word position ─────────────────────────────
    //
    // A venue's return is never passed to `abi.decode`. The ABI decoder
    // reverts on any word outside its declared type (venues lay out the
    // tail of `slot0` differently), and that revert is not a failed call the caller can read: it
    // reverts the whole verdict. So each word a verdict needs is read by its
    // position, range-checked, and an unreadable or out-of-range word reads
    // as not-ok, the same as a call that failed.

    /// @notice Word `i` of `ret`; `ok` is false when `ret` is shorter.
    function venueWord(bytes memory ret, uint256 i) internal pure returns (bool ok, uint256 w) {
        if (i >= ret.length / 32) return (false, 0);
        assembly ("memory-safe") {
            w := mload(add(add(ret, 0x20), mul(i, 0x20)))
        }
        return (true, w);
    }

    /// @notice The two elements of the two-element array whose head is word
    ///         `head` of `ret`, a return of `heads` head words. Not-ok unless
    ///         the array starts after the heads, holds exactly two elements
    ///         and lies whole inside the return.
    function venuePair(bytes memory ret, uint256 heads, uint256 head)
        internal
        pure
        returns (bool ok, uint256 first, uint256 second)
    {
        (bool hasHead, uint256 off) = venueWord(ret, head);
        if (!hasHead || off % 32 != 0 || off < 32 * heads || off >= ret.length) return (false, 0, 0);
        uint256 base = off / 32;
        (bool hasLen, uint256 len) = venueWord(ret, base);
        if (!hasLen || len != 2) return (false, 0, 0);
        (, first) = venueWord(ret, base + 1);
        (ok, second) = venueWord(ret, base + 2);
    }

    /// @notice Whether `tick` is one a v3-style pool can stand at.
    function isPoolTick(int256 tick) internal pure returns (bool) {
        return tick >= -MAX_POOL_TICK && tick <= MAX_POOL_TICK;
    }

    /// @notice One word below `2^bits` returned by `target` for `data`
    ///         ({venueRead}); not-ok when the call fails, returns nothing or
    ///         the word is out of range.
    function venueReadWord(address target, bytes memory data, uint256 bits)
        internal
        view
        returns (bool ok, uint256 v)
    {
        (bool called, bytes memory ret) = venueRead(target, data);
        if (!called) return (false, 0);
        (ok, v) = venueWord(ret, 0);
        if (!ok || (bits < 256 && v >> bits != 0)) return (false, 0);
    }

    /// @notice A v3-style pool's price and tick from `slot0()`: its first two
    ///         words only, so every venue's layout of the rest reads the
    ///         same.
    ///         Not-ok unless the price is non-zero and below 2^160 and the
    ///         tick is one a pool can stand at ({isPoolTick}).
    function readSlot0(address pool) internal view returns (bool ok, uint160 sqrtPriceX96, int24 tick) {
        (bool called, bytes memory ret) = venueRead(pool, abi.encodeWithSignature("slot0()"));
        if (!called) return (false, 0, 0);
        (bool hasPrice, uint256 p) = venueWord(ret, 0);
        (bool hasTick, uint256 t) = venueWord(ret, 1);
        if (!hasPrice || !hasTick || p == 0 || p >> 160 != 0) return (false, 0, 0);
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 ti = int256(t);
        if (!isPoolTick(ti)) return (false, 0, 0);
        // forge-lint: disable-next-line(unsafe-typecast)
        return (true, uint160(p), int24(ti));
    }

    /// @notice A v3-style pool's state over `twapWindow`: the one read the depth-tier route
    ///         search and the confidence readings take, and the fork gas checks with them.
    /// @dev `ok == false` on any malformed or failed read, an
    ///      un-initialised pool, or a pool whose own oracle cannot answer
    ///      for the whole `twapWindow` (`observe` reverts `OLD` on a
    ///      low-cardinality pool).
    ///
    ///      #3354: the oracle read is REQUIRED, not best-effort. It yields
    ///      the two time-weighted figures the route search needs: the
    ///      window's mean tick (the recent-manipulation guard) and its
    ///      harmonic-mean in-range liquidity, `window · 2¹²⁸ / Δ(seconds
    ///      per liquidity)`. The second is what makes depth durable:
    ///      liquidity that sits in the pool for one block contributes one
    ///      block's worth of seconds to the window, so it barely moves the
    ///      mean. Before #3354 a pool with no oracle history was searched
    ///      on its current state alone, so liquidity added and removed
    ///      around one transaction could make a token read Liquid.
    ///      `liquidity` is the current in-range figure and may be zero (a
    ///      pool just drained); the caller decides which figure it credits.
    function readPoolState(address pool, uint32 twapWindow)
        internal
        view
        returns (
            bool ok,
            uint160 sqrtPriceX96,
            uint128 liquidity,
            int24 currentTick,
            int24 meanTick,
            uint256 meanLiquidity
        )
    {
        if (pool == address(0) || pool.code.length == 0 || twapWindow == 0) {
            return (false, 0, 0, 0, 0, 0);
        }
        // Every word is read by position and range-checked (this library),
        // never `abi.decode`d, so a venue whose slot0 lays out its tail
        // differently or a word out of range reads as not-ok instead of reverting the verdict.
        bool slotOk;
        (slotOk, sqrtPriceX96, currentTick) = readSlot0(pool);
        if (!slotOk) return (false, 0, 0, 0, 0, 0);
        (bool liqOk, uint256 liq) = venueReadWord(pool, abi.encodeWithSignature("liquidity()"), 128);
        if (!liqOk) return (false, 0, 0, 0, 0, 0);
        // forge-lint: disable-next-line(unsafe-typecast)
        liquidity = uint128(liq);
        int256 mean;
        uint256 perLiquidity;
        {
            uint32[] memory secondsAgos = new uint32[](2);
            secondsAgos[0] = twapWindow;
            secondsAgos[1] = 0;
            (bool obsOk, bytes memory obsData) = venueRead(
                pool,
                abi.encodeWithSignature("observe(uint32[])", secondsAgos)
            );
            if (!obsOk) return (false, 0, 0, 0, 0, 0);
            bool read;
            (read, mean, perLiquidity) = _observed(obsData, twapWindow);
            if (!read) return (false, 0, 0, 0, 0, 0);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        meanTick = int24(mean);
        meanLiquidity = (uint256(twapWindow) << 128) / perLiquidity;
        ok = true;
    }

    /// @dev The mean tick over `window` and the growth of the seconds per
    ///      liquidity, from what `observe` returned: `(int56[]
    ///      tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)`.
    ///      Not-ok unless both arrays are whole ({venuePair}), every element
    ///      is in its type's range, the mean is a tick a pool can stand at,
    ///      checked before it is narrowed, and the second accumulator grew,
    ///      as a v3 pool's always does.
    function _observed(bytes memory ret, uint32 window)
        private
        pure
        returns (bool ok, int256 mean, uint256 perLiquidity)
    {
        (bool tOk, uint256 t0, uint256 t1) = venuePair(ret, 2, 0);
        (bool sOk, uint256 s0, uint256 s1) = venuePair(ret, 2, 1);
        if (!tOk || !sOk || s0 >> 160 != 0 || s1 >> 160 != 0 || s1 <= s0) return (false, 0, 0);
        // forge-lint: disable-next-line(unsafe-typecast)
        (int256 from, int256 to) = (int256(t0), int256(t1));
        if (from < type(int56).min || from > type(int56).max) return (false, 0, 0);
        if (to < type(int56).min || to > type(int56).max) return (false, 0, 0);
        mean = (to - from) / int256(uint256(window));
        return (isPoolTick(mean), mean, s1 - s0);
    }

    /// @notice {guard}, for a read the caller is about to make with
    ///         `{gas: GUARD_READ_GAS}`. Reverts {PriceReadOutOfGas} unless
    ///         that read is sure to receive its whole budget, checked before
    ///         the lookup (so the lookup itself cannot be starved) and again
    ///         after it.
    function guardForRead() internal view returns (IPriceGuard g) {
        requireReadGas(GUARD_LOOKUP_GAS);
        g = guard();
        requireReadGas(0);
    }

    /// @notice {tryGuard}, for a best-effort read the caller is about to
    ///         make with `{gas: GUARD_READ_GAS}`. The same two checks as
    ///         {guardForRead}, so a missing guard is a fact about the chain,
    ///         never a lookup the caller starved.
    function tryGuardForRead() internal view returns (bool ok, IPriceGuard g) {
        requireReadGas(GUARD_LOOKUP_GAS);
        (ok, g) = tryGuard();
        requireReadGas(0);
    }

    /// @dev What a Diamond SELF-call must receive for the facet it reaches to
    ///      pass {guardForRead} / {tryGuardForRead}: the guard's budget with
    ///      its call overhead, the guard lookup, and the Diamond's own
    ///      dispatch (the selector lookup, the delegatecall and the facet's
    ///      dispatch, rounded up well past their cost).
    uint256 internal constant SELF_READ_GAS =
        (GUARD_READ_GAS * 64) / 63 + CALL_OVERHEAD_GAS + GUARD_LOOKUP_GAS + 20_000;

    // ─── Reads that may be answered from a kept answer (#3987) ──────────
    //
    // Once a transaction has kept the guard's answers ({LibPriceCache}), a
    // read of a kept asset costs the guard lookup and the guard's stamp, not
    // a guard read. Holding the whole {GUARD_READ_GAS} in hand for it would
    // only raise the gas limit every such transaction must carry. So a read
    // that may be a hit is first required to hold {KEPT_READ_GAS}; if it
    // then turns out to be a miss (nothing kept, another guard, a moved
    // stamp, a starved stamp read), it requires the whole budget before it
    // reads the guard and reverts {PriceReadOutOfGas} by name when it does
    // not hold it. What a read answers is the same either way; only how
    // much gas a transaction must carry changes.

    /// @dev What a read answered from a kept answer may spend: the guard
    ///      lookup, the stamp read with its call overhead, and the copy of
    ///      the kept answer, rounded up well past their cost.
    uint256 internal constant KEPT_READ_GAS = GUARD_LOOKUP_GAS + 62_000 + CALL_OVERHEAD_GAS + 20_000;

    /// @dev What a Diamond self-call must receive for the facet it reaches to
    ///      pass {guardForKeptRead}: {KEPT_READ_GAS} with the Diamond's own
    ///      dispatch, rounded up. The facet's own checks still apply inside.
    uint256 internal constant KEPT_SELF_READ_GAS = (KEPT_READ_GAS * 64) / 63 + CALL_OVERHEAD_GAS + 40_000;

    /// @notice {guard}, for a read that is answered from a kept answer when
    ///         there is one. Reverts {PriceReadOutOfGas} unless
    ///         {KEPT_READ_GAS} is held. A caller that then finds no kept
    ///         answer calls {requireReadGas}(0) before it reads the guard.
    function guardForKeptRead() internal view returns (IPriceGuard g) {
        if (gasleft() < KEPT_READ_GAS) revert PriceReadOutOfGas();
        g = guard();
    }

    /// @notice {tryGuard}, for a best-effort read that is answered from a kept
    ///         answer when there is one: {guardForKeptRead}'s check and its
    ///         rule for a miss.
    function tryGuardForKeptRead() internal view returns (bool ok, IPriceGuard g) {
        if (gasleft() < KEPT_READ_GAS) revert PriceReadOutOfGas();
        (ok, g) = tryGuard();
    }

    /// @notice Revert {PriceReadOutOfGas} unless a Diamond self-call made now
    ///         is sure to receive {KEPT_SELF_READ_GAS}: enough for a read
    ///         answered from a kept answer. Every read inside the call that
    ///         needs the guard still requires the whole budget and reverts by
    ///         name, which the caller passes on ({passOnShort}).
    function requireKeptSelfReadGas() internal view {
        if (gasleft() < (KEPT_SELF_READ_GAS * 64) / 63 + CALL_OVERHEAD_GAS) revert PriceReadOutOfGas();
    }

    /// @notice Pass on, by name, a self-call that failed for want of gas or
    ///         with empty revert data; never a refusal (Security, 2026-12-02).
    ///         {PriceReadOutOfGas} when the call reverted with it, or failed
    ///         empty and left this frame no more than the share the 63/64 rule
    ///         keeps back from a call that spent everything it was given;
    ///         {PriceReadEmptyRevert} when it failed empty with gas left.
    ///         Returns otherwise. `before` is `gasleft()` just before the call.
    function passOnShort(bytes memory reason, uint256 before) internal view {
        uint256 len = reason.length;
        if (len == 4 && bytes4(reason) == PriceReadOutOfGas.selector) revert PriceReadOutOfGas();
        if (len != 0) return;
        if (gasleft() <= before / 31 + CALL_OVERHEAD_GAS) revert PriceReadOutOfGas();
        revert PriceReadEmptyRevert();
    }

    /// @notice A self-call that reads a price failed with no revert data and
    ///         with gas left, so what went wrong is unknown. It is never kept
    ///         and never read as a price or as a refusal; the step refuses.
    error PriceReadEmptyRevert();

    /// @notice Revert {PriceReadOutOfGas} unless a Diamond self-call made now
    ///         to a facet that reads the guard is sure to receive
    ///         {SELF_READ_GAS}, so the facet's own check passes and the guard
    ///         gets its whole budget. For a reader that reaches the guard
    ///         through the Diamond and treats a failed call as "no answer"
    ///         ({LibPriceRead}, {LibLoanClock.outageWindow}).
    function requireSelfReadGas() internal view {
        if (gasleft() < (SELF_READ_GAS * 64) / 63 + CALL_OVERHEAD_GAS) revert PriceReadOutOfGas();
    }

    /// @notice Revert {PriceReadOutOfGas} unless a call capped at
    ///         {GUARD_READ_GAS}, made after `extra` more gas is spent, is
    ///         sure to receive all of it. A capped call receives the smaller
    ///         of its cap and all but 1/64 of what is left after the call's
    ///         own cost (covered by {CALL_OVERHEAD_GAS}).
    function requireReadGas(uint256 extra) internal view {
        if (gasleft() < (GUARD_READ_GAS * 64) / 63 + CALL_OVERHEAD_GAS + extra) {
            revert PriceReadOutOfGas();
        }
    }
}
