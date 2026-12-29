// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibFeeLevels} from "../libraries/LibFeeLevels.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../libraries/LibGraceSchedule.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibPoolRange} from "../libraries/LibPoolRange.sol";
import {LibSettingRange} from "../libraries/LibSettingRange.sol";

/**
 * @title ConfigFacet
 * @author Vaipakam Developer Team
 * @notice Admin-configurable protocol parameters: liquidation-path risk
 *         knobs, rental prepay buffer and the rest that is not a fee. Every
 *         fee is set in {FeeLevelsFacet}; the getters here that report one
 *         read the figure in force from {LibFeeLevels}.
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
 *      (`VPFI_*_CAP`, `VPFI_INITIAL_MINT`), and `MIN_HEALTH_FACTOR`.
 *      Those carry strong invariants in the settlement math and would require a coordinated migration
 *      to change safely.
 */
contract ConfigFacet is DiamondAccessControl {
    /// ─── Errors ─────────────────────────────────────────────────────
    /// @notice #4083 walk-bound ruling: at this band and probe slippage a
    ///         0.05% pool's whole reach needs `reads` reads, more than one
    ///         pool's walk may make (`ceiling`), so a reading could not read
    ///         such a pool whole. Lower the band or the slippage bound.
    error ReadReachPastCeiling(uint256 bandBps, uint256 slippageBps, uint256 reads, uint256 ceiling);
    error InvalidSlippageBps(uint256 bps, uint256 maxAllowed);
    /// @notice The collateral-sale cap for a holder's own repayment would fall
    ///         below `leastToleranceBps`, the least tolerance an exit
    ///         instruction must allow. Lower that setting first.
    error SlippageBelowExitTolerance(uint256 bps, uint256 leastToleranceBps);
    error InvalidVolatilityLtvBps(uint256 bps);
    error InvalidRentalBufferBps(uint256 bps);
    // ── Depth-tiered LTV (Piece B) ──────────────────────────────────────
    error NonMonotoneTierSizes(uint256 floorPad, uint256 t1Pad, uint256 t2Pad, uint256 t3Pad);
    error PaaListInvalid(string reason);

    /// ─── Events ─────────────────────────────────────────────────────
    /// @notice The largest slippage a forced sale accepts changed.
    /// @custom:event-category informational/config
    event MaxLiquidationSlippageBpsSet(uint16 maxSlippageBps);
    /// @notice T-090 — Emitted when `setMaxSwapToRepaySlippageBps` updates
    ///         the borrower-initiated swap-to-repay slippage ceiling.
    /// @custom:event-category informational/config
    event MaxSwapToRepaySlippageBpsSet(uint16 maxSlippageBps);
    /// @custom:event-category informational/config
    event RiskConfigSet(uint16 volatilityLtvThresholdBps, uint16 rentalBufferBps);
    // ── Matching kill-switch setter event ───────────────────────────────
    // The range master flags and their events were retired in #2812
    // (ranged offers are always on); `partialFillEnabled` is the one
    // remaining governance lever over matching.
    /// @custom:event-category informational/config
    event PartialFillEnabledSet(bool enabled);
    // T-092 (#508) — kill-switch events declared on AdminFacet.

    // ── T-044 — admin-configurable loan-default grace schedule ──────────
    /// @custom:event-category informational/config
    /// @notice The grace schedule a loan opened from now on records. An open
    ///         loan keeps the one it recorded.
    /// @param number The schedule's number; 0 is the one in the code.
    /// @param rows   Its rows.
    event GraceScheduleSet(uint32 indexed number, LibVaipakam.GraceBucket[] rows);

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
    //   MAX_SLIPPAGE_BPS  = 2_500 (25%) — ceiling for maxLiquidationSlippageBps
    //                        (default 600 = 6%). Raising this beyond its cap
    //                        would silently admit MEV-grade slippage on 0x
    //                        swaps; the cap is the hard stop.
    //   The ceilings of every fee are in {LibFeeLevels}.
    // ──────────────────────────────────────────────────────────────────────
    uint16 private constant MAX_SLIPPAGE_BPS = 2_500;       // 25%
    // Gap #4 from the 2026-05-14 bounds audit
    // (`docs/internal/ConfigKnobBoundsAudit-2026-05-14.md`):
    // a dedicated 20% ceiling for the NFT-rental prepay buffer.
    // Default is 500 bps (5%); 20% gives realistic upward governance
    // flex (4× the default) without permitting a 10× spike that
    // would economically punish renters.
    uint16 private constant MAX_RENTAL_BUFFER_BPS = 2_000;  // 20%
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

    // #3722 — `setLifMatcherFeeBps` (and its `LifMatcherFeeBpsSet` event)
    // moved to FeeLevelsFacet, beside the other fee slices it is checked
    // against (#4226). `getLifMatcherFeeBps` stays here.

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
     * @notice Set how long before the end of the grace period a loan's NFT sale
     *         (#3334, {LibNftSale}) reaches its end price, in seconds. A grace
     *         period no longer than this uses half of itself instead.
     * @dev    ADMIN_ROLE-gated, and at most `MIN_LOAN_GRACE_PERIOD - 60`. Zero
     *         means the default of one hour, not "no margin". Read when a sale
     *         starts, so a change never moves a sale already running.
     * @param newMarginSec New margin in seconds, stored on
     *                     `Storage.cfgPrepayListingDutchGraceMarginSec`.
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
     * @notice Set the Seaport conduit key an NFT sale's own orders are posted
     *         under (`autoListAtFloorOnGrace`, #3334).
     * @dev    ADMIN_ROLE-gated. While it is `bytes32(0)`, or names a conduit
     *         the executor's `approvedConduits` does not hold, a sale still
     *         starts and sells here; it only has no marketplace order
     *         (`AutoListConduitNotConfigured`).
     */
    function setPrepayListingAutoListConduitKey(bytes32 newConduitKey)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().cfgPrepayListingAutoListConduitKey = newConduitKey;
        emit PrepayListingAutoListConduitKeySet(newConduitKey);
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
        LibSettingRange.requireInOrDefault(
            "maxOpenOffersPerWallet", cap, LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_FLOOR, LibVaipakam.MAX_OPEN_OFFERS_PER_WALLET_CEIL
        );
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
        LibSettingRange.requireInOrDefault(
            "rewardClaimHorizonDays", horizonDays, LibVaipakam.REWARD_CLAIM_HORIZON_MIN_DAYS, LibVaipakam.REWARD_CLAIM_HORIZON_MAX_DAYS
        );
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

    /// @notice The recycle bucket's live ledger figure (#1217): a label on
    ///         VPFI the protocol holds, not a balance of its own. The tokens
    ///         rest in the reward custody holder's recycled row once reward
    ///         custody is active, and in the Diamond before that; the pledge
    ///         and earmark figures are separate reads.
    /// @return VPFI wei currently labelled as recycled reward runway.
    function getRecycleBucket() external view returns (uint256) {
        return LibVaipakam.storageSlot().recycleBucket;
    }

    /// @notice VPFI wei credited to the recycle bucket on schedule day
    ///         `dayId` (#1217): the series the trailing absorption average
    ///         reads. Credits made before the schedule started are in no
    ///         day; {InteractionRewardsLensFacet-getRecycledCreditedPreLaunch}
    ///         gives them (#1504).
    /// @param  dayId Interaction-reward schedule day index.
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
        feeVpfi1e18 = LibFeeLevels.notificationFee();
        feesAccrued = LibVaipakam.storageSlot().notificationFeesAccrued;
    }

    /**
     * @notice Set the largest slippage a forced sale accepts before the
     *         close-out goes in kind (default 600 = 6%, at most 25%). `0`
     *         restores the default. The fees of a forced sale are set in
     *         `FeeLevelsFacet`.
     * @dev ADMIN_ROLE-only.
     */
    function setMaxLiquidationSlippageBps(uint16 maxSlippageBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (maxSlippageBps > MAX_SLIPPAGE_BPS) revert InvalidSlippageBps(maxSlippageBps, MAX_SLIPPAGE_BPS);
        LibVaipakam.storageSlot().protocolCfg.maxLiquidationSlippageBps = maxSlippageBps;
        LibVaipakam.requireSaleFloorWithinCap();
        emit MaxLiquidationSlippageBpsSet(maxSlippageBps);
    }

    /**
     * @notice T-090 — Set the borrower-initiated swap-to-repay slippage
     *         ceiling (BPS). Sibling to
     *         {setMaxLiquidationSlippageBps}. Pass `0` to reset to the protocol default
     *         (`MAX_SWAP_TO_REPAY_SLIPPAGE_BPS` = 300 = 3%).
     * @dev ADMIN_ROLE-only. Bounded by `MAX_SLIPPAGE_BPS` (2500 = 25%) —
     *      the same upper bound that guards
     *      {setMaxLiquidationSlippageBps}. The default (300 = 3%) is intentionally tighter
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
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // The cap is also the most an exit instruction may allow, so it stays
        // at or above the least one must.
        uint16 least = LibStandingInstructions.exitToleranceLeast(s.exitInstructionCfg.toleranceMinBps);
        if (maxSlippageBps != 0 && maxSlippageBps < least) revert SlippageBelowExitTolerance(maxSlippageBps, least);
        s.protocolCfg.maxSwapToRepaySlippageBps = maxSlippageBps;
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
    // See AdminFacet.setAutoRefinanceEnabled / setAutoExtendEnabled.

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
    event PaaAssetsSet(uint256 count);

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
    ///         On a mainnet the deploy turns it on and the launch check refuses
    ///         it off (PRC-529, PRC-661); elsewhere the default is `false`, and
    ///         every gate site (create / accept / match /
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
        LibSettingRange.requireInOrDefault(
            "liquiditySlippageBps", newBps, LibVaipakam.MIN_LIQUIDITY_SLIPPAGE_BPS, LibVaipakam.MAX_LIQUIDITY_SLIPPAGE_BPS
        );
        LibVaipakam.storageSlot().protocolCfg.liquiditySlippageBps = newBps;
        _requireReadReach();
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
        LibSettingRange.requireInOrDefault(
            "twapWindowSec", windowSec, LibVaipakam.MIN_TWAP_WINDOW_SEC, LibVaipakam.MAX_TWAP_WINDOW_SEC
        );
        LibSettingRange.requireInOrDefault(
            "twapConsistencyBps", consistencyBps, LibVaipakam.MIN_TWAP_CONSISTENCY_BPS, LibVaipakam.MAX_TWAP_CONSISTENCY_BPS
        );
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.twapWindowSec = windowSec;
        c.twapConsistencyBps = consistencyBps;
        _requireReadReach();
        emit TwapGuardSet(windowSec, consistencyBps);
    }

    /// @dev #4083 walk-bound ruling: the band and the probe slippage, as
    ///      they now read, must keep a 0.05% pool's whole reach within one
    ///      pool's read bound (`LibPoolRange.READ_CEILING`). The launch check
    ///      reports the same figure.
    function _requireReadReach() private view {
        uint256 band = LibVaipakam.cfgTwapConsistencyBps();
        uint256 slip = LibVaipakam.cfgLiquiditySlippageBps();
        uint256 reach = LibPoolRange.fiveBpReach(band, slip);
        if (reach > LibPoolRange.READ_CEILING) {
            revert ReadReachPastCeiling(band, slip, reach, LibPoolRange.READ_CEILING);
        }
    }

    /// @notice Set the simulated-swap test sizes for the binary `Liquid`
    ///         floor and the three graded tiers, each in PAD × 1e6 units
    ///         (so `5_000e6` ≡ "5,000 PAD" — USD on the retail deploy;
    ///         see {LibVaipakam.effectivePadSymbol}). Any field `0` ⇒ its
    ///         library default (5k / 50k / 500k / 5M PAD). On the
    ///         *effective* (post-default) values the setter enforces
    ///         `floor < tier1 < tier2 < tier3` (PRM-060: two equal sizes
    ///         would prove two tiers with one trade) and each from
    ///         `MIN_TIER_SIZE_PAD` (1,000 PAD) to `MAX_TIER_SIZE_PAD`
    ///         (100,000,000 PAD, #5058) — so an all-zero call is a clean
    ///         "reset to defaults".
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
        if (!(f < t1 && t1 < t2 && t2 < t3)) revert NonMonotoneTierSizes(f, t1, t2, t3);
        // The sizes rise, so the two ends bound all four.
        LibSettingRange.requireIn("floorSizePad", f, LibVaipakam.MIN_TIER_SIZE_PAD, LibVaipakam.MAX_TIER_SIZE_PAD);
        LibSettingRange.requireIn("tier3SizePad", t3, LibVaipakam.MIN_TIER_SIZE_PAD, LibVaipakam.MAX_TIER_SIZE_PAD);
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.floorSizePad = floorPad;
        c.tier1SizePad = tier1Pad;
        c.tier2SizePad = tier2Pad;
        c.tier3SizePad = tier3Pad;
        emit LiquidityTierSizesSet(floorPad, tier1Pad, tier2Pad, tier3Pad);
    }

    // ─── Internal-liquidation match path (B.2) — config surface ────────

    /// @notice Emitted when the internal-match master kill-switch is
    ///         flipped. While `enabled == false`, the matching entry
    ///         point reverts `InternalMatchDisabled`.
    /// @custom:event-category informational/config
    event InternalMatchEnabledSet(bool enabled);

    /// @notice Flip the internal-liquidation match path's master
    ///         kill-switch. Default `false` on a fresh deploy.
    /// @dev    ADMIN_ROLE-only (TimelockController post-handover).
    ///         Per chain — enable on chains where matcher-bot infra
    ///         is live. See InternalLiquidationLedger.md §9.2.
    function setInternalMatchEnabled(bool enabled)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.storageSlot().protocolCfg.internalMatchEnabled = enabled;
        emit InternalMatchEnabledSet(enabled);
    }


    /// @notice One-call effective-values bundle for the internal-match
    ///         path, for the apps and the matcher bots.
    /// @return enabled The kill-switch.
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
            uint256 internalMatchIncentivePerLegBps,
            bool internalMatchIncentiveSet
        )
    {
        enabled = LibVaipakam.cfgInternalMatchEnabled();
        (internalMatchIncentivePerLegBps,,, internalMatchIncentiveSet) =
            LibFeeLevels.view_(LibFeeLevels.Fee.MatchFee, address(0));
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
            liqBonusBps: LibFeeLevels.assetRewardCapBps(asset),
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
        treasuryFeeBps = LibFeeLevels.interestShareBps();
        (loanInitiationFeeBps,,,) = LibFeeLevels.openingFee();
    }

    function getLiquidationConfig()
        external
        view
        returns (uint256 handlingFeeBps, uint256 maxSlippageBps, uint256 maxIncentiveBps)
    {
        handlingFeeBps = LibFeeLevels.handlingFeeBps();
        maxSlippageBps = LibVaipakam.cfgMaxLiquidationSlippageBps();
        (, maxIncentiveBps) = LibFeeLevels.callerReward();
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
        return LibFeeLevels.interestShareBps();
    }

    /// @notice Single-field getter for the loan-initiation fee.
    ///         Companion of {getTreasuryFeeBps}; same rationale.
    function getLoanInitiationFeeBps() external view returns (uint256) {
        (uint256 firstPeriodBps,,,) = LibFeeLevels.openingFee();
        return firstPeriodBps;
    }

    /// @notice The matcher's slice of the initiation fee charged, in basis
    ///         points (#4226, default 20%).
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
        return LibFeeLevels.fallbackSplit();
    }

    function getVpfiTierThresholds()
        external
        view
        returns (uint256 t1, uint256 t2, uint256 t3, uint256 t4)
    {
        return LibFeeLevels.tierThresholds();
    }

    function getVpfiTierDiscountBps()
        external
        view
        returns (uint256 t1, uint256 t2, uint256 t3, uint256 t4)
    {
        t1 = LibFeeLevels.tierDiscountBps(1);
        t2 = LibFeeLevels.tierDiscountBps(2);
        t3 = LibFeeLevels.tierDiscountBps(3);
        t4 = LibFeeLevels.tierDiscountBps(4);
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
            // The matcher's slice of the opening fee charged (BPS,
            // #4226). Set by `FeeLevelsFacet.setLifMatcherFeeBps`
            // within 0 to 30%; default 2000 (20%). Paid only to a
            // third party that made the fill.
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
        treasuryFeeBps = LibFeeLevels.interestShareBps();
        (loanInitiationFeeBps,,,) = LibFeeLevels.openingFee();
        liquidationHandlingFeeBps = LibFeeLevels.handlingFeeBps();
        maxLiquidationSlippageBps = LibVaipakam.cfgMaxLiquidationSlippageBps();
        (, maxLiquidatorIncentiveBps) = LibFeeLevels.callerReward();
        volatilityLtvThresholdBps = LibVaipakam.cfgVolatilityLtvThresholdBps();
        rentalBufferBps = LibVaipakam.cfgRentalBufferBps();
        (uint256 a, uint256 b, uint256 c, uint256 d) = LibFeeLevels.tierThresholds();
        tierThresholds = [a, b, c, d];
        tierDiscountBps = [
            LibFeeLevels.tierDiscountBps(1),
            LibFeeLevels.tierDiscountBps(2),
            LibFeeLevels.tierDiscountBps(3),
            LibFeeLevels.tierDiscountBps(4)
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
    /// @return minHealthFactor       1e18-scaled HF floor as set: what a
    ///                               new loan is held to when it has no
    ///                               tier, or while the tier caps are off.
    /// @return tieredAdmissionHealthFactor The HF floor a new loan WITH a
    ///                               tier is held to now: 1e18 while the
    ///                               tier caps are on (the cap is the
    ///                               buffer then), else `minHealthFactor`.
    ///                               An open loan keeps the floor it
    ///                               recorded when it opened.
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
            uint256 tieredAdmissionHealthFactor,
            uint256 vpfiInteractionPoolCap,
            uint256 maxInteractionClaimDays
        )
    {
        return (
            // Both floors as they stand now (#394), never the raw constant.
            LibVaipakam.minHealthFactor(),
            LibVaipakam.admissionHealthFactorFloor(1),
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
        emit GraceScheduleSet(LibGraceSchedule.set(buckets), buckets);
    }

    /**
     * @notice Put the schedule in the code, number 0, in force again for
     *         loans opened from now on.
     * @dev ADMIN_ROLE-only. Open loans keep the schedule they recorded, and a
     *      schedule set later takes a number never used before.
     */
    function clearGraceBuckets() external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibGraceSchedule.reset();
        emit GraceScheduleSet(0, LibGraceSchedule.rows(0));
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
     * @notice The schedule in force now for loans opened from now on.
     * @return buckets Its rows, or an empty array when it is the one in the
     *         code (number 0; its rows are `getGraceSchedule(0)`).
     */
    function getGraceBuckets()
        external
        view
        returns (LibVaipakam.GraceBucket[] memory buckets)
    {
        uint32 number = LibGraceSchedule.current();
        if (number != 0) buckets = LibGraceSchedule.rows(number);
    }

    /// @notice The rows of grace schedule `number`, the one a loan names in
    ///         its opening record. Refuses a number never set.
    function getGraceSchedule(uint32 number) external view returns (LibVaipakam.GraceBucket[] memory rows) {
        return LibGraceSchedule.rows(number);
    }

    /// @notice What a loan of `durationDays` opened now would record: the
    ///         number of its grace schedule, and the grace that schedule
    ///         gives its term, in seconds.
    function getOpeningGrace(uint256 durationDays) external view returns (uint32 number, uint256 graceSeconds) {
        number = LibGraceSchedule.current();
        graceSeconds = LibGraceSchedule.period(durationDays, number);
    }

    /**
     * @notice The grace of a loan opened NOW with the given term. It does not
     *         answer for an open loan, which keeps the schedule it opened
     *         with: read that loan's dates from `getLoanDeadlines`.
     * @param durationDays The term, in days.
     * @return graceSeconds The grace, in seconds.
     */
    function getEffectiveGraceSeconds(
        uint256 durationDays
    ) external view returns (uint256 graceSeconds) {
        return LibGraceSchedule.period(durationDays, LibGraceSchedule.current());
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
