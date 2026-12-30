// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {RateLimiter} from "@chainlink/contracts-ccip/contracts/libraries/RateLimiter.sol";
import {GuardianRole} from "./GuardianRole.sol";
import {LibClosing} from "./LibClosing.sol";
import {VpfiPoolRateBounds} from "./VpfiPoolRateBounds.sol";

/**
 * @title ITokenPoolRateLimit — the slice of a CCIP `TokenPool` this
 *        governor drives
 * @dev Minimal interface so the governor needs no CCIP pool concrete
 *      type. `setChainRateLimiterConfig` is callable by the pool's
 *      `rateLimitAdmin` (this governor) or its `owner`.
 */
interface ITokenPoolRateLimit {
    function setChainRateLimiterConfig(
        uint64 remoteChainSelector,
        RateLimiter.Config memory outboundConfig,
        RateLimiter.Config memory inboundConfig
    ) external;

    function getRateLimitAdmin() external view returns (address);

    function isSupportedChain(uint64 remoteChainSelector) external view returns (bool);
}

/**
 * @title VpfiPoolRateGovernor — the bounds-checked rate-limit admin for
 *        Vaipakam's CCIP token pools (T-068 Phase 2)
 *
 * Chainlink CCIP's stock `TokenPool` carries a per-lane token-bucket rate
 * limiter — a hard value/time cap that bounds the blast radius of a
 * worst-case verification failure. The pool exposes a dedicated
 * `rateLimitAdmin` role (separate from the pool owner) authorised to set
 * those limits.
 *
 * Vaipakam does NOT subclass the audited CCIP pool. Instead this contract
 * is registered as the pool's `rateLimitAdmin`, and it is the Vaipakam-side
 * modular seam for rate-limit control: it wraps the pool's setter behind
 * Vaipakam's standard **ET-008 range-bounded config** discipline —
 * compile-time `MIN_/MAX_` constants — so a governance action can revise a
 * lane's limit only *within* a safe band, never to an arbitrary value.
 *
 * Two deliberate stances:
 *  - **A lane's rate limit can never be disabled through this governor.**
 *    `setLaneRateLimits` rejects `isEnabled == false` — the per-lane cap
 *    is a security backstop and the routine governance path must not be
 *    able to remove it. (If a lane ever genuinely needs no limit, that is
 *    a pool-`owner` break-glass action, outside this governor.)
 *  - The governor is the *routine* path; the pool `owner` (the governance
 *    timelock) retains CCIP's built-in un-bounded authority as break-glass.
 *    This mirrors how a timelock can ultimately do anything — the governor
 *    makes the everyday change bounded and auditable.
 *
 * **Closing one token lane.** VPFI moves between networks through this lane
 * with or without the messenger, and anyone can send it, so an attacked
 * network is shut off only when this lane is closed too. The guardian or the
 * owner closes it at once ({closeLane}): the limit stays on, at zero both
 * ways, so nothing moves. Only the owner opens it again ({openLane}), with
 * new limits, naming the closing it ends. While closed, {setLaneRateLimits}
 * is refused, so a limit change queued earlier can't open it. A closed lane
 * its pool no longer has moves nothing and takes no limits, so it can't be
 * opened: the owner takes it off the list instead ({dropLane}).
 *
 * Starting values the bounds bracket (design §10 #2): capacity 50,000
 * VPFI, refill ≈ 5.8 VPFI/s.
 *
 * @dev `owner` is the admin multi-sig initially, the governance timelock
 *      later — the standard protocol phasing. UUPS-upgradeable per the
 *      project convention for non-Diamond contracts; if the bounds need
 *      to move, that is a deliberate, reviewable implementation upgrade.
 */
contract VpfiPoolRateGovernor is
    Initializable,
    GuardianRole,
    UUPSUpgradeable
{
    using EnumerableSet for EnumerableSet.UintSet;
    using LibClosing for LibClosing.Closing;

    // ─── ET-008 bounds (compile-time) ───────────────────────────────────────

    // The values live in `VpfiPoolRateBounds`, which the launch readiness
    // check reads too, so the two can never disagree.

    /// @notice Minimum token-bucket capacity (max burst) — 10,000 VPFI.
    uint128 public constant MIN_RATE_LIMIT_CAPACITY = VpfiPoolRateBounds.MIN_CAPACITY;
    /// @notice Maximum token-bucket capacity — 10,000,000 VPFI, far under
    ///         the 230M global VPFI cap.
    uint128 public constant MAX_RATE_LIMIT_CAPACITY = VpfiPoolRateBounds.MAX_CAPACITY;
    /// @notice Minimum refill rate — 1 VPFI/s.
    uint128 public constant MIN_RATE_LIMIT_RATE = VpfiPoolRateBounds.MIN_RATE;
    /// @notice Maximum refill rate — 5,000 VPFI/s.
    uint128 public constant MAX_RATE_LIMIT_RATE = VpfiPoolRateBounds.MAX_RATE;

    // ─── Storage ────────────────────────────────────────────────────────────

    /// @notice The CCIP `TokenPool` this governor administers. This
    ///         governor must be registered as that pool's `rateLimitAdmin`
    ///         (a pool-`owner` action, performed at deploy/wiring time).
    address public pool;

    /// @dev Remote chain selector → whether its token lane is closed, and how
    ///      often it has been.
    mapping(uint64 => LibClosing.Closing) private _laneClosing;

    /// @dev The selectors closed now, so {setPool} can close them on the new
    ///      pool too.
    EnumerableSet.UintSet private _closedLanes;

    /// @dev Reserved storage for upgrade-safe appends (4 slots used above).
    // forge-lint: disable-next-line(mixed-case-variable)
    uint256[46] private __gap;

    // ─── Events ─────────────────────────────────────────────────────────────

    /// @custom:event-category informational/config
    event PoolSet(address indexed previousPool, address indexed newPool);

    /// @notice A lane's inbound + outbound rate limits were (re)configured.
    /// @custom:event-category state-change/crosschain-config
    event LaneRateLimitsSet(
        uint64 indexed remoteChainSelector,
        uint128 outboundCapacity,
        uint128 outboundRate,
        uint128 inboundCapacity,
        uint128 inboundRate
    );

    /// @notice One token lane was closed, both ways. `count` is the closing an
    ///         opening must name; emitted again for a lane that was closed
    ///         already.
    /// @custom:event-category informational/admin
    event TokenLaneClosedOff(uint64 indexed remoteChainSelector, uint64 indexed count, address indexed by);

    /// @notice The closing `count` of a token lane was ended. Its new limits
    ///         are in the {LaneRateLimitsSet} of the same transaction.
    /// @custom:event-category informational/admin
    event TokenLaneOpened(uint64 indexed remoteChainSelector, uint64 indexed count);

    /// @notice The closing `count` of a token lane was taken off the list,
    ///         because the pool no longer has that lane.
    /// @custom:event-category informational/admin
    event TokenLaneDropped(uint64 indexed remoteChainSelector, uint64 indexed count);

    // ─── Errors ─────────────────────────────────────────────────────────────

    /// @notice A zero address was supplied where a contract is required.
    error ZeroAddress();
    /// @notice A config had `isEnabled == false` — the governor will not
    ///         disable a lane's rate limit.
    error RateLimitDisableForbidden();
    /// @notice `capacity` fell outside [MIN, MAX].
    error CapacityOutOfBounds(uint128 capacity);
    /// @notice `rate` fell outside [MIN, MAX].
    error RateOutOfBounds(uint128 rate);

    /// @notice The token lane is closed; `count` is its last closing. Its
    ///         limits are set by {openLane}.
    error TokenLaneClosed(uint64 remoteChainSelector, uint64 count);

    /// @notice The pool still has this token lane, so its closing ends only
    ///         through {openLane}.
    error TokenLaneInPool(uint64 remoteChainSelector);

    // ─── Construction ───────────────────────────────────────────────────────

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initialize the proxy.
    /// @param owner_ Owner (the admin multi-sig initially, the governance
    ///        timelock later).
    /// @param pool_  The CCIP `TokenPool` this governor will administer.
    function initialize(address owner_, address pool_) external initializer {
        if (owner_ == address(0) || pool_ == address(0)) revert ZeroAddress();
        __Ownable_init(owner_);
        __Ownable2Step_init();
        pool = pool_;
        emit PoolSet(address(0), pool_);
    }

    // ─── Rate-limit administration ──────────────────────────────────────────

    /// @notice Set a lane's inbound and outbound token-bucket rate limits,
    ///         bounds-checked against the ET-008 constants.
    /// @dev Owner-only. The governor must be the pool's `rateLimitAdmin`
    ///      for the underlying call to succeed. Both configs must be
    ///      enabled and in-bounds; CCIP's own `_validateTokenBucketConfig`
    ///      additionally enforces `rate <= capacity` at the pool.
    ///
    ///      #1568 C2 (Codex #1618 r5/r6) — the repatriation lane-capacity
    ///      bounds read the pool's limiter state LIVE (authorize reads
    ///      the canonical inbound bucket, execute the mirror outbound
    ///      one), so a capacity change here binds new repatriation
    ///      activity the moment it lands — no ceiling to re-arm anywhere.
    ///      When LOWERING a capacity, mind work already in flight: an
    ///      in-flight token message above a new INBOUND capacity fails
    ///      delivery permanently (for an executed repatriation return
    ///      that also strands the Base draw — the mirror marker is
    ///      irreversible, so no cancellation ACK can ever release it);
    ///      see `docs/ops/CcipCutoverRunbook.md` "Changing lane rate
    ///      limits after deployment" for the drain-first order.
    /// @param remoteChainSelector CCIP selector of the lane's remote chain.
    /// @param outboundConfig      Outbound (this-chain → remote) limiter.
    /// @param inboundConfig       Inbound (remote → this-chain) limiter.
    function setLaneRateLimits(
        uint64 remoteChainSelector,
        RateLimiter.Config calldata outboundConfig,
        RateLimiter.Config calldata inboundConfig
    ) external onlyOwner {
        LibClosing.Closing storage lane = _laneClosing[remoteChainSelector];
        if (lane.closed) revert TokenLaneClosed(remoteChainSelector, lane.count);
        _setLimits(remoteChainSelector, outboundConfig, inboundConfig);
    }

    /// @notice Close one token lane, both ways, at once. Guardian or owner.
    ///         Closing it again is one more closing, and writes the zero
    ///         limit again.
    /// @dev The limit stays on at capacity 0 and rate 0, which the pool's
    ///      limiter reads as "no amount fits". A token on its way fails at
    ///      this end and can be run again once open. Reverts for a lane the
    ///      pool doesn't have.
    function closeLane(uint64 remoteChainSelector) external onlyGuardianOrOwner {
        uint64 count = _laneClosing[remoteChainSelector].close();
        // slither-disable-next-line unused-return
        _closedLanes.add(remoteChainSelector);
        emit TokenLaneClosedOff(remoteChainSelector, count, msg.sender);
        _shut(pool, remoteChainSelector);
    }

    /// @notice Open a closed token lane with new limits, if `expectedCount`
    ///         is still its last closing. Owner only; the limits have the
    ///         same bounds as in {setLaneRateLimits}.
    function openLane(
        uint64 remoteChainSelector,
        uint64 expectedCount,
        RateLimiter.Config calldata outboundConfig,
        RateLimiter.Config calldata inboundConfig
    ) external onlyOwner {
        _laneClosing[remoteChainSelector].open(expectedCount);
        // slither-disable-next-line unused-return
        _closedLanes.remove(remoteChainSelector);
        emit TokenLaneOpened(remoteChainSelector, expectedCount);
        _setLimits(remoteChainSelector, outboundConfig, inboundConfig);
    }

    /// @notice Take a closed token lane the pool no longer has off the list,
    ///         if `expectedCount` is still its last closing. Owner only.
    /// @dev Refused while the pool has the lane. Whoever adds the lane to the
    ///      pool again sets its limits there, as for a new network. The count
    ///      stays, so an opening approved for an old closing never ends a
    ///      later one.
    function dropLane(uint64 remoteChainSelector, uint64 expectedCount) external onlyOwner {
        if (ITokenPoolRateLimit(pool).isSupportedChain(remoteChainSelector)) revert TokenLaneInPool(remoteChainSelector);
        _laneClosing[remoteChainSelector].open(expectedCount);
        // slither-disable-next-line unused-return
        _closedLanes.remove(remoteChainSelector);
        emit TokenLaneDropped(remoteChainSelector, expectedCount);
    }

    /// @notice Whether a token lane is closed, and how often it has been
    ///         closed (the number an opening must name).
    function laneClosing(uint64 remoteChainSelector) external view returns (bool closed, uint64 count) {
        LibClosing.Closing storage c = _laneClosing[remoteChainSelector];
        return (c.closed, c.count);
    }

    /// @dev The pool's zero limit, still on, both ways.
    function _shut(address pool_, uint64 remoteChainSelector) private {
        RateLimiter.Config memory none = RateLimiter.Config({isEnabled: true, capacity: 0, rate: 0});
        ITokenPoolRateLimit(pool_).setChainRateLimiterConfig(remoteChainSelector, none, none);
    }

    /// @dev Check both limits against the bounds and hand them to the pool.
    function _setLimits(
        uint64 remoteChainSelector,
        RateLimiter.Config calldata outboundConfig,
        RateLimiter.Config calldata inboundConfig
    ) private {
        _validateConfig(outboundConfig);
        _validateConfig(inboundConfig);

        ITokenPoolRateLimit(pool).setChainRateLimiterConfig(
            remoteChainSelector, outboundConfig, inboundConfig
        );

        emit LaneRateLimitsSet(
            remoteChainSelector,
            outboundConfig.capacity,
            outboundConfig.rate,
            inboundConfig.capacity,
            inboundConfig.rate
        );
    }

    /// @notice Point the governor at a different CCIP pool — for the CCT
    ///         pool-upgrade path (a new pool deployed + swapped in the
    ///         `TokenAdminRegistry`). Owner-only.
    /// @dev A lane that is closed stays closed on the new pool: its zero
    ///      limit is written there in the same call, for which the new pool
    ///      needs this governor as its rate-limit admin first. A closed lane
    ///      the new pool doesn't have moves nothing there, and stays on the
    ///      list as closed.
    function setPool(address newPool) external onlyOwner {
        if (newPool == address(0)) revert ZeroAddress();
        emit PoolSet(pool, newPool);
        pool = newPool;
        uint256 n = _closedLanes.length();
        for (uint256 i; i < n; ++i) {
            uint64 selector = uint64(_closedLanes.at(i));
            if (ITokenPoolRateLimit(newPool).isSupportedChain(selector)) _shut(newPool, selector);
        }
    }

    /// @dev Reject a disabled limiter, then range-check capacity and rate.
    function _validateConfig(RateLimiter.Config calldata cfg) internal pure {
        if (!cfg.isEnabled) revert RateLimitDisableForbidden();
        if (
            cfg.capacity < MIN_RATE_LIMIT_CAPACITY
                || cfg.capacity > MAX_RATE_LIMIT_CAPACITY
        ) {
            revert CapacityOutOfBounds(cfg.capacity);
        }
        if (cfg.rate < MIN_RATE_LIMIT_RATE || cfg.rate > MAX_RATE_LIMIT_RATE) {
            revert RateOutOfBounds(cfg.rate);
        }
    }

    // ─── UUPS ───────────────────────────────────────────────────────────────

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(
        address newImplementation
    ) internal override onlyOwner {}
}
