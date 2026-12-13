// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";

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
 *         It holds six settings: the threshold above which a vault's
 *         withdrawals to a wallet in the trailing 24 hours wait, the length
 *         of that wait, the room one vault has per asset, the room all vaults
 *         together have per asset (both in the unit of account), how many
 *         NFTs one vault may send to a wallet (every room refilling over a
 *         stated time), and the unit of account the values are stated in. The limit can never be switched off: every value has a coded
 *         floor and ceiling, and zero is refused.
 *
 *         A change that TIGHTENS (a lower threshold, a longer wait, a smaller
 *         or slower room) applies when the owner sends it. A change that
 *         LOOSENS waits {MIN_CONFIG_DELAY} more, during which the owner or the
 *         guardian may cancel it, and then anyone may apply it. The owner is
 *         the governance owner in force (the Timelock), whose own delay stands
 *         in front of every call here; the guardian is the Pauser Safe.
 */
contract OutflowLimitConfig is Ownable2Step, IOutflowLimitConfig {
    // ─── Constants ───────────────────────────────────────────────────────

    /// @notice The extra wait every loosening change takes, on top of the
    ///         owner's own delay. A constant, so no later setting can shorten it.
    uint256 public constant MIN_CONFIG_DELAY = 3 days;

    /// @notice Threshold bounds, unit of account 1e18 (design §9).
    uint256 public constant MIN_THRESHOLD = 100e18;
    uint256 public constant MAX_THRESHOLD = 50_000e18;
    /// @notice Wait bounds.
    uint64 public constant MIN_DELAY = 12 hours;
    uint64 public constant MAX_DELAY = 72 hours;
    /// @notice One vault's room per asset: never below the highest threshold,
    ///         so a withdrawal the threshold lets pass is never short of room.
    uint128 public constant MIN_VAULT_CAP = 50_000e18;
    uint128 public constant MAX_VAULT_CAP = 10_000_000e18;
    /// @notice The platform room per asset.
    uint128 public constant MIN_PLATFORM_CAP = 500_000e18;
    uint128 public constant MAX_PLATFORM_CAP = 1_000_000_000e18;
    /// @notice The platform room is never below two vault rooms, so one
    ///         vault can never use the whole line (design ruling 2026-12-02,
    ///         in place of the design's earlier ten, to fit the owner's
    ///         numbers: $250k per vault, $500k for all vaults at the mainnet
    ///         launch).
    uint256 public constant PLATFORM_TO_VAULT_MIN_RATIO = 2;
    /// @notice NFT count bounds per vault (design §9).
    uint64 public constant MIN_NFT_CAP = 5;
    uint64 public constant MAX_NFT_CAP = 500;
    /// @notice A room refills from empty no faster than an hour and no slower
    ///         than a week.
    uint64 public constant MIN_REFILL = 1 hours;
    uint64 public constant MAX_REFILL = 7 days;

    // ─── Types ───────────────────────────────────────────────────────────

    /// @notice The six settings. A room's change carries its capacity and
    ///         its refill time together.
    enum Param {
        Threshold,
        Delay,
        VaultRoom,
        PlatformRoom,
        Numeraire,
        NftRoom
    }

    /// @dev A proposed loosening. `executableAt` 0 means nothing is pending.
    struct Pending {
        uint256 a;
        uint256 b;
        uint64 executableAt;
    }

    // ─── Storage ─────────────────────────────────────────────────────────

    Limits private _limits;
    mapping(Param => Pending) private _pending;

    /// @notice The Pauser Safe: may cancel a pending loosening.
    address public guardian;

    // ─── Events ──────────────────────────────────────────────────────────

    /// @notice A loosening was proposed; anyone may apply it from `executableAt`.
    event LimitChangeProposed(uint8 indexed param, uint256 a, uint256 b, uint256 executableAt);
    /// @notice A setting changed. For a room, `a` is the capacity and `b` the
    ///         refill time; otherwise `b` is zero.
    event LimitChangeExecuted(uint8 indexed param, uint256 a, uint256 b);
    /// @notice A pending loosening was cancelled.
    event LimitChangeCancelled(uint8 indexed param, address indexed by);
    event GuardianSet(address indexed oldGuardian, address indexed newGuardian);

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    /// @notice A value outside its coded floor and ceiling.
    error LimitOutOfBounds(uint8 param, uint256 value, uint256 min, uint256 max);
    /// @notice The platform room would be below two vault rooms.
    error PlatformRoomBelowVaultRooms(uint256 platformCap, uint256 vaultCap);
    /// @notice The change equals the live value.
    error LimitUnchanged(uint8 param);
    /// @notice A loosening of this setting is already pending.
    error LimitChangePending(uint8 param, uint256 executableAt);
    /// @notice Nothing is pending for this setting.
    error NoLimitChange(uint8 param);
    /// @notice The pending loosening cannot apply before `executableAt`.
    error LimitChangeTooEarly(uint8 param, uint256 executableAt);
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
        _check(Param.Threshold, initial.threshold, 0, initial);
        _check(Param.Delay, initial.delay, 0, initial);
        _check(Param.VaultRoom, initial.vaultCap, initial.vaultRefill, initial);
        _check(Param.PlatformRoom, initial.platformCap, initial.platformRefill, initial);
        _check(Param.Numeraire, uint256(initial.numeraire), 0, initial);
        _check(Param.NftRoom, initial.nftCap, initial.nftRefill, initial);
        _limits = initial;
        emit LimitChangeExecuted(uint8(Param.Threshold), initial.threshold, 0);
        emit LimitChangeExecuted(uint8(Param.Delay), initial.delay, 0);
        emit LimitChangeExecuted(uint8(Param.VaultRoom), initial.vaultCap, initial.vaultRefill);
        emit LimitChangeExecuted(uint8(Param.PlatformRoom), initial.platformCap, initial.platformRefill);
        emit LimitChangeExecuted(uint8(Param.Numeraire), uint256(initial.numeraire), 0);
        emit LimitChangeExecuted(uint8(Param.NftRoom), initial.nftCap, initial.nftRefill);
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @inheritdoc IOutflowLimitConfig
    function limits() external view returns (Limits memory) {
        return _limits;
    }

    /// @notice The pending loosening of `param`, if any (`executableAt` 0 = none).
    function pending(Param param) external view returns (uint256 a, uint256 b, uint256 executableAt) {
        Pending storage p = _pending[param];
        return (p.a, p.b, p.executableAt);
    }

    // ─── Changes ─────────────────────────────────────────────────────────

    /**
     * @notice Change `param` to `a` (and, for a room, refill time `b`; for
     *         the unit of account, `a` is its `bytes32` symbol). A tightening
     *         applies now; a loosening waits {MIN_CONFIG_DELAY}. A change of
     *         the unit of account always counts as a loosening.
     */
    function propose(Param param, uint256 a, uint256 b) external onlyOwner {
        Limits memory next = _with(_limits, param, a, b);
        _check(param, a, b, next);
        if (_tightens(param, a, b)) {
            _limits = next;
            emit LimitChangeExecuted(uint8(param), a, b);
            return;
        }
        Pending storage p = _pending[param];
        if (p.executableAt != 0) revert LimitChangePending(uint8(param), p.executableAt);
        uint64 at = uint64(block.timestamp + MIN_CONFIG_DELAY);
        _pending[param] = Pending({a: a, b: b, executableAt: at});
        emit LimitChangeProposed(uint8(param), a, b, at);
    }

    /// @notice Apply the pending loosening of `param`, from its time. Anyone.
    /// @dev    Checked again against the settings as they stand now, so a
    ///         tightening of another setting since cannot be undone by it.
    function execute(Param param) external {
        Pending memory p = _pending[param];
        if (p.executableAt == 0) revert NoLimitChange(uint8(param));
        if (block.timestamp < p.executableAt) revert LimitChangeTooEarly(uint8(param), p.executableAt);
        delete _pending[param];
        Limits memory next = _with(_limits, param, p.a, p.b);
        _check(param, p.a, p.b, next);
        _limits = next;
        emit LimitChangeExecuted(uint8(param), p.a, p.b);
    }

    /// @notice Cancel the pending loosening of `param`. The owner or the guardian.
    function cancel(Param param) external {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        if (_pending[param].executableAt == 0) revert NoLimitChange(uint8(param));
        delete _pending[param];
        emit LimitChangeCancelled(uint8(param), msg.sender);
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

    /// @dev `cur` with `param` set to (`a`, `b`).
    function _with(Limits memory cur, Param param, uint256 a, uint256 b) private pure returns (Limits memory n) {
        n = cur;
        if (param == Param.Threshold) {
            n.threshold = a;
        } else if (param == Param.Delay) {
            n.delay = uint64(a > type(uint64).max ? type(uint64).max : a);
        } else if (param == Param.VaultRoom) {
            n.vaultCap = uint128(a > type(uint128).max ? type(uint128).max : a);
            n.vaultRefill = uint64(b > type(uint64).max ? type(uint64).max : b);
        } else if (param == Param.PlatformRoom) {
            n.platformCap = uint128(a > type(uint128).max ? type(uint128).max : a);
            n.platformRefill = uint64(b > type(uint64).max ? type(uint64).max : b);
        } else if (param == Param.NftRoom) {
            n.nftCap = uint64(a > type(uint64).max ? type(uint64).max : a);
            n.nftRefill = uint64(b > type(uint64).max ? type(uint64).max : b);
        } else {
            n.numeraire = bytes32(a);
        }
    }

    /// @dev Refuse a value outside its bounds, and settings `n` whose platform
    ///      room is below two vault rooms.
    function _check(Param param, uint256 a, uint256 b, Limits memory n) private pure {
        if (param == Param.Threshold) {
            _bound(param, a, MIN_THRESHOLD, MAX_THRESHOLD);
        } else if (param == Param.Delay) {
            _bound(param, a, MIN_DELAY, MAX_DELAY);
        } else if (param == Param.VaultRoom) {
            _bound(param, a, MIN_VAULT_CAP, MAX_VAULT_CAP);
            _bound(param, b, MIN_REFILL, MAX_REFILL);
        } else if (param == Param.PlatformRoom) {
            _bound(param, a, MIN_PLATFORM_CAP, MAX_PLATFORM_CAP);
            _bound(param, b, MIN_REFILL, MAX_REFILL);
        } else if (param == Param.NftRoom) {
            _bound(param, a, MIN_NFT_CAP, MAX_NFT_CAP);
            _bound(param, b, MIN_REFILL, MAX_REFILL);
        } else if (a == 0) {
            revert LimitOutOfBounds(uint8(param), a, 1, type(uint256).max);
        }
        if (
            n.platformCap != 0 && n.vaultCap != 0
                && uint256(n.platformCap) < uint256(n.vaultCap) * PLATFORM_TO_VAULT_MIN_RATIO
        ) revert PlatformRoomBelowVaultRooms(n.platformCap, n.vaultCap);
    }

    function _bound(Param param, uint256 v, uint256 min, uint256 max) private pure {
        if (v < min || v > max) revert LimitOutOfBounds(uint8(param), v, min, max);
    }

    /// @dev Whether (`a`, `b`) tightens `param` against the live value. An
    ///      unchanged value is refused; a mixed room change (one side up, one
    ///      down) loosens.
    function _tightens(Param param, uint256 a, uint256 b) private view returns (bool) {
        Limits storage l = _limits;
        if (param == Param.Threshold) {
            if (a == l.threshold) revert LimitUnchanged(uint8(param));
            return a < l.threshold;
        }
        if (param == Param.Delay) {
            if (a == l.delay) revert LimitUnchanged(uint8(param));
            return a > l.delay;
        }
        if (param == Param.VaultRoom || param == Param.PlatformRoom || param == Param.NftRoom) {
            (uint256 cap, uint256 refill) = param == Param.VaultRoom
                ? (uint256(l.vaultCap), uint256(l.vaultRefill))
                : param == Param.PlatformRoom
                    ? (uint256(l.platformCap), uint256(l.platformRefill))
                    : (uint256(l.nftCap), uint256(l.nftRefill));
            if (a == cap && b == refill) revert LimitUnchanged(uint8(param));
            return a <= cap && b >= refill;
        }
        if (bytes32(a) == l.numeraire) revert LimitUnchanged(uint8(param));
        return false;
    }
}
