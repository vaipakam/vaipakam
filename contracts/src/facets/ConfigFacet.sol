// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";

/**
 * @title ConfigFacet
 * @author Vaipakam Developer Team
 * @notice Admin-configurable protocol parameters: fees, VPFI discount
 *         tier table, liquidation-path risk knobs, rental prepay buffer,
 * @dev Every setter is ADMIN_ROLE-gated (routed through the 48h
 *      Timelock post-handover) and writes into
 *      {LibVaipakam.Storage.protocolCfg}. A stored zero means "use the
 *      corresponding `LibVaipakam` constant default" — existing
 *      deployments therefore keep their original semantics until a
 *      setter is called. Getters resolve the effective value (override
 *      or default) so the frontend can surface the same numbers it
 *      renders in hints / tooltips.
 *
 *      Deliberately out of scope (not tunable): tokenomics supply caps
 *      (`VPFI_*_CAP`, `VPFI_INITIAL_MINT`), `MIN_HEALTH_FACTOR`, and
 *      the fallback 3%/2% settlement split. Those carry strong invariants
 *      in the settlement math and would require a coordinated migration
 *      to change safely.
 */
contract ConfigFacet is DiamondAccessControl {
    /// ─── Errors ─────────────────────────────────────────────────────
    error InvalidFeeBps(uint256 bps, uint256 maxAllowed);
    error InvalidSlippageBps(uint256 bps, uint256 maxAllowed);
    error InvalidIncentiveBps(uint256 bps, uint256 maxAllowed);
    error InvalidVolatilityLtvBps(uint256 bps);
    error InvalidRentalBufferBps(uint256 bps);
    error NonMonotoneTierThresholds(uint256 t1, uint256 t2, uint256 t3, uint256 t4);
    error NonMonotoneTierDiscounts(uint256 t1, uint256 t2, uint256 t3, uint256 t4);
    error DiscountBpsTooHigh(uint256 bps, uint256 maxAllowed);
    error FallbackSplitTooHigh(uint256 lenderBonusBps, uint256 treasuryBps, uint256 maxPerPartyBps);
    error FallbackSplitCombinedTooHigh(uint256 combinedBps, uint256 maxCombinedBps);
    // ── Depth-tiered LTV (Piece B) ──────────────────────────────────────
    error NonMonotoneTierSizes(uint256 floorPad, uint256 t1Pad, uint256 t2Pad, uint256 t3Pad);
    error TierSizeTooSmall(uint256 provided, uint256 minPad);
    error NonMonotoneTierLtvBps(uint256 t1, uint256 t2, uint256 t3);
    error TierLtvBpsTooHigh(uint256 provided, uint256 maxAllowed);
    error InvalidLiquidityTier(uint8 provided);
    error PaaListInvalid(string reason);
    // ── Treasury conversion (T-600) ─────────────────────────────────────
    /// @notice The treasury-conversion target list failed validation.
    ///         `reason` is one of: "empty", "too-many", "zero-asset",
    ///         "duplicate-asset", "bps-not-10000".
    error InvalidTreasuryConvertTargets(string reason);

    /// ─── Events ─────────────────────────────────────────────────────
    /// @custom:event-category informational/config
    event FeesConfigSet(uint16 treasuryFeeBps, uint16 loanInitiationFeeBps);
    /// @custom:event-category informational/config
    event LiquidationConfigSet(
        uint16 handlingFeeBps,
        uint16 maxSlippageBps,
        uint16 maxIncentiveBps
    );
    /// @notice T-090 — Emitted when `setMaxSwapToRepaySlippageBps` updates
    ///         the borrower-initiated swap-to-repay slippage ceiling.
    /// @custom:event-category informational/config
    event MaxSwapToRepaySlippageBpsSet(uint16 maxSlippageBps);
    /// @custom:event-category informational/config
    event RiskConfigSet(uint16 volatilityLtvThresholdBps, uint16 rentalBufferBps);
    /// @custom:event-category informational/config
    /// @custom:event-category informational/config
    event VpfiTierThresholdsSet(uint256 t1, uint256 t2, uint256 t3, uint256 t4);
    /// @custom:event-category informational/config
    event VpfiTierDiscountsSet(uint16 t1, uint16 t2, uint16 t3, uint16 t4);
    /// @custom:event-category informational/config
    event FallbackSplitSet(uint16 lenderBonusBps, uint16 treasuryBps);
    // ── Matching kill-switch setter event ───────────────────────────────
    // The range master flags and their events were retired in #2812
    // (ranged offers are always on); `partialFillEnabled` is the one
    // remaining governance lever over matching.
    /// @custom:event-category informational/config
    event PartialFillEnabledSet(bool enabled);
    // T-092 (#508) — kill-switch events declared on AdminFacet.

    // ── T-044 — admin-configurable loan-default grace schedule ──────────
    /// @custom:event-category informational/config
    event GraceBucketsUpdated(uint256 bucketCount);

    /// @notice #956 (#921 item 5) — emitted when the per-asset minimum
    ///         partial-repayment floor changes.
    /// @param asset          Principal asset the floor applies to.
    /// @param minPartialBps  New floor in bps of remaining principal.
    /// @custom:event-category informational/config
    event AssetMinPartialBpsUpdated(address indexed asset, uint256 minPartialBps);

    /// @notice Reverts when {setGraceBuckets} is called with an invalid
    ///         shape (empty / over-cap / non-monotonic / missing
    ///         catch-all marker / out-of-range values).
    /// @param reason Human-readable hint about which validation failed.
    error GraceBucketsInvalid(string reason);

    // Upper bounds (sanity caps). Deliberately loose — production values
    // will sit far below these, but admin has headroom for emergency knobs.
    //
    // ─── Operator reference (read in CHANGELOG / runbook before tuning) ───
    //   MAX_FEE_BPS       = 5_000 (50%) — ceiling for treasuryFeeBps,
    //                        loanInitiationFeeBps, liquidationHandlingFeeBps,
    //                        and rentalBufferBps. Any value above this
    //                        reverts InvalidFeeBps / InvalidRentalBufferBps.
    //   MAX_SLIPPAGE_BPS  = 2_500 (25%) — ceiling for maxLiquidationSlippageBps
    //                        (default 600 = 6%). Raising this beyond its cap
    //                        would silently admit MEV-grade slippage on 0x
    //                        swaps; the cap is the hard stop.
    //   MAX_INCENTIVE_BPS = 2_000 (20%) — ceiling for maxLiquidatorIncentiveBps
    //                        (default 300 = 3%). Values above this would
    //                        over-reward keepers relative to the collateral
    //                        value; 20% is the absolute incident-response
    //                        maximum and even that should never be used
    //                        casually.
    //   MAX_DISCOUNT_BPS  = 9_000 (90%) — per-tier ceiling for the VPFI
    //                        discount BPS (T1..T4). Effective discounts
    //                        must stay monotone non-decreasing; see
    //                        {setVpfiTierDiscountBps}.
    // ──────────────────────────────────────────────────────────────────────
    uint16 private constant MAX_FEE_BPS = 5_000;            // 50%
    uint16 private constant MAX_SLIPPAGE_BPS = 2_500;       // 25%
    uint16 private constant MAX_INCENTIVE_BPS = 2_000;      // 20%
    uint16 private constant MAX_DISCOUNT_BPS = 9_000;       // 90%
    // Gap #4 from the 2026-05-14 bounds audit
    // (`docs/internal/ConfigKnobBoundsAudit-2026-05-14.md`):
    // tightened from the shared `MAX_FEE_BPS` (50%) ceiling to a
    // dedicated 20% ceiling for the NFT-rental prepay buffer.
    // Default is 500 bps (5%); 20% gives realistic upward governance
    // flex (4× the default) without permitting a 10× spike that
    // would economically punish renters.
    uint16 private constant MAX_RENTAL_BUFFER_BPS = 2_000;  // 20%
    // Fallback-split bounds: each party capped at 10% of principal, combined
    // (lender bonus + treasury) at 15%. These keep the borrower's remainder
    // meaningful even under the most adverse governance setting — a
    // theoretical abuse where a vote set both to 50% each would wipe out
    // the borrower's collateral recovery right, which is exactly the kind
    // of hostile-governance scenario the timelock + cap combo is for.
    uint16 private constant MAX_FALLBACK_BPS = 1_000;       // 10% per party
    uint16 private constant MAX_FALLBACK_COMBINED_BPS = 1_500; // 15% combined
    // T-086 step 6 — `cfgPrepayListingBufferBps` ceiling. Default at
    // first config write is expected to be 200 bps (2%, per design
    // doc §10.2). A 10% ceiling keeps governance flex generous (5×
    // the design default) without permitting a setting so wide that
    // borrowers can't satisfy the floor — at 10% the listing's
    // minimum ask is already 1.1× the live floor, which on a typical
    // NFT collateral economy is meaningful headroom but not punitive.
    uint16 private constant MAX_PREPAY_LISTING_BUFFER_BPS = 1_000; // 10%
    // Cap on the PAA list length — every entry adds a `getPool` probe ×
    // the ≤0.3% fee tiers to the depth-tier route search's hot path, so
    // keep it small (2–4 in practice). 8 is generous headroom.
    uint256 private constant MAX_PAA_ASSETS = 8;

    /// ─── Setters ────────────────────────────────────────────────────

    /**
     * @notice Update the two protocol fees in one atomic call.
     * @param treasuryFeeBps       Fee on lender interest (defaults to 1000 ≡ 10%; #3649, owner decision 2026-11-17).
     * @param loanInitiationFeeBps The initiation fee's BASE rate, for a loan up to the
     *                             base term (defaults to 20 ≡ 0.2%); longer terms pay
     *                             more ({LibInitiationFee}, #3649). At most the yearly rate.
     * @dev ADMIN_ROLE-only. Pass `0` for either field to reset it to the
     *      library default. Both values are capped at {MAX_FEE_BPS}.
     */
    function setFeesConfig(uint16 treasuryFeeBps, uint16 loanInitiationFeeBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (treasuryFeeBps > MAX_FEE_BPS) revert InvalidFeeBps(treasuryFeeBps, MAX_FEE_BPS);
        if (loanInitiationFeeBps > MAX_FEE_BPS) revert InvalidFeeBps(loanInitiationFeeBps, MAX_FEE_BPS);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.treasuryFeeBps = treasuryFeeBps;
        c.loanInitiationFeeBps = loanInitiationFeeBps;
        // #3649 — the base rate is the short-loan end of the term schedule; it
        // may not exceed the yearly rate, or the fee would fall with the term.
        (uint256 base, , uint256 yearly, ) = LibInitiationFee.terms();
        if (base > yearly) revert InvalidFeeBps(base, yearly);
        // #3649 stage 3 — each fee stays at least twice its treasury floor,
        // so the part above the floor never closes (`ShortfallReserveDesign`
        // section 8, the half rule; `FeeLevelsFacet.setTreasuryFeeFloors`
        // holds the other direction).
        (uint256 initiationFloor, uint256 interestFloor) = LibFeeFloor.floorsBps();
        if (base < 2 * initiationFloor) revert InvalidFeeBps(base, 2 * initiationFloor);
        uint256 share = LibVaipakam.cfgTreasuryFeeBps();
        if (share < 2 * interestFloor) revert InvalidFeeBps(share, 2 * interestFloor);
        emit FeesConfigSet(treasuryFeeBps, loanInitiationFeeBps);
    }

    // #3722 — `setLifMatcherFeeBps` (and its `LifMatcherFeeBpsSet` event)
    // moved to FeeLevelsFacet, beside the per-loan ceiling the matcher's rate
    // is checked against. `getLifMatcherFeeBps` stays here.

    // ── T-086 step 6 — prepay-listing buffer knob ───────────────────────

    /// @notice Emitted on every update of `cfgPrepayListingBufferBps`.
    /// @custom:event-category informational/config
    event PrepayListingBufferBpsSet(uint16 newBps);

    /// @notice Misset prepay-listing buffer (above the
    ///         {MAX_PREPAY_LISTING_BUFFER_BPS} ceiling).
    error InvalidPrepayListingBufferBps(uint16 bps, uint16 maxAllowed);

    /**
     * @notice Set the prepay-listing safety buffer on top of the live
     *         floor, in basis points. Read by
     *         {NFTPrepayListingFacet.postPrepayListing} /
     *         `updatePrepayListing` when validating `askPrice` —
     *         the minimum allowed ask is `liveFloor × (10000 + bps) /
     *         10000`, which gives the listing several hours of
     *         fill-window headroom against accruing interest.
     * @dev    ADMIN_ROLE-gated (governance timelock + multisig
     *         post-handover, per the CLAUDE.md Cross-Chain Security
     *         Policy pattern). Range-bounded to
     *         {MAX_PREPAY_LISTING_BUFFER_BPS} (10%); a higher
     *         setting would effectively lock most borrowers out of
     *         the prepay path. Setting to `0` is allowed but
     *         operationally inadvisable — a zero-buffer listing
     *         becomes unfillable within seconds of post as interest
     *         accrues; the facet itself still permits the value so
     *         governance can express "buffer discipline off" if it
     *         ever needs to. Default storage value `0` means the
     *         facet refuses listings until governance has explicitly
     *         configured it (one-time post-deploy step).
     * @param newBps New buffer BPS, 0–MAX_PREPAY_LISTING_BUFFER_BPS.
     *               Stored on `Storage.cfgPrepayListingBufferBps`.
     */
    function setPrepayListingBufferBps(uint16 newBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newBps > MAX_PREPAY_LISTING_BUFFER_BPS) {
            revert InvalidPrepayListingBufferBps(newBps, MAX_PREPAY_LISTING_BUFFER_BPS);
        }
        LibVaipakam.storageSlot().cfgPrepayListingBufferBps = newBps;
        emit PrepayListingBufferBpsSet(newBps);
    }

    /// @notice Emitted on every flip of the prepay-listing master
    ///         kill-switch.
    /// @custom:event-category informational/config
    event PrepayListingEnabledSet(bool enabled);

    /**
     * @notice Flip the prepay-listing master kill-switch. While
     *         `false` (the post-deploy default), the borrower-side
     *         `postPrepayListing` / `updatePrepayListing` entry
     *         points refuse to record new listings; cancel paths
     *         (borrower-side + permissionless grace-expired) stay
     *         open so any listings posted under a previous `true`
     *         can always be cleaned up.
     * @dev    ADMIN_ROLE-gated. Governance flips on per chain only
     *         after the vault's narrow `setCollateralOperatorApproval`
     *         entry (design-doc step 7), the vault's ERC-1271
     *         delegate, and the default-flow lock-bypass (step 10)
     *         are wired end-to-end. Without those a posted listing
     *         can't fill — Seaport rejects the conduit transfer —
     *         and the borrower's position NFT sits locked until
     *         they manually cancel. Shipping step 6 behind this
     *         gate keeps that UX trap dormant until the rest of
     *         the flow lands.
     */
    function setPrepayListingEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().cfgPrepayListingEnabled = enabled;
        emit PrepayListingEnabledSet(enabled);
    }

    // ── T-086 Round-7 (Issue #355) — Dutch grace-margin knob ────────────

    /// @notice Emitted on every update of
    ///         `cfgPrepayListingDutchGraceMarginSec`.
    /// @custom:event-category informational/config
    event PrepayListingDutchGraceMarginSecSet(uint32 newMarginSec);

    /// @notice Misset Dutch grace-margin (above the
    ///         `MIN_LOAN_GRACE_PERIOD - 60` ceiling).
    error InvalidPrepayListingDutchGraceMarginSec(uint32 marginSec, uint32 maxAllowed);

    /**
     * @notice Set the Dutch B-cond-3b "decays to floor too late"
     *         safe-margin in seconds. Read by the auto-list-at-floor
     *         path's `autoListAtFloorOnGrace` B-cond-3b gate as
     *         `t_safe = gracePeriodEnd - safeMargin`, where
     *         `safeMargin` saturates to `graceDuration / 2` on loans
     *         whose grace is shorter than this configured value
     *         (defense-in-depth, see design doc §18.5 B-cond-3b).
     * @dev    ADMIN_ROLE-gated. Bounded at set time by
     *         `MIN_LOAN_GRACE_PERIOD - 60` so a misset can't pin
     *         `t_safe` outside the grace window for ANY loan whose
     *         grace meets the protocol minimum. The on-chain saturating
     *         guard inside B-cond-3b is the runtime fallback for
     *         legacy loans whose grace is shorter than the configured
     *         margin.
     *
     *         Storage value `0` is NOT a "disabled" sentinel: the
     *         B-cond-3b read in {LibAutoList.b_cond_3b_dutchReachesFloorTooLate}
     *         applies a 3600-second (1 hour) protocol default when
     *         the stored value is zero (Codex round-12 P2 #3 follow-
     *         up — added so fresh deploys do not silently collapse
     *         `t_safe` to `gracePeriodEnd`, leaving a Dutch listing
     *         decaying to floor only in the final tick of grace
     *         silently passing the gate). Operators wanting a
     *         non-default margin set this knob explicitly; setting
     *         it back to zero RESTORES the 3600-second protocol
     *         default at the next read. There is no on-chain knob
     *         that disables the safe-margin gate; B-cond-3b always
     *         enforces at least the 3600-second margin floor.
     * @param newMarginSec New margin in seconds, ≤
     *                     `MIN_LOAN_GRACE_PERIOD - 60`. Stored on
     *                     `Storage.cfgPrepayListingDutchGraceMarginSec`.
     *                     `0` resolves to the 3600-second protocol
     *                     default at the {LibAutoList} read site.
     */
    function setPrepayListingDutchGraceMarginSec(uint32 newMarginSec)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        // `MIN_LOAN_GRACE_PERIOD` is `1 days = 86400`; the cast to
        // uint32 is structurally lossless (86340 fits in 17 bits).
        uint32 maxAllowed = uint32(LibVaipakam.MIN_LOAN_GRACE_PERIOD - 60);
        if (newMarginSec > maxAllowed) {
            revert InvalidPrepayListingDutchGraceMarginSec(newMarginSec, maxAllowed);
        }
        LibVaipakam.storageSlot().cfgPrepayListingDutchGraceMarginSec = newMarginSec;
        emit PrepayListingDutchGraceMarginSecSet(newMarginSec);
    }

    // ── T-086 Round-7 (Issue #355) — auto-list default conduit key ──────

    /// @notice Emitted on every update of
    ///         `cfgPrepayListingAutoListConduitKey`.
    /// @custom:event-category informational/config
    event PrepayListingAutoListConduitKeySet(bytes32 newConduitKey);

    /**
     * @notice Set the default Seaport conduit key the permissionless
     *         `autoListAtFloorOnGrace` path posts under for Case A
     *         (no existing listing) fresh posts. Case B rotation
     *         inherits the conduit / conduit-key from the existing
     *         listing's `OrderContext`, not this default.
     * @dev    ADMIN_ROLE-gated. Default storage value `bytes32(0)`
     *         means the auto-list facet refuses Case A until governance
     *         has explicitly configured it (one-time post-deploy
     *         step). The configured value MUST resolve to a conduit
     *         address that the executor's `approvedConduits`
     *         allow-list contains, otherwise the auto-list post
     *         reverts `ConduitNotApproved` at `recordOrder` time.
     */
    function setPrepayListingAutoListConduitKey(bytes32 newConduitKey)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().cfgPrepayListingAutoListConduitKey = newConduitKey;
        emit PrepayListingAutoListConduitKeySet(newConduitKey);
    }

    // ── Treasury conversion (T-600) knobs ───────────────────────────────

    /// @notice Emitted when the treasury-conversion target allocation is
    ///         replaced. `count` is the new target-list length.
    /// @custom:event-category informational/config
    event TreasuryConvertTargetsSet(uint256 count);
    /// @notice Emitted when the treasury-conversion eligibility thresholds change.
    /// @custom:event-category informational/config
    event TreasuryConvertThresholdsSet(uint256 usdThreshold, uint32 maxIntervalDays);

    /**
     * @notice Replace the treasury-conversion target allocation.
     * @dev ADMIN_ROLE-only (Timelock post-handover). This single atomic
     *      setter expresses add / remove / reweight — pass the complete
     *      desired list each time. Validation (every write, so the
     *      sum-to-10000 invariant can never be transiently broken):
     *        - 1 .. MAX_TREASURY_CONVERT_TARGETS entries,
     *        - no zero `asset`, no duplicate `asset`,
     *        - the `bps` of all entries sum to exactly 10000.
     *      Order matters: the FINAL entry absorbs `convertTreasuryAsset`'s
     *      integer-division rounding dust.
     * @param targets The complete `(asset, bps)` allocation list.
     */
    function setTreasuryConvertTargets(LibVaipakam.TreasuryConvertTarget[] calldata targets)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint256 n = targets.length;
        if (n == 0) revert InvalidTreasuryConvertTargets("empty");
        if (n > LibVaipakam.MAX_TREASURY_CONVERT_TARGETS) {
            revert InvalidTreasuryConvertTargets("too-many");
        }
        uint256 sum;
        for (uint256 i = 0; i < n; ++i) {
            if (targets[i].asset == address(0)) {
                revert InvalidTreasuryConvertTargets("zero-asset");
            }
            for (uint256 j = i + 1; j < n; ++j) {
                if (targets[i].asset == targets[j].asset) {
                    revert InvalidTreasuryConvertTargets("duplicate-asset");
                }
            }
            sum += targets[i].bps;
        }
        if (sum != LibVaipakam.BASIS_POINTS) {
            revert InvalidTreasuryConvertTargets("bps-not-10000");
        }

        LibVaipakam.TreasuryConvertTarget[] storage stored =
            LibVaipakam.storageSlot().treasuryConvertTargets;
        // Atomic replace — clear, then re-push the new list.
        while (stored.length > 0) stored.pop();
        for (uint256 i = 0; i < n; ++i) {
            stored.push(targets[i]);
        }
        emit TreasuryConvertTargetsSet(n);
    }

    /**
     * @notice Set the treasury-conversion eligibility thresholds.
     * @dev ADMIN_ROLE-only. A conversion becomes eligible when EITHER the
     *      input balance's numeraire value clears `usdThreshold` OR the
     *      time since the last conversion exceeds `maxIntervalDays` —
     *      whichever fires first. Pass `0` for either to reset it to the
     *      library default.
     * @param usdThreshold Per-token numeraire-value (1e18) threshold. 0 ⇒ $10k.
     * @param maxIntervalDays Max days between conversions. 0 ⇒ 30.
     */
    function setTreasuryConvertThresholds(uint256 usdThreshold, uint32 maxIntervalDays)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.treasuryConvertUsdThreshold = usdThreshold;
        c.treasuryConvertMaxIntervalDays = maxIntervalDays;
        emit TreasuryConvertThresholdsSet(usdThreshold, maxIntervalDays);
    }

    /**
     * @notice Effective treasury-conversion config — the configured
     *         target-allocation list plus the eligibility thresholds.
     * @return targets The `(asset, bps)` target list (empty until set).
     * @return usdThreshold Effective numeraire-value eligibility threshold.
     * @return maxIntervalDays Effective max days between conversions.
     * @return lastConversionAt Unix timestamp of the last conversion (0 ⇒ never).
     */
    function getTreasuryConvertConfig()
        external
        view
        returns (
            LibVaipakam.TreasuryConvertTarget[] memory targets,
            uint256 usdThreshold,
            uint256 maxIntervalDays,
            uint256 lastConversionAt
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        targets = s.treasuryConvertTargets;
        usdThreshold = LibVaipakam.cfgTreasuryConvertUsdThreshold();
        maxIntervalDays = LibVaipakam.cfgTreasuryConvertMaxIntervalDays();
        lastConversionAt = s.treasuryLastConversionAt;
    }

    /// @notice Emitted on every change to the partial-liquidation close-factor cap.
    /// @custom:event-category informational/config
    event MaxPartialLiquidationCloseFactorBpsSet(uint16 newBps);

    /// @notice Partial-liquidation close-factor cap was set above 100%.
    /// @dev A fraction > 10_000 BPS has no semantic meaning — partial
    ///      liquidation can never swap more than the loan's remaining
    ///      collateral. Hard-rejected at the setter so the storage value
    ///      can be trusted unconditionally at
    ///      `RiskFacet.triggerPartialLiquidation`.
    error InvalidPartialLiqCloseFactorBps(uint256 bps);

    /**
     * @notice Set the per-call close-factor ceiling for partial liquidations.
     * @dev    ADMIN_ROLE-only. Used by `RiskFacet.triggerPartialLiquidation`
     *         to bound how aggressive a single partial swap may be.
     *
     *         Pass `0` to reset to the library default
     *         (`MAX_PARTIAL_LIQUIDATION_CLOSE_FACTOR_BPS_DEFAULT` = 10_000 =
     *         100%, i.e. no governance-imposed cap; the keeper still
     *         picks the smallest fraction that restores HF≥1). Pass any
     *         value in `(0, 10_000]` to tighten — e.g. 5_000 for Aave-
     *         style "max 50% per call". Values > 10_000 are rejected
     *         (a partial above 100% of remaining collateral is not a
     *         partial).
     * @param  newBps New close-factor cap in BPS (0 = reset to default).
     */
    function setMaxPartialLiquidationCloseFactorBps(uint16 newBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newBps > uint16(LibVaipakam.BASIS_POINTS)) {
            revert InvalidPartialLiqCloseFactorBps(newBps);
        }
        LibVaipakam.storageSlot().protocolCfg.maxPartialLiquidationCloseFactorBps = newBps;
        emit MaxPartialLiquidationCloseFactorBpsSet(newBps);
    }

    /// @notice Emitted whenever the per-tier LTV governance ceilings and
    ///         haircuts are updated via `setTierLtvParams`. Off-chain
    ///         monitoring watches this so a governance change is publicly
    ///         observable.
    /// @custom:event-category informational/config
    event TierLtvParamsSet(
        uint16 tier1CeilBps, uint16 tier1HaircutBps,
        uint16 tier2CeilBps, uint16 tier2HaircutBps,
        uint16 tier3CeilBps, uint16 tier3HaircutBps
    );

    /// @notice Per-tier LTV params validation errors.
    error TierLtvCeilZero(uint8 tier);
    error TierLtvCeilTooHigh(uint8 tier, uint16 ceilBps, uint256 maxBps);
    error TierLtvHaircutTooHigh(uint8 tier, uint16 haircutBps);
    error TierLtvCeilsNonMonotonic(uint16 tier1CeilBps, uint16 tier2CeilBps, uint16 tier3CeilBps);

    /// @notice Max haircut governance may configure (10pp = 1000 BPS).
    ///         A haircut larger than that would push the autonomous
    ///         cache so far below the peer reading that the gate becomes
    ///         vacuous; bounded here so a misfire can't lock borrowers
    ///         out via accidentally aggressive haircuts.
    uint16 internal constant TIER_LTV_HAIRCUT_CEIL_BPS = 1_000;

    /**
     * @notice Set every tier's GOVERNANCE CEILING and peer haircut
     *         atomically. Phase 7 of AutonomousLtvAndOracleFallback.md,
     *         reshaped by #3547.
     *
     * @dev    ADMIN_ROLE-only — TimelockController post-handover, so
     *         48h-gated. Atomic for all three tiers so the cross-tier
     *         ordering is never half-updated.
     *
     *         #3547 (owner decision 2026-11-11) — the ceiling is the most
     *         a tier's init LTV may ever be: a fresh peer reading replaces
     *         the tier default (`setTierMaxInitLtvBps`), lower or higher,
     *         and the result is clipped to this ceiling at every read
     *         (`LibVaipakam.effectiveTierMaxInitLtvBps`), so a lowered
     *         ceiling binds the next loan with no cache refresh. There is
     *         no floor: a peer reading below the old box floor is used.
     *
     *         Validation:
     *           - For each tier: `0 < ceil <= MAX_TIER_INIT_LTV_BPS_CEIL`
     *             (82%), the hard ceiling on every tier-LTV setter.
     *           - Haircut <= 1_000 BPS (10pp) per tier.
     *           - Ceilings non-decreasing by tier: `T1 <= T2 <= T3`
     *             (deeper liquidity never gets a lower ceiling).
     *
     *         Defaults (library constants used until governance
     *         overrides): ceilings 55% / 69% / 82%; haircuts 0 / 0 / 5pp.
     *
     *         A tier's `TierLtvParams` slot is "configured" iff its
     *         `ceilBps` is non-zero, which the `0 < ceil` check keeps true
     *         after any call.
     */
    function setTierLtvParams(
        uint16 tier1CeilBps, uint16 tier1HaircutBps,
        uint16 tier2CeilBps, uint16 tier2HaircutBps,
        uint16 tier3CeilBps, uint16 tier3HaircutBps
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _checkTierLtvParams(1, tier1CeilBps, tier1HaircutBps);
        _checkTierLtvParams(2, tier2CeilBps, tier2HaircutBps);
        _checkTierLtvParams(3, tier3CeilBps, tier3HaircutBps);
        if (tier1CeilBps > tier2CeilBps || tier2CeilBps > tier3CeilBps) {
            revert TierLtvCeilsNonMonotonic(tier1CeilBps, tier2CeilBps, tier3CeilBps);
        }

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.tierLtvParams[1] = LibVaipakam.TierLtvParams({
            retiredFloorBps: 0,
            ceilBps: tier1CeilBps,
            haircutBps: tier1HaircutBps
        });
        s.tierLtvParams[2] = LibVaipakam.TierLtvParams({
            retiredFloorBps: 0,
            ceilBps: tier2CeilBps,
            haircutBps: tier2HaircutBps
        });
        s.tierLtvParams[3] = LibVaipakam.TierLtvParams({
            retiredFloorBps: 0,
            ceilBps: tier3CeilBps,
            haircutBps: tier3HaircutBps
        });

        emit TierLtvParamsSet(
            tier1CeilBps, tier1HaircutBps,
            tier2CeilBps, tier2HaircutBps,
            tier3CeilBps, tier3HaircutBps
        );
    }

    /// @dev One tier's bounds for {setTierLtvParams}.
    function _checkTierLtvParams(uint8 tier, uint16 ceilBps, uint16 haircutBps) private pure {
        if (ceilBps == 0) revert TierLtvCeilZero(tier);
        if (ceilBps > LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL) {
            revert TierLtvCeilTooHigh(tier, ceilBps, LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL);
        }
        if (haircutBps > TIER_LTV_HAIRCUT_CEIL_BPS) revert TierLtvHaircutTooHigh(tier, haircutBps);
    }

    /// @notice Read every tier's effective governance ceiling and peer
    ///         haircut (governance override if set, library default
    ///         otherwise), for the protocol console and the audit
    ///         package's per-chain verification step. The tier DEFAULTS
    ///         are in {getDepthTierConfigBundle}; the value a loan uses
    ///         now is `OracleFacet.getEffectiveTierMaxInitLtvBps`.
    function getTierLtvParams()
        external
        view
        returns (
            uint16 tier1CeilBps, uint16 tier1HaircutBps,
            uint16 tier2CeilBps, uint16 tier2HaircutBps,
            uint16 tier3CeilBps, uint16 tier3HaircutBps
        )
    {
        tier1CeilBps = LibVaipakam.tierLtvCeilBps(1);
        tier1HaircutBps = LibVaipakam.tierLtvHaircutBps(1);
        tier2CeilBps = LibVaipakam.tierLtvCeilBps(2);
        tier2HaircutBps = LibVaipakam.tierLtvHaircutBps(2);
        tier3CeilBps = LibVaipakam.tierLtvCeilBps(3);
        tier3HaircutBps = LibVaipakam.tierLtvHaircutBps(3);
    }

    /// @notice Emitted on every change to the auto-pause window.
    /// @custom:event-category informational/config
    event AutoPauseDurationSet(uint32 newSeconds);
    /// @notice Auto-pause duration outside the [MIN, MAX] bounds.
    error InvalidAutoPauseDuration(uint32 provided, uint256 minSec, uint256 maxSec);

    /**
     * @notice Set the auto-pause window duration (seconds). Used by
     *         the off-chain anomaly watcher's `AdminFacet.autoPause`
     *         entry to freeze the protocol while humans investigate.
     * @dev ADMIN_ROLE-only. Bounded inside `[MIN_AUTO_PAUSE_SECONDS,
     *      MAX_AUTO_PAUSE_SECONDS]` (5 min – 2 hours) — floor
     *      prevents stealth-disable via "set to 0", ceiling caps
     *      a compromised-watcher worst case. Pass any value in the
     *      bounds; pass exactly 0 to reset to the library default
     *      (`AUTO_PAUSE_DURATION_DEFAULT = 1800` ≡ 30 min).
     * @param newSeconds New duration in seconds.
     */
    function setAutoPauseDurationSeconds(uint32 newSeconds)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        // 0 is a valid sentinel meaning "use library default" (the
        // accessor handles the fallback). Non-zero values must fall
        // inside the [MIN, MAX] bounds so a misfire can't disable
        // the safety net or set an indefinite freeze ceiling.
        if (
            newSeconds != 0 &&
            (
                uint256(newSeconds) < LibVaipakam.MIN_AUTO_PAUSE_SECONDS ||
                uint256(newSeconds) > LibVaipakam.MAX_AUTO_PAUSE_SECONDS
            )
        ) {
            revert InvalidAutoPauseDuration(
                newSeconds,
                LibVaipakam.MIN_AUTO_PAUSE_SECONDS,
                LibVaipakam.MAX_AUTO_PAUSE_SECONDS
            );
        }
        LibVaipakam.storageSlot().protocolCfg.autoPauseDurationSeconds =
            newSeconds;
        emit AutoPauseDurationSet(newSeconds);
    }

    /// @notice Emitted on every change to the offer-creation duration cap.
    /// @custom:event-category informational/config
    event MaxOfferDurationDaysSet(uint16 newDays);

    /// @notice #3242 — the cap on one wallet's open offers changed. `cap` is
    ///         the effective cap after the write (the default when zero was
    ///         written).
    /// @custom:event-category informational/config
    event MaxOpenOffersPerWalletSet(uint256 cap);

    /**
     * @notice #3242 — set the most offers one wallet may have open at once,
     *         every offer type counted. Zero restores the default
     *         ({LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_DEFAULT}).
     * @dev ADMIN_ROLE-only (the Timelock after handover). A non-zero value must
     *      lie in [{LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_FLOOR},
     *      {LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_CEIL}]. Checked when a
     *      wallet posts an offer: lowering it closes no offer already open.
     * @param cap The new cap; pass 0 to reset to the default.
     */
    function setMaxOpenOffersPerWallet(uint256 cap)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            cap != 0 &&
            (cap < LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_FLOOR ||
                cap > LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_CEIL)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("maxOpenOffersPerWallet"),
                cap,
                LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_FLOOR,
                LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_CEIL
            );
        }
        LibVaipakam.storageSlot().maxOpenOffersPerWallet = cap;
        emit MaxOpenOffersPerWalletSet(LibVaipakam.cfgMaxOpenOffersPerWallet());
    }

    /// @notice #3242 — the cap on one wallet's open offers in effect: the
    ///         governance value, or the default while unset.
    function getMaxOpenOffersPerWallet() external view returns (uint256) {
        return LibVaipakam.cfgMaxOpenOffersPerWallet();
    }
    /// @notice Max-offer-duration outside the [floor, ceil] bounds.
    error InvalidMaxOfferDurationDays(uint16 provided, uint256 floorDays, uint256 ceilDays);

    /**
     * @notice Update the maximum loan duration in days that
     *         `OfferFacet.createOffer` accepts (Findings 00025).
     * @dev ADMIN_ROLE-only. Bounded inside
     *      `[MIN_OFFER_DURATION_DAYS_FLOOR, MAX_OFFER_DURATION_DAYS_CEIL]`
     *      (7 days – 5 years) — the floor prevents an accidental
     *      "1 day max" lockout that would brick offer creation; the
     *      ceiling caps how far governance can stretch the
     *      `principal × rate × days / 365` interest formula's
     *      accuracy. Pass exactly 0 to reset to the library default
     *      (`MAX_OFFER_DURATION_DAYS_DEFAULT = 365` ≡ 1 year). Lower
     *      bound (1 day floor on every loan) is enforced separately
     *      at offer creation via the existing `durationDays == 0 →
     *      InvalidOfferType` check and is NOT governance-tunable.
     * @param newDays New maximum loan duration in days; pass 0 to
     *                reset to the library default.
     */
    function setMaxOfferDurationDays(uint16 newDays)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            newDays != 0 &&
            (
                newDays < LibVaipakam.MIN_OFFER_DURATION_DAYS_FLOOR ||
                newDays > LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL
            )
        ) {
            revert InvalidMaxOfferDurationDays(
                newDays,
                LibVaipakam.MIN_OFFER_DURATION_DAYS_FLOOR,
                LibVaipakam.MAX_OFFER_DURATION_DAYS_CEIL
            );
        }
        LibVaipakam.storageSlot().protocolCfg.maxOfferDurationDays = newDays;
        emit MaxOfferDurationDaysSet(newDays);
    }

    /// @notice T-032 — emitted on every change to the per-loan-side
    ///         notification fee. The value is a flat VPFI QUANTITY in wei
    ///         (1e18-scaled), NOT a numeraire figure: #1346 made this a
    ///         native-VPFI tariff with no oracle step and no numeraire
    ///         linkage. This notice
    ///         said "value in numeraire-units" until #1349.
    /// @dev    #1934 — the parameter was named `newFeeNumeraire1e18` until
    ///         the rename; the event signature and topic hash do not include
    ///         argument names, so positional and topic-based decoding are
    ///         unchanged.
    /// @param  newFeeVpfi1e18 The new fee, a VPFI quantity in wei.
    /// @custom:event-category informational/config
    event NotificationFeeSet(uint256 newFeeVpfi1e18);
    /// @notice T-032 — passed fee outside the [floor, ceil] bounds.
    error InvalidNotificationFee(
        uint256 provided,
        uint256 floor,
        uint256 ceil
    );

    /**
     * @notice Update the per-loan-side notification tariff, a flat amount
     *         in **native VPFI wei** (1e18 scaled). Billed from the user's
     *         vault on the FIRST PaidPush-tier notification fired by the
     *         off-chain watcher.
     * @dev ADMIN_ROLE-only. Bounded inside
     *      `[MIN_NOTIFICATION_FEE_FLOOR, MAX_NOTIFICATION_FEE_CEIL]`
     *      (0.1 – 50 VPFI). Floor prevents a misfire that sets the tariff
     *      to ~zero and starves the Push channel; ceiling caps the
     *      worst-case user bill if governance misfires upward. Pass
     *      exactly 0 to reset to the library default
     *      `NOTIFICATION_FEE_DEFAULT` (0.5 VPFI = `5e17`).
     *
     *      Recycling M1 (#1346): the tariff is a flat native-VPFI quantity
     *      — NOT a numeraire figure. There is no oracle conversion and no
     *      `VPFI_PER_ETH_FIXED_PHASE1` peg; the stored value IS the VPFI
     *      amount billed (the §14.2 conversion class is forbidden at
     *      launch). It has no numeraire linkage: it is a VPFI quantity,
     *      never a fiat-denominated value. The billed tariff moves into Diamond
     *      custody and credits the recycle bucket
     *      (`RecycleSource.NotificationFee`), never routed to treasury.
     * @param newFeeVpfi1e18 New per-loan-side tariff in native VPFI wei;
     *                  pass 0 to reset to the default.
     */
    function setNotificationFee(uint256 newFeeVpfi1e18)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            newFeeVpfi1e18 != 0 &&
            (
                newFeeVpfi1e18 < LibVaipakam.MIN_NOTIFICATION_FEE_FLOOR ||
                newFeeVpfi1e18 > LibVaipakam.MAX_NOTIFICATION_FEE_CEIL
            )
        ) {
            revert InvalidNotificationFee(
                newFeeVpfi1e18,
                LibVaipakam.MIN_NOTIFICATION_FEE_FLOOR,
                LibVaipakam.MAX_NOTIFICATION_FEE_CEIL
            );
        }
        LibVaipakam.storageSlot().protocolCfg.notificationFee = newFeeVpfi1e18;
        emit NotificationFeeSet(newFeeVpfi1e18);
    }

    /// @notice Emitted when the recycling governor's platform margin changes.
    /// @custom:event-category informational/config
    event RecycleMarginBpsSet(uint16 newMarginBps);

    error InvalidRecycleMarginBps(uint256 bps, uint256 maxAllowed);

    /// @notice #1347 (M2 PR-5a/5b) — emitted when the Full-tariff `K`
    ///         (LIF·year) coefficient changes.
    /// @custom:event-category informational/config
    event TariffKPerLifYearSet(uint256 newKPerLifYear);
    /// @notice #1347 (M2 PR-5a/5b) — emitted when the Full-tariff kill switch
    ///         is toggled.
    /// @custom:event-category informational/config
    event FeeEntitlementEnabledSet(bool enabled);

    /// @notice #1353 (M2 PR-5c) — emitted when the loan-side reward-cap haircut
    ///         `m_reward` (BPS) changes.
    /// @custom:event-category informational/config
    event RewardHaircutBpsSet(uint16 rewardHaircutBps);

    /// @notice #1351 (M2 PR-2) — emitted when the D1 share-of-pool reward cap
    ///         (BPS of a day's side-half claimable by one user on one side)
    ///         changes. Applies to days finalized AFTER this write.
    /// @custom:event-category informational/config
    event UserSideShareCapBpsSet(uint16 userSideShareCapBps);

    error InvalidTariffKPerLifYear(uint256 k, uint256 minAllowed, uint256 maxAllowed);
    error InvalidRewardHaircutBps(uint256 bps, uint256 maxAllowed);
    /// @notice #1351 — the D1 share cap is bounded on BOTH sides; `0` is
    ///         rejected so a stored `0` always means "never configured".
    error InvalidUserSideShareCapBps(
        uint256 bps,
        uint256 minAllowed,
        uint256 maxAllowed
    );

    /**
     * @notice Set the platform-retained recycling margin (bps) — the slight
     *         edge the VPFI recycling governor keeps from absorption before
     *         sizing the coupled reward budget (design
     *         `VpfiRecyclingBalanceGovernorDesign.md` §3.2).
     * @dev ADMIN_ROLE-only (behind the 48h timelock like every bounded knob).
     *      Bounded `[1, RECYCLE_MARGIN_MAX_BPS]` (0.01% – 25%). Pass exactly
     *      `0` to reset to `RECYCLE_MARGIN_DEFAULT_BPS` (5%) — `0` is the
     *      reset sentinel, so a literal 0% margin is expressed as `1` bp.
     * @param newMarginBps New margin in bps; `0` resets to default.
     */
    function setRecycleMarginBps(uint16 newMarginBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newMarginBps > LibVaipakam.RECYCLE_MARGIN_MAX_BPS) {
            revert InvalidRecycleMarginBps(
                newMarginBps,
                LibVaipakam.RECYCLE_MARGIN_MAX_BPS
            );
        }
        LibVaipakam.storageSlot().recycleMarginBps = newMarginBps;
        emit RecycleMarginBpsSet(newMarginBps);
    }

    /// @notice Read the effective recycling governor margin.
    /// @dev    #1956 — returned the retired ETH·day tariff `k` as a second value
    ///         until that knob was removed; the absorption coefficient is the
    ///         LIF·year `K` ({getTariffKPerLifYear}).
    /// @return marginBps Effective platform margin (bps).
    function getRecycleConfig() external view returns (uint256 marginBps) {
        return LibVaipakam.cfgRecycleMarginBps();
    }

    /**
     * @notice #1347 (M2 PR-5a/5b) — set the Full-tariff coefficient `K` in the
     *         LIF·year absorption formula `C* = baseLif_list × tYears × K`.
     * @dev    ADMIN_ROLE-only (TimelockController post-handover). Bounded
     *         `[TARIFF_K_PER_LIF_YEAR_MIN, TARIFF_K_PER_LIF_YEAR_MAX]`; pass
     *         exactly `0` to reset to `TARIFF_K_PER_LIF_YEAR_DEFAULT` (5e18).
     *         This is the LIF·year successor to the ETH·day knob, which was
     *         never wired and is removed (#1956; formula doc §F4, rev 14+).
     * @param  newKPerLifYear New `K`; `0` resets to default.
     */
    function setTariffKPerLifYear(uint256 newKPerLifYear)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            newKPerLifYear != 0 &&
            (
                newKPerLifYear < LibVaipakam.TARIFF_K_PER_LIF_YEAR_MIN ||
                newKPerLifYear > LibVaipakam.TARIFF_K_PER_LIF_YEAR_MAX
            )
        ) {
            revert InvalidTariffKPerLifYear(
                newKPerLifYear,
                LibVaipakam.TARIFF_K_PER_LIF_YEAR_MIN,
                LibVaipakam.TARIFF_K_PER_LIF_YEAR_MAX
            );
        }
        LibVaipakam.storageSlot().tariffKPerLifYear = newKPerLifYear;
        emit TariffKPerLifYearSet(newKPerLifYear);
    }

    /**
     * @notice #1347 (M2 PR-5a/5b) — flip the Full VPFI tariff kill switch.
     * @dev    ADMIN_ROLE-only (TimelockController post-handover). Ships DARK:
     *         the post-deploy default is `false`, under which every Full opt-in
     *         fails closed and no `C*` is pulled. **Do NOT enable on any deploy
     *         until the loan-side reward cap (PR-5c) and the settlement sweep
     *         honoring the lender Full stamp (PR-6) are live** — enabling
     *         earlier lets a Full loan pay `C*` for a discount the settlement
     *         path would not yet honor, and arms an uncapped loan-side reward.
     *
     *         Enabling is REJECTED on a non-canonical (mirror) VPFI chain: a
     *         `C*` absorbed there credits only that chain's mirror-local
     *         `recycleBucket`, which the Base reward governor cannot count or
     *         fund from until the cross-chain mesh is live — stranding the
     *         user's tariff outside the reward loop it is meant to fund (Codex
     *         #1366 r3 P2). Disabling (`false`) is always allowed.
     * @param  enabled New kill-switch state.
     */
    function setFeeEntitlementEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (enabled && !LibVaipakam.storageSlot().isCanonicalVpfiChain) {
            revert IVaipakamErrors.FeeEntitlementRequiresCanonicalVpfiChain();
        }
        LibVaipakam.storageSlot().feeEntitlementEnabled = enabled;
        emit FeeEntitlementEnabledSet(enabled);
    }

    /**
     * @notice #1353 (M2 PR-5c) — set the loan-side reward-cap haircut
     *         `m_reward` (BPS) in `loanSideRewardCapOpen = ½ × C* × (BPS −
     *         m_reward) / BPS`.
     * @dev    ADMIN_ROLE-only (TimelockController post-handover). Bounded
     *         `[0, REWARD_HAIRCUT_MAX_BPS]` (0–2000). **`0` is the RESET-to-
     *         default sentinel, NOT a literal 0% haircut:** per the rev-15
     *         parameter table ("0 ⇒ default 200"), {LibVaipakam.cfgRewardHaircutBps}
     *         maps a stored `0` back to {REWARD_HAIRCUT_DEFAULT_BPS} (200), the
     *         same zero-sentinel convention as every other `0 ⇒ default` knob.
     *         A literal 0% haircut is therefore not reachable through this knob
     *         (the 2% default is the effective floor). Because the loan-side cap
     *         is priced from the value STAMPED at each loan's open, a change here
     *         only affects loans originated AFTER it; open loans keep their
     *         `rewardHaircutBpsAtOpen`.
     * @param  newHaircutBps New `m_reward` (BPS); `0` resets to the 200-BPS default.
     */
    function setRewardHaircutBps(uint16 newHaircutBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newHaircutBps > LibVaipakam.REWARD_HAIRCUT_MAX_BPS) {
            revert InvalidRewardHaircutBps(
                newHaircutBps,
                LibVaipakam.REWARD_HAIRCUT_MAX_BPS
            );
        }
        LibVaipakam.storageSlot().rewardHaircutBps = newHaircutBps;
        emit RewardHaircutBpsSet(newHaircutBps);
    }

    /**
     * @notice #1351 (M2 PR-2) — set the D1 share-of-pool reward cap: the share
     *         of one day's side-half that a SINGLE user may take on a SINGLE
     *         side. `C[d] = sideHalf[d] × bps / BPS`.
     * @dev    ADMIN_ROLE-only (TimelockController post-handover). Bounded on
     *         BOTH sides — `[USER_SIDE_SHARE_CAP_MIN_BPS,
     *         USER_SIDE_SHARE_CAP_MAX_BPS]` (50–5000) — unlike the one-sided
     *         knobs above, and deliberately so: a near-zero share would throttle
     *         every honest claimant on a thin day, while an unbounded-high one
     *         would defeat the cap's anti-concentration purpose outright (at
     *         10_000 a single user could take an entire side-half).
     *
     *         **`0` is NOT accepted here.** Because the floor is 50, a stored
     *         `0` unambiguously means "never configured" and
     *         {LibVaipakam.cfgUserSideShareCapBps} maps it to the 2000-BPS
     *         default. That keeps "never set" distinguishable from a deliberate
     *         policy value — a 0 share would strand every claimant, so it must
     *         not be reachable by a single mistyped call.
     *
     *         Read at FINALIZE only. Days already finalized keep the `C` they
     *         were stamped with, so a retune here cannot retroactively reprice
     *         a past day's ceiling — it applies to days finalized after it.
     * @param  newShareCapBps New D1 share cap (BPS), in [50, 5000].
     */
    function setUserSideShareCapBps(uint16 newShareCapBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            newShareCapBps < LibVaipakam.USER_SIDE_SHARE_CAP_MIN_BPS ||
            newShareCapBps > LibVaipakam.USER_SIDE_SHARE_CAP_MAX_BPS
        ) {
            revert InvalidUserSideShareCapBps(
                newShareCapBps,
                LibVaipakam.USER_SIDE_SHARE_CAP_MIN_BPS,
                LibVaipakam.USER_SIDE_SHARE_CAP_MAX_BPS
            );
        }
        LibVaipakam.storageSlot().userSideShareCapBps = newShareCapBps;
        emit UserSideShareCapBpsSet(newShareCapBps);
    }

    /// @notice #1347 (M2 PR-5a/5b) + #1353 (PR-5c) — read the effective
    ///         fee-entitlement / reward-cap knobs in one RPC.
    /// @return enabled          Whether the Full VPFI tariff is enabled (DARK when false).
    /// @return kPerLifYear      Effective `K` (VPFI-1e18 per list-LIF-numeraire per year).
    /// @return rewardHaircutBps Effective loan-side reward-cap haircut `m_reward` (BPS).
    function getFeeEntitlementConfig()
        external
        view
        returns (bool enabled, uint256 kPerLifYear, uint256 rewardHaircutBps)
    {
        return (
            LibVaipakam.cfgFeeEntitlementEnabled(),
            LibVaipakam.cfgTariffKPerLifYear(),
            LibVaipakam.cfgRewardHaircutBps()
        );
    }

    /// @notice RL-4 (#1306) — emitted when the allocation-register keeper
    ///         weight changes.
    /// @custom:event-category informational/config
    event RecycleRegisterKeeperBpsSet(uint16 keeperBps);

    /// @notice RL-4 (#1306, ratified §10.3) — set the recycled-stream
    ///         allocation register's keeper-budget weight. `0` (deploy
    ///         default) keeps the register DORMANT — the whole residual
    ///         stays in the bucket, exactly today's ratified behaviour.
    ///         Bounded at 50%; the reserve weight is the implicit
    ///         complement, so the weights always sum to 10000. Deliberately
    ///         NOT a gauge: users never vote reward direction.
    function setRecycleRegisterKeeperBps(uint16 keeperBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (keeperBps > LibVaipakam.RECYCLE_REGISTER_KEEPER_MAX_BPS) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "recycleRegisterKeeperBps",
                keeperBps,
                0,
                LibVaipakam.RECYCLE_REGISTER_KEEPER_MAX_BPS
            );
        }
        LibVaipakam.storageSlot().recycleRegisterKeeperBps = keeperBps;
        emit RecycleRegisterKeeperBpsSet(keeperBps);
    }

    /// @notice RL-4 — register state: the keeper weight and the accumulated
    ///         keeper-gas budget ledger.
    function getRecycleRegisterState()
        external
        view
        returns (uint16 keeperBps, uint256 keeperBudget)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.recycleRegisterKeeperBps, s.recycleKeeperBudget);
    }

    /// @notice RL-3 (#1305) — emitted when the reward claim horizon knob
    ///         changes. `0` = feature dark.
    /// @custom:event-category informational/config
    event RewardClaimHorizonDaysSet(uint32 horizonDays);

    /// @notice RL-3 (#1305, ratified §10.2; Codex #1317 heartbeat model) —
    ///         set the post-claimability reward claim horizon `H` (days).
    ///         While `0` (deploy default) the feature is DARK: no clock
    ///         accrues, nothing expires. Bounded `[180, 1095]` so a horizon
    ///         can never be sprung on dormant claimants nor stretched into
    ///         an unbounded liability tail.
    ///
    ///         Once set, the permissionless sweep accrues per entry the time
    ///         during which it stayed CLAIM-EXECUTABLE, and an entry can be
    ///         removed only after it has accrued a full
    ///         `H + REWARD_CLAIM_HORIZON_NOTICE_DAYS` (H + 90) of such time —
    ///         the notice is served IN ADDITION to `H`, never within it.
    ///         Every non-zero (re)configuration advances a strictly-monotonic
    ///         epoch, so a dark reset or any retune (including a shortening)
    ///         caps every entry's accrual back to the horizon threshold and
    ///         forces the full 90-day executable notice to be re-earned under
    ///         the new configuration — a dormant claimant is never reaped
    ///         without a fresh funded notice after the rules change.
    function setRewardClaimHorizonDays(uint32 horizonDays)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            horizonDays != 0 &&
            (horizonDays < LibVaipakam.REWARD_CLAIM_HORIZON_MIN_DAYS ||
                horizonDays > LibVaipakam.REWARD_CLAIM_HORIZON_MAX_DAYS)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "rewardClaimHorizonDays",
                horizonDays,
                LibVaipakam.REWARD_CLAIM_HORIZON_MIN_DAYS,
                LibVaipakam.REWARD_CLAIM_HORIZON_MAX_DAYS
            );
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (horizonDays != 0) {
            // EVERY (re)configuration advances the horizon epoch so the
            // sweep re-earns a fresh executable notice under the new rules
            // (dark reset, lengthening, or shortening alike). The epoch is
            // STRICTLY MONOTONIC — normally the block timestamp, but bumped
            // to `prev + 1` when two reconfigurations land in the same block
            // — so every retune is distinguishable and a same-block double
            // retune can never leave an entry reconciled against a stale
            // epoch (Codex #1317 r9).
            uint64 nowTs = uint64(block.timestamp);
            s.rewardHorizonActivatedAt = nowTs > s.rewardHorizonActivatedAt
                ? nowTs
                : s.rewardHorizonActivatedAt + 1;
        }
        s.rewardClaimHorizonDays = horizonDays;
        emit RewardClaimHorizonDaysSet(horizonDays);
    }

    /// @notice RL-3 — the live claim-horizon knob (`0` = dark).
    function getRewardClaimHorizonDays() external view returns (uint32) {
        return LibVaipakam.storageSlot().rewardClaimHorizonDays;
    }

    /// @notice Governor PR-3a (#1217) — the recycle bucket's live ledger
    ///         balance (a slice of the Diamond's own VPFI balance; see
    ///         {LibVpfiRecycle}). Transparency read for #1218 metrics and
    ///         operator monitoring.
    /// @return VPFI wei currently labelled as recycled reward runway.
    function getRecycleBucket() external view returns (uint256) {
        return LibVaipakam.storageSlot().recycleBucket;
    }

    /// @notice Governor PR-3a (#1217) — VPFI wei credited to the recycle
    ///         bucket on schedule day `dayId` (the `credited[D]` series the
    ///         PR-3b trailing absorption average `Ā[D]` reads).
    /// @param  dayId Interaction-reward schedule day index (0 collects
    ///         pre-launch credits).
    /// @return VPFI wei credited on that day.
    function getRecycledCreditedByDay(uint256 dayId)
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().recycledCreditedByDay[dayId];
    }

    /// @notice #1222 M3 B1 — this chain's monotonic cumulative of every
    ///         recycle-bucket credit ever made locally (inflow counter; never
    ///         decrements on consume). The figure a mirror reports to Base
    ///         on each day-close so the per-chain availability ledger
    ///         self-heals across missed reports.
    function getRecycleCreditedCumulative() external view returns (uint256) {
        return LibVaipakam.storageSlot().recycleCreditedCumulative;
    }

    // #1222 M3 B2-a — the two-pass funding transparency reads
    // (`getChainDayRecycledFunding` / `getChainOutstandingRecycledCommit`)
    // live on {RewardAggregatorFacet} next to `getDayPoolStamp`: they are
    // Base-side finalization records, and ConfigFacet sits at the EIP-170
    // ceiling.
    //
    // #1222 M3 B3 — for the same two reasons, `getChainRecycledLedger` and
    // `getChainDailyRecycledCredit` MOVED to {RewardAggregatorFacet} in this
    // slice: B3 gave the availability figure a third input (the released
    // commitments), which tipped this facet 70 bytes over EIP-170, and the
    // whole per-chain mesh ledger now reads from one facet.

    /**
     * @notice T-032 / Recycling M1 (#1346) — read the live notification-
     *         tariff config in one RPC. Frontend reads this to render the
     *         cost disclosure on the subscription opt-in UI.
     * @return feeVpfi1e18 Resolved flat tariff in native VPFI wei —
     *                     either the storage override or the library
     *                     default (0.5 VPFI). A quantity, not a numeraire
     *                     figure — no oracle conversion.
     * @return feesAccrued Cumulative VPFI billed via `markNotifBilled`
     *                     since deploy (now recycled into the bucket, not
     *                     paid to treasury). Operator monitors for
     *                     anomalies.
     */
    function getNotificationFeeConfig()
        external
        view
        returns (uint256 feeVpfi1e18, uint256 feesAccrued)
    {
        feeVpfi1e18 = LibVaipakam.cfgNotificationFee();
        feesAccrued = LibVaipakam.storageSlot().notificationFeesAccrued;
    }

    /**
     * @notice Update the liquidation-path risk knobs atomically.
     * @param handlingFeeBps Treasury cut on successful DEX liquidation (default 200 ≡ 2%).
     * @param maxSlippageBps Ceiling on 0x slippage before falling back (default 600 ≡ 6%).
     * @param maxIncentiveBps Cap on dynamic liquidator incentive (default 300 ≡ 3%).
     * @dev ADMIN_ROLE-only. Pass `0` to reset any individual field.
     */
    function setLiquidationConfig(
        uint16 handlingFeeBps,
        uint16 maxSlippageBps,
        uint16 maxIncentiveBps
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (handlingFeeBps > MAX_FEE_BPS) revert InvalidFeeBps(handlingFeeBps, MAX_FEE_BPS);
        if (maxSlippageBps > MAX_SLIPPAGE_BPS) revert InvalidSlippageBps(maxSlippageBps, MAX_SLIPPAGE_BPS);
        if (maxIncentiveBps > MAX_INCENTIVE_BPS) revert InvalidIncentiveBps(maxIncentiveBps, MAX_INCENTIVE_BPS);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.liquidationHandlingFeeBps = handlingFeeBps;
        c.maxLiquidationSlippageBps = maxSlippageBps;
        c.maxLiquidatorIncentiveBps = maxIncentiveBps;
        emit LiquidationConfigSet(handlingFeeBps, maxSlippageBps, maxIncentiveBps);
    }

    /**
     * @notice T-090 — Set the borrower-initiated swap-to-repay slippage
     *         ceiling (BPS). Sibling to `setLiquidationConfig`'s
     *         `maxSlippageBps`. Pass `0` to reset to the protocol default
     *         (`MAX_SWAP_TO_REPAY_SLIPPAGE_BPS` = 300 = 3%).
     * @dev ADMIN_ROLE-only. Bounded by `MAX_SLIPPAGE_BPS` (2500 = 25%) —
     *      the same upper bound that guards `setLiquidationConfig`'s
     *      slippage knob. The default (300 = 3%) is intentionally tighter
     *      than the liquidation cap (600 = 6%) because the borrower is
     *      not on an adversarial clock and can wait for better price
     *      action. Operators tuning above the default should consider
     *      the borrower-protection consequence: each BPS raised lets a
     *      worse DEX quote slip past the diamond's pre-flight check.
     * @param maxSlippageBps The new max swap-to-repay slippage in BPS.
     */
    function setMaxSwapToRepaySlippageBps(uint16 maxSlippageBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (maxSlippageBps > MAX_SLIPPAGE_BPS) revert InvalidSlippageBps(maxSlippageBps, MAX_SLIPPAGE_BPS);
        LibVaipakam.storageSlot().protocolCfg.maxSwapToRepaySlippageBps = maxSlippageBps;
        emit MaxSwapToRepaySlippageBpsSet(maxSlippageBps);
    }

    /**
     * @notice T-090 — Read the configured swap-to-repay slippage ceiling
     *         (BPS). Returns the default (300) when the storage value is
     *         the zero sentinel.
     */
    function getMaxSwapToRepaySlippageBps() external view returns (uint256) {
        return LibVaipakam.cfgMaxSwapToRepaySlippageBps();
    }

    /**
     * @notice Update the volatility-fallback LTV threshold and rental buffer.
     * @param volatilityLtvThresholdBps LTV above which the loan falls back
     *        to the snapshot settlement (default 11000 ≡ 110%). Must be
     *        strictly greater than 10_000 BPS — a threshold at or below
     *        100% LTV would trigger fallback on every healthy loan.
     * @param rentalBufferBps Safety buffer on NFT rental prepay (default 500 ≡ 5%).
     * @dev ADMIN_ROLE-only. Pass `0` for `volatilityLtvThresholdBps` to
     *      reset to the default (the > 10_000 check is skipped on 0).
     */
    function setRiskConfig(uint16 volatilityLtvThresholdBps, uint16 rentalBufferBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (volatilityLtvThresholdBps != 0 && volatilityLtvThresholdBps <= uint16(LibVaipakam.BASIS_POINTS)) {
            revert InvalidVolatilityLtvBps(volatilityLtvThresholdBps);
        }
        if (rentalBufferBps > MAX_RENTAL_BUFFER_BPS) revert InvalidRentalBufferBps(rentalBufferBps);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.volatilityLtvThresholdBps = volatilityLtvThresholdBps;
        c.rentalBufferBps = rentalBufferBps;
        emit RiskConfigSet(volatilityLtvThresholdBps, rentalBufferBps);
    }

    // #687-B: setStakingApr was removed with the 5% VPFI staking yield.

    /**
     * @notice Update all four VPFI discount tier thresholds atomically.
     * @param t1 T1 minimum (default 100e18). Must be strictly less than `t2`.
     * @param t2 T2 minimum (default 1_000e18). Must be strictly less than `t3`.
     * @param t3 T3 minimum (default 5_000e18). Must be ≤ `t4`.
     * @param t4 T4 minimum-exclusive threshold (default 20_000e18).
     * @dev ADMIN_ROLE-only. Pass `0` in any slot to reset that slot to
     *      its default (and the monotonicity check is evaluated on the
     *      RESOLVED effective values, not the raw zero inputs).
     */
    function setVpfiTierThresholds(uint256 t1, uint256 t2, uint256 t3, uint256 t4)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint256 e1 = t1 == 0 ? LibVaipakam.VPFI_TIER1_MIN : t1;
        uint256 e2 = t2 == 0 ? LibVaipakam.VPFI_TIER2_MIN : t2;
        uint256 e3 = t3 == 0 ? LibVaipakam.VPFI_TIER3_MIN : t3;
        uint256 e4 = t4 == 0 ? LibVaipakam.VPFI_TIER4_THRESHOLD : t4;
        if (!(e1 < e2 && e2 < e3 && e3 <= e4)) {
            revert NonMonotoneTierThresholds(e1, e2, e3, e4);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ProtocolConfig storage c = s.protocolCfg;
        c.vpfiTier1Min = t1;
        c.vpfiTier2Min = t2;
        c.vpfiTier3Min = t3;
        c.vpfiTier4Threshold = t4;
        _bumpTierTableVersion(s);
        emit VpfiTierThresholdsSet(t1, t2, t3, t4);
    }

    /**
     * @notice Update all four VPFI discount tier BPS atomically.
     * @param t1 T1 discount (default 1000 ≡ 10%).
     * @param t2 T2 discount (default 1500 ≡ 15%).
     * @param t3 T3 discount (default 2000 ≡ 20%).
     * @param t4 T4 discount (default 2400 ≡ 24%).
     * @dev ADMIN_ROLE-only. Pass `0` to reset a slot. Effective values
     *      (override or default) must be monotone non-decreasing across
     *      tiers — T4 ≥ T3 ≥ T2 ≥ T1 — otherwise a higher-balance user
     *      could receive a smaller discount than a lower-balance one.
     *      Each BPS is capped at {MAX_DISCOUNT_BPS} (90%).
     */
    function setVpfiTierDiscountBps(uint16 t1, uint16 t2, uint16 t3, uint16 t4)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (t1 > MAX_DISCOUNT_BPS) revert DiscountBpsTooHigh(t1, MAX_DISCOUNT_BPS);
        if (t2 > MAX_DISCOUNT_BPS) revert DiscountBpsTooHigh(t2, MAX_DISCOUNT_BPS);
        if (t3 > MAX_DISCOUNT_BPS) revert DiscountBpsTooHigh(t3, MAX_DISCOUNT_BPS);
        if (t4 > MAX_DISCOUNT_BPS) revert DiscountBpsTooHigh(t4, MAX_DISCOUNT_BPS);
        uint16 e1 = t1 == 0 ? uint16(LibVaipakam.VPFI_TIER1_DISCOUNT_BPS) : t1;
        uint16 e2 = t2 == 0 ? uint16(LibVaipakam.VPFI_TIER2_DISCOUNT_BPS) : t2;
        uint16 e3 = t3 == 0 ? uint16(LibVaipakam.VPFI_TIER3_DISCOUNT_BPS) : t3;
        uint16 e4 = t4 == 0 ? uint16(LibVaipakam.VPFI_TIER4_DISCOUNT_BPS) : t4;
        if (!(e1 <= e2 && e2 <= e3 && e3 <= e4)) {
            revert NonMonotoneTierDiscounts(e1, e2, e3, e4);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ProtocolConfig storage c = s.protocolCfg;
        c.vpfiTier1DiscountBps = t1;
        c.vpfiTier2DiscountBps = t2;
        c.vpfiTier3DiscountBps = t3;
        c.vpfiTier4DiscountBps = t4;
        _bumpTierTableVersion(s);
        emit VpfiTierDiscountsSet(t1, t2, t3, t4);
    }

    /// @dev T-087 Sub 1.C round-2 P1 — single shared helper for the
    ///      tier-table-version bump + emit. Carving the
    ///      bump-emit pair into a private function rather than
    ///      duplicating the two statements in both setters keeps
    ///      `ConfigFacet` under the EIP-170 24,576-byte ceiling
    ///      (every additional emit inlines ~30 bytes per call
    ///      site). Both `setVpfiTierThresholds` and
    ///      `setVpfiTierDiscountBps` call this AFTER updating their
    ///      respective fields so the new version is associated
    ///      with the post-mutation table state.
    function _bumpTierTableVersion(LibVaipakam.Storage storage s) private {
        unchecked { s.tierTableVersion += 1; }
        emit TierTableVersionBumped(s.tierTableVersion);
    }

    /**
     * @notice Update the fallback-path settlement split (README §7).
     * @param lenderBonusBps Lender bonus share on the fallback path, in
     *        BPS of principal. Default 300 ≡ 3%. Pass `0` to reset.
     * @param treasuryBps    Treasury share on the fallback path, in BPS
     *        of principal. Default 200 ≡ 2%. Pass `0` to reset.
     * @dev ADMIN_ROLE-only. Each leg is capped at {MAX_FALLBACK_BPS}
     *      (10%); combined at {MAX_FALLBACK_COMBINED_BPS} (15%). The
     *      borrower's residual equity must stay meaningful even under
     *      the most adverse governance setting.
     *
     *      Prospective semantics: `LoanFacet.initiateLoan` snapshots the
     *      effective values at creation time onto `Loan.fallbackLender
     *      BonusBpsAtInit` / `fallbackTreasuryBpsAtInit`, and
     *      `LibFallback.computeFallbackEntitlements` reads from the
     *      snapshot — governance changes never retroactively alter the
     *      dual-consent offer contract.
     */
    function setFallbackSplit(uint16 lenderBonusBps, uint16 treasuryBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        // Resolve zero-as-default for the bounds check so the monotonicity
        // and combined-cap rules apply to what callers WILL see, not to
        // the raw zero input.
        uint16 e1 = lenderBonusBps == 0
            ? uint16(LibVaipakam.FALLBACK_LENDER_BONUS_BPS)
            : lenderBonusBps;
        uint16 e2 = treasuryBps == 0
            ? uint16(LibVaipakam.FALLBACK_TREASURY_BPS)
            : treasuryBps;
        if (e1 > MAX_FALLBACK_BPS || e2 > MAX_FALLBACK_BPS) {
            revert FallbackSplitTooHigh(e1, e2, MAX_FALLBACK_BPS);
        }
        uint256 combined = uint256(e1) + uint256(e2);
        if (combined > MAX_FALLBACK_COMBINED_BPS) {
            revert FallbackSplitCombinedTooHigh(combined, MAX_FALLBACK_COMBINED_BPS);
        }
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.fallbackLenderBonusBps = lenderBonusBps;
        c.fallbackTreasuryBps = treasuryBps;
        emit FallbackSplitSet(lenderBonusBps, treasuryBps);
    }

    /// ─── Matching kill-switch ───────────────────────────────────────
    /// Ranged offers are always on: every Phase 2 offer is canonically a
    /// range, so there is no create-time range flag (the three range
    /// master flags were retired in #2812, owner decision 2026-10-25).
    /// Matching is the gated operation, and this flag is its lever.

    /// @notice Toggle the order matcher and multi-fill. While false (the
    ///         fresh-deploy default), `matchOffers` / `matchSignedOffer` /
    ///         `matchIntent` refuse with `FunctionDisabled(3)` (`previewMatch` /
    ///         `previewIntent` report `MatcherDisabled`) and an accepted offer is
    ///         single-fill, whatever range capacity it has left. While true,
    ///         a ranged offer can be filled across several matches.
    function setPartialFillEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().protocolCfg.partialFillEnabled = enabled;
        emit PartialFillEnabledSet(enabled);
    }

    // T-092 (#508) — auto-lifecycle admin kill switches live on
    // AdminFacet (not here) so ConfigFacet stays under EIP-170.
    // See AdminFacet.setAutoLendEnabled / setAutoRefinanceEnabled /
    // setAutoExtendEnabled.

    /// ─── Depth-tiered LTV (Piece B) — governance globals ────────────
    /// See docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md
    /// §4.2-§4.3. All ADMIN_ROLE-gated (→ Timelock post-handover),
    /// `0 ⇒ library default`, bounded so a hostile / fat-fingered vote
    /// can't push a value to a degenerate setting. The on-chain
    /// `getLiquidityTier` *is* the per-asset authority — there is no
    /// per-asset allowlist here; the only per-asset lever stays
    /// `AdminFacet.pauseAsset` / blacklist.

    /// @custom:event-category informational/config
    event DepthTieredLtvEnabledSet(bool enabled);
    /// @custom:event-category informational/config
    event LiquiditySlippageBpsSet(uint16 newBps);
    /// @custom:event-category informational/config
    event TwapGuardSet(uint32 windowSec, uint16 consistencyBps);
    /// @custom:event-category informational/config
    event LiquidityTierSizesSet(uint64 floorPad, uint64 tier1Pad, uint64 tier2Pad, uint64 tier3Pad);
    /// @custom:event-category informational/config
    event TierMaxInitLtvBpsSet(uint16 tier1, uint16 tier2, uint16 tier3);
    /// @custom:event-category informational/config
    event PaaAssetsSet(uint256 count);
    /// @notice Emitted when the off-chain liquidity-confidence relay
    ///         (`KEEPER_ROLE`) re-rates an asset. `oldTier` is the
    ///         pre-write value (0 ⇒ never set; the consumer's
    ///         `effectiveTier = min(getLiquidityTier, keeperTier)`
    ///         then reads the on-chain ceiling alone). `newTier` is
    ///         1..3 (the setter rejects `0` and `> MAX_LIQUIDITY_TIER`).
    ///         Carrying the prior value lets an auditor / indexer
    ///         reconstruct the demote / promote sequence from events
    ///         alone, without replaying storage reads per emit.
    /// @custom:event-category informational/config
    event KeeperTierSet(address indexed asset, uint8 oldTier, uint8 newTier);

    /// @notice Master kill-switch for the depth-tiered init-LTV cap.
    ///         Default `false` — the loan-init gate stays exactly
    ///         today's `HF ≥ 1.5` (everyone effectively Tier 1 ≈ 53%);
    ///         `getLiquidityTier` still computes the real tier for the
    ///         keeper / UI. Flip on per chain *only after* that chain's
    ///         slippage census + the audit (§4.4 step 6).
    function setDepthTieredLtvEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        // #2747 — switching on needs a quote asset other than WETH, or every
        // WETH-collateral loan resolves to tier 0 and is refused. Only an
        // unconfigured (empty) list can fail here: `setPaaAssets` never
        // writes a list without one. Switching off is never refused.
        if (enabled) LibVaipakam.assertPaaHasNonWethQuote();
        LibVaipakam.storageSlot().protocolCfg.depthTieredLtvEnabled = enabled;
        emit DepthTieredLtvEnabledSet(enabled);
    }

    /// @custom:event-category informational/config
    event RiskAccessGateEnabledSet(bool enabled);

    /// @notice Master kill-switch for the #671 progressive risk-access gate.
    ///         Default `false` — every gate site (create / accept / match /
    ///         refinance / obligation-transfer) no-ops, so the protocol behaves
    ///         exactly as before. Flip on per chain ONLY after that chain's
    ///         liquidity census, mirroring the {setDepthTieredLtvEnabled}
    ///         rollout. The flag lives at the `Storage` tail (NOT in
    ///         `protocolCfg`) so applying #671 as a diamond upgrade can't shift
    ///         a pre-existing slot.
    function setRiskAccessGateEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().riskAccessGateEnabled = enabled;
        emit RiskAccessGateEnabledSet(enabled);
    }

    /// ─── FlashLoanLiquidationPath.md — discount-path governance ──────

    /// @notice Emitted on every flip of the discount-path master flag.
    /// @custom:event-category informational/config
    event DiscountPathEnabledSet(bool enabled);

    /// @notice Emitted on every update of the per-tier liquidator
    ///         discount values. Off-chain monitoring watches this so a
    ///         governance change is publicly observable; the keeper
    ///         bot also re-reads the values from this event so its
    ///         simulation math tracks the on-chain config without an
    ///         extra view call per loan.
    /// @custom:event-category informational/config
    event TierLiqDiscountBpsSet(
        uint16 tier1Bps,
        uint16 tier2Bps,
        uint16 tier3Bps
    );

    /// @notice Per-tier discount out of its per-tier safety box.
    error TierLiqDiscountOutOfRange(
        uint8 tier,
        uint16 valueBps,
        uint16 floorBps,
        uint16 ceilBps
    );

    /// @notice Cross-tier monotonic invariant violated. Tier 1 (thinnest)
    ///         must carry a discount ≥ Tier 2 ≥ Tier 3 (deepest) — same
    ///         "thinner tier = wider discount" ordering as the bounds.
    error TierLiqDiscountNonMonotonic(
        uint16 tier1Bps,
        uint16 tier2Bps,
        uint16 tier3Bps
    );

    /**
     * @notice Master kill-switch for the flash-loan /
     *         liquidator-buys-at-discount liquidation path
     *         (`RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted`). Default
     *         `false` ⇒ the entry point reverts immediately so a
     *         fresh deploy never exposes the path before its per-chain
     *         audit + risk-committee sign-off.
     *
     * @dev    Independent of `depthTieredLtvEnabled` — the two flags
     *         gate different mechanics and may be flipped on
     *         independently per chain (e.g. discount-path active while
     *         autonomous-LTV is still in census-only mode). ADMIN_ROLE
     *         pre-handover; TimelockController-gated 48h post-handover.
     */
    function setDiscountPathEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().protocolCfg.discountPathEnabled = enabled;
        emit DiscountPathEnabledSet(enabled);
    }

    /**
     * @notice Set the per-tier liquidator-discount values (BPS) for
     *         all three tiers atomically. Phase 8 of
     *         `FlashLoanLiquidationPath.md`.
     *
     * @dev    ADMIN_ROLE-only — TimelockController post-handover.
     *         Atomic over all three tiers so governance can never
     *         leave the protocol with a half-updated config that
     *         temporarily breaks the cross-tier monotonic invariant
     *         (`T1 ≥ T2 ≥ T3`).
     *
     *         Validation:
     *           - Per tier `value ∈ [floor, ceil]` from the
     *             `tierLiqDiscountBoundsBps` library accessor.
     *           - Cross-tier monotonic `T1 ≥ T2 ≥ T3` (thinner tier
     *             = wider discount). The library defaults (770 / 600
     *             / 500) satisfy this trivially.
     *
     *         Each tier slot in `ProtocolConfig` is interpreted as:
     *           value == 0  ⇒ use library default
     *           value != 0  ⇒ governance override
     *         A governance write of zero would effectively "clear back
     *         to default" — allowed by passing 0 for that tier (the
     *         per-tier floor check is skipped when value == 0). Doing
     *         so for all three tiers reverts via the monotonic check
     *         when the resulting library defaults are skewed; in
     *         practice governance either writes all three non-zero
     *         (atomic override) or never calls this setter.
     *
     *         #910 — a loan's discount is stamped when it starts
     *         (`Loan.liqDiscountBpsAtInit`), so a change here applies to
     *         loans opened after it and never re-prices an open loan.
     *
     * @param  tier1Bps Discount for Tier 1 (thinnest qualifying tier).
     * @param  tier2Bps Discount for Tier 2.
     * @param  tier3Bps Discount for Tier 3 (deepest).
     */
    function setTierLiqDiscountBps(
        uint16 tier1Bps,
        uint16 tier2Bps,
        uint16 tier3Bps
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        // Per-tier safety-box check. Zero is a valid sentinel meaning
        // "clear back to library default" — skip the floor check for
        // it; the `effectiveTierLiqDiscountBps` read fills in the
        // default at consumer-side.
        (uint16 t1Floor, uint16 t1Ceil) = LibVaipakam.tierLiqDiscountBoundsBps(1);
        if (tier1Bps != 0 && (tier1Bps < t1Floor || tier1Bps > t1Ceil)) {
            revert TierLiqDiscountOutOfRange(1, tier1Bps, t1Floor, t1Ceil);
        }
        (uint16 t2Floor, uint16 t2Ceil) = LibVaipakam.tierLiqDiscountBoundsBps(2);
        if (tier2Bps != 0 && (tier2Bps < t2Floor || tier2Bps > t2Ceil)) {
            revert TierLiqDiscountOutOfRange(2, tier2Bps, t2Floor, t2Ceil);
        }
        (uint16 t3Floor, uint16 t3Ceil) = LibVaipakam.tierLiqDiscountBoundsBps(3);
        if (tier3Bps != 0 && (tier3Bps < t3Floor || tier3Bps > t3Ceil)) {
            revert TierLiqDiscountOutOfRange(3, tier3Bps, t3Floor, t3Ceil);
        }

        // Cross-tier monotonic invariant — applied to the EFFECTIVE
        // values (zero falls through to the library default) so a
        // partial-override write can't accidentally invert the
        // ordering. E.g. writing (0, 0, 700) with library defaults
        // (770, 600, 500) yields effective (770, 600, 700) which
        // violates T2 ≥ T3 and reverts here.
        uint16 t1Eff = tier1Bps != 0 ? tier1Bps : LibVaipakam.TIER1_LIQ_DISCOUNT_DEFAULT_BPS;
        uint16 t2Eff = tier2Bps != 0 ? tier2Bps : LibVaipakam.TIER2_LIQ_DISCOUNT_DEFAULT_BPS;
        uint16 t3Eff = tier3Bps != 0 ? tier3Bps : LibVaipakam.TIER3_LIQ_DISCOUNT_DEFAULT_BPS;
        if (t1Eff < t2Eff || t2Eff < t3Eff) {
            revert TierLiqDiscountNonMonotonic(t1Eff, t2Eff, t3Eff);
        }

        LibVaipakam.ProtocolConfig storage cfg = LibVaipakam.storageSlot().protocolCfg;
        cfg.tier1LiqDiscountBps = tier1Bps;
        cfg.tier2LiqDiscountBps = tier2Bps;
        cfg.tier3LiqDiscountBps = tier3Bps;

        emit TierLiqDiscountBpsSet(tier1Bps, tier2Bps, tier3Bps);
    }

    /// @notice Read the effective per-tier discount values (governance
    ///         override if set, library default otherwise). Single-
    ///         call view for the protocol-console + audit-package
    ///         per-chain verification step.
    function getTierLiqDiscountBps()
        external
        view
        returns (uint16 tier1Bps, uint16 tier2Bps, uint16 tier3Bps)
    {
        tier1Bps = LibVaipakam.effectiveTierLiqDiscountBps(1);
        tier2Bps = LibVaipakam.effectiveTierLiqDiscountBps(2);
        tier3Bps = LibVaipakam.effectiveTierLiqDiscountBps(3);
    }

    /// @notice Set the slippage bound (bps) a simulated fixed-size swap
    ///         must clear to count toward a tier. Pass `0` to reset to
    ///         the library default (`LIQUIDITY_SLIPPAGE_BPS_DEFAULT` =
    ///         200 ≡ 2%); non-zero values must fall inside
    ///         `[MIN_LIQUIDITY_SLIPPAGE_BPS, MAX_LIQUIDITY_SLIPPAGE_BPS]`
    ///         (0.25% – 10%).
    function setLiquiditySlippageBps(uint16 newBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            newBps != 0 &&
            (
                uint256(newBps) < LibVaipakam.MIN_LIQUIDITY_SLIPPAGE_BPS ||
                uint256(newBps) > LibVaipakam.MAX_LIQUIDITY_SLIPPAGE_BPS
            )
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "liquiditySlippageBps",
                uint256(newBps),
                LibVaipakam.MIN_LIQUIDITY_SLIPPAGE_BPS,
                LibVaipakam.MAX_LIQUIDITY_SLIPPAGE_BPS
            );
        }
        LibVaipakam.storageSlot().protocolCfg.liquiditySlippageBps = newBps;
        emit LiquiditySlippageBpsSet(newBps);
    }

    /// @notice Set the pool spot-vs-own-TWAP manipulation guard — the
    ///         observation `windowSec` and the agreement `consistencyBps`
    ///         band — in one atomic call. Either field `0` ⇒ its library
    ///         default (`TWAP_WINDOW_SEC_DEFAULT` = 30 min /
    ///         `TWAP_CONSISTENCY_BPS_DEFAULT` = 300 ≡ 3%); non-zero must
    ///         fall inside `[MIN_TWAP_WINDOW_SEC, MAX_TWAP_WINDOW_SEC]`
    ///         (5 min – 1 day) and `[MIN_TWAP_CONSISTENCY_BPS,
    ///         MAX_TWAP_CONSISTENCY_BPS]` (0.5% – 10%) respectively.
    function setTwapGuard(uint32 windowSec, uint16 consistencyBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            windowSec != 0 &&
            (
                uint256(windowSec) < LibVaipakam.MIN_TWAP_WINDOW_SEC ||
                uint256(windowSec) > LibVaipakam.MAX_TWAP_WINDOW_SEC
            )
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "twapWindowSec",
                uint256(windowSec),
                LibVaipakam.MIN_TWAP_WINDOW_SEC,
                LibVaipakam.MAX_TWAP_WINDOW_SEC
            );
        }
        if (
            consistencyBps != 0 &&
            (
                uint256(consistencyBps) < LibVaipakam.MIN_TWAP_CONSISTENCY_BPS ||
                uint256(consistencyBps) > LibVaipakam.MAX_TWAP_CONSISTENCY_BPS
            )
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "twapConsistencyBps",
                uint256(consistencyBps),
                LibVaipakam.MIN_TWAP_CONSISTENCY_BPS,
                LibVaipakam.MAX_TWAP_CONSISTENCY_BPS
            );
        }
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.twapWindowSec = windowSec;
        c.twapConsistencyBps = consistencyBps;
        emit TwapGuardSet(windowSec, consistencyBps);
    }

    /// @notice Set the simulated-swap test sizes for the binary `Liquid`
    ///         floor and the three graded tiers, each in PAD × 1e6 units
    ///         (so `5_000e6` ≡ "5,000 PAD" — USD on the retail deploy;
    ///         see {LibVaipakam.effectivePadSymbol}). Any field `0` ⇒ its
    ///         library default (5k / 50k / 500k / 5M PAD). On the
    ///         *effective* (post-default) values the setter enforces
    ///         `floor ≤ tier1 ≤ tier2 ≤ tier3` and each ≥
    ///         `MIN_TIER_SIZE_PAD` (1,000 PAD) — so an all-zero call is
    ///         a clean "reset to defaults".
    function setLiquidityTierSizes(
        uint64 floorPad,
        uint64 tier1Pad,
        uint64 tier2Pad,
        uint64 tier3Pad
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        uint256 f = floorPad == 0 ? LibVaipakam.FLOOR_SIZE_PAD_DEFAULT : uint256(floorPad);
        uint256 t1 = tier1Pad == 0 ? LibVaipakam.TIER1_SIZE_PAD_DEFAULT : uint256(tier1Pad);
        uint256 t2 = tier2Pad == 0 ? LibVaipakam.TIER2_SIZE_PAD_DEFAULT : uint256(tier2Pad);
        uint256 t3 = tier3Pad == 0 ? LibVaipakam.TIER3_SIZE_PAD_DEFAULT : uint256(tier3Pad);
        uint256 minPad = LibVaipakam.MIN_TIER_SIZE_PAD;
        if (f < minPad) revert TierSizeTooSmall(f, minPad);
        if (!(f <= t1 && t1 <= t2 && t2 <= t3)) revert NonMonotoneTierSizes(f, t1, t2, t3);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.floorSizePad = floorPad;
        c.tier1SizePad = tier1Pad;
        c.tier2SizePad = tier2Pad;
        c.tier3SizePad = tier3Pad;
        emit LiquidityTierSizesSet(floorPad, tier1Pad, tier2Pad, tier3Pad);
    }

    /// @notice Set each tier's DEFAULT init-LTV (bps). Any field `0`
    ///         ⇒ its library default (5000 / 6000 / 6500). On the
    ///         *effective* values: `tier1 ≤ tier2 ≤ tier3` and each ≤
    ///         `MAX_TIER_INIT_LTV_BPS_CEIL` (8200 ≡ 82%). When
    ///         `depthTieredLtvEnabled`, loan-init caps the LTV at
    ///         `min(assetRiskParams.loanInitMaxLtvBps,
    ///         effectiveTierMaxInitLtvBps(effectiveTier))`.
    ///
    ///         #3547 (owner decision 2026-11-11) — the default applies
    ///         while there is no usable peer reading (none yet, paused, or
    ///         over 14 days old); a usable reading replaces it, lower or
    ///         higher. Either way the tier's governance ceiling
    ///         (`setTierLtvParams`) bounds the result, so a default set
    ///         above the ceiling reads as the ceiling.
    function setTierMaxInitLtvBps(uint16 tier1, uint16 tier2, uint16 tier3)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint256 t1 = tier1 == 0 ? LibVaipakam.TIER1_MAX_INIT_LTV_BPS_DEFAULT : uint256(tier1);
        uint256 t2 = tier2 == 0 ? LibVaipakam.TIER2_MAX_INIT_LTV_BPS_DEFAULT : uint256(tier2);
        uint256 t3 = tier3 == 0 ? LibVaipakam.TIER3_MAX_INIT_LTV_BPS_DEFAULT : uint256(tier3);
        uint256 ceil = LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL;
        if (t1 > ceil) revert TierLtvBpsTooHigh(t1, ceil);
        if (t2 > ceil) revert TierLtvBpsTooHigh(t2, ceil);
        if (t3 > ceil) revert TierLtvBpsTooHigh(t3, ceil);
        if (!(t1 <= t2 && t2 <= t3)) revert NonMonotoneTierLtvBps(t1, t2, t3);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.tier1MaxInitLtvBps = tier1;
        c.tier2MaxInitLtvBps = tier2;
        c.tier3MaxInitLtvBps = tier3;
        emit TierMaxInitLtvBpsSet(tier1, tier2, tier3);
    }

    /// @notice Emitted on every change to the per-tier LIQUIDATION
    ///         threshold (the LTV at which a loan with that tier's
    ///         collateral becomes liquidatable). PR2 of the
    ///         internal-match work — see `InternalLiquidationLedger.md`
    ///         §0. Off-chain monitoring watches this so a governance
    ///         change to liquidation gates is publicly observable.
    /// @custom:event-category informational/config
    event TierLiquidationLtvBpsSet(uint16 tier1, uint16 tier2, uint16 tier3);

    /// @notice Bound + monotonic-ordering errors for the per-tier
    ///         liquidation-threshold setter.
    error TierLiquidationLtvBpsTooHigh(uint256 provided, uint256 maxAllowed);
    error TierLiquidationLtvBpsTooLow(uint256 provided, uint256 minAllowed);
    error NonMonotoneTierLiquidationLtvBps(uint256 t1, uint256 t2, uint256 t3);

    /// @notice Set the per-tier LIQUIDATION threshold (bps) atomically
    ///         for all three liquidity tiers. PR2 of the internal-match
    ///         work — replaces the retired per-asset
    ///         `RiskParams.liqThresholdBps`. Each `0` ⇒ library default
    ///         (8000 / 8500 / 9000 = 80% / 85% / 90%; Tier 1 the most
    ///         conservative — post-#999 gradient flip).
    /// @dev    ADMIN_ROLE-only (TimelockController post-handover).
    ///         Validation:
    ///           - Each tier value (after default-resolution) lies in
    ///             `[MIN_TIER_LIQUIDATION_LTV_BPS, MAX_TIER_LIQUIDATION_LTV_BPS]`
    ///             (i.e. 50% ≤ value ≤ 95%). Floor 50% prevents an
    ///             accidental "always liquidatable" misconfig; ceiling
    ///             95% preserves the ≥5% LTV bad-debt buffer below
    ///             100% at the most permissive setting.
    ///           - Cross-tier monotonic: `T1 ≤ T2 ≤ T3` (deeper-
    ///             liquidity tier tolerates higher pre-liquidation LTV;
    ///             tier 1 = thinnest = lowest threshold). (#999)
    ///         New loans snapshot the effective value at `initiateLoan`
    ///         onto `Loan.liquidationLtvBpsAtInit`; existing loans
    ///         keep their original snapshot — admin tunes apply
    ///         prospectively only.
    function setTierLiquidationLtvBps(uint16 tier1, uint16 tier2, uint16 tier3)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint256 t1 = tier1 == 0 ? uint256(LibVaipakam.DEFAULT_TIER1_LIQUIDATION_LTV_BPS) : uint256(tier1);
        uint256 t2 = tier2 == 0 ? uint256(LibVaipakam.DEFAULT_TIER2_LIQUIDATION_LTV_BPS) : uint256(tier2);
        uint256 t3 = tier3 == 0 ? uint256(LibVaipakam.DEFAULT_TIER3_LIQUIDATION_LTV_BPS) : uint256(tier3);
        uint256 floor = uint256(LibVaipakam.MIN_TIER_LIQUIDATION_LTV_BPS);
        uint256 ceil = uint256(LibVaipakam.MAX_TIER_LIQUIDATION_LTV_BPS);
        if (t1 < floor) revert TierLiquidationLtvBpsTooLow(t1, floor);
        if (t2 < floor) revert TierLiquidationLtvBpsTooLow(t2, floor);
        if (t3 < floor) revert TierLiquidationLtvBpsTooLow(t3, floor);
        if (t1 > ceil) revert TierLiquidationLtvBpsTooHigh(t1, ceil);
        if (t2 > ceil) revert TierLiquidationLtvBpsTooHigh(t2, ceil);
        if (t3 > ceil) revert TierLiquidationLtvBpsTooHigh(t3, ceil);
        // #999 (S1) — cross-tier monotonic: the DEEPER-liquidity tier tolerates
        // the HIGHER pre-liquidation LTV, i.e. T1 ≤ T2 ≤ T3 (tier 1 = thinnest =
        // lowest/tightest threshold, tier 3 = deepest = highest). Pre-#999 this
        // enforced the inverted `T1 ≥ T2 ≥ T3`.
        if (!(t1 <= t2 && t2 <= t3)) revert NonMonotoneTierLiquidationLtvBps(t1, t2, t3);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.tier1LiquidationLtvBps = tier1;
        c.tier2LiquidationLtvBps = tier2;
        c.tier3LiquidationLtvBps = tier3;
        emit TierLiquidationLtvBpsSet(tier1, tier2, tier3);
    }

    /// @notice Get the effective per-tier LIQUIDATION threshold (bps)
    ///         — override OR library default — for each of the three
    ///         liquidity tiers. Frontend reads this to render the
    ///         "liquidation at LTV X%" disclosure per loan after
    ///         resolving the asset's tier via
    ///         `OracleFacet.getEffectiveLiquidityTier`.
    function getTierLiquidationLtvBps()
        external
        view
        returns (uint256 tier1, uint256 tier2, uint256 tier3)
    {
        tier1 = LibVaipakam.cfgTier1LiquidationLtvBps();
        tier2 = LibVaipakam.cfgTier2LiquidationLtvBps();
        tier3 = LibVaipakam.cfgTier3LiquidationLtvBps();
    }

    // ─── Internal-liquidation match path (B.2) — config surface ────────

    /// @notice Emitted when the internal-match master kill-switch is
    ///         flipped. While `enabled == false`, the matching entry
    ///         point reverts `InternalMatchDisabled` (PR4+), the
    ///         match-eligible view returns empty, and the external-
    ///         path priority-window gate short-circuits (external
    ///         liquidation stays callable across the full LTV range).
    /// @custom:event-category informational/config
    event InternalMatchEnabledSet(bool enabled);

    /// @notice Emitted when either of the two internal-match tunables
    ///         (`externalLiquidationPriorityWindowBps`,
    ///         `internalMatchIncentivePerLegBps`) is updated.
    /// @custom:event-category informational/config
    event InternalMatchConfigSet(
        uint16 externalLiquidationPriorityWindowBps,
        uint16 internalMatchIncentivePerLegBps
    );

    /// @notice Setter-range errors for the internal-match config.
    error InternalMatchWindowAboveCap(uint256 provided, uint256 maxAllowed);
    error InternalMatchIncentiveAboveCap(uint256 provided, uint256 maxAllowed);

    /// @notice Flip the internal-liquidation match path's master
    ///         kill-switch. Default `false` on a fresh deploy.
    /// @dev    ADMIN_ROLE-only (TimelockController post-handover).
    ///         Per chain — enable on chains where matcher-bot infra
    ///         is live + active-loan volume justifies the priority
    ///         window. See InternalLiquidationLedger.md §9.2.
    function setInternalMatchEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().protocolCfg.internalMatchEnabled = enabled;
        emit InternalMatchEnabledSet(enabled);
    }


    /// @notice Set the two internal-match tunables atomically.
    /// @dev    ADMIN_ROLE-only (TimelockController post-handover).
    ///         Each `0` ⇒ library default. Range bounds:
    ///         - `externalLiquidationPriorityWindowBps` ∈
    ///           `[MIN_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS,
    ///             MAX_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS]`
    ///           (0 – 500 BPS, i.e. 0% – 5% LTV). Floor 0 lets
    ///           governance collapse the priority window without
    ///           toggling the kill-switch; ceiling 5% preserves the
    ///           bad-debt buffer above each tier's liquidation
    ///           threshold (worst-case absolute external floor =
    ///           tier-3 max 95% + 5% window = 100%, still bounded).
    ///         - `internalMatchIncentivePerLegBps` — the matcher's fee
    ///           per leg, the REAL rate: 0 to 300 BPS, every value
    ///           including 0 (#4131, design ruling 2026-12-01). It is
    ///           NOT the 0 ⇒ default convention: 0 sets a fee of
    ///           exactly zero, which runs matches with no fee while
    ///           leaving the path on. Storage holds the rate plus one,
    ///           so a stored 0 means never set (the 150 BPS default);
    ///           the event and the getter carry the real rate.
    function setInternalMatchConfig(
        uint16 externalLiquidationPriorityWindowBps_,
        uint16 internalMatchIncentivePerLegBps_
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        uint256 window = externalLiquidationPriorityWindowBps_ == 0
            ? uint256(LibVaipakam.DEFAULT_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS)
            : uint256(externalLiquidationPriorityWindowBps_);
        uint256 incentive = uint256(internalMatchIncentivePerLegBps_);
        if (window > uint256(LibVaipakam.MAX_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS)) {
            revert InternalMatchWindowAboveCap(
                window,
                uint256(LibVaipakam.MAX_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS)
            );
        }
        if (incentive > uint256(LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG)) {
            revert InternalMatchIncentiveAboveCap(
                incentive,
                uint256(LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG)
            );
        }
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.externalLiquidationPriorityWindowBps = externalLiquidationPriorityWindowBps_;
        c.internalMatchIncentivePerLegBps = internalMatchIncentivePerLegBps_ + 1;
        emit InternalMatchConfigSet(
            externalLiquidationPriorityWindowBps_,
            internalMatchIncentivePerLegBps_
        );
    }

    /// @notice One-call effective-values bundle for the internal-match
    ///         path. Frontend renders the priority-window disclosure
    ///         + bot dashboard against this.
    /// @return enabled The kill-switch.
    /// @return externalLiquidationPriorityWindowBps The priority window.
    /// @return internalMatchIncentivePerLegBps The fee rate a leg charges
    ///         now, the real rate (0 is a fee of zero).
    /// @return internalMatchIncentiveSet Whether that rate was set by the
    ///         admin (`true`) or is the default (`false`), so a reader
    ///         never infers it from the figure (#4131).
    function getInternalMatchConfigBundle()
        external
        view
        returns (
            bool enabled,
            uint256 externalLiquidationPriorityWindowBps,
            uint256 internalMatchIncentivePerLegBps,
            bool internalMatchIncentiveSet
        )
    {
        enabled = LibVaipakam.cfgInternalMatchEnabled();
        externalLiquidationPriorityWindowBps = LibVaipakam.cfgExternalLiquidationPriorityWindowBps();
        internalMatchIncentivePerLegBps = LibVaipakam.cfgInternalMatchIncentivePerLegBps();
        internalMatchIncentiveSet = LibVaipakam.storageSlot().protocolCfg.internalMatchIncentivePerLegBps != 0;
    }

    /// @notice Replace the PAA list — the per-chain "predominantly
    ///         available" quote tokens the depth-tier route search probes
    ///         an asset's pools against (e.g. `[WETH, USDC, USDT, DAI]`
    ///         by their addresses on this chain). Validates: no zero
    ///         address, no duplicates, length ≤ {MAX_PAA_ASSETS}, and
    ///         (#2747) at least one member other than WETH, since WETH is
    ///         never quoted against itself and would otherwise resolve to
    ///         tier 0. So an empty list is refused: the implicit
    ///         `[wethContract]` fallback is a fresh Diamond's unconfigured
    ///         state only, never a state governance can return to.
    ///         (A member without a Chainlink feed is harmless — the route
    ///         search skips it; this is *not* a per-asset *tiering*
    ///         allowlist.)
    function setPaaAssets(address[] calldata assets)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint256 n = assets.length;
        if (n > MAX_PAA_ASSETS) revert PaaListInvalid("over MAX_PAA_ASSETS");
        for (uint256 i; i < n; ++i) {
            if (assets[i] == address(0)) revert PaaListInvalid("zero address");
            for (uint256 j = i + 1; j < n; ++j) {
                if (assets[i] == assets[j]) revert PaaListInvalid("duplicate");
            }
        }
        address[] storage list = LibVaipakam.storageSlot().paaAssets;
        // Solidity has no array-assign-from-calldata; rebuild in place.
        uint256 oldLen = list.length;
        for (uint256 i; i < n; ++i) {
            if (i < oldLen) list[i] = assets[i];
            else list.push(assets[i]);
        }
        for (uint256 k = oldLen; k > n; --k) list.pop();
        // #2747 — the list must keep a quote asset other than WETH.
        LibVaipakam.assertPaaHasNonWethQuote();
        emit PaaAssetsSet(n);
    }

    /// @notice Off-chain liquidity-confidence relay write (§4.1.b item 2)
    ///         — re-rate `asset` to `tier` (1..3). `effectiveTier(asset)
    ///         = min(getLiquidityTier(asset), tier)`, so this can only
    ///         ever *lower* an asset's effective tier toward the
    ///         no-keeper Tier-1 baseline, never raise it above the
    ///         on-chain ceiling; a compromised `KEEPER_ROLE` key is
    ///         bounded accordingly. The relay promotes one step at a time
    ///         on accumulated 0x/1inch confidence and demotes immediately
    ///         on observed degradation (the process is §4.4 step 5).
    ///         #910 / #3351 — it reaches open loans only through the
    ///         figures read live; the discounted liquidation's tier and
    ///         discount are stamped at each loan's start and never move.
    /// @dev    KEEPER_ROLE-only (admin = DEFAULT_ADMIN_ROLE → governance
    ///         can rotate the keeper EOA). `tier == 0` is rejected — the
    ///         stored-zero default already reads as Tier 1, and demoting
    ///         *below* the no-keeper baseline isn't a thing (use
    ///         `AdminFacet.pauseAsset` to take an asset out entirely).
    function setKeeperTier(address asset, uint8 tier) external {
        // #633 / #1638 — KEEPER_ROLE, and the global keeper pause is off: this
        // risk-affecting write feeds loan-init LTV limits, so a compromised
        // keeper key must not move tiers while keepers appear paused.
        LibAuth.requireActiveKeeper();
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        if (tier == 0 || tier > LibVaipakam.MAX_LIQUIDITY_TIER) revert InvalidLiquidityTier(tier);
        // Capture pre-write value so the emitted event carries the full
        // transition (oldTier → newTier) — see F-3 in the C.1 audit doc.
        uint8 oldTier = LibVaipakam.storageSlot().keeperTier[asset];
        LibVaipakam.storageSlot().keeperTier[asset] = tier;
        emit KeeperTierSet(asset, oldTier, tier);
    }

    /**
     * @notice #956 (#921 item 5) — set the per-asset minimum partial-repayment
     *         floor, in bps of remaining principal.
     * @dev    Enforced by {RepayFacet.repayPartial} and {SwapToRepayPartialFacet}: a
     *         partial must be `>= principal * minPartialBps / BASIS_POINTS`. The
     *         field was enforced but had no production setter (only the test
     *         mutator wrote it), so in production it was permanently 0 — a no-op
     *         floor. This adds the bounded setter, `ADMIN_ROLE`-gated to match
     *         its ConfigFacet risk-config sibling {setTierLiquidationLtvBps}
     *         (RiskFacet is at the EIP-170 size ceiling, so the setter is hosted
     *         here rather than next to {RiskFacet.updateRiskParams}).
     * @param asset          Principal asset the floor applies to.
     * @param minPartialBps  Floor in bps (0 disables it; must be < BASIS_POINTS).
     * @dev    #956 (Codex #978) — the ceiling is `BASIS_POINTS - 1`, not
     *         `BASIS_POINTS`. A 100% floor requires every partial to be at least
     *         the entire remaining principal, but both {RepayFacet.repayPartial}
     *         and {SwapToRepayPartialFacet} independently reject a partial that would
     *         retire the full principal (`PartialWouldRetireFullPrincipal`), so
     *         `minPartialBps == BASIS_POINTS` would make ERC-20 partial repayment
     *         impossible for the asset — a silent kill-switch. Reject it; use
     *         `0` to disable the floor deliberately.
     */
    function setAssetMinPartialBps(address asset, uint256 minPartialBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        if (minPartialBps >= LibVaipakam.BASIS_POINTS) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "minPartialBps",
                minPartialBps,
                0,
                LibVaipakam.BASIS_POINTS - 1
            );
        }
        LibVaipakam.storageSlot().assetRiskParams[asset].minPartialBps = minPartialBps;
        emit AssetMinPartialBpsUpdated(asset, minPartialBps);
    }

    /**
     * @notice #956 (#921 item 5) — read the per-asset risk settings: the
     *         init-LTV ceiling, the liquidation-bonus ceiling and the
     *         min-partial floor. Previously none of these were exposed via a
     *         view, so the enforced `minPartialBps` was unreadable on-chain.
     * @dev Returns {LibVaipakam.AssetRiskParamsView}, not the storage row: the
     *      retired reserve factor (#2696) is left out rather than reported as
     *      a setting. Values are raw; the struct's doc states what each zero
     *      means (an unset init-LTV ceiling is NO extra ceiling, not 0%).
     * @param asset The asset whose risk params to read.
     */
    function getAssetRiskParams(address asset)
        external
        view
        returns (LibVaipakam.AssetRiskParamsView memory)
    {
        LibVaipakam.RiskParams storage p = LibVaipakam.storageSlot().assetRiskParams[asset];
        return LibVaipakam.AssetRiskParamsView({
            loanInitMaxLtvBps: p.loanInitMaxLtvBps,
            liqBonusBps: p.liqBonusBps,
            minPartialBps: p.minPartialBps
        });
    }

    /// ─── Getters (effective values: override OR default) ────────────

    /// @notice Two-fee getter used by the frontend fee hints and pricing previews.
    function getFeesConfig()
        external
        view
        returns (uint256 treasuryFeeBps, uint256 loanInitiationFeeBps)
    {
        treasuryFeeBps = LibVaipakam.cfgTreasuryFeeBps();
        loanInitiationFeeBps = LibVaipakam.cfgLoanInitiationFeeBps();
    }

    function getLiquidationConfig()
        external
        view
        returns (uint256 handlingFeeBps, uint256 maxSlippageBps, uint256 maxIncentiveBps)
    {
        handlingFeeBps = LibVaipakam.cfgLiquidationHandlingFeeBps();
        maxSlippageBps = LibVaipakam.cfgMaxLiquidationSlippageBps();
        maxIncentiveBps = LibVaipakam.cfgMaxLiquidatorIncentiveBps();
    }

    function getRiskConfig()
        external
        view
        returns (uint256 volatilityLtvThresholdBps, uint256 rentalBufferBps)
    {
        volatilityLtvThresholdBps = LibVaipakam.cfgVolatilityLtvThresholdBps();
        rentalBufferBps = LibVaipakam.cfgRentalBufferBps();
    }

    /// @notice Single-field getter for the treasury fee. Mirrors the
    ///         tuple-returning {getFeesConfig} but returns just the
    ///         treasury slice. Added for the protocol console knob
    ///         schema, which expects per-knob single-value getters.
    function getTreasuryFeeBps() external view returns (uint256) {
        return LibVaipakam.cfgTreasuryFeeBps();
    }

    /// @notice Single-field getter for the loan-initiation fee.
    ///         Companion of {getTreasuryFeeBps}; same rationale.
    function getLoanInitiationFeeBps() external view returns (uint256) {
        return LibVaipakam.cfgLoanInitiationFeeBps();
    }

    /// @notice Single-field getter for the LIF matcher fee (1% kickback
    ///         to the matcher on each successful match).
    function getLifMatcherFeeBps() external view returns (uint256) {
        return LibVaipakam.cfgLifMatcherFeeBps();
    }

    /// @notice The matching kill-switch ({setPartialFillEnabled}). The one
    ///         remaining offer master flag: the range flags were retired in
    ///         #2812, and with them the `getMasterFlags` tuple.
    function getPartialFillEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().protocolCfg.partialFillEnabled;
    }

    /// @notice Current effective fallback-path split. Each value is in BPS
    ///         of principal. These are the **live** values — the UI should
    ///         use them when showing "what terms would apply to a new
    ///         loan?". For a specific existing loan, the snapshotted values
    ///         on the `Loan` struct are authoritative (prospective).
    function getFallbackSplit()
        external
        view
        returns (uint256 lenderBonusBps, uint256 treasuryBps)
    {
        lenderBonusBps = LibVaipakam.cfgFallbackLenderBonusBps();
        treasuryBps = LibVaipakam.cfgFallbackTreasuryBps();
    }

    function getVpfiTierThresholds()
        external
        view
        returns (uint256 t1, uint256 t2, uint256 t3, uint256 t4)
    {
        return LibVaipakam.cfgVpfiTierThresholds();
    }

    function getVpfiTierDiscountBps()
        external
        view
        returns (uint256 t1, uint256 t2, uint256 t3, uint256 t4)
    {
        t1 = LibVaipakam.cfgVpfiTierDiscountBps(1);
        t2 = LibVaipakam.cfgVpfiTierDiscountBps(2);
        t3 = LibVaipakam.cfgVpfiTierDiscountBps(3);
        t4 = LibVaipakam.cfgVpfiTierDiscountBps(4);
    }

    /// ─── Depth-tiered LTV (Piece B) — getters ───────────────────────

    /// @notice Single-field getter for the depth-tiered-LTV master flag.
    ///         Mirrors {getPartialFillEnabled} for the protocol-console
    ///         knob schema.
    function getDepthTieredLtvEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().protocolCfg.depthTieredLtvEnabled;
    }

    /// @notice Single-field getter for the #671 risk-access gate master flag.
    function getRiskAccessGateEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().riskAccessGateEnabled;
    }

    /// @notice The PAA list — the per-chain quote tokens the depth-tier
    ///         route search probes. Empty config resolves to
    ///         `[wethContract]` (the {LibVaipakam.effectivePaaAssets}
    ///         fallback) — this getter returns that *resolved* list, so
    ///         the frontend never sees a misleading empty array.
    function getPaaAssets() external view returns (address[] memory) {
        return LibVaipakam.effectivePaaAssets();
    }

    /// @notice The *effective* keeper-confidence tier for `asset`
    ///         (1..3) — stored-zero reads as Tier 1, matching how
    ///         `OracleFacet.getEffectiveLiquidityTier` resolves it.
    function getKeeperTier(address asset) external view returns (uint8) {
        if (asset == address(0)) return 0;
        return LibVaipakam.effectiveKeeperTier(asset);
    }

    /// @notice One-call bundle of the depth-tier governance globals for
    ///         the frontend (`useProtocolConfig` reads this alongside
    ///         {getProtocolConfigBundle} + {getPaaAssets}). Kept separate
    ///         from {getProtocolConfigBundle} so neither tuple grows
    ///         unwieldy. Every value is the *effective* one
    ///         (override-OR-default); sizes are PAD × 1e6 units.
    function getDepthTierConfigBundle()
        external
        view
        returns (
            bool depthTieredLtvEnabled,
            uint256 liquiditySlippageBps,
            uint256 twapWindowSec,
            uint256 twapConsistencyBps,
            uint256 floorSizePad,
            uint256 tier1SizePad,
            uint256 tier2SizePad,
            uint256 tier3SizePad,
            uint256 tier1MaxInitLtvBps,
            uint256 tier2MaxInitLtvBps,
            uint256 tier3MaxInitLtvBps
        )
    {
        depthTieredLtvEnabled = LibVaipakam.cfgDepthTieredLtvEnabled();
        liquiditySlippageBps = LibVaipakam.cfgLiquiditySlippageBps();
        twapWindowSec = LibVaipakam.cfgTwapWindowSec();
        twapConsistencyBps = LibVaipakam.cfgTwapConsistencyBps();
        floorSizePad = LibVaipakam.cfgFloorSizePad();
        tier1SizePad = LibVaipakam.cfgTier1SizePad();
        tier2SizePad = LibVaipakam.cfgTier2SizePad();
        tier3SizePad = LibVaipakam.cfgTier3SizePad();
        tier1MaxInitLtvBps = LibVaipakam.cfgTier1MaxInitLtvBps();
        tier2MaxInitLtvBps = LibVaipakam.cfgTier2MaxInitLtvBps();
        tier3MaxInitLtvBps = LibVaipakam.cfgTier3MaxInitLtvBps();
    }

    /// @notice Single-call bundle for the frontend — returns every
    ///         config knob the UI needs to render fee hints, tier
    ///         tables and risk disclosures.
    function getProtocolConfigBundle()
        external
        view
        returns (
            uint256 treasuryFeeBps,
            uint256 loanInitiationFeeBps,
            uint256 liquidationHandlingFeeBps,
            uint256 maxLiquidationSlippageBps,
            uint256 maxLiquidatorIncentiveBps,
            uint256 volatilityLtvThresholdBps,
            uint256 rentalBufferBps,
            uint256[4] memory tierThresholds,
            uint256[4] memory tierDiscountBps,
            // The matching kill-switch ({setPartialFillEnabled}). The
            // range master flags that sat beside it were retired in #2812:
            // ranged offers are always on.
            bool partialFillEnabled,
            // Matcher's slice of the LIF kickback (BPS).
            // Governance-tunable via `setLifMatcherFeeBps`; default
            // 100 (1%). Frontend uses this to render bot-economics
            // copy on the matcher dashboard.
            uint256 lifMatcherFeeBps,
            // Auto-pause window duration (seconds). Governance-tunable
            // via `setAutoPauseDurationSeconds` within [5min, 2h];
            // default 1800 (30 min). Frontend renders countdown +
            // policy disclosure against this.
            uint256 autoPauseDurationSeconds,
            // Maximum loan duration in days that `createOffer` accepts.
            // Governance-tunable via `setMaxOfferDurationDays` within
            // [7d, 5y]; default 365 days. Frontend's offer-creation
            // duration input enforces this so users don't get a
            // server-side revert on submit.
            uint256 maxOfferDurationDays
        )
    {
        treasuryFeeBps = LibVaipakam.cfgTreasuryFeeBps();
        loanInitiationFeeBps = LibVaipakam.cfgLoanInitiationFeeBps();
        liquidationHandlingFeeBps = LibVaipakam.cfgLiquidationHandlingFeeBps();
        maxLiquidationSlippageBps = LibVaipakam.cfgMaxLiquidationSlippageBps();
        maxLiquidatorIncentiveBps = LibVaipakam.cfgMaxLiquidatorIncentiveBps();
        volatilityLtvThresholdBps = LibVaipakam.cfgVolatilityLtvThresholdBps();
        rentalBufferBps = LibVaipakam.cfgRentalBufferBps();
        (uint256 a, uint256 b, uint256 c, uint256 d) = LibVaipakam.cfgVpfiTierThresholds();
        tierThresholds = [a, b, c, d];
        tierDiscountBps = [
            LibVaipakam.cfgVpfiTierDiscountBps(1),
            LibVaipakam.cfgVpfiTierDiscountBps(2),
            LibVaipakam.cfgVpfiTierDiscountBps(3),
            LibVaipakam.cfgVpfiTierDiscountBps(4)
        ];
        partialFillEnabled = LibVaipakam.storageSlot().protocolCfg.partialFillEnabled;
        lifMatcherFeeBps = LibVaipakam.cfgLifMatcherFeeBps();
        autoPauseDurationSeconds = LibVaipakam.cfgAutoPauseDurationSeconds();
        maxOfferDurationDays = LibVaipakam.cfgMaxOfferDurationDays();
    }

    /// @notice Read-only bundle of protocol-wide compile-time constants
    ///         that surface in user-facing copy. Returned via a single
    ///         RPC so frontends never have to hardcode these values
    ///         (and so the UI auto-tracks any future contract redeploy
    ///         that bumps a constant).
    /// @dev    These are `constant` declarations in {LibVaipakam}, NOT
    ///         governance-mutable storage — there's no setter pair and
    ///         the values are baked into bytecode. The view exists
    ///         purely to give the frontend a single source of truth so
    ///         tooltip / explainer copy never drifts from the deployed
    ///         contract. For governance-mutable values (treasury fee,
    ///         tier thresholds, ...) use
    ///         {getProtocolConfigBundle}.
    /// @return minHealthFactor       1e18-scaled HF floor at loan
    ///                               initiation and after partial-
    ///                               withdrawal / cure / refinance.
    /// @return vpfiInteractionPoolCap Hard cap on the interaction-
    ///                               rewards pool (69M VPFI = 30%).
    /// @return maxInteractionClaimDays Per-tx upper bound on the days
    ///                               an interaction-rewards claim can
    ///                               walk in one window (split across
    ///                               multiple claims if it'd otherwise
    ///                               exceed this).
    /// @dev #687-B removed `vpfiStakingPoolCap` with the 5% VPFI staking yield.
    function getProtocolConstants()
        external
        view
        returns (
            uint256 minHealthFactor,
            uint256 vpfiInteractionPoolCap,
            uint256 maxInteractionClaimDays
        )
    {
        return (
            // #394 Lever A (Codex #647 P2) — the LIVE admission HF floor (the
            // runtime knob, default 1.5e18), NOT the raw constant, so the
            // frontend config bundle + market-rate min-collateral math track a
            // governance retune instead of silently quoting the stale 1.5.
            // This makes the function `view` (was `pure`).
            LibVaipakam.minHealthFactor(),
            LibVaipakam.VPFI_INTERACTION_POOL_CAP,
            LibVaipakam.MAX_INTERACTION_CLAIM_DAYS
        );
    }

    /**
     * @notice Replace the duration-tiered grace-period schedule used by
     *         DefaultedFacet / RepayFacet / RiskFacet. T-044 — fixed
     *         6-slot positional table. Caller MUST supply exactly
     *         `GRACE_BUCKETS_FIXED_COUNT` entries; each slot's values
     *         must lie inside the per-slot bounds returned by
     *         `LibVaipakam.graceSlotBounds(slot)`.
     * @dev ADMIN_ROLE-only. Validation surface:
     *      - `buckets.length == GRACE_BUCKETS_FIXED_COUNT` (no add /
     *        remove rows; admin can only edit values inside fixed slots).
     *      - For each slot 0..4 (non-catch-all):
     *          - `maxDurationDays` ∈ slot's `[minDays, maxDays]` window.
     *          - Strictly ascending vs. previous slot's `maxDurationDays`.
     *      - For slot 5 (catch-all): `maxDurationDays == 0` enforced.
     *      - For every slot: `graceSeconds` ∈ slot's `[minGrace, maxGrace]`
     *        window AND inside the global `[GRACE_SECONDS_MIN,
     *        GRACE_SECONDS_MAX]` floor / ceiling (defense in depth).
     *      Per-slot bounds defend against a compromised admin pushing
     *      a single slot to either extreme — the T-033 policy every
     *      bounded governance setter follows.
     * @param buckets New schedule. Order matters; rejected if invalid.
     */
    function setGraceBuckets(
        LibVaipakam.GraceBucket[] calldata buckets
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        uint256 n = buckets.length;
        if (n != LibVaipakam.GRACE_BUCKETS_FIXED_COUNT) {
            revert GraceBucketsInvalid("wrong-count");
        }
        // Per-slot positional validation. Each slot has its own
        // [minDays, maxDays] for the threshold AND its own
        // [minGrace, maxGrace] for the grace period. The bounds come
        // from the policy table in LibVaipakam.graceSlotBounds.
        uint256 prevDays = 0;
        for (uint256 i = 0; i < n; i++) {
            (
                uint256 minDays,
                uint256 maxDays,
                uint256 minGrace,
                uint256 maxGrace
            ) = LibVaipakam.graceSlotBounds(i);
            uint256 d = buckets[i].maxDurationDays;
            uint256 g = buckets[i].graceSeconds;

            // Slot 5 — catch-all. Enforce `maxDurationDays == 0`. Any
            // non-zero would push it into the lookup-by-duration path
            // below, breaking the "covers any loan length" semantic.
            // graceSlotBounds returns (0, 0, ...) for slot 5 so the
            // generic check below would also reject it, but the
            // dedicated message here surfaces the cause clearly.
            if (i == LibVaipakam.GRACE_BUCKETS_FIXED_COUNT - 1) {
                if (d != 0) revert GraceBucketsInvalid("catchall-not-zero");
            } else {
                // Non-catch-all slots: validate the day threshold.
                if (d < minDays || d > maxDays) {
                    revert IVaipakamErrors.ParameterOutOfRange(
                        "graceBucketMaxDurationDays",
                        d,
                        minDays,
                        maxDays
                    );
                }
                if (d <= prevDays) {
                    revert GraceBucketsInvalid("not-monotonic");
                }
                prevDays = d;
            }
            // Grace bound — both layers (per-slot + global) must hold.
            if (g < minGrace || g > maxGrace) {
                revert IVaipakamErrors.ParameterOutOfRange(
                    "graceBucketSeconds",
                    g,
                    minGrace,
                    maxGrace
                );
            }
            if (
                g < LibVaipakam.GRACE_SECONDS_MIN ||
                g > LibVaipakam.GRACE_SECONDS_MAX
            ) {
                revert IVaipakamErrors.ParameterOutOfRange(
                    "graceSecondsGlobalBound",
                    g,
                    LibVaipakam.GRACE_SECONDS_MIN,
                    LibVaipakam.GRACE_SECONDS_MAX
                );
            }
        }
        // Atomic replace. Solidity-0.8 storage-array writes from
        // calldata-iter pop+push are the safe primitive.
        LibVaipakam.GraceBucket[] storage dst = LibVaipakam
            .storageSlot()
            .graceBuckets;
        while (dst.length > 0) dst.pop();
        for (uint256 i = 0; i < n; i++) {
            dst.push(buckets[i]);
        }
        emit GraceBucketsUpdated(n);
    }

    /**
     * @notice Drop the configured schedule, reverting to the compile-
     *         time defaults baked into `LibVaipakam.gracePeriod()`.
     * @dev ADMIN_ROLE-only. Useful as an emergency rollback if a bad
     *      schedule was pushed by mistake — the defaults are always
     *      safe and well-tested.
     */
    function clearGraceBuckets() external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.GraceBucket[] storage dst = LibVaipakam
            .storageSlot()
            .graceBuckets;
        while (dst.length > 0) dst.pop();
        emit GraceBucketsUpdated(0);
    }

    /// @notice The late-fee schedule every loan pays past its due date, in
    ///         BPS of the principal the fee is based on (the whole agreed rent
    ///         for an NFT rental): `firstDayBps` on the first day past due,
    ///         `perDayBps` more each further day, never above `capBps`.
    /// @dev    Reads the constants {LibVaipakam.lateFeeBpsAt} applies, so the
    ///         figure shown cannot drift from the fee charged. They are not
    ///         settings; no role can change them.
    function getLateFeeSchedule() external pure returns (uint256 firstDayBps, uint256 perDayBps, uint256 capBps) {
        return (LibVaipakam.LATE_FEE_FIRST_DAY_BPS, LibVaipakam.LATE_FEE_PER_DAY_BPS, LibVaipakam.LATE_FEE_CAP_BPS);
    }

    /**
     * @notice Read the current grace-bucket schedule.
     * @return buckets The configured array. Empty when the protocol is
     *         using the compile-time defaults — caller can detect this
     *         via `buckets.length == 0`.
     */
    function getGraceBuckets()
        external
        view
        returns (LibVaipakam.GraceBucket[] memory buckets)
    {
        return LibVaipakam.getGraceBucketsConfigured();
    }

    /**
     * @notice Convenience view exposing the current effective grace
     *         period for a given duration. Reads through the same
     *         path DefaultedFacet uses, so the admin console can
     *         display "what would happen for a 90-day loan" without
     *         re-implementing the lookup logic.
     * @param durationDays Loan duration in days.
     * @return graceSeconds Effective grace, in seconds.
     */
    function getEffectiveGraceSeconds(
        uint256 durationDays
    ) external view returns (uint256 graceSeconds) {
        return LibVaipakam.gracePeriod(durationDays);
    }

    /**
     * @notice Per-slot policy bounds the admin console renders next to
     *         each editable row. Mirrors the table in
     *         {LibVaipakam.graceSlotBounds}. Returned in slot order
     *         (0..GRACE_BUCKETS_FIXED_COUNT-1). For the catch-all slot
     *         (last index), `minDays[i] == maxDays[i] == 0` (the only
     *         legal value is 0).
     * @return minDays  Per-slot lower bound on `maxDurationDays`.
     * @return maxDays  Per-slot upper bound on `maxDurationDays`.
     * @return minGrace Per-slot lower bound on `graceSeconds`.
     * @return maxGrace Per-slot upper bound on `graceSeconds`.
     */
    function getGraceSlotBounds()
        external
        pure
        returns (
            uint256[] memory minDays,
            uint256[] memory maxDays,
            uint256[] memory minGrace,
            uint256[] memory maxGrace
        )
    {
        uint256 n = LibVaipakam.GRACE_BUCKETS_FIXED_COUNT;
        minDays = new uint256[](n);
        maxDays = new uint256[](n);
        minGrace = new uint256[](n);
        maxGrace = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            (
                minDays[i],
                maxDays[i],
                minGrace[i],
                maxGrace[i]
            ) = LibVaipakam.graceSlotBounds(i);
        }
    }


    // ─── T-087 Sub 1.A — Ring-buffer TWA + mirror-cache knobs ───────────
    //
    // Bounds match docs/DesignsAndPlans/CrossChainRewardSystem.md §5.
    // Sub 1.A ships the setters + bounds + events; consumption lands in
    // Sub 1.B onward.

    /// @notice T-087 Sub 1.C round-2 P1 — emitted every time
    ///         `s.tierTableVersion` is incremented on Base
    ///         (governance threshold or BPS change). Sub 2 (CCIP
    ///         wiring) listens for this event and fires the
    ///         eager `VersionBumped` CCIP broadcast that raises
    ///         every mirror's `s.currentTierTableVersion`,
    ///         immediately invalidating every cached entry until
    ///         the per-user sweep catches up (design round-9 P1
    ///         #7 + round-10 P1 #1). Until Sub 2 lands, mirrors
    ///         have no cached entries (the inbound handler isn't
    ///         wired yet) so the gap is benign in practice — but
    ///         the event lands now so Sub 2 has its concrete
    ///         trigger point.
    event TierTableVersionBumped(uint16 newVersion);

    event TwaRecentDaysSet(uint8 newValue);
    event TwaWindowDaysSet(uint8 newValue);
    event TwaRecentWeightSet(uint8 newValue);
    event TwaMinStakedDaysSet(uint8 newValue);
    event MirrorTierMaxAgeSecSet(uint32 newValue);
    /// @notice #3443 — the minimum age of an offer's or lender intent's
    ///         terms at fill changed.
    event MinTermsAgeSecSet(uint32 newValue);

    error InvalidTwaRecentDays(uint8 newValue);
    error InvalidTwaWindowDays(uint8 newValue);
    error InvalidTwaRecentWeight(uint8 newValue);
    error InvalidTwaMinStakedDays(uint8 newValue);
    error InvalidMirrorTierMaxAgeSec(uint32 newValue);
    error InvalidMinTermsAgeSec(uint32 newValue);

    /// @notice Set the number of recent days that receive the heavier
    ///         weight inside the 30-day ring-buffer TWA.
    /// @dev    Bounded `1 ≤ x ≤ 14` per design §5. Setting `0` falls
    ///         through to the library default (7) at read time.
    function setTwaRecentDays(uint8 newValue)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newValue < LibVaipakam.TWA_RECENT_DAYS_MIN || newValue > LibVaipakam.TWA_RECENT_DAYS_MAX) {
            revert InvalidTwaRecentDays(newValue);
        }
        LibVaipakam.storageSlot().cfgTwaRecentDays = newValue;
        emit TwaRecentDaysSet(newValue);
    }

    /// @notice Set the full window length of the ring-buffer TWA in days.
    /// @dev    Bounded `14 ≤ x ≤ 30` per design §5 (capped at the
    ///         30-slot ring buffer per Codex round-2 P2 #7).
    function setTwaWindowDays(uint8 newValue)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newValue < LibVaipakam.TWA_WINDOW_DAYS_MIN || newValue > LibVaipakam.TWA_WINDOW_DAYS_MAX) {
            revert InvalidTwaWindowDays(newValue);
        }
        LibVaipakam.storageSlot().cfgTwaWindowDays = newValue;
        emit TwaWindowDaysSet(newValue);
    }

    /// @notice Set the recent-day weighting multiplier in the two-tier
    ///         TWA blend.
    /// @dev    Bounded `1 ≤ x ≤ 10` per design §5.
    function setTwaRecentWeight(uint8 newValue)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newValue < LibVaipakam.TWA_RECENT_WEIGHT_MIN || newValue > LibVaipakam.TWA_RECENT_WEIGHT_MAX) {
            revert InvalidTwaRecentWeight(newValue);
        }
        LibVaipakam.storageSlot().cfgTwaRecentWeight = newValue;
        emit TwaRecentWeightSet(newValue);
    }

    /// @notice Set the minimum staked days before the EFFECTIVE_TIER
    ///         gate releases the discount.
    /// @dev    Bounded `2 ≤ x ≤ 14` per design §5 — lower bound raised
    ///         from 1 per Codex round-6 P2 #13 (`= 1` reopens the
    ///         same-day flash-stake gaming case).
    function setTwaMinStakedDays(uint8 newValue)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newValue < LibVaipakam.TWA_MIN_STAKED_DAYS_MIN || newValue > LibVaipakam.TWA_MIN_STAKED_DAYS_MAX) {
            revert InvalidTwaMinStakedDays(newValue);
        }
        LibVaipakam.storageSlot().cfgTwaMinStakedDays = newValue;
        emit TwaMinStakedDaysSet(newValue);
    }

    /// @notice Set the secondary max-age cap for a mirror's cached
    ///         per-user tier.
    /// @dev    Bounded `30d ≤ x ≤ 180d` per design §5. The primary
    ///         decay enforcement is the projected `tierExpirySec`
    ///         baked into the cache; this cap is the on-mirror
    ///         backstop for the "stake then never return" worst case
    ///         (Codex round-2 P1 #3).
    function setMirrorTierMaxAgeSec(uint32 newValue)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            newValue < LibVaipakam.MIN_MIRROR_TIER_MAX_AGE_SEC
                || newValue > LibVaipakam.MAX_MIRROR_TIER_MAX_AGE_SEC
        ) {
            revert InvalidMirrorTierMaxAgeSec(newValue);
        }
        LibVaipakam.storageSlot().cfgMirrorTierMaxAgeSec = newValue;
        emit MirrorTierMaxAgeSecSet(newValue);
    }

    /// @notice #3443 — set how long an offer's or lender intent's terms must
    ///         have stood before they can be filled (accepted, matched or
    ///         intent-filled). Every edit of the terms restarts the wait.
    /// @dev    Bounded `1 ≤ x ≤ 60` seconds (`LibTiming.MIN_TERMS_AGE_SEC_MIN`
    ///         / `_MAX`). The floor of one second keeps a fill in a later
    ///         block than the one that set the terms on every chain. Until set,
    ///         the default `LibTiming.DEFAULT_MIN_TERMS_AGE_SEC` (5 s) applies.
    function setMinTermsAgeSec(uint32 newValue)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (newValue < LibTiming.MIN_TERMS_AGE_SEC_MIN || newValue > LibTiming.MIN_TERMS_AGE_SEC_MAX) {
            revert InvalidMinTermsAgeSec(newValue);
        }
        LibVaipakam.storageSlot().cfgMinTermsAgeSec = newValue;
        emit MinTermsAgeSecSet(newValue);
    }

    /// @notice #3443 — the minimum age, in seconds, an offer's or lender
    ///         intent's terms must have at fill: the admin's setting, or the
    ///         5 s default while none is set.
    function getMinTermsAgeSec() external view returns (uint256) {
        return LibTiming.minTermsAgeSec();
    }

}
