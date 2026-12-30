// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibOwnAdditions} from "./LibOwnAdditions.sol";
import {LibVaultLimit} from "./LibVaultLimit.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibOutflowRule} from "./LibOutflowRule.sol";
import {LibOutflowSettings} from "./LibOutflowSettings.sol";
import {LibOwnLimits} from "./LibOwnLimits.sol";
import {LibPriceCache} from "./LibPriceCache.sol";
import {LibNumeraireValue} from "./LibNumeraireValue.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {LibPriceSilence} from "./LibPriceSilence.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {IProtocolRegistryReader} from "../interfaces/IProtocolRegistryReader.sol";
import {RegistryKeys} from "../governance/RegistryKeys.sol";

/// @dev The shared room's read (`OutflowLimitViewFacet`).
interface IWithdrawRoom {
    function withdrawRoom(address asset) external view
        returns (uint256 capacity, uint256 roomNow, uint256 refill, LibOutflowRule.RoomState state);
}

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
 *         - the asset's price is not vouched for ({REASON_PRICE}); a price
 *           is vouched for here only when the token's decimals read too,
 *           because a withdrawal's value needs both;
 *         - the settings are in another unit of account than the platform's,
 *           or the account's meter still holds sums in another one
 *           ({REASON_NUMERAIRE});
 *         - the account's valued withdrawals to a wallet in the trailing 24
 *           hours, plus its queued rows, plus this one, pass the threshold
 *           ({REASON_THRESHOLD});
 *         - the vault's room for the asset is short ({REASON_VAULT_ROOM});
 *         - all vaults' room for the asset is short ({REASON_PLATFORM_ROOM});
 *         - for an NFT, the vault's NFT count is spent ({REASON_NFT_ROOM});
 *         - for an ERC-20 the settings give rooms in its own units, priced or
 *           not, the vault's or all vaults' is short ({REASON_VAULT_UNITS},
 *           {REASON_PLATFORM_UNITS}).
 *           The limit never pauses anything: a sustained run of these is a
 *           signal for the pause watcher (#4190), which reads the event.
 *         A waiting withdrawal is queued whole, as a pending payout, for the
 *         settings' delay. Its release pays what the rooms allow and keeps
 *         the rest in the row with the time it already served.
 *
 *         A withdrawal held because its asset's price is not vouched for is
 *         released on a vouched price, or once the asset's source has ended
 *         ({IPriceSilence}): then the wait it has served is enough, no price
 *         and no room is asked, and it is paid whole (VLT-057). Whether the
 *         source has ended is asked at the release, never at the request.
 *
 *         Every waiting withdrawal has a last date, its release time plus the
 *         settings' longest further wait, stored in its row. From that date
 *         neither a room all vaults share, nor a room in the asset's own
 *         units, nor a price not vouched for, nor another unit of account
 *         holds it. The vault's own room in the unit of account still does,
 *         because only that owner can use it up. {LibOutflowRule.END_WAIT}
 *         later what is left is paid whole ({LibOutflowRule.planRelease}, the
 *         one release rule).
 *
 *         An ERC-20 with no price (the guard names no source for it) counts 0
 *         and has no room but one in its own units, where the settings name
 *         it. An NFT counts 0 toward the threshold and is bound by the
 *         vault's NFT count (one per token id withdrawn). Every other room is
 *         in the unit of account.
 *
 *         This is the platform's line. The vault keeps its own ({VaultLimit}),
 *         by the same rule on its own records (VLT-730).
 * @dev    The logic runs in one place, `OutflowLimitFacet`, through the
 *         self-call wrappers at the end of this library, so the facets that
 *         reach it carry only the call.
 */
library LibOutflowLimiter {
    /// @notice The protocol registry names no withdrawal limit settings.
    ///         Withdrawals are refused rather than paid unlimited.
    error OutflowLimitUnset();
    /// @notice Shared with the host: a self-call entry reached from outside.
    error OutflowLimitOnlyDiamondInternal(address caller);

    /// @notice A payment to a wallet counted by the limit. `value` is in the
    ///         unit of account (1e18); `windowTotal` is the account's 24-hour
    ///         total after it, in whole units.
    event OutflowMetered(
        address indexed account, address indexed asset, uint256 amount, uint256 value, uint256 windowTotal
    );
    /// @notice A withdrawal the limit made wait, with its reason
    ///         (`LibOutflowRule.REASON_*`) and the time it may be released. A run of
    ///         `REASON_PLATFORM_ROOM` is the pause watcher's signal (#4190);
    ///         the limit itself pauses nothing. `roomLeft` is what all vaults
    ///         together may still send of the asset now (unit of account,
    ///         1e18), stated for that reason alone and zero for the others.
    event OutflowQueuedByLimit(
        address indexed account,
        address indexed asset,
        uint256 indexed rowId,
        uint256 amount,
        uint256 value,
        uint8 reason,
        uint64 releaseAt,
        uint256 roomLeft
    );

    /// @notice A queued withdrawal was released whole without a price,
    ///         because `source`, which the asset's price is read from, has
    ///         ended. `source` is zero when the record is of the asset itself
    ///         rather than of one source. {OutflowMetered} follows with the
    ///         value recorded when it was held, or zero when none was: the
    ///         window then counts the whole threshold and the vault's room
    ///         for the asset is emptied.
    event OutflowReleasedSourceEnded(
        address indexed account, address indexed asset, address indexed source, uint256 amount
    );

    /// @notice An escape withdrawal was paid and not counted, because the
    ///         withdrawal limit's settings can't be read (VLT-093: the escape
    ///         stays open whatever the settings' address answers).
    event OutflowEscapeUncounted(address indexed account, address indexed asset, uint256 amount);

    /// @notice `amount` of a payment to a wallet was the owner's own recent
    ///         addition ({LibOwnAdditions}), so all vaults' room for `asset`
    ///         was drawn for the rest alone. {OutflowMetered} states the whole.
    event OutflowOwnAddition(address indexed account, address indexed asset, uint256 amount);

    /// @notice A payment to a wallet took more of `asset` than all vaults
    ///         together had left of it in its own units (`roomLeft`): one paid
    ///         from its last date on, one whose price source ended, or an
    ///         escape. The room is empty now. A signal for the pause watcher.
    event OutflowPastUnitRoom(address indexed account, address indexed asset, uint256 amount, uint256 roomLeft);

    /// @notice A payment that is no withdrawal (a fee to the treasury, a
    ///         caller's bonus, a matcher's or an inviter's share) left the
    ///         platform and was counted in all vaults' room for `asset`
    ///         (VLT-720). It never waits. `drawn` is what the room fell by
    ///         (unit of account, 1e18): the payment's value, at most what the
    ///         room held, all of it when the price is not vouched for, and
    ///         zero for an asset with no price, which has no such room.
    event OutflowPlatformDrawn(address indexed asset, uint256 amount, uint256 drawn);

    /// @notice As {OutflowPlatformDrawn}, and it was not counted in the unit
    ///         of account, because the limit's settings or the price guard do
    ///         not answer. The payment is complete.
    event OutflowPlatformUncounted(address indexed asset, uint256 amount);

    /// @notice What the limit answers to a new withdrawal, and its row keeps:
    ///         why it waits (`LibOutflowRule.REASON_NONE` = it pays now), its
    ///         value in whole units, now reserved, the limit's wait, and the
    ///         part that is the owner's own recent addition. All zero when it
    ///         pays now.
    struct Hold {
        uint8 reason;
        uint128 recorded;
        uint64 delay;
        uint256 own;
    }

    /// @notice Queued row `id` as its release is asked: what it holds, its
    ///         recorded value (whole units), the part that is the owner's own
    ///         addition, how far the limit still binds it
    ///         (`LibOutflowRule.STAGE_*`), and the most the vault's own line
    ///         lets go of it now.
    struct Held {
        uint256 id;
        address account;
        uint8 kind;
        address asset;
        uint256 tokenId;
        uint256 amount;
        uint128 recorded;
        uint256 own;
        uint8 stage;
        uint256 most;
    }

    /// @dev The longest further wait where the registry names no settings: a
    ///      payout into the queue is never refused for a missing setting.
    uint64 private constant LAST_WAIT_UNSET = 48 hours;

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

    /// @notice The longest further wait a row made now gets, never refused.
    function lastWaitNow() internal view returns (uint64) {
        address r = LibVaipakam.storageSlot().protocolRegistry;
        if (r == address(0)) return LAST_WAIT_UNSET;
        address c = IProtocolRegistryReader(r).pointer(RegistryKeys.OUTFLOW_LIMIT);
        return c == address(0) ? LAST_WAIT_UNSET : IOutflowLimitConfig(c).limits().lastWait;
    }

    /// @dev The settings for the escape, which never waits for them: `ok` is
    ///      false when the registry names none, or the address it names does
    ///      not answer with usable ones. The words are checked here: see
    ///      {LibOutflowSettings.tryWords}.
    function _tryConfig() private view returns (bool ok, IOutflowLimitConfig.Limits memory l) {
        (LibOutflowSettings.Answer answer, uint256[9] memory w) = LibOutflowSettings.tryWords();
        if (answer != LibOutflowSettings.Answer.Read) return (false, l);
        // The two caps in the unit, the NFT cap and the three refills are
        // divided by and multiplied with: none may be zero or out of range.
        if (!_within(w[2], type(uint128).max) || !_within(w[4], type(uint128).max)) return (false, l);
        for (uint256 i = 3; i < 8; ++i) {
            if (i != 4 && !_within(w[i], type(uint64).max)) return (false, l);
        }
        l.vaultCap = uint128(w[2]);
        l.vaultRefill = uint64(w[3]);
        l.platformCap = uint128(w[4]);
        l.platformRefill = uint64(w[5]);
        l.nftCap = uint64(w[6]);
        l.nftRefill = uint64(w[7]);
        l.numeraire = bytes32(w[8]);
        ok = true;
    }

    /// @dev `asset`'s rooms in its own units for the escape: none where they
    ///      do not read.
    function _tryUnitRoom(address asset) private view returns (IOutflowLimitConfig.UnitRoom memory u) {
        address c = configAddress();
        if (gasleft() < (LibOutflowSettings.LIMITS_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS) {
            revert LibPriceGuard.PriceReadOutOfGas();
        }
        (bool read, bytes memory ret) =
            c.staticcall{gas: LibOutflowSettings.LIMITS_READ_GAS}(abi.encodeCall(IOutflowLimitConfig.unitRoom, (asset)));
        if (!read || ret.length < 4 * 32) return u;
        uint256[4] memory w = abi.decode(ret, (uint256[4]));
        if (!_within(w[0], type(uint128).max) || !_within(w[1], type(uint64).max)) return u;
        if (!_within(w[2], type(uint128).max) || !_within(w[3], type(uint64).max)) return u;
        return IOutflowLimitConfig.UnitRoom(uint128(w[0]), uint64(w[1]), uint128(w[2]), uint64(w[3]));
    }

    function _within(uint256 v, uint256 most) private pure returns (bool) {
        return v != 0 && v <= most;
    }

    /// @notice The room all vaults together have left for `asset` now, read
    ///         from the limit's host, for the event of a withdrawal it held.
    function sharedRoomNow(address asset) internal view returns (uint256 roomNow) {
        (, roomNow,,) = IWithdrawRoom(address(this)).withdrawRoom(asset);
    }

    // ─── The platform's line ─────────────────────────────────────────────

    /// @dev The account's own part of the platform's line.
    function _line(address account) private view returns (LibOutflowRule.Line storage) {
        return LibVaipakam.storageSlot().outflowLine[account];
    }

    /// @dev What {LibOutflowRule} needs of this withdrawal under the settings
    ///      `l` (the platform's, or with the owner's own values in place):
    ///      its price through the platform's guard, the platform's unit
    ///      of account, the rooms all vaults have left for the asset, and the
    ///      asset's rooms in its own units, whose settings can't stop an escape.
    function _ask(address account, uint8 kind, address asset, uint256 amount, IOutflowLimitConfig.Limits memory l, bool escaping)
        private
        view
        returns (LibOutflowRule.Ask memory a)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        a.erc20 = kind == uint8(LibVaipakam.AssetType.ERC20);
        a.asset = asset;
        a.amount = amount;
        a.unit = s.numeraireSymbol;
        a.l = l;
        a.reserved = s.outflowLine[account].meter.reserved;
        if (!a.erc20) return a;
        a.q = LibOutflowRule.quote(LibPriceGuard.guardForRead(), true, asset);
        a.sharedRoom = LibOutflowRule.room(s.outflowPlatformRoom[asset], l.platformCap, l.platformRefill);
        IOutflowLimitConfig.UnitRoom memory u =
            escaping ? _tryUnitRoom(asset) : IOutflowLimitConfig(configAddress()).unitRoom(asset);
        a.unitCap = u.vaultCap;
        a.unitRefill = u.vaultRefill;
        a.sharedUnits = u.vaultCap == 0
            ? LibOutflowRule.NO_SHARED_ROOM
            : LibOutflowRule.room(s.outflowPlatformUnitRoom[asset], u.platformCap, u.platformRefill);
    }

    /// @dev {_ask} under the settings that bind `account` paying `payee`: the
    ///      owner's own values and trusted addresses, as the platform's own
    ///      clock lets them count ({LibOwnLimits}).
    function _askFor(address account, uint8 kind, address asset, uint256 amount, address payee)
        private
        view
        returns (LibOutflowRule.Ask memory a)
    {
        (IOutflowLimitConfig.Limits memory l, bool trusted) = LibOwnLimits.applied(account, payee, config());
        a = _ask(account, kind, asset, amount, l, false);
        a.trusted = trusted;
        if (a.erc20) a.own = LibOwnAdditions.available(account, asset, amount);
    }

    /// @notice What a room in the unit of account does for `asset` now, under
    ///         settings in the unit `numeraire`: the test a withdrawal asks.
    function roomState(address asset, bytes32 numeraire) internal view returns (LibOutflowRule.RoomState) {
        return LibOutflowRule.roomState(
            LibOutflowRule.quote(LibPriceGuard.guardForRead(), true, asset).status,
            numeraire,
            LibVaipakam.storageSlot().numeraireSymbol
        );
    }

    /// @notice The settings in force for `account` on the platform's line.
    function configFor(address account) internal view returns (IOutflowLimitConfig.Limits memory l) {
        (l,) = LibOwnLimits.applied(account, address(0), config());
    }

    /// @notice `account`'s part of the platform's line, for the reads.
    function line(address account) internal view returns (LibOutflowRule.Line storage) {
        return _line(account);
    }

    /**
     * @notice What the limit says of `account` withdrawing `amount` of
     *         `asset` to `payee` now. A view: nothing is counted.
     */
    function assess(address account, uint8 kind, address asset, uint256 amount, address payee)
        internal
        view
        returns (LibOutflowRule.Verdict memory v)
    {
        return LibOutflowRule.assess(_line(account), _askFor(account, kind, asset, amount, payee));
    }

    /**
     * @notice The largest part of `upTo` of the ERC-20 `asset` that {assess}
     *         lets `account` withdraw at once ({LibOutflowRule.payableNow}).
     */
    function payableNow(address account, address asset, uint256 upTo, address payee)
        internal
        view
        returns (uint256 amount)
    {
        return LibOutflowRule.payableNow(
            _line(account), _askFor(account, uint8(LibVaipakam.AssetType.ERC20), asset, upTo, payee)
        );
    }

    /**
     * @notice The host's body for a new withdrawal (see {hookWithdraw}). The
     *         part of it that is the owner's own recent addition is taken off
     *         that record here, whether it pays now or waits.
     */
    function onWithdraw(
        address account,
        uint8 kind,
        address asset,
        uint256 amount,
        address payee,
        bool queued,
        bool escaping
    )
        internal
        returns (Hold memory h)
    {
        if (escaping) {
            _escape(account, kind, asset, amount);
            return h;
        }
        LibOutflowRule.Ask memory a = _askFor(account, kind, asset, amount, payee);
        LibOutflowRule.Verdict memory v = LibOutflowRule.assess(_line(account), a);
        LibOwnAdditions.take(account, asset, a.own);
        if (v.reason == LibOutflowRule.REASON_NONE && !queued) {
            _count(account, a, LibOutflowRule.countOf(a, v), v.value, v.value);
            return h;
        }
        h.reason = v.reason;
        h.recorded = uint128(LibOutflowRule.whole(v.value));
        h.delay = v.reason == LibOutflowRule.REASON_NONE ? 0 : v.delay;
        h.own = a.own;
        LibOutflowRule.reserve(_line(account), h.recorded);
    }

    /**
     * @notice What of the queued row `h`, up to `h.most`, the platform's line
     *         lets go now, by {LibOutflowRule.planRelease}. A view; {onRelease}
     *         applies it and `OutflowLimitViewFacet.payoutWait` reports it.
     * @return a      What it was asked of.
     * @return r      What may be paid, or why not.
     * @return unread The record of an ended price source could not be read, so
     *                it counts as none.
     * @return ended  The asset's price source has ended.
     * @return source That source.
     */
    function planRow(Held memory h, IOutflowLimitConfig.Limits memory l)
        internal
        view
        returns (
            LibOutflowRule.Ask memory a,
            LibOutflowRule.Release memory r,
            bool unread,
            bool ended,
            address source
        )
    {
        bool escaping = h.stage == LibOutflowRule.STAGE_ESCAPE;
        a = _ask(h.account, h.kind, h.asset, h.most, l, escaping);
        a.own = h.own < h.most ? h.own : h.most;
        LibOutflowRule.Held memory held;
        held.value = LibOutflowRule.heldValue(h.recorded, h.most, h.amount);
        held.stage = h.stage;
        // Whether the asset's price source has ended is asked only here, at
        // the release, and only where the price is not vouched for and holds
        // it.
        if (h.stage < LibOutflowRule.STAGE_END && LibOutflowRule.unvouched(a.q)) {
            IPriceSilence.SilenceRecord memory rec;
            bool read;
            (read, rec) = LibPriceSilence.tryInForceAt(address(LibPriceGuard.guard()), h.asset);
            unread = !read;
            ended = rec.ended;
            source = rec.source;
            held.ended = ended;
        }
        r = LibOutflowRule.planRelease(_line(h.account), a, held);
    }

    /**
     * @notice When all vaults' rooms cover what row `h` asks of them, or are
     *         full; 0 when they do not hold it.
     */
    function sharedRoomAt(
        LibOutflowRule.Ask memory a,
        LibOutflowRule.Release memory r
    ) internal view returns (uint256 at) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (a.sharedRoom < r.wantShared) {
            at = LibOutflowRule.roomAt(
                s.outflowPlatformRoom[a.asset], r.wantShared, a.l.platformCap, a.l.platformRefill
            );
        }
        if (a.sharedUnits < r.wantUnits) {
            IOutflowLimitConfig.UnitRoom memory u = IOutflowLimitConfig(configAddress()).unitRoom(a.asset);
            uint256 units = LibOutflowRule.roomAt(
                s.outflowPlatformUnitRoom[a.asset], r.wantUnits, u.platformCap, u.platformRefill
            );
            if (units > at) at = units;
        }
    }

    /**
     * @notice The host's body for the release of a queued row (see
     *         {hookRelease}): {planRow}, applied. A refusal reverts and the row
     *         stays.
     * @return payNow   What may be paid now: the whole row, or the part the
     *                  rooms allow.
     * @return released The share of `recorded` that leaves the reservation.
     */
    function onRelease(Held memory h) internal returns (uint256 payNow, uint128 released) {
        LibOutflowRule.Line storage ln = _line(h.account);
        IOutflowLimitConfig.Limits memory l;
        if (h.stage == LibOutflowRule.STAGE_ESCAPE) {
            bool read;
            (read, l) = _tryConfig();
            if (!read) {
                released = LibOutflowRule.shareOf(h.recorded, h.most, h.amount);
                LibOutflowRule.unreserve(ln, released);
                emit OutflowEscapeUncounted(h.account, h.asset, h.most);
                return (h.most, released);
            }
        } else {
            l = configFor(h.account);
        }
        (LibOutflowRule.Ask memory a, LibOutflowRule.Release memory r, bool unread, bool ended, address source) =
            planRow(h, l);
        if (r.reason != LibOutflowRule.REASON_NONE) {
            // A record that could not be read refuses with the guard's own error.
            if (unread && r.reason == LibOutflowRule.REASON_PRICE) LibPriceSilence.inForce(h.asset);
            LibOutflowRule.refuse(r, a);
        }
        payNow = r.payNow;
        // The rest stays reserved until its own release.
        released = LibOutflowRule.shareOf(h.recorded, payNow, h.amount);
        LibOutflowRule.unreserve(ln, released);
        if (ended) emit OutflowReleasedSourceEnded(h.account, h.asset, source, payNow);
        a.amount = payNow;
        _count(h.account, a, r.count, r.value, r.vaultValue);
    }

    /// @notice Take `recorded` off `account`'s reservation (a cancelled row).
    function unreserve(address account, uint128 recorded) internal {
        LibOutflowRule.unreserve(_line(account), recorded);
    }

    /// @dev Count a payment to a wallet: the account's own part of the line
    ///      ({LibOutflowRule.count}), and the rooms all vaults share, without
    ///      the owner's own recent addition. A payment of unknown value leaves
    ///      the shared room in the unit of account alone: one vault's payment
    ///      is no reason to hold every other vault's.
    function _count(
        address account,
        LibOutflowRule.Ask memory a,
        LibOutflowRule.Count c,
        uint256 value,
        uint256 vaultValue
    ) private {
        LibOutflowRule.Line storage ln = _line(account);
        bool metered = LibOutflowRule.count(ln, a, c, value, vaultValue);
        if (a.unitCap != 0) _drawSharedUnits(account, a);
        if (!metered) return;
        if (c == LibOutflowRule.Count.Value) {
            LibOutflowRule.draw(
                LibVaipakam.storageSlot().outflowPlatformRoom[a.asset],
                LibOutflowRule.othersPart(value, a.amount, a.own),
                a.l.platformCap,
                a.l.platformRefill
            );
        }
        emit OutflowMetered(account, a.asset, a.amount, value, LibOutflowRule.windowTotal(ln.meter));
        if (a.own != 0) {
            emit OutflowOwnAddition(account, a.asset, a.own < a.amount ? a.own : a.amount);
        }
    }

    /// @dev Draw what is not the owner's own addition from the room all vaults
    ///      share in the token's own units, down to nil at most.
    function _drawSharedUnits(address account, LibOutflowRule.Ask memory a) private {
        uint256 others = a.own < a.amount ? a.amount - a.own : 0;
        IOutflowLimitConfig.UnitRoom memory u = _tryUnitRoom(a.asset);
        LibOutflowRule.draw(
            LibVaipakam.storageSlot().outflowPlatformUnitRoom[a.asset], others, u.platformCap, u.platformRefill
        );
        if (others > a.sharedUnits) emit OutflowPastUnitRoom(account, a.asset, a.amount, a.sharedUnits);
    }

    /// @dev A new escape withdrawal never waits, and is counted as a row's
    ///      release in the escape is ({onRelease}), with no value recorded
    ///      before.
    function _escape(address account, uint8 kind, address asset, uint256 amount) private {
        uint256 own;
        if (kind == uint8(LibVaipakam.AssetType.ERC20)) {
            own = LibOwnAdditions.available(account, asset, amount);
            LibOwnAdditions.take(account, asset, own);
        }
        onRelease(Held(0, account, kind, asset, 0, amount, 0, own, LibOutflowRule.STAGE_ESCAPE, amount));
    }

    // ─── Payments that are no withdrawal ─────────────────────────────────

    /**
     * @notice Count `amount` of the ERC-20 `asset` that left the platform as a
     *         fee, a bonus or a share of one, in the rooms all vaults share:
     *         the one in the unit of account and the one in the asset's own
     *         units. No account's window, waiting withdrawal or vault room
     *         moves, and nothing here holds, cuts or refuses the payment: it
     *         has been made. Only too little gas for the reads reverts
     *         ({LibPriceGuard.PriceReadOutOfGas}), so the caller's gas never
     *         picks "not counted".
     */
    function onPlatformOutflow(address asset, uint256 amount) internal {
        (bool read, IOutflowLimitConfig.Limits memory l) = _tryConfig();
        if (!read) {
            emit OutflowPlatformUncounted(asset, amount);
            return;
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        IOutflowLimitConfig.UnitRoom memory u = _tryUnitRoom(asset);
        if (u.vaultCap != 0) {
            LibOutflowRule.draw(s.outflowPlatformUnitRoom[asset], amount, u.platformCap, u.platformRefill);
        }
        (bool answered, LibOutflowRule.Quote memory q) = _tryQuote(asset);
        if (!answered) {
            emit OutflowPlatformUncounted(asset, amount);
            return;
        }
        uint256 drawn;
        if (q.status != IPriceGuard.PriceStatus.Unavailable) {
            uint256 value = type(uint256).max;
            if (q.status == IPriceGuard.PriceStatus.Priced && l.numeraire == s.numeraireSymbol) {
                bool ok;
                (ok, value) = LibNumeraireValue.trySaturatedValue(amount, q.price, q.dec, q.tokenDec);
                if (!ok) value = type(uint256).max;
            }
            LibOutflowRule.Bucket storage b = s.outflowPlatformRoom[asset];
            uint256 left = LibOutflowRule.room(b, l.platformCap, l.platformRefill);
            drawn = value < left ? value : left;
            LibOutflowRule.draw(b, value, l.platformCap, l.platformRefill);
        }
        emit OutflowPlatformDrawn(asset, amount, drawn);
    }

    /// @dev {LibOutflowRule.quote} that never refuses for the guard: `ok` is
    ///      false when there is no guard or its answer does not read. An
    ///      answer the transaction has kept (#3987) is used first. The words
    ///      are read as plain numbers, because the ABI decoder reverts on one
    ///      too large for its field.
    function _tryQuote(address asset) private view returns (bool ok, LibOutflowRule.Quote memory q) {
        IPriceGuard g;
        (ok, g) = LibPriceGuard.tryGuardForKeptRead();
        if (!ok) return (false, q);
        LibPriceCache.Kept memory k = LibPriceCache.read(g, asset);
        if (k.hit) {
            (q.price, q.dec) = (k.price, k.decimals);
            q.status = k.priced
                ? IPriceGuard.PriceStatus.Priced
                : LibPriceCache.refusalIsUnavailable(k.refusal)
                    ? IPriceGuard.PriceStatus.Unavailable
                    : IPriceGuard.PriceStatus.Divergent;
        } else {
            LibPriceGuard.requireReadGas(0);
            bytes memory ret;
            (ok, ret) = address(g).staticcall{gas: LibPriceGuard.GUARD_READ_GAS}(
                abi.encodeCall(IPriceGuard.getAssetPriceStatus, (asset))
            );
            if (!ok || ret.length < 3 * 32) return (false, q);
            uint256[3] memory w = abi.decode(ret, (uint256[3]));
            if (w[0] > uint256(type(IPriceGuard.PriceStatus).max) || w[2] > type(uint8).max) return (false, q);
            q.status = IPriceGuard.PriceStatus(w[0]);
            (q.price, q.dec) = (w[1], uint8(w[2]));
        }
        if (q.status != IPriceGuard.PriceStatus.Priced) return (true, q);
        bool read;
        (read, q.tokenDec) = LibNumeraireValue.tryTokenDecimals(asset);
        if (!read) q.status = IPriceGuard.PriceStatus.Divergent;
    }

    // ─── Self-call wrappers (the facets that reach the host) ─────────────

    /// @notice {onPlatformOutflow} through
    ///         `OutflowLimitFacet.countPlatformOutflow`, for the two places
    ///         such a payment leaves from: the vault policy and the Diamond's
    ///         own push.
    function hookPlatformOutflow(address asset, uint256 amount) internal {
        _self(abi.encodeWithSelector(COUNT_PLATFORM_SELECTOR, asset, amount));
    }

    /// @dev `countPlatformOutflow(address,uint256)`.
    bytes4 internal constant COUNT_PLATFORM_SELECTOR = bytes4(keccak256("countPlatformOutflow(address,uint256)"));

    /// @notice {onWithdraw} through `OutflowLimitFacet.limitWithdraw`.
    ///         Whatever it lets go now it permits, once and exactly, at the
    ///         payment host ({LibWalletPayAuth}).
    function hookWithdraw(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address payee,
        bool queued,
        bool escaping
    )
        internal
        returns (Hold memory)
    {
        bytes memory ret = _self(
            abi.encodeWithSelector(
                LIMIT_WITHDRAW_SELECTOR, account, kind, asset, tokenId, amount, payee, queued, escaping
            )
        );
        return abi.decode(ret, (Hold));
    }

    /// @notice {onRelease} through `OutflowLimitFacet.limitRelease`.
    ///         `payNow` is permitted at the payment host, once and exactly,
    ///         as a payment of the waiting withdrawal `h.id`. The vault's own
    ///         line (#4230) is asked first: a part is the smaller of what the
    ///         two let go, and each counts exactly that part.
    function hookRelease(Held memory h) internal returns (uint256 payNow, uint128 released) {
        h.most = LibVaultLimit.releasable(h.account, h.id);
        bytes memory ret = _self(abi.encodeWithSelector(LIMIT_RELEASE_SELECTOR, h));
        return abi.decode(ret, (uint256, uint128));
    }

    /// @dev `limitWithdraw(address,uint8,address,uint256,uint256,address,bool,bool)`.
    bytes4 internal constant LIMIT_WITHDRAW_SELECTOR =
        bytes4(keccak256("limitWithdraw(address,uint8,address,uint256,uint256,address,bool,bool)"));
    /// @dev `limitRelease` of a {Held}.
    bytes4 internal constant LIMIT_RELEASE_SELECTOR = bytes4(
        keccak256("limitRelease((uint256,address,uint8,address,uint256,uint256,uint128,uint256,uint8,uint256))")
    );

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
