// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {LibChangeLapse} from "../libraries/LibChangeLapse.sol";
import {LibOutflowLimitBounds} from "./LibOutflowLimitBounds.sol";
import {OwnerEpoch} from "./OwnerEpoch.sol";

/**
 * @title  OutflowLimitConfig
 * @author Vaipakam Developer Team
 * @notice The settings of the withdrawal limit (#3206,
 *         `docs/DesignsAndPlans/OutflowLimiterDesign.md` §4 and §9), held
 *         outside the Diamond so that no facet can change them. The Diamond
 *         finds this contract through the protocol registry's
 *         `OUTFLOW_LIMIT` pointer, whose own change waits the registry's
 *         delay.
 *
 *         It holds seven settings: the threshold above which a vault's
 *         withdrawals to a wallet in the trailing 24 hours wait, the length
 *         of that wait, the room one vault has per asset, the room all vaults
 *         together have per asset (both in the unit of account), how many
 *         NFTs one vault may send to a wallet (every room refilling over a
 *         stated time), how many addresses one vault may trust, and the
 *         longest further wait of a held withdrawal. The limit can never be
 *         switched off: every value has a coded floor and ceiling
 *         ({LibOutflowLimitBounds}), and zero is refused. An ERC-20 may also
 *         be given rooms in its own units ({proposeUnitRoom}); it has none
 *         until then. The unit of account the values are stated in is fixed at
 *         construction, because the same figures in another unit are other
 *         limits: a new unit is a new settings contract, which the registry
 *         admits only in the price guard's own unit.
 *
 *         A change that TIGHTENS (a lower threshold, a longer wait, a longer
 *         last wait, fewer trusted addresses, a smaller or slower room) applies when the owner sends it. A change that
 *         LOOSENS waits {MIN_CONFIG_DELAY} more, during which the owner or the
 *         guardian may cancel it, and then anyone may apply it until it lapses
 *         ({LibChangeLapse}). A loosening an earlier owner asked for is void
 *         ({OwnerEpoch}). The owner is
 *         the governance owner in force (the Timelock), whose own delay stands
 *         in front of every call here; the guardian is the Pauser Safe.
 */
contract OutflowLimitConfig is OwnerEpoch, IOutflowLimitConfig {
    // ─── Constants ───────────────────────────────────────────────────────

    /// @notice The extra wait every loosening change takes, on top of the
    ///         owner's own delay. A constant, so no later setting can shorten it.
    uint256 public constant MIN_CONFIG_DELAY = 3 days;

    // ─── Types ───────────────────────────────────────────────────────────

    /// @dev A proposed loosening. `executableAt` 0 means nothing is pending.
    struct Pending {
        uint256 a;
        uint256 b;
        uint64 executableAt;
        /// @dev The {ownerEpoch} it was asked in.
        uint64 epoch;
    }

    /// @dev A proposed loosening of one asset's rooms in its own units.
    struct PendingUnitRoom {
        UnitRoom room;
        uint64 executableAt;
        /// @dev The {ownerEpoch} it was asked in.
        uint64 epoch;
    }

    // ─── Storage ─────────────────────────────────────────────────────────

    Limits private _limits;
    mapping(LibOutflowLimitBounds.Param => Pending) private _pending;

    /// @notice How many trusted withdrawal addresses one vault may hold now.
    ///         A lowering removes none a vault already trusts (VLT-098).
    uint64 public trustedMost;

    /// @dev The rooms an ERC-20 has in its own units, and the loosening that
    ///      waits for it.
    mapping(address => UnitRoom) private _unitRooms;
    mapping(address => PendingUnitRoom) private _pendingUnitRooms;

    /// @notice The Pauser Safe: may cancel a pending loosening.
    address public guardian;

    // ─── Events ──────────────────────────────────────────────────────────

    /// @notice A loosening was proposed; anyone may apply it from `executableAt`.
    event LimitChangeProposed(uint8 indexed param, uint256 a, uint256 b, uint256 executableAt);
    /// @notice A setting changed from (`oldA`, `oldB`) to (`a`, `b`). For a
    ///         room, the first is the capacity and the second the refill time;
    ///         otherwise the second is zero. At construction the old values
    ///         are zero.
    event LimitChangeExecuted(uint8 indexed param, uint256 oldA, uint256 oldB, uint256 a, uint256 b);
    /// @notice A pending loosening was cancelled.
    event LimitChangeCancelled(uint8 indexed param, address indexed by);
    /// @notice A loosening of `asset`'s rooms in its own units was proposed (a
    ///         room of all zeros removes them); anyone may apply it from
    ///         `executableAt`.
    event UnitRoomChangeProposed(
        address indexed asset,
        uint128 vaultCap,
        uint64 vaultRefill,
        uint128 platformCap,
        uint64 platformRefill,
        uint256 executableAt
    );
    /// @notice `asset`'s rooms in its own units changed; all zeros = none.
    event UnitRoomChanged(
        address indexed asset, uint128 vaultCap, uint64 vaultRefill, uint128 platformCap, uint64 platformRefill
    );
    /// @notice A pending loosening of `asset`'s rooms was cancelled.
    event UnitRoomChangeCancelled(address indexed asset, address indexed by);
    event GuardianSet(address indexed oldGuardian, address indexed newGuardian);

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    /// @notice The change equals the live value.
    error LimitUnchanged(uint8 param);
    /// @notice A loosening of this setting is already pending.
    error LimitChangePending(uint8 param, uint256 executableAt);
    /// @notice Nothing is pending for this setting.
    error NoLimitChange(uint8 param);
    /// @notice The pending loosening cannot apply before `executableAt`.
    error LimitChangeTooEarly(uint8 param, uint256 executableAt);
    /// @notice There is no token at `asset`.
    error UnitRoomAssetInvalid(address asset);
    /// @notice The rooms equal the live ones.
    error UnitRoomUnchanged(address asset);
    /// @notice A loosening of these rooms is already pending.
    error UnitRoomChangePending(address asset, uint256 executableAt);
    /// @notice Nothing is pending for this asset.
    error NoUnitRoomChange(address asset);
    /// @notice The pending loosening cannot apply before `executableAt`.
    error UnitRoomChangeTooEarly(address asset, uint256 executableAt);
    error NotOwnerOrGuardian(address caller);
    error RenounceDisabled();

    // ─── Construction ────────────────────────────────────────────────────

    /// @param owner_    The governance owner (the Timelock on a production chain).
    /// @param guardian_ The Pauser Safe.
    /// @param initial   The first settings, each within its bounds.
    constructor(address owner_, address guardian_, Limits memory initial) Ownable(owner_) {
        if (guardian_ == address(0)) revert ZeroAddress();
        guardian = guardian_;
        emit GuardianSet(address(0), guardian_);
        LibOutflowLimitBounds.requireInside(initial);
        _limits = initial;
        trustedMost = LibOutflowLimitBounds.INITIAL_TRUSTED;
        for (uint8 i; i <= uint8(type(LibOutflowLimitBounds.Param).max); ++i) {
            (uint256 a, uint256 b) = _live(LibOutflowLimitBounds.Param(i));
            emit LimitChangeExecuted(i, 0, 0, a, b);
        }
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @inheritdoc IOutflowLimitConfig
    function limits() external view returns (Limits memory) {
        return _limits;
    }

    /// @notice The pending loosening of `param`, if any (`executableAt` 0 =
    ///         none; one that lapsed, or that an earlier owner asked for, is
    ///         none).
    function pending(LibOutflowLimitBounds.Param param) external view returns (uint256 a, uint256 b, uint256 executableAt) {
        Pending storage p = _pending[param];
        if (_waits(p.executableAt, p.epoch)) return (p.a, p.b, p.executableAt);
    }

    /// @inheritdoc IOutflowLimitConfig
    function unitRoom(address asset) external view returns (UnitRoom memory) {
        return _unitRooms[asset];
    }

    /// @notice The pending loosening of `asset`'s rooms in its own units, if
    ///         any (`executableAt` 0 = none; one that lapsed, or that an
    ///         earlier owner asked for, is none).
    function pendingUnitRoom(address asset) external view returns (UnitRoom memory room, uint256 executableAt) {
        PendingUnitRoom storage p = _pendingUnitRooms[asset];
        if (_waits(p.executableAt, p.epoch)) return (p.room, p.executableAt);
    }

    // ─── Changes ─────────────────────────────────────────────────────────

    /**
     * @notice Change `param` to `a` (and, for a room, refill time `b`; zero
     *         for every other setting). A tightening applies now and ends a
     *         pending loosening of the same setting; a loosening waits
     *         {MIN_CONFIG_DELAY} and can then be applied until it lapses.
     */
    function propose(LibOutflowLimitBounds.Param param, uint256 a, uint256 b) external onlyOwner {
        LibOutflowLimitBounds.requireValue(param, a, b);
        Limits memory next = _with(_limits, param, a, b);
        LibOutflowLimitBounds.requireInside(next);
        Pending memory old = _pending[param];
        bool counts = _counts(old.executableAt, old.epoch);
        if (_tightens(param, a, b)) {
            // A later tightening ends an older loosening of the same setting.
            if (counts) {
                delete _pending[param];
                _closeWait();
                emit LimitChangeCancelled(uint8(param), msg.sender);
            }
            _apply(param, next, a, b);
            return;
        }
        if (_waits(old.executableAt, old.epoch)) revert LimitChangePending(uint8(param), old.executableAt);
        if (counts) _closeWait();
        uint64 at = uint64(block.timestamp + MIN_CONFIG_DELAY);
        _pending[param] = Pending({a: a, b: b, executableAt: at, epoch: _openWait()});
        emit LimitChangeProposed(uint8(param), a, b, at);
    }

    /// @notice Apply the pending loosening of `param`, from its time. Anyone.
    /// @dev    Checked again against the settings as they stand now, so a
    ///         tightening of another setting since cannot be undone by it.
    function execute(LibOutflowLimitBounds.Param param) external {
        Pending memory p = _pending[param];
        if (p.executableAt == 0) revert NoLimitChange(uint8(param));
        _requireThisOwner(p.epoch);
        if (block.timestamp < p.executableAt) revert LimitChangeTooEarly(uint8(param), p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        delete _pending[param];
        _closeWait();
        Limits memory next = _with(_limits, param, p.a, p.b);
        LibOutflowLimitBounds.requireInside(next);
        _apply(param, next, p.a, p.b);
    }

    /// @notice Cancel the pending loosening of `param`. The owner or the guardian.
    function cancel(LibOutflowLimitBounds.Param param) external {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        if (!_counts(_pending[param].executableAt, _pending[param].epoch)) revert NoLimitChange(uint8(param));
        delete _pending[param];
        _closeWait();
        emit LimitChangeCancelled(uint8(param), msg.sender);
    }

    /**
     * @notice Give the ERC-20 `asset` rooms in its own units, change them, or
     *         remove them (all zeros). Giving or tightening them applies now
     *         and ends a pending loosening of the same rooms; a loosening or a
     *         removal waits {MIN_CONFIG_DELAY} and can then be applied until it
     *         lapses. They bind a waiting withdrawal until its last date only.
     */
    function proposeUnitRoom(address asset, UnitRoom calldata next) external onlyOwner {
        if (asset.code.length == 0) revert UnitRoomAssetInvalid(asset);
        LibOutflowLimitBounds.requireUnitRoom(asset, next);
        PendingUnitRoom memory old = _pendingUnitRooms[asset];
        bool counts = _counts(old.executableAt, old.epoch);
        if (_tightensUnitRoom(asset, next)) {
            if (counts) {
                delete _pendingUnitRooms[asset];
                _closeWait();
                emit UnitRoomChangeCancelled(asset, msg.sender);
            }
            _setUnitRoom(asset, next);
            return;
        }
        if (_waits(old.executableAt, old.epoch)) revert UnitRoomChangePending(asset, old.executableAt);
        if (counts) _closeWait();
        uint64 at = uint64(block.timestamp + MIN_CONFIG_DELAY);
        _pendingUnitRooms[asset] = PendingUnitRoom({room: next, executableAt: at, epoch: _openWait()});
        emit UnitRoomChangeProposed(
            asset, next.vaultCap, next.vaultRefill, next.platformCap, next.platformRefill, at
        );
    }

    /// @notice Apply the pending loosening of `asset`'s rooms, from its time.
    ///         Anyone.
    function executeUnitRoom(address asset) external {
        PendingUnitRoom memory p = _pendingUnitRooms[asset];
        if (p.executableAt == 0) revert NoUnitRoomChange(asset);
        _requireThisOwner(p.epoch);
        if (block.timestamp < p.executableAt) revert UnitRoomChangeTooEarly(asset, p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        delete _pendingUnitRooms[asset];
        _closeWait();
        _setUnitRoom(asset, p.room);
    }

    /// @notice Cancel the pending loosening of `asset`'s rooms. The owner or
    ///         the guardian.
    function cancelUnitRoom(address asset) external {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        PendingUnitRoom storage p = _pendingUnitRooms[asset];
        if (!_counts(p.executableAt, p.epoch)) revert NoUnitRoomChange(asset);
        delete _pendingUnitRooms[asset];
        _closeWait();
        emit UnitRoomChangeCancelled(asset, msg.sender);
    }

    /// @notice Set the guardian. The owner.
    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroAddress();
        emit GuardianSet(guardian, newGuardian);
        guardian = newGuardian;
    }

    /// @notice Disabled: the settings always have an owner.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // ─── Internals ───────────────────────────────────────────────────────

    function _setUnitRoom(address asset, UnitRoom memory r) private {
        _unitRooms[asset] = r;
        emit UnitRoomChanged(asset, r.vaultCap, r.vaultRefill, r.platformCap, r.platformRefill);
    }

    /// @dev Whether `next` tightens `asset`'s rooms. No room is the loosest;
    ///      one side up and another down loosens.
    function _tightensUnitRoom(address asset, UnitRoom memory next) private view returns (bool) {
        UnitRoom memory cur = _unitRooms[asset];
        if (
            cur.vaultCap == next.vaultCap && cur.vaultRefill == next.vaultRefill && cur.platformCap == next.platformCap
                && cur.platformRefill == next.platformRefill
        ) revert UnitRoomUnchanged(asset);
        if (cur.vaultCap == 0) return true;
        if (next.vaultCap == 0) return false;
        return next.vaultCap <= cur.vaultCap && next.vaultRefill >= cur.vaultRefill
            && next.platformCap <= cur.platformCap && next.platformRefill >= cur.platformRefill;
    }

    /// @dev The one write of the live settings after construction, stated
    ///      with the values it replaces.
    function _apply(LibOutflowLimitBounds.Param param, Limits memory next, uint256 a, uint256 b) private {
        (uint256 oldA, uint256 oldB) = _live(param);
        if (param == LibOutflowLimitBounds.Param.TrustedMost) trustedMost = uint64(a);
        else _limits = next;
        emit LimitChangeExecuted(uint8(param), oldA, oldB, a, b);
    }

    /// @dev The live value of `param`: a room's capacity and refill time, or
    ///      the value and zero.
    function _live(LibOutflowLimitBounds.Param param) private view returns (uint256, uint256) {
        Limits storage l = _limits;
        if (param == LibOutflowLimitBounds.Param.Threshold) return (l.threshold, 0);
        if (param == LibOutflowLimitBounds.Param.Delay) return (l.delay, 0);
        if (param == LibOutflowLimitBounds.Param.VaultRoom) return (l.vaultCap, l.vaultRefill);
        if (param == LibOutflowLimitBounds.Param.PlatformRoom) return (l.platformCap, l.platformRefill);
        if (param == LibOutflowLimitBounds.Param.NftRoom) return (l.nftCap, l.nftRefill);
        if (param == LibOutflowLimitBounds.Param.TrustedMost) return (trustedMost, 0);
        return (l.lastWait, 0);
    }

    /// @dev `cur` with `param` set to (`a`, `b`), both already inside their
    ///      bounds, so no cast here can shorten a value. The number of trusted
    ///      addresses isn't one of {Limits}, so it leaves them as they are.
    function _with(Limits memory cur, LibOutflowLimitBounds.Param param, uint256 a, uint256 b)
        private
        pure
        returns (Limits memory n)
    {
        n = cur;
        if (param == LibOutflowLimitBounds.Param.Threshold) {
            n.threshold = a;
        } else if (param == LibOutflowLimitBounds.Param.Delay) {
            n.delay = uint64(a);
        } else if (param == LibOutflowLimitBounds.Param.VaultRoom) {
            (n.vaultCap, n.vaultRefill) = (uint128(a), uint64(b));
        } else if (param == LibOutflowLimitBounds.Param.PlatformRoom) {
            (n.platformCap, n.platformRefill) = (uint128(a), uint64(b));
        } else if (param == LibOutflowLimitBounds.Param.LastWait) {
            n.lastWait = uint64(a);
        } else if (param == LibOutflowLimitBounds.Param.NftRoom) {
            (n.nftCap, n.nftRefill) = (uint64(a), uint64(b));
        }
    }

    /// @dev Whether (`a`, `b`) tightens `param` against the live value. An
    ///      unchanged value is refused; a mixed room change (one side up, one
    ///      down) loosens.
    function _tightens(LibOutflowLimitBounds.Param param, uint256 a, uint256 b) private view returns (bool) {
        (uint256 oldA, uint256 oldB) = _live(param);
        if (a == oldA && b == oldB) revert LimitUnchanged(uint8(param));
        if (param == LibOutflowLimitBounds.Param.Delay || param == LibOutflowLimitBounds.Param.LastWait) {
            return a > oldA;
        }
        return a <= oldA && b >= oldB;
    }
}
