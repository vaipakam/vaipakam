// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IPriceSilence} from "../interfaces/IPriceSilence.sol";
import {LibOutflowRule} from "../libraries/LibOutflowRule.sol";
import {LibPriceSilence} from "../libraries/LibPriceSilence.sol";
import {IPriceGuard} from "../interfaces/IPriceGuard.sol";
import {IPriceGuardConfig} from "../interfaces/IPriceGuardConfig.sol";
import {IPauseRecord} from "../interfaces/IPauseRecord.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {LibVaultLimitStorage as S} from "./LibVaultLimitStorage.sol";
import {LibOwnLimitRule as R} from "../libraries/LibOwnLimitRule.sol";
import {LibVaultOwnLimits as O} from "./LibVaultOwnLimits.sol";
import {LibVaultProtectionStorage as P} from "./LibVaultProtectionStorage.sol";

/// @dev What this code reads of the vault it runs in, and of a vault it pays.
interface ILimitVaultSelf {
    function vaultDiamond() external view returns (address);
    function vaultOwner() external view returns (address);
    function vaultCreationOwner() external view returns (address);
}

/**
 * @title  VaultLimit
 * @author Vaipakam Developer Team
 * @notice #4230 — the vault's own line of the withdrawal limit (VLT-730),
 *         which every vault delegatecalls. The platform applies the same rule
 *         ({LibOutflowRule}) on its own records first; this one is asked
 *         inside the one step that pays a wallet, on the vault's own window,
 *         rooms and waiting withdrawals, with the vault's own reading of the
 *         price, the settings and the time. A fault in the platform alone
 *         therefore never lets a withdrawal skip its wait, pass more than this
 *         vault's room, or go to another recipient than the one it was asked
 *         for.
 *
 *         A withdrawal waits in both lines under one number, the platform's.
 *         Each line keeps its own time for it and the later one counts; a part
 *         is what both allow. One ended here never comes back, whatever the
 *         platform's record says of it. Each line also keeps its own last date
 *         for it, from which only this vault's own room in the unit of account
 *         holds it ({LibOutflowRule.planRelease}): here by the paused time the
 *         pause record has added since it was asked.
 *
 *         Whether an escape is open (VLT-091) is read from the pause record
 *         that keeps its own time ({PauseRecord}), never taken from the
 *         platform. Where that record does not show it, the ordinary rule
 *         applies.
 * @dev    The price guard, the settings and the pause record are fixed in this
 *         code. It writes only {LibVaultLimitStorage}.
 */
contract VaultLimit {
    using LibOutflowRule for LibOutflowRule.Line;

    /// @dev This contract itself: a call that is not a delegatecall is refused.
    address internal immutable SELF;
    /// @notice The price guard this line values withdrawals through.
    address public immutable GUARD;
    /// @notice The settings of the limit ({OutflowLimitConfig}).
    address public immutable SETTINGS;
    /// @notice The record of the platform's manual pauses ({PauseRecord}).
    address public immutable PAUSES;

    /// @notice This vault code applies the withdrawal limit on its own
    ///         records. The launch list reads it (`vault-withdrawal-limit`).
    uint256 public constant WITHDRAWAL_LIMIT_RULE = 1;

    /// @notice How long a pause must be on record before this line treats a
    ///         withdrawal as an escape: the shortest escape period the
    ///         platform may set (`LibPausable.MIN_ESCAPE_GRACE`), less the
    ///         longest automatic pause window
    ///         (`LibVaipakam.MAX_AUTO_PAUSE_SECONDS`), because the platform
    ///         counts a manual pause that follows such a window from the
    ///         window's start. The platform's own line keeps the exact time.
    uint256 public constant ESCAPE_ON_RECORD = 7 days - 2 hours;

    /// @dev The most gas a read of the pause record may take: it asks the
    ///      platform one figure through its fallback, a small part of this.
    uint256 internal constant PAUSE_READ_GAS = 200_000;

    /// @notice The most withdrawals one vault may have waiting (PRM-090), as
    ///         the platform's queue has.
    uint256 public constant MAX_WAITING = 16;

    error LimitNotDelegateCall();
    error LimitNotDiamond(address caller);
    /// @notice Only the vault's owner, one of its signers or the platform
    ///         ends a waiting withdrawal.
    error LimitNotOwnerOrSigner(address caller);
    /// @notice The vault is locked: no withdrawal is asked or paid.
    error LimitVaultLocked();
    /// @notice This withdrawal must wait (`reason`: `LibOutflowRule.REASON_*`)
    ///         and is not one that waits here.
    error LimitMustWait(uint8 reason, uint256 value);
    /// @notice The account is protected: a payment to a wallet waits its own
    ///         delay first, and this one names no waiting withdrawal.
    error LimitDelayApplies();
    /// @notice Number `id` is already used, or is zero.
    error LimitRowTaken(uint256 id);
    /// @notice No withdrawal waits under `id`: it was never asked, was paid,
    ///         or was ended by its owner, a signer or a lock.
    error LimitRowNotWaiting(uint256 id);
    /// @notice The withdrawal under `id` has not waited yet.
    error LimitRowNotDue(uint256 id, uint256 readyAt);
    /// @notice The payment differs from the withdrawal that waits under `id`:
    ///         its asset, token id or recipient, or more than it has left.
    error LimitRowDiffers(uint256 id);
    /// @notice Only `most` of the withdrawal under `id` may be paid now.
    error LimitPartTooLarge(uint256 id, uint256 amount, uint256 most);
    /// @notice This vault's queue is full.
    error LimitQueueFull(uint256 most);
    error LimitEndpointInvalid(address endpoint);

    /// @notice A withdrawal waits in this vault. `reason` is why this line
    ///         held it (0 = only the platform's did).
    event VaultWithdrawalWaiting(
        uint256 indexed id,
        address indexed asset,
        address indexed recipient,
        uint256 tokenId,
        uint256 amount,
        uint8 reason,
        uint64 readyAt
    );
    /// @notice `amount` of a waiting withdrawal was paid; `left` still waits.
    event VaultWithdrawalPaid(uint256 indexed id, uint256 amount, uint256 left);
    /// @notice A waiting withdrawal was ended by `by`; nothing moved.
    event VaultWithdrawalEnded(uint256 indexed id, address indexed by);
    /// @notice A payment to a wallet this line counted, in the unit of account
    ///         (1e18); zero when its value isn't known and the whole threshold
    ///         was counted. `windowTotal` is the 24-hour total after it.
    event VaultWithdrawalCounted(address indexed asset, uint256 amount, uint256 value, uint256 windowTotal);

    constructor(address guard, address settings, address pauses) {
        if (guard.code.length == 0) revert LimitEndpointInvalid(guard);
        if (settings.code.length == 0) revert LimitEndpointInvalid(settings);
        if (pauses.code.length == 0) revert LimitEndpointInvalid(pauses);
        // Each must answer now: a payment of this line reads all three, and
        // they can never be changed in this code.
        IOutflowLimitConfig(settings).limits();
        IOutflowLimitConfig(settings).unitRoom(address(0));
        IPriceGuardConfig(guard).NUMERAIRE_SYMBOL();
        IPauseRecord(pauses).pausedFor();
        IPauseRecord(pauses).pausedTotal();
        SELF = address(this);
        GUARD = guard;
        SETTINGS = settings;
        PAUSES = pauses;
    }

    // ─── The payment ─────────────────────────────────────────────────────

    /**
     * @notice Decide a payment of `amount` to a wallet, and count it. The
     *         vault asks this inside the step that pays, before it does.
     * @dev    Diamond only, through the vault.
     * @param id       The waiting withdrawal it pays, or 0 for one that is
     *                 paid without waiting.
     * @param recovery The payment is of the recovery class. It goes uncounted
     *                 only where this vault's own record says the account is
     *                 recovered; the vault has proven the payee before.
     */
    function limitPay(
        uint256 id,
        bool recovery,
        bool erc20,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address to
    ) external {
        _onlyDiamond();
        P.Layout storage pl = P.layout();
        if (recovery && pl.recovered) return;
        if (pl.locked) revert LimitVaultLocked();
        S.Layout storage l = _synced(pl);
        LibOutflowRule.Ask memory a = _ask(l, pl, erc20, asset, amount, to);
        if (id == 0) {
            // A protected account's payment waits its own delay, in an escape
            // too: only a payment to its recovery address in force does not
            // (VLT-091).
            if (pl.enabled && !recovery) revert LimitDelayApplies();
            LibOutflowRule.Verdict memory v = l.line.assess(a);
            if (v.reason == LibOutflowRule.REASON_NONE) {
                _count(l, a, LibOutflowRule.countOf(a, v), v.value, v.value);
            } else {
                if (!_escapeOnRecord()) revert LimitMustWait(v.reason, v.value);
                LibOutflowRule.Release memory e =
                    l.line.planRelease(a, LibOutflowRule.Held(0, LibOutflowRule.STAGE_ESCAPE, false));
                _count(l, a, e.count, e.value, e.vaultValue);
            }
            return;
        }
        S.Row storage r = _due(l, pl, id);
        if (
            r.erc20 != erc20 || r.asset != asset || r.tokenId != tokenId || amount > r.amount
                || !_paysTo(to, r.recipient)
        ) revert LimitRowDiffers(id);
        LibOutflowRule.Release memory p = _release(l, pl, r, a);
        if (p.payNow != amount) revert LimitPartTooLarge(id, amount, p.payNow);
        _count(l, a, p.count, p.value, p.vaultValue);
        uint128 share = LibOutflowRule.shareOf(r.recorded, amount, r.amount);
        l.line.unreserve(share);
        uint256 left = r.amount - amount;
        r.amount = left;
        r.recorded -= share;
        if (left == 0) {
            r.state = S.ROW_PAID;
            --l.open;
        }
        emit VaultWithdrawalPaid(id, amount, left);
    }

    // ─── A withdrawal that waits ─────────────────────────────────────────

    /**
     * @notice Let a withdrawal wait in this vault under the platform's number
     *         `id`, because either line holds it or the account's own delay
     *         does. The vault stamps the time and values it itself.
     * @dev    Diamond only, through the vault. The wait is the limit's; a
     *         protected account that this line does not hold waits its own
     *         delay alone (VLT-700). Every row waits, whatever the platform
     *         says of it.
     */
    function limitAsk(
        uint256 id,
        bool erc20,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient
    ) external {
        _onlyDiamond();
        P.Layout storage pl = P.layout();
        if (pl.locked) revert LimitVaultLocked();
        S.Layout storage l = _synced(pl);
        S.Row storage r = l.rows[id];
        if (id == 0 || r.state != S.ROW_NONE) revert LimitRowTaken(id);
        if (l.open >= MAX_WAITING) revert LimitQueueFull(MAX_WAITING);
        LibOutflowRule.Ask memory a = _ask(l, pl, erc20, asset, amount, recipient);
        LibOutflowRule.Verdict memory v = l.line.assess(a);
        uint256 wait = pl.enabled ? pl.delay : 0;
        // An escape never waits for the limit (VLT-093), only for the
        // account's own delay.
        bool limitWaits = (v.reason != LibOutflowRule.REASON_NONE || !pl.enabled) && !_escapeOnRecord();
        if (limitWaits && v.delay > wait) wait = v.delay;
        uint128 recorded = uint128(LibOutflowRule.whole(v.value));
        l.rows[id] = S.Row({
            state: S.ROW_WAITING,
            erc20: erc20,
            reason: v.reason,
            wait: uint32(wait),
            lastWait: uint32(a.l.lastWait),
            askedAt: uint64(block.timestamp),
            lockCount: pl.lockCount,
            asset: asset,
            pausedTotal: uint64(IPauseRecord(PAUSES).pausedTotal()),
            recipient: recipient,
            recorded: recorded,
            tokenId: tokenId,
            amount: amount
        });
        ++l.open;
        l.line.reserve(recorded);
        emit VaultWithdrawalWaiting(id, asset, recipient, tokenId, amount, v.reason, uint64(block.timestamp + wait));
    }

    /**
     * @notice End the withdrawal that waits under `id`; nothing moves. The
     *         owner and each signer may do it here directly, also in a pause
     *         (VLT-705), so a queue the platform filled wrongly can always be
     *         emptied; the platform does it for its own cancels.
     */
    function limitEnd(uint256 id) external {
        if (address(this) == SELF) revert LimitNotDelegateCall();
        ILimitVaultSelf v = ILimitVaultSelf(address(this));
        P.Layout storage pl = P.layout();
        if (msg.sender != v.vaultDiamond() && msg.sender != v.vaultOwner() && !pl.signer[msg.sender].active) {
            revert LimitNotOwnerOrSigner(msg.sender);
        }
        S.Layout storage l = _synced(pl);
        S.Row storage r = _waiting(l, pl, id);
        r.state = S.ROW_ENDED;
        --l.open;
        l.line.unreserve(r.recorded);
        emit VaultWithdrawalEnded(id, msg.sender);
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice Whether this line would make a withdrawal wait now, why, and
    ///         its value (1e18) and the wait (0 = it would not). The platform
    ///         asks before it pays, so the owner gets a waiting withdrawal and
    ///         not a refusal.
    function limitVerdict(bool erc20, address asset, uint256 amount, address to)
        external
        view
        returns (uint8 reason, uint256 value, uint64 delay)
    {
        P.Layout storage pl = P.layout();
        S.Layout storage l = S.layout();
        LibOutflowRule.Verdict memory v = l.line.assess(_ask(l, pl, erc20, asset, amount, to));
        if (v.reason == LibOutflowRule.REASON_NONE || _escapeOnRecord()) return (LibOutflowRule.REASON_NONE, v.value, 0);
        return (v.reason, v.value, v.delay);
    }

    /// @notice The most of `upTo` of the ERC-20 `asset` this line lets go to
    ///         `to` at once.
    function limitPayableNow(address asset, uint256 upTo, address to) external view returns (uint256) {
        if (_escapeOnRecord()) return upTo;
        P.Layout storage pl = P.layout();
        S.Layout storage l = S.layout();
        return l.line.payableNow(_ask(l, pl, true, asset, upTo, to));
    }

    /// @notice How much of the withdrawal that waits under `id` this line lets
    ///         go now. Reverts with the reason where that is nothing.
    function limitReleasable(uint256 id) external view returns (uint256) {
        P.Layout storage pl = P.layout();
        S.Layout storage l = S.layout();
        S.Row storage r = _due(l, pl, id);
        return _release(l, pl, r, _ask(l, pl, r.erc20, r.asset, r.amount, r.recipient)).payNow;
    }

    /**
     * @notice What this line says of the withdrawal that waits under `id`, for
     *         a reader: it refuses only one that does not wait.
     * @return reason   Why nothing can be paid now (`LibOutflowRule.REASON_*`,
     *                  0 = something can, or its time has not come).
     * @return payNow   What this line lets go now; 0 before its time.
     * @return nextAt   When to look again: its time, the time the rooms that
     *                  hold it cover it or are full, or its next date.
     * @return lastDate From here only this vault's own room in the unit of
     *                  account holds it. A pause on record moves it.
     * @return endDate  From here nothing of the limit holds what is left.
     */
    function limitWait(uint256 id)
        external
        view
        returns (uint8 reason, uint256 payNow, uint256 nextAt, uint256 lastDate, uint256 endDate)
    {
        P.Layout storage pl = P.layout();
        S.Layout storage l = S.layout();
        S.Row storage r = _waiting(l, pl, id);
        (lastDate, endDate) = _dates(pl, r);
        uint256 at = _readyAt(pl, r);
        if (block.timestamp < at) return (0, 0, at, lastDate, endDate);
        uint8 stage;
        LibOutflowRule.Release memory p;
        (p, stage) = _plan(l, pl, r, _ask(l, pl, r.erc20, r.asset, r.amount, r.recipient));
        nextAt = block.timestamp;
        if (p.payNow != r.amount) {
            nextAt = stage == LibOutflowRule.STAGE_ORDINARY ? lastDate : endDate;
            if (p.roomAt != 0 && p.roomAt < nextAt) nextAt = p.roomAt;
        }
        return (p.reason, p.payNow, nextAt, lastDate, endDate);
    }

    /// @notice The withdrawal under `id` as this vault keeps it, when it may
    ///         be paid, and whether it still waits (a lock ends every row).
    function limitRow(uint256 id) external view returns (S.Row memory row, uint256 readyAt, bool waiting) {
        P.Layout storage pl = P.layout();
        S.Row storage r = S.layout().rows[id];
        return (r, _readyAt(pl, r), r.state == S.ROW_WAITING && r.lockCount == pl.lockCount);
    }

    /// @notice This vault's own figures: what it paid to a wallet over the
    ///         current hour and the 24 before it, what waits (both in whole
    ///         units), how many withdrawals wait, and its NFT count left.
    function limitWindow() external view returns (uint256 windowTotal, uint256 reserved, uint256 waiting, uint256 nftRoom) {
        P.Layout storage pl = P.layout();
        S.Layout storage l = S.layout();
        IOutflowLimitConfig.Limits memory c = IOutflowLimitConfig(SETTINGS).limits();
        windowTotal = LibOutflowRule.windowTotal(l.line.meter);
        reserved = _reserved(l, pl);
        waiting = l.lockCount == pl.lockCount ? l.open : 0;
        nftRoom = LibOutflowRule.room(l.line.nftRoom, c.nftCap, c.nftRefill);
    }

    /// @notice This vault's own room for `asset` now (1e18).
    function limitRoom(address asset) external view returns (uint256) {
        IOutflowLimitConfig.Limits memory c = _limits();
        return LibOutflowRule.room(S.layout().line.rooms[asset], c.vaultCap, c.vaultRefill);
    }

    /// @notice What this vault states to the platform of the owner's own
    ///         values and of `who` as a trusted address, in the words
    ///         {LibOwnLimitRule} describes. The platform decides by its own
    ///         clock what of it loosens there.
    function limitOwn(address who) external view returns (uint256[11] memory w) {
        P.Layout storage pl = P.layout();
        O.Layout storage o = O.layout();
        IOutflowLimitConfig.Limits memory c = IOutflowLimitConfig(SETTINGS).limits();
        for (uint8 k; k <= R.ROOM; ++k) {
            O.Setting storage s = o.setting[k];
            if (s.count == 0) continue;
            uint256 at = uint256(k) * 3;
            w[at] = _stated(pl, s.next);
            w[at + 1] = _stated(pl, s.held);
            if (O.firmCounts(pl, s.firm, k, c)) w[at + 2] = R.pack(s.firm.value, s.firm.number, true);
        }
        if (O.trustAlive(pl, who)) {
            w[R.W_TRUST] = R.pack(o.trust[who].gen, o.trust[who].number, O.trustCounts(pl, who));
        }
        w[R.W_EPOCH] = uint256(pl.epoch) | (pl.locked ? R.VAULT_LOCKED : 0);
    }

    function _stated(P.Layout storage pl, O.Item storage i) private view returns (uint256) {
        if (i.number == 0 || !O.alive(pl, i.epoch, i.from)) return 0;
        return R.pack(i.value, i.number, O.counts(pl, i));
    }

    /// @notice When this account's epoch `epoch` ended, or 0 while it runs. A
    ///         lock, a switch-off, a replacement and a recovery end one.
    function limitEpochEnd(uint64 epoch) external view returns (uint256) {
        return P.layout().epochEndedAt[epoch];
    }

    /// @notice The owner's own value of `kind` (0 threshold, 1 delay, 2 room):
    ///         the figure in force here, and the looser one that waits with its
    ///         time (0 and 0 = none; `waiting` 0 with a time = back to the
    ///         platform's own).
    function limitOwnValue(uint8 kind) external view returns (uint256 inForce, uint256 waiting, uint64 from) {
        P.Layout storage pl = P.layout();
        O.Item storage n = O.layout().setting[kind].next;
        inForce = O.inForce(kind, IOutflowLimitConfig(SETTINGS).limits());
        if (n.number != 0 && block.timestamp < n.from && O.alive(pl, n.epoch, n.from)) return (inForce, n.value, n.from);
    }

    /// @notice The trusted addresses, each with the time from which it counts
    ///         here (0 = it was ended and takes no place any more).
    function limitTrusted() external view returns (address[] memory who, uint64[] memory from) {
        P.Layout storage pl = P.layout();
        O.Layout storage o = O.layout();
        who = o.trusted;
        from = new uint64[](who.length);
        for (uint256 i; i < who.length; ++i) {
            if (O.trustAlive(pl, who[i])) from[i] = o.trust[who[i]].from;
        }
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev Run in a vault, and asked by its Diamond.
    function _onlyDiamond() private view {
        if (address(this) == SELF) revert LimitNotDelegateCall();
        if (msg.sender != ILimitVaultSelf(address(this)).vaultDiamond()) revert LimitNotDiamond(msg.sender);
    }

    /// @dev This vault's record, brought to the account's number of locks: a
    ///      lock ended every row at once, so nothing is reserved or waits.
    function _synced(P.Layout storage pl) private returns (S.Layout storage l) {
        l = S.layout();
        if (l.lockCount == pl.lockCount) return l;
        l.lockCount = pl.lockCount;
        l.open = 0;
        l.line.meter.reserved = 0;
    }

    function _reserved(S.Layout storage l, P.Layout storage pl) private view returns (uint256) {
        return l.lockCount == pl.lockCount ? l.line.meter.reserved : 0;
    }

    /// @dev The settings in force for this vault: the platform's, with the
    ///      owner's own values in place (VLT-094).
    function _limits() private view returns (IOutflowLimitConfig.Limits memory) {
        return O.applied(IOutflowLimitConfig(SETTINGS).limits());
    }

    /// @dev What the rule needs of a withdrawal to `to`, all read by this
    ///      vault.
    function _ask(S.Layout storage l, P.Layout storage pl, bool erc20, address asset, uint256 amount, address to)
        private
        view
        returns (LibOutflowRule.Ask memory a)
    {
        a.erc20 = erc20;
        a.asset = asset;
        a.amount = amount;
        a.sharedRoom = LibOutflowRule.NO_SHARED_ROOM;
        a.reserved = _reserved(l, pl);
        a.l = _limits();
        if (!erc20) return a;
        a.trusted = O.trustCounts(pl, to);
        IOutflowLimitConfig.UnitRoom memory u = IOutflowLimitConfig(SETTINGS).unitRoom(asset);
        a.unitCap = u.vaultCap;
        a.unitRefill = u.vaultRefill;
        a.sharedUnits = LibOutflowRule.NO_SHARED_ROOM;
        a.unit = IPriceGuardConfig(GUARD).NUMERAIRE_SYMBOL();
        a.q = LibOutflowRule.quote(IPriceGuard(GUARD), true, asset);
    }

    function _waiting(S.Layout storage l, P.Layout storage pl, uint256 id) private view returns (S.Row storage r) {
        r = l.rows[id];
        if (r.state != S.ROW_WAITING || r.lockCount != pl.lockCount) revert LimitRowNotWaiting(id);
    }

    /// @dev The row under `id`, once it has waited: its own wait, or the
    ///      account's delay where that was raised since (VLT-510), both from
    ///      when it was asked.
    function _due(S.Layout storage l, P.Layout storage pl, uint256 id) private view returns (S.Row storage r) {
        if (pl.locked) revert LimitVaultLocked();
        r = _waiting(l, pl, id);
        uint256 at = _readyAt(pl, r);
        if (block.timestamp < at) revert LimitRowNotDue(id, at);
    }

    function _readyAt(P.Layout storage pl, S.Row storage r) private view returns (uint256) {
        uint256 wait = r.wait;
        if (pl.enabled && pl.delay > wait) wait = pl.delay;
        return uint256(r.askedAt) + wait;
    }

    /// @dev The two dates that end what this line holds of row `r`: its last
    ///      date, and {LibOutflowRule.END_WAIT} after it. The paused time on
    ///      record since it was asked is added to both, so neither is reached
    ///      during a pause on record. A total below the one the row keeps
    ///      counts as none added: the record never counts back, and new vault
    ///      code keeps the record (`VaultBeacon`), so this only makes certain
    ///      that no reading can hold a row for good.
    function _dates(P.Layout storage pl, S.Row storage r) private view returns (uint256 lastDate, uint256 endDate) {
        uint256 total = IPauseRecord(PAUSES).pausedTotal();
        uint256 added = total > r.pausedTotal ? total - r.pausedTotal : 0;
        lastDate = _readyAt(pl, r) + r.lastWait + added;
        endDate = lastDate + LibOutflowRule.END_WAIT;
    }

    /// @dev What the row `r`, which has waited, may pay of `a` (all of it, or
    ///      a part), by the release rule at the stage it is in.
    function _plan(S.Layout storage l, P.Layout storage pl, S.Row storage r, LibOutflowRule.Ask memory a)
        private
        view
        returns (LibOutflowRule.Release memory p, uint8 stage)
    {
        LibOutflowRule.Held memory h;
        h.value = LibOutflowRule.heldValue(r.recorded, a.amount, r.amount);
        if (_escapeOnRecord()) {
            h.stage = LibOutflowRule.STAGE_ESCAPE;
        } else {
            (uint256 lastDate, uint256 endDate) = _dates(pl, r);
            if (block.timestamp >= endDate) h.stage = LibOutflowRule.STAGE_END;
            else if (block.timestamp >= lastDate) h.stage = LibOutflowRule.STAGE_LAST;
        }
        if (h.stage < LibOutflowRule.STAGE_END && LibOutflowRule.unvouched(a.q)) {
            // One that can't be read is no ended source: the row waits on.
            (, IPriceSilence.SilenceRecord memory rec) = LibPriceSilence.tryInForceAt(GUARD, a.asset);
            h.ended = rec.ended;
        }
        return (l.line.planRelease(a, h), h.stage);
    }

    /// @dev {_plan}, refused by name where nothing may be paid. A record of an
    ///      ended price source that can't be read refuses with the guard's own
    ///      error.
    function _release(S.Layout storage l, P.Layout storage pl, S.Row storage r, LibOutflowRule.Ask memory a)
        private
        view
        returns (LibOutflowRule.Release memory p)
    {
        (p,) = _plan(l, pl, r, a);
        if (p.reason == LibOutflowRule.REASON_NONE) return p;
        if (p.reason == LibOutflowRule.REASON_PRICE) LibPriceSilence.inForceAt(GUARD, a.asset);
        LibOutflowRule.refuse(p, a);
    }

    /// @dev Whether the pause record shows a pause long enough for an escape,
    ///      which the platform still confirms. Read with a bound on gas and
    ///      only as one whole word: anything else is no escape, so the ordinary
    ///      line applies. An escape skips this limit's wait and rooms alone,
    ///      never the account's own delay, a lock or the recipient.
    function _escapeOnRecord() private view returns (bool) {
        address record = PAUSES;
        bytes memory data = abi.encodeCall(IPauseRecord.pausedFor, ());
        uint256 gasLimit = PAUSE_READ_GAS;
        bool ok;
        uint256 length;
        uint256 word;
        assembly ("memory-safe") {
            ok := staticcall(gasLimit, record, add(data, 0x20), mload(data), 0x00, 0x20)
            length := returndatasize()
            word := mload(0x00)
        }
        return ok && length == 32 && word >= ESCAPE_ON_RECORD;
    }

    /// @dev Whether paying `to` pays `recipient`: the wallet itself, or the
    ///      vault created for it, which a protected payee is paid into. The
    ///      vault has proven before this that `to` is a genuine one.
    function _paysTo(address to, address recipient) private view returns (bool) {
        if (to == recipient) return true;
        return to.codehash == address(this).codehash
            && ILimitVaultSelf(to).vaultCreationOwner() == recipient;
    }

    function _count(S.Layout storage l, LibOutflowRule.Ask memory a, LibOutflowRule.Count c, uint256 value, uint256 vaultValue)
        private
    {
        if (l.line.count(a, c, value, vaultValue)) {
            emit VaultWithdrawalCounted(a.asset, a.amount, value, LibOutflowRule.windowTotal(l.line.meter));
        }
    }
}
