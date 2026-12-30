// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibInterestLedger} from "./LibInterestLedger.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibPausable} from "./LibPausable.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";

/**
 * @title  LibLastSale
 * @author Vaipakam Developer Team
 * @notice The rules of the last resort of a loan priced at opening whose
 *         price source has ended (#3640) that need no other contract:
 *         whether a last sale stands, how long it has run, what is for sale
 *         and what the collateral costs now. Whether a source has ended is
 *         `LastSaleViewFacet`'s to say ({ILastSale}).
 *
 *         The guard alone says that a source has ended
 *         ({IPriceSilence.silenceRecord}), worked out in the call that asks:
 *         it is false as soon as the source answers or the guard vouches for
 *         a price of the asset. Nothing here reads a price.
 */
library LibLastSale {
    /// @dev The price never halves in less than an hour, so a buyer who is a
    ///      block late never finds a much lower one.
    uint256 internal constant FASTEST_HALVING = 1 hours;
    /// @dev Bounds the sums; no sale has this many whole hours in its fast
    ///      third (a sale of 7 days has 56).
    uint256 internal constant MOST_HALVINGS = 128;

    /// @notice What is for sale: every asset of the collateral with an amount
    ///      left, in the collateral's order.
    function lotOf(LibVaipakam.Loan storage loan)
        internal
        view
        returns (address[] memory assets, uint256[] memory amounts)
    {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        uint256 n;
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount != 0) ++n;
        }
        assets = new address[](n);
        amounts = new uint256[](n);
        for (uint256 i = legs.length; i != 0; --i) {
            if (legs[i - 1].amount == 0) continue;
            --n;
            (assets[n], amounts[n]) = (legs[i - 1].asset, legs[i - 1].amount);
        }
    }

    /// @notice Whether the loan's last sale rests on the record `rec` of
    ///         `asset`, and on the loan's term as it runs now. A source that
    ///         answered in between made its record a new one, so an earlier
    ///         sale no longer stands and a new one starts at its first price.
    function standsOn(
        LibVaipakam.LastSale storage sale,
        LibVaipakam.Loan storage loan,
        address asset,
        IPriceSilence.SilenceRecord memory rec
    ) internal view returns (bool) {
        return sale.startedAt != 0 && rec.ended && sale.asset == asset && sale.source == rec.source
            && sale.recordedAt == rec.recordedAt && sale.loanStart == loan.startTime;
    }

    /// @notice Seconds the sale has run: a pause of the platform and an
    ///         outage of the network with its recovery window stand still.
    ///         Where the two overlap both are left out, so the sale never
    ///         ends early.
    function ranFor(LibVaipakam.LastSale storage sale) internal view returns (uint256) {
        return ranSince(sale.startedAt);
    }

    /// @notice {ranFor} for a sale started at `from`, whichever sale it is.
    function ranSince(uint256 from) internal view returns (uint256) {
        uint256 still =
            LibPausable.pausedSecondsBetween(from, block.timestamp) + LibLoanClock.outageBetween(from, block.timestamp);
        uint256 gone = block.timestamp - from;
        return gone > still ? gone - still : 0;
    }

    /// @notice The shape of the price, set once when the sale starts, so what
    ///         is paid on the loan meanwhile lowers only where the price ends:
    ///         - `slowFrom`: what the two slow thirds are a multiple of. What
    ///           the loan owes at the start, or more where that is so little
    ///           that the fast third could not come down to it at one halving
    ///           an hour;
    ///         - `halvings`: how often the price halves in the fast third, the
    ///           fewest that start it at least `2^f` times above four times
    ///           {baseOf} the loan, where `f` is the setting, or the whole
    ///           hours of the third when those are fewer.
    /// @param setting The setting: halvings in the first third.
    /// @param length  The sale's length in seconds.
    /// @param base    {baseOf} the loan.
    /// @param owed    What the loan owes at the start.
    function shapeOf(uint256 setting, uint256 length, uint256 base, uint256 owed)
        internal
        pure
        returns (uint256 slowFrom, uint8 halvings)
    {
        uint256 most = Math.min(length / 3 / FASTEST_HALVING, MOST_HALVINGS);
        uint256 f = Math.min(setting, most);
        slowFrom = Math.max(Math.max(owed, 1), Math.ceilDiv(base, 2 ** (most - f)));
        uint256 top = _doubled(base, f);
        uint256 n;
        while (n < most && _doubled(slowFrom, n) < top) ++n;
        // safe: `n` is at most `most`, which fits.
        // forge-lint: disable-next-line(unsafe-typecast)
        halvings = uint8(n);
    }

    /// @notice The price of the whole lot once the sale has run for `ran`
    ///         seconds. In the first third it halves `halvings` times, down to
    ///         four times `slowFrom`; in the second it falls to twice that; in
    ///         the last from there to what the loan owes now. It falls evenly
    ///         inside each step and is rounded up. It never reverts, is never
    ///         below `owed`, and is exactly that at the end.
    /// @param owed What the loan owes now.
    function priceAt(LibVaipakam.LastSale storage sale, uint256 owed, uint256 ran) internal view returns (uint256) {
        return priceOf(sale.saleFor, sale.slowFrom, sale.halvings, owed, ran);
    }

    /// @notice {priceAt} from the figures themselves, for every sale that
    ///         falls this way.
    /// @param length    Seconds the sale runs for.
    /// @param slow      `slowFrom` of {shapeOf}.
    /// @param halvings  `halvings` of {shapeOf}.
    /// @param owed      Where the price ends.
    /// @param ran       Seconds the sale has run.
    function priceOf(uint256 length, uint256 slow, uint256 halvings, uint256 owed, uint256 ran)
        internal
        pure
        returns (uint256)
    {
        if (ran >= length) return owed;
        uint256 third = length / 3;
        uint256 twice = Math.saturatingMul(slow, 2);
        uint256 price;
        if (ran < third) {
            uint256 halves = halvings * (third - ran);
            uint256 low = _doubled(Math.saturatingMul(slow, 4), halves / third);
            price = Math.saturatingAdd(low, Math.mulDiv(low, halves % third, third, Math.Rounding.Ceil));
        } else if (ran < 2 * third) {
            price = Math.saturatingAdd(twice, Math.mulDiv(twice, 2 * third - ran, third, Math.Rounding.Ceil));
        } else {
            // A late fee can lift what is owed above twice a small `slow`.
            uint256 above = Math.saturatingSub(twice, owed);
            price = owed + Math.mulDiv(above, length - ran, length - 2 * third, Math.Rounding.Ceil);
        }
        return Math.max(price, owed);
    }

    /// @dev `x` doubled `n` times, held at the largest number there is.
    function _doubled(uint256 x, uint256 n) private pure returns (uint256) {
        return Math.saturatingMul(x, 2 ** n);
    }

    /// @notice What the sale's start is a multiple of: the larger of the
    ///         principal the loan opened with and what it owes now, so a part
    ///         repayment never lowers where the price starts.
    /// @param owed What the loan owes now.
    function baseOf(LibVaipakam.Loan storage loan, uint256 owed) internal view returns (uint256) {
        return Math.max(LibInterestLedger.openedPrincipal(LibVaipakam.storageSlot(), loan), owed);
    }
}
