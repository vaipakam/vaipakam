// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IProtocolRegistryReader} from "../interfaces/IProtocolRegistryReader.sol";
import {IOutflowLimitConfig} from "../interfaces/IOutflowLimitConfig.sol";
import {IPriceGuardConfig} from "../interfaces/IPriceGuardConfig.sol";
import {LibOutflowLimitBounds} from "./LibOutflowLimitBounds.sol";
import {LibChangeLapse} from "../libraries/LibChangeLapse.sol";
import {OwnerEpoch} from "./OwnerEpoch.sol";
import {RegistryKeys} from "./RegistryKeys.sol";

/**
 * @title  ProtocolRegistry
 * @author Vaipakam Developer Team
 * @notice The endpoints that the Diamond and every user vault must agree on,
 *         held outside the Diamond so that no facet can change them (#3272;
 *         `docs/DesignsAndPlans/VaultOutflowPolicyDesign.md` §3.6). Each
 *         entry is a **pointer**: one address under one `bytes32` key from
 *         {RegistryKeys}, and no other key is accepted. The treasury is not
 *         one: since #3569 it is the vault code's own immutable `TREASURY`,
 *         written nowhere else.
 *
 * @dev    Rules this contract holds by itself, whatever its owner's own
 *         configuration says:
 *         - It is not upgradeable. A different rule set is a new deploy.
 *         - The pointers passed to the constructor are the only writes that
 *           do not wait, and they exist only at construction.
 *         - A pointer change and a lowered delay are each a proposal by the
 *           owner (the Timelock) and an execution, by anyone, no sooner than
 *           the delay later. There is no instant path for either.
 *         - No pointer is written without a look at what stands there
 *           ({_probe}): at construction, at the proposal and again at the
 *           execution. Every contract needs code, a price guard must state
 *           the registry's unit of account, and the withdrawal limit settings
 *           must lie inside the coded bounds, in that same unit. A wrong
 *           address here would stop every price or every withdrawal for as
 *           long as the way back waits.
 *         - The unit of account is the first price guard's, fixed at
 *           construction. A figure stored in one unit is never read in
 *           another through a changed pointer.
 *         - A change of owner voids what the old owner proposed
 *           ({OwnerEpoch}).
 *         - The delay is never below {MIN_DELAY} (the VaultBeacon's code
 *           delay) and never above {MAX_DELAY}. Raising it applies at once,
 *           because a longer wait only tightens. Lowering it waits the
 *           current delay.
 *         - An entry whose own contract promises a longer review window has
 *           a fixed minimum of its own ({minDelayFor}), and a change to that
 *           entry waits the longer of the delay and that minimum (#3540).
 *           The price guard holds its sources and settings behind a delay of
 *           at least {PRICE_GUARD_MIN_DELAY}; a swap of the whole guard must
 *           not be the faster route to changing every price.
 *         - Every waiting time is fixed when it is proposed. A later change of
 *           the delay never moves the execution time of a change already
 *           pending, in either direction.
 *         - A change can be applied for a fixed time after its wait, then it
 *           has lapsed ({LibChangeLapse}): it reads as none, and the same
 *           change may be proposed again.
 *         - One pending change at a time per pointer key and for the delay.
 *           Proposing again while one is pending reverts; the
 *           pending one is cancelled first. So every execution time and every
 *           event names exactly one change.
 *         - The guardian (the Pauser Safe) and the owner may cancel any
 *           pending change. Cancelling only ever refuses a change.
 *         - A pointer is never cleared to zero: it is replaced, through the
 *           same delay. Consumers read it through {requirePointer}, which
 *           refuses an unset key, so no caller treats `address(0)` as a real
 *           endpoint.
 *
 *         The guardian itself is set by the owner directly, as on the
 *         VaultBeacon and the feed registry: the owner is the Timelock, whose
 *         own delay and canceller already stand in front of that call, and
 *         the handover moves every guardian to the Pauser Safe in one loop.
 */
contract ProtocolRegistry is OwnerEpoch, IProtocolRegistryReader {
    // ─── Constants ───────────────────────────────────────────────────────

    /// @notice The shortest delay the registry accepts. A constant, so no
    ///         later configuration can shorten the window in which a change
    ///         is visible before it applies.
    uint256 public constant MIN_DELAY = 3 days;

    /// @notice The longest delay the registry accepts. Bounds every stored
    ///         waiting time, and keeps a raised delay from freezing every
    ///         future change.
    uint256 public constant MAX_DELAY = 30 days;

    /// @notice The shortest wait for a change of the {RegistryKeys.PRICE_GUARD}
    ///         pointer (#3540). Equal to `PriceGuard.MIN_DELAY`, the floor the
    ///         guard puts on its own source and setting changes: replacing the
    ///         guard changes every price at once, so it waits at least as long
    ///         as changing one of the guard's sources. Held here as a constant
    ///         rather than read from the outgoing guard, so the registry never
    ///         trusts the contract being replaced for the wait of its
    ///         replacement. A test keeps the two figures equal. The
    ///         {RegistryKeys.RATE_REFERENCE} pointer waits the same (#3337
    ///         part 1): the rate reference holds its sources behind
    ///         `RateReference.MIN_DELAY`, also 7 days. The
    ///         {RegistryKeys.OUTFLOW_LIMIT} pointer waits it too: a new
    ///         settings contract changes every limit at once, so it is never
    ///         the faster way than loosening one setting in the old.
    uint256 public constant PRICE_GUARD_MIN_DELAY = 7 days;

    /// @dev The words `IOutflowLimitConfig.limits` answers with.
    uint256 private constant LIMITS_WORDS = 10;
    /// @dev The words `IOutflowLimitConfig.unitRoom` answers with.
    uint256 private constant UNIT_ROOM_WORDS = 4;

    // ─── Types ───────────────────────────────────────────────────────────

    /// @dev A proposed pointer value. `executableAt` 0 means nothing is
    ///      pending; `epoch` is the {ownerEpoch} it was asked in.
    struct PendingPointer {
        address next;
        uint64 executableAt;
        uint64 epoch;
    }

    /// @dev A proposed lowering of the delay. `executableAt` 0 means nothing is pending.
    struct PendingDelay {
        uint64 delay;
        uint64 executableAt;
        uint64 epoch;
    }

    // ─── Storage ─────────────────────────────────────────────────────────

    /// @notice The Pauser Safe: may cancel any pending change.
    address public guardian;

    /// @notice The unit of account every price and every value limit on this
    ///         network is stated in: the first price guard's.
    bytes32 public immutable NUMERAIRE_SYMBOL;

    /// @notice The wait between proposing and executing a change.
    uint256 public delay;

    mapping(bytes32 => address) private _pointers;
    mapping(bytes32 => PendingPointer) private _pendingPointers;
    PendingDelay private _pendingDelay;

    // ─── Events ──────────────────────────────────────────────────────────

    event PointerProposed(bytes32 indexed key, address indexed current, address indexed next, uint256 executableAt);
    event PointerSet(bytes32 indexed key, address indexed oldValue, address indexed newValue);
    event PointerCancelled(bytes32 indexed key, address indexed next, address indexed by);
    event DelayProposed(uint256 oldDelay, uint256 newDelay, uint256 executableAt);
    event DelaySet(uint256 oldDelay, uint256 newDelay);
    event DelayCancelled(uint256 newDelay, address indexed by);
    event GuardianSet(address indexed oldGuardian, address indexed newGuardian);

    // ─── Errors ──────────────────────────────────────────────────────────

    error ZeroAddress();
    error NotOwnerOrGuardian(address caller);
    error NoChange();
    error ChangePending();
    error NothingPending();
    error TooEarly(uint256 executableAt);
    /// @notice `key` is not one of {RegistryKeys}.
    error UnknownKey(bytes32 key);
    /// @notice No contract stands at `next`.
    error PointerHasNoCode(bytes32 key, address next);
    /// @notice `next` does not answer as the contract `key` names.
    error PointerNotThatContract(bytes32 key, address next);
    /// @notice `next` states another unit of account than the registry's.
    error PointerInAnotherUnit(bytes32 key, bytes32 unit, bytes32 expected);
    /// @notice The registry was given no price guard at construction.
    error PriceGuardMissing();
    error DelayOutOfRange(uint256 requested, uint256 min, uint256 max);
    error RenounceDisabled();
    error LengthMismatch();

    // ─── Construction ────────────────────────────────────────────────────

    /// @param owner_    The owner: the deployer's admin, then the Timelock at handover.
    /// @param guardian_ The guardian: the admin until the handover moves it to the Pauser Safe.
    /// @param delay_    The starting delay, within [{MIN_DELAY}, {MAX_DELAY}].
    /// @param keys      Pointer keys set at construction, with no wait: a fresh
    ///                  deploy has nothing in use to protect yet. This is the
    ///                  ONLY write to the registry that does not wait the
    ///                  delay, and it exists only here: once deployed, every
    ///                  pointer change goes through {proposePointer}.
    ///                  The first is the price guard, whose unit of account
    ///                  becomes the registry's.
    /// @param values    Their values, one per key.
    constructor(address owner_, address guardian_, uint256 delay_, bytes32[] memory keys, address[] memory values)
        Ownable(owner_)
    {
        if (guardian_ == address(0)) revert ZeroAddress();
        _checkDelay(delay_);
        if (keys.length != values.length) revert LengthMismatch();
        if (keys.length == 0 || keys[0] != RegistryKeys.PRICE_GUARD) revert PriceGuardMissing();
        guardian = guardian_;
        emit GuardianSet(address(0), guardian_);
        delay = delay_;
        emit DelaySet(0, delay_);
        bytes32 unit = _unitOf(values[0]);
        NUMERAIRE_SYMBOL = unit;
        for (uint256 i; i < keys.length; ++i) {
            if (_pointers[keys[i]] != address(0)) revert NoChange();
            _probe(keys[i], values[i], unit);
            _pointers[keys[i]] = values[i];
            emit PointerSet(keys[i], address(0), values[i]);
        }
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice The value of pointer `key`, or `address(0)` when it was never set.
    function pointer(bytes32 key) external view returns (address) {
        return _pointers[key];
    }

    /// @notice The value of pointer `key`. Reverts {PointerUnset} when it was
    ///         never set, so a consumer fails closed instead of reading zero.
    function requirePointer(bytes32 key) external view returns (address value) {
        value = _pointers[key];
        if (value == address(0)) revert PointerUnset(key);
    }

    /// @notice The pending change of pointer `key` (`executableAt` 0 = none;
    ///         one that lapsed, or that an earlier owner asked for, is none).
    function pendingPointer(bytes32 key) external view returns (address next, uint256 executableAt) {
        PendingPointer storage p = _pendingPointers[key];
        if (_waits(p.executableAt, p.epoch)) return (p.next, p.executableAt);
    }

    /// @notice The pending lowering of the delay (`executableAt` 0 = none;
    ///         one that lapsed, or that an earlier owner asked for, is none).
    function pendingDelay() external view returns (uint256 newDelay, uint256 executableAt) {
        PendingDelay storage p = _pendingDelay;
        if (_waits(p.executableAt, p.epoch)) return (p.delay, p.executableAt);
    }

    /// @notice The fixed minimum wait for a change of entry `key`:
    ///         {PRICE_GUARD_MIN_DELAY} for the price guard, the rate reference
    ///         and the withdrawal limit settings, {MIN_DELAY} for any later
    ///         entry. A change of `key` waits the longer of this
    ///         and the current {delay} ({waitFor}).
    function minDelayFor(bytes32 key) public pure returns (uint256) {
        if (
            key == RegistryKeys.PRICE_GUARD || key == RegistryKeys.RATE_REFERENCE || key == RegistryKeys.OUTFLOW_LIMIT
        ) return PRICE_GUARD_MIN_DELAY;
        return MIN_DELAY;
    }

    /// @notice How long a change of entry `key` proposed now would wait: the
    ///         longer of the current {delay} and {minDelayFor}(`key`).
    function waitFor(bytes32 key) public view returns (uint256) {
        uint256 floor = minDelayFor(key);
        return delay > floor ? delay : floor;
    }

    // ─── Pointers ────────────────────────────────────────────────────────

    /// @notice Propose setting pointer `key` to `next`, a contract. The owner only. It may
    ///         execute no sooner than {waitFor}(`key`) from now: the current
    ///         delay, or the key's own minimum when that is longer.
    function proposePointer(bytes32 key, address next) external onlyOwner {
        PendingPointer memory p = _pendingPointers[key];
        if (_waits(p.executableAt, p.epoch)) revert ChangePending();
        address current = _pointers[key];
        if (next == current) revert NoChange();
        _probe(key, next, NUMERAIRE_SYMBOL);
        if (_counts(p.executableAt, p.epoch)) _closeWait();
        uint64 at = _at(waitFor(key));
        _pendingPointers[key] = PendingPointer({next: next, executableAt: at, epoch: _openWait()});
        emit PointerProposed(key, current, next, at);
    }

    /// @notice Apply the pending change of pointer `key` once its time has
    ///         come, if the contract there still passes. Anyone.
    function executePointer(bytes32 key) external {
        PendingPointer memory p = _pendingPointers[key];
        if (p.executableAt == 0) revert NothingPending();
        _requireThisOwner(p.epoch);
        if (block.timestamp < p.executableAt) revert TooEarly(p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        _probe(key, p.next, NUMERAIRE_SYMBOL);
        delete _pendingPointers[key];
        _closeWait();
        address old = _pointers[key];
        _pointers[key] = p.next;
        emit PointerSet(key, old, p.next);
    }

    /// @notice Cancel the pending change of pointer `key`. The owner or the guardian.
    function cancelPointer(bytes32 key) external onlyOwnerOrGuardian {
        PendingPointer memory p = _pendingPointers[key];
        if (!_counts(p.executableAt, p.epoch)) revert NothingPending();
        delete _pendingPointers[key];
        _closeWait();
        emit PointerCancelled(key, p.next, msg.sender);
    }

    // ─── The delay ───────────────────────────────────────────────────────

    /// @notice Change the delay. The owner only. A raise applies at once and
    ///         also withdraws a pending lowering, so an older lowering can
    ///         never undo a later raise. A lowering waits the current delay
    ///         and is then applied by {executeDelay}. Neither moves the
    ///         execution time of any change already pending.
    function proposeDelay(uint256 newDelay) external onlyOwner {
        _checkDelay(newDelay);
        uint256 old = delay;
        if (newDelay == old) revert NoChange();
        PendingDelay memory p = _pendingDelay;
        bool counts = _counts(p.executableAt, p.epoch);
        if (newDelay > old) {
            if (counts) {
                emit DelayCancelled(p.delay, msg.sender);
                delete _pendingDelay;
                _closeWait();
            }
            delay = newDelay;
            emit DelaySet(old, newDelay);
            return;
        }
        if (_waits(p.executableAt, p.epoch)) revert ChangePending();
        if (counts) _closeWait();
        uint64 at = _at(old);
        _pendingDelay = PendingDelay({delay: SafeCast.toUint64(newDelay), executableAt: at, epoch: _openWait()});
        emit DelayProposed(old, newDelay, at);
    }

    /// @notice Apply the pending lowering of the delay once its time has come. Anyone.
    function executeDelay() external {
        PendingDelay memory p = _pendingDelay;
        if (p.executableAt == 0) revert NothingPending();
        _requireThisOwner(p.epoch);
        if (block.timestamp < p.executableAt) revert TooEarly(p.executableAt);
        LibChangeLapse.requireOpen(p.executableAt);
        delete _pendingDelay;
        _closeWait();
        uint256 old = delay;
        delay = p.delay;
        emit DelaySet(old, p.delay);
    }

    /// @notice Cancel the pending lowering of the delay. The owner or the guardian.
    function cancelDelay() external onlyOwnerOrGuardian {
        PendingDelay memory p = _pendingDelay;
        if (!_counts(p.executableAt, p.epoch)) revert NothingPending();
        delete _pendingDelay;
        _closeWait();
        emit DelayCancelled(p.delay, msg.sender);
    }

    // ─── Roles ───────────────────────────────────────────────────────────

    /// @notice Set the guardian. The owner only.
    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroAddress();
        emit GuardianSet(guardian, newGuardian);
        guardian = newGuardian;
    }

    /// @notice Ownership can never be renounced: an ownerless registry could
    ///         never replace a broken endpoint again. Ownership moves only by
    ///         the two-step transfer.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // ─── Internals ───────────────────────────────────────────────────────

    modifier onlyOwnerOrGuardian() {
        if (msg.sender != owner() && msg.sender != guardian) revert NotOwnerOrGuardian(msg.sender);
        _;
    }

    /// @dev THE look at a pointer's new value, the same at construction, at
    ///      the proposal and at the execution. It proves that a contract of
    ///      the right kind and unit stands there now, not that it is honest:
    ///      that is what the wait is for.
    function _probe(bytes32 key, address next, bytes32 unit) private view {
        if (next == address(0)) revert ZeroAddress();
        if (!RegistryKeys.known(key)) revert UnknownKey(key);
        if (next.code.length == 0) revert PointerHasNoCode(key, next);
        if (key == RegistryKeys.PRICE_GUARD) {
            bytes32 u = _unitOf(next);
            if (u != unit) revert PointerInAnotherUnit(key, u, unit);
        } else if (key == RegistryKeys.OUTFLOW_LIMIT) {
            IOutflowLimitConfig.Limits memory l = abi.decode(
                _answer(key, next, abi.encodeCall(IOutflowLimitConfig.limits, ()), LIMITS_WORDS),
                (IOutflowLimitConfig.Limits)
            );
            LibOutflowLimitBounds.requireInside(l);
            uint256 most = abi.decode(_answer(key, next, abi.encodeCall(IOutflowLimitConfig.trustedMost, ()), 1), (uint256));
            LibOutflowLimitBounds.requireValue(LibOutflowLimitBounds.Param.TrustedMost, most, 0);
            // Which assets have rooms of their own can't be listed here; that
            // the question is answered can be asked.
            _answer(key, next, abi.encodeCall(IOutflowLimitConfig.unitRoom, (next)), UNIT_ROOM_WORDS);
            if (l.numeraire != unit) revert PointerInAnotherUnit(key, l.numeraire, unit);
        }
    }

    /// @dev The answer of the contract proposed for `key` to `question`, which
    ///      must be `words` words long.
    function _answer(bytes32 key, address next, bytes memory question, uint256 words)
        private
        view
        returns (bytes memory ret)
    {
        bool ok;
        (ok, ret) = next.staticcall(question);
        if (!ok || ret.length != words * 32) revert PointerNotThatContract(key, next);
    }

    /// @dev The unit of account the price guard at `guard` states.
    function _unitOf(address guard) private view returns (bytes32 unit) {
        if (guard == address(0)) revert ZeroAddress();
        if (guard.code.length == 0) revert PointerHasNoCode(RegistryKeys.PRICE_GUARD, guard);
        unit = abi.decode(
            _answer(RegistryKeys.PRICE_GUARD, guard, abi.encodeCall(IPriceGuardConfig.NUMERAIRE_SYMBOL, ()), 1), (bytes32)
        );
        if (unit == bytes32(0)) revert PointerNotThatContract(RegistryKeys.PRICE_GUARD, guard);
    }

    /// @dev THE delay bound, applied by the constructor and every change.
    function _checkDelay(uint256 d) private pure {
        if (d < MIN_DELAY || d > MAX_DELAY) revert DelayOutOfRange(d, MIN_DELAY, MAX_DELAY);
    }

    /// @dev The one place a waiting time becomes a stored timestamp: computed
    ///      at full width and narrowed with a checked cast, never truncated.
    function _at(uint256 wait) private view returns (uint64) {
        return SafeCast.toUint64(block.timestamp + wait);
    }
}
