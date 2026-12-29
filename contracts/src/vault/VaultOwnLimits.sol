// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {LibOwnLimitRule as R} from "../libraries/LibOwnLimitRule.sol";
import {LibVaultLedgerStorage} from "./LibVaultLedgerStorage.sol";
import {LibVaultOwnLimits as O} from "./LibVaultOwnLimits.sol";
import {LibVaultProtectionStorage as P} from "./LibVaultProtectionStorage.sol";
import {VaultProtectionBase, IProtectedVaultSelf} from "./VaultProtectionBase.sol";

/// @dev Whether a vault is still new to the platform (`VaultFactoryFacet`).
interface INewVaultRead {
    function isNewVault(address owner) external view returns (bool);
}

/// @dev The platform's note of a looser value or a trusted address
///      (`OutflowLimitFacet`).
interface IOwnLimitNote {
    function noteOwnLimit(address account, uint8 kind, address who) external returns (uint64 from);
}

/**
 * @title  VaultOwnLimits
 * @author Vaipakam Developer Team
 * @notice #4230 — an owner's own withdrawal threshold, delay and room
 *         (VLT-094) and trusted withdrawal addresses (VLT-095). The vault is
 *         the only place they are kept; every step is authorized by the owner,
 *         or for a cancel and a removal by the owner or a signer, with a
 *         direct call or a signature the vault checks itself.
 *
 *         A tighter value applies at once and may be set at any time, locked
 *         or paused too. A looser one, and a trusted address, waits the
 *         longest withdrawal delay in force when it is asked, with a date no
 *         later change shortens (VLT-096), counts by time alone, and can't be
 *         asked while the vault is locked, in the cool-down after a
 *         replacement or in a pause.
 *
 *         A new vault's owner may raise the threshold once and name one
 *         trusted address once with no wait (VLT-751, {_firstChoice}).
 *
 *         The platform keeps a clock of its own for what loosens (VLT-730).
 *         The vault tells it as the last thing in the step; when that fails
 *         the owner's step stands, the event says so, and the platform's clock
 *         starts when anyone tells it.
 *         Also a protected account's withdrawal destinations: asking for one,
 *         cancelling, removing, and the destination's own confirmation. A
 *         destination that waited takes effect in the one step for every
 *         waiting change ({VaultProtection.applyChange}).
 * @dev    Stateless code fixed in {VaultProtection} and run inside the vault.
 */
contract VaultOwnLimits is VaultProtectionBase {
    /// @notice The settings of the limit ({OutflowLimitConfig}), as in
    ///         `VaultLimit`.
    address public immutable SETTINGS;

    uint8 public constant PURPOSE_OWN_LIMITS = 15;
    bytes32 public constant OWN_LIMIT_SET_TYPEHASH =
        keccak256("OwnLimitSet(uint8 kind,uint256 value,uint256 nonce,uint64 expiry)");
    bytes32 public constant OWN_LIMIT_CANCEL_TYPEHASH =
        keccak256("OwnLimitCancel(uint8 kind,uint64 number,uint256 nonce,uint64 expiry)");
    bytes32 public constant TRUST_ADD_TYPEHASH =
        keccak256("TrustedAddressAdd(address trusted,uint256 nonce,uint64 expiry)");
    bytes32 public constant TRUST_REMOVE_TYPEHASH =
        keccak256("TrustedAddressRemove(address trusted,uint64 number,uint256 nonce,uint64 expiry)");

    /// @dev The gas the platform's note is given: it reads this vault a few
    ///      times and writes one word.
    uint256 internal constant NOTE_GAS = 600_000;

    error SettingsMissing(address settings);
    /// @notice There is no value of this kind.
    error OwnLimitUnknown(uint8 kind);
    /// @notice A value outside the bounds an owner may set it in.
    error OwnLimitOutOfBounds(uint8 kind, uint256 value, uint256 min, uint256 max);
    /// @notice The value asked is the one in force.
    error OwnLimitUnchanged(uint8 kind);
    /// @notice Only the vault's own wallet, or a destination in force, can be
    ///         trusted.
    error TrustNotPayable(address who);
    error AlreadyTrusted(address who);
    /// @notice The vault holds as many trusted addresses as it may.
    error TooManyTrusted(uint256 most);

    /// @notice A tighter value applied at once, and ended a looser one that
    ///         waited. `value` 0 = the platform's own.
    event OwnLimitTightened(address indexed account, uint8 indexed kind, uint64 number, uint256 value, address by);
    /// @notice A looser value waits until `from`. `platformFrom` is when the
    ///         platform's line counts it too, 0 when it could not be told: its
    ///         clock starts when `OutflowLimitFacet.noteOwnLimit` is next run.
    event OwnLimitLoosening(
        address indexed account,
        uint8 indexed kind,
        uint64 number,
        uint256 value,
        uint64 from,
        uint64 platformFrom,
        address by
    );
    event OwnLimitCancelled(address indexed account, uint8 indexed kind, uint64 number, address by);
    /// @notice `who` is trusted from `from`; `platformFrom` as above.
    event TrustedAddressNamed(
        address indexed account, address indexed who, uint64 number, uint64 from, uint64 platformFrom, address by
    );
    event TrustedAddressRemoved(address indexed account, address indexed who, uint64 number, address by);

    constructor(address settings) {
        if (settings.code.length == 0) revert SettingsMissing(settings);
        IOutflowLimitConfig(settings).limits();
        IOutflowLimitConfig(settings).trustedMost();
        SETTINGS = settings;
    }

    // ─── The three values ────────────────────────────────────────────────

    /**
     * @notice Set the vault's own threshold (`kind` 0), delay (1) or room (2),
     *         or go back to the platform's own with 0. The owner. A tighter
     *         value applies now; a looser one waits.
     */
    function setOwnLimit(uint8 kind, uint256 value, Auth calldata auth) external onlyDelegateCall {
        if (kind > R.ROOM) revert OwnLimitUnknown(kind);
        IOutflowLimitConfig.Limits memory l = IOutflowLimitConfig(SETTINGS).limits();
        if (value != 0) {
            (uint256 min, uint256 max) = R.bounds(kind, l);
            if (value < min || value > max) revert OwnLimitOutOfBounds(kind, value, min, max);
        }
        P.Layout storage pl = P.layout();
        uint256 now_ = O.inForce(kind, l);
        uint256 asked = R.effective(kind, value, l);
        if (asked == now_) revert OwnLimitUnchanged(kind);
        bool loosens = R.looser(kind, asked, now_);
        if (loosens) _loosenable(pl);
        _asOwner(
            auth,
            PURPOSE_OWN_LIMITS,
            keccak256(abi.encode(OWN_LIMIT_SET_TYPEHASH, kind, value, _nonce(auth.key, PURPOSE_OWN_LIMITS), auth.expiry))
        );
        O.Setting storage s = O.layout().setting[kind];
        uint64 number = ++s.count;
        O.Item memory item =
            O.Item({value: uint128(value), from: uint64(block.timestamp), epoch: pl.epoch, number: number});
        _countIfMatured(pl, s.next.number != 0, s.next.epoch, s.next.from);
        if (!loosens) {
            s.firm = item;
            delete s.held;
            delete s.next;
            emit OwnLimitTightened(_account(), kind, number, value, auth.key);
            // One still looser than the platform's own needs its clock anew.
            if (R.looser(kind, asked, R.platformValue(kind, l))) _tellPlatform(kind, address(0));
            return;
        }
        // The looser one that counts already stays in force meanwhile.
        if (O.counts(pl, s.next)) s.held = s.next;
        if (kind != R.THRESHOLD || !_firstChoice(pl, kind, auth)) item.from += _wait(pl, l);
        s.next = item;
        emit OwnLimitLoosening(
            _account(), kind, number, value, item.from, _tellPlatform(kind, address(0)), auth.key
        );
    }

    /// @notice Cancel the looser value of `kind` that waits (the owner or a
    ///         signer), also while locked and in a pause.
    function cancelOwnLimit(uint8 kind, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage pl = P.layout();
        O.Setting storage s = O.layout().setting[kind];
        uint64 number = s.next.number;
        if (number == 0 || block.timestamp >= s.next.from || !O.alive(pl, s.next.epoch, s.next.from)) {
            revert P.NotRequested();
        }
        _asOwnerOrSigner(
            auth,
            PURPOSE_OWN_LIMITS,
            keccak256(
                abi.encode(OWN_LIMIT_CANCEL_TYPEHASH, kind, number, _nonce(auth.key, PURPOSE_OWN_LIMITS), auth.expiry)
            )
        );
        delete s.next;
        emit OwnLimitCancelled(_account(), kind, number, auth.key);
    }

    // ─── Trusted addresses ───────────────────────────────────────────────

    /**
     * @notice Name `who` as a trusted address (the owner): once it has waited,
     *         a withdrawal to it no longer waits for the threshold. It is
     *         still counted, both rooms still bind it, and a protected
     *         account's own delay still applies. It adds nobody who may be
     *         paid: `who` is the owner's wallet or a destination in force.
     */
    function trustAddress(address who, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage pl = P.layout();
        _loosenable(pl);
        _asOwner(
            auth,
            PURPOSE_OWN_LIMITS,
            keccak256(abi.encode(TRUST_ADD_TYPEHASH, who, _nonce(auth.key, PURPOSE_OWN_LIMITS), auth.expiry))
        );
        (bool payable_, uint64 gen) = O.generation(pl, who);
        if (who == address(0) || !payable_) revert TrustNotPayable(who);
        if (O.trustAlive(pl, who)) revert AlreadyTrusted(who);
        O.Layout storage o = O.layout();
        // One ended by a lock, a replacement or its removal as a destination
        // takes no place.
        for (uint256 i = o.trusted.length; i != 0; --i) {
            address t = o.trusted[i - 1];
            if (!O.trustAlive(pl, t)) {
                _countIfMatured(pl, true, o.trust[t].epoch, o.trust[t].from);
                o.trust[t].from = 0;
                _remove(o.trusted, t);
            }
        }
        uint256 most = IOutflowLimitConfig(SETTINGS).trustedMost();
        if (o.trusted.length >= most) revert TooManyTrusted(most);
        uint64 from = uint64(block.timestamp);
        if (!_firstChoice(pl, R.TRUST, auth)) from += _wait(pl, IOutflowLimitConfig(SETTINGS).limits());
        uint64 number = o.trust[who].number + 1;
        o.trust[who] = O.Trust({number: number, from: from, epoch: pl.epoch, gen: gen});
        o.trusted.push(who);
        emit TrustedAddressNamed(_account(), who, number, from, _tellPlatform(R.TRUST, who), auth.key);
    }

    /// @notice Remove `who` from the trusted addresses at once, or cancel its
    ///         naming while it waits (the owner or a signer), also while locked
    ///         and in a pause.
    function removeTrusted(address who, Auth calldata auth) external onlyDelegateCall {
        O.Layout storage o = O.layout();
        O.Trust storage t = o.trust[who];
        if (t.from == 0) revert P.NotRequested();
        uint64 number = t.number;
        _asOwnerOrSigner(
            auth,
            PURPOSE_OWN_LIMITS,
            keccak256(
                abi.encode(TRUST_REMOVE_TYPEHASH, who, number, _nonce(auth.key, PURPOSE_OWN_LIMITS), auth.expiry)
            )
        );
        _countIfMatured(P.layout(), true, t.epoch, t.from);
        t.from = 0;
        _remove(o.trusted, who);
        emit TrustedAddressRemoved(_account(), who, number, auth.key);
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev VLT-752 — the record of a loosening goes: if it ever counted, the
    ///      stored count takes it over, so the settings version never falls.
    function _countIfMatured(P.Layout storage pl, bool recorded, uint64 epoch, uint64 from) private {
        if (recorded && O.matured(pl, epoch, from)) ++pl.loosened;
    }

    /**
     * @dev VLT-751 — whether this loosening is the owner's first choice of
     *      `kind` in a new vault, which applies at once; takes it if so. Only a
     *      direct call from the owner's own wallet counts, never a signature
     *      someone submits. The vault judges by its own record first, then asks
     *      the platform, which knows of positions, offers and Auto-lend; one
     *      that does not answer leaves the ordinary wait. The caller has asked
     *      {_loosenable}: never while locked, in the cool-down or in a pause.
     */
    function _firstChoice(P.Layout storage pl, uint8 kind, Auth calldata auth) private returns (bool) {
        O.Layout storage o = O.layout();
        uint8 bit = uint8(1) << kind;
        if (
            auth.sig.length != 0 || o.firstChoices & bit != 0 || pl.retired || pl.recovered
                || LibVaultLedgerStorage.layout().used
        ) return false;
        (bool ok, bytes memory ret) = IProtectedVaultSelf(address(this)).vaultDiamond().staticcall(
            abi.encodeCall(INewVaultRead.isNewVault, (_account()))
        );
        if (!ok || ret.length != 32 || uint256(bytes32(ret)) != 1) return false;
        o.firstChoices |= bit;
        return true;
    }

    /// @dev The longest withdrawal delay in force now: the limit's, with the
    ///      owner's own value of it, and a protected account's.
    function _wait(P.Layout storage pl, IOutflowLimitConfig.Limits memory l) private view returns (uint64 wait) {
        wait = uint64(O.inForce(R.DELAY, l));
        if (pl.enabled && pl.delay > wait) wait = pl.delay;
    }

    /// @dev Start the platform's clock; 0 when it could not be told.
    function _tellPlatform(uint8 kind, address who) private returns (uint64) {
        (bool ok, bytes memory ret) = IProtectedVaultSelf(address(this)).vaultDiamond().call{gas: NOTE_GAS}(
            abi.encodeCall(IOwnLimitNote.noteOwnLimit, (_account(), kind, who))
        );
        if (!ok || ret.length != 32) return 0;
        uint256 from = abi.decode(ret, (uint256));
        return from > type(uint64).max ? 0 : uint64(from);
    }

    // ─── Withdrawal destinations ──────────────────────────────────────────────────────

    /// @notice Ask to allow payouts to `destination` (the owner); it can be
    ///         applied after the delay, within one further delay.
    function addAllowlisted(address destination, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        // Codex #3489 r6 — a replaced account pays only its manager: it takes
        // no payout destination at all (its list was cleared at replacement).
        if (l.retired) revert RetiredAccount();
        _loosenable(l);
        _asOwner(auth, PURPOSE_ALLOWLIST_ADD, keccak256(abi.encode(ALLOWLIST_ADD_TYPEHASH, destination, _nonce(auth.key, PURPOSE_ALLOWLIST_ADD), auth.expiry)));
        P.Entry storage e = l.allow[destination];
        if (
            destination == address(0) || _isAccountWallet(destination) || destination == address(this) || e.active
                || _isRecovery(l, destination)
        ) {
            revert BadDestination(destination);
        }
        if (l.allowlist.length >= MAX_ALLOWLIST) revert TooMany();
        address[] storage pending = l.pendingAllow[l.epoch];
        for (uint256 i = pending.length; i != 0; --i) {
            address d = pending[i - 1];
            if (d == destination || !P.alive(l, l.allow[d].addition)) _remove(pending, d);
        }
        if (pending.length >= MAX_ALLOWLIST) revert TooMany();
        pending.push(destination);
        uint64 readyAt = _ask(l, e.addition);
        // A new request is confirmed afresh (owner review of #3489): a mark
        // left from an earlier, cancelled or voided request does not carry,
        // and neither does a signature given for one (Codex #3489 r16: the
        // verification names the request number).
        e.verified = false;
        e.request = ++l.allowRequests;
        emit AllowlistAddRequested(_account(), destination, readyAt, auth.key);
    }

    /// @notice Cancel a pending addition (the owner or any signer).
    function cancelAllowlisted(address destination, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        _asOwnerOrSigner(auth, PURPOSE_ALLOWLIST_CANCEL, keccak256(abi.encode(ALLOWLIST_CANCEL_TYPEHASH, destination, _nonce(auth.key, PURPOSE_ALLOWLIST_CANCEL), auth.expiry)));
        P.Entry storage e = l.allow[destination];
        if (!P.alive(l, e.addition)) revert P.NotRequested();
        delete e.addition;
        e.verified = false;
        _remove(l.pendingAllow[l.epoch], destination);
        emit AllowlistAddCancelled(_account(), destination, auth.key);
    }

    /// @notice Remove `destination` at once (the owner or any signer).
    function removeAllowlisted(address destination, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        _asOwnerOrSigner(auth, PURPOSE_ALLOWLIST_CANCEL, keccak256(abi.encode(ALLOWLIST_REMOVE_TYPEHASH, destination, _nonce(auth.key, PURPOSE_ALLOWLIST_CANCEL), auth.expiry)));
        if (!l.allow[destination].active) revert BadDestination(destination);
        _dropAllow(l, destination);
        emit AllowlistRemoved(_account(), destination, auth.key);
    }

    /// @notice #3415 — the destination itself confirms it is a destination of
    ///         this account: a direct call from it, or its own signature naming
    ///         the account, the Diamond, the chain and the vault. Sets the
    ///         entry's `verified` flag (pending or active entry).
    function verifyDestination(address account, address diamond, Auth calldata auth) external onlyDelegateCall {
        P.Layout storage l = _enabled();
        // The destination confirms THIS account on THIS platform: both named
        // fields must be the vault's own (its creation owner and Diamond).
        IProtectedVaultSelf self = IProtectedVaultSelf(address(this));
        if (account != self.vaultCreationOwner() || diamond != self.vaultDiamond()) revert BadDestination(auth.key);
        address destination = auth.key;
        P.Entry storage e = l.allow[destination];
        // An active entry, or an addition that is alive (one cancelled, lapsed
        // or ended by a lock, a replacement or a switch-off is not).
        if (!e.active && !P.alive(l, e.addition)) revert BadDestination(destination);
        _authorize(
            auth,
            PURPOSE_VERIFY,
            keccak256(abi.encode(VERIFY_TYPEHASH, account, diamond, e.request, _nonce(destination, PURPOSE_VERIFY), auth.expiry))
        );
        e.verified = true;
        emit DestinationVerified(_account(), destination);
    }
}
