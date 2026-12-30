// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibNumeraireValue} from "./LibNumeraireValue.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";

/**
 * @title  LibOutflowRule
 * @author Vaipakam Developer Team
 * @notice THE rule of the withdrawal limit (#3206,
 *         `docs/DesignsAndPlans/OutflowLimiterDesign.md`): the 24-hour window,
 *         the rooms and their refill, what makes a withdrawal wait, and what
 *         a waiting one may be paid when it is released. It is written once,
 *         here, and applied by two lines that share nothing else (#4230,
 *         VLT-730): the platform's (`LibOutflowLimiter`), and the vault's own
 *         (`VaultLimit`). Each passes its own {Line}, its own reading of the
 *         price and the settings, and its own clock, so neither can wave a
 *         withdrawal past the other.
 * @dev    Pure of any storage of its own and of any call but {quote}. A line
 *         keeps one {Line} per account; the platform's room, which all vaults
 *         share, is only the platform line's, so it is passed in as the room
 *         it has now ({NO_SHARED_ROOM} for the vault's line).
 */
library LibOutflowRule {
    // ─── Why a withdrawal waits ──────────────────────────────────────────

    uint8 internal constant REASON_NONE = 0;
    uint8 internal constant REASON_THRESHOLD = 1;
    uint8 internal constant REASON_PRICE = 2;
    uint8 internal constant REASON_NUMERAIRE = 3;
    uint8 internal constant REASON_VAULT_ROOM = 4;
    uint8 internal constant REASON_PLATFORM_ROOM = 5;
    uint8 internal constant REASON_NFT_ROOM = 6;
    /// @dev The vault's room, and all vaults' room, in the asset's own units.
    uint8 internal constant REASON_VAULT_UNITS = 7;
    uint8 internal constant REASON_PLATFORM_UNITS = 8;

    // ─── Whether an asset has a room in the unit of account ──────────────

    /// @notice What a room in the unit of account does for an ERC-20 now.
    ///         `InForce`: it binds each withdrawal. `None`: the asset has no
    ///         price source, so it counts 0 and no such room applies to it
    ///         (its room in its own units may, where the settings name one).
    ///         `PriceNotTrusted`: the asset has a price that is not vouched
    ///         for, so withdrawals wait for the price, whatever the room
    ///         holds. `OtherUnit`: the settings are in another unit of
    ///         account than the prices, so withdrawals wait for that.
    enum RoomState {
        InForce,
        None,
        PriceNotTrusted,
        OtherUnit
    }

    /// @dev The one test behind {assess} and the reads of the rooms.
    function roomState(IPriceGuard.PriceStatus status, bytes32 numeraire, bytes32 unit)
        internal
        pure
        returns (RoomState)
    {
        if (status == IPriceGuard.PriceStatus.Unavailable) return RoomState.None;
        if (status != IPriceGuard.PriceStatus.Priced) return RoomState.PriceNotTrusted;
        return numeraire == unit ? RoomState.InForce : RoomState.OtherUnit;
    }

    // ─── How far the limit still binds a release ─────────────────────────

    /// @notice Before the waiting withdrawal's last date, from it, from the
    ///         end after it, and in an escape ({planRelease}).
    uint8 internal constant STAGE_ORDINARY = 0;
    uint8 internal constant STAGE_LAST = 1;
    uint8 internal constant STAGE_END = 2;
    uint8 internal constant STAGE_ESCAPE = 3;

    /// @notice After its last date, the time from which what is left of a
    ///         withdrawal is paid whole. Fixed: no setting changes it.
    uint256 internal constant END_WAIT = 30 days;

    /// @notice The shared room of a line that has none.
    uint256 internal constant NO_SHARED_ROOM = type(uint256).max;

    /// @dev The meter holds the current hour and the 24 before it.
    uint256 private constant HOURS = 25;
    uint256 internal constant UNIT = 1e18;
    uint256 private constant FIELD_MAX = type(uint32).max;

    // ─── What a line keeps ───────────────────────────────────────────────

    /// @notice One account's withdrawal meter. `sums` holds 25 hourly totals
    ///         of what was paid to a wallet, in whole units of the unit of
    ///         account rounded up, as saturating 32-bit fields, eight to a
    ///         word; the total for hour `h` sits at position `h % 25`. `hour`
    ///         is the last hour written, so every position for an hour since
    ///         then is cleared before it is read. `reserved` is the sum of the
    ///         account's queued rows' recorded values. `tag` is the unit of
    ///         account the sums are in.
    struct Meter {
        uint256[4] sums;
        uint64 hour;
        uint128 reserved;
        bytes32 tag;
    }

    /// @notice A room, kept as what was drawn: the room now is the capacity
    ///         less what was drawn, after the refill since `last`. An
    ///         unwritten room is full.
    struct Bucket {
        uint128 drawn;
        uint64 last;
    }

    /// @notice One account in one line: its meter, its room per ERC-20 in the
    ///         unit of account, its NFT count, and its room per ERC-20 in the
    ///         token's own units, for a token the settings give one.
    struct Line {
        Meter meter;
        Bucket nftRoom;
        mapping(address asset => Bucket) rooms;
        mapping(address asset => Bucket) unitRooms;
    }

    // ─── What the rule is asked, and says ────────────────────────────────

    /// @notice What is needed to value an asset, as {quote} read it.
    struct Quote {
        IPriceGuard.PriceStatus status;
        uint256 price;
        uint8 dec;
        uint8 tokenDec;
    }

    /// @notice One withdrawal, new or waiting, with what its line read for
    ///         it: the settings, the price, the unit of account the prices
    ///         are in, the room the line shares with other accounts, and what
    ///         the account's waiting withdrawals hold of its threshold (whole
    ///         units). `trusted`: it goes to an address the owner trusts, so
    ///         the threshold does not hold it; it is counted all the same and
    ///         the rooms bind it (VLT-095). `own`: how much of the amount is
    ///         the owner's own recent addition, which asks and draws nothing
    ///         of a shared room. `unitCap` and `unitRefill`: the account's
    ///         room in the token's own units (cap 0 = the token has none), and
    ///         `sharedUnits` what the line's accounts have left of theirs.
    struct Ask {
        bool erc20;
        address asset;
        uint256 amount;
        bytes32 unit;
        uint256 sharedRoom;
        uint256 reserved;
        bool trusted;
        uint256 own;
        uint256 unitCap;
        uint256 unitRefill;
        uint256 sharedUnits;
        Quote q;
        IOutflowLimitConfig.Limits l;
    }

    /// @notice What the limit says of a new withdrawal now.
    struct Verdict {
        uint8 reason;
        bool priced;
        uint256 value;
        uint64 delay;
    }

    /// @notice How a payment is counted.
    enum Count {
        None, // an asset with no price: no value
        Nft, // one off the vault's NFT count
        Value, // its value, in the window and the rooms
        Whole // no value known: the whole threshold, and the vault's own room emptied
    }

    /// @notice A waiting withdrawal, or the part of it asked for, as its
    ///         release is planned: its value when it was held (1e18, 0 = none
    ///         was recorded), how far the limit still binds it (`STAGE_*`),
    ///         and whether its price source has ended ({IPriceSilence}).
    struct Held {
        uint256 value;
        uint8 stage;
        bool ended;
    }

    /// @notice What a release may do now ({planRelease}).
    /// @param reason     Why nothing may be paid (`REASON_*`, 0 = something may).
    /// @param payNow     All of it, or the part the rooms allow.
    /// @param count      How the payment counts.
    /// @param value      Its value for the window and the shared room.
    /// @param vaultValue What the account's own room counts for it.
    /// @param room       The account's room that was asked last, for a refusal.
    /// @param roomAt     When the account's own rooms cover all of it or are
    ///                   full; 0 when none of them holds it.
    /// @param wantShared The shared room all of it asks for; 0 when that room
    ///                   does not bind it.
    /// @param wantUnits  The same in the token's own units.
    struct Release {
        uint8 reason;
        uint256 payNow;
        Count count;
        uint256 value;
        uint256 vaultValue;
        uint256 room;
        uint256 roomAt;
        uint256 wantShared;
        uint256 wantUnits;
    }

    /// @notice A queued withdrawal's release waits for a vouched price of
    ///         `asset` (`status`: the guard's `PriceStatus`, or `Divergent`
    ///         when the token's decimals do not read).
    error OutflowWaitsForPrice(address asset, uint8 status);
    /// @notice A queued withdrawal's release waits until the settings are in
    ///         the platform's unit of account again.
    error OutflowWaitsForNumeraire(bytes32 settings, bytes32 platform);
    /// @notice No room for `asset` now; the release can be sent again once
    ///         either room refills. `platformRoom` is {NO_SHARED_ROOM} where
    ///         the refusing line has no shared room.
    error OutflowRoomEmpty(address asset, uint256 vaultRoom, uint256 platformRoom);
    /// @notice As {OutflowRoomEmpty}, for the rooms in the token's own units.
    ///         They hold nothing from the withdrawal's last date on.
    error OutflowUnitRoomEmpty(address asset, uint256 vaultRoom, uint256 platformRoom);

    // ─── The price ───────────────────────────────────────────────────────

    /// @notice Everything the limit needs to value `asset` through `guard`,
    ///         read in this one place: the guard's status, the price with its
    ///         decimals and the token's own decimals. Only an ERC-20 has a
    ///         price. A guarded price whose token decimals do not read is not
    ///         vouched for (`Divergent`), so an ordinary withdrawal waits and
    ///         an escape pays and counts the whole threshold. Too little gas
    ///         for either read reverts {LibPriceGuard.PriceReadOutOfGas}, so
    ///         the caller's gas never picks the answer.
    function quote(IPriceGuard guard, bool erc20, address asset) internal view returns (Quote memory q) {
        if (!erc20) return q;
        (q.status, q.price, q.dec) = guard.getAssetPriceStatus{gas: LibPriceGuard.GUARD_READ_GAS}(asset);
        if (q.status != IPriceGuard.PriceStatus.Priced) return Quote(q.status, 0, 0, 0);
        bool ok;
        (ok, q.tokenDec) = LibNumeraireValue.tryTokenDecimals(asset);
        if (!ok) return Quote(IPriceGuard.PriceStatus.Divergent, 0, 0, 0);
    }

    /// @notice Whether a guarded price of the asset is not vouched for now.
    function unvouched(Quote memory q) internal pure returns (bool) {
        return q.status != IPriceGuard.PriceStatus.Unavailable && q.status != IPriceGuard.PriceStatus.Priced;
    }

    function _valueOf(Ask memory a) private pure returns (uint256) {
        return LibNumeraireValue.toValue(a.amount, a.q.price, a.q.dec, a.q.tokenDec, true);
    }

    /// @notice Whole units of `value`, rounded up.
    function whole(uint256 value) internal pure returns (uint256) {
        return (value + UNIT - 1) / UNIT;
    }

    // ─── The meter ───────────────────────────────────────────────────────

    function _hourNow() private view returns (uint64) {
        return uint64(block.timestamp / 1 hours);
    }

    function _field(uint256[4] storage sums, uint256 pos) private view returns (uint256) {
        return (sums[pos / 8] >> ((pos % 8) * 32)) & FIELD_MAX;
    }

    function _setField(uint256[4] storage sums, uint256 pos, uint256 v) private {
        uint256 shift = (pos % 8) * 32;
        uint256 w = sums[pos / 8];
        sums[pos / 8] = (w & ~(FIELD_MAX << shift)) | (v << shift);
    }

    /// @notice The account's total paid to a wallet over the current hour and
    ///         the 24 before it, in whole units.
    function windowTotal(Meter storage m) internal view returns (uint256 total) {
        uint256 nowH = _hourNow();
        uint256 last = m.hour;
        for (uint256 i; i < HOURS; ++i) {
            if (nowH < i) break;
            uint256 h = nowH - i;
            // A position is valid for hours up to the last one written and
            // no more than 24 before it; older data was cleared on write.
            if (h <= last && h + HOURS > last) total += _field(m.sums, h % HOURS);
        }
    }

    /// @dev Move the meter to the current hour, clearing every position
    ///      reused since the last write.
    function _roll(Meter storage m) private returns (uint256 pos) {
        uint64 nowH = _hourNow();
        uint64 last = m.hour;
        if (nowH > last) {
            uint256 gap = nowH - last;
            if (gap > HOURS) gap = HOURS;
            for (uint256 i; i < gap; ++i) {
                _setField(m.sums, (uint256(nowH) - i) % HOURS, 0);
            }
            m.hour = nowH;
        }
        return uint256(nowH) % HOURS;
    }

    /// @dev Whether every hour the meter holds has left the window.
    function _meterEmpty(Meter storage m) private view returns (bool) {
        return uint256(_hourNow()) >= uint256(m.hour) + HOURS;
    }

    /// @dev Add `whole` to the current hour, saturating.
    function _count(Meter storage m, uint256 whole, bytes32 tag) private {
        if (m.tag != tag) m.tag = tag;
        uint256 pos = _roll(m);
        uint256 v = _field(m.sums, pos) + whole;
        _setField(m.sums, pos, v > FIELD_MAX ? FIELD_MAX : v);
    }

    // ─── Rooms ───────────────────────────────────────────────────────────

    /// @notice What `b` has left now, against capacity `cap` refilling from
    ///         empty in `refill` seconds.
    function room(Bucket storage b, uint256 cap, uint256 refill)
        internal
        view
        returns (uint256)
    {
        uint256 d = _drawnNow(b, cap, refill);
        return cap > d ? cap - d : 0;
    }

    function _drawnNow(Bucket storage b, uint256 cap, uint256 refill)
        private
        view
        returns (uint256)
    {
        uint256 drawn = b.drawn;
        if (drawn == 0) return 0;
        uint256 back = refill == 0 ? drawn : (cap * (block.timestamp - b.last)) / refill;
        return drawn > back ? drawn - back : 0;
    }

    /// @notice When the room of `b` reaches `want`, or is full if `want` is
    ///         more than it holds. Now when it already does.
    function roomAt(Bucket storage b, uint256 want, uint256 cap, uint256 refill) internal view returns (uint256) {
        uint256 drawn = b.drawn;
        uint256 keep = want < cap ? cap - want : 0;
        if (drawn <= keep || cap == 0) return block.timestamp;
        // Rounded up: at that second the room does cover it.
        uint256 at = uint256(b.last) + ((drawn - keep) * refill + cap - 1) / cap;
        return at > block.timestamp ? at : block.timestamp;
    }

    /// @notice Draw `value` from `b`, never past empty (so an overdraw by the
    ///      escape refills in at most one refill time).
    ///      The refill is whole units (`cap * elapsed / refill`, rounded
    ///      down), so the clock advances only by the time the units refilled
    ///      so far took (rounded up), and the fraction of a unit already
    ///      earned is kept for the next read: a room drawn often refills at
    ///      its stated rate (OutflowLimiterDesign section 5). Once the room
    ///      is full the clock starts again from now.
    function draw(Bucket storage b, uint256 value, uint256 cap, uint256 refill) internal {
        uint256 drawn = b.drawn;
        uint256 last = b.last;
        uint256 back = (drawn == 0 || refill == 0) ? drawn : (cap * (block.timestamp - last)) / refill;
        uint256 d;
        if (back >= drawn) {
            last = block.timestamp;
        } else {
            d = drawn - back;
            // The time `back` whole units took, rounded up so the kept
            // fraction never exceeds what was earned; never past now.
            uint256 spent = (back * refill + cap - 1) / cap;
            last += spent;
            if (last > block.timestamp) last = block.timestamp;
        }
        d = value < cap ? d + value : cap;
        if (d > cap) d = cap;
        b.drawn = uint128(d);
        b.last = uint64(last);
    }

    // ─── A new withdrawal ────────────────────────────────────────────────

    /// @notice What the limit says of the withdrawal `a` from the account of
    ///         `ln` now. A view: nothing is counted.
    function assess(Line storage ln, Ask memory a) internal view returns (Verdict memory v) {
        v.delay = a.l.delay;
        if (!a.erc20) {
            if (room(ln.nftRoom, a.l.nftCap, a.l.nftRefill) < 1) v.reason = REASON_NFT_ROOM;
            return v;
        }
        RoomState state = roomState(a.q.status, a.l.numeraire, a.unit);
        if (state != RoomState.None) {
            if (state == RoomState.PriceNotTrusted) {
                v.reason = REASON_PRICE;
                return v;
            }
            Meter storage m = ln.meter;
            if (state == RoomState.OtherUnit || (m.tag != 0 && m.tag != a.l.numeraire && !_meterEmpty(m))) {
                v.reason = REASON_NUMERAIRE;
                return v;
            }
            v.priced = true;
            v.value = _valueOf(a);
            if (!a.trusted && (windowTotal(m) + a.reserved + whole(v.value)) * UNIT > a.l.threshold) {
                v.reason = REASON_THRESHOLD;
            } else if (room(ln.rooms[a.asset], a.l.vaultCap, a.l.vaultRefill) < v.value) {
                v.reason = REASON_VAULT_ROOM;
            } else if (a.sharedRoom < othersPart(v.value, a.amount, a.own)) {
                v.reason = REASON_PLATFORM_ROOM;
            }
        }
        if (v.reason == REASON_NONE && a.unitCap != 0) {
            if (room(ln.unitRooms[a.asset], a.unitCap, a.unitRefill) < a.amount) v.reason = REASON_VAULT_UNITS;
            else if (a.sharedUnits < _others(a)) v.reason = REASON_PLATFORM_UNITS;
        }
    }

    /// @dev The units of `a` that are not the owner's own recent addition.
    function _others(Ask memory a) private pure returns (uint256) {
        return a.own < a.amount ? a.amount - a.own : 0;
    }

    /// @notice The share of `value` that belongs to the units of `amount`
    ///         beyond the owner's own addition `own`, rounded up: what a
    ///         shared room is asked for and drawn by.
    function othersPart(uint256 value, uint256 amount, uint256 own) internal pure returns (uint256) {
        if (own == 0) return value;
        if (own >= amount) return 0;
        return Math.mulDiv(value, amount - own, amount, Math.Rounding.Ceil);
    }

    /// @notice How a withdrawal that {assess} let go (`v`) is counted.
    function countOf(Ask memory a, Verdict memory v) internal pure returns (Count) {
        if (!a.erc20) return Count.Nft;
        return v.priced ? Count.Value : Count.None;
    }

    /// @notice The largest part of the ERC-20 withdrawal `a` that {assess}
    ///         lets go at once: all of it when nothing holds it, else what the
    ///         tightest of the threshold and the rooms still covers, or 0 when
    ///         the hold is not one of amount.
    function payableNow(Line storage ln, Ask memory a) internal view returns (uint256 amount) {
        Verdict memory v = assess(ln, a);
        amount = a.amount;
        if (v.reason == REASON_NONE) return amount;
        if (v.reason == REASON_PRICE || v.reason == REASON_NUMERAIRE) return 0;
        if (v.priced) {
            Meter storage m = ln.meter;
            // The threshold is read in whole units, so only whole units are left.
            uint256 used = windowTotal(m) + a.reserved;
            uint256 most = a.l.threshold / UNIT;
            uint256 left = a.trusted ? type(uint256).max : most > used ? (most - used) * UNIT : 0;
            uint256 r = room(ln.rooms[a.asset], a.l.vaultCap, a.l.vaultRefill);
            amount = _least(amount, _amountOf(a, r < left ? r : left));
            if (a.sharedRoom < v.value) amount = _least(amount, _amountOf(a, a.sharedRoom) + a.own);
        }
        if (a.unitCap != 0) {
            amount = _least(amount, room(ln.unitRooms[a.asset], a.unitCap, a.unitRefill));
            if (a.sharedUnits < amount) amount = _least(amount, a.sharedUnits + a.own);
        }
    }

    function _amountOf(Ask memory a, uint256 value) private pure returns (uint256) {
        return LibNumeraireValue.toAmount(value, a.q.price, a.q.dec, a.q.tokenDec, false);
    }

    function _least(uint256 x, uint256 y) private pure returns (uint256) {
        return x < y ? x : y;
    }

    // ─── A waiting withdrawal's release ──────────────────────────────────

    /**
     * @notice THE release rule: what the release of the waiting withdrawal
     *         `a`, held as `h` says, may pay now, and how it counts. The
     *         escape, which waits for nothing of the limit, is counted by it
     *         too. A view that refuses nothing itself: `reason` says why
     *         nothing may be paid, and {refuse} is the refusal. The line
     *         applies the rest with {count} and {unreserve}.
     * @dev    By `h.stage`:
     *         - ordinary: the price must be vouched for, or its source have
     *           ended (then the wait it served is enough and it is paid
     *           whole, VLT-057); the units of account must match; every room
     *           binds, at the larger of the value when held and now (VLT-702,
     *           VLT-703). The owner's own recent addition is paid first and
     *           asks nothing of a shared room.
     *         - from the last date: only the account's own room in the unit of
     *           account binds, at the lower of the two values. A value of zero
     *           when held means that none was recorded, so it is never the
     *           lower one. With neither value it is paid whole. One unit worth
     *           more than the room holds is paid once the room is full, and
     *           empties it.
     *         - from the end, and in the escape: whole.
     *         A part counts at its share of both values. The window and the
     *         shared room always count the larger one.
     */
    function planRelease(Line storage ln, Ask memory a, Held memory h) internal view returns (Release memory r) {
        bool whole_ = h.stage == STAGE_END || h.stage == STAGE_ESCAPE;
        r.payNow = a.amount;
        if (!a.erc20) {
            r.count = Count.Nft;
            r.room = room(ln.nftRoom, a.l.nftCap, a.l.nftRefill);
            if (whole_ || r.room >= 1) return r;
            r.roomAt = roomAt(ln.nftRoom, 1, a.l.nftCap, a.l.nftRefill);
            return _none(r, REASON_NFT_ROOM);
        }
        if (a.q.status != IPriceGuard.PriceStatus.Unavailable) {
            bool vouched = a.q.status == IPriceGuard.PriceStatus.Priced;
            bool known = vouched && a.l.numeraire == a.unit;
            if (!known && !whole_) {
                if (!vouched && h.ended) whole_ = true;
                else if (h.stage == STAGE_ORDINARY) return _none(r, vouched ? REASON_NUMERAIRE : REASON_PRICE);
            }
            uint256 valueNow = known ? _valueOf(a) : 0;
            r.value = valueNow > h.value ? valueNow : h.value;
            r.vaultValue = r.value;
            if ((h.stage == STAGE_LAST || h.stage == STAGE_END) && valueNow != 0 && h.value != 0) {
                r.vaultValue = _least(valueNow, h.value);
            }
            r.count = known || h.value != 0 ? Count.Value : Count.Whole;
            if (r.count == Count.Whole) return r;
        }
        if (whole_) return r;
        uint8 short_ = _planValueRooms(ln, a, h.stage, r);
        if (h.stage == STAGE_ORDINARY && a.unitCap != 0) short_ = _planUnitRooms(ln, a, r, short_);
        if (r.payNow == 0) return _none(r, short_);
        if (r.payNow < a.amount) {
            r.value = (r.value * r.payNow + a.amount - 1) / a.amount;
            r.vaultValue = (r.vaultValue * r.payNow + a.amount - 1) / a.amount;
        }
    }

    function _none(Release memory r, uint8 reason) private pure returns (Release memory) {
        r.reason = reason;
        r.payNow = 0;
        return r;
    }

    /// @dev Lower `r.payNow` to what the rooms in the unit of account that
    ///      bind at `stage` allow, and say which one did (0 = none).
    function _planValueRooms(Line storage ln, Ask memory a, uint8 stage, Release memory r)
        private
        view
        returns (uint8 short_)
    {
        if (r.value == 0) return REASON_NONE;
        Bucket storage b = ln.rooms[a.asset];
        r.room = room(b, a.l.vaultCap, a.l.vaultRefill);
        if (r.room < r.vaultValue) {
            r.payNow = (a.amount * r.room) / r.vaultValue;
            short_ = REASON_VAULT_ROOM;
            r.roomAt = roomAt(b, r.vaultValue, a.l.vaultCap, a.l.vaultRefill);
            // One unit worth more than the room holds waits for a full room.
            if (r.payNow == 0 && stage == STAGE_LAST && r.room >= a.l.vaultCap) r.payNow = 1;
        }
        if (stage != STAGE_ORDINARY) return short_;
        r.wantShared = othersPart(r.value, a.amount, a.own);
        if (a.sharedRoom >= r.wantShared) return short_;
        uint256 most = a.own + (a.amount * a.sharedRoom) / r.value;
        if (most < r.payNow) {
            r.payNow = most;
            short_ = REASON_PLATFORM_ROOM;
        }
    }

    /// @dev The same for the rooms in the token's own units, which bind an
    ///      asset without a price too, and only before the last date.
    function _planUnitRooms(Line storage ln, Ask memory a, Release memory r, uint8 short_)
        private
        view
        returns (uint8)
    {
        Bucket storage b = ln.unitRooms[a.asset];
        uint256 left = room(b, a.unitCap, a.unitRefill);
        if (left < a.amount) {
            uint256 at = roomAt(b, a.amount, a.unitCap, a.unitRefill);
            if (at > r.roomAt) r.roomAt = at;
        }
        if (left < r.payNow) {
            r.payNow = left;
            r.room = left;
            short_ = REASON_VAULT_UNITS;
        }
        r.wantUnits = _others(a);
        if (a.sharedUnits < r.wantUnits && a.sharedUnits + a.own < r.payNow) {
            r.payNow = a.sharedUnits + a.own;
            r.room = left;
            short_ = REASON_PLATFORM_UNITS;
        }
        return short_;
    }

    /// @notice Refuse a release by the name of what holds it.
    function refuse(Release memory r, Ask memory a) internal pure {
        if (r.reason == REASON_PRICE) revert OutflowWaitsForPrice(a.asset, uint8(a.q.status));
        if (r.reason == REASON_NUMERAIRE) revert OutflowWaitsForNumeraire(a.l.numeraire, a.unit);
        if (r.reason == REASON_NFT_ROOM) revert OutflowRoomEmpty(a.asset, r.room, 0);
        if (r.reason == REASON_VAULT_UNITS || r.reason == REASON_PLATFORM_UNITS) {
            revert OutflowUnitRoomEmpty(a.asset, r.room, a.sharedUnits);
        }
        revert OutflowRoomEmpty(a.asset, r.room, a.sharedRoom);
    }

    /// @notice The share of a waiting withdrawal's recorded value that leaves
    ///         with `part` of its `amount`, rounded down: the rest keeps what
    ///         the rounding leaves.
    function shareOf(uint128 recorded, uint256 part, uint256 amount) internal pure returns (uint128) {
        return part >= amount ? recorded : uint128(Math.mulDiv(recorded, part, amount));
    }

    /// @notice What `part` of a waiting withdrawal of `amount` was worth when
    ///         it was held (1e18, rounded up).
    function heldValue(uint128 recorded, uint256 part, uint256 amount) internal pure returns (uint256) {
        uint256 whole_ = uint256(recorded) * UNIT;
        return part >= amount ? whole_ : Math.mulDiv(whole_, part, amount, Math.Rounding.Ceil);
    }

    // ─── What was paid ───────────────────────────────────────────────────

    /// @notice Count the payment `a` to a wallet from the account of `ln`: the
    ///         window at `value`, and the account's own rooms, the one in the
    ///         unit of account at `vaultValue`. A payment whose value isn't
    ///         known fills the current hour, at least the whole threshold, so
    ///         every later valued withdrawal of the account waits until that
    ///         hour leaves the window, and empties the account's room for the
    ///         asset (VLT-093). A room is drawn down to nil at most.
    /// @return metered Whether the window counted it.
    function count(Line storage ln, Ask memory a, Count c, uint256 value, uint256 vaultValue)
        internal
        returns (bool metered)
    {
        if (c == Count.Nft) {
            draw(ln.nftRoom, 1, a.l.nftCap, a.l.nftRefill);
            return false;
        }
        if (a.unitCap != 0) draw(ln.unitRooms[a.asset], a.amount, a.unitCap, a.unitRefill);
        if (c == Count.None || (c == Count.Value && value == 0)) return false;
        bool all = c == Count.Whole;
        _count(ln.meter, all ? FIELD_MAX : whole(value), a.l.numeraire);
        draw(ln.rooms[a.asset], all ? a.l.vaultCap : vaultValue, a.l.vaultCap, a.l.vaultRefill);
        return true;
    }

    /// @notice Add `recorded` to the account's reservation: a withdrawal that
    ///         waits from now on.
    function reserve(Line storage ln, uint128 recorded) internal {
        if (recorded != 0) ln.meter.reserved += recorded;
    }

    /// @notice Take `recorded` off the account's reservation: a waiting
    ///         withdrawal, or a part of one, that was paid or cancelled.
    function unreserve(Line storage ln, uint128 recorded) internal {
        if (recorded == 0) return;
        uint128 r = ln.meter.reserved;
        ln.meter.reserved = r > recorded ? r - recorded : 0;
    }
}
