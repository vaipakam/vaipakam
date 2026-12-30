// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibIntentTerms} from "./LibIntentTerms.sol";
import {LibFacet} from "./LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibMarketLedger
 * @notice The common ledger of the instant market (InstantMarketDesign §8,
 *         amended by TermAverageAndLinkGuardsDesign §7, #3714, and by
 *         LendingBalanceDesign §3.7, #3811).
 *
 *         **Set aside**, per lending asset: the sum of every lender's lending
 *         balance in it (`setAsideByAsset`, moved by `LibEncumbrance`'s two
 *         balance writers). Exact, and each balance counts once.
 *
 *         **Available**, per lending asset: the sum, over lenders, of the
 *         lesser of the lender's balance and the lender's **open room**, and
 *         zero for a lender whose balance is below its floor (the smallest
 *         fill among its active slots on the asset). Open room is the sum of
 *         the unused exposure (`maxExposure` less live principal) of the
 *         lender's active slots inside their fill window, each counted only
 *         when it is at least the slot's own smallest fill. A slot with a
 *         lend-until time leaves the room at the end of the UTC day in which
 *         its window closes ({closingDay}), so the figure is exact "as of the
 *         start of today (UTC)" with no keeper.
 *
 *         **Lent**, per lending asset and per pair, three figures:
 *         - `all`: the open principal of every ERC-20 loan in the metrics
 *           active set (`Active` or `FallbackPending`), from any route. The
 *           lender-sale vehicle is never in that set, so it never counts.
 *         - `fromSlots`: the part of `all` held from an Auto-lend slot now.
 *           It equals the sum of every slot's live principal, so "how full"
 *           is `fromSlots / (fromSlots + available)`.
 *         - `instant`: the part opened through the instant market.
 *         Declared, and Available per pair, are retired (#3811): with one
 *         balance behind several slots, a sum of typed limits or a per-pair
 *         share of a balance says nothing a reader can use.
 *
 * @dev    Every total is kept by RECONCILING one record per source rather
 *         than by adding and subtracting at each writer:
 *         - a slot records the room it last added to its lender's record, and
 *           its closing day ({syncSlotRoom});
 *         - a lender records, per asset, its open room and the part of it
 *           closing on each of at most `LEDGER_DAY_SLOTS` days, and the
 *           schedule it last put into the asset's Available counter: what it
 *           added today (`put`) and what it put in each day's bucket
 *           (`rec`). {syncLender} takes the old schedule out and puts the new
 *           one in, so the lender's contribution follows min(balance, room)
 *           down at each closing day without a transaction;
 *         - a loan records what it last added to Lent ({syncLoan}).
 *         So no writer can add twice or forget to subtract, and calling a
 *         sync again changes nothing.
 *
 *         A slot's live principal (`lenderIntentLivePrincipal`) is the sum of
 *         the Lent records of the loans it holds: it moves only where a held
 *         loan's record moves ({syncLoan} through
 *         `MarketLedgerFacet.onSlotLoanPrincipal`) or a loan joins or leaves
 *         the slot (`onSlotFilled` / `onSlotReleased`), always by that
 *         record's amount.
 *
 *         Expiry without a transaction: the Available counter keeps, per UTC
 *         day, the amount that leaves at the end of that day, and a `nextDay`
 *         marker. A day's bucket leaves the total once the day has fully
 *         passed, on the next write that touches the counter ({roll}) and in
 *         every read immediately ({availableOf}).
 *
 *         Where each sync runs: {syncSlotRoom} and {syncLender} only on
 *         `MarketLedgerFacet`, the one host of the slot and balance side,
 *         which every writer of a field they read self-calls (`active`,
 *         `maxExposure`, `lendUntil`, `minFillAmount`, the live principal and
 *         the lending balance). {syncLoan} from `LibMetricsHooks` (a loan
 *         entering or leaving the active set) and `LibInterestLedger` (the
 *         one writer of `loan.principal` after origination).
 */
library LibMarketLedger {
    /// @dev The most days one write rolls forward. A counter left untouched
    ///      for longer is rolled by `MarketLedgerFacet.rollMarketLedger`, or
    ///      simply by later writes; reads are exact either way.
    uint256 internal constant MAX_ROLL_DAYS = 31;

    /// @dev `MarketLedgerFacet.onSlotLoanPrincipal(uint256,uint256,uint256)`.
    ///      A literal, not the facet's `.selector`, so this library (inlined
    ///      in every loan-transition facet) does not import the facet;
    ///      `MarketLedgerTest` pins it to the facet's selector.
    bytes4 internal constant ON_SLOT_LOAN_PRINCIPAL =
        bytes4(keccak256("onSlotLoanPrincipal(uint256,uint256,uint256)"));

    /// @notice A lender's record has no place for another closing day.
    ///         Never expected: setting a slot is refused before its lender's
    ///         active slots would close on more days than the record holds
    ///         (`LibLendingBalance.requireRoomForSlot`).
    error LedgerClosingDaysFull(address owner, address lendingAsset);

    /// @dev The most one slot adds to its lender's open room: unused
    ///      exposure above it is recorded as this. It is the cap {syncLender}
    ///      puts on a lending balance, so a lender's share of Available (the
    ///      lesser of balance and open room) and every step of its schedule
    ///      come out the same as from the uncapped rooms: while a capped
    ///      slot's room is in the open room, the room is at least every
    ///      balance it is compared with. And because each slot's share is at
    ///      most 2^128 - 1, the sum of any number of them that can exist
    ///      fits a day's `uint192` exactly (it would take 2^64 slots to
    ///      overflow), so the room recorded for a day is the true sum, and
    ///      taking a slot's share out when its window closes or it changes
    ///      leaves exactly the others.
    uint256 internal constant SLOT_ROOM_CAP = type(uint128).max;

    /// @dev Today's UTC day number. Days are numbered from 1 (day 1 =
    ///      1970-01-01 UTC), so 0 can mean "no lend-until time" in a record
    ///      and "never touched" in a counter.
    function today() internal view returns (uint64) {
        return uint64(block.timestamp / 1 days) + 1;
    }

    /// @dev The day a slot with lend-until time `lendUntil` stops being
    ///      fillable (the window closes `MIN_LEND_WINDOW` before it), or 0 for
    ///      a slot with none.
    function closingDay(uint64 lendUntil) internal pure returns (uint64) {
        if (lendUntil == 0) return 0;
        uint256 closes = uint256(lendUntil) > LibIntentTerms.MIN_LEND_WINDOW
            ? uint256(lendUntil) - LibIntentTerms.MIN_LEND_WINDOW
            : 0;
        return uint64(closes / 1 days) + 1;
    }

    // ─── Open room ─────────────────────────────────────────────────────────

    /// @dev What a slot adds to its lender's open room now: its unused
    ///      exposure, zero when below its smallest fill, when inactive or
    ///      when past its fill window, and at most {SLOT_ROOM_CAP} (an
    ///      unlimited slot reads as that). `day` is the UTC day its window
    ///      closes (0 = none, or no room).
    function slotRoom(LibVaipakam.LenderIntent storage intent, uint256 live)
        internal
        view
        returns (uint192 room, uint64 day)
    {
        if (!intent.active) return (0, 0);
        day = closingDay(intent.lendUntil);
        if (day != 0 && day < today()) return (0, 0);
        uint256 exposure = intent.maxExposure;
        uint256 r = exposure > live ? exposure - live : 0;
        if (r == 0 || r < intent.minFillAmount) return (0, 0);
        room = uint192(r > SLOT_ROOM_CAP ? SLOT_ROOM_CAP : r);
    }

    /// @dev What a slot could lend now: the lesser of its room and its
    ///      owner's balance, zero when that is below its smallest fill.
    function slotCouldFill(LibVaipakam.LenderIntent storage intent, uint256 live, uint256 balance)
        internal
        view
        returns (uint256 amount)
    {
        (uint192 room,) = slotRoom(intent, live);
        amount = room < balance ? room : balance;
        if (amount < intent.minFillAmount) amount = 0;
    }

    /// @dev Reconcile one slot's share of its lender's open room. Does not
    ///      move the Available counter: {syncLender} does, after.
    function syncSlotRoom(
        LibVaipakam.Storage storage s,
        address owner,
        address lendingAsset,
        bytes32 ik,
        LibVaipakam.LenderIntent storage intent,
        uint256 live
    ) internal {
        LibVaipakam.LenderLedgerRecord storage r = s.lenderLedger[owner][lendingAsset];
        uint64 t = today();
        _clearPassedDays(r, t);
        LibVaipakam.SlotRoomRecord storage sr = s.slotRoomRecord[ik];
        (uint192 room, uint64 day) = slotRoom(intent, live);
        uint192 oldRoom = sr.room;
        uint64 oldDay = sr.day;
        if (room == oldRoom && day == oldDay) return;
        // The old share; one whose day has passed was cleared just above.
        if (oldRoom != 0 && (oldDay == 0 || oldDay >= t)) {
            r.room = _less(r.room, oldRoom);
            if (oldDay != 0) _dayMove(r, owner, lendingAsset, oldDay, oldRoom, false);
        }
        if (room != 0) {
            r.room += room;
            if (day != 0) _dayMove(r, owner, lendingAsset, day, room, true);
        }
        sr.room = room;
        sr.day = day;
    }

    /// @dev The lender's open room as of the start of today: the recorded
    ///      room less the part closing on a day that has fully passed.
    function openRoomOf(LibVaipakam.LenderLedgerRecord storage r) internal view returns (uint256 room) {
        room = r.room;
        uint64 t = today();
        uint256 n = r.dayCount;
        for (uint256 i; i < n; ++i) {
            LibVaipakam.LedgerDay storage d = r.closing[i];
            if (d.day < t) room = _less(room, d.amount);
        }
    }

    /// @dev A lender's share of Available for balance `balance` and open
    ///      room `room`: the lesser of the two, and zero below the floor.
    function contribution(uint256 balance, uint256 room, uint256 floor) internal pure returns (uint256) {
        if (balance == 0 || balance < floor) return 0;
        return balance < room ? balance : room;
    }

    // ─── Available ─────────────────────────────────────────────────────────

    /// @dev Reconcile one lender's share of the Available counter of
    ///      `lendingAsset` with its balance and open room now: replace the
    ///      schedule it last put in with the one that holds now. A schedule
    ///      adds the lender's share today and, at the end of each closing
    ///      day, takes out what the share falls by there. Only what differs
    ///      is written (the total once, each day's bucket once, the record's
    ///      entries that changed), so a bucket the lender keeps is never
    ///      emptied and refilled: a reconcile inside a repayment pays for
    ///      the change, not for the whole schedule again.
    /// @return balance  The lender's balance.
    /// @return openRoom The lender's open room now.
    function syncLender(LibVaipakam.Storage storage s, address owner, address lendingAsset)
        internal
        returns (uint256 balance, uint256 openRoom)
    {
        LibVaipakam.DayCounter storage c = s.availableByAsset[lendingAsset];
        roll(c, MAX_ROLL_DAYS);
        LibVaipakam.LenderLedgerRecord storage r = s.lenderLedger[owner][lendingAsset];
        _clearPassedDays(r, today());

        balance = s.lendingBalance[owner][lendingAsset];
        // Capped so `put` fits its record; no real balance reaches it.
        uint256 b = balance > type(uint128).max ? type(uint128).max : balance;
        openRoom = r.room;
        uint256 put = contribution(b, openRoom, r.floor);
        (LibVaipakam.LedgerDay[] memory next, uint256 count) = _schedule(r, b, openRoom, put);
        _replaceSchedule(c, r, put, next, count);
    }

    /// @dev The lender's new schedule: for each closing day, in day order,
    ///      what its share falls by at the end of that day. Only the first
    ///      `count` entries of `out` are used.
    function _schedule(LibVaipakam.LenderLedgerRecord storage r, uint256 b, uint256 openRoom, uint256 put)
        private
        view
        returns (LibVaipakam.LedgerDay[] memory out, uint256 count)
    {
        uint256 n = put == 0 ? 0 : r.dayCount;
        out = new LibVaipakam.LedgerDay[](n);
        if (n == 0) return (out, 0);
        LibVaipakam.LedgerDay[] memory ds = _sortedDays(r, n);
        uint256 room = openRoom;
        uint256 prev = put;
        for (uint256 i; i < n; ++i) {
            room = _less(room, ds[i].amount);
            uint256 cur = b < room ? b : room;
            if (cur < prev) {
                out[count++] = LibVaipakam.LedgerDay({day: ds[i].day, amount: uint192(prev - cur)});
                prev = cur;
            }
        }
    }

    /// @dev Replace the lender's last schedule in the counter with `next`
    ///      (its first `count` entries) and record it. The last schedule's share today is what it put in
    ///      less what has already left through rolled days; each of its
    ///      buckets not rolled yet is moved straight to its new amount.
    function _replaceSchedule(
        LibVaipakam.DayCounter storage c,
        LibVaipakam.LenderLedgerRecord storage r,
        uint256 put,
        LibVaipakam.LedgerDay[] memory next,
        uint256 count
    ) private {
        uint256 still = r.put;
        uint256 m = r.recCount;
        uint64 rolledTo = c.nextDay;
        bool[] memory seen = new bool[](count);
        for (uint256 i; i < m; ++i) {
            LibVaipakam.LedgerDay memory e = r.rec[i];
            if (e.day < rolledTo) {
                still = _less(still, e.amount);
                continue;
            }
            uint256 nu;
            for (uint256 j; j < count; ++j) {
                if (next[j].day == e.day) {
                    nu = next[j].amount;
                    seen[j] = true;
                    break;
                }
            }
            if (nu != e.amount) c.expiring[e.day] = _less(c.expiring[e.day], e.amount) + nu;
        }
        for (uint256 j; j < count; ++j) {
            if (!seen[j]) c.expiring[next[j].day] += next[j].amount;
        }
        if (still != put) c.total = _less(c.total, still) + put;
        if (r.put != put) r.put = uint128(put);
        for (uint256 j; j < count; ++j) {
            LibVaipakam.LedgerDay storage slot = r.rec[j];
            if (j >= m || slot.day != next[j].day || slot.amount != next[j].amount) {
                r.rec[j] = next[j];
            }
        }
        // Entries past the new count are left in place: `recCount` bounds
        // every read of them.
        if (m != count) r.recCount = uint8(count);
    }

    /// @dev The lender's used day places, in ascending day order (at most
    ///      `LEDGER_DAY_SLOTS`, so an insertion sort).
    function _sortedDays(LibVaipakam.LenderLedgerRecord storage r, uint256 n)
        private
        view
        returns (LibVaipakam.LedgerDay[] memory ds)
    {
        ds = new LibVaipakam.LedgerDay[](n);
        for (uint256 i; i < n; ++i) {
            LibVaipakam.LedgerDay memory d = r.closing[i];
            uint256 j = i;
            while (j > 0 && ds[j - 1].day > d.day) {
                ds[j] = ds[j - 1];
                --j;
            }
            ds[j] = d;
        }
    }

    /// @dev Clear every day place whose day has fully passed: its room is
    ///      out of the lender's open room from then on.
    function _clearPassedDays(LibVaipakam.LenderLedgerRecord storage r, uint64 t) private {
        uint256 n = r.dayCount;
        uint256 i;
        while (i < n) {
            LibVaipakam.LedgerDay storage d = r.closing[i];
            if (d.day < t) {
                r.room = _less(r.room, d.amount);
                --n;
                if (i != n) r.closing[i] = r.closing[n];
                delete r.closing[n];
            } else {
                ++i;
            }
        }
        r.dayCount = uint8(n);
    }

    /// @dev Add `amount` to, or take it from, the room closing on `day`.
    function _dayMove(
        LibVaipakam.LenderLedgerRecord storage r,
        address owner,
        address lendingAsset,
        uint64 day,
        uint192 amount,
        bool add
    ) private {
        uint256 n = r.dayCount;
        for (uint256 i; i < n; ++i) {
            LibVaipakam.LedgerDay storage d = r.closing[i];
            if (d.day != day) continue;
            if (add) {
                // Exact: each slot's share is at most {SLOT_ROOM_CAP}, so the
                // sum never reaches the field's limit (this runs inside
                // repayments and defaults, so it must not revert, and a
                // saturated sum could not be taken apart again).
                d.amount += amount;
            } else if (d.amount > amount) {
                d.amount -= amount;
            } else {
                --n;
                if (i != n) r.closing[i] = r.closing[n];
                delete r.closing[n];
                r.dayCount = uint8(n);
            }
            return;
        }
        if (!add) return;
        if (n == LibVaipakam.LEDGER_DAY_SLOTS) revert LedgerClosingDaysFull(owner, lendingAsset);
        r.closing[n] = LibVaipakam.LedgerDay({day: day, amount: amount});
        r.dayCount = uint8(n + 1);
    }

    /// @dev Move `c`'s marker forward over at most `maxDays` fully passed
    ///      days, taking each day's bucket out of the total. `nextDay` is the
    ///      first day whose bucket is still in the total.
    function roll(LibVaipakam.DayCounter storage c, uint256 maxDays) internal {
        uint64 t = today();
        uint64 next = c.nextDay;
        if (next == 0) {
            // First touch: no bucket exists yet, since every bucket is added
            // after a roll and is for today or later.
            c.nextDay = t;
            return;
        }
        if (next >= t) return;
        uint256 total = c.total;
        for (uint256 n; next < t && n < maxDays; ++n) {
            total = _less(total, c.expiring[next]);
            ++next;
        }
        c.total = total;
        c.nextDay = next;
    }

    /// @dev `a - b`, stopping at zero. Every ledger subtraction a close-out
    ///      reaches uses it, so bookkeeping can never refuse a repayment, a
    ///      default or a claim; by construction the operands never cross.
    function _less(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a - b : 0;
    }

    /// @dev The counter's total as of the start of today (UTC): the stored
    ///      total less the buckets of every fully passed day not yet rolled.
    ///      The loop runs over the days since the counter was last written.
    function availableOf(LibVaipakam.DayCounter storage c) internal view returns (uint256 total) {
        total = c.total;
        uint64 next = c.nextDay;
        if (next == 0) return total;
        for (uint64 t = today(); next < t; ++next) {
            total = _less(total, c.expiring[next]);
        }
    }

    // ─── Lent ──────────────────────────────────────────────────────────────

    /// @dev Reconcile one loan's contribution to Lent. A loan counts while it
    ///      is an ERC-20 loan in the metrics active set, at its current
    ///      principal, in `all`, and in `fromSlots` too while a slot holds it.
    ///      A held loan's move also moves its slot's live principal and
    ///      figures, on the ledger's host (`MarketLedgerFacet`), in this step.
    function syncLoan(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan) internal {
        LibVaipakam.LentRecord storage rec = s.loanLentRecord[loan.id];
        uint256 amount = loan.assetType == LibVaipakam.AssetType.ERC20
            && s.activeLoanIdsListPos[loan.id] != 0 ? loan.principal : 0;
        uint256 from = rec.amount;
        if (amount == from) return;
        _moveLent(s, loan, rec, from, amount);
        rec.amount = amount;
        if (rec.fromSlot) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(ON_SLOT_LOAN_PRINCIPAL, loan.id, from, amount),
                IVaipakamErrors.CrossFacetCallFailed.selector
            );
        }
    }

    /// @dev The loan joins its slot (a fill opened it, or a takeover moved it
    ///      in): its current contribution moves into the slot figure, and the
    ///      returned amount into the slot's live principal.
    function markFromSlot(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        internal
        returns (uint256 amount)
    {
        LibVaipakam.LentRecord storage rec = s.loanLentRecord[loan.id];
        if (rec.fromSlot) return 0;
        rec.fromSlot = true;
        amount = rec.amount;
        if (amount == 0) return 0;
        s.lentByAsset[loan.principalAsset].fromSlots += amount;
        s.lentByPair[loan.principalAsset][LibLoanCollateral.pairKeyAsset(loan)].fromSlots += amount;
    }

    /// @dev The loan leaves its slot (the slot's exposure for it is released:
    ///      a claim, a sale, a consolidation, a takeover out, a roll). Its
    ///      contribution leaves the slot figure, and the returned amount
    ///      leaves the slot's live principal. A later takeover into a slot
    ///      ({markFromSlot}) brings it back in.
    function unmarkFromSlot(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        internal
        returns (uint256 amount)
    {
        LibVaipakam.LentRecord storage rec = s.loanLentRecord[loan.id];
        if (!rec.fromSlot) return 0;
        rec.fromSlot = false;
        amount = rec.amount;
        if (amount == 0) return 0;
        LibVaipakam.LentTotals storage a = s.lentByAsset[loan.principalAsset];
        LibVaipakam.LentTotals storage p = s.lentByPair[loan.principalAsset][LibLoanCollateral.pairKeyAsset(loan)];
        a.fromSlots = _less(a.fromSlots, amount);
        p.fromSlots = _less(p.fromSlots, amount);
    }

    /// @dev The loan was opened through the instant market (#3656). Called
    ///      once, at opening; its current contribution moves into the instant
    ///      figure as well.
    function markInstant(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan) internal {
        LibVaipakam.LentRecord storage rec = s.loanLentRecord[loan.id];
        if (rec.instant) return;
        rec.instant = true;
        uint256 amount = rec.amount;
        if (amount == 0) return;
        s.lentByAsset[loan.principalAsset].instant += amount;
        s.lentByPair[loan.principalAsset][LibLoanCollateral.pairKeyAsset(loan)].instant += amount;
    }

    /// @dev #4191 — the loan's collateral asset changed from `oldCollateral`
    ///      to `loan.collateralAsset` (a collateral swap). Its contribution to
    ///      the Lent figures by pair moves from the old pair to the new one, in
    ///      every figure it counts in. The by-asset figures and the slot's
    ///      live principal are unchanged: neither is keyed by the collateral.
    function movePair(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, address oldCollateral)
        internal
    {
        LibVaipakam.LentRecord storage rec = s.loanLentRecord[loan.id];
        uint256 amount = rec.amount;
        if (amount == 0) return;
        _shift(s.lentByPair[loan.principalAsset][oldCollateral], amount, 0, rec.fromSlot, rec.instant);
        _shift(s.lentByPair[loan.principalAsset][LibLoanCollateral.pairKeyAsset(loan)], 0, amount, rec.fromSlot, rec.instant);
    }

    function _moveLent(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        LibVaipakam.LentRecord storage rec,
        uint256 from,
        uint256 to
    ) private {
        bool fromSlot = rec.fromSlot;
        bool instant = rec.instant;
        // PRC-663 — a priced loan's principal counts towards its asset's
        // lending limit. Whether a loan is priced is fixed at its opening, so
        // what was added is what comes off.
        if (LibVaipakam.loanPriced(loan)) {
            uint256 owed = s.pricedPrincipalOwed[loan.principalAsset];
            s.pricedPrincipalOwed[loan.principalAsset] = _less(owed, from) + to;
        }
        _shift(s.lentByAsset[loan.principalAsset], from, to, fromSlot, instant);
        _shift(s.lentByPair[loan.principalAsset][LibLoanCollateral.pairKeyAsset(loan)], from, to, fromSlot, instant);
    }

    function _shift(LibVaipakam.LentTotals storage t, uint256 from, uint256 to, bool fromSlot, bool instant)
        private
    {
        t.all = _less(t.all, from) + to;
        if (fromSlot) t.fromSlots = _less(t.fromSlots, from) + to;
        if (instant) t.instant = _less(t.instant, from) + to;
    }
}
