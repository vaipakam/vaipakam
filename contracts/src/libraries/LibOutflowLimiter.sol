// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibNumeraireValue} from "./LibNumeraireValue.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {IProtocolRegistryReader} from "../interfaces/IProtocolRegistryReader.sol";
import {RegistryKeys} from "../governance/RegistryKeys.sol";

/**
 * @title  LibOutflowLimiter
 * @author Vaipakam Developer Team
 * @notice The platform's withdrawal limit (#3206,
 *         `docs/DesignsAndPlans/OutflowLimiterDesign.md`, owner decisions of
 *         2026-11-06 and the wait-first ruling of 2026-12-02). It applies to
 *         the three steps that pay a wallet: the owner's Withdraw, the release
 *         of a queued payout, and the escape withdrawal. Nothing a loan, an
 *         offer or a claim owes a party reaches a wallet (the payout rule of
 *         2026-11-19), so repayments, liquidations, claims and every payout
 *         into a vault are never limited.
 *
 *         A withdrawal WAITS, it is never refused for the limit, when any of
 *         these holds (checked in this order, the first one is its reason):
 *         - the asset's price is not vouched for ({REASON_PRICE});
 *         - the settings are in another unit of account than the platform's,
 *           or the account's meter still holds sums in another one
 *           ({REASON_NUMERAIRE});
 *         - the account's valued withdrawals to a wallet in the trailing 24
 *           hours, plus its queued rows, plus this one, pass the threshold
 *           ({REASON_THRESHOLD});
 *         - the vault's room for the asset is short ({REASON_VAULT_ROOM});
 *         - all vaults' room for the asset is short ({REASON_PLATFORM_ROOM});
 *         - for an NFT, the vault's NFT count is spent ({REASON_NFT_ROOM}).
 *           The limit never pauses anything: a sustained run of these is a
 *           signal for the pause watcher (#4190), which reads the event.
 *         A waiting withdrawal is queued whole, as a pending payout, for the
 *         settings' delay. Its release pays what the rooms allow and keeps
 *         the rest in the row with the time it already served.
 *
 *         An ERC-20 with no price (the guard names no source for it) counts 0
 *         and has no room: only liens bind it. An NFT counts 0 toward the
 *         threshold and is bound by the vault's NFT count (one per token id
 *         withdrawn). Every other room is in the unit of account.
 *
 *         This is the platform's line only. The vault's own second line,
 *         which bounds a fault in the Diamond, is #4230: until it lands, a
 *         Diamond fault is not bounded by this limit.
 * @dev    The logic runs in one place, `OutflowLimitFacet`, through the
 *         self-call wrappers at the end of this library, so the facets that
 *         reach it carry only the call.
 */
library LibOutflowLimiter {
    uint8 internal constant REASON_NONE = 0;
    uint8 internal constant REASON_THRESHOLD = 1;
    uint8 internal constant REASON_PRICE = 2;
    uint8 internal constant REASON_NUMERAIRE = 3;
    uint8 internal constant REASON_VAULT_ROOM = 4;
    uint8 internal constant REASON_PLATFORM_ROOM = 5;
    uint8 internal constant REASON_NFT_ROOM = 6;

    /// @dev The meter holds the current hour and the 24 before it.
    uint256 private constant HOURS = 25;
    uint256 private constant UNIT = 1e18;
    uint256 private constant FIELD_MAX = type(uint32).max;

    /// @notice The protocol registry names no withdrawal limit settings.
    ///         Withdrawals are refused rather than paid unlimited.
    error OutflowLimitUnset();
    /// @notice A queued withdrawal's release waits for a vouched price of
    ///         `asset` (`status`: the guard's `PriceStatus`).
    error OutflowWaitsForPrice(address asset, uint8 status);
    /// @notice A queued withdrawal's release waits until the settings are in
    ///         the platform's unit of account again.
    error OutflowWaitsForNumeraire(bytes32 settings, bytes32 platform);
    /// @notice No room for `asset` now; the release can be sent again once
    ///         either room refills.
    error OutflowRoomEmpty(address asset, uint256 vaultRoom, uint256 platformRoom);
    /// @notice Shared with the host: a self-call entry reached from outside.
    error OutflowLimitOnlyDiamondInternal(address caller);

    /// @notice A payment to a wallet counted by the limit. `value` is in the
    ///         unit of account (1e18); `windowTotal` is the account's 24-hour
    ///         total after it, in whole units.
    event OutflowMetered(
        address indexed account, address indexed asset, uint256 amount, uint256 value, uint256 windowTotal
    );
    /// @notice A withdrawal the limit made wait, with its reason
    ///         (`REASON_*`) and the time it may be released. A run of
    ///         `REASON_PLATFORM_ROOM` is the pause watcher's signal (#4190);
    ///         the limit itself pauses nothing.
    event OutflowQueuedByLimit(
        address indexed account,
        address indexed asset,
        uint256 indexed rowId,
        uint256 amount,
        uint256 value,
        uint8 reason,
        uint64 releaseAt
    );

    /// @notice What the limit says of a withdrawal now.
    struct Verdict {
        uint8 reason;
        bool priced;
        uint256 value;
        uint64 delay;
    }

    // ─── Settings and prices ─────────────────────────────────────────────

    /// @notice The settings contract the registry names now.
    function configAddress() internal view returns (address c) {
        address r = LibVaipakam.storageSlot().protocolRegistry;
        if (r == address(0)) revert OutflowLimitUnset();
        c = IProtocolRegistryReader(r).pointer(RegistryKeys.OUTFLOW_LIMIT);
        if (c == address(0)) revert OutflowLimitUnset();
    }

    /// @notice The live settings.
    function config() internal view returns (IOutflowLimitConfig.Limits memory) {
        return IOutflowLimitConfig(configAddress()).limits();
    }

    /// @dev The guard's status for `asset`. Only an ERC-20 has a price.
    function _price(uint8 kind, address asset)
        private
        view
        returns (IPriceGuard.PriceStatus st, uint256 p, uint8 dec)
    {
        if (kind != uint8(LibVaipakam.AssetType.ERC20)) return (IPriceGuard.PriceStatus.Unavailable, 0, 0);
        return LibPriceGuard.guardForRead().getAssetPriceStatus{gas: LibPriceGuard.GUARD_READ_GAS}(asset);
    }

    /// @dev Whole units of `value`, rounded up.
    function _whole(uint256 value) private pure returns (uint256) {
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
    function windowTotal(LibVaipakam.OutflowMeter storage m) internal view returns (uint256 total) {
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
    function _roll(LibVaipakam.OutflowMeter storage m) private returns (uint256 pos) {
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
    function _meterEmpty(LibVaipakam.OutflowMeter storage m) private view returns (bool) {
        return uint256(_hourNow()) >= uint256(m.hour) + HOURS;
    }

    /// @dev Add `whole` to the current hour, saturating.
    function _count(LibVaipakam.OutflowMeter storage m, uint256 whole, bytes32 tag) private {
        if (m.tag != tag) m.tag = tag;
        uint256 pos = _roll(m);
        uint256 v = _field(m.sums, pos) + whole;
        _setField(m.sums, pos, v > FIELD_MAX ? FIELD_MAX : v);
    }

    // ─── Rooms ───────────────────────────────────────────────────────────

    /// @notice What `b` has left now, against capacity `cap` refilling from
    ///         empty in `refill` seconds.
    function room(LibVaipakam.OutflowBucket storage b, uint256 cap, uint256 refill)
        internal
        view
        returns (uint256)
    {
        uint256 d = _drawnNow(b, cap, refill);
        return cap > d ? cap - d : 0;
    }

    function _drawnNow(LibVaipakam.OutflowBucket storage b, uint256 cap, uint256 refill)
        private
        view
        returns (uint256)
    {
        uint256 drawn = b.drawn;
        if (drawn == 0) return 0;
        uint256 back = refill == 0 ? drawn : (cap * (block.timestamp - b.last)) / refill;
        return drawn > back ? drawn - back : 0;
    }

    /// @dev Draw `value` from `b`, never past empty (so an overdraw by the
    ///      escape refills in at most one refill time).
    ///      The refill is whole units (`cap * elapsed / refill`, rounded
    ///      down), so the clock advances only by the time the units refilled
    ///      so far took (rounded up), and the fraction of a unit already
    ///      earned is kept for the next read: a room drawn often refills at
    ///      its stated rate (OutflowLimiterDesign section 5). Once the room
    ///      is full the clock starts again from now.
    function _draw(LibVaipakam.OutflowBucket storage b, uint256 value, uint256 cap, uint256 refill) private {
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
        d += value;
        if (d > cap) d = cap;
        b.drawn = uint128(d);
        b.last = uint64(last);
    }

    // ─── The rule ────────────────────────────────────────────────────────

    /**
     * @notice What the limit says of `account` withdrawing `amount` of
     *         `asset` to a wallet now. A view: nothing is counted.
     */
    function assess(address account, uint8 kind, address asset, uint256 amount)
        internal
        view
        returns (Verdict memory v)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        IOutflowLimitConfig.Limits memory l = config();
        v.delay = l.delay;
        if (kind != uint8(LibVaipakam.AssetType.ERC20)) {
            if (room(s.outflowNftRoom[account], l.nftCap, l.nftRefill) < 1) v.reason = REASON_NFT_ROOM;
            return v;
        }
        (IPriceGuard.PriceStatus st, uint256 p, uint8 dec) = _price(kind, asset);
        if (st == IPriceGuard.PriceStatus.Unavailable) return v;
        if (st != IPriceGuard.PriceStatus.Priced) {
            v.reason = REASON_PRICE;
            return v;
        }
        LibVaipakam.OutflowMeter storage m = s.outflowMeter[account];
        if (l.numeraire != s.numeraireSymbol || (m.tag != 0 && m.tag != l.numeraire && !_meterEmpty(m))) {
            v.reason = REASON_NUMERAIRE;
            return v;
        }
        v.priced = true;
        v.value = LibNumeraireValue.toValue(amount, p, dec, LibNumeraireValue.tokenDecimals(asset), true);
        if ((windowTotal(m) + m.reserved + _whole(v.value)) * UNIT > l.threshold) {
            v.reason = REASON_THRESHOLD;
        } else if (room(s.outflowVaultRoom[account][asset], l.vaultCap, l.vaultRefill) < v.value) {
            v.reason = REASON_VAULT_ROOM;
        } else if (room(s.outflowPlatformRoom[asset], l.platformCap, l.platformRefill) < v.value) {
            v.reason = REASON_PLATFORM_ROOM;
        }
    }

    /**
     * @notice The host's body for a new withdrawal (see {hookWithdraw}).
     * @return reason   Why it waits (`REASON_NONE` = it pays now).
     * @return recorded Its value in whole units, now added to the account's
     *                  pending reservation (zero when it pays now).
     * @return delay    The limit's wait (zero when the limit does not hold it).
     */
    function onWithdraw(address account, uint8 kind, address asset, uint256 amount, bool queued, bool escaping)
        internal
        returns (uint8 reason, uint128 recorded, uint64 delay)
    {
        if (escaping) {
            _countEscape(account, kind, asset, amount, 0);
            return (REASON_NONE, 0, 0);
        }
        Verdict memory v = assess(account, kind, asset, amount);
        if (v.reason == REASON_NONE && !queued) {
            if (kind != uint8(LibVaipakam.AssetType.ERC20)) _drawNft(account);
            else _pay(account, asset, amount, v.value);
            return (REASON_NONE, 0, 0);
        }
        recorded = uint128(_whole(v.value));
        if (recorded != 0) LibVaipakam.storageSlot().outflowMeter[account].reserved += recorded;
        return (v.reason, recorded, v.reason == REASON_NONE ? 0 : v.delay);
    }

    /**
     * @notice The host's body for the release of a queued row of `amount`
     *         with recorded value `recorded` (see {hookRelease}): counted at
     *         the larger of its value when held and now, a part at its share
     *         of both (VLT-702, VLT-703).
     * @return payNow   What may be paid now: the whole row, or the part the
     *                  rooms allow.
     * @return released The share of `recorded` that leaves the reservation.
     */
    function onRelease(address account, uint8 kind, address asset, uint256 amount, uint128 recorded, bool escaping)
        internal
        returns (uint256 payNow, uint128 released)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _unreserve(s.outflowMeter[account], recorded);
        if (escaping) {
            // VLT-703: a held withdrawal counts at the larger of its value
            // when held and when released, the escape's release included.
            _countEscape(account, kind, asset, amount, uint256(recorded) * UNIT);
            return (amount, recorded);
        }
        IOutflowLimitConfig.Limits memory l = config();
        if (kind != uint8(LibVaipakam.AssetType.ERC20)) {
            uint256 nr = room(s.outflowNftRoom[account], l.nftCap, l.nftRefill);
            if (nr < 1) revert OutflowRoomEmpty(asset, nr, 0);
            _drawNft(account);
            return (amount, recorded);
        }
        (IPriceGuard.PriceStatus st, uint256 p, uint8 dec) = _price(kind, asset);
        if (st == IPriceGuard.PriceStatus.Unavailable) return (amount, recorded);
        if (st != IPriceGuard.PriceStatus.Priced) revert OutflowWaitsForPrice(asset, uint8(st));
        if (l.numeraire != s.numeraireSymbol) revert OutflowWaitsForNumeraire(l.numeraire, s.numeraireSymbol);
        uint256 now_ = LibNumeraireValue.toValue(amount, p, dec, LibNumeraireValue.tokenDecimals(asset), true);
        uint256 counted = uint256(recorded) * UNIT;
        if (now_ > counted) counted = now_;
        uint256 vr = room(s.outflowVaultRoom[account][asset], l.vaultCap, l.vaultRefill);
        uint256 pr = room(s.outflowPlatformRoom[asset], l.platformCap, l.platformRefill);
        uint256 r = vr < pr ? vr : pr;
        if (r >= counted) {
            _pay(account, asset, amount, counted);
            return (amount, recorded);
        }
        payNow = (amount * r) / counted;
        if (payNow == 0) revert OutflowRoomEmpty(asset, vr, pr);
        released = uint128((uint256(recorded) * payNow) / amount);
        // The rest stays reserved until its own release.
        s.outflowMeter[account].reserved += recorded - released;
        _pay(account, asset, payNow, (counted * payNow + amount - 1) / amount);
    }

    /// @notice Take `recorded` off `account`'s reservation (a cancelled row).
    function unreserve(address account, uint128 recorded) internal {
        if (recorded != 0) _unreserve(LibVaipakam.storageSlot().outflowMeter[account], recorded);
    }

    function _unreserve(LibVaipakam.OutflowMeter storage m, uint128 recorded) private {
        uint128 r = m.reserved;
        m.reserved = r > recorded ? r - recorded : 0;
    }

    /// @dev Count a payment of `value` to a wallet: the meter and both rooms.
    function _pay(address account, address asset, uint256 amount, uint256 value) private {
        if (value == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        IOutflowLimitConfig.Limits memory l = config();
        LibVaipakam.OutflowMeter storage m = s.outflowMeter[account];
        _count(m, _whole(value), l.numeraire);
        _draw(s.outflowVaultRoom[account][asset], value, l.vaultCap, l.vaultRefill);
        _draw(s.outflowPlatformRoom[asset], value, l.platformCap, l.platformRefill);
        emit OutflowMetered(account, asset, amount, value, windowTotal(m));
    }

    /// @dev One NFT off the vault's count.
    function _drawNft(address account) private {
        IOutflowLimitConfig.Limits memory l = config();
        _draw(LibVaipakam.storageSlot().outflowNftRoom[account], 1, l.nftCap, l.nftRefill);
    }

    /// @dev The escape never waits, and is counted: valued at a vouched
    ///      price, or, when the price is not vouched for, by filling the
    ///      current hour (at least the whole threshold), so every later
    ///      valued withdrawal of the account waits until that hour leaves
    ///      the window, and by emptying the vault's and the platform's room
    ///      for the asset (VLT-093). An asset with no price counts 0.
    ///      `floor` is the value a held row recorded when it was held (zero
    ///      for a new withdrawal): a vouched price counts at least that
    ///      (VLT-703), so a price that fell while the row waited never
    ///      understates the window or the rooms.
    function _countEscape(address account, uint8 kind, address asset, uint256 amount, uint256 floor) private {
        if (kind != uint8(LibVaipakam.AssetType.ERC20)) {
            _drawNft(account);
            return;
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        IOutflowLimitConfig.Limits memory l = config();
        (IPriceGuard.PriceStatus st, uint256 p, uint8 dec) = _price(kind, asset);
        if (st == IPriceGuard.PriceStatus.Unavailable) return;
        if (st == IPriceGuard.PriceStatus.Priced && l.numeraire == s.numeraireSymbol) {
            uint256 v = LibNumeraireValue.toValue(amount, p, dec, LibNumeraireValue.tokenDecimals(asset), true);
            _pay(account, asset, amount, v > floor ? v : floor);
            return;
        }
        _count(s.outflowMeter[account], FIELD_MAX, l.numeraire);
        _draw(s.outflowVaultRoom[account][asset], l.vaultCap, l.vaultCap, l.vaultRefill);
        _draw(s.outflowPlatformRoom[asset], l.platformCap, l.platformCap, l.platformRefill);
        emit OutflowMetered(account, asset, amount, 0, windowTotal(s.outflowMeter[account]));
    }

    // ─── Self-call wrappers (the facets that reach the host) ─────────────

    /// @notice {onWithdraw} through `OutflowLimitFacet.limitWithdraw`.
    function hookWithdraw(address account, uint8 kind, address asset, uint256 amount, bool queued, bool escaping)
        internal
        returns (uint8 reason, uint128 recorded, uint64 delay)
    {
        bytes memory ret = _self(
            abi.encodeWithSelector(LIMIT_WITHDRAW_SELECTOR, account, kind, asset, amount, queued, escaping)
        );
        return abi.decode(ret, (uint8, uint128, uint64));
    }

    /// @notice {onRelease} through `OutflowLimitFacet.limitRelease`.
    function hookRelease(address account, uint8 kind, address asset, uint256 amount, uint128 recorded, bool escaping)
        internal
        returns (uint256 payNow, uint128 released)
    {
        bytes memory ret = _self(
            abi.encodeWithSelector(LIMIT_RELEASE_SELECTOR, account, kind, asset, amount, recorded, escaping)
        );
        return abi.decode(ret, (uint256, uint128));
    }

    /// @dev `limitWithdraw(address,uint8,address,uint256,bool,bool)`.
    bytes4 internal constant LIMIT_WITHDRAW_SELECTOR =
        bytes4(keccak256("limitWithdraw(address,uint8,address,uint256,bool,bool)"));
    /// @dev `limitRelease(address,uint8,address,uint256,uint128,bool)`.
    bytes4 internal constant LIMIT_RELEASE_SELECTOR =
        bytes4(keccak256("limitRelease(address,uint8,address,uint256,uint128,bool)"));

    function _self(bytes memory call) private returns (bytes memory ret) {
        bool ok;
        (ok, ret) = address(this).call(call);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}
