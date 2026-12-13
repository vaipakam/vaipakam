// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConfidenceTier} from "../libraries/LibConfidenceTier.sol";
import {LibPoolRange} from "../libraries/LibPoolRange.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {IConfidenceTierCap} from "../interfaces/IConfidenceTierCap.sol";

/**
 * @title ConfidenceTierFacet
 * @author Vaipakam Developer Team
 * @notice #4083 — the on-chain confidence tier: how far the platform relies
 *         on an asset's measured depth tier, earned on the chain from
 *         readings (`OnChainConfidenceTierDesign.md`, PRC-521..529,
 *         PRC-542..554).
 *
 *         - {recordReading}: anyone records a reading of an asset's tier
 *           (PRC-544), taken by `OracleFacet.readConfidenceTier` around each
 *           pool's average price and depth over the reading window, in two
 *           figures. It moves no balance and gives the recorder nothing.
 *           Only the keeper's readings give an hour its verdict, and only an
 *           hour that clears a held step keeps it from lapsing (PRC-527,
 *           PRC-528, PRC-545); anyone else's is published
 *           and changes nothing.
 *         - {callStep}: anyone calls a step that is due (PRC-521), or the
 *           proof of the top step (PRC-542).
 *         - {holdTier}: the keeper holds an asset below its confidence tier
 *           with a reason from a fixed list; the hold lapses by itself after
 *           the confidence age (PRC-547).
 *         - {lowerTier} / {liftLowering}: governance lowers an asset's
 *           confidence tier with its grounds, and lifts the lowering, which
 *           gives nothing back (PRC-543).
 *
 *         Nothing here raises an asset above its measured tier (PRC-523):
 *         `OracleFacet.getEffectiveLiquidityTier` takes the lower of the two.
 *         The keeper's readings decide the hours; beyond that its only power
 *         is the hold, which only takes away. Its readings cannot raise a
 *         tier past what two of them, the confirmation gap apart, both clear
 *         at no more than the average depth. Open loans are never touched: a loan
 *         records its tier when it opens (PRC-525).
 * @dev    Every write first settles the record ({LibConfidenceTier.settle}),
 *         so the last ended hour and any silence are applied, and announced,
 *         before anything else happens. Readings are recorded while the
 *         platform is paused and before launch (PRC-529), so no step here is
 *         gated on the pause.
 */
contract ConfidenceTierFacet is DiamondAccessControl, IConfidenceTierCap {
    /// @notice The reasons a keeper may hold an asset (PRC-547).
    enum HoldReason {
        None,
        /// @dev No sale route clears the step's size.
        SaleRouteShort,
        /// @dev An outside source that is switched on answered clearly
        ///      against the asset (PRC-548).
        OutsideSource
    }

    /// @notice A reading of `asset`'s tier was recorded in `hour`, in its
    ///         two figures (PRC-544). Only the keeper's readings give the hour
    ///         its verdict (`counted`); anyone else's is published and changes
    ///         nothing (PRC-528).
    /// @param tier       The tier the figure credited no more than the
    ///                   average depth shows cleared.
    /// @param tierAtMost That figure's tier with every size a budget left
    ///                   undecided passing (PRC-553); above `tier` only in a
    ///                   keeper reading, which then says nothing on that step.
    /// @param liveTier   The figure credited the liquidity as it stands,
    ///                   undecided sizes passing: the reading is below every
    ///                   step above it.
    /// @param counted    The keeper took it.
    /// @param pools   The pools the reading counted.
    /// @param stopped Of those, the pools whose walk toward the sale stopped
    ///                at its bound: nothing past it was credited.
    /// @param unread  The pools that gave nothing because their level at
    ///                the average price could not be rebuilt; each is less
    ///                than half as deep as the deepest pool (PRC-552).
    /// @custom:event-category informational/config
    event ConfidenceReadingRecorded(
        address indexed asset,
        uint256 indexed hour,
        uint8 tier,
        uint8 tierAtMost,
        uint8 liveTier,
        bool counted,
        address[] pools,
        address[] stopped,
        address[] unread,
        address indexed recorder
    );

    /// @notice A keeper reading of `asset` was refused in `hour`: `pool` is
    ///         deep enough to count and priced apart from its own average
    ///         (PRC-552). The hour is refused unless a keeper reading is
    ///         recorded in it (PRC-554).
    /// @custom:event-category informational/config
    event ConfidenceReadingRefused(address indexed asset, uint256 indexed hour, address pool, address indexed recorder);

    /// @notice `asset` now holds `step` (PRC-521).
    /// @custom:event-category informational/config
    event ConfidenceStepHeld(address indexed asset, uint8 step, uint256 hour, address indexed caller);

    /// @notice `asset` lost its held steps down to `to` (PRC-527, PRC-546).
    /// @custom:event-category informational/config
    event ConfidenceStepLost(address indexed asset, uint8 from, uint8 to, LibConfidenceTier.LossCause cause);

    /// @notice A keeper reading found `asset`'s held step lapsed: no ended
    ///         hour had cleared it within the confidence age (PRC-527). The
    ///         step does not read until clearing hours in a row restore it;
    ///         the steps below it read while hours clear them.
    /// @param  secondsSinceCleared Seconds since the end of the last hour
    ///         that cleared the step (0 = no hour has cleared it).
    /// @custom:event-category informational/config
    event ConfidenceLapsed(address indexed asset, uint8 step, uint256 secondsSinceCleared);

    /// @notice `asset`'s lapsed step was restored (PRC-527).
    /// @custom:event-category informational/config
    event ConfidenceRestored(address indexed asset, uint8 step);

    /// @notice `asset`'s proven tier moved (PRC-542).
    /// @custom:event-category informational/config
    event ProvenTierSet(address indexed asset, uint8 from, uint8 to);

    /// @notice The keeper held `asset` at `tier` until `until`, or released
    ///         the hold (`reason == None`).
    /// @custom:event-category informational/config
    event ConfidenceHoldSet(address indexed asset, uint8 tier, HoldReason reason, uint256 until);

    /// @notice Governance lowered `asset`'s confidence tier to `tier`, on
    ///         the grounds published under `grounds` (PRC-543).
    /// @custom:event-category informational/config
    event ConfidenceTierLowered(address indexed asset, uint8 tier, bytes32 grounds);

    /// @notice Governance lifted the lowering of `asset`.
    /// @custom:event-category informational/config
    event ConfidenceLoweringLifted(address indexed asset, uint8 tier, bytes32 grounds);

    /// @notice The confidence tier's settings changed (zero = default).
    /// @custom:event-category informational/config
    event ConfidenceTierConfigSet(LibVaipakam.ConfidenceTierConfig cfg);

    /// @notice The step is not due: `counted` clearing hours of the
    ///         `needed` were found inside the window.
    error ConfidenceStepNotDue(address asset, uint8 step, uint256 counted, uint256 needed);
    /// @notice The held step is lapsed or still being restored, so no hour
    ///         counts toward the next one (PRC-527).
    error ConfidenceStepLapsed(address asset, uint8 held);
    /// @notice Hours are failing, so the count toward the next step is
    ///         paused (PRC-546).
    error ConfidenceStepPaused(address asset, uint8 held, uint8 failingHours);
    /// @notice A lowering by governance stands at `cap` (PRC-543).
    error ConfidenceStepCapped(address asset, uint8 step, uint8 cap);
    /// @notice The asset holds the top step and has proven it.
    error ConfidenceAtTop(address asset);
    /// @notice A hold names no reason from the fixed list, or a tier at or
    ///         above the top.
    error ConfidenceHoldInvalid(address asset, uint8 tier, uint8 reason);
    /// @notice No lowering stands on the asset.
    error ConfidenceNotLowered(address asset);
    /// @notice A size the reading could not decide inside its fixed bounds
    ///         decides the tier: it reads `tier` shown and up to `tierAtMost`.
    ///         Refused for anyone but the keeper (PRC-552, PRC-553); a later
    ///         block may record.
    error ReadingUndecided(address asset, uint8 tier, uint8 tierAtMost);

    // ─── Anyone ──────────────────────────────────────────────────────────

    /**
     * @notice Record a reading of `asset`'s tier (PRC-544). Anyone may call,
     *         for any asset, and every reading is published; only the
     *         keeper's give an hour its verdict (PRC-528, PRC-545), and only
     *         an hour that clears a held step keeps it from lapsing
     *         (PRC-527). Anyone else's changes nothing.
     * @dev    The keeper is told from anyone else by {LibAuth.isActiveKeeper}.
     *         A keeper reading the chain refuses (a pool deep enough to count
     *         is priced apart from its own average, PRC-552) is not reverted:
     *         it marks its hour refused, unless a keeper reading is recorded
     *         in it, and counts as the keeper's last reading against loss by
     *         silence (PRC-527, PRC-554). Anyone else's refused reading reverts. A
     *         size the reading could not decide that decides the tier refuses
     *         anyone else's reading ({ReadingUndecided}); in the keeper's it
     *         says nothing on that step (PRC-553).
     * @return tier The tier read in the figure credited no more than the
     *              average depth (zero for a refused keeper reading).
     */
    function recordReading(address asset) external returns (uint8 tier) {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        bool keeper = LibAuth.isActiveKeeper(msg.sender);
        try OracleFacet(address(this)).readConfidenceTier(asset) returns (
            uint8 capped,
            uint8 cappedAtMost,
            uint8 live,
            address[] memory pools,
            address[] memory stopped,
            address[] memory unread
        ) {
            tier = capped;
            _record(asset, keeper, Reading(capped, cappedAtMost, live, pools, stopped, unread));
        } catch (bytes memory err) {
            if (!keeper || err.length != 68 || bytes4(err) != OracleFacet.ReadingRefused.selector) {
                assembly ("memory-safe") {
                    revert(add(err, 0x20), mload(err))
                }
            }
            address pool;
            assembly ("memory-safe") {
                pool := mload(add(err, 68))
            }
            _keeperRefused(asset, pool);
        }
    }

    /**
     * @notice Call `asset`'s next step, or the proof of its top step, when
     *         it is due. Anyone may call.
     * @dev    A step up needs clearing hours that add up to the step's time
     *         at depth inside twice that time, all after the step below was
     *         held and after the last loss or lowering, with the held step
     *         neither lapsed nor failing. The proof of the top step needs
     *         clearing top hours that add up to the proving time inside
     *         twice that time, after the top was held and after any lapse.
     *         The hour still running never counts.
     * @return step The step now held, or 3 when the top was proven.
     */
    function callStep(address asset) external returns (uint8 step) {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        uint256 nowTs = block.timestamp;
        uint256 hour = nowTs / 1 hours;
        LibVaipakam.ConfidenceTier memory c = _settleAndAnnounce(asset, nowTs);
        if (LibConfidenceTier.lapsed(c, nowTs)) revert ConfidenceStepLapsed(asset, c.held);
        if (c.failRun != 0) revert ConfidenceStepPaused(asset, c.held, c.failRun);
        if (c.held < 3) {
            step = c.held + 1;
            if (c.lowered != 0 && step > c.lowered - 1) revert ConfidenceStepCapped(asset, step, c.lowered - 1);
            uint256 need = step == 3 ? LibConfidenceTier.topStepHours() : LibConfidenceTier.firstStepHours();
            uint256 from = _max(c.countFromHour, hour > 2 * need ? hour - 2 * need : 0);
            if (c.held != 0) from = _max(from, uint256(c.heldAtHour[c.held]) + 1);
            uint256 counted = LibConfidenceTier.countClearing(asset, from, hour, step);
            if (counted < need) revert ConfidenceStepNotDue(asset, step, counted, need);
            c.held = step;
            // forge-lint: disable-next-line(unsafe-typecast)
            c.heldAtHour[step] = uint32(hour);
            if (step < 3) {
                // PRC-542: the first two steps are proven when held.
                if (c.proven < step) {
                    emit ProvenTierSet(asset, c.proven, step);
                    c.proven = step;
                }
            } else {
                // forge-lint: disable-next-line(unsafe-typecast)
                c.topProofFrom = uint32(hour + 1);
            }
            emit ConfidenceStepHeld(asset, step, hour, msg.sender);
        } else {
            if (c.proven == 3) revert ConfidenceAtTop(asset);
            step = 3;
            uint256 need = LibConfidenceTier.provingHours();
            uint256 from = _max(_max(c.topProofFrom, c.countFromHour), hour > 2 * need ? hour - 2 * need : 0);
            uint256 counted = LibConfidenceTier.countClearing(asset, from, hour, 3);
            if (counted < need) revert ConfidenceStepNotDue(asset, step, counted, need);
            emit ProvenTierSet(asset, c.proven, 3);
            c.proven = 3;
        }
        LibVaipakam.storageSlot().confidenceTier[asset] = c;
    }

    // ─── The keeper ──────────────────────────────────────────────────────

    /**
     * @notice Hold `asset` at `tier` for the confidence age, with a reason
     *         from the fixed list (PRC-547). Renewing is calling again;
     *         `reason == None` releases the hold. A hold never raises
     *         anything and leaves the confidence tier, the proven tier and
     *         every count as they are.
     * @dev    KEEPER_ROLE, and the keeper pause is off.
     */
    function holdTier(address asset, uint8 tier, HoldReason reason) external {
        LibAuth.requireActiveKeeper();
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        LibVaipakam.ConfidenceTier storage c = LibVaipakam.storageSlot().confidenceTier[asset];
        if (reason == HoldReason.None) {
            c.holdTier = 0;
            c.holdReason = 0;
            c.holdAt = 0;
            emit ConfidenceHoldSet(asset, 0, reason, 0);
            return;
        }
        if (tier >= LibVaipakam.MAX_LIQUIDITY_TIER) revert ConfidenceHoldInvalid(asset, tier, uint8(reason));
        c.holdTier = tier + 1;
        c.holdReason = uint8(reason);
        // forge-lint: disable-next-line(unsafe-typecast)
        c.holdAt = uint40(block.timestamp);
        emit ConfidenceHoldSet(asset, tier, reason, block.timestamp + LibConfidenceTier.confidenceAgeSec());
    }

    // ─── Governance ──────────────────────────────────────────────────────

    /**
     * @notice Lower `asset`'s confidence tier to `tier` until lifted
     *         (PRC-543), on the grounds published under `grounds`. Steps
     *         above it are lost with their counts, and the proven tier falls
     *         to it.
     * @dev    ADMIN_ROLE (the Timelock after handover).
     */
    function lowerTier(address asset, uint8 tier, bytes32 grounds) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        if (tier >= LibVaipakam.MAX_LIQUIDITY_TIER) {
            revert IVaipakamErrors.ParameterOutOfRange("confidenceLowering", tier, 0, LibVaipakam.MAX_LIQUIDITY_TIER - 1);
        }
        uint256 nowTs = block.timestamp;
        LibVaipakam.ConfidenceTier memory c = _settleAndAnnounce(asset, nowTs);
        c.lowered = tier + 1;
        if (c.held > tier) {
            emit ConfidenceStepLost(asset, c.held, tier, LibConfidenceTier.LossCause.Lowering);
            // forge-lint: disable-next-line(unsafe-typecast)
            LibConfidenceTier.loseTo(c, tier, uint32(nowTs / 1 hours));
        } else {
            // Counts toward the steps above the lowering are lost too.
            // forge-lint: disable-next-line(unsafe-typecast)
            c.countFromHour = uint32(nowTs / 1 hours);
        }
        if (c.proven > tier) {
            emit ProvenTierSet(asset, c.proven, tier);
            c.proven = tier;
        }
        LibVaipakam.storageSlot().confidenceTier[asset] = c;
        emit ConfidenceTierLowered(asset, tier, grounds);
    }

    /**
     * @notice Lift the lowering of `asset` (PRC-543). It gives nothing back:
     *         the tier is earned again from where it stands, one step at a
     *         time, counting only hours after the lift.
     * @dev    ADMIN_ROLE (the Timelock after handover).
     */
    function liftLowering(address asset, bytes32 grounds) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.ConfidenceTier storage c = LibVaipakam.storageSlot().confidenceTier[asset];
        if (c.lowered == 0) revert ConfidenceNotLowered(asset);
        uint8 tier = c.lowered - 1;
        c.lowered = 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        c.countFromHour = uint32(block.timestamp / 1 hours);
        emit ConfidenceLoweringLifted(asset, tier, grounds);
    }

    /**
     * @notice Set the confidence tier's settings (PRM-064, PRM-065,
     *         PRM-101..104). Pass 0 for any field to restore its default.
     * @dev    ADMIN_ROLE (the Timelock after handover, which is the delay of
     *         the setting). Bounds: first steps 24-168 hours, top step
     *         168-720 hours and not below the first steps, proving time
     *         at least the top step's and at most 1,440 hours, loss hours
     *         3-24, confidence age over one hour and at most 24 hours,
     *         reading window 1-24 hours (and never below the averaging
     *         window, which the reader applies).
     */
    function setConfidenceTierConfig(LibVaipakam.ConfidenceTierConfig calldata cfg)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        _inRange("confFirstStepHours", cfg.firstStepHours, LibConfidenceTier.MIN_FIRST_STEP_HOURS, LibConfidenceTier.MAX_FIRST_STEP_HOURS);
        _inRange("confTopStepHours", cfg.topStepHours, LibConfidenceTier.MIN_TOP_STEP_HOURS, LibConfidenceTier.MAX_TOP_STEP_HOURS);
        _inRange("confProvingHours", cfg.provingHours, LibConfidenceTier.MIN_TOP_STEP_HOURS, LibConfidenceTier.MAX_PROVING_HOURS);
        _inRange("confLossHours", cfg.lossHours, LibConfidenceTier.MIN_LOSS_HOURS, LibConfidenceTier.MAX_LOSS_HOURS);
        _inRange("confAgeSec", cfg.confidenceAgeSec, LibConfidenceTier.MIN_CONFIDENCE_AGE_SEC, LibConfidenceTier.MAX_CONFIDENCE_AGE_SEC);
        _inRange("confReadingWindowSec", cfg.readingWindowSec, LibConfidenceTier.MIN_READING_WINDOW_SEC, LibConfidenceTier.MAX_READING_WINDOW_SEC);
        LibVaipakam.storageSlot().confidenceCfg = cfg;
        uint256 first = LibConfidenceTier.firstStepHours();
        uint256 top = LibConfidenceTier.topStepHours();
        if (top < first) revert IVaipakamErrors.ParameterOutOfRange("confTopStepHours", top, first, LibConfidenceTier.MAX_TOP_STEP_HOURS);
        uint256 proving = cfg.provingHours == 0 ? LibConfidenceTier.DEFAULT_PROVING_HOURS : cfg.provingHours;
        if (proving < top) revert IVaipakamErrors.ParameterOutOfRange("confProvingHours", proving, top, LibConfidenceTier.MAX_PROVING_HOURS);
        emit ConfidenceTierConfigSet(cfg);
    }

    // ─── Views ───────────────────────────────────────────────────────────

    /// @notice Where `asset` stands, as it reads now.
    struct ConfidenceView {
        /// @dev The step held, before lapse, failing hours and hold.
        uint8 held;
        /// @dev The held step as new loans read it: lapse, failing hours
        ///      and a lowering applied, the hold not.
        uint8 readsAs;
        /// @dev {readsAs} with the hold applied: what the effective tier
        ///      takes the lower of.
        uint8 cap;
        uint8 proven;
        bool lapsed;
        uint8 failingHours;
        uint8 restoringHours;
        bool lowered;
        uint8 loweredTo;
        bool holdInForce;
        uint8 holdTier;
        HoldReason holdReason;
        uint256 holdUntil;
        uint256 lastReadingAt;
        /// @dev Clearing hours counted toward the next step (or the proof
        ///      of the top), and how many it needs.
        uint256 counted;
        uint256 needed;
        /// @dev HR-1 (PRC-527): when the held step lapses unless another
        ///      ended hour clears it (0 = none held, or no hour has cleared
        ///      it).
        uint256 heldClearedUntil;
    }

    /// @inheritdoc IConfidenceTierCap
    /// @dev The E reading (#4083): the level at the average tick is rebuilt
    ///      from the present one ({LibPoolRange.levelAtMean}) under the
    ///      admission band; then each stretch toward the sale, out to twice
    ///      the range a sale within the slippage bound can move the price
    ///      ({LibPoolRange.saleRangeTicks}: no tested size that passes
    ///      reaches further), is credited the lower of its level and the average.
    ///      Hosted here, not in `OracleFacet`, for EIP-170 room; one entry
    ///      for every caller of a reading (E-5).
    function readPool(
        address pool,
        uint24 fee,
        bool assetIsToken0,
        int24[2] calldata ticks,
        uint256[2] calldata liquidity,
        uint256[4] calldata amountsIn
    ) external view returns (uint256 mark, uint256[4] memory impacts) {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        for (uint256 i; i < 4; ++i) impacts[i] = type(uint256).max;
        uint160 sqrtMean = LibPoolRange.sqrtPriceX96AtTick(ticks[1]);
        mark = LibPoolRange.assetDepth(liquidity[1], sqrtMean, assetIsToken0) << LibPoolRange.DEPTH_SHIFT;
        int24 spacing = LibPoolRange.spacingOf(pool);
        uint8 poolLayout = LibPoolRange.LAYOUT_UNISWAP_V3;
        (bool ok, bool budget, uint256 level) = LibPoolRange.levelAtMean(
            pool, poolLayout, spacing, ticks[0], liquidity[0], ticks[1], LibVaipakam.cfgTwapConsistencyBps()
        );
        // A spent budget is no answer, and anyone can spend one: every size
        // is undecided here, in both figures, and the reading decides whether
        // that matters (#4083 r5, PRC-553).
        if (budget) {
            return (
                mark | LibPoolRange.NOTE_STOPPED | (uint256(0x0f) << LibPoolRange.UNDECIDED_SHIFT)
                    | (uint256(0x0f) << LibPoolRange.LIVE_UNDECIDED_SHIFT),
                impacts
            );
        }
        if (!ok) return (mark | LibPoolRange.NOTE_UNREAD, impacts);
        uint256 limit = LibVaipakam.cfgLiquiditySlippageBps();
        LibPoolRange.Path memory p = LibPoolRange.salePath(
            pool, poolLayout, spacing, ticks[1], level, liquidity[1], assetIsToken0, LibPoolRange.saleRangeTicks(limit)
        );
        uint256 undecided;
        // The passing and live bits, at their places in the mark.
        uint256 bits;
        for (uint256 i; i < 4; ++i) {
            if (amountsIn[i] == 0) continue;
            // The figure credited no more than the average depth: it can
            // clear a step (PRC-544).
            (bool passed, uint256 imp) =
                LibPoolRange.saleImpactBps(p, sqrtMean, amountsIn[i], fee, assetIsToken0, false);
            if (passed) {
                impacts[i] = imp;
                if (imp <= limit) bits |= uint256(1) << (LibPoolRange.CAPPED_PASS_SHIFT + i);
            } else if (p.budget && imp <= limit) {
                // Not absorbed before a budget stop, and the least impact the
                // whole sale can have is within the bound: undecided, never
                // read as failing.
                undecided |= uint256(1) << i;
            }
            // Otherwise the size is shown to fail here: its least impact is
            // past the bound, the walk reached the furthest a passing sale
            // can move the price, or the pool's own records ended the walk.
            //
            // The figure credited the liquidity as it stands can fail a step,
            // and only the keeper's readings use it (PRC-545). No stretch is
            // credited less here, so a size the capped figure passes passes
            // here too.
            (passed, imp) = LibPoolRange.saleImpactBps(p, sqrtMean, amountsIn[i], fee, assetIsToken0, true);
            if (passed) {
                if (imp <= limit) bits |= uint256(1) << (LibPoolRange.LIVE_PASS_SHIFT + i);
            } else if (p.budget && imp <= limit) {
                bits |= uint256(1) << (LibPoolRange.LIVE_UNDECIDED_SHIFT + i);
            }
        }
        mark |= p.stopped ? LibPoolRange.NOTE_STOPPED : LibPoolRange.NOTE_COUNTED;
        mark |= (undecided << LibPoolRange.UNDECIDED_SHIFT) | bits;
    }

    /// @inheritdoc IConfidenceTierCap
    /// @dev The cap `OracleFacet.getEffectiveLiquidityTier` and
    ///      `getEffectiveCloseOutLiquidityTier` take the lower of (PRC-522).
    function confidenceCap(address asset) external view returns (uint8) {
        return LibConfidenceTier.readsAs(asset);
    }

    /// @notice `asset`'s confidence tier as it reads now (PRC-521..547).
    function getConfidenceTier(address asset) external view returns (ConfidenceView memory v) {
        uint256 nowTs = block.timestamp;
        uint256 hour = nowTs / 1 hours;
        (LibVaipakam.ConfidenceTier memory c,) = LibConfidenceTier.settle(asset, nowTs);
        v.held = c.held;
        v.readsAs = LibConfidenceTier.held(c, nowTs);
        v.cap = LibConfidenceTier.readsAs(asset);
        v.proven = c.proven;
        v.lapsed = LibConfidenceTier.lapsed(c, nowTs);
        v.failingHours = c.failRun;
        v.restoringHours = c.restoreRun;
        v.lowered = c.lowered != 0;
        v.loweredTo = c.lowered == 0 ? 0 : c.lowered - 1;
        v.holdInForce = c.holdTier != 0 && nowTs - c.holdAt <= LibConfidenceTier.confidenceAgeSec();
        v.holdTier = c.holdTier == 0 ? 0 : c.holdTier - 1;
        v.holdReason = HoldReason(c.holdReason);
        v.holdUntil = c.holdTier == 0 ? 0 : uint256(c.holdAt) + LibConfidenceTier.confidenceAgeSec();
        v.lastReadingAt = c.lastReadingAt;
        v.heldClearedUntil = c.held == 0 ? 0 : LibConfidenceTier.clearedUntil(c, c.held);
        if (c.held < 3) {
            uint8 step = c.held + 1;
            v.needed = step == 3 ? LibConfidenceTier.topStepHours() : LibConfidenceTier.firstStepHours();
            uint256 from = _max(c.countFromHour, hour > 2 * v.needed ? hour - 2 * v.needed : 0);
            if (c.held != 0) from = _max(from, uint256(c.heldAtHour[c.held]) + 1);
            v.counted = LibConfidenceTier.countClearing(asset, from, hour, step);
        } else if (c.proven < 3) {
            v.needed = LibConfidenceTier.provingHours();
            uint256 from = _max(_max(c.topProofFrom, c.countFromHour), hour > 2 * v.needed ? hour - 2 * v.needed : 0);
            v.counted = LibConfidenceTier.countClearing(asset, from, hour, 3);
        }
    }

    /// @notice `asset`'s verdict for `hour` from the keeper's readings
    ///         (PRC-545): whether one was recorded, whether the hour counts
    ///         toward a step up, the highest step it clears (`verdict`), the
    ///         step it fails down to (every step above `failsDownTo` failed;
    ///         3 = none) and whether it is a refused hour (PRC-554).
    function getConfidenceHour(address asset, uint256 hour)
        external
        view
        returns (bool hasVerdict, bool counts, uint8 verdict, uint8 failsDownTo, bool refused)
    {
        uint256 b = LibConfidenceTier.hourByte(asset, hour);
        hasVerdict = b & LibConfidenceTier.HOUR_HAS_VERDICT != 0;
        counts = b & LibConfidenceTier.HOUR_COUNTS != 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        verdict = uint8(b & LibConfidenceTier.HOUR_TIER_MASK);
        // forge-lint: disable-next-line(unsafe-typecast)
        failsDownTo = hasVerdict ? uint8((b >> LibConfidenceTier.HOUR_FAIL_SHIFT) & 3) : 3;
        refused = !hasVerdict && b & LibConfidenceTier.HOUR_REFUSED != 0;
    }

    /// @notice The settings in effect (defaults where unset).
    function getConfidenceTierConfig() external view returns (LibVaipakam.ConfidenceTierConfig memory cfg) {
        // forge-lint: disable-next-line(unsafe-typecast)
        cfg.firstStepHours = uint16(LibConfidenceTier.firstStepHours());
        // forge-lint: disable-next-line(unsafe-typecast)
        cfg.topStepHours = uint16(LibConfidenceTier.topStepHours());
        // forge-lint: disable-next-line(unsafe-typecast)
        cfg.provingHours = uint16(LibConfidenceTier.provingHours());
        // forge-lint: disable-next-line(unsafe-typecast)
        cfg.lossHours = uint8(LibConfidenceTier.lossHours());
        // forge-lint: disable-next-line(unsafe-typecast)
        cfg.confidenceAgeSec = uint32(LibConfidenceTier.confidenceAgeSec());
        // forge-lint: disable-next-line(unsafe-typecast)
        cfg.readingWindowSec = uint32(LibConfidenceTier.readingWindowSec());
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev A reading as `OracleFacet.readConfidenceTier` gave it.
    struct Reading {
        uint8 tier;
        uint8 tierAtMost;
        uint8 liveTier;
        address[] pools;
        address[] stopped;
        address[] unread;
    }

    /// @dev Publish a reading, and fold it into the hour when the keeper
    ///      took it (PRC-545).
    function _record(address asset, bool keeper, Reading memory r) private {
        uint256 nowTs = block.timestamp;
        uint256 hour = nowTs / 1 hours;
        if (keeper) {
            LibVaipakam.ConfidenceTier memory c = _settleAndAnnounce(asset, nowTs);
            _noteLapse(asset, c, nowTs);
            LibConfidenceTier.setHourByte(
                asset,
                hour,
                LibConfidenceTier.foldKeeperReading(
                    c, LibConfidenceTier.hourByte(asset, hour), nowTs, r.tier, r.liveTier
                )
            );
            // forge-lint: disable-next-line(unsafe-typecast)
            c.lastReadingHour = uint32(hour);
            // forge-lint: disable-next-line(unsafe-typecast)
            c.lastReadingAt = uint40(nowTs);
            LibVaipakam.storageSlot().confidenceTier[asset] = c;
        } else if (r.tierAtMost != r.tier) {
            // PRC-553: a size left undecided decides the tier.
            revert ReadingUndecided(asset, r.tier, r.tierAtMost);
        }
        emit ConfidenceReadingRecorded(
            asset, hour, r.tier, r.tierAtMost, r.liveTier, keeper, r.pools, r.stopped, r.unread, msg.sender
        );
    }

    /// @dev A keeper reading the chain refused: its hour is refused unless a
    ///      keeper reading is recorded in it (PRC-554), and it counts as the
    ///      keeper's last reading against loss by silence (PRC-527). It
    ///      clears nothing, so it does not keep a held step from lapsing
    ///      (HR-1); it restores nothing and adds nothing to any count.
    function _keeperRefused(address asset, address pool) private {
        uint256 nowTs = block.timestamp;
        uint256 hour = nowTs / 1 hours;
        LibVaipakam.ConfidenceTier memory c = _settleAndAnnounce(asset, nowTs);
        _noteLapse(asset, c, nowTs);
        uint256 b = LibConfidenceTier.hourByte(asset, hour);
        if (b & LibConfidenceTier.HOUR_HAS_VERDICT == 0) {
            LibConfidenceTier.setHourByte(asset, hour, b | LibConfidenceTier.HOUR_REFUSED);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        c.lastReadingHour = uint32(hour);
        // forge-lint: disable-next-line(unsafe-typecast)
        c.lastReadingAt = uint40(nowTs);
        LibVaipakam.storageSlot().confidenceTier[asset] = c;
        emit ConfidenceReadingRefused(asset, hour, pool, msg.sender);
    }

    /// @dev PRC-527 (HR-1): a keeper reading, recorded or refused, finds the
    ///      held step lapsed once no ended hour has cleared it within the
    ///      confidence age. Readings that give no verdict, and refused ones,
    ///      do not keep it from lapsing. A lapse is not a loss; clearing
    ///      hours in a row restore the step, and none of them counts toward
    ///      a step up.
    function _noteLapse(address asset, LibVaipakam.ConfidenceTier memory c, uint256 nowTs) private {
        if (c.held != 0 && !c.restoring && LibConfidenceTier.lapsed(c, nowTs)) {
            c.restoring = true;
            c.restoreRun = 0;
            uint256 until = LibConfidenceTier.clearedUntil(c, c.held);
            uint256 since = until == 0 ? 0 : nowTs - (until - LibConfidenceTier.confidenceAgeSec());
            emit ConfidenceLapsed(asset, c.held, since);
        }
    }

    /// @dev Settle the record and announce what settling found. The caller
    ///      writes the copy back.
    function _settleAndAnnounce(address asset, uint256 nowTs)
        private
        returns (LibVaipakam.ConfidenceTier memory c)
    {
        LibConfidenceTier.Settled memory o;
        (c, o) = LibConfidenceTier.settle(asset, nowTs);
        // PRC-542: a write never loses the record on a register it could
        // not read.
        if (o.sourceUnreadable) revert LibConfidenceTier.SourceRegisterUnreadable(asset);
        if (o.restored) emit ConfidenceRestored(asset, c.held);
        if (o.cause != LibConfidenceTier.LossCause.None) emit ConfidenceStepLost(asset, o.lostFrom, o.lostTo, o.cause);
        if (o.provenFrom != 0) emit ProvenTierSet(asset, o.provenFrom, 0);
        LibConfidenceTier.stamp(asset, c);
    }

    function _max(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a : b;
    }

    function _inRange(bytes32 name, uint256 value, uint256 lo, uint256 hi) private pure {
        if (value != 0 && (value < lo || value > hi)) {
            revert IVaipakamErrors.ParameterOutOfRange(name, value, lo, hi);
        }
    }
}
