// src/libraries/LibVaipakam.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDiamond} from "@diamond-3/libraries/LibDiamond.sol";
import {LibPriceGuard} from "./LibPriceGuard.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ISanctionsList} from "../interfaces/ISanctionsList.sol";
import {LibLoanClock} from "./LibLoanClock.sol";
import {LibTierRecord} from "./LibTierRecord.sol";
import {LibVaultLedger} from "./LibVaultLedger.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
// Numeraire generalization (b1) (T-047 prep): `OracleFacet.getAssetPrice`
// returns numeraire-quoted prices directly, so every comparison site
// compares numeraire-vs-numeraire with no boundary conversion. Since #3272
// part 2 the numeraire is the price guard's fixed identity: the Diamond
// keeps only its symbol (`numeraireSymbol`, recorded with the protocol
// registry) and reads every price through the guard.

/**
 * @title LibVaipakam
 * @author Vaipakam Developer Team
 * @notice This library provides shared storage and data structures for
 *         Vaipakam: fixed-rate, fixed-term lending and borrowing between users' own vaults.
 * @dev Used in the Diamond Standard (EIP-2535) to manage global state across facets.
 *      Storage is accessed via a specific slot to avoid collisions.
 *      Includes enums for asset types, liquidity, offer types, and loan statuses.
 *      Structs for Offers and Loans store key details.
 *      The Storage struct holds mappings and counters for offers, loans, vaults, and asset liquidity.
 *      No functions beyond storage access; all logic in facets.
 *      Expand for future phases (e.g., cross-chain, governance).
 *
 * @dev ─── Protocol-wide rounding convention ────────────────────────────
 *      All financial math uses Solidity's default integer division
 *      (rounds toward zero). Per formula, the direction is chosen so
 *      every wei of discrepancy favours a safe party. Per-site
 *      comments (`// Rounds DOWN — ...`) state the rationale at each
 *      division. Summary:
 *      - **LTV**: the final division rounds DOWN → under 1 BPS
 *        *under*-reported → borrower favour; its two legs err the other
 *        way (see Numeraire valuation below).
 *      - **Health Factor**: rounds DOWN → slightly under-reported →
 *        protocol favour (liquidation may trigger marginally earlier).
 *      - **Interest accrual (simple)**: rounds DOWN on
 *        `(principal * rateBps * elapsed) / (SECONDS_PER_YEAR *
 *        BASIS_POINTS)` → borrower favour by <=1 wei (standard
 *        simple-interest convention).
 *      - **Reward split per user per day**: rounds DOWN on
 *        `(halfPool * userInterest) / chainTotal` → sum-of-shares <=
 *        half-pool, dust retained as over-emission guard.
 *      - **Liquidation bonus**: rounds DOWN on `(proceeds * bps) /
 *        10000` → bonus under-paid by <=1 wei (treasury favour).
 *      - **Numeraire valuation** (`LibNumeraireValue`, #2419): one
 *        full-precision `amount * price * 1e18 / 10**(feedDec + tokenDec)`
 *        with a single rounding the caller names — debt and principal
 *        legs UP, collateral legs and threshold comparisons DOWN (lender
 *        favour by <=1e-18 numeraire unit per leg). Values are
 *        1e18-scaled; no risk path values in whole units.
 *
 *      New division on a money path MUST state direction + who it
 *      favours + why it's safe. Rounding UP is reserved for cases where
 *      rounding down is actively dangerous — today the debt legs of a
 *      numeraire valuation, where a floor would report a sub-unit debt
 *      as no debt.
 */
library LibVaipakam {
    using EnumerableSet for EnumerableSet.Bytes32Set; // #625 WI-2a — intent registry
    using EnumerableSet for EnumerableSet.UintSet; // #625 WI-2c — intent-loan registry

    /// @dev ERC-7201 namespaced storage slot for Vaipakam's global state.
    ///      Derived from: keccak256(abi.encode(uint256(keccak256("vaipakam.storage")) - 1)) & ~bytes32(uint256(0xff))
    ///      The `-1` and `& ~0xff` guard against collisions with Solidity's standard
    ///      storage layout (slot 0 for plain vars, `keccak256(key . pos)` for mappings).
    bytes32 internal constant VANGKI_STORAGE_POSITION =
        0x76f6f3ffb4e1cbadb2d289330bfeb7bd9d50e6e2407a61733161f6e3e1d10e00;

    // Constants (configurable via governance in Phase 2)
    uint256 constant MIN_HEALTH_FACTOR = 150 * 1e16; // 1.5 scaled to 1e18 — default admission floor (#394: now a runtime override default)
    /// @dev #394 Lever A — hard range-bounds for the runtime admission-HF-floor
    ///      override (`minHealthFactor()`). Floor 1.2e18: never let admission
    ///      drop into the thin <20%-buffer zone. Ceiling 2.0e18: a floor above
    ///      2.0 would make most liquid collateral un-borrowable. The constant
    ///      `MIN_HEALTH_FACTOR` (1.5e18) sits inside the band as the default.
    uint256 constant MIN_ADMISSION_HEALTH_FACTOR = 120 * 1e16; // 1.2e18
    uint256 constant MAX_ADMISSION_HEALTH_FACTOR = 200 * 1e16; // 2.0e18
    uint256 constant TREASURY_FEE_BPS = 1000; // 10% of interest (#3649 fee levels, owner decision 2026-11-17; was 200 = 2% under the #1352 freeze)
    /// @dev Pre-freeze 1% yield fee. The FROZEN grandfather fallback for a
    ///      snapshot-0 (pre-#957) open loan in {effectiveTreasuryFeeBps} — a
    ///      snapshot-0 loan resolves to this, NOT the live 200-bps default, so
    ///      the #1352 freeze can never retroactively reprice an already-open
    ///      loan from 1% → 2% at settlement.
    uint256 constant LEGACY_TREASURY_FEE_BPS = 100;
    /// @dev Universal 50% ceiling on any effective FEE discount (borrower LIF
    ///      and lender yield fee), redesign §F2/§F3 `min(d_hold + d_tariff,
    ///      5000)`. A per-tier discount is admin-tunable up to
    ///      `MAX_DISCOUNT_BPS = 9000` (90%), so this cap bounds the applied
    ///      fee reduction (and keeps the Full `+10%` own-side bump from
    ///      pushing a high tier past 50%). #1352.
    uint256 constant MAX_FEE_DISCOUNT_BPS = 5000;
    /// @dev #1347 (redesign §F2/§F3, rev 15) — the Full VPFI tariff own-side
    ///      fee-discount BONUS: a party that pays the `C*` Full tariff gets its
    ///      own-side fee discount bumped to `min(d_hold + 1000, 5000)`. Applied
    ///      to the borrower's Loan-Initiation Fee at accept (this PR) and, at
    ///      settlement, to the lender's yield fee (PR-6). The `MAX_FEE_DISCOUNT_BPS`
    ///      clamp keeps a high hold-tier from crossing 50% after the bump.
    uint256 constant FULL_MODE_FEE_DISCOUNT_BONUS_BPS = 1000;
    uint256 constant BASIS_POINTS = 10000;

    /// @notice #3621 — {Offer.lifecycleFlex} bits: a lender offer marks an
    ///         option "either" (it takes both borrower settings in a match).
    uint8 constant LIFECYCLE_FLEX_PARTIAL_REPAY = 1;
    uint8 constant LIFECYCLE_FLEX_PREPAY_LISTING = 2;
    /// @notice "This term or shorter": a full-term-interest lender offer
    ///         matches a full-term borrower offer of the same or a shorter
    ///         term; the loan runs the borrower's term and the interest is
    ///         owed for that term. Only on a full-term-interest offer (a
    ///         pro-rata offer already takes shorter terms).
    uint8 constant LIFECYCLE_FLEX_SHORTER_TERM = 4;
    /// @notice Every defined {Offer.lifecycleFlex} bit; any other is refused.
    uint8 constant LIFECYCLE_FLEX_MASK = 7;
    uint256 constant HF_SCALE = 1e18; // Health Factor precision
    uint256 constant HF_LIQUIDATION_THRESHOLD = 1e18; // HF < 1 for liquidation
    uint256 constant SECONDS_PER_YEAR = 365 days;
    uint256 constant DAYS_PER_YEAR = 365;
    uint256 constant ONE_DAY = 1 days;

    /// @notice T-086 Round-7 (Issue #355) — the floor for any
    ///         loan's grace duration. Used by the
    ///         `cfgPrepayListingDutchGraceMarginSec` setter to bound
    ///         the operator-set Dutch B-cond-3b safe-margin so a
    ///         misset can't pin `t_safe` outside the grace window
    ///         (see design doc §18.14). The on-chain saturating guard
    ///         inside B-cond-3b is the runtime defense-in-depth
    ///         fallback for legacy loans whose grace is shorter than
    ///         the configured margin. `1 days` matches the minimum
    ///         grace floor already enforced by `LibVaipakam.gracePeriod`
    ///         for short-duration loans.
    uint256 constant MIN_LOAN_GRACE_PERIOD = 1 days;
    // Pool-depth floor for classifying an asset as `Liquid` — 1,000,000
    // PAD units (the Predominantly Available Denominator: USD on the
    // retail deploy, whatever governance has rotated it to via T-048
    // otherwise — see {effectivePadSymbol}). Expressed in PAD × 1e6
    // units, i.e. `1_000_000 * 1e6` literally means "1,000,000 PAD".
    // {OracleFacet._v3DepthLiquid} computes a *real* depth-at-tick from
    // the asset/WETH v3-style pool (the WETH-leg virtual reserve
    // `L·√P/2⁹⁶` — or `L·2⁹⁶/√P` when WETH is token0 — valued at the
    // spot ETH/PAD feed, doubled, then × 1e6) and compares it to this.
    // (Pre-2026-05: the metric was `poolLiquidity × ethPrice` whose
    // magnitude was dominated by the paired token's decimals + unit
    // price, so this threshold was effectively "the pool isn't empty";
    // the metric was rewritten to a true PAD-denominated figure — see
    // that function's natspec.) Stays the binary `Liquid`/`Illiquid`
    // gate until the Piece-B slippage-at-`floorSizePad` rework (§4.4
    // step 3 in the design doc) replaces it with `cfgFloorSizePad()`;
    // the graded LTV tiers on top of this floor carry their own knobs
    // (`tier{1,2,3}SizePad` / `tier{1,2,3}MaxInitLtvBps`).
    uint256 constant MIN_LIQUIDITY_PAD = 1_000_000 * 1e6;
    // ─── Depth-tiered LTV (Piece B) — defaults + governance bounds ────
    // All sizes below are PAD × 1e6 units (USD on the retail deploy);
    // all `*_BPS` are basis points; the kill-switch
    // `depthTieredLtvEnabled` defaults `false` so a fresh deploy keeps
    // today's `HF ≥ 1.5` init gate. See
    // docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md §4.2-§4.3.
    // Slippage bound a simulated test trade must clear to count toward a
    // tier (and the binary `Liquid` floor once §4.4-step-3-proper lands).
    uint256 constant LIQUIDITY_SLIPPAGE_BPS_DEFAULT = 200; // 2%
    uint256 constant MIN_LIQUIDITY_SLIPPAGE_BPS = 25; // 0.25% — floor so a setter can't make the test absurdly strict
    uint256 constant MAX_LIQUIDITY_SLIPPAGE_BPS = 1000; // 10% — ceiling so it can't be loosened into meaninglessness
    // Pool spot must agree with its own `twapWindowSec` TWAP within this
    // band, else the pool is treated as recently-manipulated → `Illiquid`.
    uint256 constant TWAP_CONSISTENCY_BPS_DEFAULT = 300; // 3%
    uint256 constant MIN_TWAP_CONSISTENCY_BPS = 50; // 0.5%
    uint256 constant MAX_TWAP_CONSISTENCY_BPS = 1000; // 10%
    uint256 constant TWAP_WINDOW_SEC_DEFAULT = 30 minutes;
    uint256 constant MIN_TWAP_WINDOW_SEC = 5 minutes; // too short ⇒ trivially flash-manipulable
    uint256 constant MAX_TWAP_WINDOW_SEC = 1 days; // too long ⇒ stale, blocks legit fast moves
    // Simulated-swap test sizes for the floor + the three graded tiers.
    // ─── #3685 — collateral concentration ────────────────────────────
    // The pledged amount of a collateral asset, valued at the oracle, over
    // the sale size its effective liquidity tier is measured at. Defaults
    // and bounds (hundredths of a multiple; the step in bps). Changed only
    // by ADMIN_ROLE, the Timelock after handover.
    uint16 constant CONCENTRATION_CAUTION_X100_DEFAULT = 500;
    uint16 constant CONCENTRATION_CAUTION_X100_MIN = 200;
    uint16 constant CONCENTRATION_CAUTION_X100_MAX = 2000;
    uint16 constant CONCENTRATION_HIGH_X100_DEFAULT = 1000;
    uint16 constant CONCENTRATION_HIGH_X100_MAX = 5000;
    uint16 constant CONCENTRATION_STEP_BPS_DEFAULT = 1000;
    uint16 constant CONCENTRATION_STEP_BPS_MIN = 500;
    uint16 constant CONCENTRATION_STEP_BPS_MAX = 2500;
    // ─── #4164 — the exposure limit (PRC-540, PRM-066) ─────────────────
    // The most pledged in one asset, as a multiple (hundredths) of the size
    // of the lower of its measured and proven tiers. Always above the
    // platform High threshold, which is itself kept below it.
    uint16 constant EXPOSURE_LIMIT_X100_DEFAULT = 2000;

    /// @notice #4537 — a basket loan's closing line, in basis points of a
    ///         health factor of 1: below it the one basket liquidation entry
    ///         closes the loan; at or above it (and below 1) it reduces it.
    ///         Default 0.90 (owner decision 2026-12-15), bounded 0.80-0.95,
    ///         changed by ADMIN_ROLE (behind the timelock).
    uint16 constant BASKET_CLOSING_LINE_BPS_DEFAULT = 9000;
    uint16 constant BASKET_CLOSING_LINE_BPS_MIN = 8000;
    uint16 constant BASKET_CLOSING_LINE_BPS_MAX = 9500;
    uint16 constant EXPOSURE_LIMIT_X100_MAX = 10000;
    /// @dev Concentration levels, as `Storage.loanConcentrationAtInit` and
    ///      the views report them.
    uint8 constant CONCENTRATION_NORMAL = 0;
    uint8 constant CONCENTRATION_CAUTION = 1;
    uint8 constant CONCENTRATION_HIGH = 2;

    // ─── #3681 — standing instructions ──────────────────────────────
    // Defaults and outer bounds for the governed settings (health factors
    // 1e18-scaled). Changed only by ADMIN_ROLE, the Timelock after handover.
    uint64 constant STANDING_TRIGGER_MIN_HF_DEFAULT = 1.05e18;
    uint64 constant STANDING_TRIGGER_MAX_HF_DEFAULT = 1.45e18;
    uint64 constant STANDING_TARGET_MAX_HF_DEFAULT = 2e18;
    uint64 constant STANDING_MIN_MARGIN_HF_DEFAULT = 0.05e18;
    uint32 constant STANDING_TOPUP_INTERVAL_DEFAULT = 1 hours;
    /// @dev No governed value may set a trigger at or below 1.0 (the
    ///      liquidation line) or a target above 3.0.
    uint64 constant STANDING_HF_FLOOR = 1e18;
    uint64 constant STANDING_TARGET_CEILING = 3e18;
    uint64 constant STANDING_MIN_MARGIN_FLOOR = 0.01e18;
    uint64 constant STANDING_MIN_MARGIN_CEILING = 0.5e18;
    uint32 constant STANDING_TOPUP_INTERVAL_MIN = 5 minutes;
    uint32 constant STANDING_TOPUP_INTERVAL_MAX = 1 days;
    /// @dev The due-date repayment may run at most this long before the due
    ///      date (the holder's own setting, 0 = at the due date).
    uint32 constant STANDING_REPAY_LEAD_MAX = 1 days;

    // ─── Borrowing A — the list cap (BorrowingDesign §4) ─────────────
    /// @dev The default cap on a borrowing's stored list of loans, and its
    ///      governed bounds (design ruling 2026-11-20). Lowering the cap
    ///      refuses new entries only; it never cuts a list.
    uint8 constant BORROWING_MAX_LOANS_DEFAULT = 8;
    uint8 constant BORROWING_MAX_LOANS_MIN = 1;
    uint8 constant BORROWING_MAX_LOANS_MAX = 16;

    // ─── #3752 — exit before liquidation ─────────────────────────────
    // Defaults and outer bounds for the governed settings of the fourth
    // standing instruction (health factors 1e18-scaled). A field of
    // `ExitInstructionConfig` that reads 0 takes its default here.
    uint64 constant EXIT_LEVEL_MIN_HF_DEFAULT = 1.03e18;
    uint64 constant EXIT_LEVEL_MAX_HF_DEFAULT = 1.40e18;
    uint16 constant EXIT_TOLERANCE_MIN_BPS_DEFAULT = 50;
    /// @dev The tolerance a holder gets when they leave it at 0.
    uint16 constant EXIT_TOLERANCE_DEFAULT_BPS = 100;
    /// @dev No governed value may put the level at or below 1.0 (the
    ///      liquidation line) or above 2.0, or the least tolerance below
    ///      0.1%. The tolerance's upper bound is the manual route's cap
    ///      (`cfgMaxSwapToRepaySlippageBps`), read live.
    uint64 constant EXIT_LEVEL_CEILING = 2e18;
    uint16 constant EXIT_TOLERANCE_MIN_FLOOR_BPS = 10;
    /// @dev The two forms. `EXIT_FORM_NONE` = no instruction.
    uint8 constant EXIT_FORM_NONE = 0;
    uint8 constant EXIT_FORM_CLOSE = 1;
    uint8 constant EXIT_FORM_REDUCE = 2;

    uint256 constant FLOOR_SIZE_PAD_DEFAULT = 5_000 * 1e6; // clear ⇒ `Liquid`; fail ⇒ `Illiquid`
    uint256 constant TIER1_SIZE_PAD_DEFAULT = 50_000 * 1e6; // → Tier 1 (50% init-LTV)
    uint256 constant TIER2_SIZE_PAD_DEFAULT = 500_000 * 1e6; // → Tier 2 (60% init-LTV)
    uint256 constant TIER3_SIZE_PAD_DEFAULT = 5_000_000 * 1e6; // → Tier 3 (65% init-LTV)
    uint256 constant MIN_TIER_SIZE_PAD = 1_000 * 1e6; // floor for any size knob (1,000 PAD)
    // Per-tier init-LTV caps, applied as `min(assetRiskParams.loanInitMaxLtvBps,
    // tierNMaxInitLtvBps)` only while `depthTieredLtvEnabled`.
    uint256 constant TIER1_MAX_INIT_LTV_BPS_DEFAULT = 5000; // 50%
    uint256 constant TIER2_MAX_INIT_LTV_BPS_DEFAULT = 6000; // 60%
    uint256 constant TIER3_MAX_INIT_LTV_BPS_DEFAULT = 6500; // 65%
    // #3547 — the hard ceiling on every tier-LTV setter: no tier default
    // (`setTierMaxInitLtvBps`) and no tier governance ceiling
    // (`setTierLtvParams`) may exceed 82%, the library Tier-3 ceiling.
    uint256 constant MAX_TIER_INIT_LTV_BPS_CEIL = 8200; // 82%

    // ── Per-tier LIQUIDATION threshold (PR2 of internal-match work) ────
    // The LTV at which a loan becomes liquidatable, indexed by the
    // collateral asset's liquidity tier. Replaces the previous per-asset
    // `RiskParams.liqThresholdBps`.
    //
    // #999 (S1) / #1007 (S11) — tier numbering is: tier 1 = THINNEST tierable
    // liquidity (clears the $50k tier-1 probe but not $500k), tier 3 = DEEPEST
    // ($5M probe), matching the init-LTV caps above (tier 1 = 50% cap, tier 3 =
    // 65% cap) and `OracleFacet._liquidityTier`. A liquid asset that clears only
    // the $5k floor but not the $50k probe is untierable (tier 0, #1007), not
    // tier 1.
    // So the gradient runs deeper ⇒ HIGHER pre-liquidation LTV: a DEEP asset
    // (tier 3) can safely tolerate a higher LTV before liquidation because it
    // sells quickly with low slippage, while a THIN asset (tier 1) must be
    // liquidated earlier (lower threshold, wider cushion) to absorb slippage +
    // handling + liquidator bonus without bad debt. The pre-#999 defaults were
    // inverted (thin tier 1 got 90%), leaving thin collateral liquidatable only
    // at 90% LTV — the exact bad-debt shape this gradient exists to prevent.
    // Each `Loan` snapshots the EFFECTIVE value at `initiateLoan` onto
    // `Loan.liquidationLtvBpsAtInit`, so tier-degradation mid-loan never
    // re-gates existing loans.
    //
    // See docs/DesignsAndPlans/InternalLiquidationLedger.md §0 for the
    // user-locked decision trail. Defaults span a 5% gradient between
    // tiers, mirroring the 5% gradient on the init-LTV side (50/60/65
    // ⇒ 80/85/90).
    uint16 constant DEFAULT_TIER1_LIQUIDATION_LTV_BPS = 8_000; // 80% — thinnest
    uint16 constant DEFAULT_TIER2_LIQUIDATION_LTV_BPS = 8_500; // 85%
    uint16 constant DEFAULT_TIER3_LIQUIDATION_LTV_BPS = 9_000; // 90% — deepest
    // Hard range bounds enforced by `ConfigFacet.setTierLiquidationLtvBps`.
    // Floor 50% prevents an accidental "always liquidatable" misconfig;
    // ceiling 95% preserves the ≥5% LTV bad-debt buffer below 100% even
    // at the most permissive admin setting.
    uint16 constant MIN_TIER_LIQUIDATION_LTV_BPS = 5_000;      // 50%
    uint16 constant MAX_TIER_LIQUIDATION_LTV_BPS = 9_500;      // 95%

    // ── Internal-liquidation match path (B.2) defaults + hard bounds ───
    // See docs/DesignsAndPlans/InternalLiquidationLedger.md §0.
    //
    // The view-only matching path runs ahead of external liquidation.
    // Per-loan trigger is `loan.liquidationLtvBpsAtInit` (snapshotted
    // per-tier at init); two GLOBAL knobs configure how the priority
    // window above that trigger behaves:
    //
    // - `externalLiquidationPriorityWindowBps` — the LTV band ABOVE
    //   each loan's per-tier liquidation threshold where ONLY internal
    //   match liquidation is permitted (external `triggerLiquidation`
    //   reverts). When LTV crosses
    //   `loan.liquidationLtvBpsAtInit + externalLiquidationPriorityWindowBps`,
    //   external opens up. Default 200 BPS = 2% LTV window.
    //
    // - `internalMatchIncentivePerLegBps` — the matcher's fee per leg,
    //   on the debt the leg clears, out of the paying collateral, on top
    //   of the debt (the lender is paid first; the fee gives way when the
    //   collateral is short). Default 150 BPS = 1.5% (#4131, owner
    //   decision 2026-12-01: a fixed published figure, so nobody gains by
    //   waiting for a higher one). Cap 300 BPS = 3% per leg. No fee is
    //   taken for a flagged matcher or a party to a matched loan.
    //
    // Plus a kill-switch (`internalMatchEnabled`, default false).
    uint16 constant DEFAULT_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS = 200; // 2%
    uint16 constant MIN_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS = 0;       // governance can collapse the window
    uint16 constant MAX_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS = 500;     // 5% cap — keep bad-debt buffer above 100% LTV
    uint16 constant DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG = 150;     // 1.5% (#4131, owner 2026-12-01)
    uint16 constant MIN_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG = 0;           // governance can zero the bot incentive
    uint16 constant MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG = 300;         // 3% per leg ceiling
    // ── Treasury-conversion (T-600) governance defaults ────────────────
    // The target asset allocation for `TreasuryFacet.convertTreasuryAsset`
    // is a fully governance-configurable list of `(asset, bps)` entries —
    // see `TreasuryConvertTarget` + `s.treasuryConvertTargets`. This cap
    // bounds the per-conversion swap-leg count (gas).
    uint256 constant MAX_TREASURY_CONVERT_TARGETS = 8;
    // Eligibility gate: a conversion may run once the accumulated
    // numeraire-value (1e18-scaled — USD by post-deploy default) of an
    // input token clears this threshold, OR the max interval lapses —
    // whichever comes first.
    uint256 constant TREASURY_CONVERT_USD_THRESHOLD_DEFAULT = 10_000e18; // $10k
    uint32 constant TREASURY_CONVERT_MAX_INTERVAL_DAYS_DEFAULT = 30;     // 30 days
    uint8 constant MAX_LIQUIDITY_TIER = 3;
    uint256 constant LTV_SCALE = 10000; // Basis points (e.g., 7500 = 75%)
    uint256 constant RENTAL_BUFFER_BPS = 500; // 5% buffer for NFT rentals
    uint256 constant VOLATILITY_LTV_THRESHOLD_BPS = 11000; // 110% LTV for fallback (1.1x loan value)
    uint256 constant MAX_LIQUIDATION_SLIPPAGE_BPS = 600; // 6% max slippage on DEX liquidation swaps (README §7)
    uint256 constant MAX_LIQUIDATOR_INCENTIVE_BPS = 300; // 3% cap on dynamic liquidator incentive (README §3)
    // T-090 — Swap-to-Repay (borrower-initiated DEX swap from collateral
    // to principal at repay time). Tighter than MAX_LIQUIDATION_SLIPPAGE_BPS
    // because the caller is the borrower, not an adversarial liquidator
    // on a clock — the borrower picks the moment and can abort if the
    // chain has gapped against them, so a 3% cap is appropriate.
    uint256 constant MAX_SWAP_TO_REPAY_SLIPPAGE_BPS = 300; // 3% max slippage on swap-to-repay (T-090)
    uint256 constant LIQUIDATION_HANDLING_FEE_BPS = 200; // 2% of proceeds to treasury on successful DEX liquidation (README §3)
    // ── Phase 4 of AutonomousLtvAndOracleFallback.md — tier-LTV cache constants ──
    //
    // #3547 (owner decision 2026-11-11) — each tier's init LTV is its
    // DEFAULT (`TIER{1,2,3}_MAX_INIT_LTV_BPS_DEFAULT`, 50 / 60 / 65%, or
    // the value governance sets) until a fresh peer reading replaces it;
    // a peer reading may move it down or up, but never above the tier's
    // GOVERNANCE CEILING below (55 / 69 / 82% until `setTierLtvParams`
    // sets others). A reading above the ceiling is clipped to it at the
    // read; a reading below the old box floor is honoured — there is no
    // floor. See {effectiveTierMaxInitLtvBps}.
    uint16 constant TIER1_LTV_CEIL_BPS  = 5500;    // 55%
    uint16 constant TIER2_LTV_CEIL_BPS  = 6900;    // 69%
    uint16 constant TIER3_LTV_CEIL_BPS  = 8200;    // 82%

    // Per-tier haircut applied to the peer-consensus reading before it
    // is cached. Tier-3 (deepest, highest absolute-dollar exposure)
    // takes a 5pp conservative haircut; Tier-1 / Tier-2 take the peer
    // reading as it is (the ceiling still applies at the read).
    uint16 constant TIER1_LTV_HAIRCUT_BPS = 0;
    uint16 constant TIER2_LTV_HAIRCUT_BPS = 0;
    uint16 constant TIER3_LTV_HAIRCUT_BPS = 500;   // 5pp

    // Cache TTLs.
    uint256 constant TIER_LTV_CACHE_SOFT_TTL = 7 days;
    uint256 constant TIER_LTV_CACHE_HARD_TTL = 14 days;

    // ─── FlashLoanLiquidationPath.md §4 — per-tier liquidation-discount bounds ─
    //
    // The flash-loan / liquidator-buys-at-discount path
    // (`RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted`) settles at
    // `debt-plus-discount-VALUE` priced from oracles: the liquidator
    // delivers `totalDebt` of the principal asset and receives the
    // borrower's collateral at a per-tier discount, profiting on the
    // spread between oracle-priced seizure and external DEX execution
    // (typically via a same-tx flash-loan).
    //
    // Per-tier shape: Tier 1 is the THINNEST qualifying tier and
    // therefore carries the widest discount band (liquidator slippage
    // on a thin order-book is higher → bigger incentive needed to
    // attract competing liquidators). Tier 3 is the deepest tier and
    // carries the tightest band — execution risk is small so the
    // liquidator doesn't need much haircut to be profitable.
    // Cross-tier monotonic invariant enforced at the setter:
    //   T1 default ≥ T2 default ≥ T3 default
    // (and the same for governance-configured values).
    //
    // Bounds are constitution-level — changing them requires a
    // source-code change + audit, not a configuration call. The
    // `ConfigFacet.setTierLiqDiscountBps` setter clamps governance
    // writes inside `[FLOOR, CEIL]` so a hostile-governance attack
    // cannot push the discount to a degenerate value (0% would
    // starve the liquidator market; 50% would gut borrower surplus).
    uint16 constant TIER1_LIQ_DISCOUNT_FLOOR_BPS = 300;   // 3.0%
    uint16 constant TIER1_LIQ_DISCOUNT_CEIL_BPS  = 1500;  // 15.0%
    uint16 constant TIER2_LIQ_DISCOUNT_FLOOR_BPS = 300;   // 3.0%
    uint16 constant TIER2_LIQ_DISCOUNT_CEIL_BPS  = 1000;  // 10.0%
    uint16 constant TIER3_LIQ_DISCOUNT_FLOOR_BPS = 200;   // 2.0%
    uint16 constant TIER3_LIQ_DISCOUNT_CEIL_BPS  = 800;   // 8.0%

    // Library defaults — match the user-ratified figures in
    // `docs/DesignsAndPlans/FlashLoanLiquidationPath.md` §3. Tier 1's
    // 770 BPS (7.7%) matches Aave V3's WBTC `liquidationBonus`
    // encoding 10770 (= 10000 + 770) — chosen so external liquidator
    // tooling already calibrated to Aave's discount math sees a
    // familiar magnitude on Vaipakam.
    uint16 constant TIER1_LIQ_DISCOUNT_DEFAULT_BPS = 770;  // 7.7%
    uint16 constant TIER2_LIQ_DISCOUNT_DEFAULT_BPS = 600;  // 6.0%
    uint16 constant TIER3_LIQ_DISCOUNT_DEFAULT_BPS = 500;  // 5.0%

    // Multi-peer / multi-asset consensus rules.
    // Peer divergence tolerance — how far apart two peers' LTV readings
    // can be on the same asset before we treat them as "contested" and
    // drop the asset from the tier aggregation. Set wide enough to
    // tolerate the structural Aave-vs-Compound disagreement: Aave's
    // per-asset LTVs (governance-set after risk-team modeling) are
    // systematically more conservative than Compound's borrow
    // collateral factors — empirically the spread for mid-cap assets
    // (LINK, UNI) sits at 20–30pp without anyone being "wrong",
    // because the two protocols have different liquidation models +
    // different risk-bonus structures. Set to 30pp so honest peer
    // disagreement doesn't reject the asset; manipulation (or peer
    // governance attack) would have to push values >30pp apart to
    // dodge this gate.
    uint16 constant PEER_DIVERGENCE_TOLERANCE_BPS = 3000;
    uint8 constant TIER_MIN_PEER_READINGS = 2;             // ≥ 2 peers agree per asset
    uint8 constant TIER_MIN_ASSET_READINGS = 2;            // ≥ 2 reference assets reporting per tier

    // Partial-liquidation close-factor cap (item 2 of liquidator hardening).
    // 10_000 BPS = 100% i.e. no cap by default — the keeper picks the
    // smallest fraction that restores HF >= 1. Governance can tighten
    // (e.g. to Aave-style 5_000 = 50%) via
    // `ConfigFacet.setMaxPartialLiquidationCloseFactorBps` if it ever
    // wants a per-call ceiling — useful for very long-tail collateral
    // where any single partial above N% slippage is risky. The 10_000
    // ceiling is also the hard upper bound at the setter: a partial
    // can never swap more than 100% of remaining collateral, by definition.
    uint256 constant MAX_PARTIAL_LIQUIDATION_CLOSE_FACTOR_BPS_DEFAULT = 10_000;
    // #395 graduated partial-liquidation sizing (Approach A). The two HF
    // thresholds are BPS-of-HF_SCALE; the dust floor is a 1e18-scaled
    // numeraire value — the scale {RiskFacet._computeNumeraireValues}
    // returns ($1k == 1_000e18; #2419 — it was whole units before). See the
    // per-field notes below.
    //  - Target HF ceiling: a routine partial may not leave the borrower
    //    above this HF (prevents over-liquidation). Default HF 1.20.
    //    Bounded (1.05, 1.50] so it always sits strictly above the HF=1.00
    //    restore floor and never above MIN_HEALTH_FACTOR (1.50).
    uint256 constant PARTIAL_LIQ_TARGET_HF_CEILING_BPS_DEFAULT = 12_000;
    uint256 constant MIN_PARTIAL_LIQ_TARGET_HF_CEILING_BPS = 10_500; // HF 1.05
    uint256 constant MAX_PARTIAL_LIQ_TARGET_HF_CEILING_BPS = 15_000; // HF 1.50
    //  - Deep-underwater HF: at/below this HF the ceiling is waived (allow
    //    aggressive delever to the hard close-factor cap). Default HF 0.95.
    //    Bounded [0.80, 0.99] — always strictly below the HF=1.00 floor.
    uint256 constant PARTIAL_LIQ_DEEP_UNDERWATER_HF_BPS_DEFAULT = 9_500;
    uint256 constant MIN_PARTIAL_LIQ_DEEP_UNDERWATER_HF_BPS = 8_000; // HF 0.80
    uint256 constant MAX_PARTIAL_LIQ_DEEP_UNDERWATER_HF_BPS = 9_900; // HF 0.99
    //  - Dust floor: gates the dust waiver/prevention. UNITS: a 1e18-scaled
    //    numeraire value, the scale {RiskFacet._computeNumeraireValues}
    //    returns (#2419). DEFAULT 0 ⇒ DISABLED (Codex r3 P2): there is no
    //    universally-correct default because the active numeraire can be
    //    rotated away from USD, so a hard-coded $1k default would
    //    mis-classify ordinary loans as dust on a non-USD deployment.
    //    Governance sets an explicit floor in the deploy's numeraire (fixed
    //    at deploy since #3272) to switch dust handling on. A nonzero floor is bounded
    //    to [1, 100_000] numeraire units: the cap so a misconfigured floor
    //    can't turn every routine partial into a full close, the minimum so
    //    a value written on the pre-#2419 whole-unit scale (every one of
    //    which is below 1e18) is refused by name instead of silently
    //    reading as a floor of a fraction of a cent.
    uint256 constant MIN_LIQUIDATION_DUST_FLOOR_NUMERAIRE = 1e18;
    uint256 constant MAX_LIQUIDATION_DUST_FLOOR_NUMERAIRE = 100_000e18;
    // #2760 — the smallest fill a standing lender intent may advertise, valued
    // in the active numeraire (1e18-scaled) by the one shared value rule when
    // the intent is set. A stored 0 reads as the default; the setter bounds a
    // non-zero value to [MIN, MAX] so a mistyped floor can neither readmit dust
    // intents nor shut every ordinary lender out.
    uint256 constant MIN_INTENT_FILL_NUMERAIRE_DEFAULT = 100e18;
    uint256 constant MIN_INTENT_FILL_NUMERAIRE_FLOOR = 1e18;
    uint256 constant MIN_INTENT_FILL_NUMERAIRE_CEIL = 1_000_000e18;
    // #3242 — the smallest offer anyone may post, valued in the active
    // numeraire (1e18-scaled) by the one shared value rule. It binds only an
    // offer whose principal can be priced: an unpriced principal (an illiquid
    // token, an NFT) is never refused for having no value. A stored 0 reads
    // as the default ($10 at the owner's decision, 2026-11-07, the same on
    // every chain); the setter bounds a non-zero value to [MIN, MAX].
    uint256 constant MIN_OFFER_VALUE_NUMERAIRE_DEFAULT = 10e18;
    uint256 constant MIN_OFFER_VALUE_NUMERAIRE_FLOOR = 1e18;
    uint256 constant MIN_OFFER_VALUE_NUMERAIRE_CEIL = 1_000_000e18;

    // #3359 — the forced-sale floor by depth tier (owner decision 2026-11-08,
    // "Balanced"). A forced sale of collateral that clears the deepest probe
    // ($5M at <=2% impact) may lose at most 2.5% to the market, $500k 3.5%,
    // $50k 4.5%, and only while the pair is calm (no move over 2% against
    // either of the last two hourly price checkpoints) and the collateral
    // covers at least 110% of the debt. Anything else uses the full
    // `cfgMaxLiquidationSlippageBps` (6%) at once. A stored 0 reads as the
    // default; the setter bounds every non-zero value.
    uint16 constant SALE_FLOOR_TIER1_BPS_DEFAULT = 450;
    uint16 constant SALE_FLOOR_TIER2_BPS_DEFAULT = 350;
    uint16 constant SALE_FLOOR_TIER3_BPS_DEFAULT = 250;
    uint16 constant SALE_FLOOR_TIER_BPS_MIN = 100;
    uint16 constant SALE_FLOOR_CALM_MOVE_BPS_DEFAULT = 200;
    uint16 constant SALE_FLOOR_CALM_MOVE_BPS_MIN = 50;
    uint16 constant SALE_FLOOR_CALM_MOVE_BPS_MAX = 1_000;
    uint16 constant SALE_FLOOR_CUSHION_BPS_DEFAULT = 11_000;
    uint16 constant SALE_FLOOR_CUSHION_BPS_MIN = 10_500;
    uint16 constant SALE_FLOOR_CUSHION_BPS_MAX = 20_000;
    // #3358 — the maker's price-move guard (owner decision 2026-11-08): the
    // most the collateral/principal rate may move between the guard being
    // recorded and a fill, as the offer's creator chose it. A guard tighter
    // than half a percent would refuse fills on ordinary oracle noise; one
    // looser than half the price guards nothing. 0 = no guard.
    uint16 constant OFFER_PRICE_GUARD_BPS_MIN = 50;
    uint16 constant OFFER_PRICE_GUARD_BPS_MAX = 5_000;
    // #3242 — the most offers one wallet may have open at once, every offer
    // type counted. A stored 0 reads as the default; the setter bounds a
    // non-zero value to [MIN, MAX] so a mistyped cap can neither shut
    // ordinary users out nor lift the bound entirely.
    uint256 constant MAX_OPEN_OFFERS_PER_WALLET_DEFAULT = 25;
    uint256 constant MAX_OPEN_OFFERS_PER_WALLET_FLOOR = 5;
    uint256 constant MAX_OPEN_OFFERS_PER_WALLET_CEIL = 1_000;
    uint256 constant LOAN_INITIATION_FEE_BPS = 20; // 0.2% fee deducted from ERC-20 principal at loan initiation (rev-8 fee freeze, #1352; was 10 = 0.1%). Charged once at accept — no post-init reader, so the bump affects new originations only (open loans already paid their LIF)
    /// @dev #4226 — the simple opening fee (replaces the #3649 term curve).
    ///      A loan of `t` days pays, on its principal `P`:
    ///      - `t <= n`: `P · r1 · t / n` (the first period, by the day);
    ///      - `t > n`:  `P · (r1 + y · (t − n) / 365)` (the yearly rate by
    ///        the day after it).
    ///      Defaults: `r1` {LIF_FIRST_PERIOD_BPS_DEFAULT} (the same figure as
    ///      {LOAN_INITIATION_FEE_BPS}), `n` {LIF_FIRST_PERIOD_DAYS_DEFAULT},
    ///      `y` {LIF_YEARLY_BPS_DEFAULT}. Each is a bounded setting
    ///      (`FeeLevelsFacet.setLoanInitiationFee`); the amount is read only
    ///      through `LibInitiationFee`.
    uint256 constant LIF_FIRST_PERIOD_BPS_DEFAULT = LOAN_INITIATION_FEE_BPS;
    uint256 constant LIF_FIRST_PERIOD_DAYS_DEFAULT = 30;
    uint256 constant LIF_YEARLY_BPS_DEFAULT = 80; // 0.8% a year (owner decision 2026-12-02, #4226)
    /// @dev The rule's year, in days. Fixed, not a setting.
    uint256 constant LIF_YEAR_DAYS = 365;

    /// @dev #4226 — the split of an initiation fee's remainder, and of an
    ///      extension's added fee, between the treasury and the reserve
    ///      (owner decision 2026-12-02): the treasury's part, default 50%, a
    ///      setting bounded 25% to 75%.
    uint256 constant FEE_REMAINDER_TREASURY_BPS_DEFAULT = 5_000;
    uint256 constant FEE_REMAINDER_TREASURY_BPS_MIN = 2_500;
    uint256 constant FEE_REMAINDER_TREASURY_BPS_MAX = 7_500;
    /// @dev #3649 stage 3 — the treasury floor on its share of an ERC-20
    ///      loan's interest: 1% of the interest (owner decision 2026-11-15,
    ///      `ShortfallReserveDesign.md` section 8).
    uint256 constant FEE_FLOOR_INTEREST_BPS_DEFAULT = 100;

    /// @dev #4226 — the paid slices of the initiation fee charged (owner
    ///      decision 2026-12-02): each a fixed rate of the fee the borrower
    ///      is charged, bounded 0 to 30%, and the three together (matcher,
    ///      integrator, inviter) at most 50%, so the remainder is never under
    ///      half of the fee charged. The integrator's default is 20%; the
    ///      matcher's is {LIF_MATCHER_FEE_BPS}; the inviter's is
    ///      {REFERRAL_SHARE_BPS_DEFAULT}.
    uint256 constant INTEGRATOR_SHARE_BPS_DEFAULT = 2_000;
    uint256 constant FEE_SLICE_BPS_MAX = 3_000;
    uint256 constant FEE_SLICES_SUM_BPS_MAX = 5_000;
    /// @dev #3722 / #4226 — the referral (`ReferralFeeShareDesign.md`): the
    ///      invited borrower's reduction, a rate of the fee after the hold
    ///      discount, and the inviter's slice, a rate of the fee charged
    ///      (default 10% each, owner decisions 2026-11-17 and 2026-12-02, a
    ///      setting bounded 0 to 30%), for the period fixed when the user
    ///      binds (default 180 days, bounded 30 to 365).
    uint256 constant REFERRAL_CUT_BPS_DEFAULT = 1_000;
    uint256 constant REFERRAL_SHARE_BPS_DEFAULT = 1_000;
    uint256 constant REFERRAL_RATE_BPS_MAX = 3_000;
    uint256 constant REFERRAL_PERIOD_DAYS_DEFAULT = 180;
    uint256 constant REFERRAL_PERIOD_DAYS_MIN = 30;
    uint256 constant REFERRAL_PERIOD_DAYS_MAX = 365;
    /// @dev #3720 — an integrator's public record counts a loan that defaults
    ///      or is liquidated within this long of opening.
    uint256 constant INTEGRATOR_EARLY_DEFAULT_WINDOW = 7 days;
    // Fallback-path split (README §7): lender gets principal + accrued
    // interest + {FALLBACK_LENDER_BONUS_BPS} of principal; treasury gets
    // {FALLBACK_TREASURY_BPS} of principal; borrower gets the remainder.
    // Both are governance-configurable via {ConfigFacet.setFallbackSplit},
    // applied prospectively — each Loan snapshots the effective values at
    // `initiateLoan` so the dual-consent contract at offer creation is
    // never retroactively altered. Stored zero ⇒ use these defaults.
    uint256 constant FALLBACK_LENDER_BONUS_BPS = 300; // 3% lender bonus on fallback path
    uint256 constant FALLBACK_TREASURY_BPS = 200; // 2% treasury cut on fallback path
    // ─── Range Orders Phase 1 constants (docs/RangeOffersDesign.md) ─────
    // Cancel cooldown: when an offer has zero matches against it
    // (`amountFilled == 0`), `cancelOffer` reverts until this many seconds
    // after `Offer.createdAt`. Blunts the cancel-front-run attack on both
    // the matching path (§9.2 of the design) and the direct accept (#664),
    // whatever `partialFillEnabled` says. Partial-filled offers can be
    // cancelled immediately because the lender has already committed value.
    uint256 constant MIN_OFFER_CANCEL_DELAY = 5 minutes;
    // ── #195 — GTT / offer-expiry horizon cap ────────────────────────────
    // Upper bound on `expiresAt - block.timestamp` at `createOffer`. A
    // user posting a multi-decade "1000-year offer" would lock storage
    // (and pre-vaulted assets) far past any plausible economic window
    // for free; capping the horizon at one year forces the creator to
    // re-post if they really want a long-lived offer, and lets the
    // permissionless-clear path reclaim genuinely abandoned slots
    // within a bounded grief window. The floor is implicit:
    // `expiresAt > block.timestamp` (also enforced at createOffer).
    uint256 constant MAX_OFFER_EXPIRY_HORIZON = 365 days;
    // ── Lender-sale listing lifecycle (LenderEarlyWithdrawalUXDesign,
    //    prerequisite items 1 + 14 + the borrower action window) ─────────
    // A lender-sale listing freezes the BORROWER's partial-repay and
    // collateral-withdrawal paths while it stands (PartialWithdrawalFacet /
    // RepayFacet guards), so a listing may never be open-ended: the seller
    // picks a duration inside [MIN, MAX], and the resulting expiry is
    // additionally clamped at the loan's own maturity so a listing can
    // never be filled inside the grace window (item 1).
    uint256 constant MIN_SALE_LISTING_SECONDS = 1 hours;
    uint256 constant MAX_SALE_LISTING_SECONDS = 30 days;
    // After a listing ends WITHOUT completing (seller cancel, or expiry /
    // stale teardown), the loan may not be re-listed until this cooldown
    // passes. Without it, a seller (or their keeper) could chain bounded
    // listings back-to-back and front-run the borrower's newly unblocked
    // partial-repay / collateral-withdrawal transaction every time —
    // recreating the indefinite freeze the mandatory expiry exists to
    // remove. The cooldown guarantees the borrower a real action window
    // between listings (design: "borrower action window").
    uint256 constant SALE_RELIST_COOLDOWN_SECONDS = 1 days;
    // Loan duration cap defaults + bounds (Findings 00025).
    // ProjectDetailsREADME §2 mandates `1 ≤ durationDays ≤ 365` with
    // on-chain enforcement so external callers cannot bypass the
    // frontend validation. Default is 365 days; admin can re-tune via
    // `ConfigFacet.setMaxOfferDurationDays(uint16)` within the
    // [floor, ceil] bounds below. The floor prevents an accidental
    // "1 day max" lockout (a bricked governance call that locks every
    // user out of placing a meaningful offer); the ceiling caps how
    // far governance can stretch the interest formula
    // `principal × rate × days / 365` before its accuracy degrades
    // for multi-year loans. Lower bound at offer creation is the
    // existing `durationDays == 0 → InvalidOfferType` check (so the
    // minimum loan duration is 1 day; that's not governance-tunable).
    uint16 constant MAX_OFFER_DURATION_DAYS_DEFAULT = 365;
    uint16 constant MIN_OFFER_DURATION_DAYS_FLOOR = 7;
    uint16 constant MAX_OFFER_DURATION_DAYS_CEIL = 4385; // 12+ years
    /// @dev #4226 — the matcher's slice of the initiation fee charged, when a
    ///      matcher made the fill: default 20% (owner decision 2026-12-02), a
    ///      setting bounded 0 to {FEE_SLICE_BPS_MAX}.
    uint256 constant LIF_MATCHER_FEE_BPS = 2_000;

    /// @dev Auto-pause defaults + bounds (Phase 1 follow-up). Default
    ///      30 min: long enough for human incident-response, short
    ///      enough that a false-positive doesn't strand users. Floor
    ///      5 min so admin can't stealth-disable by setting to ~0.
    ///      Ceiling 2 hours so a compromised watcher's worst case is
    ///      a 2-hour freeze (admin can short-circuit via `unpause()`).
    uint256 constant AUTO_PAUSE_DURATION_DEFAULT = 1800; // 30 min
    uint256 constant MIN_AUTO_PAUSE_SECONDS = 300; // 5 min
    uint256 constant MAX_AUTO_PAUSE_SECONDS = 7200; // 2 hours

    /// @dev T-032 — Notification fee (per loan-side) defaults + bounds.
    ///      A flat VPFI QUANTITY (see the M1 paragraph below), deducted on
    ///      first paid-tier notification fired by the off-chain
    ///      hf-watcher. The default covers Push Protocol channel-side
    ///      delivery costs at the operator's expected notification volumes
    ///      (~5-10 notifications per loan lifetime); the floor prevents
    ///      governance accidentally setting it to ~0 and starving the
    ///      channel, and the ceiling caps the worst-case per-loan bill if
    ///      governance misfires upward.
    ///
    ///      This paragraph used to open "denominated in the ACTIVE
    ///      NUMERAIRE (1e18-scaled)" with a "Default 2.0 numeraire-units",
    ///      which #1346 retired — and it contradicted BOTH the paragraph
    ///      directly below it and the constant directly beneath, which is
    ///      `5e17`, i.e. 0.5 VPFI, not 2.0 of anything. A reader taking the
    ///      first half at face value would price this fee through an oracle
    ///      that the bill path does not consult.
    ///
    ///      Recycling M1 (#1346, governor §4.1/§13/§14.2) — the fee is a
    ///      **flat native-VPFI tariff**: the stored value IS the VPFI wei
    ///      amount billed, a quantity, not a numeraire figure converted
    ///      through a price. There is no oracle step and no
    ///      `VPFI_PER_ETH_FIXED_PHASE1` peg in the bill path — the launch
    ///      conversion class (§14.2) is forbidden, so a flat tariff
    ///      replaces the retired ETH/numeraire conversion. The default
    ///      `0.5 VPFI` preserves the ≈0.5-VPFI bill the old
    ///      `$2 ÷ ($4000 × 1e-3)` conversion produced at typical prices.
    ///      The fee has **no numeraire linkage**: it is a VPFI quantity,
    ///      never a fiat-denominated value, and it is tuned only via
    ///      `ConfigFacet.setNotificationFee`.
    uint256 constant NOTIFICATION_FEE_DEFAULT = 5e17; // 0.5 VPFI (flat tariff)
    uint256 constant MIN_NOTIFICATION_FEE_FLOOR = 1e17; // 0.1 VPFI
    uint256 constant MAX_NOTIFICATION_FEE_CEIL = 50 * 1e18; // 50 VPFI

    /// @dev T-032 — Phase 1 fixed VPFI/ETH rate. **Dormant since
    ///      Recycling M1 (#1346):** the notification-fee bill path — its
    ///      last on-chain consumer — moved to a flat native-VPFI tariff
    ///      (the §14.2 conversion class is forbidden at launch), so this
    ///      peg no longer has a code caller. Retained as the documented
    ///      Phase-2 VPFI/ETH relationship should a peg-based helper be
    ///      reintroduced once VPFI has a market. Original intent below.
    ///
    ///      VPFI doesn't have a real market price yet; the fee math was
    ///      anchored to ETH/numeraire times this fixed rate so VPFI got a
    ///      synthetic numeraire quote without needing a tradable VPFI
    ///      market:
    ///        `vpfiAmount = feeNumeraire
    ///                       / (ethPriceNumeraire × VPFI_PER_ETH_FIXED_PHASE1)`
    ///      where `VPFI_PER_ETH_FIXED_PHASE1 = 1e15` (1 VPFI = 0.001
    ///      ETH, both 18-dec). The constant is unit-agnostic — it
    ///      describes the VPFI-to-ETH peg, independent of the active
    ///      numeraire. When VPFI lists on an exchange (Phase 2),
    ///      governance can replace this fixed rate with a live
    ///      VPFI/numeraire feed without needing the USD intermediate
    ///      that the pre-b1 design carried.
    uint256 constant VPFI_PER_ETH_FIXED_PHASE1 = 1e15;
    // Sanity ceiling on `interestRateBpsMax` at offer creation. Below
    // 100% APR equivalent (10000 bps). Tighter would risk rejecting
    // legitimate distressed-borrower offers; higher would let pranks
    // / typo-grade offers spam the book.
    uint256 constant MAX_INTEREST_BPS = 10_000;
    // #400 (hardening) / #2748 — the band a registered rate model's quote is
    // clamped to around the caller's reference (market) rate. Its half-width
    // is the tighter of a POINTS cap and a share of the reference, widened to
    // a points floor:
    //     halfWidth = max(minPoints, min(maxPoints, ref × relative / 10_000))
    // so the band is [ref − halfWidth, ref + halfWidth] (floored at 0). Points
    // are absolute APR basis points (500 = 5 percentage points). With the
    // defaults a 1% market allows 0%–2% (the floor), a 4% market 2%–6% (the
    // share) and a 12% market 7%–17% (the cap). The share keeps a low market
    // from admitting a multiple of itself; the floor keeps a zero or tiny
    // market from pinning every automated quote to the reference.
    uint256 constant RATE_MODEL_MAX_DEVIATION_BPS_DEFAULT = 500;   // cap: ± 5 percentage points
    uint256 constant MIN_RATE_MODEL_MAX_DEVIATION_BPS = 50;        // ± 0.5 points — a model that can't move at all is pointless
    uint256 constant MAX_RATE_MODEL_MAX_DEVIATION_BPS = 2_500;     // ± 25 points — caps how far automation can drift from market
    uint256 constant RATE_MODEL_RELATIVE_DEVIATION_BPS_DEFAULT = 5_000; // share: ± 50% of the reference rate
    uint256 constant MIN_RATE_MODEL_RELATIVE_DEVIATION_BPS = 500;       // ± 5% of the reference
    uint256 constant MAX_RATE_MODEL_RELATIVE_DEVIATION_BPS = 10_000;    // ± 100% of the reference (0% to twice the market)
    uint256 constant RATE_MODEL_MIN_DEVIATION_BPS_DEFAULT = 100;   // floor: ± 1 percentage point
    uint256 constant MIN_RATE_MODEL_MIN_DEVIATION_BPS = 10;        // ± 0.1 points
    uint256 constant MAX_RATE_MODEL_MIN_DEVIATION_BPS = 500;       // ± 5 points (and never above the cap; the setter checks)

    // ─── T-034 — Periodic Interest Payment defaults + bounds ─────────────
    // See docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md.
    //
    // Cadence interval lookup table (in days). The `intervalDays` library
    // helper returns these for the four non-`None` cadences. None → 0.
    uint256 constant PERIODIC_INTERVAL_MONTHLY_DAYS = 30;
    uint256 constant PERIODIC_INTERVAL_QUARTERLY_DAYS = 90;
    uint256 constant PERIODIC_INTERVAL_SEMI_ANNUAL_DAYS = 180;
    uint256 constant PERIODIC_INTERVAL_ANNUAL_DAYS = 365;

    // Pre-notify lead time. Single knob shared between the maturity
    // pre-notify lane and the new periodic-checkpoint pre-notify lane in
    // the off-chain hf-watcher. Range narrow on purpose: <1 day misses
    // weekend-buffer; >14 days creates noise that trains users to ignore
    // the alert. Default 3 mirrors the existing maturity-warning cadence.
    uint8 constant PERIODIC_PRE_NOTIFY_DAYS_DEFAULT = 3;
    uint8 constant PERIODIC_PRE_NOTIFY_DAYS_FLOOR = 1;
    uint8 constant PERIODIC_PRE_NOTIFY_DAYS_CEIL = 14;

    // Principal threshold above which the lender can opt the loan into a
    // finer-than-mandatory cadence (Monthly / Quarterly / SemiAnnual on
    // any duration; finer-than-Annual on multi-year). Denominated in
    // numeraire-units (1e18-scaled). Default $100k under USD-as-
    // numeraire (post-deploy default; b1 — read from Chainlink ETH/USD
    // via `ethNumeraireFeed`). Floor $1k stops a
    // misconfigured "everyone qualifies" setting; ceiling $10M caps the
    // worst-case "nobody qualifies" misfire.
    uint256 constant PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_DEFAULT = 100_000 * 1e18;
    uint256 constant PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_FLOOR = 1_000 * 1e18;
    uint256 constant PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_CEIL = 10_000_000 * 1e18;

    uint256 constant KYC_TIER0_THRESHOLD_NUMERAIRE = 1_000 * 1e18; // Tier0 max
    uint256 constant KYC_TIER1_THRESHOLD_NUMERAIRE = 10_000 * 1e18; // Tier1 max
    uint256 constant MAX_FEE_EVENTS_ITER = 10_000; // Max feeLedger entries scanned per window query in MetricsFacet

    // ─── T-044 — duration-tiered loan-default grace bounds ───────────────
    // The grace period applied between a loan's `endTime` and the moment
    // {DefaultedFacet.markDefaulted} can fire is a function of the loan's
    // original `durationDays`. Short loans get a short grace; long loans
    // get a longer one. Both the bucket threshold (`maxDurationDays`)
    // AND the per-bucket grace (`graceSeconds`) are admin-configurable
    // via {ConfigFacet.setGraceBuckets}, with `gracePeriod()` falling back
    // to the compile-time default schedule when storage is empty.
    //
    // **Schedule shape — fixed 6-slot positional table**:
    // The schedule is exactly 6 slots; admin can edit the values inside
    // each slot but cannot add or remove rows. Each slot carries its own
    // hard bounds for BOTH the duration threshold and the grace period
    // (see {graceSlotBounds}). This gives operators the flexibility to
    // tune values within sensible per-slot windows — a < 7 day bucket
    // can never be set to a 90-day grace, a < 365 day bucket can never
    // be flipped down to a 1-hour grace.
    //
    // Slot 5 is the catch-all (`maxDurationDays == 0`); it covers any
    // loan duration above slot 4's threshold and is governed only by its
    // own grace bounds (no duration ceiling).
    //
    // Defended against compromised-admin attacks the same way every other
    // governance setter is (see T-033) — every value is range-checked at
    // the setter and the bounds themselves are compile-time constants.
    uint256 constant GRACE_BUCKETS_FIXED_COUNT = 6;
    // Absolute floor / ceiling — every per-slot bound below stays inside
    // these. Belt-and-braces guard against a future per-slot-bound bump
    // that accidentally breaks the global invariants (TZ tolerance + max
    // lender lock-up).
    uint256 constant GRACE_SECONDS_MIN = 1 hours;
    uint256 constant GRACE_SECONDS_MAX = 90 days;

    // ─── VPFI Discount Tier Table (docs/TokenomicsTechSpec.md §6) ────────
    // Tiered fee discount gated purely by the user's vault VPFI balance.
    // A single platform-level consent flag (vpfiDiscountConsent) governs
    // both borrower Loan Initiation Fee and lender Yield Fee discounts.
    // Tier resolution is a pure balance check — no Chainlink dependency —
    // so the tier gate is deterministic and cheap to compute.
    //
    // Tier | Vault VPFI range       | Discount | Lender Yield | Borrower Init
    //   0  | < 100                   |     0%   |       1%     |        0.1%
    //   1  | 100 ≤ x < 1,000         |    10%   |     0.9%     |       0.09%
    //   2  | 1,000 ≤ x < 5,000       |    15%   |    0.85%     |      0.085%
    //   3  | 5,000 ≤ x ≤ 20,000      |    20%   |     0.8%     |       0.08%  (20k inclusive)
    //   4  |       x > 20,000        |    24%   |    0.76%     |      0.076%
    //
    // Discount BPS are applied to the NORMAL fee:
    //   effectiveFeeBps = normalFeeBps * (BASIS_POINTS - tierDiscountBps) / BASIS_POINTS
    //
    // Boundary semantics matter at the T3/T4 split: exactly 20,000 VPFI is
    // T3 (not T4), so the check is strictly `> 20_000e18` for T4.
    uint256 constant VPFI_TIER1_MIN = 100 * 1e18; // T1 starts at ≥ 100
    uint256 constant VPFI_TIER2_MIN = 1_000 * 1e18; // T2 starts at ≥ 1,000
    uint256 constant VPFI_TIER3_MIN = 5_000 * 1e18; // T3 starts at ≥ 5,000
    uint256 constant VPFI_TIER4_THRESHOLD = 20_000 * 1e18; // T4 starts strictly ABOVE this
    uint256 constant VPFI_TIER1_DISCOUNT_BPS = 1000; // 10%
    uint256 constant VPFI_TIER2_DISCOUNT_BPS = 1500; // 15%
    uint256 constant VPFI_TIER3_DISCOUNT_BPS = 2000; // 20%
    uint256 constant VPFI_TIER4_DISCOUNT_BPS = 2400; // 24%

    // ─── VPFI Reward Pools (docs/TokenomicsTechSpec.md §3, §4, §7) ───────
    // Hard caps on each Phase-1 emission category. The diamond pays
    // claims from its own VPFI balance; a cumulative paid-out counter
    // enforces these caps at claim time.
    // #687-B: VPFI_STAKING_POOL_CAP (24%) was removed with the 5% staking
    // yield. The freed supply allocation is an owner tokenomics decision
    // tracked under #687 / #694; this constant no longer gates any claim.
    uint256 constant VPFI_INTERACTION_POOL_CAP = 69_000_000 * 1e18; // 30% of supply
    // Reward base for interaction daily pool — multiplied by the
    // schedule's annualRate and `dt / 365` to size each day's emission.
    uint256 constant VPFI_INITIAL_MINT = 23_000_000 * 1e18;
    // Max days walked in a single claimInteractionRewards() call — bounds
    // gas cost for long-dormant users without denying access.
    uint256 constant MAX_INTERACTION_CLAIM_DAYS = 30;
    // Default per-user daily cap on platform-interaction reward payouts
    // (docs/TokenomicsTechSpec.md §4). Expressed as "whole VPFI per 1 ETH
    // of eligible interest" — 500 ≡ 0.5 VPFI per 0.001 ETH. Applied
    // independently on the lender and borrower sides each day. The
    // effective cap is admin-configurable via
    // {InteractionRewardsFacet.setInteractionCapVpfiPerEth}; a stored
    // zero falls back to this constant (see {getInteractionCapVpfiPerEth}).
    uint256 constant INTERACTION_CAP_DEFAULT_VPFI_PER_ETH = 500;

    // ─── VPFI recycling balance governor (#1222, design
    //     VpfiRecyclingBalanceGovernorDesign.md) ──────────────────────────
    /// @dev Platform-favouring margin the recycling governor retains from
    ///      absorption before sizing the coupled reward budget
    ///      (`recycledBudget = (10000 − marginBps)/10000 × Ā`). Default 5%.
    ///      Stored `0` ⇒ this default (see {cfgRecycleMarginBps}); a literal
    ///      0% is expressed as `1` bp — `0` is the reset-to-default sentinel.
    uint16 constant RECYCLE_MARGIN_DEFAULT_BPS = 500; // 5%
    /// @dev Hard ceiling on the retained margin (25%). The setter range is
    ///      `[1, RECYCLE_MARGIN_MAX_BPS]`; `0` resets to the default.
    uint16 constant RECYCLE_MARGIN_MAX_BPS = 2_500; // 25%
    /// @dev Governor PR-3b (#1217 §3.1) — trailing-window width `W` for the
    ///      absorption average `Ā[D] = Σ_{d∈(D−W..D]} credited[d] / W`.
    ///      Compile-time constant, ratified fixed at 7 (governor §11.3 —
    ///      one auditable economic knob beats two interacting ones). ALWAYS
    ///      divide by W, zero-padding the pre-launch prefix: dividing by
    ///      elapsed days would count a launch-day spike ≈2.6×, violating
    ///      the ≤1× lifetime-contribution bound (Codex r2).
    uint256 constant RECYCLE_TRAILING_WINDOW_DAYS = 7;
    /// @dev #1222 M4 C1 (#1567) — trailing window for the per-chain SURPLUS
    ///      flag, in days. `VpfiCrossChainRecyclingDesign.md` §3.6 sizes the
    ///      knob against a chain's "trailing 30-day average daily budget".
    ///
    ///      **Deliberately NOT {RECYCLE_TRAILING_WINDOW_DAYS}**, and this is
    ///      load-bearing rather than an oversight. That constant is the
    ///      ABSORPTION window `Ā`, ratified fixed at 7 under governor §11.3
    ///      ("one auditable economic knob beats two interacting ones").
    ///      Reusing it would couple an OPS FLAGGING window to REWARD
    ///      ECONOMICS: an operator retuning when a flag appears would
    ///      silently change how every chain's budget is sized. Different
    ///      quantity (funded budget vs absorption), different purpose
    ///      (operator visibility vs sizing), so they get different windows.
    ///      §11.3's rationale is about interacting ECONOMIC knobs; this one
    ///      feeds no economic computation and is not a second such knob.
    uint256 constant RECYCLE_SURPLUS_WINDOW_DAYS = 30;
    /// @dev #1222 M4 C1 (#1567) — upper bound for the surplus multiple `N`.
    ///      A year of runway is already far past any operational meaning; the
    ///      bound exists so a fat-fingered value cannot silently disable the
    ///      flag by making it unreachable (the failure mode a max-less knob
    ///      has, since too LARGE reads as "never flag" rather than erroring).
    uint16 constant RECYCLE_SURPLUS_MULTIPLE_MAX = 365;
    /// @dev RL-3 (#1305, VpfiRecyclingLoopClosureDesign §6 — ratified
    ///      §10.2) — bounds for the post-claimability reward claim horizon
    ///      `H` (days). The ratified default is 365; the knob is bounded
    ///      below at 180 so governance can never spring a short horizon on
    ///      dormant claimants, and above at 1095 so the liability tail
    ///      stays genuinely bounded. Stored `0` ⇒ the feature is DARK
    ///      (deploy default): nothing expires, no clock runs.
    uint32 constant REWARD_CLAIM_HORIZON_MIN_DAYS = 180;
    uint32 constant REWARD_CLAIM_HORIZON_MAX_DAYS = 1095;
    /// @dev RL-3 — the ratified ≥90-day activation notice floor: after every
    ///      horizon activation (including a re-activation following a dark
    ///      reset), NO entry may expire before this many days have passed,
    ///      regardless of how stale its first-claimable stamp is. This is
    ///      what makes a dark interval safe: disabling and re-enabling the
    ///      feature always re-grants dormant claimants a fresh notice window.
    uint32 constant REWARD_CLAIM_HORIZON_NOTICE_DAYS = 90;
    /// @dev RL-3 (Codex #1317 r7) — the maximum observation gap, in days,
    ///      that the expiry sweep will credit as continuously
    ///      claim-executable time. An interval between two executable
    ///      observations longer than this might hide a funding outage or a
    ///      sanction and is NOT counted toward the horizon+notice threshold,
    ///      so an entry can only be reaped after keepers have observed it
    ///      claim-executable with no gap over this bound across the whole
    ///      window. Bounds the largest outage that could pass undetected;
    ///      keepers sweep far more often than weekly, so this is slack.
    uint32 constant REWARD_CLAIM_NOTICE_MAX_OBS_GAP_DAYS = 7;
    /// @dev RL-4 (#1306, ratified §10.3) — the recycled-stream allocation
    ///      register's hard ceiling on the keeper-budget weight (50%).
    uint16 constant RECYCLE_REGISTER_KEEPER_MAX_BPS = 5_000;
    /// @dev RL-4 — forward-reserve depth `RESERVE_N` (ratified default 7):
    ///      the register never consumes bucket capacity below
    ///      `RESERVE_N × Ā` — at least one trailing week of coupled budget
    ///      stays in the bucket for future days. Compile-time constant
    ///      (one auditable economic knob beats two interacting ones).
    uint256 constant RECYCLE_FORWARD_RESERVE_DAYS = 7;

    /// @dev #1347 (M2 PR-5a/5b) — the Full-tariff schedule coefficient `K`
    ///      in the LIF·year absorption formula
    ///      `C* = baseLif_list × tYears × K` (formula doc §F4, rev 15). Unit:
    ///      "VPFI-1e18 per 1.0 numeraire-unit (1e18) of list LIF per year".
    ///      Default `5e18` ⇒ 5 VPFI per whole numeraire-unit of list LIF per
    ///      year, so a 20-USDC list LIF on a 30-day loan absorbs ≈8.22 VPFI
    ///      per Full party. This is the SUCCESSOR to the ETH·day tariff knob,
    ///      which rev 14+ forbade wiring and #1956 removed. Read via
    ///      {cfgTariffKPerLifYear}.
    uint256 constant TARIFF_K_PER_LIF_YEAR_DEFAULT = 5e18; // 5 VPFI / list-LIF-numeraire / year
    uint256 constant TARIFF_K_PER_LIF_YEAR_MIN = 1e17; // 0.1 VPFI / list-LIF-numeraire / year
    uint256 constant TARIFF_K_PER_LIF_YEAR_MAX = 5e19; // 50 VPFI / list-LIF-numeraire / year

    /// @dev #1353 (M2 PR-5c) — `m_reward`, the reward-cap haircut (BPS) in the
    ///      loan-side interaction-reward cap
    ///      `loanSideRewardCapOpen = ½ × C* × (BPS − m_reward) / BPS`. Default
    ///      200 (2%). A stored `0` is a VALID configured value under the setter,
    ///      but because the loan-side cap is stamped from
    ///      {cfgRewardHaircutBps} at open (never re-read live), the `0`-⇒-default
    ///      remap lives only in the accessor for the never-configured deploy. See
    ///      the formula doc §F6b. Read via {cfgRewardHaircutBps}.
    uint16 constant REWARD_HAIRCUT_DEFAULT_BPS = 200; // 2%
    uint16 constant REWARD_HAIRCUT_MAX_BPS = 2000; // 20% ceiling on m_reward

    /// @dev #1351 (M2 PR-2) — the D1 share-of-pool cap: the share of ONE day's
    ///      side-half that a SINGLE user may take on a SINGLE side, in BPS.
    ///      `C[d] = sideHalf[d] × bps / BASIS_POINTS`, an absolute VPFI amount.
    ///
    ///      Bounded on BOTH sides by the setter, deliberately. A too-LOW value
    ///      would throttle every honest claimant on a thin day; a too-HIGH one
    ///      would defeat the anti-concentration purpose of the cap entirely
    ///      (at 10_000 a single user could take a whole side-half). Read via
    ///      {cfgUserSideShareCapBps}; a never-configured `0` ⇒ the default.
    uint16 constant USER_SIDE_SHARE_CAP_DEFAULT_BPS = 2000; // 20%
    uint16 constant USER_SIDE_SHARE_CAP_MIN_BPS = 50; // 0.5% floor
    uint16 constant USER_SIDE_SHARE_CAP_MAX_BPS = 5000; // 50% ceiling

    // Shared errors consolidated in IVaipakamErrors.sol

    /**
     * @notice Enum for supported asset types.
     * @dev ERC20 for tokens, NFT721 for unique NFTs, NFT1155 for semi-fungible NFTs.
     */
    enum AssetType {
        ERC20,
        ERC721,
        ERC1155
    }

    /**
     * @notice #4537 — how a loan's or an offer's collateral is held.
     * @dev    `Single`: the single collateral fields name it. `Basket`: two
     *         or three ERC-20 legs in {Storage.loanBasketLegs} /
     *         {Storage.offerBasketLegs}, and the single fields stay empty.
     *         Not stored: a record holds a basket exactly when its leg record
     *         is not empty (`LibLoanCollateral.isBasket`). The collateral
     *         views report it (`BasketFacet.getLoanCollateral`).
     */
    enum CollateralKind {
        Single,
        Basket
    }

    /// @notice #4537 — the fewest and the most legs a basket holds.
    uint8 constant BASKET_MIN_LEGS = 2;
    uint8 constant BASKET_MAX_LEGS = 3;

    /**
     * @notice #4537 — one leg of a basket: an ERC-20 asset.
     * @dev    On a loan: `amount` pledged, `openingCapBps` the leg's opening
     *         cap stamped at opening, `lenderCapBps` the lender's own cap for
     *         the asset. On a borrower's offer: `amount` offered, caps zero.
     *         On a lender's offer: an accepted asset with the lender's own cap
     *         (`lenderCapBps`, zero = the tier's cap alone), amount zero.
     *         `minLineBps` (#4475, per leg) is the borrower's bound: the
     *         lowest liquidation line it accepts for the leg's asset (0 =
     *         any). On a borrower's offer and a loan it is the borrower's; on
     *         a lender's offer it is zero, as a field that does not apply.
     *         Written only through `LibLoanCollateral`.
     */
    struct BasketLeg {
        address asset;
        uint256 amount;
        uint16 openingCapBps;
        uint16 lenderCapBps;
        uint16 minLineBps;
    }

    /**
     * @notice #4537 A2 — what a basket loan's leg was stamped with at
     *         opening, beside its opening cap: the leg's liquidity tier and
     *         that tier's liquidation line. The health factor reads the line
     *         and the borrowing power groups legs by the tier, so a later
     *         change of either never moves an open loan's figures, as a
     *         single-asset loan's stamps do not move.
     * @dev    One per leg, in the leg record's order. Written once, only by
     *         `BasketFacet.stampBasketLegs` in the opening transaction.
     */
    struct BasketLegStamp {
        uint8 tier;
        uint16 liquidationLineBps;
    }

    /// @notice #4537 A2 — the weakest-leg share W: each tier's legs count at
    ///         most W / (1 - W) times what the tiers above it count. 50% by
    ///         default (owner decision 2026-12-14), bounded 25% to 75%,
    ///         changed by ADMIN_ROLE (behind the timelock).
    uint16 constant BASKET_WEAKEST_LEG_SHARE_BPS_DEFAULT = 5000;
    /// @dev #4829 (PRM-133) — the lowest tier allowed in a basket: unset
    ///      reads the deepest tier; the setting runs from the thinnest (1) to
    ///      the deepest (3).
    uint8 constant BASKET_LOWEST_TIER_DEFAULT = 3;
    uint8 constant BASKET_LOWEST_TIER_MIN = 1;
    uint8 constant BASKET_LOWEST_TIER_MAX = 3;
    uint16 constant BASKET_WEAKEST_LEG_SHARE_BPS_MIN = 2500;
    uint16 constant BASKET_WEAKEST_LEG_SHARE_BPS_MAX = 7500;

    /**
     * @notice Enum for asset liquidity status.
     * @dev Liquid if Chainlink feed and DEX pool exist; Illiquid otherwise (includes all NFTs).
     */
    enum LiquidityStatus {
        Liquid,
        Illiquid
    }

    /**
     * @notice #671 — per-vault progressive risk-access tier.
     * @dev Default-init `0 == BlueChipOnly`, so every fresh vault starts at
     *      the safest tier with NO migration (zero-init storage = the strictest
     *      gate). A user opts UP — never down by accident — only by its
     *      owner's direct call to `RiskAccessFacet`. An offer's required
     *      level is the MAX (riskier) of its two legs' required levels — a
     *      blue-chip leg needs `BlueChipOnly` (0), an illiquid leg needs
     *      `IlliquidCustom` (2) — so the riskier leg governs and a vault must
     *      hold at least that level to transact the pair.
     *
     *      The tiers map to liquidity bands derived on-chain (NO governance
     *      allow-list — see `docs/DesignsAndPlans/ProgressiveRiskAccessDesign.md`):
     *        - `BlueChipOnly`  — only blue-chip assets: the numeraire basket
     *          (WETH + the configured PAA quote assets) OR an asset that earns
     *          `getEffectiveLiquidityTier == 3` (the O6 numeraire-basket union).
     *        - `BroadLiquid`   — any liquid (tier ≥ 1) asset. No per-pair step:
     *          the tier opt-up itself is the consent and the quantitative
     *          LTV/HF check still applies (design RD-1).
     *        - `IlliquidCustom`— illiquid / unpriced assets, with explicit
     *          per-pair consent.
     */
    enum RiskAccessLevel {
        BlueChipOnly,
        BroadLiquid,
        IlliquidCustom
    }

    /**
     * @notice #1566 closure 3 — this Diamond's role in the reward mesh.
     * @dev    Resolved by {rewardRole}, which is TOTAL over the role storage.
     *         The order is the resolution order and the zero value is
     *         `Canonical` deliberately: this enum is never persisted, so no
     *         default-value hazard exists, and reading the resolver is the
     *         only supported way to obtain it.
     *
     *         - `Canonical`    — `isCanonicalRewardChain`. Base; the schedule
     *           and the delivered ledger's ingress live here.
     *         - `Mirror`       — non-canonical with a configured base. Bounded
     *           by what was DELIVERED to it.
     *         - `Unconfigured` — never written into a role by either setter. A
     *           single-chain deploy: no delivery, no residual, no
     *           counterparty. Keeps canonical / single-chain semantics.
     *         - `Detached`     — WAS in a role and no longer has one. Has
     *           spent delivery backing it cannot re-earn, so it fails closed.
     *
     *         `Unconfigured` and `Detached` share the same two field values
     *         and are separated only by {Storage.rewardRoleConfigured}. They
     *         are NOT interchangeable: collapsing them either freezes live
     *         single-chain deploys or hands a detached chain an unbounded
     *         allowance.
     */
    enum RewardRole {
        Canonical,
        Mirror,
        Unconfigured,
        Detached
    }

    /**
     * @notice #1566 slice 4 (design §5b / §5d) — the attribution rows of the
     *         delivered reward custody. The `RewardCustodyHolder` keeps no
     *         ledger; these rows, in {Storage.rewardCustodyRows}, say what
     *         each part of its balance IS, and only the Diamond credits or
     *         debits them. Two invariants hold across every writer: the sum
     *         of the rows never exceeds the holder's balance, and no row
     *         goes negative.
     *
     *         Append-only, like every enum a mapping is keyed on: a
     *         reordering would relabel live balances.
     *
     *         - `LiveFresh`      — delivered, counted, not yet paid: the
     *           backing the delivered-fresh bound spends.
     *         - `Recycled`       — value relocated from elsewhere in the
     *           system; already bounded by the recycled ledger.
     *         - `Recovery`       — stranded returns awaiting redispatch,
     *           entitlement-bounded. The `…FromRecovery` dispatches draw
     *           ONLY here.
     *         - `Overage`        — arrived above what any entitlement can
     *           claim.
     *         - `PendingSurplus` — a `Detached` era's terminal remainder,
     *           awaiting an active era. Distinct from `Recovery` on purpose:
     *           a recovery dispatch must never be able to draw a surplus.
     *         - `Intent`         — held against a stated, not yet executed
     *           intent.
     *         - `Unclassified`   — arrived without a composition the ledger
     *           can attribute; visible, never spendable as fresh.
     *         - `Restitution`    — the deficit-covering portion of an
     *           ingress on a chain whose paid side exceeds its received
     *           side (the §5c deficit split).
     *         - `Resolving`      — 3b-ii-A2 (#2305): a staged obligation's
     *           HOLD between the pages of its resolution — the epoch legs
     *           its batch pages have consumed and the live recycled residual
     *           its reservation took, held against the record until its last
     *           page pays them out or its unwind returns them. Never a
     *           payout row: what enters it leaves only to a destination the
     *           record names or back to the row it came from.
     *
     *         Retired-ERA rows (one per era) live in
     *         `Storage.custodyEras[era].holderRow` (slice 4 PR C-1), summed
     *         by `custodyEraRowsTotal` into the attributed total; they are
     *         written only by the role-change carry-forward and the
     *         era-terminal release.
     */
    enum RewardCustodyRow {
        LiveFresh,
        Recycled,
        Recovery,
        Overage,
        PendingSurplus,
        Intent,
        Unclassified,
        Restitution,
        Resolving,
        /// @dev #2459 r5 — a PROVISIONAL compensation's value, HELD APART until
        ///      the day's broadcast settles it: counted as neither delivered nor
        ///      uncounted, backing nothing, carried by no era move. Confirmation
        ///      counts it and credits it to the day's era like any arrival;
        ///      demotion moves it, untouched, into `Unclassified`.
        Provisional,
        /// @dev #1566 sanctions rule (owner 2026-10-14) — reward earned BEFORE a
        ///      confirmed flag, set apart per wallet (`rewardSanctionsHeld`):
        ///      already paid out of the pool and the delivered ledger, backing
        ///      nothing, carried by no era move, released only to its wallet
        ///      once it is no longer barred.
        SanctionsHeld
    }

    /**
     * @notice Enum for offer types.
     * @dev Lender offers to lend, Borrower requests to borrow.
     */
    enum OfferType {
        Lender,
        Borrower
    }

    /**
     * @notice #125 — DEX-style fill-mode flavour of an offer.
     * @dev `PARTIAL` is the default (zero-init storage = today's
     *      Range-Orders Phase-1 partial-fill behaviour) so every legacy
     *      offer keeps working without a migration.
     *
     *      `AON` ("All-or-Nothing") rejects any non-full fill at match
     *      time. To make the invariant unambiguous, `createOffer`
     *      requires `amount == amountMax` on AON offers (a non-trivial
     *      range under AON is structurally meaningless — the only fill
     *      that ever lands is the full one).
     *
     *      `IOC` ("Immediate-or-Cancel") layers on `expiresAt` from
     *      #195 — the offer is partial-fillable, but only inside the
     *      time window the creator set. Past `expiresAt` the lazy-
     *      expiry gate kicks in and the unmatched remainder is
     *      cleanable via the permissionless `cancelOffer` path.
     *      `createOffer` requires `expiresAt > 0` on IOC offers; the
     *      flag itself is descriptive metadata for indexers/UI to
     *      surface "IOC, 60s window" rather than "GTT until <date>"
     *      — the runtime enforcement is shared with GTT.
     *
     *      `FOK` and `POST` were considered and deferred:
     *        - POST ("post-only / maker-only") would prevent the offer
     *          from being the taker of another offer; in Vaipakam every
     *          offer is structurally a maker (the acceptor is the
     *          caller of `acceptOffer` or the matcher bot, never an
     *          offer), so POST is a no-op.
     *        - FOK ("Fill-or-Kill") is strictly stricter than AON —
     *          must fill in full in the same block or revert. AON is
     *          a better fit for lending's slower match cadence.
     *      Both excluded from this enum to keep the enum surface tight;
     *      can be appended later without breaking storage layout.
     */
    enum FillMode {
        Partial,
        Aon,
        Ioc
    }

    /**
     * @notice #1351 (M2 PR-2) — which cap family prices a finalized reward day.
     * @dev Deliberately an EXPLICIT per-day stamp rather than something derived
     *      from the cap value: a ShareOfPool day may legitimately carry
     *      `dayUserSideCapVpfi18 == 0` (dust / zero-emission), so
     *      "cap value is zero ⇒ legacy" would silently hand that day to the
     *      UNCAPPED legacy path. Claim and sweep therefore fail CLOSED when an
     *      armed (post-`D*`) day has no mode written.
     *
     *      `LegacyEthRatio` is value 0 so every pre-cutover day that was
     *      finalized before this field existed keeps its historical meaning
     *      (the #1008 entry-independent threshold in `dayCapThreshold18`)
     *      without a migration.
     */
    enum CapMode {
        LegacyEthRatio,
        ShareOfPool
    }

    /**
     * @notice T-034 — cadence at which the borrower must settle accrued
     *         interest during the loan's lifetime.
     * @dev `None` is today's behavior — terminal-only repayment. The four
     *      finer values correspond to fixed intervals (30 / 90 / 180 /
     *      365 days). For loans with `durationDays > 365` the contract
     *      enforces a minimum cadence of `Annual`. For all loans, the
     *      cadence interval must be strictly less than `durationDays`
     *      (a cadence whose first checkpoint lands at or after maturity
     *      is meaningless). For loans where either side is illiquid,
     *      cadence MUST be `None` (the auto-liquidate path requires
     *      both assets to be DEX-swappable). See
     *      docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §3.
     *      Lookup helper: `intervalDays(cadence)` returns the matching
     *      day count or 0 for `None`.
     */
    enum PeriodicInterestCadence {
        None,
        Monthly,
        Quarterly,
        SemiAnnual,
        Annual
    }

    /**
     * @notice Where a loan came from (#3851), stated on its opening event
     *         with a reference whose meaning the kind sets.
     * @dev    Accept: a direct accept of a stored offer (reference = that
     *         offer's id). BookMatch: a match whose lender side is a stored
     *         offer (reference = that offer's id): two stored offers, or an
     *         instant borrow filled from a lender's offer on the book. Slot:
     *         a fill from an Auto-lend slot (reference = the slot number; the
     *         slot's owner is the loan's lender). SignedOffer: a
     *         fill of an offer signed off the book (reference = the signed
     *         offer's hash). CollectionParent: a fill of a collection offer
     *         (reference = the parent offer's id). RateAuction: a filled bid
     *         of a rate auction opened at its settle (#4132; reference = the
     *         bid's id, which names its auction; the bidder is the loan's
     *         lender). Append-only.
     */
    enum LoanSource {
        Accept,
        BookMatch,
        Slot,
        SignedOffer,
        CollectionParent,
        RateAuction
    }

    /**
     * @notice Enum for loan statuses.
     * @dev Active during term, Repaid on successful closure, Defaulted on failure, Settled after both parties claim.
     */
    /**
     * @notice Loan lifecycle status.
     * @dev `FallbackPending` is the interim state entered when a DEX
     *      liquidation swap fails or would exceed the 6% slippage ceiling
     *      (README §§148-152, 298). In this state:
     *        - The lender may claim immediately (no borrower grace window).
     *        - The borrower may still cure by `addCollateral` (if HF/LTV
     *          is restored, the loan reverts to `Active` and the fallback
     *          snapshot is cancelled) or by `repayLoan` in full (loan
     *          transitions to `Repaid`, snapshot cancelled).
     *        - The borrower MAY NOT claim collateral until the lender
     *          claim finalizes and the status transitions to `Defaulted`.
     *      Once `claimAsLender` starts, it either retries the swap
     *      successfully (proceeds path) or falls back to the collateral
     *      split — either outcome sets the status to `Defaulted`.
     */
    enum LoanStatus {
        Active,
        Repaid,
        Defaulted,
        Settled,
        FallbackPending,
        // Internal-liquidation match path (B.2) terminal state. Set by
        // the matching entry point (PR4+) on a fully-matched loan
        // (both legs cleared). Loans where the match only cleared
        // part of the balance stay `Active` with reduced
        // principal/collateral (partial-match α from §7 of
        // InternalLiquidationLedger.md). Append-only at the end so
        // existing `uint8` ABI reads of `LoanStatus` stay stable.
        // PR3 reserves the enum slot; no facet sets this status
        // until the PR4 execution body lands.
        InternalMatched
    }

    /**
     * @notice NFT-position lifecycle status stamped on Vaipakam position NFTs.
     * @dev Distinct from `LoanStatus` because NFTs begin life as offer
     *      receipts (pre-loan) and outlive the loan through the claim phase.
     *      Stored on-chain as the enum; stringified only at `tokenURI()`.
     *      `None` is the default for uninitialized tokens — treat as
     *      equivalent to `OfferCreated` for rendering purposes.
     */
    enum LoanPositionStatus {
        None,
        OfferCreated,
        LoanInitiated,
        LoanRepaid,
        LoanDefaulted,
        LoanLiquidated,
        LoanClosed,
        LoanFallbackPending
    }

    /**
     * @notice Enum for KYC tier levels.
     * @dev Tier0 = no KYC, Tier1 = limited KYC, Tier2 = full KYC.
     */
    enum KYCTier {
        Tier0,
        Tier1,
        Tier2
    }

    /**
     * @notice Admin-configurable protocol parameters (read through the
     *         `cfg*` helpers below; written by {ConfigFacet}).
     * @dev Stored-zero semantics: every field treats `0` as "not set" and
     *      falls back to the corresponding `LibVaipakam` constant default.
     *      This preserves behaviour on freshly deployed diamonds that have
     *      not yet called any {ConfigFacet} setter and on diamonds
     *      upgraded in-place before {ConfigFacet.initializeConfig} runs.
     *
     *      Packing: the first 12 fields are `uint16` BPS values packed
     *      into a single storage slot (12 × 16 = 192 bits < 256). The
     *      four tier thresholds each occupy their own slot (they hold
     *      18-decimal VPFI balances that routinely exceed `uint128`).
     *
     *      Scope (user directive 2026-04-21): tunable = fees, VPFI tier
     *      table, LTV / liquidation risk knobs, rental buffer. Kept
     *      immutable: tokenomics supply caps (`VPFI_*_CAP`,
     *      `VPFI_INITIAL_MINT`), `MIN_HEALTH_FACTOR`, fallback 3%/2%
     *      settlement split, `BASIS_POINTS` and other scale constants.
     */
    struct ProtocolConfig {
        // ── Packed BPS slot (14 × uint16 = 224 bits; 32 bits of headroom) ──
        uint16 treasuryFeeBps; // 0 ⇒ TREASURY_FEE_BPS (1000)
        uint16 retiredLoanInitiationFeeBps; // #4226: the first-period rate lives in `lifTermCfg`; never written or read
        uint16 liquidationHandlingFeeBps; // 0 ⇒ LIQUIDATION_HANDLING_FEE_BPS (200)
        uint16 maxLiquidationSlippageBps; // 0 ⇒ MAX_LIQUIDATION_SLIPPAGE_BPS (600)
        uint16 maxLiquidatorIncentiveBps; // 0 ⇒ MAX_LIQUIDATOR_INCENTIVE_BPS (300)
        uint16 volatilityLtvThresholdBps; // 0 ⇒ VOLATILITY_LTV_THRESHOLD_BPS (11000)
        uint16 rentalBufferBps; // 0 ⇒ RENTAL_BUFFER_BPS (500)
        uint16 vpfiTier1DiscountBps; // 0 ⇒ VPFI_TIER1_DISCOUNT_BPS (1000)
        uint16 vpfiTier2DiscountBps; // 0 ⇒ VPFI_TIER2_DISCOUNT_BPS (1500)
        uint16 vpfiTier3DiscountBps; // 0 ⇒ VPFI_TIER3_DISCOUNT_BPS (2000)
        uint16 vpfiTier4DiscountBps; // 0 ⇒ VPFI_TIER4_DISCOUNT_BPS (2400)
        // Fallback-path split, governance-configurable. Prospective
        // semantics: `Loan.fallbackLenderBonusBpsAtInit` / `...TreasuryBpsAtInit`
        // are snapshotted at `initiateLoan`, so governance changes via
        // `setFallbackSplit` never retroactively alter dual-consent offers.
        uint16 fallbackLenderBonusBps; // 0 ⇒ FALLBACK_LENDER_BONUS_BPS (300)
        uint16 fallbackTreasuryBps; // 0 ⇒ FALLBACK_TREASURY_BPS (200)
        // Retired by #4226: the matcher's slice now lives in
        // `feeShareCfg.matcherBps`, beside its set mark. Nothing reads or
        // writes this slot; it keeps its place in the inline struct.
        uint16 retiredLifMatcherFeeBps;
        // Partial-liquidation close-factor cap (Phase 2 liquidator
        // hardening, item 2). Governance ceiling on the swap fraction
        // an off-chain keeper can pass to `RiskFacet.triggerPartialLiquidation`.
        // 0 ⇒ MAX_PARTIAL_LIQUIDATION_CLOSE_FACTOR_BPS_DEFAULT (10_000 =
        // no cap, keeper picks the smallest fraction that restores HF≥1).
        // Setter clamps the configured value to ≤ 10_000 — by definition
        // a partial can't swap more than 100% of remaining collateral.
        uint16 maxPartialLiquidationCloseFactorBps; // 0 ⇒ MAX_PARTIAL_LIQUIDATION_CLOSE_FACTOR_BPS_DEFAULT (10_000)
        // Auto-pause window (Phase 1 follow-up). Duration in seconds
        // for an off-chain anomaly-watcher's `autoPause()` to freeze
        // the protocol while humans investigate. 0 ⇒
        // AUTO_PAUSE_DURATION_DEFAULT (1800 = 30 min). Capped at
        // [MIN_AUTO_PAUSE_SECONDS, MAX_AUTO_PAUSE_SECONDS] by the
        // setter — floor prevents "set to 0" disable-by-stealth,
        // ceiling caps a compromised watcher's worst-case freeze.
        uint32 autoPauseDurationSeconds; // 0 ⇒ AUTO_PAUSE_DURATION_DEFAULT
        // Maximum offer durationDays (Findings 00025). 0 ⇒
        // MAX_OFFER_DURATION_DAYS_DEFAULT (365). Bounded at the setter
        // by [MIN_OFFER_DURATION_DAYS_FLOOR, MAX_OFFER_DURATION_DAYS_CEIL]
        // — floor prevents an accidental "1 day max" lockout, ceiling
        // caps how far governance can stretch the duration interest
        // formula's accuracy. Stored as uint16 so the slot stays
        // packed; the runtime read returns uint256 via `cfgMaxOfferDurationDays`.
        uint16 maxOfferDurationDays; // 0 ⇒ MAX_OFFER_DURATION_DAYS_DEFAULT (365)
        // RETIRED (#2812, owner decision 2026-10-25): the range master
        // flags. Ranged offers are always on (every Phase 2 offer is
        // canonically a range), so nothing has read these since the
        // create-time kill-switches were removed, and nothing writes them
        // any more: their setters and getters are gone. The slots keep
        // their positions so the struct's layout is unchanged.
        bool retiredRangeAmountEnabled;
        bool retiredRangeRateEnabled;
        // The matching kill-switch, default `false`, set via
        // `ConfigFacet.setPartialFillEnabled`. While off, the order
        // matchers (`matchOffers`, `matchIntent`) refuse and an accepted
        // offer is single-fill; while on, a ranged offer can be filled
        // across several matches.
        bool partialFillEnabled;
        // RETIRED (#2812): the borrower-side collateral range flag
        // (Issue #164), dead for the same reason as the two above: a
        // borrower offer's collateral is canonically ranged, nothing reads
        // it and nothing writes it. Position kept.
        bool retiredRangeCollateralEnabled;
        // ── VPFI discount tier thresholds (18-dec VPFI; 0 ⇒ default) ──
        uint256 vpfiTier1Min; // 0 ⇒ VPFI_TIER1_MIN (100e18)
        uint256 vpfiTier2Min; // 0 ⇒ VPFI_TIER2_MIN (1_000e18)
        uint256 vpfiTier3Min; // 0 ⇒ VPFI_TIER3_MIN (5_000e18)
        uint256 vpfiTier4Threshold; // 0 ⇒ VPFI_TIER4_THRESHOLD (20_000e18)
        // ── T-032 / Recycling M1 (#1346) — Notification fee config ─────────
        // Flat per-loan-side notification tariff, denominated directly in
        // **native VPFI wei** (1e18 scaled) — a quantity, NOT a numeraire
        // figure. Billed from the user's vault at the moment the off-chain
        // hf-watcher fires the FIRST notification on a PaidPush-tier
        // subscription for that loan-side, moving the VPFI into Diamond
        // custody where it credits the recycle bucket
        // (`RecycleSource.NotificationFee`) — the first live non-forfeit
        // absorption class (governor §4.1 Layer 0). Zero (default) means
        // use the library constant `NOTIFICATION_FEE_DEFAULT` (0.5 VPFI);
        // set via `ConfigFacet.setNotificationFee`. Bounded
        // `[MIN_NOTIFICATION_FEE_FLOOR, MAX_NOTIFICATION_FEE_CEIL]` at the
        // setter so a misfire can't lock users out OR drain their vaults.
        // There is NO numeraire linkage and NO oracle conversion — the
        // stored value IS the VPFI amount billed, never a fiat-denominated
        // value; the §14.2 conversion class the old
        // `VPFI_PER_ETH_FIXED_PHASE1`-peg path used is forbidden at launch.
        uint256 notificationFee; // 0 ⇒ NOTIFICATION_FEE_DEFAULT (5e17 = 0.5 VPFI)
        // ── T-034 / b1 — Periodic Interest Payment config ─────────────
        // See docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §6.
        //
        // The numeraire is the price guard's fixed identity (#3272 part
        // 2); the Diamond records only its symbol (`numeraireSymbol`).
        // `OracleFacet.getAssetPrice` returns numeraire-quoted prices
        // natively, so comparison sites compare numeraire-vs-numeraire
        // without any boundary conversion.
        // Principal threshold for opting into a finer-than-mandatory
        // cadence. Stored in numeraire-units (1e18-scaled). 0 ⇒
        // PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_DEFAULT. Range
        // `[PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_FLOOR,
        //   PERIODIC_MIN_PRINCIPAL_FOR_FINER_CADENCE_CEIL]` enforced
        // by both setters. Read at `createOffer` to gate Filter 2.
        uint256 minPrincipalForFinerCadence; // 0 ⇒ default
        // Pre-notify lead time, in days. Single knob shared between
        // the maturity pre-notify lane and the new periodic-checkpoint
        // pre-notify lane in the off-chain hf-watcher. 0 ⇒
        // PERIODIC_PRE_NOTIFY_DAYS_DEFAULT (3). Range
        // `[PERIODIC_PRE_NOTIFY_DAYS_FLOOR, PERIODIC_PRE_NOTIFY_DAYS_CEIL]`
        // enforced by `ConfigFacet.setPreNotifyDays`.
        uint8 preNotifyDays; // 0 ⇒ default 3
        // Master kill-switch for the entire Periodic Interest Payment
        // mechanic. Default `false` — the feature ships dormant. While
        // `false`:
        //   - `OfferFacet.createOffer` reverts `PeriodicInterestDisabled`
        //     for any non-`None` cadence.
        //   - `RepayPeriodicFacet.settlePeriodicInterest` reverts wholesale (PR2).
        //   - `RepayFacet.repayPartial` interest-first fold + inline
        //     checkpoint advance is bypassed (PR2).
        //   - Every cadence-aware UI surface in the frontend is hidden.
        // Flipped on by `ADMIN_ROLE` via
        // `ConfigFacet.setPeriodicInterestEnabled(bool)` once governance
        // is ready to activate the feature mesh-wide. See §10.1 of the
        // design doc for the full behavior matrix.
        bool periodicInterestEnabled;
        bool retiredNumeraireSwapEnabled; // #3272: retired; numeraire switching is removed
        // ── Depth-tiered LTV (Piece B) — governance globals ───────────
        // See docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md
        // §4.2-§4.3. Every field is `0 ⇒ LibVaipakam constant default`;
        // setters live in {ConfigFacet} under `ADMIN_ROLE` (later
        // governance) and enforce the bounds + monotonicity noted below.
        //
        // Master kill-switch. Default `false` — the feature ships
        // dormant: `OracleFacet.getLiquidityTier` still computes a tier
        // (so the keeper / UI can read it) but the init gate in
        // `LoanFacet._runInitGates` and the synthetic-HF check in
        // `LibOfferMatch` ignore the per-tier LTV cap entirely → exactly
        // today's behaviour (only `assetRiskParams.loanInitMaxLtvBps` + the
        // `HF ≥ 1.5` floor). Flipped on per chain by `ADMIN_ROLE` via
        // `ConfigFacet.setDepthTieredLtvEnabled(bool)` only after that
        // chain's slippage census + audit (§4.4 step 6).
        bool depthTieredLtvEnabled;
        // Slippage budget (bps) a simulated fixed-size swap must clear
        // for the asset's pool to count toward a tier. 0 ⇒
        // LIQUIDITY_SLIPPAGE_BPS_DEFAULT (200 = 2%). Bounded
        // [MIN_LIQUIDITY_SLIPPAGE_BPS, MAX_LIQUIDITY_SLIPPAGE_BPS].
        uint16 liquiditySlippageBps; // 0 ⇒ 200
        // Pool spot-vs-own-TWAP agreement band (bps) — anti-manipulation
        // guard in `getLiquidityTier`. 0 ⇒ TWAP_CONSISTENCY_BPS_DEFAULT
        // (300 = 3%). Bounded [MIN_TWAP_CONSISTENCY_BPS, MAX_…].
        uint16 twapConsistencyBps; // 0 ⇒ 300
        // Per-tier max init-LTV caps (bps), applied as
        // `min(assetRiskParams.loanInitMaxLtvBps, tierNMaxInitLtvBps[
        // effectiveTier])` while `depthTieredLtvEnabled`. 0 ⇒
        // TIER{1,2,3}_MAX_INIT_LTV_BPS_DEFAULT (5000 / 6000 / 6500).
        // Setter enforces `tier1 ≤ tier2 ≤ tier3 ≤ MAX_TIER_INIT_LTV_BPS_CEIL`.
        // #3547 — these are each tier's DEFAULT: a usable peer reading
        // replaces it, and the tier's governance ceiling bounds either
        // (`effectiveTierMaxInitLtvBps`).
        uint16 tier1MaxInitLtvBps; // 0 ⇒ 5000
        uint16 tier2MaxInitLtvBps; // 0 ⇒ 6000
        uint16 tier3MaxInitLtvBps; // 0 ⇒ 6500
        // TWAP observation window (seconds) for the consistency guard.
        // 0 ⇒ TWAP_WINDOW_SEC_DEFAULT (1800 = 30 min). Bounded
        // [MIN_TWAP_WINDOW_SEC, MAX_TWAP_WINDOW_SEC].
        uint32 twapWindowSec; // 0 ⇒ 1800
        // Simulated-swap test sizes for the binary `Liquid` floor and
        // the three graded tiers, each in PAD × 1e6 units (so `5_000e6`
        // literally means "5,000 PAD" — USD on the retail deploy,
        // whatever governance has rotated PAD to via T-048 otherwise;
        // see {effectivePadSymbol}). 0 ⇒ FLOOR_SIZE_PAD_DEFAULT /
        // TIER{1,2,3}_SIZE_PAD_DEFAULT (5k / 50k / 500k / 5M). Setter
        // enforces `floor ≤ tier1 ≤ tier2 ≤ tier3` and each ≥
        // MIN_TIER_SIZE_PAD. (`floorSizePad` becomes the `Liquid`/`Illiquid`
        // threshold once the §4.4-step-3-proper slippage rework lands;
        // until then `MIN_LIQUIDITY_PAD` is that threshold.)
        uint64 floorSizePad; // 0 ⇒ 5_000e6
        uint64 tier1SizePad; // 0 ⇒ 50_000e6
        uint64 tier2SizePad; // 0 ⇒ 500_000e6
        uint64 tier3SizePad; // 0 ⇒ 5_000_000e6
        // ── Flash-loan / liquidator-buys-at-discount path ─────────────
        // See docs/DesignsAndPlans/FlashLoanLiquidationPath.md §6.
        // Master kill-switch — default `false` ⇒
        // `RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted` reverts immediately
        // with `DiscountPathDisabled`. Independent of
        // `depthTieredLtvEnabled` so governance can flip each one
        // separately per chain (e.g. enable discount path while
        // autonomous-LTV still bakes, or vice versa). Flipped on via
        // `ConfigFacet.setDiscountPathEnabled(bool)` — ADMIN_ROLE
        // pre-handover, TimelockController-gated post-handover.
        bool discountPathEnabled;
        // Per-tier liquidator-discount (BPS) — applied to the seized
        // collateral value at settle time. Each `0 ⇒ TIER{N}_LIQ_
        // DISCOUNT_DEFAULT_BPS` library constant (770 / 600 / 500).
        // Setter (`setTierLiqDiscountBps`) bounds each tier inside
        // `[TIER{N}_LIQ_DISCOUNT_FLOOR_BPS, TIER{N}_LIQ_DISCOUNT_CEIL_BPS]`
        // and enforces the cross-tier monotonic invariant
        // `T1 ≥ T2 ≥ T3` (thinner tier = wider discount). A fresh
        // deploy never touches these slots ⇒ the library defaults
        // apply until governance overrides.
        uint16 tier1LiqDiscountBps; // 0 ⇒ 770
        uint16 tier2LiqDiscountBps; // 0 ⇒ 600
        uint16 tier3LiqDiscountBps; // 0 ⇒ 500
        // Per-tier LIQUIDATION threshold (PR2 of internal-match work):
        // the LTV at which a loan becomes liquidatable, indexed by the
        // collateral asset's liquidity tier (deepest-first). Each `0 ⇒
        // DEFAULT_TIER{N}_LIQUIDATION_LTV_BPS` library constant (9000 /
        // 8500 / 8000). Setter (`setTierLiquidationLtvBps`) bounds each
        // value inside `[MIN_TIER_LIQUIDATION_LTV_BPS,
        // MAX_TIER_LIQUIDATION_LTV_BPS]` and enforces the cross-tier
        // monotonic invariant `T1 ≥ T2 ≥ T3` (deeper liquidity tier
        // tolerates higher pre-liquidation LTV). Snapshotted to each
        // loan at `initiateLoan` onto `Loan.liquidationLtvBpsAtInit`,
        // so subsequent admin tunes never re-gate existing loans.
        uint16 tier1LiquidationLtvBps; // 0 ⇒ 9000
        uint16 tier2LiquidationLtvBps; // 0 ⇒ 8500
        uint16 tier3LiquidationLtvBps; // 0 ⇒ 8000
        // ── Internal-liquidation match path (B.2) governance globals ──
        // See docs/DesignsAndPlans/InternalLiquidationLedger.md §0.
        //
        // Master kill-switch. Default `false` ⇒ the view-only
        // `MetricsFacet.getMatchEligibleLoans` returns empty AND
        // the priority-window gate inside `triggerLiquidation`
        // short-circuits (external stays callable everywhere). The
        // matching entry point (PR4+) ALSO checks this flag and
        // reverts `InternalMatchDisabled` while it's off. Flipped on
        // per chain by `ADMIN_ROLE` via
        // `ConfigFacet.setInternalMatchEnabled(bool)` once that
        // chain's matcher-bot infra is live.
        bool internalMatchEnabled;
        // GLOBAL — LTV window above each loan's per-tier liquidation
        // threshold where external `triggerLiquidation` reverts so
        // internal matchers get a clean priority slot. `0` ⇒
        // DEFAULT_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS (200 = 2%
        // LTV window). Setter range
        // `[MIN_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS,
        //   MAX_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS]` (0 – 5%).
        uint16 externalLiquidationPriorityWindowBps;
        // GLOBAL — the matcher's fee per leg, on the debt cleared, out of
        // the paying collateral. Stored as the RATE PLUS ONE (#4131): `0`
        // ⇒ never set, reads as DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG
        // (1.5%); `1` ⇒ a fee of exactly zero; cap 3% (stored 301). Read it
        // only through `cfgInternalMatchIncentivePerLegBps`.
        uint16 internalMatchIncentivePerLegBps;
        // ── Treasury-conversion (T-600) eligibility thresholds ─────────
        // The convert *target allocation* itself is the fully
        // governance-configurable `s.treasuryConvertTargets` list (see
        // `TreasuryConvertTarget`); only the eligibility thresholds live
        // on the packed config.
        //
        // Per-token numeraire-value (1e18) accumulation threshold that
        // makes a treasury conversion eligible. 0 ⇒
        // TREASURY_CONVERT_USD_THRESHOLD_DEFAULT ($10k).
        uint256 treasuryConvertUsdThreshold; // 0 ⇒ default
        // Max days between conversions — the time-based leg of the
        // eligibility gate (fires whichever comes first). 0 ⇒
        // TREASURY_CONVERT_MAX_INTERVAL_DAYS_DEFAULT (30).
        uint32 treasuryConvertMaxIntervalDays; // 0 ⇒ default
        // T-090 — Borrower-initiated swap-to-repay slippage ceiling.
        // 0 ⇒ MAX_SWAP_TO_REPAY_SLIPPAGE_BPS (300 = 3%). Sibling to
        // `maxLiquidationSlippageBps` (default 600 = 6%); tighter cap
        // because the caller is the borrower, not an adversarial
        // liquidator on a clock. Bounded by `MAX_SLIPPAGE_BPS` (2500 =
        // 25%) at the `ConfigFacet.setMaxSwapToRepaySlippageBps`
        // setter — same ceiling that guards the liquidation knob.
        uint16 maxSwapToRepaySlippageBps; // 0 ⇒ default

        // ── T-092 (#508) — auto-lifecycle admin kill switches ─────────
        // Three break-glass toggles for the auto-lend / auto-
        // refinance / auto-extend surfaces. All default `false` on
        // a fresh deploy (per-user consent flags + the feature
        // setters still work, but the actual auto-paths revert).
        // Admin flips to `true` post-deploy after the testnet bake.
        // Mirrors the `partialFillEnabled` /
        // `cfgKeeperRewardEnabled` pattern: feature ships off,
        // governance turns on, governance can break-glass off
        // again if a bug surfaces. Setters live on `ConfigFacet`
        // (admin-only; migrates to `TimelockController` on the
        // governance handover path).
        /// @dev #3691 — retired: the old auto-lend opt-in switch, superseded
        ///      by the funded standing intent (Auto-lend). Never written or read;
        ///      it keeps its place in the struct.
        bool retiredAutoLendEnabled;
        bool cfgAutoRefinanceEnabled;
        bool cfgAutoExtendEnabled;
        // ── #393 v1 — LenderIntentVault master kill-switch ────────────
        // Gates the standing-intent fill path (`OfferMatchIntentFacet.matchIntent`).
        // Default `false` on a fresh deploy: a user can `setLenderIntent`
        // (register standing terms) but no fill executes until governance
        // flips this on post-bake. Same ship-off / governance-on / break-
        // glass-off pattern as `partialFillEnabled` / `internalMatchEnabled`.
        // Setter `ConfigFacet.setLenderIntentEnabled(bool)` (ADMIN_ROLE).
        bool lenderIntentEnabled;
        // ── #633 admin/governance kill-switches over CURRENTLY-ON features ──
        // PAUSE semantics (not enable): default `false` = feature ACTIVE, so a
        // fresh deploy preserves current behaviour with no init and no test
        // breakage; admin/governance flips to `true` to disable in an incident
        // (→ Governance Safe / Timelock after handover). Distinct from the
        // `*Enabled` flags above, which gate OFF-by-default features.
        //
        // Freezes the #398 ERC-4626 aggregator-adapter feature: new-adapter
        // onboarding (`createAggregatorAdapter` / `publishAdapterImplementation`)
        // AND fills of an existing adapter's intent (gated in `matchIntent` on
        // `isAggregatorAdapter[lender]`). Narrower than the blunt
        // `lenderIntentEnabled` master, which also freezes user intents.
        bool aggregatorAdaptersPaused;
        // Global keeper pause: freezes every DELEGATED keeper action
        // (`LibAuth.requireKeeperFor` / `requireKeeperForPrincipal` + the
        // keeper-only steps) protocol-wide. NFT owners can still act
        // on their own positions directly (the owner short-circuit runs first);
        // permissionless HF-liquidation is intentionally NOT gated (must stay
        // always-available). Complements the per-user `keeperAccessEnabled[user]`.
        bool keepersPaused;
        // Freezes the optional peer-protocol LTV reads (Aave / Compound, via
        // `LibPeerLTV` in `OracleFacet.refreshTierLtvCache`) so the depth-tiered
        // LTV falls back to the governance-set defaults if a peer source is
        // compromised. Does NOT touch the protocol's own core oracle / liquidity
        // layer (that's governed separately by the oracle-admin config + the
        // multi-venue quorum, not an optional peer dependency).
        bool peerLtvReadsPaused;
        // NOTE: #395 graduated partial-liquidation sizing knobs are NOT here —
        // appending to `ProtocolConfig` (embedded before live `Storage` fields
        // like `swapAdapters`) would shift every
        // subsequent top-level slot. They live at the append-only TAIL of
        // `Storage` instead (search `partialLiqTargetHfCeilingBps`).
    }

    /// @notice #393 v1 — a lender's STANDING INTENT: set-and-forget lending
    ///         terms a permissioned solver materializes concrete offers within,
    ///         consuming the lender's existing per-user vault balance. The
    ///         lender-of-record stays the depositing user (`loan.lender` = the
    ///         intent owner), so every downstream claim / VPFI / KYC / sanctions
    ///         site is unchanged — the vault is NOT the lender. See
    ///         docs/DesignsAndPlans/LenderIntentVaultV1Design.md §1.
    /// @dev    ERC-20-on-ERC-20 only (v1). Up to {MAX_INTENT_SLOTS} intents per
    ///         (owner, lendingAsset, collateralAsset), one per slot (#3626) —
    ///         keyed by `lenderIntent[owner][lendingAsset][collateralAsset][slot]`.
    ///         Each slot is a full, independent intent: nothing is shared.
    ///         Bounds are a HARD band a solver's concrete `matchIntent` terms
    ///         must fall within; the protocol HF/LTV init gate still applies on
    ///         top. Reservation of in-flight principal reuses the encumbrance
    ///         sub-ledger (#407) via the materialized slice offer's principal
    ///         lien — no new lock type.
    /// @dev Instant market §8 — one Declared counter (see `LibMarketLedger`).
    ///      `nextDay` is the first day (numbered from 1 = 1970-01-01 UTC) whose
    ///      expiry bucket is still in `total`; 0 = never written.
    struct DayCounter {
        uint256 total;
        uint64 nextDay;
        mapping(uint64 => uint256) expiring;
    }

    /// @dev #3811 — the most distinct closing days one lender's record
    ///      holds per lending asset. The governed limit
    ///      (`cfgMaxClosingDays`, at most 4) never exceeds it, so a live day
    ///      always finds a place once passed days are cleared.
    uint8 internal constant LEDGER_DAY_SLOTS = 4;

    /// @dev #3811 — what one Auto-lend slot last added to its lender's open
    ///      room, and the UTC day its fill window closes (0 = none). A
    ///      slot's room is capped at `LibMarketLedger.SLOT_ROOM_CAP`
    ///      (2^128 - 1), so every sum of rooms, overall and per closing
    ///      day, is exact.
    struct SlotRoomRecord {
        uint192 room;
        uint64 day;
    }

    /// @dev #3811 — an amount tied to one UTC day: the room that closes on
    ///      it, or what a lender put in its bucket.
    struct LedgerDay {
        uint64 day;
        uint192 amount;
    }

    /// @dev #3811 — one lender's ledger record on one lending asset.
    ///      `room` is the open room of the lender's active slots as last
    ///      recorded, including slots whose closing day has since passed
    ///      until that day's place is cleared; `closing[0..dayCount)` the part
    ///      closing on each day. `floor` is the smallest fill among the
    ///      lender's active slots on the asset (0 = none). `put` is what the
    ///      lender last added to `availableByAsset`, and
    ///      `rec[0..recCount)` what it put in each day's bucket. Only the
    ///      used places are ever read.
    struct LenderLedgerRecord {
        uint256 room;
        uint128 put;
        uint128 floor;
        uint8 dayCount;
        uint8 recCount;
        LedgerDay[LEDGER_DAY_SLOTS] closing;
        LedgerDay[LEDGER_DAY_SLOTS] rec;
    }

    /// @dev #3811 — the (owner, lending asset) a funded-balance key names.
    struct BalanceKey {
        address owner;
        address lendingAsset;
    }

    /// @dev Instant market §8 — the Lent figures: `all` is the open principal
    ///      of every active ERC-20 loan, `fromSlots` the part an Auto-lend slot
    ///      fill opened.
    struct LentTotals {
        uint256 all;
        uint256 fromSlots;
        /// @dev The part opened through the instant market (#3656).
        uint256 instant;
    }

    /// @dev What one loan last added to Lent, whether an Auto-lend slot holds
    ///      it now, and whether the instant market opened it (fixed at
    ///      opening).
    struct LentRecord {
        uint256 amount;
        bool fromSlot;
        bool instant;
    }

    /// @dev Instant market (#3656, design §3) — one Auto-lend slot's three
    ///      standing consents, set by its owner after the slot's terms and
    ///      cleared whenever the slot's terms are set again. `fills`: a
    ///      borrower's instant borrow may fill it at its minimum rate.
    ///      `renewal`: its instant-market loans may renew in place.
    ///      `takeover`: it may take over another lender's instant-market loan
    ///      at face value. `setAt`: when they were set; a borrower fill waits
    ///      the same minimum age as the slot's terms (#3443).
    struct InstantSlot {
        bool fills;
        bool renewal;
        bool takeover;
        uint64 setAt;
    }

    /// @notice #3760 — an Auto-lend slot owner's consent to advance on loans
    ///         (LenderCashOutDesign §6.1). Its own record beside the slot,
    ///         keyed like `lenderIntent`, cleared whenever the slot's terms
    ///         are set again (the `InstantSlot` precedent), so a consent never
    ///         outlives the terms it was given against.
    /// @param consent     The slot advances on loans.
    /// @param maxShareBps The largest share of a loan's outstanding principal
    ///                    the slot advances, interest to the grace end
    ///                    included (default 7,000; never above 8,500).
    /// @param setAt       When the consent was given (the minimum-age rule).
    struct AdvanceSlot {
        bool consent;
        uint16 maxShareBps;
        uint64 setAt;
    }

    /// @notice #3667 Part B — an Auto-lend slot owner's consent to buy the
    ///         lender side of existing loans at a price
    ///         (SecondaryDebtMarketDesign §5). Its own record beside the slot,
    ///         separate from the instant market's takeover consent (which
    ///         stays face value only), cleared whenever the slot's terms are
    ///         set again or the slot is cancelled, so a consent never outlives
    ///         the terms it was given against.
    /// @param consent The slot buys existing loans.
    /// @param setAt   When the consent was given (a fill waits the intent age).
    struct BuyingSlot {
        bool consent;
        uint64 setAt;
    }

    /// @notice #4191 — an Auto-lend slot's consent to a collateral swap: a
    ///         loan whose lender position the slot's owner holds may have its
    ///         whole collateral swapped onto the slot's collateral asset, when
    ///         the loan meets the slot's terms as if it were opened now.
    ///         Cleared whenever the slot's terms are set again or the slot is
    ///         cancelled, so a consent never outlives the terms it was given
    ///         against.
    /// @param consent The slot agrees to swaps onto its collateral asset.
    /// @param setAt   When the consent was given (a swap waits the intent age).
    struct SwapInSlot {
        bool consent;
        uint64 setAt;
    }

    /// @notice #3790 K2 — what a lender's sale instruction lets anyone do
    ///         with the position (`LibSaleInstruction`).
    enum SaleInstructionKind {
        None,
        FaceValue,
        AtPrice
    }

    /// @notice #3790 K2 — a lender position holder's per-loan sale
    ///         instruction, run by anyone (`LibSaleInstruction`).
    /// @param holder     The holder who set it.
    /// @param kind       FaceValue (to a takeover slot) or AtPrice (to a
    ///                   buying slot, at exactly `priceBps`).
    /// @param priceBps   AtPrice only: the price, basis points of the
    ///                   principal outstanding at the sale, 1 to 10,000.
    /// @param earliest   The first moment it may run (0 = at once).
    /// @param validUntil The last moment it may run.
    /// @param tokenId    The lender token it was set on.
    /// @param moves      That token's transfer count when it was set: any
    ///                   later move of the token lapses it.
    struct SaleInstruction {
        address holder;
        SaleInstructionKind kind;
        uint16 priceBps;
        uint64 earliest;
        uint64 validUntil;
        uint256 tokenId;
        uint256 moves;
        /// @dev The holder's lock generation when set (#3790 K2, #3900:
        ///      holder-lock epoch + protected vault lock count): any lock
        ///      of either kind ends it.
        uint256 lockGeneration;
    }

    /// @notice #3760 — an advance against a lender position, kept BY LOAN
    ///         (LenderCashOutDesign §6.5): the final claim retires the lender
    ///         token while the advance may still be owed from it. Opened by
    ///         `LenderAdvanceFacet`, then booked and paid only by
    ///         `LenderSideFacet` (the host `LibLenderSide` self-calls).
    /// @param slotOwner       The Auto-lend slot owner who advanced the money.
    /// @param collateralAsset The collateral asset of the slot's key (the
    ///                        loan's collateral asset); the lending asset is
    ///                        the loan's principal asset.
    /// @param slot            The slot index it came from.
    /// @param open            True while anything is owed.
    /// @param rateBps         The advance's fixed yearly rate, by time.
    /// @param treasuryFeeBps  The treasury's cut of the advance's interest,
    ///                        fixed at the advance's start.
    /// @param openedAt        When the advance was taken.
    /// @param accruedAt       When interest was last brought up to date.
    /// @param advanced        The principal advanced at the start (gross,
    ///                        before the initiation fee was taken from it).
    /// @param principalOwed   Advance principal still owed.
    /// @param interestOwed    Interest accrued and not yet paid.
    /// @param setAside        Paid to the advance as the money arrived for the
    ///                        position, and still in `custody`'s vault under the
    ///                        advance's lien, for the slot owner. Interest has
    ///                        stopped on it.
    /// @param setAsideInterest The interest part of `setAside` (in the
    ///                        principal asset), so its payout takes the
    ///                        treasury's cut from the interest only.
    /// @param setAsideAsset   The asset `setAside` is in: the principal asset,
    ///                        or the collateral asset after an in-kind split.
    /// @param custody         Whose vault holds `setAside` (the loan's stored
    ///                        lender; consolidation leaves a locked lender
    ///                        side where it is, so this does not move).
    /// @param interestPaid    Interest booked as paid over the advance's life.
    /// @param shortfall       What the loan's end left unpaid, stated at close.
    /// @param finalBooked     The whole final lender claim the advance has been
    ///                        booked against so far (0 = none yet), so a later
    ///                        change to that claim books only its difference.
    /// @param finalToAdvance  How much of that final claim went to the advance.
    /// @param inKindSetAside  Collateral (in `collateralAsset`) a fallback's
    ///                        in-kind split gave the advance, in `custody`'s
    ///                        vault under the advance's lien for the slot owner.
    /// @param inKindInterest  The part of `inKindSetAside` that stands for
    ///                        interest, so its payout takes the treasury's cut
    ///                        from the interest only.
    /// @param heldElsewhere   Cash set aside for the slot owner in vaults
    ///                        other than `custody` (a holder's own repayment
    ///                        while the slot owner is flagged), listed by
    ///                        vault in `advanceHolds`; their sum.
    /// @param inKindRateNum   Collateral units per `inKindRateDen` principal
    ///                        units: the rate an in-kind end of the loan is
    ///                        split at. A fallback's own stored rate, or, for
    ///                        a default that delivers collateral directly, the
    ///                        rate read when the default wrote its claim.
    ///                        `inKindRateDen` 0: no price (the advance takes
    ///                        the whole slice).
    /// @param inKindRateDen   See `inKindRateNum`.
    /// @param inKindRateRead  The rate was read at a direct in-kind default
    ///                        (not copied from a fallback), so a release of a
    ///                        parked leg later splits at that same rate.
    /// @param endWaits        #3396 — the loan's end for its lender side was
    ///                        written while open-loan payments still waited,
    ///                        parked in their payers' vaults: 0 = no, 1 = a
    ///                        cash final claim, booked already, whose close
    ///                        waits, 2 or 3 = an in-kind claim to split (as
    ///                        the in-kind step, or after the retry). The
    ///                        advance stays open (and is paid first from each
    ///                        parked payment as it arrives); the last release
    ///                        books what waited and closes it
    ///                        (`LenderSideFacet`). Appended at the tail.
    struct Advance {
        address slotOwner;
        address collateralAsset;
        uint8 slot;
        bool open;
        uint16 rateBps;
        uint16 treasuryFeeBps;
        uint64 openedAt;
        uint64 accruedAt;
        uint256 advanced;
        uint256 principalOwed;
        uint256 interestOwed;
        uint256 setAside;
        uint256 setAsideInterest;
        address setAsideAsset;
        address custody;
        uint256 interestPaid;
        uint256 shortfall;
        uint256 finalBooked;
        uint256 finalToAdvance;
        uint256 inKindSetAside;
        uint256 inKindInterest;
        uint256 heldElsewhere;
        uint256 inKindRateNum;
        uint256 inKindRateDen;
        bool inKindRateRead;
        uint8 endWaits;
    }

    /// @notice #3760 — cash set aside for an advance's slot owner in one
    ///         vault other than the advance's `custody`, under the advance's
    ///         lien there (LenderCashOutDesign §6.4: money is booked where it
    ///         arrived, and interest stops on it then).
    /// @param vault    Whose vault holds it.
    /// @param amount   How much (in the loan's principal asset).
    /// @param interest The interest part of `amount`.
    struct AdvanceHold {
        address vault;
        uint256 amount;
        uint256 interest;
    }

    /// @dev #3748 — flash lending's governed settings. `enabled` is the
    ///      master switch (off in the contract; the launch configuration
    ///      switches it on, #4150). `minFeeBps` / `maxFeeBps` bound a lender's
    ///      fee as stored, 0 <= min <= max <= 100 (both 0 until set, so the
    ///      contract alone charges nothing; the launch configuration sets
    ///      both, #4150). `maxSources` bounds the lenders one flash loan may
    ///      name (0 = the instant market's fill bound). Written only by
    ///      `FlashLoanFacet`'s ADMIN setters.
    struct FlashLendingConfig {
        bool enabled;
        uint16 minFeeBps;
        uint16 maxFeeBps;
        uint8 maxSources;
        /// @dev #4150 — the platform's part of a flash fee, in bps of the
        ///      fee, 0 (the default: the lender keeps the whole fee) up to
        ///      the yield fee rate in force. Appended in the same slot.
        uint16 platformShareBps;
        /// @dev #4150 — true once {FlashLoanFacet.setFlashFeeBounds} has run.
        ///      The stored bounds are read as they are (0/0 is a real
        ///      setting, the free path), so this flag, not a zero, says
        ///      whether they were ever set. Flash lending cannot be turned
        ///      on before it is. Appended in the same slot.
        bool feeBoundsSet;
    }

    /// @dev #3748 / #3811 — a lender's consent to lend its lending balance
    ///      in one asset for a single transaction, the fee it asks in basis
    ///      points of the amount drawn, and when it was given (a draw waits
    ///      the slot minimum age from it, #3443). One per lender and lending
    ///      asset, never per slot (`LendingBalanceDesign.md` 3.8): setting a
    ///      slot's terms does not touch it, and no slot has to be active.
    ///      Written only by `FlashLoanFacet.setFlashConsent`.
    struct FlashConsent {
        bool on;
        uint16 feeBps;
        uint64 setAt;
    }

    /// @notice The advances on one loan that have closed and been followed
    ///         by a new one, summed. Opening a second advance on a loan
    ///         starts a fresh {Advance} record, so the earlier one's figures
    ///         are added here first and stay readable without replaying
    ///         events (`LenderSideFacet.getPastAdvances`). The record in
    ///         `advances` is always the latest advance; this is the rest.
    /// @param count        How many earlier advances are summed here.
    /// @param advanced     Their principal advanced, in the principal asset.
    /// @param interestPaid Their interest booked as paid.
    /// @param shortfall    Their stated shortfall. A second advance opens
    ///                     only on an Active loan, and a shortfall is stated
    ///                     only at the loan's end, so this stays 0 today; it
    ///                     is carried so no figure of a closed advance is
    ///                     ever dropped.
    struct AdvancePast {
        uint32 count;
        uint256 advanced;
        uint256 interestPaid;
        uint256 shortfall;
    }

    /// @dev #3328 — the kind of collateral set a collection offer names.
    ///      `None` marks an offer that is not a collection offer.
    enum CollateralSetKind {
        None,
        Collection,
        Range,
        Listed
    }

    /// @dev #3328 — a collection offer's collateral set. `Collection`: any
    ///      token of the collateral contract. `Range`: any id from `low` to
    ///      `high`, inclusive. `Listed`: any id under `root`, proven by a
    ///      Merkle proof of at most `LibCollateralSet.MAX_PROOF_DEPTH` steps.
    ///      `listCount`, `listHash` and `label` are stored as the lender gave
    ///      them and are NOT checked on-chain: the app and the indexer check
    ///      the published list against them. `exclusions` (Collection and
    ///      Range only, at most `LibCollateralSet.MAX_EXCLUSIONS`) win over
    ///      inclusion. Written only by `LibCollateralSet.write`.
    struct CollateralSet {
        CollateralSetKind kind;
        uint32 listCount;
        uint256 low;
        uint256 high;
        bytes32 root;
        bytes32 listHash;
        string label;
        uint256[] exclusions;
    }

    /// @dev #3328 — the side record of a collection offer: a lender offer
    ///      whose principal is reserved for `loans` loans of `perLoan` each,
    ///      filled one loan (one token of `set`) at a time through
    ///      `CollectionOfferFacet`. `loans` is the number the offer funds
    ///      now (lowered by a reduction); `filled` counts loans opened.
    ///      Loans left = `loans - filled`. Keyed by the parent offer id.
    struct CollectionOffer {
        CollateralSet set;
        uint256 perLoan;
        uint16 loans;
        uint16 filled;
    }

    /// @dev #3328 — collection-offer limits (0 = the default): the most
    ///      loans one offer funds (default 50) and the longest time from
    ///      creation to expiry (default 30 days).
    struct CollectionOfferConfig {
        uint16 maxLoans;
        uint32 maxExpirySecs;
    }

    /// @dev Instant market (#3656) — the master switch (off by default) and
    ///      the most fills one instant borrow opens (0 = the default, which is
    ///      the network's fill limit in `InstantMarketFacet`).
    struct InstantMarketConfig {
        bool enabled;
        uint8 maxFills;
    }

    struct LenderIntent {
        bool active; // false ⇒ no standing intent (default / cancelled)
        uint256 maxExposure; // hard cap on aggregate LIVE principal out from this intent
        uint256 minRateBps; // APR floor — a fill below this is rejected
        uint16 maxInitLtvBps; // the lender's own init-LTV ceiling (on top of the protocol gate)
        uint32 maxDurationDays; // longest loan term the lender will accept
        uint256 minFillAmount; // smallest slice a solver may fill (dust floor; > 0)
        bool requiresKeeperAuth; // true ⇒ only an opted-in solver may fill (v1-c gate)
        // #3443 — when the intent's terms were last set (unix seconds), by
        // `setLenderIntent`. A fill is refused until
        // `LibTiming.minTermsAgeSec()` has passed since. Appended.
        uint64 termsSetAt;
        // #3618 — the lend-until time (unix seconds; 0 = none). No loan is
        // agreed whose maturity at origination falls after it, and a repaid
        // loan rolls back behind the intent only while a day-long loan still
        // fits ({LibIntentTerms}). Bounds AGREED maturity only. Appended.
        uint64 lendUntil;
        // #3619 — the lender's opt-in to pro-rata requests (default false =
        // full-term, full-repay requests only). On, the intent also fills
        // pro-rata requests, including ones allowing partial repayment
        // ({LibIntentTerms.lifecycleVerdict}). Appended.
        bool acceptsProRata;
        // #3635 A / #3713 — the slot's market link on its rate floor, as on
        // `Offer.linkKind` / `Offer.linkMarginBps`: the effective floor is
        // the higher of `minRateBps` and the linked rate. Appended.
        uint8 linkKind;
        int16 linkMarginBps;
    }

    /// @notice #3626 — how many standing intents one owner may hold on one
    ///         (lendingAsset, collateralAsset) pair: slots `0 … MAX_INTENT_SLOTS − 1`.
    ///         Enough for a rate ladder, and bounded so the per-pair views and the
    ///         keeper's per-lender walk stay bounded. Protocol-run intents (the
    ///         aggregator adapters) use slot 0 only.
    uint8 internal constant MAX_INTENT_SLOTS = 8;

    /// @notice #3626 — the one slot protocol-run intents use (the aggregator
    ///         adapters).
    uint8 internal constant PROTOCOL_INTENT_SLOT = 0;

    /// @dev #625 WI-2a — the (owner, lendingAsset, collateralAsset, slot) key of a
    ///      `LenderIntent`, stored so an owner's slot lists (`ownerIntentKeys`,
    ///      `assetSlotKeys`) can be resolved back to a concrete slot. `slot` (#3626) appended.
    struct IntentKey {
        address owner;
        address lendingAsset;
        address collateralAsset;
        uint8 slot;
    }

    /// @dev #625 WI-2a — canonical key hash for the active-intent registry. The ONE place
    ///      the (owner, lend, coll, slot) → bytes32 mapping is defined, so the maintenance
    ///      sites (`setLenderIntent` add / `cancelLenderIntent` remove) and the read view
    ///      can never disagree on the key.
    function intentKeyHash(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(owner, lendingAsset, collateralAsset, slot));
    }

    /**
     * @notice #4537 — the terms behind one Auto-lend slot key: a pair slot's
     *         from `lenderIntent`, a basket slot's (collateral key
     *         `address(0)`) from `basketIntent`.
     * @dev    The one read of a slot's terms for every walk over the slot
     *         lists (`ownerIntentKeys`, `assetSlotKeys`, `intentKeyTuple`),
     *         which hold both kinds of key. A pair entry that takes the
     *         collateral from its caller refuses `address(0)` by name
     *         (`LibBasketSlot.requirePairKey`) and may then read
     *         `lenderIntent` directly; `check-intent-reads.mjs` holds the rule.
     */
    function intentAt(Storage storage s, address owner, address lendingAsset, address collateralAsset, uint8 slot)
        internal
        view
        returns (LenderIntent storage intent)
    {
        if (collateralAsset == address(0)) intent = s.basketIntent[owner][lendingAsset][slot];
        else intent = s.lenderIntent[owner][lendingAsset][collateralAsset][slot];
    }

    /// @notice #625 WI-2c — register/deregister an intent-originated loan in the
    ///         `activeIntentLoans` roll-discovery set. Called at the SET site
    ///         (`OfferMatchIntentFacet.matchIntent`, when `intentOrigin` is written) and
    ///         both CLEAR sites (`LenderIntentFacet.releaseIntentExposure` — the
    ///         shared claim/withdraw/consolidation terminal hook — and
    ///         `LenderIntentFacet.rollIntentLoan`), so the set tracks EXACTLY the
    ///         loans with a live `intentOrigin`. Defined here because the
    ///         `using EnumerableSet for EnumerableSet.UintSet` directive lives in
    ///         this library; idempotent (EnumerableSet add/remove no-op on a
    ///         present/absent key).
    function addIntentLoan(uint256 loanId) internal {
        storageSlot().activeIntentLoans.add(loanId);
    }

    function removeIntentLoan(uint256 loanId) internal {
        storageSlot().activeIntentLoans.remove(loanId);
    }

    /// @dev Struct to store parameters of createOffer function, avoiding stack-too-deep.
    struct CreateOfferParams {
        OfferType offerType;
        address lendingAsset;
        uint256 amount;
        uint256 interestRateBps;
        address collateralAsset;
        uint256 collateralAmount;
        uint256 durationDays;
        AssetType assetType;
        uint256 tokenId;
        uint256 quantity;
        // Creator's agreement to the liquidation-fallback terms (abnormal-market
        // fallback + illiquid full-collateral transfer). Mandatory on every
        // offer — `createOffer` reverts when false.
        bool creatorRiskAndTermsConsent;
        address prepayAsset;
        AssetType collateralAssetType;
        uint256 collateralTokenId;
        uint256 collateralQuantity;
        // Phase 6: keeper access is now per-keeper-per-offer via
        // `offerKeeperEnabled[offerId][keeper]`. No single keeper bool on
        // the params; the creator enables specific keepers after create
        // (or before acceptance) via `ProfileFacet.setOfferKeeperEnabled`.

        // Lender-controlled gate for borrower-initiated partial repay
        // (`RepayFacet.repayPartial`). Semantics differ by offer side:
        //   - Lender offer: lender at create says "I allow my borrower
        //     to partial-repay". Borrower's accept = consent.
        //   - Borrower offer: borrower at create says "I want the option
        //     to partial-repay". Lender's accept = consent.
        // In both cases the offer is a take-it-or-leave-it package; an
        // acceptor who disagrees with the flag simply doesn't accept.
        // Snapshotted onto `Loan.allowsPartialRepay` at loan init and
        // enforced at the top of `RepayFacet.repayPartial`. Default
        // `false` is the Phase-1-safe behaviour: explicit opt-in only.
        bool allowsPartialRepay;
        // ── Range Orders Phase 1 max fields (docs/RangeOffersDesign.md
        //    §2.2). Pair with the legacy `amount` / `interestRateBps`
        //    fields above (= the min). Auto-collapsed to single-value
        //    semantics when left at 0 — preserves backward compat with
        //    every existing test / script that builds CreateOfferParams.
        //    Ranges need no protocol flag: ranged offers are always on
        //    (the range master flags were retired in #2812).
        uint256 amountMax;
        uint256 interestRateBpsMax;
        // ── Issue #164 — borrower-side collateral range (mirrors
        //    `amountMax`). Lender offers stay single-value: the
        //    createOffer write-side rejects a lender offer with
        //    `collateralAmountMax > collateralAmount` (the field is
        //    auto-collapsed to `collateralAmount` so the storage
        //    invariant `collateralAmount == collateralAmountMax`
        //    always holds for lender offers). Borrower offers can
        //    range — leaving `collateralAmountMax == 0` auto-collapses
        //    to single-value semantics, preserving backward compat for
        //    every legacy borrower-side test / script.
        uint256 collateralAmountMax;
        // ── T-034 — Periodic Interest Payment cadence ─────────────────
        // Lender's chosen settlement cadence. Default `None` (zero in
        // the enum) preserves backward compat with every existing
        // CreateOfferParams construction site that doesn't set this
        // field. While `periodicInterestEnabled == false`, any non-`None`
        // value is rejected at `createOffer` with
        // `PeriodicInterestDisabled`. See
        // docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §3.
        PeriodicInterestCadence periodicInterestCadence;
        // ── #195 — GTT / offer-expiry (Good-Till-Time) ──────────────────
        // Optional absolute unix-seconds deadline after which the offer
        // can no longer be accepted or matched. `0` is the GTC sentinel
        // (today's behaviour: lives until the creator cancels it).
        // Bounded at `createOffer` by `[block.timestamp + 1,
        // block.timestamp + MAX_OFFER_EXPIRY_HORIZON]`. The acceptance /
        // match paths read this field via `LibVaipakam.isOfferExpired`
        // and revert before any state mutation. Append-only at the end
        // of CreateOfferParams so the calldata layout grows additively
        // (no positional shift for legacy ABI consumers — Solidity
        // named-arg syntax still requires every caller to supply the
        // field explicitly).
        uint64 expiresAt;
        // ── #125 — DEX-style fill-mode flavour ──────────────────────────
        // `Partial` (= 0) is the GTC-equivalent default and the
        // backward-compat sentinel: every legacy `CreateOfferParams`
        // construction site that doesn't set this field gets today's
        // Range-Orders Phase-1 behaviour. `Aon` requires the create-time
        // single-value invariant (`amount == amountMax`); `Ioc` requires
        // `expiresAt > 0` (the window is the IOC's defining knob).
        FillMode fillMode;
        // ── T-086 step 4 — `allowsPrepayListing` lender-consent gate ────
        // Lender-controlled gate for the borrower's right to post a
        // Seaport-mediated prepay collateral listing on the loan's
        // collateral NFT while the loan is still active (the T-086
        // flow — see
        // `docs/DesignsAndPlans/NFTCollateralSaleAndAuction.md`).
        //
        // Semantics mirror `allowsPartialRepay`: it's part of the
        // take-it-or-leave-it offer package. An acceptor who disagrees
        // with the flag simply doesn't accept. Snapshotted onto
        // `Loan.allowsPrepayListing` at loan-init and enforced at the
        // top of the (step-6) `NFTPrepayListingFacet.postPrepayListing`
        // entry. Default `false` is the safe behaviour: explicit
        // opt-in only.
        bool allowsPrepayListing;
        // ── T-086 Round-8 (#358) §19.5 — `allowsParallelSale` opt-in ──
        //
        // Borrower-controlled gate for the offer's right to be exposed
        // for parallel (pre-loan) sale on OpenSea / Seaport-conformant
        // marketplaces. Codex P1 round-1 #4 caught the missing
        // `CreateOfferParams` wiring on the initial Round-8 ship: every
        // newly created offer kept `allowsParallelSale == false` so
        // `postParallelSaleListing` always reverted in production
        // (the §19.9 test suite only worked because it scaffolded
        // offers via `TestMutatorFacet`).
        //
        // Default `false` keeps the existing-borrower posture safe —
        // opting into a parallel sale is an explicit borrower action,
        // mirroring the `allowsPrepayListing` lender-consent pattern.
        // Only valid on `OfferType.Borrower` offers with NFT
        // collateral; OfferCreateFacet rejects the flag on lender /
        // non-NFT-collateral offers.
        bool allowsParallelSale;
        // T-092 Phase 2b (#506) — refinance target.
        // When non-zero, this offer is created with the intent of
        // refinancing loanId == refinanceTargetLoanId. The creator
        // must be the current borrower-NFT owner of that loan + the
        // loan must be Active at create time; the offer's terms are
        // validated against `autoRefinanceCaps[loanId]` at BOTH
        // create AND accept time so a keeper-driven acceptance
        // can't route the borrower into a worse rate / longer
        // obligation than they pre-approved. Default 0 = standard
        // borrower offer (no refinance intent).
        uint256 refinanceTargetLoanId;
        // ── #408 / #410 / #413 (2026-06-12) ───────────────────────
        // Lender's election for the floor-model interest settlement.
        // When `true` (the dapp builder default), every borrower-
        // initiated ERC20 settlement on the resulting loan applies
        // the FULL-TERM FLOOR:
        //   gross = proRataInterest(P, rate, max(elapsedDays, durationDays))
        //   net   = gross - interestSettled (saturating at 0)
        //
        // When `false` (lender opt-out for "soft" loans),
        // floorDays = 0 → pure pro-rata-elapsed. Both branches still
        // accrue through grace + late fee.
        //
        // Carries through `OfferCreateFacet._writeOfferPrincipalFields`
        // into the existing `Offer.useFullTermInterest` field, then
        // `LoanFacet.initiateLoan:792` snapshots into
        // `Loan.useFullTermInterest`. Pre-#408 the params side
        // didn't exist; the offer + loan fields were stranded as
        // unreachable dead code, so `settlementInterest` always
        // returned pro-rata regardless of intent.
        bool useFullTermInterest;
        // #3621 — lender-only "either" marks for the partial-repay and
        // prepay-listing options ({Offer.lifecycleFlex}). 0 = both exact.
        uint8 lifecycleFlex;
        // #3682 — the integrator a BORROWER's offer names (address(0) = none).
        // Stored on the offer at creation; the fill credits it, and neither a
        // matcher nor an accepting lender can set or change it. On a lender's
        // offer it is attribution only (#3719) and earns no share.
        address integrator;
        // #3635 A / #3713 — the market link on the offer's rate limit
        // ({Offer.linkKind} / {Offer.linkMarginBps}). 0 / 0 = none.
        uint8 linkKind;
        int16 linkMarginBps;
        // #3713 section 6.4 — the creator confirmed a fixed rate outside the
        // warning band around the term average. Needed only when the checked
        // rate (a lender's floor, a borrower's ceiling) is outside the band;
        // never stored. On a signed offer it is part of what is signed.
        bool rateFarFromAverageAcknowledged;
        // #4475 — a BORROWER's bound on what the loan stamps at opening: the
        // lowest liquidation line and the largest liquidation discount they
        // accept ({LibCollateralStamp.Bound}; none = 0 / 10000). Read only on
        // a borrower's offer; a lender's offer leaves both zero.
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
        // #4734 — a BORROWER's due-by date (unix seconds; 0 = none). With it,
        // `durationDays` must be 0: each fill's term is the whole days left
        // to this date ({LibDueBy.term}). The offer must end at least one
        // day before it. Read only on a borrower's ERC-20 request.
        uint64 dueBy;
    }

    /// @notice #3635 A / #3713 — the rate terms of an intent slot write
    ///         ({LenderIntentFacet.setLenderIntent}): the market link on the
    ///         slot's floor and the creator's acknowledgement of a floor
    ///         outside the warning band. Grouped so the setter's argument
    ///         list stays within the stack.
    struct IntentRateTerms {
        uint8 linkKind;
        int16 linkMarginBps;
        bool rateFarFromAverageAcknowledged;
    }

    /// @notice #193 — input bundle for `OfferMutateFacet.modifyOffer`.
    ///         Carries the post-mutation value for every field the
    ///         three setters can touch, so the combined helper can
    ///         atomically replay the same invariant set without
    ///         needing per-field sentinels. Callers supply the
    ///         existing value for fields they don't intend to change;
    ///         the frontend reads `getOffer(offerId)` first anyway,
    ///         so re-passing the unchanged values is free at the call
    ///         site and avoids the "0 means don't change" ambiguity
    ///         that would conflict with legitimate zero rates.
    /// @dev    Fields that aren't part of the modify surface
    ///         (`durationDays`, `lendingAsset`, asset types, `expiresAt`,
    ///         `prepayAsset`, `tokenId`/`quantity`, `allowsPartialRepay`,
    ///         `periodicInterestCadence`, `creatorRiskAndTermsConsent`)
    ///         are explicitly excluded — modifying them would change
    ///         the offer's economic contract in ways `OfferMutateFacet`
    ///         doesn't currently model.
    struct OfferModifyParams {
        uint256 amount;
        uint256 amountMax;
        uint256 interestRateBps;
        uint256 interestRateBpsMax;
        uint256 collateralAmount;
        uint256 collateralAmountMax;
        // #3635 A — the market link on the rate limit; a change of either
        // is a change of the rate cluster.
        uint8 linkKind;
        int16 linkMarginBps;
        // #3713 section 6.4 — acknowledgement of a checked rate outside the
        // warning band; asked only when the edit changes the checked rate.
        bool rateFarFromAverageAcknowledged;
    }

    /**
     * @notice Struct for an offer (lender or borrower).
     * @dev Stores details for matching and loan initiation.
     *      Liquidity determined at creation.
     *      Accepted flag prevents re-acceptance.
     */
    struct Offer {
        // Slot 0
        uint256 id;
        // Slot 1: creator(20) + 10 small fields (10) + 1 enum (1)
        //         + 1 enum (1) #125 = 32 bytes packed; 0 free
        address creator;
        OfferType offerType;
        LiquidityStatus principalLiquidity;
        LiquidityStatus collateralLiquidity;
        bool accepted;
        AssetType assetType;
        bool useFullTermInterest;
        bool creatorRiskAndTermsConsent;
        AssetType collateralAssetType;
        // Carried into `Loan.allowsPartialRepay` at offer acceptance.
        // See {CreateOfferParams.allowsPartialRepay} for full semantics.
        bool allowsPartialRepay;
        // ── T-034 — Periodic Interest Payment cadence ─────────────────
        // Lender's chosen settlement cadence (None for terminal-only).
        // Validated at `createOffer` per the matrix in
        // docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §3 — three
        // filters: liquid-both precondition, interval < duration, and
        // duration-vs-threshold gating. Snapshotted onto `Loan` at
        // acceptance and immutable for the loan's lifetime.
        PeriodicInterestCadence periodicInterestCadence;
        // ── #125 — DEX-style fill-mode flavour ─────────────────────────
        // `Partial` (default 0) preserves Range-Orders Phase-1 behaviour
        // exactly for every legacy storage row (zero-init = Partial).
        // `Aon` makes the match path reject any non-full fill; `Ioc`
        // pairs with `expiresAt` to bound the fill window. Stamped
        // once at `createOffer` and immutable for the offer's
        // lifetime (mutation surface in #193 does not touch this
        // field; changing fill mode mid-life would alter the offer's
        // economic contract). Packs into slot 1 using the 1 byte of
        // headroom carried since the original Offer struct layout.
        FillMode fillMode;
        // Slot 2
        address lendingAsset; // ERC20 or NFT contract
        // Slot 3
        uint256 amount; // Principal/rental fee
        // Slot 4
        uint256 interestRateBps; // Basis points for interest/rental rate
        // Slot 5
        address collateralAsset; // ERC20 or NFT contract address
        // Slot 6
        uint256 collateralAmount;
        // Slot 7
        uint256 durationDays;
        // Slot 8
        uint256 tokenId; // For NFT721/1155; 0 for ERC20 — always the underlying asset token ID
        // Slot 9
        uint256 positionTokenId; // Vaipakam position NFT minted at offer creation
        // Slot 10
        uint256 quantity; // For ERC1155; 1 for ERC721; 0 for ERC20
        // Slot 11
        address prepayAsset; // ERC20 for NFT rental fees (e.g., USDC); address(0) for ERC20 loans
        // Slot 12
        uint256 collateralTokenId; // Token ID for NFT collateral; 0 for ERC20
        // Slot 13
        uint256 collateralQuantity; // Quantity for ERC1155 collateral; 0 for ERC20/ERC721
        // ── Range Orders Phase 1 fields (append-only; see
        //    docs/RangeOffersDesign.md §2.1). The legacy `amount` and
        //    `interestRateBps` fields above semantically equal the MIN
        //    of each range; the matching new field is the inclusive max.
        //    A single-value offer satisfies `amountMax == amount` and
        //    `interestRateBpsMax == interestRateBps`. Auto-collapsed at
        //    `createOffer` time when the caller leaves the max field
        //    zero so existing single-value tests / scripts compile + run
        //    unchanged.
        // Slot 14
        uint256 amountMax; // ≥ amount (= the min); 0 ⇒ collapse to amount at create.
        // Slot 15 — cumulative principal consumed across all matches
        //          against this offer. Lender-side partial fills only;
        //          borrower offers stay at 0 (Phase 1 single-fill).
        uint256 amountFilled;
        // Slot 16
        uint256 interestRateBpsMax; // ≥ interestRateBps; 0 ⇒ collapse to interestRateBps.
        // Slot 17 — packed: createdAt(8) + expiresAt(8) + 16 bytes headroom
        uint64 createdAt; // Unix-seconds; stamped at createOffer.
        // ── #195 — GTT / offer-expiry ──────────────────────────────────
        // Optional absolute unix-seconds deadline. `0` is the GTC
        // sentinel (preserves pre-#195 behaviour exactly: every legacy
        // storage row reads `expiresAt == 0` because the slot is in
        // the 16-byte headroom of slot 17, which was zeroed at create).
        // Reads on the accept / match paths flow through
        // `LibVaipakam.isOfferExpired(offer)` so the GTC short-circuit
        // is in one place. Stamped once at createOffer; never mutated.
        uint64 expiresAt;
        // ── Issue #164 — borrower-side collateral range. Append-only
        //    at the end of the Offer struct so the storage layout
        //    stays additive (no slot re-ordering). The legacy
        //    `collateralAmount` above semantically equals the MIN of
        //    the range on borrower offers (lender offers keep
        //    `collateralAmount == collateralAmountMax` as a structural
        //    invariant — see CreateOfferParams.collateralAmountMax for
        //    the createOffer-time enforcement). A single-value offer
        //    satisfies `collateralAmountMax == collateralAmount`;
        //    auto-collapsed when the caller leaves the new field at 0.
        //    Lender side stays single-value because the lender's
        //    `collateralAmount` slot already represents their derived
        //    requirement (at `amountMax`); a max wouldn't add meaning.
        // Slot 18 — ≥ collateralAmount; 0 ⇒ collapse to collateralAmount at create.
        uint256 collateralAmountMax;
        // Slot 19 — cumulative collateral consumed across all matches
        //          against this offer. Borrower-side partial-fills are
        //          NOT enabled in Phase 1 (mirrors `amountFilled`), so
        //          this field stays 0 across all Phase 1 borrower
        //          matches. Wired in for #102 (borrower partial-fill)
        //          to start writing — adding the slot now keeps the
        //          storage layout stable across the #164 → #102 step.
        uint256 collateralAmountFilled;
        // ── T-086 step 4 — `allowsPrepayListing` lender consent ─────────
        // Slot 20 (packed: 1 byte of a fresh slot). Append-only field;
        // copied verbatim from `CreateOfferParams.allowsPrepayListing`
        // at `createOffer` time and snapshotted onto
        // `Loan.allowsPrepayListing` at loan-init. While `false`
        // (the default), the (step-6) `NFTPrepayListingFacet` MUST
        // reject `postPrepayListing` calls for any loan created from
        // this offer. See
        // `docs/DesignsAndPlans/NFTCollateralSaleAndAuction.md` §13
        // step 4 for the full lifecycle.
        bool allowsPrepayListing;
        // ── T-086 Round-8 (#358) — borrow-OR-sell parallel-sale opt-in ──
        // Slot 20 byte 2 (packed). Append-only field; borrower's
        // explicit opt-in at offer-create that the offer's collateral
        // NFT may sit on a Seaport pre-loan listing in parallel to
        // the offer being open for lender acceptance. Whichever path
        // fires first (lender-accept vs buyer-fill) wins; the other
        // is structurally blocked. Round-3.7 against Codex round-7
        // P2 line 4979 — this flag is floor-load-bearing for the
        // §19.7 mutation lock (toggling it off mid-listing would
        // orphan a fillable Seaport order; OfferMutateFacet.updateOffer
        // rejects mutation when `s.offerPrepayListingOrderHash[offerId]
        // != bytes32(0)`). See
        // `docs/DesignsAndPlans/NFTCollateralSaleAndAuction.md` §19.5.
        bool allowsParallelSale;
        // Slot 21 — pre-loan Seaport orderHash, populated when
        // `allowsParallelSale == true` AND the borrower has called
        // `postParallelSaleListing` after offer-create. Mirrors the
        // diamond's `s.offerPrepayListingOrderHash[offerId]` mapping
        // for offer-terms visibility (indexers / lenders reading the
        // offer's terms see this directly). Cleared on every offer-
        // keyed cleanup path (sale-settle, lender-accept teardown,
        // borrower-cancel, expired-offer, release-lock); the §19.7c
        // shared `LibPrepayCleanup.clearOfferListing` primitive
        // touches this slot AND the mapping in lockstep.
        bytes32 parallelSaleOrderHash;
        // Slot 22 — T-092 Phase 2b (#506) — refinance target loan
        // id. Append-only field, copied verbatim from
        // `CreateOfferParams.refinanceTargetLoanId` at create-time.
        // Reads at create + accept time gate the offer against
        // `autoRefinanceCaps[refinanceTargetLoanId]`. Non-zero
        // implies this is a refinance-tagged Borrower offer; the
        // cap-check fires automatically. See AutoLifecycleFacet
        // for the consent surface that populates the caps.
        uint256 refinanceTargetLoanId;
        // Slot 23 (packed: 1 byte of a fresh slot) — #576 PERSISTED
        // collateral carry-over decision. Computed ONCE at `createOffer`
        // (after `LibAutoRefinanceCheck.validate`) from the full carry-over
        // predicate (tagged + non-transferred + single-value + live old-loan
        // lien + exact collateral identity) and never recomputed. Every later
        // consumption site — the create-time deposit/escrow-lock skips, the
        // loan-init collateral-lien skip, the cancel refund skip, and
        // `RefinanceFacet`'s retag-vs-legacy fork — reads THIS flag rather than
        // re-deriving from mutable state. Re-derivation was unsafe: the target
        // loan's `borrower` can change (`transferObligationViaOffer`) and its
        // lien can be released between create and the later sites, flipping a
        // recomputed predicate and desyncing it from the physical vault (a
        // carry-over offer deposited NO collateral, so a flipped "not
        // carry-over" read would withdraw/settle a batch that never existed).
        bool refinanceCarryOver;
        // Slot 23 (packed alongside refinanceCarryOver)
        // — #1193 (Pass-2 D3) NFT-rental buffer BPS snapshotted at create.
        // The prepay a rental offer vaults is `amount × durationDays × (1 +
        // bufferBps/10000)`; every later economic site (accept pull, cancel
        // refund, modify delta, loan-init `loan.bufferAmount`, Option-2 transfer
        // reset) must use the SAME bufferBps that was funded, not the live
        // governance config — else a `cfgRentalBufferBps()` retune between create
        // and a later site desyncs the refund/reset from the actually-vaulted
        // amount (a raise bricks cancel / over-funds the loan buffer; a cut
        // strands prepay). `0` ⇒ legacy offer created before this snapshot
        // existed → resolver `effectiveRentalBufferBps` falls back to live
        // `cfgRentalBufferBps()`. Append-only; flat (viaIR stack). Only the
        // Offer carries the BPS — the Loan already snapshots the ABSOLUTE buffer
        // (`bufferAmount`), which `calculateRentalLateFee` reads.
        uint16 rentalBufferBpsAtCreate;
        // ── #1347 (M2 PR-5a/5b) — per-party Full VPFI fee-entitlement tariff:
        //    the OFFER CREATOR's own Full opt-in. The creator signs offer
        //    creation, so their Full authorization lives here (never on the
        //    accept path a counterparty controls — rev-15 §3). Party-scoped:
        //    the creator is the lender on a Lender offer, the borrower on a
        //    Borrower offer; `OfferAcceptFacet` maps creator↔acceptor to
        //    borrower↔lender by `offerType`. All three append-only + flat
        //    (viaIR stack); zero-init on every legacy row ⇒ non-Full (the
        //    pre-#1347 behaviour). Copied verbatim from `CreateOfferParams`
        //    at `createOffer`.
        // Slot 24 (packed: 1 byte of a fresh slot).
        bool creatorFull;
        // Slot 24 (packed alongside creatorFull) — if the creator's Full
        // opt-in cannot complete (kill-switch off, over-max, vault-short),
        // true silently downgrades to HoldOnly/None instead of reverting the
        // accept/match (rev-15 §4/§6). Only read when `creatorFull`.
        bool creatorAllowFullDowngrade;
        // Slot 25 — MANDATORY ceiling (VPFI 1e18) on the creator's Full tariff
        // (rev-15 §3): a quoted `C* > creatorMaxCStar` reverts unless
        // `creatorAllowFullDowngrade`. Only read when `creatorFull`.
        uint256 creatorMaxCStar;
        // Slot 26 — #3443: when the offer's terms were last set (unix
        // seconds): at creation and at every edit of its amount, rate or
        // collateral. A fill is refused until `LibTiming.minTermsAgeSec()`
        // has passed since (`LibTiming.requireOfferAged`), so an offer cannot
        // be created or re-priced and filled in the same block. 0 = no age: a
        // signed offer turned into an on-chain offer at the moment it is
        // filled. Written only through `LibTiming.stampOfferTerms`.
        // Appended — append-only.
        uint64 termsSetAt;
        // #3621 — a LENDER offer's "either" marks for lifecycle options the
        // borrower offer decides: bit 0 (`LIFECYCLE_FLEX_PARTIAL_REPAY`) = the
        // lender also takes a borrower offer whose partial-repay setting
        // differs from its own; bit 1 (`LIFECYCLE_FLEX_PREPAY_LISTING`) = the
        // same for the prepay listing. Read only by the match rule
        // (`LibOfferMatch`); the loan still copies the borrower offer, and a
        // direct accept takes the stored values. 0 on every borrower offer,
        // sale vehicle and NFT rental (refused at posting). Immutable after
        // creation (no edit changes it). Appended.
        uint8 lifecycleFlex;
        // #3682 — the integrator named at creation (address(0) = none). Paid a
        // share of the initiation fee only when this is a BORROWER's offer;
        // on a lender's offer it is attribution only (#3719). Set only by
        // `OfferCreateFacet`.
        address integrator;
        // #3635 A / #3713 — the maker's market link on its rate limit
        // (`IRateReference.LinkKind`: 0 none, 1 the averaged reference, 2 the
        // term average) and its signed margin in basis points (may be
        // negative). The link only ever TIGHTENS the typed bound: a lender's
        // floor becomes the higher of `interestRateBps` and the linked rate,
        // a borrower's ceiling the lower of `interestRateBpsMax` and it.
        // ERC-20 lending offers only (never a rental, a sale offer or a
        // refinance request). A change of either is a change of terms. Appended.
        uint8 linkKind;
        int16 linkMarginBps;
        // #4475 — the borrower's bound on the loan's opening stamp, from a
        // borrower's offer ({CreateOfferParams.minLiquidationLtvBps}). Zero
        // on a lender's offer, whose borrower states it when accepting.
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
        // #4734 — a BORROWER's due-by date (unix seconds; 0 = none). Each fill
        // takes the whole days left to it as the loan's term, by the one rule
        // {LibDueBy.term}; `durationDays` then holds the term as of the
        // offer's creation or its latest fill, never a term of its own.
        // Borrower ERC-20 requests only; never a refinance request or an
        // obligation handover offer. Fixed at creation. Appended.
        uint64 dueBy;
    }

    /**
     * @notice Struct for an active loan.
     * @dev Created on offer acceptance; tracks repayment/default.
     *      References original offerId for details.
     */
    struct Loan {
        // Slot 0
        uint256 id;
        // Slot 1
        uint256 offerId;
        // Slot 2: lender(20) + 9 small fields (9) + 2 × uint16 (4) = 32 bytes packed
        address lender;
        LiquidityStatus principalLiquidity;
        LiquidityStatus collateralLiquidity;
        LoanStatus status;
        AssetType assetType;
        bool useFullTermInterest;
        bool riskAndTermsConsentFromBoth;
        AssetType collateralAssetType;
        // Phase 6: keeper access is now per-keeper-per-loan via
        // `loanKeeperEnabled[loanId][keeper]` (see Storage below). Per-side
        // authority is enforced via each NFT holder's own
        // `approvedKeeperActions` bitmask, so there's no per-loan per-side
        // bool here. The master "pause all keepers" switch remains on
        // `keeperAccessEnabled[user]` (per-user, Storage-level).
        // Fallback-path settlement split, snapshotted at `initiateLoan` from
        // the then-current {ProtocolConfig.fallbackLenderBonusBps} /
        // `fallbackTreasuryBps`. {LibFallback.computeFallbackEntitlements}
        // reads from here — not from live config — so any subsequent
        // governance change via {ConfigFacet.setFallbackSplit} applies
        // prospectively only to loans initiated after the change. Zero
        // on a pre-upgrade loan falls through to the compile-time defaults
        // in `LibFallback` (backfill-safe).
        uint16 fallbackLenderBonusBpsAtInit;
        uint16 fallbackTreasuryBpsAtInit;
        // Snapshotted from the effective per-tier liquidation LTV at
        // `initiateLoan` (computed from the collateral asset's effective
        // liquidity tier via `LibVaipakam.effectiveLiquidationLtvBps`).
        // Read by `RiskFacet.calculateHealthFactor` /
        // `isCollateralValueCollapsed` / `PartialWithdrawalFacet` instead
        // of the retired `RiskParams.liqThresholdBps`. Immutable for the
        // loan's lifetime — same snapshot discipline as the fallback
        // split fields above. Tier degradation mid-loan does NOT
        // re-gate existing loans. Zero on a pre-PR2 loan would short-
        // circuit HF math; backfill by storage slot init is not
        // applicable on a fresh deploy.
        uint16 liquidationLtvBpsAtInit;
        // Slot 3: borrower(20) + 1 small field (1) + 1 enum (1)
        //         + uint64 (8) = 30 bytes packed; 2 free
        address borrower;
        // Snapshotted from `Offer.allowsPartialRepay` at loan init.
        // Read by `RepayFacet.repayPartial` to gate borrower-initiated
        // partial repayment — when false, the call reverts with
        // `PartialRepayNotAllowed`. Snapshot semantics mirror other
        // loan-time invariants (fallback consent, fallback split bps):
        // immutable for the loan's lifetime regardless of any later
        // governance / offer-level change.
        bool allowsPartialRepay;
        // ── T-034 — Periodic Interest Payment fields ──────────────────
        // Snapshotted from `Offer.periodicInterestCadence` at loan init.
        // Immutable for the loan's lifetime — same snapshot discipline as
        // `allowsPartialRepay` and the fallback split bps. None on every
        // loan created while `periodicInterestEnabled` is false. See
        // docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §2.1.
        PeriodicInterestCadence periodicInterestCadence;
        // Unix-seconds timestamp of the most recent fully-settled period
        // checkpoint. Initialised to `startTime` at `initiateLoan`.
        // Advanced by exactly `intervalDays(cadence) * 1 days` per
        // settlement (just-stamp or auto-liquidate). Zero on loans whose
        // cadence is None (the field is read but the next-checkpoint
        // computation in `RepayFacet` short-circuits when cadence is
        // None, so this never matters there).
        uint64 lastPeriodicInterestSettledAt;
        // Slot 4
        uint256 lenderTokenId;
        // Slot 5
        uint256 borrowerTokenId;
        // Slot 6
        uint256 principal; // Lent amount or rental value
        // Slot 7
        address principalAsset;
        // Slot 8
        uint256 interestRateBps;
        // Slot 9: startTime(8); 24 bytes free.
        // T-034 downsized startTime from uint256 to uint64. uint64 holds
        // Unix-seconds through year 2554 — well past any plausible loan
        // horizon. Every reader implicitly widens to uint256 via Solidity
        // arithmetic. #3779 removed the per-period interest counter that
        // shared this slot: a period's standing is read from the loan's
        // settled interest against its accrual
        // ({LibPeriodicInterest.periodShortfall}).
        uint64 startTime; // Timestamp of initiation
        // Slot 10
        uint256 durationDays;
        // Slot 11
        address collateralAsset;
        // Slot 12
        uint256 collateralAmount;
        // Slot 13
        uint256 tokenId; // For NFT lending assets
        // Slot 14
        uint256 quantity; // For ERC1155
        // Slot 15
        uint256 prepayAmount;
        // Slot 16
        uint256 bufferAmount;
        // Slot 17
        uint256 lastDeductTime;
        // Slot 18
        address prepayAsset; // ERC20 for NFT rental fees (e.g., USDC); address(0) for ERC20 loans
        // Slot 19
        uint256 collateralTokenId; // Token ID for NFT collateral; 0 for ERC20
        // Slot 20
        uint256 collateralQuantity; // Quantity for ERC1155 collateral; 0 for ERC20/ERC721
        // Slot 21 — VPFI discount per-loan snapshot (§5.2a).
        // Lender's `UserVpfiDiscountState.cumulativeDiscountBpsSeconds`
        // at offer acceptance. At yield-fee settlement, subtracting this
        // from the lender's current accumulator and dividing by loan
        // duration yields the time-weighted average discount BPS — the
        // rate the lender actually earned over the loan's full lifetime.
        // Defeats last-minute vault top-ups that used to steal the full
        // tier-4 discount for a loan the lender was mostly at tier-1 on.
        uint256 lenderDiscountAccAtInit;
        // Slot 22 — DEAD. Was the borrower-side anchor for the VPFI LIF
        // rebate: nothing has written it since T-087 Sub 1.B, and the
        // rebate it priced was removed with the peg-custody path in
        // #1980. The slot keeps its place in the loan record.
        uint256 borrowerDiscountAccAtInit;
        // ── Range Orders Phase 1 — matcher address ─────────────────────
        // Recorded at loan init from the matching write's `msg.sender`
        // (`matchOffers` / `acceptOffer` / preclose-offset / refinance).
        // The 1% LIF matcher share is paid at match, in the lending
        // asset (the VPFI path that deferred it to the terminal was
        // removed in #1980). See
        // docs/RangeOffersDesign.md §"1% match fee mechanic."
        address matcher;
        // ── T-032 — notification-fee billed flags ──────────────────────
        // Set by `NotificationFeeFacet.markNotifBilled` (callable only by
        // `NOTIF_BILLER_ROLE` — held by the off-chain hf-watcher) the
        // first time a paid-tier (Push-Protocol) notification fires
        // for the corresponding side of this loan. Once set, the user's
        // VPFI vault has already been debited the flat notification fee
        // in VPFI, taken into DIAMOND CUSTODY and credited to the recycle
        // bucket (#1346 — see `LibNotificationFee.bill`, whose recipient
        // is `address(this)`). The pre-#1346 wording here said "routed
        // directly to treasury (no Diamond custody)" while citing the file
        // that disproves it. Idempotent: the
        // facet method no-ops if the flag is already true. Free-tier
        // (Telegram-only) subscribers and unsubscribed users always
        // leave both flags `false` — they're billed only on PaidPush.
        bool lenderNotifBilled;
        bool borrowerNotifBilled;
        // ── T-086 step 4 — `allowsPrepayListing` snapshot at loan-init ──
        // Append-only field. Copied verbatim from
        // `Offer.allowsPrepayListing` in `LoanFacet.initiateLoan`;
        // immutable for the loan's lifetime regardless of any later
        // offer-level change (offers can't be edited post-create today,
        // but this matches the snapshot-and-lock pattern used for
        // `allowsPartialRepay` / fallback consent / split bps elsewhere
        // on this struct). The (step-6) `NFTPrepayListingFacet` reads
        // THIS field (not the offer's) — once the loan is initialized
        // the relevant consent is fixed-at-loan-init.
        bool allowsPrepayListing;
        // ── #408 / #410 / #413 (2026-06-12) ───────────────────────
        // Cumulative interest already paid toward this loan via:
        //   - `RepayFacet.repayPartial` — each partial's interest portion.
        //   - `RepayPeriodicFacet.settlePeriodicInterest` — each period's
        //     interest forwarded to the lender.
        // Read at every settlement (`LibEntitlement.settlementInterestNet`)
        // to credit-against the unified gross floor amount, so the
        // borrower never re-pays interest already paid. Removes the
        // #413 double-charge on `precloseDirect` after partial /
        // periodic settlement by construction.
        //
        // `uint256` chosen defensively (per Codex #558 round-3 P2):
        // at max-duration (4,385d) + max-APR + uint256 `amount`, a
        // smaller type could overflow. No packing benefit either way
        // because the field is appended in its own slot.
        //
        // Append-only field (storage layout discipline). Zero on
        // every existing loan at deploy time.
        uint256 interestSettled;
        // #394 Lever A (Codex #647 P1) — the loan-ADMISSION Health Factor
        // floor SNAPSHOTTED at init from the live `minHealthFactor()` knob.
        // Every post-admission HF check for THIS loan
        // (partial-withdrawal, fallback-cure, partial-repay / swap-to-repay
        // guards) reads this snapshot — NOT the live knob — so a later
        // governance retune of the admission floor never retroactively
        // loosens (or tightens) an open loan's collateral buffer. Same
        // immutable-at-init discipline as `liquidationLtvBpsAtInit`. Zero on
        // an illiquid loan (HF math never runs) or a pre-#394 loan ⇒
        // `effectiveLoanMinHealthFactor` falls back to `MIN_HEALTH_FACTOR`.
        // Append-only tail field. uint64 holds ≫ the 2.0e18 ceiling.
        uint64 minHealthFactorAtInit;
        // #394 Lever A (Codex #647 round-3 P1) — the EFFECTIVE loan-admission
        // init-LTV cap (bps) THIS loan was gated at, snapshotted at init.
        // Mirrors `LibNewLoanRisk.requireAdmissible`: depth-tiered ⇒ `min(per-asset
        // loanInitMaxLtvBps, effectiveTierMaxInitLtvBps(tier))`; non-tiered ⇒
        // the per-asset `loanInitMaxLtvBps`. Post-admission collateral
        // withdrawal / max-withdrawable / fallback-cure enforce THIS cap (via
        // `effectiveLoanInitLtvCapBps`) so a tiered loan can't shed the tier
        // buffer the lender accepted at origination — the branch-aware HF-floor
        // snapshot alone doesn't bound LTV. `0` (illiquid or pre-#394 loan) ⇒
        // fall back to the live per-asset `loanInitMaxLtvBps`. Append-only tail.
        uint16 initLtvCapBpsAtInit;
        // #641 — the INTEREST-ACCRUAL clock, kept separate from the loan's
        // TERM (`startTime` + `durationDays`). Historically a partial
        // liquidation / repay reset `startTime`/`durationDays` to re-anchor
        // interest on the reduced principal — but those fields ALSO define the
        // maturity (`startTime + durationDays*1 days`) and the grace bucket
        // (`gracePeriod(durationDays)`), so the reset silently pulled the
        // default deadline earlier and collapsed grace. These two fields hold
        // the accrual clock instead: a partial sets `interestAccrualStart = now`
        // while the term tuple stays immutable, so maturity + grace are
        // preserved on every path. `LibEntitlement` reads it for ERC-20
        // interest, falling back to `startTime` when zero (a pre-#641 loan, or
        // an NFT rental whose fee model doesn't use it). Set at origination and
        // at every genuine re-term (offset, extension). Append-only tail.
        uint64 interestAccrualStart;
        // #3169 — RETIRED, never written or read. It was the whole-day
        // remaining-term counter (`interestRemainingDays`); the full-term
        // minimum is now derived to the second from the term tuple
        // ({LibLoanClock.minimumInterestSeconds}). The slot stays so the
        // layout is append-only; declared in storage-layout/renames.json.
        uint16 retiredInterestRemainingDays;
        // #957 (#921 item 6) — fee BPS SNAPSHOTTED at init from the live
        // governance knobs (`cfgTreasuryFeeBps` / `cfgLoanInitiationFeeBps`),
        // so a loan's economics are fixed at origination (the snapshot is
        // taken when the accept tx executes; a retune between signing and
        // inclusion still applies — only post-origination retunes are
        // neutralised). Every
        // settlement / close-out treasury split for THIS loan reads
        // `treasuryFeeBpsAtInit` (via `effectiveTreasuryFeeBps`) — NOT the
        // live knob — so a mid-loan governance retune never changes an
        // open loan's economics after it is originated.
        // `loanInitiationFeeBpsAtInit` records the LIST LIF rate schedule the
        // loan was originated under — the governance knob in force at accept,
        // NOT the effective per-borrower charge. Since #1352 a consenting
        // tier-holding borrower pays a HoldOnly-discounted LIF
        // (`list × (1 − d_borrower)`, d capped at 50%), so the actual
        // lending-asset amount withdrawn can be LOWER than this recorded rate
        // implies (e.g. a tier-4 borrower on the 20 bps default pays ~10 bps).
        // This field is deliberately the LIST-RATE anchor, not the effective
        // haircut: it fixes the fee SCHEDULE at origination (so a later retune
        // can't rewrite it) while the per-borrower discount is a separate,
        // off-chain-derivable reduction (from the borrower's consent + tier).
        // A consumer wanting the amount actually charged must apply the
        // borrower's effective discount, not read this rate as the fee paid.
        // It is a per-loan economics RECEIPT (exposed via `getLoanDetails` for
        // the frontend / indexer / audit), with no post-init on-chain reader —
        // hence there is no `effectiveLoanInitiationFeeBps` resolver, unlike
        // the treasury field every settlement split reads. The RESOLVED value
        // is stored (never 0, since `cfg*` map a 0 config to the default), so
        // `0` unambiguously means a pre-#957 loan ⇒ `effectiveTreasuryFeeBps`
        // falls back to `LEGACY_TREASURY_FEE_BPS` (100 = 1%), the FROZEN
        // pre-#957 rate — NOT the live knob. That distinction is the whole
        // point of the field. The live knob is `cfgTreasuryFeeBps()`, which
        // returns the governance override in `protocolCfg.treasuryFeeBps`
        // when set and otherwise `TREASURY_FEE_BPS` (1000 since #3649; 200 under the rev-8 freeze
        // default, #1352) — so resolving a grandfathered loan against it
        // would reprice it at repay from 1% to WHATEVER IS LIVE THEN, in
        // EITHER DIRECTION. `setTreasuryFeeBps` bounds the override only from
        // above (`> MAX_FEE_BPS` reverts), so the live knob is any value in
        // 1..5000: 2% on an untuned deploy, up to 50% after a retune, and
        // BELOW the frozen 1% for an override of 1..99. Neither direction is
        // bounded at 2×.
        //
        // WHO IT MOVES VALUE BETWEEN. Every settlement divides a fixed
        // amount through `LibEntitlement.splitTreasury` —
        //   `treasuryShare = interest × bps / BPS;
        //    lenderShare  = interest − treasuryShare`
        // so the borrower's outlay is identical at any rate and the value
        // moves between LENDER and treasury. Above the frozen rate the
        // lender is paid less than the receipt they signed; below it the
        // treasury is. The collateral-sale close-outs (prepay and parallel
        // listings, swap-to-repay intents) read the same split through
        // `LibCollateralSettlement.saleLegs` since #2740; before that the
        // sale legs added the treasury cut on top of the lender's whole
        // interest, so on those paths the rate moved value from the
        // BORROWER's sale remainder instead.
        //
        // The downward direction is the easier to miss, because an
        // under-paid treasury complains to nobody.
        // This comment
        // previously said the fallback was "the live knob", which described
        // exactly the change CLAUDE.md warns must never be made. Both fees are bounded by `MAX_FEE_BPS`
        // (5000) so `uint16` holds them; they pack into one slot. Append-only
        // tail fields — zero on every existing loan.
        uint16 treasuryFeeBpsAtInit;
        uint16 loanInitiationFeeBpsAtInit;
        // #910 / #3351 — the discounted liquidation's tier and discount,
        // STAMPED at origination for liquid collateral and never re-read.
        // The tier is the lower of the collateral's close-out depth tier
        // (the window-mean depth valued at the feed price, which nothing in
        // one block can move) and its keeper tier; the discount is that
        // tier's discount at the time. A liquidator therefore cannot widen
        // the discount by pushing a pool's price or pulling depth in the
        // liquidation's own block, and neither a later keeper-tier change
        // nor a discount retune re-prices an open loan. Tier `0` (illiquid
        // or thinner than every tier at the start) means the discounted
        // route refuses the loan. Append-only tail fields; they pack into
        // the slot above.
        uint8 liqDiscountTierAtInit;
        uint16 liqDiscountBpsAtInit;
        // #3649 — the term the initiation fee has been paid for. The fee
        // depends only on a loan's total term, so an extension pays the fee
        // at the new total term less the fee at `lifPaidDays`.
        // `lifTermOrigin` is the start the total term is counted from (the
        // origination start, never moved by an extension or a handover);
        // the count excludes paused time, as the loan clock does. Both are 0
        // on a loan that paid no initiation fee (a rental, a sale vehicle),
        // and such a loan pays none on extension either.
        uint64 lifTermOrigin;
        uint32 lifPaidDays;
        // #3635 A — true when either maker's rate bound came from a market
        // link when this loan opened (`MarketLinkedRateLimitsDesign.md` 4.4):
        // its rate is partly a copy of the reference, so figures built from
        // the platform's own loans leave it out. Set once at origination.
        bool rateFromLink;
        // #3534 — the two close-out settings that move money on a forced
        // sale, STAMPED at origination so a later retune never re-prices an
        // open loan: the treasury's liquidation handling fee and the protocol
        // cap on the liquidator's incentive. Read only through
        // {effectiveLiquidationHandlingFeeBps} / {effectiveMaxLiquidatorIncentiveBps}.
        // Append-only tail fields.
        uint16 liquidationHandlingFeeBpsAtInit;
        uint16 maxLiquidatorIncentiveBpsAtInit;
    }

    /**
     * @notice Struct for claimable funds after loan resolution.
     * @dev Tracks what each party can claim via ClaimFacet.
     */
    /// @dev #4736 — a holder's allowance that anyone run one side's
    ///      collection after repayment. It names the holder and the token's
    ///      transfer count when granted, so it lapses once the token moves
    ///      (a move away and back raises the count too).
    struct ClaimRunConsent {
        address holder;
        uint96 transferCount;
    }

    struct ClaimInfo {
        address asset;
        uint256 amount;
        AssetType assetType;
        uint256 tokenId;
        uint256 quantity;
        bool claimed;
    }

    /**
     * @notice Snapshot of a liquid-collateral loan that fell back to the
     *         claim-time settlement path (README §7 lines 142–153, 251, 290).
     * @dev Written at fallback entry ({FallbackCustodyFacet.enterFallback},
     *      for RiskFacet and DefaultedFacet) when the DEX swap reverts (or is
     *      skipped for slippage > 6%). While `active == true`, the snapshot
     *      records the split that would apply if the lender-claim retry also
     *      fails, and ClaimFacet may attempt liquidation one more time.
     *      #1566 slice 2 — the collateral it describes is NOT in the Diamond:
     *      entry returns it to `loan.borrower`'s vault under the loan's
     *      collateral lien and counts it in `fallbackVaultCustody[loanId]`,
     *      which equals lender + treasury + borrower collateral at every
     *      transaction boundary while the snapshot is active. A custody move
     *      never changes the three collateral slices; only a partial internal
     *      match rescales them (to the row it leaves), and a cure deletes the
     *      snapshot. An active snapshot whose total differs from that row is
     *      a pre-slice-2 Diamond-held row and fails closed
     *      ({LibFallbackCustody.isLegacy}).
     *      lenderCollateral / treasuryCollateral / borrowerCollateral are
     *      denominated in the collateral asset; lenderPrincipalDue /
     *      treasuryPrincipalDue are denominated in the principal asset and
     *      drive the retry-proceeds split if the retry swap succeeds.
     */
    struct FallbackSnapshot {
        uint256 lenderCollateral;
        uint256 treasuryCollateral;
        uint256 borrowerCollateral;
        uint256 lenderPrincipalDue;
        uint256 treasuryPrincipalDue;
        bool active;
        bool retryAttempted;
        /// @dev #3819 — the fallback bonus part of `lenderPrincipalDue`
        ///      (principal asset), written at entry and reduced only by what an
        ///      internal match pays of it. A match pays the due's frozen
        ///      interest, then principal, then this bonus last, so an unpaid
        ///      bonus never reads as principal lost. It moves only with
        ///      `lenderPrincipalDue`: the entry (`FallbackCustodyFacet.enterFallback`)
        ///      and the internal match's partial leg are today the only
        ///      writers of either, and any new writer that lowers the due must
        ///      lower this field in the same step, or the match reads interest
        ///      as bonus.
        uint256 lenderBonusDue;
        // #3760 — the collateral-per-principal rate the fallback priced its
        // split at (`rateNum / rateDen`, LibFallback.Rate), recorded only when
        // an advance is open on the loan, so the advance's in-kind share after
        // the one retry uses the fallback's own rate. `rateDen == 0`: the
        // fallback had no price (the advance then takes the whole lender
        // slice, LenderCashOutDesign §6.6). Appended.
        uint256 rateNum;
        uint256 rateDen;
    }

    /**
     * @notice #2374 — what an ERC-20 loan owed, in its principal asset, at the
     *         moment it defaulted: the moment it left `Active` for `Defaulted`
     *         or for `FallbackPending` (the fallback's entry IS the default; a
     *         later move from `FallbackPending` to `Defaulted` keeps this
     *         figure rather than restating it at the claim's timestamp).
     * @dev    Principal outstanding, per-second accrued interest net of
     *         interest already settled, and the late fee — the basis a
     *         swap-based forced close settles its debt on (a fallback allocates
     *         collateral on its own basis; for it this is the debt, not that
     *         allocation). It is the GROSS debt — the protocol's
     *         share of interest and late fee is taken from it before the lender
     *         is paid, so it is not the lender's entitlement. It records no
     *         recovery: what the default paid out is a separate fact.
     */
    struct OwedAtDefault {
        uint256 principal;
        uint256 interest;
        uint256 lateFee;
        /// @dev Block timestamp of the default; 0 = no record.
        uint64 recordedAt;
        /// @dev True when the default entered `FallbackPending` (the swap
        ///      could not run), so the recovery may arrive in several steps.
        bool viaFallback;
    }

    /**
     * @notice #2427 — what internal matching charged an ERC-20 loan that it
     *         closed, and what the lender was paid for it.
     * @dev    A match can clear a loan in several steps while it stays
     *         `Active`, so one snapshot at the closing step would miss the
     *         earlier ones. Each step adds what it charged (#3819): it pays
     *         interest first, then the late fee, then principal, so
     *         `principal + interest + lateFee` is the debt the steps cleared.
     *         `lenderProceeds` is what the lender side received for it (the
     *         treasury's ordinary share of interest and late fee aside);
     *         `matcherFee` was paid on top, out of the other loan's collateral.
     *         `principalUnpaid` is the principal a close with no collateral
     *         left wrote off, zero on a full match.
     */
    struct OwedAtInternalMatch {
        uint256 principal;
        uint256 interest;
        uint256 lateFee;
        uint256 lenderProceeds;
        /// @dev Block timestamp of the step that closed the loan from
        ///      `Active`; 0 while the loan is still open or when the close did
        ///      not happen from `Active`.
        uint64 recordedAt;
        /// @dev True when the sum cannot be the whole of what matching
        ///      cleared: a step ran while the loan was `FallbackPending` (it
        ///      settles on the fallback's own basis, which the loan's
        ///      {OwedAtDefault} entry figure describes), or the lender already
        ///      held proceeds when the first recorded step ran (a step before
        ///      this record existed, or a preclose / offset). Never stamped.
        bool incomplete;
        /// @dev #3819 — the matchers' fees the steps paid on top.
        uint256 matcherFee;
        /// @dev #3819 — principal written off by a close that left the loan
        ///      with no collateral; zero on a full match.
        uint256 principalUnpaid;
    }

    /**
     * @notice Per-day numeraire-quoted price snapshot for an asset.
     * @dev Captured by {OracleFacet.captureDailyPriceSnapshot}
     *      (permissionless, first-caller-per-day-per-asset wins,
     *      D10). Read by {OracleFacet.getHistoricalAssetPrice} —
     *      lets the frontend's historical-TVL chart be reconstructed
     *      from current-state reads alone, eliminating the last
     *      event-replay dependency on the analytical surface
     *      (AnalyticalGettersDesign §3.4 — Bucket-C → Bucket-A move).
     *      Slot-packs price + decimals + timestamp into one slot.
     * @param price         Chainlink-style price answer at capture
     *        time, denominated in the active numeraire (USD by
     *        post-deploy default).
     * @param feedDecimals  The feed's decimals (typically 8 for
     *        Chainlink, 18 for some VWAP / API3 dapis).
     * @param capturedAt    Block timestamp of the capture tx
     *        (informational; lets consumers spot stale snapshots if
     *        the keeper miss-fired by N hours).
     */
    struct AssetPriceSnapshot {
        int256 price;
        uint8 feedDecimals;
        uint64 capturedAt;
    }

    struct RiskParams {
        uint256 loanInitMaxLtvBps; // Max LTV in basis points
        uint256 liqBonusBps; // Liquidation Bonus in basis points
        // RETIRED (#2696, owner decision 2026-10-25): the per-asset reserve
        // factor was stored and range-checked but never read by any fee
        // path; the interest treasury cut is the per-loan
        // `treasuryFeeBpsAtInit`. Nothing writes this slot any more. It
        // keeps its position so the mapping value's layout is unchanged.
        uint256 retiredReserveFactorBps;
        uint256 minPartialBps; // Min partial repay % (e.g., 100 for 1%)
        // NOTE: The per-asset `liqThresholdBps` was retired in PR2 of
        //   the internal-match work (2026-05-14). The liquidation
        //   threshold is now per-tier (see ProtocolConfig.tier{1,2,3}
        //   LiquidationLtvBps), snapshotted onto each loan as
        //   `Loan.liquidationLtvBpsAtInit` at `initiateLoan`. The HF
        //   formula reads the snapshot — no per-asset value remains.
    }

    /// @notice The live per-asset risk settings, as `ConfigFacet.getAssetRiskParams`
    ///         reports them. Carries only the fields something reads, so a
    ///         retired storage field (`RiskParams.retiredReserveFactorBps`,
    ///         #2696) is never reported as if it governed anything.
    /// @dev Raw stored values, with their zero meanings stated:
    ///      `loanInitMaxLtvBps == 0` is an UNSET ceiling, meaning no extra
    ///      per-asset ceiling (#2696; {assetInitLtvCeilingBps} reads it as
    ///      `BASIS_POINTS`); `liqBonusBps == 0` is no per-asset incentive cap;
    ///      `minPartialBps == 0` is no per-asset partial-repay floor.
    struct AssetRiskParamsView {
        uint256 loanInitMaxLtvBps;
        uint256 liqBonusBps;
        uint256 minPartialBps;
    }

    /// @notice One row of the duration-tiered grace-period table.
    /// @dev Buckets are stored as a sorted array in
    ///      `Storage.graceBuckets`, with `maxDurationDays` strictly
    ///      ascending across the array. `gracePeriod(durationDays)`
    ///      returns the `graceSeconds` of the first bucket whose
    ///      `maxDurationDays > durationDays`. The LAST bucket is the
    ///      catch-all and is identified by `maxDurationDays == 0` —
    ///      its `graceSeconds` applies to every duration above the
    ///      penultimate bucket's threshold. This shape matches the
    ///      compile-time default schedule in `gracePeriod()` exactly,
    ///      so a fresh deploy with empty storage and a storage-driven
    ///      deploy produce identical lookups for the original 5
    ///      buckets, plus the new `≥ 365 days → 30 days` row.
    struct GraceBucket {
        uint256 maxDurationDays;
        uint256 graceSeconds;
    }

    /// @notice Per-feed oracle override. Governance-installed tighter
    ///         staleness bound and/or minimum-valid-answer floor on a
    ///         specific Chainlink aggregator address. `maxStaleness == 0`
    ///         is the "not set" marker — the global two-tier defaults
    ///         (ORACLE_VOLATILE_STALENESS / ORACLE_STABLE_STALENESS)
    ///         apply in that case.
    /// @dev `minValidAnswer <= 0` is treated as "no floor" (the baseline
    ///         `answer > 0` sanity check already rejects non-positive
    ///         readings). A feed returning below this floor triggers a
    ///         StalePriceData revert, preventing attacker- or
    ///         incident-driven near-zero reads from surfacing as legitimate
    ///         prices.
    struct FeedOverride {
        /// Max age in seconds. 0 = override not set.
        uint40 maxStaleness;
        /// Minimum acceptable `answer` from the aggregator. Must be
        /// expressed in the aggregator's own decimals. `<= 0` = no floor.
        int256 minValidAnswer;
    }

    /// @notice A wallet's acceptance of one Terms of Service version: the
    ///         version, its fingerprint and when it was first recorded.
    ///         Written only by `LegalFacet` (#3734: by the wallet's own
    ///         transaction or by its signature, submitted by anyone).
    /// @dev `version == 0` is the "never accepted" marker.
    struct TosAcceptance {
        uint32 version;
        bytes32 hash;
        uint64 acceptedAt;
    }

    /**
     * @notice Timestamped record of a fee accrual to the treasury.
     * @dev Appended by {LibFacet.recordTreasuryAccrual} at every treasury-debit
     *      site so MetricsFacet can report rolling 24h/7d windows and a true
     *      lifetime cumulative total. Packed into a single slot:
     *      `timestamp` fits any reasonable future block time in uint64, and
     *      `numeraireValue` in uint192 accommodates active-numeraire amounts
     *      scaled to 1e18 up to ~6.28e39 — vastly beyond any single fee. The
     *      protocol is currency-agnostic: amounts are quoted in whatever
     *      numeraire governance has configured (USD by post-deploy default).
     *      `numeraireValue` is the shared valuation rule's (#2419, rounded
     *      down); it is 0 when the rule cannot value the asset at the time of
     *      accrual (no or untrusted price, unreadable decimals), and a value
     *      beyond the field's width is stored at its maximum. The underlying asset-denominated accrual
     *      is reflected in `treasuryBalances[asset]` only when the configured
     *      treasury is the Diamond itself; external-treasury deployments
     *      push the tokens straight to the multisig, so `treasuryBalances`
     *      stays at zero for those fee paths (the fee still lives on-chain
     *      in `feeLedger` and `feeLedgerTotal`).
     */
    struct FeeEvent {
        uint64 timestamp;
        uint192 numeraireValue;
    }

    /// @notice Which side of a loan a {RewardEntry} represents.
    enum RewardSide {
        Lender,
        Borrower
    }

    /**
     * @notice RL-1 (VpfiRecyclingLoopClosureDesign §6) — delivery venue for a
     *         claimed interaction reward.
     * @dev `Default` resolves at claim time by caller shape: a direct
     *      EOA-style claim (`LibAccountShape.isEoaStyle`: no code, or only an
     *      EIP-7702 delegation designator, #2617) delivers to the
     *      claimant's per-user VAULT (the loop-closing default — the reward
     *      immediately counts toward tracked balance + fee-tier standing),
     *      while a contract caller gets the raw WALLET transfer every live
     *      integration observed before RL-1. `Wallet`/`Vault` are explicit
     *      overrides available to every caller — a smart-contract wallet
     *      (Safe, AA account) passes `Vault` to join the loop; an EOA passes
     *      `Wallet` to opt out. Vault delivery is best-effort and must never
     *      reduce claim availability: any vault-credit failure falls back to
     *      the wallet transfer.
     */
    enum RewardDelivery {
        Default,
        Wallet,
        Vault,
        /// @dev #1566 sanctions rule (owner 2026-10-14) — INTERNAL ONLY: the
        ///      settlement of a confirmed-flagged owner sets the user's share
        ///      apart into its held balance instead of delivering it. Every
        ///      public entry that takes a venue refuses it.
        SanctionsHeld
    }

    /**
     * @notice Per-loan per-side reward accrual entry (spec §4 daily accrual).
     * @dev One entry per loan per side EXCEPT lender side, which may have
     *      multiple entries if the lender position is transferred via
     *      early-withdrawal sale. Each entry covers one contiguous
     *      `[startDay, endDay)` window for `user`.
     *
     *      endDay == 0 marks the entry as still open. closeLoan writes
     *      the terminal endDay + flags. Forfeited entries route to
     *      treasury at claim time (per-user directive: defaulted borrower
     *      rewards and early-withdrawal initiator rewards go to treasury).
     */
    struct RewardEntry {
        address user;
        uint64 loanId;
        uint32 startDay; // inclusive
        uint32 endDay; // exclusive; ACCRUAL BOUND only (never 0 in practice)
        RewardSide side;
        bool processed; // claim/sweep already routed this entry
        bool forfeited; // true ⇒ route to treasury on processing
        // #1002 (S4) — set true by {LibInteractionRewards._closeEntry} when the
        // loan is closed (or the lender position is sold). An entry is claimable
        // / sweepable ONLY once `closed`; `endDay` is now PURELY the accrual
        // upper bound. Pre-#1002 the "still open" gate keyed off `endDay == 0`,
        // but `_allocEntry` always stamps a nonzero `endDay` at registration, so
        // that gate was dead — both parties could claim the full-window reward at
        // contracted maturity while the loan was still open (a borrower intending
        // to default could claim, then default, dodging the §4 forfeit).
        bool closed;
        uint256 perDayNumeraire18; // Numeraire18 interest-per-day snapshotted at register
        /// @dev #1434 (Codex #1699 r8 P1) — APPENDED AT THE TAIL
        ///      (struct-in-mapping tail widening is layout-safe).
        ///
        ///      The expiry sweep began MOVING this entry's value. Set on the
        ///      FIRST crediting chunk, never unset.
        ///
        ///      Unifying expiry onto the day engine made a reap CHUNKED, and
        ///      every credited chunk is IRREVERSIBLE — the value is already in
        ///      the recycle bucket. Leaving the entry claimable between chunks
        ///      meant an owner who claimed mid-sweep silently lost whatever had
        ///      already been recycled, with no removal signal to explain it,
        ///      contradicting the guarantee that a claim before removal wins.
        ///
        ///      So the first credited chunk IS the removal point: from that
        ///      instant the claim paths skip the entry and a public signal
        ///      marks it. "A claim before removal wins" stays true and becomes
        ///      precisely observable — a deferral still credits nothing and
        ///      leaves the entry fully claimable.
        bool expiryBegun;
    }

    /**
     * @notice Per-user VPFI discount accumulator. Drives the time-weighted
     *         lender yield-fee discount (docs/GovernanceConfigDesign.md §5.2a).
     *         Refreshed at every write of the tier balance (#1820:
     *         {recordVaultDeposit} / {recordVaultWithdraw} and the frozen-owed
     *         writes) and at loan start, from the balance in storage after the
     *         write; the closing period carries the bps stamp left by the
     *         prior refresh, and the post-write balance seeds the next one.
     *
     * @dev Packed layout:
     *        slot 0: uint16 (2) + uint64 (8) = 10 bytes → fits comfortably
     *        slot 1: uint256 cumulativeDiscountBpsSeconds
     *      `cumulativeDiscountBpsSeconds` is monotone non-decreasing and
     *      the per-loan delta `(now_cum - loan.lenderDiscountAccAtInit) /
     *      loanDuration` produces the average discount BPS the lender
     *      actually qualified for over that loan's lifetime — a last-
     *      minute top-up cannot backdate its effect onto prior periods.
     */
    struct UserVpfiDiscountState {
        uint16 discountBpsAtPreviousRollup;
        uint64 lastRollupAt;
        uint256 cumulativeDiscountBpsSeconds;
    }

    /**
     * @notice T-087 Sub 1.A — one day's snapshot inside the 30-slot
     *         ring buffer of the user's tracked VPFI stake.
     *
     * @dev Each ring slot stores BOTH the day id and the closing
     *      balance for that day, so the TWA scanner can filter
     *      slots by `dayId ∈ [currentDay - 29, currentDay]` and
     *      reject slots whose `dayId` has rolled out of the active
     *      30-day window. Codex round-4 P1 #2 caught that deriving
     *      a slot's day id from a single `firstWriteDayId` mis-labels
     *      old balances after the ring wraps.
     *
     *      `balance` is the protocol-tracked vault VPFI balance
     *      (`s.protocolTrackedVaultBalance[user][s.vpfiToken]`), NOT
     *      the raw vault VPFI balance — unsolicited transfers can't
     *      inflate the tier (Codex round-7 P1 #7).
     *
     *      `uint120` per balance field covers the full 230M VPFI
     *      token cap (1.3e36) with room to spare; the three fields
     *      together (16 + 120 + 120 = 256 bits) fit exactly in one
     *      storage slot per Solidity struct-array semantics.
     *
     *      Sub 1.C split (round-3 P2 #3): the original `balance`
     *      single-field shape couldn't simultaneously serve as
     *      "the day's minimum (for the min-tier-over-history clamp
     *      that closes the dust-then-bulk gaming vector — round-10
     *      P1 #5)" AND "the close-of-day balance (so the next-day
     *      gap-fill extends the user's live balance forward, not
     *      the historical minimum)". A user who staked 1 wei dust
     *      then topped up to a real tier later the same day stayed
     *      treated as 1 wei in every future read until they did
     *      another mutation on a later day (Sub 1.B P2 #3). The
     *      split lets the min-tier scan read `dayMin` and the
     *      TWA + future gap-fill read `dayClose`.
     */
    struct DaySnapshot {
        uint16 dayId;
        uint120 dayMin;
        uint120 dayClose;
    }

    /**
     * @notice T-087 Sub 1.A — mirror-side cached per-user tier
     *         entry written by the CCIP `TierUpdated` inbound
     *         handler (Sub 2) and read by every mirror fee-charging
     *         path (Sub 1.C).
     *
     * @dev Field ordering chosen for slot packing:
     *        8 + 40 + 64 + 40 + 16 + 16 = 184 bits → fits in one
     *        slot (256-bit ceiling).
     *
     *      `effectiveTier` is the post-min-history-gate tier value
     *      Base computed at push time; mirrors apply it as-is
     *      without re-deriving. `effectiveBps` (Codex round-11
     *      P1 #6) carries the actual BPS to apply so governance
     *      mutations of the per-tier discount table on Base
     *      propagate to mirrors directly; mirrors do NOT read
     *      their own local tier-BPS constants at fee-application
     *      time.
     *
     *      `lastNonce` is the monotonic ordering key — payload
     *      `nonce`, NOT a timestamp — so two same-block tier
     *      mutations on Base still order strictly (Codex round-2
     *      P1 #1). `tierExpirySec` is the absolute timestamp past
     *      which the cached tier is stale-by-construction; use
     *      `type(uint40).max` as the "no expiry" sentinel for
     *      steady-state stakers (Codex round-6 P1 #9).
     *      `tierTableVersion` lets mirrors detect governance
     *      threshold-table changes (Codex round-6 P1 #10).
     */
    /**
     * @notice #898 / #911 — what Base last delivered to ONE broadcast lane
     *         for one user: the push nonce, the tuple it carried and when
     *         it was sent. `sentAt` is the last time a message actually
     *         went out on this lane; a lane settled without a message keeps
     *         its previous `sentAt`.
     */
    struct TierLanePush {
        uint64 nonce;
        uint8 tier;
        uint16 bps;
        uint40 tierExpirySec;
        uint16 tierTableVersion;
        uint40 sentAt;
    }

    /// @notice #3562 — a lender-position holder's fee-discount standing at
    ///         the moment they took the position. See
    ///         `Storage.lenderEntryDiscount`.
    /// @dev    `holder` is the holder it was taken for; `tier` / `bps` are
    ///         their effective tier and its discount (after the uniform
    ///         ceiling) at that moment; `at` is when. One slot.
    struct LenderEntryDiscount {
        address holder;
        uint8 tier;
        uint16 bps;
        uint40 at;
    }

    /// @notice #3538 — the failed forced sales of one loan that open its
    ///         in-kind fallback. See `Storage.fallbackGate`.
    /// @dev    `firstFailAt` / `lastFailAt` are the first and latest sale in
    ///         which every listed route failed; `fails` counts them. One slot.
    struct FallbackGate {
        uint40 firstFailAt;
        uint40 lastFailAt;
        uint32 fails;
    }

    struct CachedTier {
        uint8 effectiveTier;
        uint40 lastUpdateSec;
        uint64 lastNonce;
        uint40 tierExpirySec;
        uint16 tierTableVersion;
        uint16 effectiveBps;
    }

    /**
     * @notice RETIRED (#1980). The value shape of {Storage.retiredBorrowerLifRebate}:
     *         per-loan custody and claim bookkeeping for the peg-custody
     *         borrower Loan Initiation Fee path, which took the LIF in VPFI
     *         at acceptance and rebated part of it at settlement. #1352
     *         stopped every write; #1980 removed the path and every reader.
     *         Kept only so the mapping keeps its slot. Nothing reads or
     *         writes it.
     */
    struct RetiredBorrowerLifRebate {
        uint256 vpfiHeld;
        uint256 rebateAmount;
    }

    /**
     * @notice #1347 (M2 PR-5a/5b) — the fee-entitlement mode a party selected
     *         for a loan, per the LIF·year absorption design (formula doc §F,
     *         rev 15).
     * @dev    Per-party (borrower and lender each carry their own mode):
     *         - `None`     — no VPFI involvement; that party's fee line is the
     *                        plain list rate with no discount.
     *         - `HoldOnly` — hold-tier discount `d_hold` on that party's fee
     *                        line only; NO tariff pulled (the #1352 hybrid).
     *         - `Full`     — that party paid one `C*` VPFI tariff from their
     *                        own vault into the recycle bucket AND earns a
     *                        deeper own-side discount `min(d_hold + 1000, 5000)`
     *                        (+10%). Non-refundable; the tariff travels with the
     *                        loan/position, never waived or offset.
     *         Append-only: `None` MUST stay index 0 so a zero-default
     *         {FeeEntitlement} reads as "neither party opted in".
     */
    enum FeeEntitlementMode {
        None,
        HoldOnly,
        Full
    }

    /**
     * @notice #1347 (M2 PR-5a/5b) — per-loan fee-entitlement record: the two
     *         parties' modes, each Full party's absorbed tariff, and the
     *         notional `C*` / open-term stamp the loan-side reward cap (PR-5c)
     *         and settlement sweep (PR-6) will read.
     * @dev    Keyed by `loanId` in {Storage.feeEntitlementByLoanId}. A loan
     *         that never touched the Full path keeps this at the zero default
     *         (both modes `None`, tariffs 0). `cStarOpen` is stamped as a
     *         NOTIONAL value for EVERY reward-eligible loan (even None/HoldOnly)
     *         because the loan-side reward cap is defined from it — see the
     *         formula doc §F6b. Full is NON-refundable: `*TariffPaid` is
     *         credited straight to the recycle bucket at init.
     *
     *         Field packing (rev 15): the two `uint8` modes + `uint32 openDays`
     *         + `uint16 rewardHaircutBpsAtOpen` co-pack; the three VPFI amounts
     *         take a word each; `uint128 loanSideRewardCapOpen` shares its slot
     *         with the next field's low half only if appended (it takes a fresh
     *         word here). Struct is a mapping VALUE (never inline in Storage), so
     *         appending fields never shifts a Storage slot.
     */
    struct FeeEntitlement {
        FeeEntitlementMode borrowerMode; // borrower's selected mode
        FeeEntitlementMode lenderMode; // lender's selected mode
        uint32 openDays; // durationDays stamped at open (≥ 1); proration base for PR-5c
        // #1353 (M2 PR-5c) — `m_reward` snapshot at open. The loan-side reward
        // cap is priced from THIS stamped value, never the live cfg, so a
        // later governance retune can't rewrite an open loan's reward ceiling.
        uint16 rewardHaircutBpsAtOpen;
        uint256 borrowerTariffPaid; // VPFI C* pulled from borrower vault (0 unless borrowerMode == Full)
        uint256 lenderTariffPaid; // VPFI C* pulled from lender vault (0 unless lenderMode == Full)
        uint256 cStarOpen; // notional C* at open (full term); loan-side reward-cap base (PR-5c)
        // #1353 (M2 PR-5c), #3360 — REQUIRED cache of the per-side lifetime
        // reward ceiling at open:
        // `½ × min(cStarOpen, keptFeeNumeraire18) × (BPS − rewardHaircutBpsAtOpen) / BPS`.
        // Recompute only as a consistency check, never as the sole source (rev 15).
        // May round to 0 for a STAMPED dust `C*` (even `cStarOpen` itself can
        // floor to 0 on a genuinely-priced tiny loan); such a loan is still
        // capped (to ~0). The loan-side cap distinguishes an UNSTAMPED loan
        // (skip) from a stamped dust record by checking `openDays == 0` (the
        // stamp always writes `openDays >= 1`), NOT `cStarOpen` or this rounded
        // ceiling — do not reintroduce a `cStarOpen == 0` or
        // `loanSideRewardCapOpen == 0` skip (Codex #1371 r4/r5).
        uint128 loanSideRewardCapOpen;
        /// @dev #3360 — the initiation fee the platform KEPT from this loan,
        ///      in lending-asset wei: what the fee host measured as received
        ///      for the loan's initiation fee, i.e. the fee charged after the
        ///      payer's hold discount less every share actually paid away
        ///      (matcher, integrator, inviter). The treasury and reserve parts
        ///      both count. Written once by the charge
        ///      (`OfferAcceptFeeFacet`) in the accept, before the stamp reads
        ///      it; 0 when no initiation fee was charged.
        uint256 keptFeeOpen;
        /// @dev #3360 — `keptFeeOpen` priced to the numeraire by the same
        ///      conversion and on the same scale as the list fee behind
        ///      `cStarOpen`. Each side's lifetime cap is half of
        ///      `min(cStarOpen, keptFeeNumeraire18)` after the haircut, so the
        ///      two sides together never earn more than the kept fee less the
        ///      haircut. 0 (no kept fee, or unpriced) gives a 0 cap.
        uint256 keptFeeNumeraire18;
    }

    /**
     * @notice Main storage struct for Vaipakam.
     * @dev Holds all global data: offers, loans, IDs, vaults, asset configs.
     *      Accessed via storageSlot function.
     *
     *      APPEND-ONLY POST-LAUNCH: after the first mainnet deployment, fields
     *      in this struct MUST only be added at the end. Never reorder, rename,
     *      or change the type of an existing field. Never remove a field — if
     *      a field becomes unused, mark it `// DEPRECATED` and leave the slot
     *      reserved (see `liquidAssets` for the precedent). Violating this
     *      rule corrupts every live loan, offer, and user vault in storage.
     *      Pre-launch: free to reorder at will.
     *
     *      ── Storage invariants (must hold across every tx boundary) ────────
     *        • `lenderClaims[loanId]` / `borrowerClaims[loanId]`: at most one
     *          unclaimed ClaimInfo per party per loan. Written only by the
     *          settlement path that produced the funds (repay / preclose /
     *          default / fallback); zeroed only by ClaimFacet on withdrawal.
     *        • `heldForLender[loanId]`: monotone non-decreasing between loan
     *          initiation and lender claim; reset to 0 when the lender is
     *          paid out. Only written by PrecloseFacet / RefinanceFacet /
     *          PartialWithdrawalFacet — never by repay paths.
     *        • `fallbackSnapshot[loanId].active == true` ⇔ the loan is in
     *          status FallbackPending. Set exclusively at fallback entry
     *          ({FallbackCustodyFacet.enterFallback}, for RiskFacet /
     *          DefaultedFacet); cleared or deleted when the fallback episode
     *          ends (lender claim, cure, curing repayment,
     *          internal-match rescue); rescaled by a partial internal match.
     *        • #1566 slice 2 — `fallbackVaultCustody[loanId]` equals the active
     *          snapshot's collateral total (lender + treasury + borrower) and
     *          is zero whenever the loan is not FallbackPending. That custody
     *          rests in `loan.borrower`'s vault under the loan's collateral
     *          lien, never in the Diamond, and moves only through
     *          {LibFallbackCustody}: one `FallbackCustodyMoved` event per move.
     *        • `treasuryBalances[asset]`: IOU of treasury-earmarked tokens
     *          still physically held at the Diamond. Written by
     *          {LibFacet.recordTreasuryAccrual} only when `treasury ==
     *          address(this)`; external-treasury deployments leave this
     *          ledger at zero because the fees are pushed out synchronously
     *          (see `feeLedger` / `feeLedgerTotal` for the analytics
     *          of record). Monotone non-decreasing between accruals;
     *          reset to zero by `TreasuryFacet.claimTreasuryFees`. Any
     *          interest/late-fee split that debits lender/borrower MUST
     *          credit treasury via {LibFacet.recordTreasuryAccrual} by
     *          exactly `treasuryShare` — LibSettlement's plan is the single
     *          source of truth for that split.
     *        • `offerIdToLoanId[offerId]`: set exactly once, at loan
     *          initiation. Zero means "offer never consumed." Never rewritten.
     *        • `loanToSaleOfferId` / `saleOfferToLoanId` /
     *          `offsetOfferToLoanId` / `loanToOffsetOfferId`: bijective pairs.
     *          Both sides must be written together and cleared together;
     *          a one-sided write is a bug.
     *        • `approvedKeeperActions[user][keeper] != 0` ⇔ `keeper ∈
     *          approvedKeepersList[user]`. The list mirrors the mapping for
     *          enumeration and is capped at MAX_APPROVED_KEEPERS.
     *        • `keeperAccessEnabled[user]`: user-level master switch (Phase 6).
     *          A keeper call on a loan additionally requires
     *          `loanKeeperEnabled[loanId][keeper] == true` AND the
     *          per-action bit set on
     *          `approvedKeeperActions[nftOwner][keeper]` — all three gates
     *          must pass. See `LibAuth.requireKeeperFor` and
     *          `ProfileFacet.setLoanKeeperEnabled`.
     */

    /**
     * @dev T-090 v1.1 (#389) — per-loan swap-to-repay intent commit.
     *      Projection of the 1inch Fusion (Limit Order Protocol v4)
     *      order that the diamond signs via ERC-1271 + the Vaipakam-
     *      side bookkeeping needed for the
     *      `pre/postInteraction` hooks and the cancel paths.
     *
     *      Shape per
     *      `docs/DesignsAndPlans/SwapToRepayIntentBased.md` §5.2.
     *
     *      Fields that are derivable from the loan struct
     *      (`maker == receiver == address(this)`,
     *      `makerAsset == loan.collateralAsset`,
     *      `takerAsset == loan.principalAsset`) are not stored — they
     *      are recomputed at every use site so the storage footprint
     *      stays minimal. `getIntentCommit(loanId)` on the
     *      `SwapToRepayIntentFacet` returns the full reconstructed
     *      Fusion order for the dapp to post to 1inch's resolver-pickup
     *      endpoint.
     */
    /// @notice #3334 — the price terms of a grace-period sale order: an
    ///         ERC-20 collateral sale order on the intent route, posted under
    ///         {GraceSaleFacet}. The order itself (hash, lot, deadline, the
    ///         vault's signature) is the loan's ordinary `intentCommits` row;
    ///         this row adds only what the Diamond's price answer reads. Present
    ///         (`endTime != 0`) exactly while that commit is a grace-sale order.
    struct GraceSaleOrder {
        /// @dev When the falling price starts (the posting time).
        uint64 startTime;
        /// @dev When the order ends: the commit's deadline, always strictly
        ///      before the loan's grace end.
        uint64 endTime;
        /// @dev True for the order anyone may post inside grace
        ///      (`GraceSaleFacet.postGraceSaleByAnyone`), whose lot and start
        ///      price follow the default the loan would take.
        bool byAnyone;
        /// @dev The default route read at posting (`LibDefaultRoute.Route`,
        ///      as a number) for an order posted by anyone;
        ///      `LibGraceSale.ROUTE_NOT_READ` for the holder's own order.
        uint8 route;
        /// @dev How the lot was sized (`LibGraceSale.LotSizing`, as a number).
        uint8 sizing;
        /// @dev The start price (principal units for the lot): the holder's,
        ///      or for an order by anyone the lot's guarded value when it
        ///      falls from it; 0 when the order sits at the floor.
        uint256 startPrice;
        /// @dev The holder's minimum (principal units for the lot); 0 for an
        ///      order by anyone. The live floor applies whatever it is.
        uint256 minPrice;
        /// @dev The one taker that may fill, when the holder named one; zero
        ///      lets any taker fill.
        address namedTaker;
    }

    struct SwapToRepayIntentCommit {
        // ── Fusion-order projection (Codex round-7 P1 #4 + round-11
        //    P1 #5 — every field the canonical hash + the
        //    `cancelOrder(MakerTraits, bytes32)` call site need):
        /// @dev Canonical 1inch LOP v4 orderHash, primary key for
        ///      the ERC-1271 binding check + the pre/postInteraction
        ///      hook lookup.
        bytes32 orderHash;
        /// @dev Borrower-supplied auction end; must equal
        ///      `makerTraits.expiration()` (round-8 P1 #5) AND must
        ///      be `<= loan.endTime + gracePeriod` (round-5 P2 #5).
        uint64 deadline;
        /// @dev The debt-sized auction lot (#2322 — formerly the whole
        ///      `loan.collateralAmount`): the least collateral whose
        ///      slippage-capped oracle value covers the commit-time protocol
        ///      minimum (the debt floor plus the auction buffer) — NOT
        ///      `takerAmount`, which is the borrower's price for the lot and
        ///      need not be oracle-backed. Recorded after the §5.1 step 8
        ///      fee-on-transfer rejection invariant (`received == lot`). Kept
        ///      separately to make the LOP order canonical hash recomputable
        ///      from storage.
        uint256 makerAmount;
        /// @dev Borrower-picked principal-side minimum (§5.4 floor
        ///      enforced at commit + recomputed at postInteraction
        ///      with live `lateFee`).
        uint256 takerAmount;
        /// @dev Borrower-supplied; low 160 bits must equal
        ///      `uint160(uint256(keccak256(params.extension)))` per
        ///      LOP v4's extension-binding rule (Codex round-8 P1 #1).
        uint256 salt;
        /// @dev Packed 1inch LOP v4 makerTraits. Stored as raw
        ///      `uint256` here so `LibVaipakam` stays free of LOP
        ///      dependency; cast to `MakerTraits` at use sites.
        ///      Round-8 + round-10 + round-12 fix every bit-pattern
        ///      check enforced at commit:
        ///      `hasExtension == 1`,
        ///      `needPreInteractionCall == 1`,
        ///      `needPostInteractionCall == 1`,
        ///      `getExpirationTime() == deadline`,
        ///      `usePermit2 == 0` (Codex round-10 P2 #3),
        ///      `allowPartialFills == 0` (Codex round-10 P2 #4),
        ///      `allowMultipleFills == 0`.
        uint256 makerTraits;
        /// @dev `keccak256(params.extension)`; the full extension
        ///      bytes live in `intentExtensionBytes` to keep this
        ///      struct cheap.
        bytes32 extensionHash;

        // ── Vaipakam-side bookkeeping:
        /// @dev #1566 slice 3: the OLD custody stamp. Before slice 3 the commit
        ///      pulled the lot into the Diamond and recorded it here; since
        ///      then the lot stays in the vault until its own fill, nothing
        ///      writes this field (0 = vault-held), and a non-zero value marks
        ///      a commit recorded under the old custody, which the pre-hook and
        ///      every teardown refuse (`IntentCustodyNotVaultHeld`).
        ///      `getIntentCustody` reports it for the census. Field kept in
        ///      place: the struct is append-only.
        uint256 custodialCollateral;
        /// @dev Commit-time borrower-NFT holder — for activity-feed
        ///      attribution ONLY (Codex round-2 P2 #6). Cancel
        ///      authority follows the CURRENT borrower-NFT holder,
        ///      never this field.
        address committedByForRecord;
        /// @dev Codex round-10 P1 #6 — pinned Fusion
        ///      `LimitOrderProtocol` address at commit time.
        ///      Cancel + cancelExpired + every force-cancel branch +
        ///      pre/postInteraction's auth check all read THIS, NOT
        ///      `cfgFusionLimitOrderProtocol` (which might have
        ///      rotated). Defense-in-depth alongside the
        ///      `intentLiveCommitCount` rotation block.
        address lopAtCommit;
    }

    /// @notice #1808 — the interest ledger of an ERC-20 loan's CURRENT
    ///         lender-position holder: what they have earned and not yet been
    ///         paid, priced segment by segment. Written only by
    ///         `LibInterestLedger`. See
    ///         docs/DesignsAndPlans/LenderSaleSellerInterestClaimDesign.md.
    struct InterestLedger {
        /// @dev The last checkpoint. Interest from here to now is priced at
        ///      the loan's current principal and rate when the next
        ///      checkpoint folds it in. 0 = never opened (read as the loan's
        ///      start time).
        uint64 touchedAt;
        /// @dev Gross interest the current holder has earned and has not been
        ///      paid, up to `touchedAt`. A share held fail-closed for a
        ///      flagged holder is NOT paid in this sense, so it stays here.
        uint256 holderEarnedGross;
        /// @dev The principal the lender side is still owed. Follows
        ///      `loan.principal` through every repayment, but NOT through a
        ///      write-off (`LibInterestLedger.writeOffPrincipal`): a recovery
        ///      ranks the holder's principal first at this figure.
        uint256 principalOwed;
        /// @dev The part of `holderEarnedGross` the borrower already PAID into
        ///      `heldForLender` rather than to the holder: a share parked because
        ///      the holder was sanctions-frozen, or the interest an obligation
        ///      handover credits to the held balance. Gross, and as held (net of
        ///      the fee). A sale pays it to the seller out of the held balance
        ///      (`SellerClaimFacet.settleParkedInterestAtSale`), so the buyer
        ///      never receives interest the seller earned and was already paid.
        uint256 parkedInterestGross;
        uint256 parkedInterestNet;
        /// @dev The part of `parkedInterestNet` held under the active-held
        ///      reservation (`heldForLenderEncumbered`): the frozen parks. The
        ///      rest (handover credits) carries no such reservation, so a sale
        ///      releases only this part of it.
        uint256 parkedInterestReservedNet;
    }

    /// @notice #1209 — one open seller claim: gross interest a lender who
    ///         sold the position earned while they held it and has not yet
    ///         been paid. Paid before the current holder, oldest first.
    struct SellerInterestClaim {
        address seller;
        uint256 grossOwed;
    }

    /// @notice #3359 / #3437 — one asset's hourly price checkpoint: its
    ///         oracle price that hour, scaled to 1e18, and the price version
    ///         it was read at, on the guard that read it. The calm test reads
    ///         "now" at the same version, so a settings change alone never
    ///         reads as a price move. `price1e18 == 0`: no checkpoint.
    struct HourlyPriceCheckpoint {
        uint128 price1e18;
        uint64 guardEpoch;
        uint64 registryEpoch;
        address guard;
    }

    /// @notice #3359 — governance's forced-sale floor settings. Every field
    ///         reads 0 as its default ({SALE_FLOOR_TIER1_BPS_DEFAULT} and
    ///         siblings); written only by `SaleFloorFacet.setSaleFloorConfig`.
    struct SaleFloorConfig {
        uint16 tier1Bps;
        uint16 tier2Bps;
        uint16 tier3Bps;
        uint16 calmMoveBps;
        uint16 cushionBps;
    }

    /// @notice #3358 — one offer's price-move guard, set by its creator.
    /// @dev    Written only by `LibOfferPriceGuard.record` / `clear`. A
    ///         `maxMoveBps` of 0 means no guard. The two reference prices are
    ///         the oracle's 1e18-scaled prices of the offer's collateral and
    ///         principal assets when the guard was recorded (at posting, when
    ///         the creator armed it before posting).
    struct OfferPriceGuard {
        uint16 maxMoveBps;
        uint64 setAt;
        uint256 refCollateralPrice1e18;
        uint256 refPrincipalPrice1e18;
    }

    /// @dev #4226 — the opening fee's three settings, in one slot. While
    ///      `set` is false every field reads as its default
    ///      ({LIF_FIRST_PERIOD_BPS_DEFAULT}, {LIF_FIRST_PERIOD_DAYS_DEFAULT},
    ///      {LIF_YEARLY_BPS_DEFAULT}); once the setter has run, the stored
    ///      values are the settings, zero included.
    struct LifTermConfig {
        uint16 firstPeriodBps;
        uint16 firstPeriodDays;
        uint16 yearlyBps;
        bool set;
    }

    /// @dev #3649 stage 3 / #4226 — the treasury's side of the fees that feed
    ///      the reserve (`ShortfallReserveDesign.md` section 8), in basis
    ///      points. Zero in a field ⇒ its default (neither admits zero):
    ///      `remainderTreasuryBps` ⇒ {FEE_REMAINDER_TREASURY_BPS_DEFAULT}, the
    ///      treasury's part of an initiation fee's remainder and of an
    ///      extension's added fee; `interestBps` ⇒
    ///      {FEE_FLOOR_INTEREST_BPS_DEFAULT} of the interest the treasury's
    ///      share is taken from.
    struct FeeFloorConfig {
        uint16 remainderTreasuryBps;
        uint16 interestBps;
    }

    /// @dev #3682 — a registered integrator's standing. `None` is never
    ///      registered or removed. APPEND-ONLY.
    enum IntegratorStatus {
        None,
        Active,
        Suspended
    }

    /// @dev #3682 — the integrator credited on a loan and when the loan
    ///      opened. `openedAt` is the origination time, fixed when the loan
    ///      is recorded and never moved by an extension or a handover, so the
    ///      early-default window is always measured from opening.
    struct LoanIntegratorRecord {
        address integrator;
        uint64 openedAt;
    }

    /// @dev #3682 / #3720 — one registered integrator, keyed by its id (the
    ///      address a borrower names). `rateBps` 0 ⇒ the default rate.
    ///      `payout` is the account whose platform vault receives the share.
    ///      `name` is its display name (1 to 32 printable ASCII characters,
    ///      unique without regard to letter case). The three counters are its
    ///      public record: loans brought, loans opened with a warning, and
    ///      loans defaulted or liquidated within
    ///      {INTEGRATOR_EARLY_DEFAULT_WINDOW} of opening. `declared` lists the
    ///      contracts it operates; a loan whose borrower is the id, the payout
    ///      account or one of them pays it nothing.
    struct IntegratorEntry {
        address payout;
        uint16 rateBps;
        IntegratorStatus status;
        uint32 loansBrought;
        uint32 loansWarned;
        uint32 loansEarlyDefaulted;
        string name;
        address[] declared;
    }

    /// @dev #3682 / #4226 — the matcher's and the integrator's slices of the
    ///      initiation fee charged, in basis points. A rate counts only once
    ///      its mark is set, so zero is a settable rate; before that the
    ///      default applies ({INTEGRATOR_SHARE_BPS_DEFAULT},
    ///      {LIF_MATCHER_FEE_BPS}). `integratorBps` is the integrator slice:
    ///      an entry with no rate of its own is paid at it, and no entry is
    ///      paid above it.
    struct FeeShareConfig {
        uint16 integratorBps;
        uint16 matcherBps;
        bool integratorSet;
        bool matcherSet;
    }

    /// @dev #3722 — the referral settings. A rate counts only once set
    ///      (`ratesSet`), so 0 is a settable rate; before that the defaults
    ///      apply. `periodDays` 0 ⇒ {REFERRAL_PERIOD_DAYS_DEFAULT}.
    struct ReferralConfig {
        uint16 cutBps;
        uint16 shareBps;
        uint16 periodDays;
        bool ratesSet;
    }

    /// @dev #3722 — one wallet's referral: the inviter it bound and the end
    ///      of its period, fixed at the binding.
    struct ReferralRecord {
        address inviter;
        uint64 endsAt;
    }

    /// @dev #3722 — the public counters, per lending asset: the cut not
    ///      charged, the shares paid to inviters, the shares sent to the
    ///      reserve instead, and the loans that carried a cut or a share.
    struct ReferralTotals {
        uint256 cut;
        uint256 sharePaid;
        uint256 shareRedirected;
        uint256 loans;
    }

    /// @notice #4083 — an asset's on-chain confidence tier (PRC-521..529,
    ///         PRC-542..547), written only by `ConfidenceTierFacet` through
    ///         {LibConfidenceTier}. Hours are `block.timestamp / 1 hours`.
    /// @dev    `lowered` and `holdTier` store the tier plus one, so zero
    ///         means none. `heldAtHour[s]` is the hour step `s` became held
    ///         (index 0 unused). The verdict of the hour `lastReadingHour`
    ///         is final once that hour has ended, and is folded into the
    ///         loss and restore counts (`finalizedHour`) by the next write.
    struct ConfidenceTier {
        uint8 held;
        uint8 proven;
        uint8 lowered;
        uint8 failRun;
        uint8 failMax;
        /// @dev RETIRED (W9, #4509 r4): `restoreRun`, `restoring`,
        ///      `restoreLastHour` and `lapseAt` tracked the held step's lapse
        ///      alone. Every held step's lapse now lives in `stepLapsedAt` /
        ///      `stepRunFrom`, read through `LibConfidenceTier.lapseOf`.
        ///      Kept, always zero, so the record's layout does not move; never
        ///      read or write them.
        uint8 restoreRun;
        bool restoring;
        uint8 holdTier;
        uint8 holdReason;
        uint40 lastReadingAt;
        uint40 holdAt;
        uint32 lastReadingHour;
        uint32 finalizedHour;
        uint32 countFromHour;
        uint32 restoreLastHour;
        uint32 topProofFrom;
        uint32[4] heldAtHour;
        /// @dev PRC-542: the register of feeds the record was last written
        ///      against, and its epoch then. The asset's primary source
        ///      leaving that register after `sourceEpoch` (or the register
        ///      itself being replaced) returns the record to none.
        address sourceRegistry;
        uint64 sourceEpoch;
        /// @dev Whether the price guard priced the asset through a rate
        ///      binding (by its underlying) when the record was written.
        bool sourceRate;
        /// @dev Whether the price guard priced the asset from its own direct
        ///      feed ({LibPriceRoute.Route.Direct}, industrial guards) when
        ///      the record was written.
        bool sourceDirect;
        /// @dev #4083 W9 (PRC-545): the keeper's readings in the hour
        ///      `keeperHour`, kept so two of them the confirmation gap apart
        ///      can be found as each arrives. `failAt[v]` is the second of
        ///      that hour (plus one; zero = none) of the first keeper reading
        ///      whose live figure was at most `v`; `clearAt[v - 1]` that of
        ///      the first whose capped figure was at least `v`. `failLevel`
        ///      is the highest step-below the hour fails down to (3 = fails
        ///      nothing), `clearLevel` the highest step two readings cleared,
        ///      `minLive` the lowest live figure of any keeper reading.
        uint32 keeperHour;
        uint16[3] failAt;
        uint16[3] clearAt;
        uint8 failLevel;
        uint8 clearLevel;
        uint8 minLive;
        /// @dev lapse ruling (PRC-527): `clearedAtHour[s]` is the last ended hour
        ///      whose verdict cleared step `s` (1..3; zero = none). A clearing
        ///      hour clears every step up to its level. A held step that no
        ///      ended hour has cleared within the confidence age is lapsed;
        ///      the keeper's last reading no longer keeps it from lapsing.
        uint32[4] clearedAtHour;
        /// @dev total-bound ruling: the pool that cleared the highest size in the asset's
        ///      last RECORDED keeper reading (ties: the lower address; zero
        ///      = none cleared). The next reading walks it first. Written
        ///      only by `ConfidenceTierFacet` from a recorded keeper reading.
        address leadPool;
        /// @dev RETIRED with `restoring` (see there); always zero.
        uint40 lapseAt;
        /// @dev lapse ruling (PRC-527), one record per held step, the held
        ///      one and each below it: `stepLapsedAt[s]` is when step `s`
        ///      lapsed, as noted (zero = not noted, or restored), and
        ///      `stepRunFrom[s]` the first hour of the run of clearing hours
        ///      in a row that ends at `clearedAtHour[s]`. Written only by
        ///      `LibConfidenceTier` (and cleared when a step is earned).
        uint40[4] stepLapsedAt;
        uint32[4] stepRunFrom;
    }

    /// @notice #4399 — the state of an asset's pledged total beside the
    ///         total itself (PRC-635..638), written only through
    ///         {LibPledgeRecord}.
    /// @dev    `short`: a release took more than the total held, so the
    ///         total stopped at zero and new exposure in the asset is
    ///         stopped until a correction (PRC-636). `counting`: a count of
    ///         the live liens is running; it has counted every loan id below
    ///         `cursor` into `running`, and a lien change behind the cursor
    ///         moves `running` in the same step (PRC-637).
    struct PledgeRecord {
        bool short;
        bool counting;
        uint64 cursor;
        uint64 shortSince;
        uint256 running;
    }

    /// @notice #4083 — the confidence tier's settings (PRM-064, PRM-065,
    ///         PRM-101..104). Zero in a field reads as its default.
    struct ConfidenceTierConfig {
        uint16 firstStepHours;
        uint16 topStepHours;
        uint16 provingHours;
        uint8 lossHours;
        uint32 confidenceAgeSec;
        uint32 readingWindowSec;
    }

    struct Storage {
        uint256 nextOfferId;
        uint256 nextLoanId;
        uint256 nextTokenId; // For Vaipakam NFTs
        address retiredVaipakamVaultTemplate; // #3204: retired; vaults resolve their code through `vaultBeacon`
        address retiredTreasury; // #3569: retired; the treasury is the vault code's immutable TREASURY (LibTreasury)
        address zeroExProxy; // 0x proxy for liquidations
        address allowanceTarget; // allowance target for 0x proxy protocol
        address retiredNumeraireChainlinkDenominator; // #3272: retired; the price guard holds it
        // #3272 part 2 — the numeraire every price and every
        // numeraire-denominated threshold is in: the price guard's identity,
        // lower-case ASCII (`"usd"` on retail). Written once, by
        // `OracleAdminFacet.initializeProtocolRegistry`; a guard in any other
        // numeraire is refused (`LibPriceGuard.guard`).
        bytes32 numeraireSymbol;
        address retiredPredominantDenominator; // #3272: retired; the price guard holds it
        bytes32 retiredPredominantDenominatorSymbol; // #3272: retired; the price guard holds it
        address retiredEthPadFeed; // #3272: retired; the price guard holds it
        address retiredPadNumeraireRateFeed; // #3272: retired; the price guard holds it
        mapping(address => address) retiredAssetNumeraireDirectFeedOverride; // #3272: retired; the price guard holds it
        address retiredChainlnkRegistry; // #3272: retired; the price guard holds it
        address retiredWethContract; // #3272: retired; the price guard holds it
        address uniswapV3Factory; // UNISWAP_V3_FACTORY
        address diamondAddress;
        mapping(uint256 => uint256) loanToSaleOfferId;
        mapping(uint256 => Offer) offers;
        mapping(uint256 => Loan) loans;
        mapping(address => address) userVaipakamVaults; // Per-user proxy addresses
        mapping(address => RiskParams) assetRiskParams;
        mapping(address => uint256) treasuryBalances;
        // AnalyticalGettersDesign §3.2 / D5 — per-asset, per-UTC-day
        // running total of treasury accruals. dayIndex =
        // block.timestamp / 86400. Written on every
        // `LibFacet.recordTreasuryAccrual` call; read by
        // `MetricsFacet.getRevenueStats(address asset, uint16 windowDays)`
        // to produce O(windowDays) sums for rolling-window cards
        // without scanning the full feeLedger. Pre-deploy windows
        // start empty (no backfill — D5).
        mapping(address => mapping(uint256 => uint256)) treasuryAccrualByDay;
        // AnalyticalGettersDesign §3.4 — per-asset, per-UTC-day price
        // snapshot for historical TVL reconstruction without an
        // event-replay dependency. dayIndex = block.timestamp / 86400.
        // Captured once per day via the permissionless
        // {OracleFacet.captureDailyPriceSnapshot} keeper (D10).
        mapping(address => mapping(uint256 => AssetPriceSnapshot)) assetPriceSnapshots;
        // OfferBook 2-filter index — `assetPairActiveOfferIds
        // [lendingAsset][collateralAsset]` is the swap-pop array of
        // currently-active offer IDs for that exact asset pair, and
        // `assetPairActiveOfferIdsPos[lending][collateral][offerId]`
        // is the 1-based position lookup for O(1) removal. Maintained
        // by LibMetricsHooks at create / accept / cancel; consumed by
        // {MetricsFacet.getActiveOffersByAssetPair}. Replaces the
        // O(activeOfferCount) walk in `getActiveOffersByAsset` with
        // an O(asset-pair count) read at the cost of one extra SSTORE
        // per offer-lifecycle edge.
        mapping(address => mapping(address => uint256[])) assetPairActiveOfferIds;
        mapping(address => mapping(address => mapping(uint256 => uint256))) assetPairActiveOfferIdsPos;
        mapping(address => string) userCountry; // ISO code, e.g., "US"
        mapping(address => bool) kycVerified;
        mapping(bytes32 => mapping(bytes32 => bool)) allowedTrades; // hash(countryA) => hash(countryB) => true if A can trade with B
        mapping(uint256 => ClaimInfo) lenderClaims; // loanId => lender's claimable funds
        mapping(uint256 => ClaimInfo) borrowerClaims; // loanId => borrower's claimable funds
        mapping(address => KYCTier) kycTier; // user => KYC tier level
        mapping(uint256 => uint256) heldForLender; // loanId => extra amount held for lender from preclose operations
        mapping(uint256 => uint256) offsetOfferToLoanId; // newOfferId => originalLoanId for offset tracking
        mapping(uint256 => uint256) saleOfferToLoanId; // saleOfferId => loanId for lender sale completion
        mapping(uint256 => uint256) offerIdToLoanId; // offerId => loanId (set at loan initiation)
        mapping(uint256 => uint256) loanToOffsetOfferId; // loanId => offset offerId (borrower preclose Option 3)
        uint256 retiredCurrentVaultVersion; // #3204: retired; versions live in VaultBeacon
        uint256 retiredMandatoryVaultVersion; // #3204: retired with the below-mandatory rules (#3178)
        mapping(address => uint256) retiredVaultVersion; // #3204: retired; a vault's version is VaultBeacon.resolvedVersionOf
        uint256 kycTier0ThresholdNumeraire; // Tier0 max (default 1_000 * 1e18)
        uint256 kycTier1ThresholdNumeraire; // Tier1 max (default 10_000 * 1e18)
        mapping(address => bool) keeperAccessEnabled; // User-level master switch — quick "pause all keepers for me" (default: false)
        // Snapshot of liquid-collateral liquidations that fell back to the
        // claim-time settlement path (README §7). Written at fallback entry
        // (`FallbackCustodyFacet.enterFallback`, for RiskFacet /
        // DefaultedFacet); consumed by ClaimFacet on the first lender/borrower
        // claim. The custody it describes is counted by `fallbackVaultCustody`
        // (appended at the Storage tail, #1566 slice 2).
        mapping(uint256 => FallbackSnapshot) fallbackSnapshot;
        // Phase 6: per-user whitelist of approved keepers + their per-action
        // authorization bitmask. The uint16 bitmask uses the KEEPER_ACTION_*
        // constants below (#1221 widened it from uint8 — a value written as
        // uint8 reads back identically since mapping values are one-per-slot,
        // right-aligned). A zero value means the keeper is not approved (equivalent to
        // not-on-the-list); a non-zero value authorizes the keeper for the set
        // bits' actions. Capped at MAX_APPROVED_KEEPERS per user. Per-side
        // authority is automatic: a lender-entitled action for a loan checks
        // the lender-NFT holder's bitmask, a borrower-entitled action checks
        // the borrower-NFT holder's — the two bitmasks are independent.
        mapping(address => mapping(address => uint16)) approvedKeeperActions;
        mapping(address => address[]) approvedKeepersList;
        // Phase 6: per-loan and per-offer keeper enable flags. A keeper may
        // drive an action on a loan iff they are both enabled for the loan
        // (this mapping) AND the relevant NFT holder's bitmask above has the
        // action bit set. Offer-level flags are latched into loan-level at
        // `initiateLoan` via the creator's whitelist; post-acceptance each
        // NFT holder can edit the loan-level flag via
        // `ProfileFacet.setLoanKeeperEnabled`.
        mapping(uint256 => mapping(address => bool)) loanKeeperEnabled;
        mapping(uint256 => mapping(address => bool)) offerKeeperEnabled;
        // RETIRED by #2419 — no longer written or read. The treasury fee
        // ledger lives in `feeLedger` / `feeLedgerTotal` (appended at the
        // tail of this struct). Kept only because a Diamond's storage cannot
        // drop a field.
        FeeEvent[] feeEventsLog;
        // RETIRED by #2419 with `feeEventsLog`; see `feeLedgerTotal`.
        uint256 cumulativeFeesNumeraire;
        // README §16 Phase 1 KYC pass-through flag. When FALSE (the default
        // at Phase 1 launch), every `meetsKYCRequirement` / `isKYCVerified`
        // check returns true so KYC logic does not block any user flow. The
        // tier / threshold / admin plumbing is preserved so governance may
        // flip this to true in a later phase to activate real enforcement
        // without a further diamond cut.
        bool kycEnforcementEnabled;
        // Phase 1 tokenomics (docs/TokenomicsTechSpec.md): address of the
        // VPFIToken UUPS proxy that serves as the canonical on-chain handle
        // for the protocol's ERC20. Written by VPFITokenFacet.setVPFIToken
        // (ADMIN_ROLE) after the token proxy is deployed; read by facets
        // that surface token state or (later) interact with minter/burn
        // paths. Zero value means the token has not been registered yet.
        //
        // On the canonical chain (Base mainnet / Base Sepolia testnet) this
        // points at the VPFIToken ERC20Capped proxy. On every non-canonical
        // chain (Eth/Polygon/Arbitrum/Optimism mainnet + Sepolia testnet) it
        // points at the VPFIMirror OFT proxy — same name/symbol/decimals,
        // no cap, no independent mint surface (supply flows in/out via the
        // Chainlink CCIP CCT pool, not via diamond-initiated mints).
        address vpfiToken;
        // True on the chain that hosts the canonical VPFIToken + CCT pool
        // (Base mainnet / Base Sepolia). On every other chain this stays
        // FALSE, which is what TreasuryFacet.mintVPFI checks to reject mint
        // calls on mirror chains — only the canonical chain can mint new
        // VPFI into circulation, mirrors receive VPFI exclusively via the
        // CCIP CCT pool. Defaults to false at diamond init; flipped to
        // true by VPFITokenFacet.setCanonicalVPFIChain(true) exactly once
        // during the canonical deploy.
        bool isCanonicalVpfiChain;
        // ── Borrower VPFI Discount (Phase 1) ────────────────────────────
        // VPFI price anchor for the consumptive fee-discount utility, stored
        // as wei-per-VPFI so the 0.001 ETH reference is `1e15`. Set via
        // VPFIDiscountFacet.setVPFIDiscountRate (ADMIN_ROLE). Zero means the
        // admin has not configured the rate yet and the discount path is
        // disabled (quoting returns canQuote=false). #687-A removed the issuer
        // fixed-rate ETH → VPFI sale that previously shared this anchor.
        uint256 vpfiDiscountWeiPerVpfi;
        // Chain-local ERC-20 address whose Chainlink USD feed is used to
        // convert the discounted fee from USD into ETH during the
        // discount-eligibility calculation. In practice this is the
        // canonical WETH on the active network. Zero means the ETH oracle
        // is not configured and the discount path falls back silently to
        // the normal lender-paid fee.
        address vpfiDiscountEthPriceAsset;
        // Platform-level opt-in to use vaulted VPFI for protocol fee
        // discounts. One common consent governs both the borrower Loan
        // Initiation Fee discount and the lender Yield Fee discount. Per
        // spec (docs/TokenomicsTechSpec.md §6 and §9, README §"Treasury and
        // Revenue Sharing"): offer-level or loan-level toggles are not
        // required once this flag is true. When false, all fee flows revert
        // to the default non-discounted path; when true, the discount is
        // applied automatically whenever the vault holds enough VPFI and
        // the asset leg is eligible (liquidity + oracle availability).
        mapping(address => bool) vpfiDiscountConsent;
        // #687-B: the VPFI 5% staking-yield accrual storage was removed with
        // the staking yield itself (the balance-based fee-discount tiers +
        // interaction rewards are unaffected — they read the vault balance /
        // discount accumulator, never the staking accrual).
        // ─── VPFI Lender Yield-Fee Time-Weighted Discount (§5.2a) ──────
        // Per-user accumulator backing the lender-side time-weighted
        // yield-fee discount. Each loan stores `lenderDiscountAccAtInit`
        // (on Loan struct) at offer acceptance; at yield-fee settlement,
        // the time-weighted average BPS over the loan window =
        //   (cumulativeDiscountBpsSeconds_now - loan.lenderDiscountAccAtInit)
        //   / (now - loan.startTime)
        // — and that average replaces the previous live tier-at-repay
        // lookup. See docs/GovernanceConfigDesign.md §5.2a for the full
        // rationale and the anti-gaming design sketch.
        // === DEPRECATED in T-087 Sub 1.A ===
        // The Phase-5 simple-TWA accumulator. The slot is retained
        // in place to preserve the storage layout contract loupe
        // tools depend on; new T-087 ring-buffer state is appended
        // at the end of this struct (see `dayBalances` et al). DO
        // NOT reinterpret this slot — leave it dead. Sub 1.B
        // rewires every call site off this mapping; Sub 1 ships
        // with the slot abandoned, not removed.
        mapping(address => UserVpfiDiscountState) userVpfiDiscountState_DEPRECATED;
        // ─── VPFI Platform Interaction Rewards (spec §4) ────────────────
        // Daily emission pool split 50/50 across lenders (by USD interest
        // earned that day) and borrowers (by USD interest paid that day on
        // CLEAN full-term in-grace repayment only — no defaults, no
        // liquidations, no post-grace settlements). Emission schedule
        // (§4) decays from 32% annual rate in months 0–6 down to 5% after
        // month 78, scaled against VPFI_INITIAL_MINT. Pull-only claims
        // via InteractionRewardsFacet.claimInteractionRewards().
        //
        // dayIndex = (block.timestamp - interactionLaunchTimestamp) / 1 days;
        // launch timestamp is seeded at diamond init by admin; zero means
        // emissions have not yet begun and both totals are no-ops.
        //
        // Settlement hooks (RepayFacet on clean full repay, and any
        // future preclose path on a strict clean-repay outcome) record
        // the USD-valued (Chainlink spot) interest booked on day `d`:
        //   totalLenderInterestNumeraire18[d] += interestUsd
        //   userLenderInterestNumeraire18[d][lender] += interestUsd
        //   (and borrower mirror iff clean)
        // Claims walk finalized days < today, cap at MAX_INTERACTION_CLAIM_DAYS
        // per tx, and advance interactionLastClaimedDay.
        uint256 interactionLaunchTimestamp;
        uint256 interactionPoolPaidOut;
        mapping(uint256 => uint256) totalLenderInterestNumeraire18;
        mapping(uint256 => uint256) totalBorrowerInterestNumeraire18;
        mapping(uint256 => mapping(address => uint256)) userLenderInterestNumeraire18;
        mapping(uint256 => mapping(address => uint256)) userBorrowerInterestNumeraire18;
        mapping(address => uint256) interactionLastClaimedDay;
        /// @dev Admin-configurable "whole VPFI per 1 ETH of eligible
        ///      interest" per-user daily cap used in
        ///      {LibInteractionRewards} claim + preview. Zero = use the
        ///      {INTERACTION_CAP_DEFAULT_VPFI_PER_ETH} default (500 →
        ///      0.5 VPFI per 0.001 ETH, matching docs/TokenomicsTechSpec.md
        ///      §4). Applied independently per side per day.
        uint256 interactionCapVpfiPerEth;
        // ─── Cross-Chain Reward Accounting (spec §4a) ────────────────────
        // The §4 reward formula's denominator `totalDailyInterestUSD` is
        // PROTOCOL-WIDE, not per-chain — but each independent Diamond
        // only sees local interest. This block wires the reporter /
        // aggregator / consumer sides across the mesh:
        //   - every Diamond (Base + mirrors) runs a reporter that ships
        //     its day-`D` local (lender, borrower) USD totals to Base
        //   - Base runs an aggregator that sums per-chain reports into
        //     `dailyGlobalLenderInterestNumeraire18[D]` and
        //     `dailyGlobalBorrowerInterestNumeraire18[D]` once all expected
        //     mirrors have reported OR `rewardGraceSeconds` has elapsed
        //   - Base then broadcasts the finalized global pair back to
        //     every mirror, where {LibInteractionRewards.claimForUserWindow}
        //     prefers `knownGlobal*InterestNumeraire18[D]` over the local total
        //     as the formula denominator
        //
        // Trust model: CCIP messages flow through the dedicated
        // VaipakamRewardMessenger contract addressed by `rewardMessenger`
        // (storage slot name retained for layout stability; see the
        // legacy-name comment below). Only that address may invoke
        // the trusted ingress handlers
        // (RewardAggregatorFacet.onChainReportReceived on Base,
        // RewardReporterFacet.onRewardBroadcastV3Received on mirrors).

        /// @dev True exactly on the canonical reward chain (Base mainnet
        ///      chainId 8453 / Base Sepolia 84532). Gates the aggregator
        ///      ingress + finalize + broadcast trigger. Admin-settable so
        ///      the flag is parity-independent of the Diamond deployment.
        bool isCanonicalRewardChain;
        /// @dev DEPRECATED (T-068 LayerZero→CCIP). The reward flow no
        ///      longer stores a per-chain endpoint id — `block.chainid`
        ///      is the chain identity. Slot retained for storage-layout
        ///      stability; never read or written.
        uint32 localEidLegacyDoNotUse;
        /// @dev EVM chain id of the canonical (Base) reward chain.
        ///      Mirrors send chain reports here, and
        ///      {MirrorTierReceiverFacet} rejects any inbound push whose
        ///      source chain is not this value.
        ///
        ///      Set to Base's chain id on EVERY chain, canonical
        ///      included — `deploy-mainnet.sh` exports `BASE_CHAIN_ID`
        ///      unconditionally and `ConfigureRewardReporter` writes it,
        ///      so a configuration audit should expect 8453 (84532 on
        ///      testnet) here even on Base. It used to say "zero on Base
        ///      itself", which made a correct deployment read as drift
        ///      (#1641). The canonical MARKER is `isCanonicalRewardChain`,
        ///      set explicitly — but this field is not inert:
        ///      {isMirrorRewardChain} is
        ///      `!isCanonicalRewardChain && baseChainId != 0`, so a
        ///      non-canonical deployment that leaves this at zero is not
        ///      classified as a mirror and gets canonical / single-chain
        ///      semantics instead (Codex #1653 r2 P2).
        uint32 baseChainId;
        /// @dev Authorized cross-chain messenger address on this chain
        ///      (`VaipakamRewardMessenger`, CCIP-backed post-T-068). Only
        ///      this address may call the trusted ingress handlers
        ///      (aggregator receive on Base, broadcast receive on mirrors).
        ///      Pre-T-068 the same slot held a LayerZero OApp address and
        ///      was named `rewardOApp`; the field was renamed to
        ///      `rewardMessenger` once the LayerZero rip-out completed.
        ///      Solidity storage layout is determined by field order and
        ///      type, not name — so the rename is layout-preserving (same
        ///      offset, same 32-byte slot). The selector / error name
        ///      changes (`setRewardMessenger`, `NotAuthorizedRewardMessenger`,
        ///      `RewardMessengerNotSet`) are the real ABI breaks; consumers
        ///      regenerate ABIs in the same PR.
        address rewardMessenger;
        /// @dev Seconds past the first chain report for day `D` after
        ///      which `finalizeDay(D)` may be called even if not every
        ///      expected mirror has reported. Defaults to 4 hours when
        ///      unset. Admin-configurable.
        uint64 rewardGraceSeconds;
        /// @dev Base-only: list of EVM chain ids expected to report each
        ///      day (every mirror chain in the mesh, PLUS the Base chain's
        ///      own `block.chainid` because Base is also a source of
        ///      interest). Admin-maintained.
        uint32[] expectedSourceChainIds;
        // ── Reporter side (every chain) ────────────────────────────────
        /// @dev Per-chain per-day "already reported" guard. Set when the
        ///      local Diamond successfully ships its day-`D` report (on
        ///      Base: writes directly to aggregator storage; on mirrors:
        ///      queues the cross-chain messenger send).
        mapping(uint256 => uint64) chainReportSentAt;
        // ── Aggregator side (Base only) ────────────────────────────────
        /// @dev Base-only: lender-side local Numeraire18 interest reported by
        ///      chain id for day `D`.
        mapping(uint256 => mapping(uint32 => uint256)) chainDailyLenderInterestNumeraire18;
        /// @dev Base-only: borrower-side local Numeraire18 interest reported by
        ///      chain id for day `D`.
        mapping(uint256 => mapping(uint32 => uint256)) chainDailyBorrowerInterestNumeraire18;
        /// @dev Base-only: `(dayId, chainId)` idempotency guard — rejects
        ///      duplicate reports for the same `(day, chain)` pair.
        mapping(uint256 => mapping(uint32 => bool)) chainDailyReported;
        /// @dev Base-only: number of expected chains that have reported
        ///      for day `D` so far. Used to decide full-coverage fast
        ///      finalization.
        mapping(uint256 => uint32) chainDailyReportCount;
        /// @dev Base-only: `block.timestamp` of the FIRST report for
        ///      day `D`. Drives the grace-window fallback when not all
        ///      mirrors have reported.
        mapping(uint256 => uint64) dailyFirstReportAt;
        /// @dev Base-only: finalized flag for day `D`. Set by
        ///      {RewardAggregatorFacet.finalizeDay}; late reports after
        ///      finalization are rejected (idempotency preserves claim
        ///      determinism).
        mapping(uint256 => bool) dailyGlobalFinalized;
        /// @dev Base-only: finalized global lender Numeraire18 interest for
        ///      day `D` (sum across reported chains).
        mapping(uint256 => uint256) dailyGlobalLenderInterestNumeraire18;
        /// @dev Base-only: finalized global borrower Numeraire18 interest for
        ///      day `D` (sum across reported chains).
        mapping(uint256 => uint256) dailyGlobalBorrowerInterestNumeraire18;
        // ── Consumer side (every chain) ────────────────────────────────
        /// @dev Finalized global lender denominator known on this chain
        ///      for day `D`. On Base it is set directly by
        ///      {RewardAggregatorFacet.finalizeDay}; on mirrors it is
        ///      set by {RewardReporterFacet.onRewardBroadcastV3Received}.
        ///      Zero means "not yet known locally" — claims for `D`
        ///      revert until the broadcast lands.
        mapping(uint256 => uint256) knownGlobalLenderInterestNumeraire18;
        /// @dev Mirror of {knownGlobalLenderInterestNumeraire18} for the
        ///      borrower side.
        mapping(uint256 => uint256) knownGlobalBorrowerInterestNumeraire18;
        /// @dev Per-day `knownGlobal*` set-flag. Cheaper than comparing
        ///      both sides to zero; distinguishes "day `D` finalized
        ///      with zero global interest" from "day `D` not yet
        ///      broadcast here".
        mapping(uint256 => bool) knownGlobalSet;
        address retiredSequencerUptimeFeed; // #3272: retired; the price guard holds it
        // ─── Per-Asset Pause (governance-controlled reserve pause) ──────
        // Governance can pause a specific asset without flipping the
        // protocol-wide pause. Creation paths (createOffer, acceptOffer,
        // refinance, preclose-offset) consult this map via
        // {LibFacet.requireAssetNotPaused}, and the steps that let backing
        // leave an open loan or open a new term on it via
        // {LibFacet.requireLoanAssetsNotPaused} (#3887); a top-up or a
        // pay-down does not consult it; exit paths (repay,
        // liquidate, triggerDefault, claim, withdraw, stake) always
        // remain callable so users can close out existing exposure on
        // an asset that is being wound down. Toggled via
        // {AdminFacet.pauseAsset} / {AdminFacet.unpauseAsset}.
        /// @dev `assetPaused[asset] == true` ⇒ new exposure through this
        ///      asset is blocked. Defaults to false for every asset.
        mapping(address => bool) assetPaused;
        // ─── Per-user reverse indexes for on-chain enumeration ──────────
        // bot / indexer / frontend friendly: lets callers page through
        // every loan and offer a user has touched without scanning event
        // logs. Append-only: entries are never removed even after a loan
        // settles or an offer is cancelled, so historical reads stay
        // stable and the arrays can be treated as monotonic logs.
        // Filtering by current `LoanStatus` / `offerCancelled` is done at
        // read time in the paginated views.
        /// @dev Loans where the user is lender OR borrower. Pushed once
        ///      per side at {LoanFacet.initiateLoan}. Sequential IDs.
        mapping(address => uint256[]) userLoanIds;
        /// @dev Offers created by the user. Pushed once at
        ///      {OfferFacet.createOffer}. Sequential IDs.
        mapping(address => uint256[]) userOfferIds;
        /// @dev Explicit cancel flag. The `Offer.accepted` field is
        ///      reused by matching, so a distinct `offerCancelled` map
        ///      is required to represent the pre-accept cancelled state
        ///      without changing the `Offer` struct layout (append-only
        ///      rule). Reads: both `accepted` and `offerCancelled` are
        ///      terminal — either flag means the offer is no longer
        ///      matchable.
        mapping(uint256 => bool) offerCancelled;
        // ─── MetricsFacet O(1) analytics layer ──────────────────────────
        // Counters and active-set indices maintained by LibMetricsHooks
        // at every loan/offer lifecycle edge. Eliminates the MAX_ITER
        // silent-truncation pattern in MetricsFacet: aggregators become
        // O(1) reads and list views iterate active-set lists in
        // O(results) instead of scanning 1..nextId.
        //
        // Invariants (must hold across every tx boundary):
        //   • activeLoansCount == #{loanId : status ∈ {Active, FallbackPending}}
        //   • activeLoansCount == activeLoanIdsList.length
        //   • activeOffersCount == #{offerId : !accepted && !cancelled}
        //   • activeOffersCount == activeOfferIdsList.length
        //   • activeLoanIdsListPos[id] ∈ {0, 1..activeLoanIdsList.length};
        //     0 ⇔ id not in list; k ⇔ list[k-1] == id (1-based).
        //   • same for activeOfferIdsListPos.
        //   • userSeen[u] == true ⇒ u contributed to uniqueUserCount exactly
        //     once (idempotent _markUserSeen).
        //   • nftsInVaultByCollection[c] == #{active loan legs valued in c
        //     where the leg asset type is not ERC20}.
        //   • loanIdByPositionTokenId[tokenId] points at the loan id whose
        //     lender- or borrower-position NFT has this tokenId; 0 if no
        //     active loan matches.
        //
        // Migration: these fields are append-only and safe to add on a
        // live diamond but will read zero until a one-time backfill walks
        // existing loans/offers and invokes the hooks retroactively.
        /// @dev Count of loans currently in {Active, FallbackPending}.
        uint256 activeLoansCount;
        /// @dev Monotone count of every loan ever initiated. Equals
        ///      nextLoanId on a diamond that has only ever created loans
        ///      via LoanFacet.initiateLoan.
        uint256 totalLoansEverCreated;
        /// @dev #3616 — RETIRED. Counted loans that entered {Defaulted,
        ///      Settled}, which counted a repaid and claimed loan as a
        ///      default. The slot keeps its place and is no longer written
        ///      or read; the default rate reads `loansEndedBadlyCount`.
        uint256 retiredTerminalBadOrSettledCount;
        /// @dev Σ interestRateBps across every loan ever initiated.
        ///      Divided by totalLoansEverCreated to yield averageApr.
        uint256 interestRateBpsSum;
        /// @dev T-032 — cumulative VPFI debited from user vaults via
        ///      `NotificationFeeFacet.markNotifBilled`. Since #1346 that VPFI lands in
        ///      DIAMOND CUSTODY and credits the recycle bucket, not the
        ///      treasury; this counter is the lifetime total either way.
        ///      Never decremented; the operator monitors this for
        ///      anomaly detection (a compromised NOTIF_BILLER_ROLE
        ///      could falsely bill, capped at the per-loan-side fee
        ///      but observable here as a spike).
        uint256 notificationFeesAccrued;
        /// @dev Count of offers currently not accepted and not cancelled.
        uint256 activeOffersCount;
        /// @dev Count of unique wallets that have ever created an offer
        ///      or participated in a loan as lender/borrower. Pure
        ///      lifetime counter — never decremented.
        uint256 uniqueUserCount;
        /// @dev Idempotency guard for `uniqueUserCount`.
        mapping(address => bool) userSeen;
        /// @dev Per-collection count of active loan legs whose asset type
        ///      is NFT (ERC721/ERC1155). An active loan with NFT principal
        ///      leg increments the principal collection; NFT collateral
        ///      leg increments the collateral collection. Both can
        ///      increment the same collection when the legs share it.
        mapping(address => uint256) nftsInVaultByCollection;
        /// @dev Reverse map from Vaipakam position NFT id → loan id.
        ///      Populated at loan initiation for both lender and borrower
        ///      position NFTs. Stays set after the loan settles so
        ///      historical lookups still resolve; readers that require
        ///      liveness must check `loan.status` themselves.
        mapping(uint256 => uint256) loanIdByPositionTokenId;
        /// @dev Reverse map from Vaipakam position NFT id → offer id.
        ///      Populated at offer creation in OfferFacet._writeOfferFields;
        ///      cleared when the offer transitions to a loan (accept) or
        ///      gets cancelled. Pairs with `loanIdByPositionTokenId` to
        ///      give MetricsFacet a complete tokenId → (offer | loan)
        ///      reverse lookup in O(1). Used by `getUserPositionOffers`
        ///      to enumerate the offers whose creator-NFT a given user
        ///      currently holds (catches secondary-market recipients
        ///      whose address is NOT in `userOfferIds[user]`).
        mapping(uint256 => uint256) offerIdByPositionTokenId;
        /// @dev Append-with-swap-pop list of active loan ids. Enables
        ///      O(results) iteration for MetricsFacet.getActiveLoansPaginated.
        uint256[] activeLoanIdsList;
        /// @dev 1-based position map for swap-and-pop removal.
        mapping(uint256 => uint256) activeLoanIdsListPos;
        /// @dev Active-offer analogue of `activeLoanIdsList`.
        uint256[] activeOfferIdsList;
        /// @dev 1-based position map for active-offer swap-and-pop.
        mapping(uint256 => uint256) activeOfferIdsListPos;
        address retiredEthNumeraireFeed; // #3272: retired; the price guard holds it
        address retiredEthChainlinkDenominator; // #3272: retired; the price guard holds it
        mapping(bytes32 => address) retiredStableFeedBySymbol; // #3272: retired; the price guard holds it
        bytes32[] retiredStableFeedSymbolsList; // #3272: retired; the price guard holds it
        mapping(bytes32 => uint256) retiredStableFeedSymbolPos; // #3272: retired; the price guard holds it
        mapping(address => FeedOverride) retiredFeedOverrides; // #3272: retired; the price guard holds it
        // ─── Address-level sanctions oracle (Phase 4.3) ─────────────────
        // Governance sets this slot to the chain's on-chain sanctions
        // oracle (any `ISanctionsList`) via {ProfileFacet.setSanctionsOracle}.
        // Mainnets are meant to use Vaipakam's own `SanctionsList` (OFAC SDN
        // addresses, optionally OR-composed with RedStone's oracle, #2443);
        // where its adder runs is still open, so no mainnet is configured
        // yet. Chainalysis retired its on-chain oracle (last updated
        // 2026-03-18) and it must not be configured; testnets use the
        // admin's `TestnetSanctionsOverlay`. When the
        // slot is non-zero, {OfferCreateFacet.createOffer} and
        // {OfferAcceptFacet.acceptOffer} both refuse calls from (or involving)
        // flagged addresses — the OFAC-aligned "no new business" posture.
        // Close-out actions (repay, default, liquidation) stay open so an
        // unflagged counterparty is never stranded, while a flagged wallet's
        // own claims and payouts are refused and its UNDELIVERED protocol
        // rewards are forfeited once the flag is confirmed — the full
        // Tier-1 / Tier-2 split is the policy block on
        // {LibVaipakam.isSanctionedAddress}. `address(0)` disables the
        // check entirely (fail-open); a retail deploy must not route real
        // value while it is zero.
        address sanctionsOracle;
        // ─── Legal: Terms of Service acceptance (Phase 4.1, #3734) ───────
        // The LATEST Terms version in force and its fingerprint (0 = none in
        // force, and nothing is checked). The minimum version, the pending
        // announcement and the per-version marks are the #3734 fields at the
        // tail. A pending announcement counts from its time without any call
        // and is folded into these fields by the next `LegalFacet` write.
        // `tosAcceptance` is each wallet's LATEST acceptance, kept for
        // readers; the gate reads the per-version record
        // `tosAcceptedVersion`. Read through `LibTerms`.
        uint32 currentTosVersion;
        bytes32 currentTosHash;
        mapping(address => TosAcceptance) tosAcceptance;
        // ─── Phase 2 Interaction Reward Accrual (spec §4 daily) ─────────
        // Replaces the Phase-1 "lump-sum-at-settlement" accounting with
        // per-day accrual. Each loan, on {LoanFacet.initiateLoan},
        // contributes `perDayNumeraire18` to the running open-per-day counter
        // via a START-day delta. At close, a matching NEGATIVE delta is
        // stamped on the close day (exclusive endDay). The delta cursor
        // is advanced lazily by the reporter path when shipping day `d`
        // AND by the claim path when walking reward entries.
        //
        // Claim math: per-entry reward =
        //   perDayNumeraire18 × (cumRPN18[endDay-1] − cumRPN18[startDay-1]) / 1e18
        // where cumRPN18[d] = Σ_{d' ≤ d} halfPool[d'] × 1e18 / globalTotal[d'].
        // Global denominator comes from the finalized cross-chain
        // broadcast (`knownGlobal*InterestNumeraire18[d]`); cumRPN cannot advance
        // past days whose broadcast hasn't landed.
        //
        // Forfeit routing (user directive):
        //   - defaulted / liquidated / post-grace cured borrower
        //     → entry.forfeited = true, reward goes to treasury
        //   - early-withdrawal-sale initiator (the old lender at transfer)
        //     → entry.forfeited = true, reward goes to treasury
        // A permissionless {sweepForfeitedByLoanId} lets anyone push
        // already-closed forfeited entries into the treasury accumulator
        // (covers abandoned wallets that never claim).

        /// @dev Sequential id → RewardEntry.
        mapping(uint256 => RewardEntry) rewardEntries;
        /// @dev Monotone-increasing id allocator; 0 is the "unset" sentinel.
        uint256 nextRewardEntryId;
        /// @dev Append-only list of entry ids per user (lender + borrower).
        mapping(address => uint256[]) userRewardEntryIds;
        /// @dev Per-loan borrower entry id (0 ⇒ unset). A loan has at most
        ///      one borrower entry.
        mapping(uint256 => uint256) loanBorrowerEntryId;
        /// @dev Per-loan CURRENTLY-OPEN lender entry id (0 ⇒ unset). On
        ///      early-withdrawal transfer, this pointer is advanced to the
        ///      new lender's freshly forged entry; the prior entry is
        ///      closed with forfeit=true.
        mapping(uint256 => uint256) loanActiveLenderEntryId;
        /// @dev Net change applied to {lenderOpenPerDayNumeraire18} at the START
        ///      of day `d`. registerLoan bumps [startDay] up, closeLoan
        ///      bumps [endDay] down. Stored as int256 for the net-zero
        ///      symmetry on same-day register + close.
        mapping(uint256 => int256) lenderPerDayDeltaNumeraire18;
        /// @dev Mirror of {lenderPerDayDeltaNumeraire18} for the borrower side.
        ///      Clean / forfeit status is recorded on the RewardEntry, NOT
        ///      by reversing deltas — defaulted borrowers remain in the
        ///      denominator to keep the daily pool budget stable.
        mapping(uint256 => int256) borrowerPerDayDeltaNumeraire18;
        /// @dev Running sum of `perDayNumeraire18` across lender-side loans open
        ///      at {lenderFrontierDay}. Advanced by {advanceLenderThrough}.
        uint256 lenderOpenPerDayNumeraire18;
        /// @dev Running sum of `perDayNumeraire18` across borrower-side loans
        ///      open at {borrowerFrontierDay}.
        uint256 borrowerOpenPerDayNumeraire18;
        /// @dev Last day for which {totalLenderInterestNumeraire18}[d] has been
        ///      snapshotted from the delta walk. Advance must be called
        ///      before the reporter ships day `d`.
        uint256 lenderFrontierDay;
        /// @dev Mirror of {lenderFrontierDay} for the borrower side.
        uint256 borrowerFrontierDay;
        /// @dev cumRPN18[d] = cumulative VPFI-wei reward per 1e18 Numeraire18
        ///      through END of day `d`, using the GLOBAL (cross-chain)
        ///      denominator. Populated lazily by {advanceCumLenderThrough};
        ///      halts at the first day without `knownGlobalSet[d]`.
        mapping(uint256 => uint256) cumLenderRpn18;
        /// @dev Mirror of {cumLenderRpn18} for the borrower side.
        mapping(uint256 => uint256) cumBorrowerRpn18;
        /// @dev Last day through which {cumLenderRpn18} is populated
        ///      (contiguous from day 0). Day 0 cum = 0 (spec §4 exclusion).
        uint256 cumLenderCursor;
        /// @dev Mirror of {cumLenderCursor} for the borrower side.
        uint256 cumBorrowerCursor;
        /// @dev Admin-configurable protocol parameters (fees, VPFI tier
        ///      table, risk knobs). Zero fields fall back to their
        ///      `LibVaipakam` constant defaults — see {ProtocolConfig}
        ///      and the `cfg*` helpers below. Written exclusively through
        ///      {ConfigFacet} under ADMIN_ROLE (routed through the 48h
        ///      Timelock post-handover).
        ProtocolConfig protocolCfg;
        /// @dev RETIRED (#1980): the peg-custody borrower LIF custody and
        ///      rebate rows. Nothing reads or writes it; the field keeps its
        ///      slot. See {RetiredBorrowerLifRebate}.
        mapping(uint256 => RetiredBorrowerLifRebate) retiredBorrowerLifRebate;
        // ─── Phase 7a: liquidation swap adapter failover chain ──────────
        /// @dev Priority-ordered list of {ISwapAdapter} contracts.
        ///      {LibSwap.swapWithFailover} iterates from index 0 and
        ///      commits on the first adapter that returns proceeds
        ///      at least equal to the oracle-derived `minOutputAmount`.
        ///      Governance (AdminFacet, ADMIN_ROLE) maintains the list
        ///      via `addSwapAdapter` / `removeSwapAdapter` /
        ///      `reorderSwapAdapters`. An empty list reverts
        ///      {LibSwap.NoSwapAdaptersConfigured} — any deployment
        ///      that routes liquidations must populate this array
        ///      before the first loan settles.
        address[] swapAdapters;
        // ─── Phase 7b: multi-venue oracle liquidity check ───────────────
        /// @dev PancakeSwap V3 factory address on this chain. PancakeV3
        ///      is a Uniswap V3 fork — same `IUniswapV3Factory.getPool`
        ///      lookup, same `slot0()` / `liquidity()` pool views — so
        ///      the depth probe in {OracleFacet} can target it via the
        ///      identical helper used for UniswapV3. Governance sets
        ///      per-chain; null collapses the OR-combine to whichever
        ///      other factories are configured. PancakeV3's fee-tier
        ///      set differs slightly from UniV3 (uses 2500 in place of
        ///      3000) so the on-chain probe iterates a superset that
        ///      covers every clone.
        address pancakeswapV3Factory;
        /// @dev SushiSwap V3 factory address on this chain. Also a
        ///      Uniswap V3 fork; same probe semantics as PancakeV3.
        ///      Together with `uniswapV3Factory` and
        ///      `pancakeswapV3Factory`, gives the liquidity check 1-of-3
        ///      OR-redundancy without any per-asset governance config.
        address sushiswapV3Factory;
        address retiredTellorOracle; // #3272: retired; the price guard holds it
        address retiredApi3ServerV1; // #3272: retired; the price guard holds it
        address retiredDiaOracleV2; // #3272: retired; the price guard holds it
        uint16 retiredSecondaryOracleMaxDeviationBps; // #3272: retired; the price guard holds it
        uint40 retiredSecondaryOracleMaxStaleness; // #3272: retired; the price guard holds it
        // ─── T-033 — Pyth as numeraire-redundancy oracle ───────────────
        //
        // Pyth was removed in Phase 7b.2 because a per-asset `priceId`
        // mapping conflicts with the no-per-asset-config policy. T-033
        // re-introduces it in a *numeraire-only* shape: one Pyth feed
        // per chain (ETH/USD or, on non-ETH-native chains, WETH/USD)
        // is consulted as a sanity gate alongside Chainlink's
        // ETH/USD reading. Per-asset redundancy stays the symbol-
        // derived Tellor / API3 / DIA secondary quorum — Pyth doesn't
        // replace it, just adds a single load-bearing-peg defense.

        address retiredPythOracle; // #3272: retired; the price guard holds it
        bytes32 retiredPythCrossCheckFeedId; // #3272: retired; the price guard holds it
        uint64 retiredPythMaxStalenessSeconds; // #3272: retired; the price guard holds it
        uint16 retiredPythCrossCheckMaxDeviationBps; // #3272: retired; the price guard holds it
        uint16 retiredPythConfidenceMaxBps; // #3272: retired; the price guard holds it
        // #3851: retired. The match's agreed figures now travel in the fill
        // value (`LibCarried.Fill`) across the self-calls and are never
        // stored. The slots keep their place and are no longer written or read.
        RetiredMatchOverride retiredMatchOverride;
        // ── T-044 — admin-configurable loan-default grace schedule ─────
        // Empty array (length == 0) means "use the compile-time default
        // schedule embedded in `gracePeriod()`" — zero-config-friendly.
        // Populated array overrides the defaults; entries must be sorted
        // ascending on `maxDurationDays`, with the final entry's
        // `maxDurationDays == 0` marking the catch-all bucket. Validated
        // by {ConfigFacet.setGraceBuckets} against
        // GRACE_BUCKETS_MAX_LEN / GRACE_BUCKET_DAYS_MIN/MAX /
        // GRACE_SECONDS_MIN/MAX before any write.
        GraceBucket[] graceBuckets;
        // ── Stuck-token recovery (T-054 PR-3) ──────────────────────
        // Per-user replay-protection nonce for the EIP-712 recovery
        // acknowledgment. Incremented on every successful
        // `VaultDepositoryFacet.adoptUntracked` call so a previously-signed payload
        // can't be re-submitted. See
        // `docs/DesignsAndPlans/VaultStuckRecoveryDesign.md` §5.
        mapping(address => uint256) recoveryNonce;
        // Per-user "this vault declared a sanctioned source via the
        // recovery flow" mapping. When set to a non-zero address, the
        // sanctions check delegates to that source's CURRENT oracle
        // status — so the ban auto-unlocks if the address is later
        // de-listed without any on-chain action by us. Zero ⇒ no
        // recovery-induced ban.
        mapping(address => address) vaultBannedSource;
        // ── RETIRED: the ERC-20-only tracked balance (T-051 / T-054) ──
        // Replaced by the tracked figure of the owner's vault record
        // (#3379 B3; `protocolTrackedVaultHolding` before it, itself retired),
        // which tracks every asset kind under the same key as the liens. The slot keeps its place under this retired
        // name (declared in storage-layout/renames.json) and nothing reads or
        // writes it. The history below describes the rule the new ledger
        // carries on.
        // ── Vault protocol-tracked balance counter (T-051 / T-054) ──
        // Per-(user, token) running counter of ERC-20 amount the
        // protocol has deposited into / withdrawn from the user's
        // vault proxy. Incremented by `VaultFactoryFacet.vaultDepositERC20`
        // (and the counter-only sibling `recordVaultDepositERC20`,
        // used after Permit2 pulls); decremented by
        // `vaultWithdrawERC20`. Every protocol-side ERC-20 deposit
        // is required to flow through one of those entry points so
        // the counter stays correct.
        //
        // Two consumers depend on this being accurate:
        //
        //   1. The Asset Viewer / external integrations that want to
        //      display only protocol-managed balances. They render
        //      `min(balanceOf(vault, token), protocolTrackedVaultBalance[user][token])`
        //      so unsolicited dust someone pushed in directly via
        //      `IERC20.transfer` is structurally hidden from the UI.
        //
        //   2. The future stuck-token recovery flow (T-054). Recovery
        //      is capped at `max(0, balanceOf - tracked)` — the
        //      arithmetic itself prevents the recovery path from
        //      ever pulling protocol-managed collateral / claims /
        //      staked VPFI no matter what other checks were
        //      bypassed. Load-bearing safety property.
        //
        // The VPFI tier record (#1820) reads this counter, never the raw
        // `balanceOf`, so unsolicited VPFI dust does NOT inflate the tier.
        //
        // Underflow on withdraw means a withdrawal fired without a
        // matching deposit — that's an accounting bug somewhere upstream
        // and we want it to revert loudly rather than silently rolling
        // negative.
        mapping(address => mapping(address => uint256)) retiredProtocolTrackedVaultBalance;
        // ── Depth-tiered LTV (Piece B) — Predominantly Available Assets ─
        // Per-chain list of the "predominantly available" quote tokens
        // the liquidity check probes an asset's pools against — the
        // on-chain ERC-20 incarnations of the chain's deep stablecoin /
        // ETH liquidity (e.g. `[WETH, USDC, USDT, DAI]` by their
        // addresses on this chain). Distinct from PAD (the *unit of
        // account* the size thresholds are denominated in — USD/EUR/…,
        // typically not an ERC-20): PAA is *what pools we look at*, PAD
        // is *what we measure depth in*. Maintained by `ADMIN_ROLE`
        // (later governance) via `ConfigFacet.set/add/removePaaAsset`;
        // empty ⇒ {effectivePaaAssets} falls back to `[WETH]` (the guard's),
        // so an un-configured deploy behaves exactly like today's
        // WETH-only probe in `OracleFacet._v3DepthLiquid`. Keep it short
        // (2-4 entries) — every entry adds a `getPool` probe × the
        // ≤0.3% fee tiers to the liquidity check's hot path. Order is
        // irrelevant (the check takes the best route over all of them).
        // Pure-address config — no per-asset *tiering* allowlist; the
        // only per-asset *remove* lever stays `AdminFacet.pauseAsset` /
        // the blacklist.
        address[] paaAssets;
        // ── RETIRED (#4083) — the keeper's liquidity-confidence tier ────
        // Once set by the keeper and read as a ceiling on every asset's
        // tier. Replaced by the confidence tier earned on the chain
        // (`confidenceTier`, `ConfidenceTierFacet`); nothing reads or
        // writes this slot. Kept for the layout; never reuse it.
        mapping(address => uint8) keeperTier;
        // ── RETIRED (#3354) — Uni-V2-fork factory addresses ─────────────
        // Once an extra leg of the liquidity route search. A V2 pair keeps
        // no time-weighted record of its reserves, so its depth could only
        // be read as it stood in the current block, which a caller can top
        // up and withdraw around one transaction; the route search no
        // longer reads these and nothing writes them. The three slots stay
        // only to keep the layout append-only. Never reuse them.
        address uniswapV2Factory;
        address sushiswapV2Factory;
        address pancakeswapV2Factory;
        // ── Phase 3 of AutonomousLtvAndOracleFallback.md — peer-protocol addresses ──
        // Per-chain peer-lending-protocol addresses that the autonomous
        // tier-LTV cache reads (Phase 4 builds the refresh function on
        // top of these). All read-only — Vaipakam never writes to peer
        // contracts; the addresses just say "where to read LTV data
        // from for each protocol on this chain".
        //
        // Zero ⇒ skip that peer in the aggregation (peer not deployed
        // on this chain). A fresh deploy has all three unset; the
        // refresh function then falls back to library defaults.
        //
        // Governance setter: `OracleAdminFacet.setPeerProtocolAddresses`
        // under `ORACLE_ADMIN_ROLE`. Addresses verified against each
        // peer's official docs at the deploy step + audit.
        //
        // `aaveV3PoolDataProvider` — Aave V3's public data-provider
        // contract. Calls `getReserveConfigurationData(asset)` to read
        // an asset's LTV + liquidation threshold in BPS.
        //
        // `compoundV3Comet` — A single Compound V3 Comet (one base
        // asset per Comet — typically the chain's largest by liquidity;
        // operator picks at deploy). Multi-Comet aggregation is a
        // documented Phase-3-follow-up; for v1, the single Comet is
        // enough to add Compound to the consensus.
        //
        // `morphoBlue` — Morpho-Blue contract for per-market parameter
        // reads. Documented as Phase-3-follow-up; v1 reads only Aave
        // + Compound, so this slot can sit at zero until the
        // market-id enumeration story is built (deferred to Phase 3.5).
        address aaveV3PoolDataProvider;
        address compoundV3Comet;
        address morphoBlue;
        // ── Phase 4 of AutonomousLtvAndOracleFallback.md — tier-LTV cache ──
        // Per-tier cached LTV in BPS + last-refreshed timestamp.
        // Refreshed permissionlessly via `OracleFacet.refreshTierLtvCache()`
        // by anyone; the on-chain aggregation reads Aave V3 + Compound
        // V3 via `LibPeerLTV`, computes per-tier median across a
        // reference asset list, applies the per-tier haircut and writes
        // here, unclipped: the tier's governance ceiling applies at the
        // read (`effectiveTierMaxInitLtvBps`, #3547). Loan init reads it
        // when computing the per-asset init-LTV cap.
        //
        // Cache TTLs: 7d soft (informational stale event), 14d hard
        // (fall back to the tier default). Anyone may refresh at any
        // time — no permission, no rate-limit (per-refresh gas cost
        // is the natural rate-limit).
        mapping(uint8 => TierLtvCacheEntry) tierLtvCache;
        // Per-tier reference asset list — the assets that get queried
        // across each peer protocol during a refresh. Constitution-level:
        // set at deploy via `OracleAdminFacet.setTierReferenceAssets`,
        // changes require an owner-level governance call. Asset
        // selection is per-chain (e.g. Tier-3 on Base = WBTC, USDC,
        // USDT, cbETH, cbBTC; Tier-3 on Arb = WBTC, USDC, USDT, WETH,
        // LINK).
        //
        // Empty array for a tier ⇒ refreshes for that tier emit
        // `TierLtvCacheRefreshRejected(_, _, "no-reference-assets")`
        // and leave the cache value untouched.
        mapping(uint8 => address[]) tierReferenceAssets;
        // Phase 7 of AutonomousLtvAndOracleFallback.md — per-tier
        // governance ceiling and haircut (#3547 retired the floor),
        // configurable via `ConfigFacet.setTierLtvParams` (ADMIN_ROLE,
        // atomic for all three tiers, ceilings non-decreasing by tier).
        // Zero entries fall through to the library constants
        // (`TIER1/2/3_LTV_CEIL_BPS` / `_HAIRCUT_BPS`).
        // A fresh deploy never touches this mapping ⇒ library defaults
        // apply everywhere until governance overrides.
        mapping(uint8 => TierLtvParams) tierLtvParams;
        // ─── EC-003 Phase 2 — asset-pair index of matchable loans ──────
        //
        // Mirrors the offer-side `assetPairActiveOfferIds` /
        // `assetPairActiveOfferIdsPos` pattern: a per-(principalAsset,
        // collateralAsset) array of loan IDs in the matchable set,
        // with a 1-based position map for O(1) swap-and-pop removal.
        //
        // Invariant: an entry exists iff the loan's status is in the
        // matchable set `{Active, FallbackPending}`. Loans push on
        // `initiateLoan`; terminal transitions (Active/FallbackPending
        // → Repaid/Defaulted/Settled/InternalMatched) remove via
        // swap-and-pop. Active ↔ FallbackPending edges keep the loan
        // in the index — both are matchable.
        //
        // Lookup for "does loan L have an opposing counterparty?" is
        // a read of `assetPairActiveLoanIds[L.collateralAsset][L.principalAsset]`
        // — the OPPOSING-direction key. The list size is the loose
        // upper bound on the on-chain auto-dispatch scan cost; the
        // per-iteration cost is the candidate's oracle-priceable
        // check. Total complexity: O(K) where K = candidates in
        // that exact asset pair — not O(N) over `activeLoanIdsList`.
        //
        // Foundation for the Phase 3 auto-dispatch in
        // `triggerLiquidation` / `triggerDefault` /
        // `claimAsLenderWithRetry`.
        mapping(address => mapping(address => uint256[])) assetPairActiveLoanIds;
        mapping(address => mapping(address => mapping(uint256 => uint256))) assetPairActiveLoanIdsPos;
        // ── Treasury conversion (T-600) — config + runtime state ───────
        // The fully governance-configurable target allocation for
        // `convertTreasuryAsset`: an ordered list of `(asset, bps)`
        // entries whose BPS sum to exactly 10000. Set atomically via
        // `ConfigFacet.setTreasuryConvertTargets` (ADMIN_ROLE → Timelock
        // → governance) — that one setter expresses add / remove /
        // reweight, and validates the sum-to-10000 invariant on every
        // write. Empty ⇒ `convertTreasuryAsset` reverts until governance
        // configures it (asset addresses are per-chain — there is no
        // sensible compile-time default). The FINAL entry absorbs
        // integer-division rounding.
        TreasuryConvertTarget[] treasuryConvertTargets;
        // Unix timestamp of the last successful
        // `TreasuryFacet.convertTreasuryAsset`. Drives the
        // time-based leg of the eligibility gate. 0 ⇒ never converted.
        uint64 treasuryLastConversionAt;
        // ── Founder / contributor salary streams (T-600 PayrollFacet) ──
        // Per-stream payroll state. `payrollStreamCount` is the monotone
        // next-id source — stream ids are 1-based, so id 0 is an
        // unambiguous "no stream" sentinel. A stream is funded ONLY by
        // an explicit `fundPayrollStream` governance top-up — never by a
        // fee accrual or a treasury conversion. That separation is the
        // structural guarantee that the founder salary is compensation
        // for services, not a securities-style revenue share.
        mapping(uint256 => PayrollStream) payrollStreams;
        uint256 payrollStreamCount;
        // ── T-086 step 5 — `collateralListingExecutor` singleton address ──
        // Append-only field. The Seaport prepay-listing flow routes
        // ERC-1271 sign-time + zone-callback fill-time verification
        // through a dedicated singleton (see
        // `contracts/src/seaport/CollateralListingExecutor.sol`). The
        // diamond stores the executor's address here so the
        // step-5 `PrepayListingFacet.executorFinalizePrepaySale`
        // callback can assert `msg.sender == storedExecutor` before
        // touching loan state (privileged-caller gate).
        //
        // Set post-deploy via `PrepayListingFacet.setCollateralListingExecutor`
        // (ADMIN_ROLE-gated → governance timelock + multisig
        // post-handover, per the CLAUDE.md Cross-Chain Security
        // Policy pattern). Default `address(0)` while unset; the
        // callback method's gate refuses every call until governance
        // wires the executor.
        address collateralListingExecutor;
        // ── T-086 step 6 — borrower-facing prepay-listing state ─────────
        // `prepayListingOrderHash[loanId]` is the Seaport orderHash the
        // borrower currently has live on the conduit for `loanId`, or
        // `bytes32(0)` if no listing is active. Three reasons for the
        // mapping (vs. inferring "is there a listing?" from the lock
        // alone):
        //   1. {NFTPrepayListingFacet.cancelPrepayListing} and the
        //      permissionless {cancelExpiredPrepayListing} need to
        //      call `executor.clearOrder(orderHash)` without forcing
        //      the caller (especially the permissionless cancel path)
        //      to know the off-chain orderHash. Indexers / frontends
        //      can cancel by loanId alone.
        //   2. {updatePrepayListing} must clear the OLD orderHash on
        //      the executor before recording the new one — a previous
        //      orderHash left in `orderContext` would still be
        //      fillable until grace expiry. We need the old hash to
        //      pass to `clearOrder`.
        //   3. The `LibPositionNFT.openRoute(LockReason.PrepayCollateralListing)`
        //      lock is the consent + safety primitive; this mapping
        //      is the orderHash bookkeeping. Keeping them in separate
        //      storage slots avoids overloading the lock semantics.
        // Default `bytes32(0)`; the listing facet treats zero as "no
        // active listing" and the lock state is the canonical
        // post/cancel signal.
        mapping(uint256 => bytes32) prepayListingOrderHash;
        // T-086 step 6 round 2 — recording-executor pin per listing
        // (Codex P2 catch on PR #300 round 2). Records the
        // executor address that was active in
        // `s.collateralListingExecutor` at post/update time, so a
        // cancel can call `clearOrder` on THAT executor's
        // `orderContext` mapping rather than whichever executor is
        // currently configured. Governance rotation A → B while a
        // listing is live would otherwise leave A's orderContext
        // populated forever — and if A is later restored, the
        // supposedly-canceled order resurrects. Default `address(0)`
        // ≡ "no active listing"; set atomically with
        // `prepayListingOrderHash` in post / update; cleared
        // atomically with it in cancel / finalize.
        mapping(uint256 => address) prepayListingExecutor;
        // `cfgPrepayListingBufferBps` — the safety margin the listing
        // facet adds on top of the live floor when validating
        // `askPrice` at {NFTPrepayListingFacet.postPrepayListing} /
        // `updatePrepayListing` time. The live floor at the moment of
        // signing is a lower-bound; by the time a Seaport buyer fills
        // the order, accrued interest has grown the floor slightly.
        // Without a buffer, the executor's {validateOrder} zone
        // callback would reject the fill (lender / treasury legs
        // short-paid) and the borrower would have to re-list. The
        // buffer is the fillability headroom — design doc §10.2
        // settles on 200 bps (2%) as the default, which gives the
        // listing several hours of fill window at realistic APRs.
        // Governance-configurable via `ConfigFacet.setPrepayListingBufferBps`
        // (ADMIN_ROLE, range-bounded to ≤ 1000 bps so a misset doesn't
        // accidentally lock out every borrower from listing). Default
        // `0` while unset — the facet treats unset as "buffer
        // discipline not yet configured" and refuses listings until
        // governance has explicitly set it (one-time post-deploy
        // step). Stored as `uint256` for slot-packing simplicity even
        // though only the low 16 bits are used.
        uint256 cfgPrepayListingBufferBps;
        // `cfgPrepayListingEnabled` — master kill-switch for the
        // prepay-listing path. Default `false` until governance flips
        // it on once the FULL flow is wired end-to-end (the vault's
        // narrow `setCollateralOperatorApproval` entry from design-
        // doc step 7, the vault's ERC-1271 delegate, and the
        // default-flow lock-bypass from step 10 — without those,
        // postings can succeed at the diamond-side surface but the
        // Seaport fill path can't actually pull the NFT through the
        // conduit, stranding borrowers in lock-up). The
        // {NFTPrepayListingFacet.postPrepayListing} /
        // `updatePrepayListing` paths refuse to record a new listing
        // while this is `false`; cancel paths stay open regardless
        // (the cleanup path must always work, otherwise a flag-flip
        // window would strand whatever listings did get posted).
        bool cfgPrepayListingEnabled;

        // ─── T-086 Round-7 (Issue #355) — grace-period auto-list ───
        //
        // The auto-list-at-floor path is a permissionless keeper-driven
        // primitive that fires while a loan is in its grace window and
        // either reposts a fresh fixed-price-at-floor listing (Case A —
        // no live listing) or rotates an aspirationally-priced /
        // stale-leg / late-decaying listing down to the protocol floor
        // (Case B). See design doc §18.

        // `prepayListingAutoListOptedOut[loanId]` — borrower-controlled
        // sticky opt-out from the auto-list-at-floor path. Set
        // AUTOMATICALLY by `cancelPrepayListing` when invoked during
        // the grace window AND the cancel actually unwound a live
        // listing (per §18.7); cleared explicitly by the borrower via
        // `clearAutoListOptOut(loanId)`. Reset to `false` on every
        // terminal-loan path (repay / default / refinance / preclose /
        // executorFinalizePrepaySale per round-12 round-3 follow-up).
        // Borrower posting a fresh listing post-cancel does NOT
        // auto-clear the flag (round-3.11 sticky semantics).
        mapping(uint256 => bool) prepayListingAutoListOptedOut;

        // `prepayListingAutoListNonce[loanId]` — per-loan monotonically
        // increasing counter that the auto-list-at-floor salt mixes in
        // to defeat the same-block-cancel-and-relist salt collision
        // surface (Codex round-1 P2 on PR #356). `uint64` is room for
        // 18 quintillion relists per loan — overflow is structurally
        // unreachable. Reset to `0` on every terminal-loan path
        // alongside `prepayListingAutoListOptedOut`.
        mapping(uint256 => uint64) prepayListingAutoListNonce;

        // `cfgPrepayListingAutoListConduitKey` — the default Seaport
        // conduit key the permissionless `autoListAtFloorOnGrace` path
        // posts under for Case A (no existing listing) fresh posts.
        // Case B (rotation) inherits the conduit / conduit-key from
        // the existing listing's `OrderContext`. The keeper has no
        // borrower-specific conduit preference, so the value is set
        // once by governance to the protocol-blessed default (e.g.
        // OpenSea's canonical conduit on the deployed chain).
        // `bytes32(0)` while unset; the auto-list facet refuses to
        // post Case A until governance has explicitly configured it
        // (one-time post-deploy step).
        bytes32 cfgPrepayListingAutoListConduitKey;

        // `cfgPrepayListingDutchGraceMarginSec` — the Dutch B-cond-3b
        // "decays to floor too late" safe-margin (`t_safe =
        // gracePeriodEnd - safeMargin`). Default 3600 seconds = 1 hour
        // (§18.5 B-cond-3b). Bounded at set time by
        // `<= MIN_LOAN_GRACE_PERIOD - 60` so a misset can't pin
        // `t_safe` outside the grace window. The on-chain saturating
        // guard in B-cond-3b (`safeMargin = graceDuration >
        // cfgPrepayListingDutchGraceMarginSec ?
        // cfgPrepayListingDutchGraceMarginSec : graceDuration / 2`)
        // is the runtime defense-in-depth fallback for legacy loans
        // whose grace is shorter than the configured margin. Stored
        // as `uint256` for slot-packing simplicity even though only
        // the low 32 bits are used.
        uint256 cfgPrepayListingDutchGraceMarginSec;

        // ─── T-086 Round-8 (#358) — borrow-OR-sell offer-keyed mappings ──
        // Codex round-9 P1 #3 — these MUST be appended at the END of
        // the Storage struct so they don't shift the slot numbers of
        // every existing field above (which would corrupt every
        // storage read on a diamond upgrade). The platform is pre-live
        // so no live data is at risk yet, but this is the correct
        // append-only posture for forward compatibility.
        //
        // Round-3 against Codex round-1 P1 #5 + Raja P1 #2 + round-3.4
        // sanctions-callback widening + round-3.8 release-lock full slot
        // clear: §19.6 introduced the dedicated offer-keyed surface
        // because the executor's `ctx.loanId == 0` is the unrecorded-
        // order revert sentinel (so the round-2 "reuse recordOrder with
        // loanId = 0" claim was wrong). Four parallel mappings below
        // mirror the existing loan-keyed pattern:
        //
        //   `prepayListingOrderHash`  ↔  `offerPrepayListingOrderHash`
        //   `prepayListingExecutor`   ↔  `offerPrepayListingExecutor`
        //   `prepayListingAutoListNonce` ↔ `parallelSaleNonce`
        //   (no auto-list equivalent for the no-loan branch in v1; the
        //    new `offerConsumedBySale` mapping is the terminal-bit
        //    parallel to `offerCancelled` above.)
        //
        // See `docs/DesignsAndPlans/NFTCollateralSaleAndAuction.md` §19.13
        // for the full inventory.
        /// @dev Round-3.2 against Codex round-3.2 P1 #2 line 4802 — the
        ///      no-loan-sale terminal bit.
        mapping(uint256 => bool) offerConsumedBySale;
        /// @dev Round-3 against Codex round-1 P1 #5 — pre-loan Seaport
        ///      orderHash for the offer's parallel-sale listing.
        mapping(uint96 => bytes32) offerPrepayListingOrderHash;
        /// @dev Round-3.4 against Codex round-3.2 P1 #4 line 4803 + §19.7d
        ///      — pinned executor address for the offer's parallel-sale
        ///      listing.
        mapping(uint96 => address) offerPrepayListingExecutor;
        /// @dev Round-3.2 against Raja round-3.2 P3 #2 + §19.10 Q3 —
        ///      per-offer monotonically-increasing nonce.
        mapping(uint96 => uint64) parallelSaleNonce;
        // ─────────────────────────────────────────────────────────
        //  T-090 v1.1 (#389) — intent-based swap-to-repay surface
        //  Storage shape per
        //  docs/DesignsAndPlans/SwapToRepayIntentBased.md §5.2 + §5.6
        //  Appended to the top-level Storage struct (NOT the nested
        //  `protocolCfg` ProtocolConfig) per Codex round-7 P1 #5 —
        //  growing the nested struct would shift every slot after
        //  `protocolCfg` on upgrade and corrupt deployed state.
        // ─────────────────────────────────────────────────────────
        /// @dev §5.6 master switch. Default OFF on every chain; admin
        ///      enables after operator-side LOP address + token
        ///      allowlist verification.
        bool cfgIntentSwapToRepayEnabled;
        /// @dev §5.1 step 4 — HF_SCALE-scaled minimum HF required at
        ///      commit. Default 1.2e18 = 120% (blocks already-stressed
        ///      borrowers from using intent as a liquidation-stall
        ///      tactic). Codex round-10 P1 #1: stored as HF_SCALE-
        ///      scaled uint256, NOT BPS-scaled uint16.
        uint256 cfgIntentMinCommitHF;
        /// @dev §5.4 — buffer above (lenderLeg + treasuryLeg +
        ///      lateFee) the borrower's takerAmount must clear.
        ///      Default 200 bps = 2%.
        uint16 cfgIntentMinOutputBufferBps;
        /// @dev §5.1 step 2 — minimum auction window in seconds.
        ///      Default 60.
        uint32 cfgIntentMinAuctionSeconds;
        /// @dev §5.1 step 2 — maximum auction window in seconds.
        ///      Default 600 (5 min; Fusion's typical setting).
        uint32 cfgIntentMaxAuctionSeconds;
        /// @dev §5.5 — grace window after Fusion deadline before the
        ///      permissionless cancelExpired path opens.
        ///      Default 86400 = 24h.
        uint32 cfgIntentCancelGraceSeconds;
        /// @dev §5.1 — pinned Fusion LimitOrderProtocol address for
        ///      this chain. Admin-rotatable via
        ///      `setFusionLimitOrderProtocol`, BUT the setter reverts
        ///      `IntentLOPRotationWhileCommitsLive` if
        ///      `intentLiveCommitCount > 0` (Codex round-10 P1 #6) so
        ///      already-posted orders' cancel + cancellation flows
        ///      stay bound to the LOP they were committed against.
        address cfgFusionLimitOrderProtocol;
        /// @dev RETIRED (#4572, fresh deploy only). These were the intent
        ///      route's admin token lists for principal and collateral.
        ///      The route now measures every amount it moves (the lot at
        ///      the fill's pre-hook, the proceeds at its post-hook, each
        ///      payout leg), so nothing writes or reads them. They keep
        ///      their slots so no later field moves; never reuse them.
        mapping(address => bool) retiredCfgIntentAllowedPrincipalTokens;
        mapping(address => bool) retiredCfgIntentAllowedCollateralTokens;
        /// @dev §5.1 step 9 + Codex round-2 P2 #7 — per-token
        ///      aggregate approved making amount of this Diamond, so a
        ///      second concurrent order can re-approve Fusion's
        ///      LimitOrderProtocol to the new aggregate without clobbering
        ///      the first one's allowance. Since #1566 S3e it tracks live
        ///      buyback reservations only (through `LibTreasuryBuyback`): a
        ///      swap-to-repay lot is approved by the borrower's vault, the
        ///      order's maker, and never enters this figure.
        mapping(address => uint256) intentAggregateAllowance;
        /// @dev §5.1 step 11 + Codex round-10 P1 #6 — live-commit count.
        ///      Incremented on commit; decremented on
        ///      postInteraction (fill) + cancel + cancelExpired +
        ///      every force-cancel branch. `setFusionLimitOrderProtocol`
        ///      reverts `IntentLOPRotationWhileCommitsLive` if this
        ///      is non-zero; rotation only allowed when no commit is
        ///      live (defense-in-depth alongside the per-commit
        ///      `lopAtCommit` pin).
        uint256 intentLiveCommitCount;
        /// @dev §5.2 — commit projection keyed by loanId.
        mapping(uint256 => SwapToRepayIntentCommit) intentCommits;
        /// @dev §5.2 — reverse-index orderHash → loanId for the
        ///      ERC-1271 + pre/postInteraction hook lookups (the
        ///      hooks receive only the orderHash from Fusion; they
        ///      need the loanId to look up the commit and route to
        ///      the right settlement waterfall).
        mapping(bytes32 => uint256) orderHashToLoanId;
        /// @dev §5.2 — extension bytes keyed by extensionHash. Kept
        ///      off the SwapToRepayIntentCommit struct so the struct
        ///      stays cheap; Fusion's protocol requires the
        ///      borrower's posted order to include the full extension
        ///      bytes, so the dapp reads them back via the
        ///      `getIntentCommit(loanId)` view function on the
        ///      SwapToRepayIntentFacet.
        mapping(bytes32 => bytes) intentExtensionBytes;
        /// @dev Codex round-1 PR #420 P2 #3 — refcount per
        ///      `extensionHash`. Two concurrent commits sharing the
        ///      same canonical extension bytes (the common case for
        ///      v1.1 since every commit on this diamond produces an
        ///      extension consisting of `(diamond, diamond)`)
        ///      increment this rather than overwrite the mapping
        ///      entry, and only the LAST teardown deletes the bytes.
        ///      Without this, closing one commit deletes the bytes
        ///      another live commit still references; `getIntentCommit`
        ///      on that commit would return empty bytes and the
        ///      dapp's resolver-pickup post would fail.
        mapping(bytes32 => uint256) intentExtensionBytesRefCount;
        /// @dev Codex round-1 PR #420 P1 #2 — nonce uniqueness per
        ///      live commit on the diamond. LOP v4 routes our
        ///      `allowPartialFills == false && allowMultipleFills ==
        ///      false` orders through the bit-invalidator path
        ///      where (maker, nonceOrEpoch) is the slot key. Two
        ///      orders sharing the same nonceOrEpoch land in the
        ///      same bit-slot — the first fill invalidates BOTH
        ///      orders (Fusion treats them as duplicates). Tracking
        ///      used nonces here + rejecting reuse forces the dapp
        ///      to vary nonceOrEpoch across borrowers.
        ///      RETIRED (2026-11-11 external review): keyed by nonce alone,
        ///      while 1inch keys by (maker, nonce) and the maker is each
        ///      borrower's own vault (#1566 S3e), so one borrower's nonce
        ///      blocked every other borrower's. Nothing reads or writes it;
        ///      the per-maker record is `intentNonceUsedByMaker`. Kept for
        ///      the append-only layout; do not reuse.
        mapping(uint40 => bool) intentNonceUsed;
        // ─── T-087 Sub 1.A — Cross-chain reward + tier system ───────────
        //
        // Storage scaffolding only in Sub 1.A: the slots are added
        // here and the helper library (LibVPFIDiscount) has stub
        // entry points reading / writing them. The math + the
        // call-site rewires land in Sub 1.B; the CCIP wiring lands
        // in Sub 2. See docs/DesignsAndPlans/CrossChainRewardSystem.md
        // §5 for the design rationale; Codex review iteration is
        // tracked in the closed PR #439.
        //
        // ── Base-side: ring-buffer TWA accumulator ──────────────────────
        //
        // Per-user 30-slot daily ring buffer of protocol-tracked
        // stake snapshots, indexed by `dayId = block.timestamp /
        // 1 days`. Each slot stores its own `dayId` so the TWA
        // scanner can reject slots outside the active 30-day window
        // (Codex round-4 P1 #2). Lazy gap-fill on BOTH writes and
        // reads (Codex round-6 P1 #8) bounded at 30 iterations
        // (round-9 P1 #2).
        mapping(address => DaySnapshot[30]) dayBalances;
        // Most recent day a snapshot was written for the user.
        // `0` doubles as the "uninitialised" marker; the first write
        // initialises `lastUpdateDayId = currentDay - 1` to skip the
        // 20 000-iteration loop a literal Unix-epoch-based gap-fill
        // would otherwise require (round-8 P1 #8).
        mapping(address => uint16) lastUpdateDayId;
        // Day id of the user's most recent 0→positive transition.
        // Cleared on positive→0 transition so the next stake
        // re-seeds the tenure counter from scratch (Codex round-6
        // P1 #1 + round-10 P1 #2 — a primed wallet that previously
        // waited out the gate cannot carry old tenure across a
        // zero-balance gap, and the TWA scanner filters slots by
        // `dayId >= currentStakeStartDayId`).
        mapping(address => uint16) currentStakeStartDayId;
        // Seconds-since-epoch of the same transition. Used by the
        // elapsed-time min-history gate INSTEAD of inclusive day
        // buckets, so a user staking just before midnight can't
        // satisfy the 3-day gate after ~24 hours (Codex round-11
        // P2 #4).
        mapping(address => uint40) currentStakeStartSec;
        // Projected absolute timestamp past which the user's
        // current effective tier will fall to a lower tier IF no
        // further balance mutations occur. Computed at every rollup
        // pass from the ring buffer's deterministic future
        // trajectory; embedded in the CCIP payload so mirrors
        // enforce decay locally without a Base round-trip. Use
        // `type(uint40).max` for steady-state stakers whose
        // trajectory never crosses (Codex round-3 P1 #1 + round-6
        // P1 #9).
        mapping(address => uint40) tierExpirySec;
        // ── Tier propagation ordering keys ──────────────────────────────
        //
        // Monotonic per-user push nonce; the strict ordering key
        // mirrors compare against `userTierCache[user].lastNonce`.
        // Incremented on every effective-tier crossing, every
        // expiry shift in EITHER direction, every table-version
        // bump, or a forced push (Codex round-4 P1 #1 + round-7
        // P1 #1).
        mapping(address => uint64) userTierPushNonce;
        // Per-destination last-pushed nonce, keyed by destination
        // CCIP chain selector. Allows the broadcast step to skip
        // destinations already current AND lets the catchup path
        // bootstrap new destinations added between mutations
        // without manual sweep (Codex round-1 P2 #11 + round-2
        // P1 #2). NEVER WRITTEN OR READ: the per-lane record that
        // ships is `tierLanePush` (#898 / #911), keyed by the
        // destination chain id the messenger's list uses. Kept only
        // because the layout is append-only.
        mapping(address => mapping(uint64 => uint64)) userTierLastPushedNonce;
        // ── Tier table versioning (governance) ──────────────────────────
        //
        // Bumped by ConfigFacet on every tier-threshold or
        // discount-BPS mutation. Mirrors carry it in the cache slot
        // and treat a stale version as tier 0 until a fresh push
        // catches them up (Codex round-6 P1 #10).
        uint16 tierTableVersion;
        // One-shot per-(user, version, destination) bit for the
        // permissionless catchup sweep. Set when the sweep pushes
        // a fresh TierUpdated to that destination for that user at
        // that version; prevents repeat sweeps from draining
        // `protocolBroadcastBudget` by burning CCIP gas on no-ops
        // (Codex round-10 P1 #4 + round-11 P2 #1 — per-destination
        // granularity ensures new mirrors added between sweep calls
        // aren't permanently skipped).
        mapping(address => mapping(uint16 => mapping(uint64 => bool))) tierTableSweepDone;
        // Protocol-funded CCIP broadcast budget — native gas
        // balance held by the diamond on Base and topped up by
        // anyone. Debited by one lane's quoted fee each time
        // `ProtocolBroadcastFacet` sends a protocol-funded tier push.
        // A shortfall never reverts the user's action: the lane stays
        // owed (#898 / #911, `TierPushDeliveryDesign.md`).
        uint256 protocolBroadcastBudget;
        // Enumerable registry of users with non-zero tracked stake.
        // Populated on 0→positive, removed on positive→0. Lets the
        // permissionless `sweepTierTableUpdate(startIdx, count)`
        // walk every active staker after a `tierTableVersion` bump
        // (Codex round-8 P1 #4 — Solidity mappings aren't
        // enumerable, so the catchup pass needs this set).
        EnumerableSet.AddressSet activeStakerRegistry;
        // ── Mirror-side cached tier surface ─────────────────────────────
        //
        // Used ONLY on mirror chains (`!isCanonicalVpfiChain`).
        // Written by the CCIP `TierUpdated` inbound handler in
        // Sub 2; read by `LibVPFIDiscount.tryApply` /
        // `tryApplyYieldFee` in Sub 1.C. Empty on Base (the rollup
        // pass writes `userTierPushNonce` etc instead).
        mapping(address => CachedTier) userTierCache;
        // Highest `tierTableVersion` seen across all inbound
        // `TierUpdated` payloads on this mirror. Raised lazily;
        // mirror fee paths treat any `userTierCache[user]` whose
        // `tierTableVersion` differs from `currentTierTableVersion`
        // as tier 0 (Codex round-9 P1 #7 + round-10 P1 #1 — the
        // eager `VersionBumped` broadcast raises this immediately
        // on governance mutation; lazy adoption is the fallback).
        uint16 currentTierTableVersion;
        // Mirror-side EVM chain id of Base is REUSED from the
        // existing `baseChainId` slot (declared earlier in this
        // struct for the reward-report path); no new slot allocated.
        // The CCIP TierUpdated inbound handler validates
        // `srcChainId == s.baseChainId` (NOT the CCIP selector; the
        // messenger already translates per Codex round-9 P1 #4).
        //
        // The `sourceChainId == s.baseChainId` check is DEFENCE IN DEPTH,
        // not the sole source-chain constraint. The adapter constrains it
        // too, via configuration: `_ccipReceive` resolves
        // `channelPeerOf[channelId][sourceChainId]` and rejects a zero
        // entry, and `ConfigureCcip.s.sol` wires a mirror's reward-channel
        // peer for `baseChainId` only — so under the supported
        // configuration a message from another mirror fails at the adapter
        // before reaching here. This check is what still holds if an extra
        // peer entry is ever added for a chain that should not be pushing
        // tier updates (Codex #1771 r1 P2 #3 — an earlier version of this
        // comment claimed the adapter was chain-agnostic, which is wrong).
        //
        // ── RETIRED SLOT: `address baseAuthorizedMessenger` (#1770) ─────
        //
        // REMOVED, not merely unused. It sat here, between
        // `currentTierTableVersion` and `buybackAllowedToken`, and was
        // read and written by nothing for its entire life.
        //
        // Removing it is layout-neutral, which is why it could go. It
        // packed into the same slot as `currentTierTableVersion`
        // (uint16 + address = 22 bytes), and the field after it is a
        // mapping, which always starts a fresh slot. Verified rather than
        // reasoned about: a `forge inspect ... storageLayout` diff over
        // the whole struct before and after shows 493 → 492 fields, one
        // removed, and ZERO fields moved. An earlier revision of this
        // change kept the field on the stated grounds that removing it
        // would shift everything below — that was simply wrong
        // (Codex #1771 r1 P2 #1).
        //
        // What it was for. The Diamond-side half of the check
        // `CrossChainRewardSystem.md` ("Sender authentication") specified:
        // the messenger validates the business peer, forwards
        // `(payload, srcChainId, businessPeer)`, and the Diamond then
        // checks `srcChainId == s.baseChainId` AND
        // `businessPeer == s.baseAuthorizedMessenger`. The messenger half
        // is built; this half never was. Its comment used to claim it was
        // "validated via the messenger's existing `channelPeer` mapping",
        // false in both halves at the time (#1631, corrected in #1653).
        //
        // Why retired rather than completed. #1650 put the originator on
        // the wire (envelope v2) and made `CcipMessenger._ccipReceive`
        // reject a mismatch against `channelPeerOf`
        // (`UnauthorizedChannelPeer`). A Diamond-side allowlist cannot
        // catch a mispointed peer, because a mispointed peer fails CLOSED
        // rather than open: `sendMessage` stamps `channelId` from
        // `channelOf[msg.sender]`, so only the registered handler of a
        // channel can send on it, and `registerChannel` keeps
        // `handlerOf`/`channelOf` one-to-one under clear-before-repoint.
        // A message therefore only carries the reward channelId if its
        // originator IS Base's registered reward handler — so a mirror
        // whose peer is mispointed rejects the legitimate sender rather
        // than accepting a wrong one. A second stored copy would add a
        // way for the two records to disagree, and disagreement stops a
        // live lane with neither record saying which is stale (Codex
        // #1771 r1 P2 #2, refuted with the send-path binding above).
        //
        // What authenticates a mirror `TierUpdated` today, in order:
        // the CCIP router's `Any2EVMMessage.sender ==
        // remoteMessengerOf[srcChain]`; the envelope originator ==
        // `channelPeerOf[channelId][srcChain]`; then, in
        // {MirrorTierReceiverFacet}, `msg.sender == s.rewardMessenger`,
        // `sourceChainId == s.baseChainId`, and nonce monotonicity.
        //
        // Do NOT re-add the field to close a "gap" — there is no gap;
        // the layout is byte-identical either way.
        // ── Cross-chain buyback custody (Base) ──────────────────────────
        //
        // Set of remittance-token addresses per chain that the
        // protocol will accept as buyback fuel; tokens not in the
        // allow-list have their full fee-fraction flow to the
        // treasury rather than the buyback budget (Codex round-5
        // P1 #4). Keyed by source chain id so a token address
        // collision across chains can't credit the wrong asset.
        mapping(uint256 => mapping(address => bool)) buybackAllowedToken;
        // Per-chain buyback budget accumulator (every chain). The
        // diamond holds the funds directly so it can `approve` the
        // CCIP messenger + remit cross-chain without round-tripping
        // through an external custody contract (Codex round-2 P2 #12).
        mapping(address => uint256) buybackBudget;
        // Base-side aggregated inbound buyback budget keyed by the
        // Base-delivered token (NOT the source-chain token — a
        // source-chain address may not exist on Base and may
        // collide across chains; round-6 P1 #11).
        mapping(address => uint256) baseBuybackBudget;
        // Base-side reservation accumulator for in-flight Fusion
        // buyback intents. On commit:
        //     baseBuybackBudget[token]   -= amountIn
        //     baseBuybackReserved[token] += amountIn
        // On fill, the reservation clears; on commit expiry the
        // reservation rolls back into the budget. Without the
        // reservation, two keepers committing against the same
        // available budget could over-allocate and the second
        // fill underflows at `safeTransferFrom` (Codex round-8
        // P1 #5).
        mapping(address => uint256) baseBuybackReserved;
        // #687-C: stakingPoolBuybackBudget (the buyback-overflow accumulator
        // that widened the staking pool cap) was removed with the 5% staking
        // yield — it was write-only with no spend path. The buyback overflow
        // tier now reverts instead of crediting it (LibTreasuryBuyback).
        // ── T-087 ConfigFacet knobs ─────────────────────────────────────
        //
        // All five knobs default to 0 in storage; the getter helpers
        // (LibVaipakam.cfgTwa*, cfgMirrorTierMaxAgeSec) substitute the
        // hardcoded default when the slot reads 0. The setters in
        // ConfigFacet enforce the per-knob bounds documented in
        // CrossChainRewardSystem.md §5.
        uint8 cfgTwaRecentDays;
        uint8 cfgTwaWindowDays;
        uint8 cfgTwaRecentWeight;
        uint8 cfgTwaMinStakedDays;
        uint32 cfgMirrorTierMaxAgeSec;
        // Mirror-side authenticated remittance receiver address.
        // `TreasuryFacet.absorbRemittance` is restricted to
        // `msg.sender == buybackRemittanceReceiver` so no
        // unauthorised caller can inflate `baseBuybackBudget` by
        // forging remittance call data (Codex round-11 P1 #5).
        address buybackRemittanceReceiver;
        // T-087 Sub 1.B — the EFFECTIVE_TIER / EFFECTIVE_BPS of the
        // user's latest committed push (nonce `userTierPushNonce`).
        // A rollup whose resolution differs commits a new push: the
        // nonce goes up and these are rewritten, and every broadcast
        // lane is then owed that push until it is delivered
        // (`tierLanePush`, #898 / #911). Appended at the END
        // of the struct (NOT inserted near `tierExpirySec` as the
        // first revision did) to keep the storage layout
        // append-only per Codex Sub 1.B P1 #1.
        mapping(address => uint8) lastEffectiveTier;
        mapping(address => uint16) lastEffectiveBps;

        // T-087 Sub 2.D round-3 P1 #2 — placeholder slot kept for
        // storage-layout stability ([[project_platform_prelive]]
        // notwithstanding, append-only discipline is policy). The
        // original `broadcastDestinationCount` was a duplicate of
        // the messenger's `broadcastDestinationChainIds.length`
        // gating the rollup-time broadcast at the Diamond level;
        // Codex caught it as a fail-OPEN drift surface (operator
        // syncs the messenger's list but forgets the Diamond knob
        // → every rollup silently returns). Replaced by reading
        // the messenger's own list; since #898 / #911 an empty list
        // is announced as a `TierPushDeferred(NoDestinations)`
        // rather than reverting the user's action. Slot retained as
        // `__reservedSub2D1` so any future slot append doesn't
        // shift mainnet storage offsets.
        uint8 __reservedSub2D1;

        // T-087 Sub 2.D round-2 P1 #1 — the de-dup gate must include
        // `tierExpirySec` and `tierTableVersion` alongside the
        // (tier, bps) pair. Mutations that keep tier the same but
        // change expiry (e.g., a partial withdrawal that accelerates
        // decay) OR change version (governance table bump) still
        // need to propagate to mirrors. Each of these slots tracks
        // the latest COMMITTED value next to its `lastEffectiveTier`
        // / `lastEffectiveBps` siblings (delivered per lane through
        // `tierLanePush`).
        mapping(address => uint40) lastTierExpirySec;
        mapping(address => uint16) lastTierTableVersion;

        // T-087 Sub 3.A — the CcipMessenger contract address (the
        // cross-chain port, NOT a domain wrapper). The Diamond is
        // itself the registered channel handler for the buyback
        // channel and calls `CcipMessenger.sendMessage` directly
        // from `TreasuryFacet.remitBuyback`. The same messenger
        // serves any future cross-chain flow the Diamond wants to
        // originate from. Admin-set via
        // `TreasuryFacet.setCrossChainMessenger`.
        address crossChainMessenger;

        // T-087 Sub 3.A — admin-managed allow-list of tokens that
        // are EXEMPT from the buyback / convert paths. Used to mark
        // assets the protocol wants to keep in their native form
        // (e.g., ETH the protocol holds goes to operational
        // reserve + VPFI/ETH LP — never gets remitted cross-chain or
        // converted to other tokens). `remitBuyback` reverts if the
        // token is on this list. Per design discussion 2026-06-09.
        mapping(address => bool) buybackNoConvert;

        // T-087 Sub 3.A round-6 P2 #1 — per-srcToken admin-pinned
        // destination-side token address. `remitBuyback` requires
        // the operator-passed `destToken` to match this slot
        // exactly. Without this gate, an admin typo on `destToken`
        // would cause the CCIP send to succeed (source budget
        // debited) but the Base receiver to revert
        // `TokenMismatch` — funds stuck mid-bridge until manual
        // operator recovery. Set via `setBuybackDestToken(src,
        // dest)`; reading 0 means "no pinning configured" and the
        // remit refuses to proceed.
        mapping(address => address) buybackDestToken;

        // T-087 Sub 3.B — IntentDispatchFacet discriminator. Each
        // committed 1inch order hash gets stamped with its KIND at
        // commit time (`ORDER_KIND_SWAP_TO_REPAY` or
        // `ORDER_KIND_BUYBACK`). The dispatch facet's
        // `preInteraction` / `postInteraction` / `isValidSignature`
        // arms look up this discriminator and route to the matching
        // library. Cleared on terminal (fill / cancel / expire) so
        // a stale order hash can't be replayed against a different
        // KIND.
        mapping(bytes32 => bytes32) orderHashKind;

        // T-087 Sub 3.B — per-order info for the BUYBACK arm. Each
        // active buyback intent reserves `amountIn` of `token` out of
        // `s.baseBuybackBudget[token]` and into `s.baseBuybackReserved[token]`.
        // The terminal hook (fill / expire) reads this struct to
        // know which token's reservation to release. Packed across
        // 2 slots.
        mapping(bytes32 => BuybackOrderInfo) buybackOrders;

        // T-087 Sub 3.B round-3 P2 — per-token raw-amount tranche cap.
        // `commitBuyback` rejects `amountIn > cfgBuybackMaxTranche[token]`
        // unless the slot is 0 (no cap). Bounds the blast radius of
        // a single misquoted commit; the design's $5k USD cap is a
        // Sub 3.C add-on (needs oracle wiring), this raw-amount cap
        // is the conservative immediate fix.
        mapping(address => uint256) cfgBuybackMaxTranche;

        // T-087 Sub 3.C — per-orderHash "Fusion order template has
        // been validated against the canonical buyback shape" flag.
        // Set by `commitBuybackIntentValidated`; required by
        // `IntentDispatchFacet.isValidSignature` to return the
        // ERC-1271 magic value. Without this flag, a stamped BUYBACK
        // orderHash is still rejected at signature check (Sub 3.B
        // round-4 P1 mitigation).
        mapping(bytes32 => bool) buybackValidated;

        // T-087 Sub 3.C — running tally of the source token consumed
        // across partial fills for a given orderHash. TWAP orders
        // (`allowPartialFills = true` + `allowMultipleFills = true`)
        // can fire `postInteraction` multiple times per orderHash;
        // each fill increments this counter, releases the
        // proportional reservation + LOP allowance, and credits the
        // proportional VPFI delta. The order flips Filled only when
        // `consumedSoFar == amountIn`.
        mapping(bytes32 => uint128) buybackConsumedSoFar;

        // T-087 Sub 3.C round-1 P2 — running tally of VPFI delivered
        // across partial fills for a given orderHash. The pro-rata
        // minVpfiOut floor is enforced CUMULATIVELY (against
        // `floor(minVpfiOut * consumedSoFar / amountIn)`) rather
        // than per-partial; a per-partial floor with floor-division
        // lets rounding loss compound and the order can settle below
        // the committed minVpfiOut.
        mapping(bytes32 => uint128) buybackVpfiDeliveredSoFar;

        // T-087 Sub 3.C — Fusion TWAP window upper-bound (seconds).
        // The commit's `expiresAt - block.timestamp` must NOT exceed
        // this; bounds the time window during which the partial
        // fills can land. Default (when slot reads 0) is 1800
        // seconds (30 min); admin-bounded per the design card to
        // 600..3600.
        uint32 cfgBuybackTwapMaxWindowSec;

        // T-087 Sub 3 add-on #472 round-1 P1 #1 — APPENDED here
        // (after every prior storage slot) so the diamond's storage
        // layout for pre-existing slots is unchanged on upgrade.
        // Priority router destination budgets + their top-up
        // targets. When a buyback fill delivers VPFI, the proceeds
        // cascade:
        //   1. rewardEmissionsBudget (offsets fresh-mint inflation)
        //   2. keeperRewardBudget (operational keeper incentives)
        // Each step claims up to `(target - current_budget)`. Zero target
        // disables the step. #687-C removed the former step-3 staking-pool
        // overflow tier; any remainder past both targets now reverts
        // (BuybackOverflowNotAllowed) rather than stranding VPFI.
        uint256 rewardEmissionsBudget;
        uint256 keeperRewardBudget;
        uint256 cfgRewardEmissionsTopUpTarget;
        uint256 cfgKeeperRewardTopUpTarget;

        // RETIRED (#962 #963 #486 #487, owner decision 2026-10-28): the
        // Diamond's productive treasury reserve (T-087 Sub 3 add-on #473),
        // which supplied idle treasury balances to Aave V3 (Lido reserved),
        // is removed while prelive. On the mainnet topology the treasury is
        // an external multisig, so the Diamond holds no idle treasury to
        // deploy, and as built the feature took Aave risk for yield it could
        // not harvest (#962) and could lock its own configuration after a
        // venue loss (#963). The multisig holds any yield position itself,
        // outside the protocol. These six slots keep their places and are
        // no longer written or read; never reuse them.
        mapping(address => uint8) retiredTreasuryYieldVenue;
        mapping(address => uint256) retiredTreasuryDeployedExternal;
        uint16 retiredTreasuryExternalYieldMaxBps;
        address retiredAaveV3Pool;
        address retiredLidoStaking;
        uint256 retiredAaveDeployedTokenCount;

        // T-087 Sub 3 add-on #474 — Keeper VPFI rewards.
        // Permissionless housekeeping calls (Sub 2.D sweep/force-
        // resend, periodic interest accrual, mirror cache catchup,
        // etc.) get paid in VPFI at `gasUsed * tx.gasprice * mult /
        // BASIS_POINTS` ETH-equivalent value, debited from
        // `s.keeperRewardBudget` (slot already exists from #472).
        //
        // Phase 0 (this card): config + setters + fixed-rate
        // pricing path. Hook wiring into individual housekeeping
        // facets is a separate per-facet task once this card lands.
        uint32 cfgKeeperRewardMultBps;
        uint16 cfgKeeperRewardCashOutSpreadBps;
        bool cfgKeeperRewardEnabled;
        uint32 cfgKeeperRewardTwapMaxAgeSec;

        // ─── T-092 — Auto-lifecycle (auto-lend / auto-refinance / auto-extend) ────────
        // Phase 1 scope: consent flags + per-loan caps that bound
        // the keeper-driven refinance + extend paths to the user's
        // pre-approved terms. Auto-lend is dapp-side only (this
        // flag is an opt-in marker; no contract enforcement).
        //
        // The per-loan caps are the SAFETY BOUNDS on an automated
        // refinance: every refinance-tagged offer is checked against
        // them when it is created and when it is accepted or matched
        // (`LibAutoRefinanceCheck`), so neither the matcher nor anyone
        // else can route the borrower into a worse rate or longer
        // obligation than they agreed to.

        /// @dev #3691 — retired: the old per-user auto-lend opt-in marker,
        ///      superseded by the funded standing intent (Auto-lend). Never
        ///      written or read; it keeps its place.
        mapping(address => bool) retiredAutoLendConsent;

        /// @notice Per-user convenience: when true, every new loan
        ///         the user originates as borrower has its
        ///         `autoRefinanceCaps[loanId]` auto-populated from
        ///         `defaultAutoRefinanceCaps[user]` at init time, so
        ///         the borrower doesn't need to re-set per-loan caps
        ///         on every loan. Default false.
        mapping(address => bool) autoOptInOnNewLoan;

        /// @notice Per-user borrower default caps copied into a
        ///         loan's `autoRefinanceCaps` at init when
        ///         `autoOptInOnNewLoan[borrower]` is true.
        mapping(address => AutoRefinanceCaps) defaultAutoRefinanceCaps;

        /// @notice Per-loan refinance caps (borrower-side consent).
        ///         A refinance-tagged offer against the loan needs
        ///         `enabled = true` (set by the current borrower-NFT
        ///         owner), and its rate ≤ maxRateBps and expiry ≤
        ///         maxNewExpiry, at create and at accept or match
        ///         (`LibAutoRefinanceCheck`).
        mapping(uint256 => AutoRefinanceCaps) autoRefinanceCaps;

        /// @notice Per-loan extend caps (lender + borrower
        ///         consent). Both sides must have `enabled = true`
        ///         for `extendLoanInPlace` to succeed. The keeper
        ///         picks new terms within the intersection of both
        ///         caps.
        ///      Borrowing A: the BORROWER side moved to the borrowing record
        ///      (`Borrowing.extendCaps`); this slot now holds each loan's
        ///      membership entry (the borrower token's transfer count when it
        ///      was added, and a gather waiting out a protected delay).
        mapping(uint256 => BorrowingEntry) borrowingEntry;
        mapping(uint256 => AutoExtendCaps) autoExtendLenderCaps;

        // ── #407 (2026-06-12) — Vault encumbrance sub-ledger ─────────
        //
        // Per-loan collateral lien storage. Created at
        // `LoanFacet.initiateLoan` from the stamped `Loan.collateralAsset
        // / Amount / TokenId / Quantity / AssetType`; released on every
        // terminal that frees the collateral (`RepayFacet.repayLoan`,
        // `PrecloseFacet.precloseDirect`, `ClaimFacet`,
        // `DefaultedFacet.triggerDefault`, the `RefinanceFacet` payoff).
        // On obligation-transfer / refinance: the loan's collateral
        // identity may change; the lien must be re-keyed to the new
        // collateral fields.
        //
        // #1566 slice 2 — a liquidation or default whose swap fails
        // re-creates it at fallback ENTRY over the custody returned to the
        // borrower's vault (`FallbackCustodyFacet.enterFallback`, via the
        // create-if-absent `incrementCollateralLien`); each fallback slice
        // that leaves the vault decrements it, and the borrower's retained
        // slice stays under it until `claimAsBorrower`.
        //
        // See `docs/DesignsAndPlans/PerLoanCollateralLien.md` §§2-6.
        mapping(uint256 => Encumbrance) loanCollateralLien;

        // Per-(user,asset,tokenId) running aggregate of all active
        // liens (collateral + offer-principal). The withdraw-chokepoint
        // guard in `VaultFactoryFacet.vaultWithdrawERC20` reads this
        // map to compute `freeBalance = balanceOf(proxy) - encumbered`.
        // ERC20 uses `tokenId = 0`; ERC721 / ERC1155 use the actual
        // tokenId. Keeping a single map for both lien categories means
        // the guard never has to ask "which kind of lien" — it just
        // asks "is this amount free?".
        //
        // See `PerLoanCollateralLien.md` §3.3 + §7.2 (the offer-
        // principal extension uses the same map).
        /// @dev #3379 B3 — retired: the owner's vault record holds this figure.
        mapping(address => mapping(address => mapping(uint256 => uint256))) retiredEncumbered;

        // Per-offer principal lock storage (Lender offers with ERC20
        // lending asset only). Created at
        // `OfferCreateFacet._pullCreatorAssetsClassic`; released
        // partial on each `OfferMatchFacet.matchOffers` consumption,
        // final on `OfferCancelFacet.cancelOffer` /
        // `OfferAcceptFacet._acceptOffer` (single-fill) / dust-close
        // in `OfferMatchFacet` / lazy-expiry sweep.
        //
        // See `PerLoanCollateralLien.md` §7.3.
        mapping(uint256 => Encumbrance) offerPrincipalLien;

        // #585 — per-loan VPFI lender-PROCEEDS encumbrance. When an
        // internal match settles a VPFI-principal loan, the lender's
        // matched proceeds are deposited into the (possibly transferred-
        // away) stored `loan.lender`'s vault and recorded as a
        // `lenderClaims` row owed to the CURRENT lender-position holder.
        // VPFI is the one principal asset with a user-facing tracked-
        // balance exit (`VPFIDiscountFacet.withdrawVPFIFromVault`, the
        // unstake path), so without a reservation the stored lender could
        // front-run the holder's claim and unstake those proceeds. This
        // map records the amount ticked into the shared `encumbered`
        // aggregate for that loan, so `withdrawVPFIFromVault`'s
        // free-balance guard excludes it until `ClaimFacet` releases it
        // immediately before paying the rightful holder. Non-VPFI
        // proceeds need no entry (no user-facing tracked-withdraw path).
        // The same reservation should be extended to the other terminal
        // lender-proceeds paths (Repay / Default / Preclose / Risk) — a
        // pre-existing gap tracked as a follow-up; the release point in
        // `ClaimFacet` already handles every path keyed off this map.
        mapping(uint256 => uint256) lenderProceedsEncumbered;
        // #592 — the ASSET each loan's lender-proceeds reservation was
        // recorded under (the asset actually deposited into the lender vault
        // at the terminal: `principalAsset` for cash-settled closes,
        // `collateralAsset` for an in-kind/illiquid default — VPFI is
        // collateral-eligible). The release MUST decrement the same aggregate
        // it was reserved under, which is NOT always the loan's principal asset
        // nor the claim record's asset. A loan reserves lender-proceeds at its
        // single terminal, so this is written once per loan and cleared on
        // release.
        mapping(uint256 => address) lenderProceedsEncumberedAsset;
        // #396 v0.5 — signed off-chain offer book. APPEND-ONLY.
        // `signedOfferFilled`: order hash (the EIP-712 digest from
        // `LibSignedOffer.digest`) → cumulative principal already filled
        // against that signed offer. The remaining-fillable is
        // `amount(Max) − signedOfferFilled[hash]`; an AON offer closes on
        // first fill (set to `amount`), a partial-fillable one decrements
        // toward the dust floor. `cancelSignedOffer` sets it to `amount` so
        // the offer becomes unfillable. This is the off-chain-offer analog
        // of `Offer.amountFilled` and the sole replay/double-fill guard for
        // a non-stored offer.
        mapping(bytes32 => uint256) signedOfferFilled;
        // #396 v0.5 — per-signer batch-cancel nonce. A signer mass-
        // invalidates a cohort of their live signed offers by burning the
        // nonce they all carry (`invalidateNonce`); every fill checks this
        // before honouring the signature. Granular single-offer cancel is
        // `signedOfferFilled` (by order hash); this is the coarse bulk lever.
        mapping(address => mapping(uint256 => bool)) signedOfferNonceUsed;
        // #3851: retired. A signed-offer or collection accept now names its
        // real taker in the fill value (`LibCarried.Fill.taker`). The slot keeps
        // its place and is no longer written or read.
        address retiredSignedOfferAcceptor;
        // #393 v1 — LenderIntentVault. APPEND-ONLY.
        // `lenderIntent[owner][lendingAsset][collateralAsset][slot]` — the owner's
        // standing lending terms for that asset-pair, one per slot (#3626: up to
        // MAX_INTENT_SLOTS per pair; the slot level is the innermost key).
        // The exposure-counter (`maxExposure` enforcement) + per-loan origin
        // marker land with the v1-b fill path that writes them — keyed by the
        // FULL intent (owner, lend, coll) and storing the ORIGINATING owner per
        // loan (loan.lender is mutated on a lender-position sale, so it can't be
        // the close-time decrement key — Codex #618 P2). Not scaffolded here.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => LenderIntent))))
            lenderIntent;
        // #393 v1-b — aggregate LIVE principal currently out in loans held
        // from `owner`'s intent on the `(lendingAsset, collateralAsset)` pair.
        // Keyed by the FULL intent (slot included, #3626) so two intents never
        // share a cap. Since #3714 it is EXACTLY the sum of the outstanding
        // principal of the slot's open loans (Active or FallbackPending): it
        // moves only with each loan's Lent record (`LibMarketLedger`, through
        // `MarketLedgerFacet`), so a partial repayment, a write-off, a loan
        // leaving the active set, a takeover in or out, a sale and a roll all
        // move it by exactly the principal they move.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => uint256))))
            lenderIntentLivePrincipal;
        // #393 v1-b — per-loan ORIGINATING intent key, so the terminal-close
        // decrement releases the right (owner, lend, coll) counter even after a
        // lender-position SALE mutates `loan.lender` (migrateLenderPosition).
        // `owner == address(0)` ⇒ the loan did NOT originate from an intent.
        mapping(uint256 => IntentOrigin) intentOrigin;
        // #3811 (LendingBalanceDesign §3.2) — per owner and lending asset,
        // the owner's ONE lending balance: an amount in the owner's own vault
        // under one lien (also held in `encumbered[owner][lendingAsset][0]`,
        // so no other withdraw door can drain it) that only the owner's
        // Auto-lend slots on that asset may lend. Written only by
        // `LibEncumbrance.lienLendingBalance` / `unlienLendingBalance`:
        // `LendingBalanceFacet` adds and withdraws, a slot fill draws, and
        // the roll of a repaid loan and the re-commit of held payments add.
        mapping(address => mapping(address => uint256)) lendingBalance;
        // #398 v1.5 — ERC-4626 aggregator-adapter factory state. Mirrors the
        // per-user vault version machinery user vaults had before #3204 (one
        // shared template, a version counter, a mandatory floor): one shared
        // UUPS adapter implementation, per-aggregator proxies, governance-published
        // impls + aggregator-pull migration + a mandatory floor for critical fixes.
        address aggregatorAdapterTemplate;        // shared UUPS adapter impl
        uint256 currentAdapterVersion;            // bumped on each impl upgrade
        uint256 mandatoryAdapterVersion;          // min required; 0 = none
        mapping(address => uint256) adapterVersion;   // adapter proxy => version stamp
        mapping(address => bool) isAggregatorAdapter; // adapters this factory deployed
        // ─── #633 — per-venue swap-adapter pause (APPEND-ONLY tail) ─────────
        /// @dev Keyed by adapter ADDRESS (robust to `swapAdapters` reordering /
        ///      removal). `true` ⇒ {LibSwap} / the claim retry loop skip this
        ///      adapter, so governance can pause a compromised or illiquid venue
        ///      (0x / 1inch / UniV3 / Balancer) WITHOUT `removeSwapAdapter`
        ///      shifting every other adapter's index. Declared at the struct TAIL
        ///      so in-place storage upgrades don't shift existing slots. Default
        ///      `false` = active. Set via `AdminFacet.setSwapAdapterDisabled`.
        mapping(address => bool) swapAdapterDisabled;
        // ─── #395 — graduated partial-liquidation sizing (APPEND-ONLY tail) ──
        // Declared at the `Storage` tail (NOT inside `ProtocolConfig`, which is
        // embedded before live fields) so an in-place upgrade never shifts
        // existing slots — same discipline as `swapAdapterDisabled` above.
        // Consumed by `RiskFacet._assertPartialSizing`; each `0 ⇒ library
        // default`; values range-clamped at `AdminFacet.setPartialLiquidationSizing`.
        /// @dev Upper HF (BPS of HF_SCALE; 12_000 = HF 1.20) a *routine* partial
        ///      may leave the borrower at — caps over-liquidation. Waived when
        ///      deep-underwater or the PRE-partial position is dust.
        uint16 partialLiqTargetHfCeilingBps; // 0 ⇒ default (12_000)
        /// @dev HF (BPS of HF_SCALE; 9_500 = HF 0.95) at/below which the ceiling
        ///      is waived so a keeper may delever aggressively to restore solvency.
        uint16 partialLiqDeepUnderwaterHfBps; // 0 ⇒ default (9_500)
        /// @dev Dust floor as a 1e18-scaled numeraire value, the scale
        ///      {RiskFacet._computeNumeraireValues} returns (#2419; whole
        ///      units before it). 0 ⇒ dust handling DISABLED
        ///      (Codex r3 P2 — no USD-scaled default that would misfire on a
        ///      rotated numeraire). When governance sets it (> 0), it both
        ///      WAIVES the over-liquidation ceiling for a PRE-partial dust
        ///      position (keyed on entry size, not the manufacturable residual)
        ///      AND PREVENTS a routine partial from leaving a fresh dust
        ///      position out of a non-dust loan (forces full liquidation).
        uint256 liquidationDustFloorNumeraire; // 0 ⇒ DISABLED
        // ─── #400 — pluggable quote-time rate model (APPEND-ONLY tail) ──────
        /// @dev The active {IRateModel}. `address(0)` ⇒ the IDENTITY model —
        ///      the user-supplied offer rate stands unchanged (today's
        ///      behaviour, zero-config). When set, it is read only as a QUOTE by
        ///      `RateModelFacet.quoteOfferRateBps`; a caller that opted into
        ///      automated pricing passes the quote as its offer rate, and the
        ///      manual create path never calls it. It is never consulted at
        ///      match/accept or on a live loan (E2). Registering a model is risk-increasing → timelock +
        ///      guardian-revocable after handover. Declared at the `Storage`
        ///      tail so the upgrade never shifts existing slots.
        address rateModel;
        /// @dev #400 (hardening) / #2748 — the POINTS cap of the rate-model
        ///      band: the most, in absolute APR basis points, a registered
        ///      model may move a quote from the caller's reference (market)
        ///      rate. The resolver CLAMPS the model's output to the band (see
        ///      {cfgRateModelBandHalfWidthBps}), so a model — even buggy or
        ///      adversarial — can never push an automated offer far off the
        ///      market reference (the anti-rate-setting guarantee, baked into
        ///      the substrate rather than trusted to each consumer). 0 ⇒
        ///      RATE_MODEL_MAX_DEVIATION_BPS_DEFAULT. Set with the band's other
        ///      two knobs by `RateModelFacet.setRateModelBand`.
        uint16 rateModelMaxDeviationBps; // 0 ⇒ default (± 5 points)
        /// @dev #394 Lever A — runtime override for the loan-admission Health
        ///      Factor floor (the value the NON-tiered init gate, and every
        ///      restore/maintain/preview HF check, compares against). `0` ⇒
        ///      the `MIN_HEALTH_FACTOR` constant (1.5e18 — today's behaviour),
        ///      so the protocol's live floor is unchanged until governance sets
        ///      it. Range-clamped at the setter to
        ///      `[MIN_ADMISSION_HEALTH_FACTOR, MAX_ADMISSION_HEALTH_FACTOR]`.
        ///      Packs into the high bytes of the `rateModel`+deviation slot, so
        ///      the upgrade shifts no existing slot. uint64 holds up to
        ///      ~18.4e18 — comfortably above the 2.0e18 ceiling.
        ///      NOTE: this is the *admission* floor only; the *liquidation*
        ///      trigger (`HF_LIQUIDATION_THRESHOLD`, 1e18) and the tiered-regime
        ///      init floor (also 1e18) are deliberately NOT touched by it.
        uint64 minHealthFactorOverride;
        // ──────────────────────────────────────────────────────────────
        // #594 — collateral/principal consolidation to the position-NFT
        // holder. Transient state for the gated+pinned Diamond NFT receiver
        // (design doc D-6): the `ReceiverFacet` hooks accept an inbound
        // ERC-721/1155 ONLY while `consolidationInFlight` is set AND the
        // (token, id, amount) match the in-flight move. `LibConsolidation`
        // sets these immediately before leg-1 of an NFT move and clears them
        // (consuming the pin) on the first accepted callback, so the Diamond
        // never becomes an open NFT sink. Appended to the Storage tail — no
        // existing slot shifts.
        bool consolidationInFlight;
        address consolidationExpectedToken;
        uint256 consolidationExpectedTokenId;
        uint256 consolidationExpectedAmount;
        /// @dev #594 Codex #659 P1/P2 — the EXACT stored owner whose vault may
        ///      be resolved sanctions-exempt, set by `LibConsolidation` ONLY
        ///      around the single from-side vault move (step 6). While set,
        ///      `getOrCreateUserVault` skips its Tier-1 sanctions gate for THIS
        ///      address ONLY. The from-side party is the DEPARTED (stored) owner
        ///      LOSING custody — their asset is pushed OUT to the already-
        ///      sanctions-checked current holder — so the gate (which exists to
        ///      stop a sanctioned wallet RECEIVING / holding protocol funds)
        ///      must not turn a Tier-2 close-out into a hard revert when the
        ///      stale anchor is flagged AFTER transfer.
        ///
        ///      Codex #659 round-3 — pinned to the address (not a global bool):
        ///      an arbitrary ERC-20/721/1155 transfer inside the move could
        ///      reenter and call `getOrCreateUserVault(otherFlaggedWallet)`; a
        ///      blanket bypass would let it mint a forbidden vault for a
        ///      DIFFERENT sanctioned wallet. Matching on the exact stored owner
        ///      closes that. `address(0)` (the default) exempts no one. Packs
        ///      into the same slot region as `consolidationInFlight`.
        address consolidationMoveFromUser;
        /// @dev #661 — borrower-side mirror of `lenderProceedsEncumbered` (#592).
        ///      A liquid default / liquidation can return a VPFI surplus to the
        ///      borrower's vault; like the lender proceeds it must be reserved
        ///      against the VPFI unstake path until the current borrower-position
        ///      holder claims it (else the stored borrower drains it after a
        ///      position transfer). Per-loan reserved amount + the recorded asset
        ///      (always the principal asset here — VPFI surplus is cash-settled),
        ///      written at the surplus deposit and cleared on `claimAsBorrower`.
        ///      Appended to the Storage tail — no existing slot shifts.
        mapping(uint256 => uint256) borrowerProceedsEncumbered;
        mapping(uint256 => address) borrowerProceedsEncumberedAsset;
        // #662 — offer-accept term binding (anti-phishing). APPENDED AT THE TRUE
        // STORAGE TAIL (Codex #724 r2 P1) so applying this as a diamond upgrade
        // can't shift any pre-existing slot. `acceptNonceUsed[acceptor][nonce]`
        // is the per-acceptor EIP-712 replay ledger (see `LibAcceptTerms`); a
        // captured acceptance signature can't be replayed. The FIELD-equality
        // binding (signed terms == stored offer) is enforced at the public entry
        // (pure function of offer+terms; no liquidity read → no TOCTOU). The
        // acknowledged-illiquid ENFORCEMENT lives at the LTV/HF bypass site
        // (`LoanFacet._maybeRunInitialRiskGates`), checked against the SAME
        // liquidity classification that authorises the bypass — a hostile ERC-20
        // transfer hook can't flip a leg's liquidity between an entry-time read
        // and the gate (Codex #724 r1 P1). The entry forwards the signed acked
        // identities via the transient `acceptAck*` injection; `_acceptOffer`
        // clears it. The
        // keeper match path never sets it (`acceptAckActive == false`) and is
        // exempt by construction (two self-authored offers — no phished acceptor;
        // see `docs/DesignsAndPlans/OfferAcceptTermBindingDesign.md` §5/§8b).
        mapping(address => mapping(uint256 => bool)) acceptNonceUsed;
        // Transient acked-illiquid-asset injection. MUST be cleared in the same
        // tx — a non-false `acceptAckActive` at rest is a bug.
        address acceptAckIlliquidLend;
        address acceptAckIlliquidColl;
        bool acceptAckActive;
        // #671 — progressive risk access (blue-chip default / mid-tier ack /
        // illiquid-custom consent). APPENDED AT THE TRUE STORAGE TAIL (same
        // append-only discipline as the #662 / #638 blocks above) so applying
        // this as a diamond upgrade can't shift any pre-existing slot. The whole
        // surface is gated by `riskAccessGateEnabled` (default `false` ⇒ every
        // gate site no-ops — the exact `depthTieredLtvEnabled` kill-switch idiom),
        // so a fresh deploy behaves identically until governance flips it on after
        // that chain's liquidity census. See
        // docs/DesignsAndPlans/ProgressiveRiskAccessDesign.md.
        bool riskAccessGateEnabled;
        // Per-vault risk tier (`RiskAccessLevel`). Zero-init `0 == BlueChipOnly`
        // is the default for every vault; opted up only by the owner's
        // direct call to `RiskAccessFacet`.
        mapping(address => RiskAccessLevel) userRiskAccess;
        // Per-(user, pairKey) explicit consent to a specific ILLIQUID asset pair,
        // required for an `IlliquidCustom` vault to transact that pair. This is
        // the ONLY per-pair gate: liquid (BroadLiquid) pairs are NOT per-pair
        // gated — the BroadLiquid tier opt-up itself is the consent, and the
        // quantitative LTV/HF check still applies (design RD-1; Codex #727 r4).
        // pairKey == `LibRiskAccess.pairKey(PairId)`.
        mapping(address => mapping(bytes32 => bool)) illiquidPairConsent;
        // Monotonic terms-version ledger. A risk-access setter stamps the user's
        // anchor to `currentRiskTermsVersion` at unlock; a governance bump of
        // `currentRiskTermsVersion` re-locks every level whose anchor is now stale
        // (reject-stale + refresh-all-held). Revocations are exempt from the
        // stale-check (a user may always tighten).
        uint64 currentRiskTermsVersion;
        mapping(address => uint64) riskTierVersionAt;
        mapping(address => mapping(bytes32 => uint64)) illiquidPairVersionAt;
        // Per-vault unlock cooldown anchor: an opt-up takes effect only at/after
        // `riskTierUnlockAt[user]` (= now + `riskAccessUnlockCooldown` at set time).
        // Anti-grief so a phished signature can't both raise the tier AND
        // immediately transact a malicious pair in one atomic bundle.
        uint64 riskAccessUnlockCooldown;
        mapping(address => uint64) riskTierUnlockAt;
        // The tier that stays EFFECTIVE while a higher tier is cooling down
        // (Codex #727 r4 P2): raising Broad->Illiquid must not transiently drop
        // the vault below the BroadLiquid access it already held. On a raise this
        // is set to the prior effective tier; on a tighten/refresh it tracks the
        // new level. Read by `LibRiskAccess.effectiveTier` during the cooldown
        // window.
        mapping(address => RiskAccessLevel) riskTierSettled;
        // Opt-in self-imposed strict mode: when true, the user's offers re-assert
        // their tier at accept/match time too (not only at create), so a tier the
        // user later tightened can't be exploited via a pre-signed stale fill.
        mapping(address => bool) riskStrictMode;
        // Transient: set immediately before a protocol-authored lender-sale-vehicle
        // `createOffer` so the create gate exempts that offer (the sale vehicle's
        // tier is the EXITING lender's concern, already gated at the original loan).
        // Cleared in the same tx — a non-false value at rest is a bug (mirrors
        // `acceptAckActive`).
        bool saleVehicleCreate;
        // Allow-set of protocol-managed vaults (sale vehicles) that are
        // read at their raw tier (a terms bump does not re-lock them).
        mapping(address => bool) protocolManagedVault;
        // RETIRED (#3238): the replay nonce of the relayed `*BySig` risk-access
        // setters, which were removed while prelive. Nothing reads or writes it;
        // the slot stays so the layout remains append-only. Do not reuse it.
        mapping(address => mapping(uint256 => bool)) riskAccessNonceUsed;
        // #671 (Codex #727 r1 P1) — per-(vault, pairKey) arming anchor for a
        // pair consent/ack: the grant is effective only at/after this time
        // (= now + riskAccessUnlockCooldown at grant). Closes the atomic
        // sign-and-use window — a phished pair grant can't both land AND select
        // a malicious pair in the same tx once a cooldown is configured.
        mapping(address => mapping(bytes32 => uint64)) pairConsentUnlockAt;
        // #671 phase 2 RD-1 (#728 PR-2d) — opt-in STRICT MODE per-pair acks for
        // MID-TIER (BroadLiquid) pairs. `midTierExplicitAck[user][pairKey]` is the
        // EXPLICIT, setter-only ack timestamp (written ONLY by `setMidTierPairAck`,
        // never auto-stamped by the gate — so a strict-mode user must DELIBERATELY
        // ack each mid-tier pair). `midTierExplicitAckVersion` anchors it to the
        // risk-terms version at ack-time; the gate requires `>= currentRiskTermsVersion`
        // (a fresh ack), so a terms bump re-locks it just like the unlock anchors.
        // `midTierAckUnlockAt` is the per-(user,pair) ARMING anchor (= now +
        // riskAccessUnlockCooldown at ack-time): the ack is effective only at/after
        // it, closing the atomic sign-and-use window exactly like
        // `pairConsentUnlockAt` does for the illiquid consent (Codex #733 P1).
        mapping(address => mapping(bytes32 => uint64)) midTierExplicitAck;
        mapping(address => mapping(bytes32 => uint64)) midTierExplicitAckVersion;
        mapping(address => mapping(bytes32 => uint64)) midTierAckUnlockAt;
        // Strict-mode disable EXPIRY: when a vault turns strict mode OFF (a risk-
        // increasing change) this is set to `now + riskAccessUnlockCooldown` — the
        // ABSOLUTE timestamp until which the gate still treats the vault as strict
        // (mid-tier pairs still need a fresh explicit ack), closing the
        // disable→exploit window. Storing the resolved expiry (not the disable
        // instant) freezes the window against a later governance cooldown change
        // (Codex #733 P2). Zero (never disabled, or re-enabled) ⇒ no lingering
        // requirement.
        mapping(address => uint64) strictModeStrictUntil;
        // RETIRED (#3231) — neither written nor read. It held the
        // `AcceptTerms.riskTermsHash` the acceptor signed, for the #662⇄#671
        // ack-substitution that let an accept acknowledgement stand in for a
        // standing illiquid pair consent. #3231 removed that substitution (every
        // illiquid pair now needs a consent armed after the unlock cooldown), so
        // nothing injects this slot any more. Kept only because Storage is
        // append-only: removing or reusing it would shift every later field.
        bytes32 acceptAckTermsHash;
        // #730 (Codex #736 r3–r7) — the live risk-terms ANCHOR, paired with
        // `currentRiskTermsVersion`. Set by `revealRiskTermsBump` to a fresh RANDOM
        // SECRET (`termsAnchor`) published via commit-reveal: the slow/timelock
        // `commitRiskTermsBump` stores only a hiding `keccak256(abi.encode(anchor))`
        // (queued calldata exposes nothing) and the fast off-timelock reveal
        // activates it atomically — so the anchor is unknowable before activation
        // and a signer can't pre-stamp the next one (it is NOT the public terms-doc
        // hash, which is published separately). The numeric version stays the anchor
        // for the CONTRACT-written tier / illiquid-consent freshness checks (those
        // can't be pre-stamped); only the signer-controlled accept ack binds this
        // value. Zero before the first reveal (matches a zero-stamped ack, which is
        // correct pre-bump).
        bytes32 currentRiskTermsHash;
        // #730 (Codex #736 r5/r7) — the pending HIDING commitment to the next terms
        // anchor, set by `commitRiskTermsBump` and consumed by `revealRiskTermsBump`
        // (commit-reveal). `keccak256(abi.encode(termsAnchor))` where `termsAnchor`
        // is a secret, so a governance timelock's public queued calldata never
        // exposes the future anchor. Zero when no change is pending.
        bytes32 pendingRiskTermsCommitment;
        // #730 (Codex #736 r6) — every published terms hash is SINGLE-USE for the
        // protocol's lifetime. Without this, rolling terms A→B→A (or re-publishing
        // a hash) would let an ack stamped during the first A-period substitute
        // again once A is re-published. `revealRiskTermsBump` rejects any hash
        // already marked here.
        mapping(bytes32 => bool) riskTermsHashUsed;
        // #3811 — the keeper feed of FUNDED lending balances (LendingBalanceDesign
        // §3.6): the `balanceKeyHash(owner, lendingAsset)` of every balance whose
        // owner has an active slot on the asset and which is at least the floor
        // (the smallest fill among those slots). Kept by
        // `LibLendingBalance.syncFeed`. `intentKeyTuple` resolves a slot key
        // hash back to its (owner, lend, coll, slot); it is stamped when the
        // slot is first listed by `LibLendingBalance.syncSlot`.
        EnumerableSet.Bytes32Set fundedBalanceKeys;
        mapping(bytes32 => IntentKey) intentKeyTuple;
        // #625 WI-2c — enumerable registry of LIVE intent-originated LOANS, so a keeper
        // can page them (`getRollableIntentLoans`) to find fully-repaid ones to AUTO-ROLL
        // (`rollIntentLoan`) instead of needing an off-chain index of `IntentMatched`
        // events. A loan id is added when `matchIntent` sets its `intentOrigin`, and
        // removed when that origin is cleared — at terminal release (`releaseIntentExposure`,
        // the shared claim/withdraw/consolidation hook) or at `rollIntentLoan`. The set
        // therefore holds exactly the loans with a live `intentOrigin`; the view filters
        // to `LoanStatus.Repaid` for the keeper's roll candidates.
        EnumerableSet.UintSet activeIntentLoans;
        // #625 #755 — per-OWNER enumerable registry so the dapp can list a
        // single lender's slots across pairs. Since #3811 a slot holds no
        // money, so it is listed while it is active and nothing is left behind
        // when it is switched off. Maintained by `LibLendingBalance.syncSlot`.
        // APPENDED AT THE END of the struct (after the pre-existing
        // `activeIntentLoans`) per the append-only storage rule — a new shared
        // field must never shift an existing field's slot (Codex #756 P1).
        mapping(address => EnumerableSet.Bytes32Set) ownerIntentKeys;
        /// @dev #821 — RECEIVE-side mirror of `consolidationMoveFromUser`. The
        ///      exact recipient whose EXISTING vault a wind-down close-out
        ///      deposit may resolve through despite a sanctions flag. Unlike the
        ///      move-out exemption (where the flagged party loses custody), here
        ///      the flagged party RECEIVES — but the proceeds are LOCKED: the
        ///      deposit is protocol-tracked (so `adoptUntracked` cannot take
        ///      it) and `claimAsLender` / `claimAsBorrower` screen the stored
        ///      vault owner, so nothing leaves the vault until the flag clears.
        ///      This lets a Tier-2 close-out complete (the unflagged counterparty
        ///      is made whole) without routing fresh, spendable value to the
        ///      flagged wallet, and without commingling in the Diamond.
        ///
        ///      Same exact-address pinning as the move-out exemption (a reentrant
        ///      transfer can't resolve a DIFFERENT flagged wallet's vault), and
        ///      `getOrCreateUserVault` still refuses to CREATE a new vault for a
        ///      sanctioned recipient under this exemption — it only resolves an
        ///      already-existing one (every real loan party has one by close-out
        ///      time). `address(0)` (default) exempts no one.
        ///
        ///      APPENDED AT THE END of the struct per the append-only storage
        ///      rule (Codex #832 P1) — a transient single-slot field must never
        ///      shift an existing field's slot.
        address sanctionedDepositExemptUser;
        // ─── #776 Cross-chain reward-budget remittance (Base→mirror) ──────
        // APPENDED AT THE END per the append-only storage rule. On-demand
        // Base→mirror VPFI reward-budget bridge (Option C — see
        // docs/DesignsAndPlans/CrossChainRewardBudgetBridge.md). Base holds the
        // 69M interaction pool; mirror claims draw from a locally-funded VPFI
        // balance. `RewardRemittanceFacet.remitRewardBudget` computes each
        // finalized day's per-chain slice and ships VPFI over the CCIP token
        // path (the value-carrying `crossChainMessenger` on its own dedicated
        // `vpfi-reward-budget` channel, NOT the data-only `rewardMessenger`),
        // tracking what's been sent so a batch is idempotent and the global 69M
        // cap is never exceeded.
        //
        // dstChainId => dayId => VPFI already remitted for that (chain, day).
        // A non-zero entry blocks re-remittance, so re-running a partially-sent
        // batch is safe (already-sent days are skipped).
        // #918 — an ordinary day may be sent in several PARTS
        // (`remitDayLedger` below holds the running figures); this mark is
        // written only once the day's WHOLE slice has been sent, and then
        // holds that whole. A release of any one part deletes it again.
        mapping(uint32 => mapping(uint256 => uint256)) rewardBudgetRemitted;
        // dstChainId => cumulative VPFI remitted to that mirror. Monitoring +
        // reconciliation.
        mapping(uint32 => uint256) rewardBudgetRemittedTotal;
        // Σ across every mirror. Guarded together with `interactionPoolPaidOut`
        // so Base can never remit more than `VPFI_INTERACTION_POOL_CAP`.
        uint256 rewardBudgetRemittedGlobal;
        // Optional automation role. `address(0)` (default) = owner-only; when
        // set, this EOA may also call `remitRewardBudget` (the apps/keeper
        // loop). Setter is ADMIN_ROLE-only.
        address rewardRemittanceKeeper;
        // #776 — dayId => chainId => was this chain's numerator INCLUDED in
        // that day's finalized global denominator (i.e. expected AND reported
        // at `finalizeDay`)? Set by `RewardAggregatorFacet._finalizeAndWrite`.
        // The reward-budget slice (`LibInteractionRewards.chainRewardBudgetForDay`)
        // gates on this so a chain that reported but was removed from the
        // expected set before finalization — whose stale `chainDaily*` would
        // otherwise divide by the smaller denominator and over-send — yields a
        // zero slice. Immune to post-finalize expected-set edits (it snapshots
        // participation AT finalize, not a live membership check).
        mapping(uint256 => mapping(uint32 => bool)) chainDailyIncluded;
        // ─── #776 receive side (mirror chains) ────────────────────────────
        // The mirror-side `RewardRemittanceReceiver` authorized to call the
        // Diamond's budget and compensation ingresses
        // (`onRewardBudgetReceivedD8`, `onCompensationBudgetReceived`). `address(0)` = ingress
        // disabled (Base, or an unconfigured mirror).
        address rewardRemittanceReceiver;
        // Cumulative VPFI reward budget received from Base on this mirror.
        // Monitoring/reconciliation only — claims draw from the raw balance.
        uint256 rewardBudgetReceivedTotal;
        // ─── #953 (Codex) — forfeited lender entries orphaned by a sale ────
        // `transferLenderEntry` forfeits the exiting lender's reward entry and
        // advances `loanActiveLenderEntryId` to the buyer's entry, so the
        // forfeited entry is no longer reachable by `sweepForfeitedByLoanId`
        // (which reads only the active pointer). Its sole remaining processing
        // path was the old holder's `claimInteractionRewards` — now Tier-1
        // sanctions-gated (#921 item 1), which would strand the forfeit if that
        // holder is flagged. Recording the orphaned id here lets the
        // permissionless, sanctions-open sweep still route it to treasury.
        // Append-only per loan; `_processEntry` is idempotent so a re-sweep (or a
        // later un-flagged claim) double-counts nothing.
        mapping(uint256 => uint256[]) loanForfeitedLenderEntryIds;
        // ─── #954 (Codex #981 P1/P2) — frozen swap-surplus borrower claim ─────
        // `SwapToRepayFacet.swapToRepayFull` normally hands the borrower's
        // principal surplus straight to the CURRENT borrower-NFT holder's EOA.
        // When that holder is sanctioned the payout is withheld and frozen in
        // `loan.borrower`'s vault instead (which always exists — collateral was
        // posted there at init — so a fresh vault-less transferee can't brick the
        // must-complete close-out). This slot records that frozen principal
        // surplus so the holder can withdraw it via `ClaimFacet.claimAsBorrower`
        // once delisted; the loan's ordinary `borrowerClaims` slot is taken by
        // the residual COLLATERAL (a different asset), so the surplus needs its
        // own claim row. Keyed by loanId; unset (amount 0) on the common unfrozen
        // path.
        mapping(uint256 => ClaimInfo) borrowerSurplusClaims;
        // ─── #954 (Codex #981/#986) — VPFI held-but-owed-to-another counter ────
        // VPFI that sits in a vault owner's tracked balance but belongs to
        // someone else — a terminal loan whose position NFT was transferred, so
        // the proceeds / residual / surplus are owed to the current holder and
        // only held in the STORED party's vault until that holder claims. The
        // VPFI fee-tier stamp EXCLUDES this amount (tier reads
        // `protocolTrackedVaultBalance`, which is blind to `s.encumbered`).
        //
        // #2342 — maintained by `LibTierExclusion.sync` as the sum of the
        // per-loan `tierExclusion*Vpfi` records charged to each owner, which
        // are derived from the loan's encumbrance ledger. It used to be bumped
        // only by the swap-to-repay-FULL freezes, so every other close-out
        // (repay, preclose, default, liquidation) left owed VPFI in the stored
        // party's tier. A holder who is the stored party is never excluded:
        // their own money counts toward their own tier.
        //
        // #1566 slice 2 — it also carries the one non-terminal case: the
        // borrower side of a FallbackPending VPFI-collateral loan charges its
        // whole fallback custody row (`fallbackVaultCustody`) to the stored
        // borrower, because that custody, now held in the borrower's vault
        // under the loan's lien, used to rest in the Diamond with no tier
        // credit (`LibTierExclusion`, the fallback clause).
        // See docs/DesignsAndPlans/SanctionsCloseoutSweepAndSaleVehicleFixes.md §2.2.
        mapping(address => uint256) frozenVpfiOwedByVault;
        // LEGACY (pre-#2342) per-loan records of what a swap-to-repay-FULL
        // freeze bumped into `frozenVpfiOwedByVault` on each side. No longer
        // written: the ledger-anchored `tierExclusion*` records replace them.
        // Loans frozen before the upgrade still carry a value here; it is
        // released at claim (`LibCloseoutFreeze.release*FrozenVpfi`) or folded
        // into the new records the first time `LibTierExclusion.sync` touches
        // the loan, whichever comes first, so no amount is counted twice.
        mapping(uint256 => uint256) frozenVpfiOwedLenderLeg;
        mapping(uint256 => uint256) frozenVpfiOwedBorrowerSurplus;
        // ── #1123 — confirmed-flagged-wallet registry (APPENDED) ──────────────
        // Wallets CONFIRMED sanctions-flagged from an AUTHORITATIVE
        // (oracle-reachable) read. Consulted FAIL-CLOSED by the position-movement
        // restriction (`assertPositionMoveNotSanctioned`) so a flagged wallet can't
        // move a position NFT during a sanctions-oracle outage — closing the S10
        // laundering-chain class (#1006). Mutated ONLY from strict reads
        // (`sanctionsStatus`): registered at non-reverting oracle-up flag
        // observations (the S10 `recordFrozenClaimant` park hook below, sale-buyer
        // receives, and `adoptUntracked`'s adoption ban) + the permissionless
        // `ProfileFacet.refreshSanctionsFlag`; cleared on a confirmed de-list.
        // Appended (Codex #1126 r1 P1) — no existing slot shifts.
        mapping(address => bool) sanctionsConfirmedFlagged;
        // ─── #998 S10 (#1006) — sanctioned-locked-proceeds frozen claimant ────
        // Per-(loan, side) record of the ADDRESS whose claim was frozen at
        // close-out because that party — the intended economic recipient (the
        // current position-NFT holder the payout was for) — was affirmatively
        // sanctions-flagged while the oracle was up. `address(0)` = not locked.
        // The claim release gate re-checks THIS recorded address fail-closed
        // (`assertNotSanctionedFailClosed`) so a confirmed freeze cannot lift
        // during an oracle outage AND cannot be laundered by transferring the
        // position to a clean wallet (release keys on the recorded party, not the
        // current holder / `msg.sender`). With #1123's fail-closed movement gate a
        // flagged holder can no longer transfer the position mid-outage, so this
        // stays a single first-write address (no laundering chain to track).
        // Cleared on a successful clean release.
        mapping(uint256 => address) sanctionsLockedLenderClaimant;
        mapping(uint256 => address) sanctionsLockedBorrowerClaimant;
        // ─── #998 S10 (#1006) Class B — ACTIVE-loan held reservation ──────────
        // A DEDICATED per-loan reservation for a mid-loan Class B lender-share
        // park (`LibCloseoutFreeze._parkActiveLenderShare`), kept SEPARATE from
        // the single-terminal `lenderProceedsEncumbered` ledger. Reusing that
        // single-asset terminal ledger for an active park bricks a later in-kind
        // default: the park reserves the `principalAsset` mid-loan, then the
        // in-kind terminal tries to reserve the `collateralAsset` under the same
        // per-loan record and trips its single-asset assert (Codex #1122-rework
        // fresh-round P1). This bucket reserves the held amount against the stored
        // lender's spend paths under its OWN per-loan (amount, asset) record, so
        // the two reservations coexist. Released alongside `heldForLender` at
        // `claimAsLender`, and MIGRATED with the held
        // whenever the lender position moves (consolidation / sale), mirroring the
        // `lenderProceedsEncumbered` rekey — so a later release under the CURRENT
        // `loan.lender` always decrements the aggregate the reserve now sits in.
        mapping(uint256 => uint256) heldForLenderEncumbered;
        mapping(uint256 => address) heldForLenderEncumberedAsset;
        // ─── #951 v2 (Codex #959 bind-to-live redesign) — historical note ─────
        // The old `saleListingCollateral` snapshot (formerly the last struct
        // field) was removed by the #959 bind-to-live redesign merged to main:
        // the buyer's accept now binds `collateralAmount` `>=`-style against the
        // LIVE loan in `OfferAcceptFacet._bindTermsToOffer`, so there is no
        // snapshot to store, clean up, or drift. Pre-live removal is layout-safe.
        // The #954 frozen-surplus fields above are appended after it. See
        // docs/DesignsAndPlans/LenderSaleVehicleRedesign.md.
        // ─── #1008 (S13, Option B) — per-day interaction-reward cap ───────────
        // APPENDED AT THE STRUCT TAIL (Codex #1152 r1 P1) — never insert mid-
        // struct; that would shift every later field's slot.
        /// @dev Per-day §4 daily-cap threshold in RPN units:
        ///      `T_d = (10^feedDec · effectiveCapRatio · 1e18) / ethPrice`,
        ///      snapshotted at day-finalization from Base's `ethNumeraireFeed` +
        ///      the EFFECTIVE `getInteractionCapVpfiPerEth()` (so a stored 0 maps
        ///      to the default cap, not a zero cap). `type(uint256).max` = cap
        ///      DISABLED for that day (feed unavailable / malformed decimals /
        ///      capRatio at max ⇒ `min(Δ_d, T_d) = Δ_d`, uncapped). The §4 cap
        ///      threshold is ENTRY-INDEPENDENT (the per-entry numeraire cancels),
        ///      so one global per-day value serves every entry AND the per-chain
        ///      remittance. Broadcast canonically from Base so every mirror caps
        ///      identically (never locally recomputed on a mirror).
        mapping(uint256 => uint256) dayCapThreshold18;
        /// @dev Capped cumulative RPN:
        ///      `cumMinLenderRpn18[d] = Σ_{k≤d} min(Δ_k, dayCapThreshold18[k])`,
        ///      written alongside {cumLenderRpn18} in {advanceCumLenderThrough}
        ///      using the finalize-snapshotted threshold. Entry claims read this
        ///      (not the uncapped {cumLenderRpn18}) so the §4 daily cap is applied
        ///      per day while claims stay O(1). Rides the SAME cursor as
        ///      {cumLenderRpn18} (the threshold is guaranteed present once
        ///      `knownGlobalSet[d]`). Equals {cumLenderRpn18} on cap-disabled days.
        mapping(uint256 => uint256) cumMinLenderRpn18;
        /// @dev Mirror of {cumMinLenderRpn18} for the borrower side.
        mapping(uint256 => uint256) cumMinBorrowerRpn18;
        // ─── #1067 (S13 Part 2) — O(1) reward-entry membership index ──────────
        /// @dev 1-based position of reward entry `id` inside its user's
        ///      `userRewardEntryIds[user]` array (`idxPlus1`; 0 = absent). Lets
        ///      {LibInteractionRewards._removeUserEntry} swap-pop in O(1) instead
        ///      of scanning, so the centralized {closeLoan} re-anchor cannot be
        ///      griefed by a prolific holder's long entry list (Codex #1147 r3
        ///      G3 / r4 H3). Maintained at EVERY membership mutation: alloc push,
        ///      remove swap-pop (rewrites the moved tail entry's index), the
        ///      {repointRewardEntry} newUser push, and — Codex #2489 r17 — the
        ///      RETIREMENT of settled entries
        ///      ({LibInteractionRewards.retireSettledUserEntries}: a `processed`
        ///      entry leaves its user's index by the same swap-pop, so the
        ///      index holds the wallet's UNSETTLED entries and every per-user
        ///      walk is O(unsettled); a retired entry reads 0 here and stays
        ///      addressable by id).
        mapping(uint256 => uint256) rewardEntryUserIdx;
        // ─── VPFI recycling balance governor (#1222) — knobs ──────────────
        /// @dev Platform-retained margin (bps) the recycling governor keeps
        ///      from absorption before sizing the coupled reward budget.
        ///      `0` ⇒ {RECYCLE_MARGIN_DEFAULT_BPS} (see {cfgRecycleMarginBps}).
        ///      Set via {ConfigFacet.setRecycleMarginBps} (ADMIN_ROLE, bounded
        ///      `[1, RECYCLE_MARGIN_MAX_BPS]`). Appended at struct end — no
        ///      layout shift for an in-place facet refresh.
        uint16 recycleMarginBps;
        /// @dev RETIRED (#1956) — the ETH·day tariff `k`, never wired into
        ///      absorption (rev 14+ forbade it; the LIF·year `K` replaced it).
        ///      Its setter and reader are removed; the slot stays for the
        ///      append-only layout and nothing reads or writes it.
        uint256 recycleTariffKPer1e18EthDay;
        // ─── VPFI recycling governor PR-3a (#1217/#1222 §5) — bucket ledger ──
        /// @dev Protocol-owned recycle bucket: a LEDGER SLICE of the Diamond's
        ///      own VPFI balance (never a separate token pocket). Credited by
        ///      {LibVpfiRecycle.credit} at every recyclable VPFI receipt;
        ///      consumed only by the governor's coupled reward budget (PR-3b/3c)
        ///      and Phase-C surplus tooling. Separation invariant (governor §5):
        ///      `diamondVpfiBalance ≥ unclaimedRewardBudget + recycleBucket`.
        ///      Appended at struct end — no layout shift for an
        ///      in-place facet refresh.
        uint256 recycleBucket;
        /// @dev Day-bucketed credit totals feeding the trailing-window
        ///      absorption average `Ā[D]` cheaply at day finalization
        ///      (governor §3.1/§5). Key = the interaction-reward schedule day
        ///      the credit landed in. Day 0 means the FIRST SCHEDULED DAY and
        ///      nothing else — pre-launch credits go to
        ///      `recycledCreditedPreLaunch`, which lives at the APPEND-ONLY
        ///      TAIL of this struct rather than here beside its sibling
        ///      (#1504; Codex #1508 r1 P1).
        mapping(uint256 => uint256) recycledCreditedByDay;
        // ─── VPFI recycling governor PR-3b (#1217 §3.1) — day-pool stamps ───
        /// @dev Per-day governor stamp, written ONCE at day finalization
        ///      ({RewardAggregatorFacet._finalizeAndWrite}) — the #957/#1008
        ///      snapshot discipline: a mid-day margin retune or bucket
        ///      mutation never rewrites an already-finalized day. In Phase A′
        ///      the stamped values are also the day's commitment records
        ///      (single-chain: commit == the stamped halves; the per-chain
        ///      ceil-div refinement arrives with the mesh phase).
        mapping(uint256 => DayPoolStamp) dayPoolStamp;
        /// @dev PR-3c cutover arming for commitment RESERVATION. While 0
        ///      (unarmed, the deploy default) stamps are records only —
        ///      `outstandingCommit*` stay untouched, because the live claim
        ///      math still pays schedule-based rewards and nothing consumes
        ///      commitments yet; accumulating reservations without a consume
        ///      side would silently collapse `freshAvailable`. PR-3c sets
        ///      this to its cutover day and wires consume-at-claim, arming
        ///      reservation atomically with consumption (no migration).
        uint256 governorCommitArmedFromDay;
        /// @dev Σ armed fresh commitments not yet consumed/released
        ///      (governor §3.1: `freshAvailable` nets these out so two
        ///      near-exhaustion days can never size against the same VPFI).
        uint256 outstandingCommitFresh;
        /// @dev Σ armed recycled commitments not yet consumed/released
        ///      (`fundable[D] = recycleBucket − this`).
        uint256 outstandingCommitRecycled;
        // ─── Governor PR-3c (#1217 §3.1) — dual accumulator + consumption ──
        /// @dev Capped cumulative of the RECYCLED per-day RPN component:
        ///      `Σ_{k≤d} cappedRecycledΔ_k`, riding the same lazy cursor as
        ///      {cumMinLenderRpn18}. The per-user #1008 cap applies to the
        ///      COMBINED (fresh+recycled) Δ FIRST and the trim is
        ///      apportioned pro-rata (governor §3.1 / Codex r7 — capping
        ///      per-source would change the user's total); the FRESH capped
        ///      component is therefore always derived by subtraction
        ///      (`cumMin − cumMinRecycled`), never stored separately.
        ///      Zero for every pre-arming day (the recycled term only
        ///      exists post-cutover).
        mapping(uint256 => uint256) cumMinRecycledLenderRpn18;
        /// @dev Borrower-side mirror of {cumMinRecycledLenderRpn18}.
        mapping(uint256 => uint256) cumMinRecycledBorrowerRpn18;
        /// @dev Capped cumulative of the ARMED-DAY combined Δ (fresh +
        ///      recycled, post-cutover days only; 0 contribution from
        ///      pre-arming days). Lets a claim spanning the arming day
        ///      split its consumption exactly: `armedFresh = armedCombined
        ///      − recycled` releases the fresh commitment for precisely the
        ///      armed-day share — decrementing by the WHOLE fresh component
        ///      would eat other days' reservations (pre-arming days never
        ///      reserved anything).
        mapping(uint256 => uint256) cumMinArmedLenderRpn18;
        /// @dev Borrower-side mirror of {cumMinArmedLenderRpn18}.
        mapping(uint256 => uint256) cumMinArmedBorrowerRpn18;
        /// @dev VPFI paid out (or remitted) from the RECYCLED term since
        ///      arming. Never touches the 69M fresh pool:
        ///      `interactionPoolPaidOut` remains the FRESH-only counter
        ///      post-cutover (recycled payouts debit {recycleBucket}
        ///      instead). Transparency + reconciliation counter.
        uint256 paidOutRecycled;
        // ─── RL-3 (#1305) — post-claimability reward claim horizon ─────────
        /// @dev Horizon `H` in days. `0` ⇒ feature DARK (deploy default);
        ///      set via {ConfigFacet.setRewardClaimHorizonDays}, bounded
        ///      `[REWARD_CLAIM_HORIZON_MIN_DAYS, REWARD_CLAIM_HORIZON_MAX_DAYS]`.
        uint32 rewardClaimHorizonDays;
        /// @dev Per-entry first-observed-claimable timestamp — set on the
        ///      permissionless sweep's first touch that finds the entry
        ///      claim-executable. Drives the {RewardEntryHorizonStamped}
        ///      notification-schedule signal and marks that the horizon
        ///      accumulator has started; every pre-existing dormant entry's
        ///      clock therefore starts at/after feature activation
        ///      (grandfathering by construction).
        mapping(uint256 => uint64) rewardEntryFirstClaimableAt;
        /// @dev STRICTLY-MONOTONIC epoch token bumped on every non-zero
        ///      horizon (re)configuration — normally the block timestamp,
        ///      but `prev + 1` on a same-block collision so every retune is
        ///      distinguishable (Codex #1317 r9). A per-entry
        ///      {rewardEntryHorizonEpoch} that lags this value means the
        ///      horizon was reconfigured since the entry last accrued, so
        ///      the sweep caps its accrued time back to the horizon
        ///      threshold and forces a fresh executable final notice to be
        ///      re-earned (the ratified re-notice-on-reconfiguration rule).
        uint64 rewardHorizonActivatedAt;
        /// @dev Codex #1317 r7 — FUNDED-NOTICE SOUNDNESS. Expiry is driven
        ///      by *executable-elapsed* time, not wall-clock: an entry can
        ///      only be swept once it has accrued `H + notice` days of time
        ///      during which it was provably claim-executable. Wall-clock
        ///      alone was unsound — an unobserved funding outage or sanction
        ///      could let the clock run while the claimant genuinely could
        ///      not claim.
        ///
        ///      `rewardEntryExecObsAt`  — last timestamp the sweep observed
        ///        the entry claim-executable (0 = never). An interval since
        ///        this stamp is credited toward {rewardEntryExecElapsed}
        ///        ONLY if it is ≤ `REWARD_CLAIM_NOTICE_MAX_OBS_GAP_DAYS`
        ///        (short enough to trust as continuously executable); a
        ///        longer gap might hide an outage and is never counted.
        ///      `rewardEntryExecElapsed` — accumulated provably-executable
        ///        seconds toward the `H + notice` threshold.
        ///      `rewardEntryHorizonEpoch` — the {rewardHorizonActivatedAt}
        ///        value under which the accrual was made; a mismatch caps
        ///        the accrual to the horizon threshold so the final notice
        ///        is re-earned under the new configuration.
        mapping(uint256 => uint64) rewardEntryExecObsAt;
        mapping(uint256 => uint64) rewardEntryExecElapsed;
        mapping(uint256 => uint64) rewardEntryHorizonEpoch;
        /// @dev Codex #1317 r8 — set true when the last observation found the
        ///      entry NON-executable (a funding shortfall, zero-payable, or
        ///      sanction seen by a keeper touch). The next executable touch
        ///      then re-baselines WITHOUT crediting the interval spanning
        ///      that observed block, so even a short (< max-gap) outage that
        ///      a keeper actually saw is never counted toward the window.
        mapping(uint256 => bool) rewardEntryObsBlocked;
        // ─── RL-4 (#1306) — recycled-stream allocation register ────────────
        /// @dev Keeper-budget weight (bps) of the register split. `0` (the
        ///      deploy default) = DORMANT: the full residual stays in the
        ///      bucket — exactly today's ratified behaviour. Bounded
        ///      `[0, RECYCLE_REGISTER_KEEPER_MAX_BPS]`; the reserve weight
        ///      is implicit (`10000 − keeperBps` — weights sum to 10000 by
        ///      construction, never a stored pair that could drift).
        uint16 recycleRegisterKeeperBps;
        /// @dev Accumulated keeper-gas budget carved from the register
        ///      split (a ledger slice of Diamond VPFI custody, like the
        ///      bucket). Consumption arrives with the keeper-payment
        ///      surface; until then it is a transparency counter.
        uint256 recycleKeeperBudget;
        /// @dev #1347 (M2 PR-5a/5b) — kill switch for the Full VPFI tariff.
        ///      While `false` (the post-deploy default) every Full opt-in is
        ///      treated as a FAILED opt-in (revert `FeeEntitlementDisabled`
        ///      unless the party set `allowFullDowngrade`), so no `C*` is ever
        ///      pulled — the feature ships DARK. Governance MUST NOT flip this
        ///      `true` until the loan-side reward cap (PR-5c) and the
        ///      settlement sweep honoring the lender Full stamp (PR-6) are
        ///      live; enabling earlier lets a Full loan pay `C*` for a
        ///      discount the settlement path would not yet honor. Read via
        ///      {cfgFeeEntitlementEnabled}.
        bool feeEntitlementEnabled;
        /// @dev #1347 (M2 PR-5a/5b) — the Full-tariff coefficient `K`
        ///      (VPFI-1e18 per 1.0 numeraire-unit of list LIF per year). `0` ⇒
        ///      {TARIFF_K_PER_LIF_YEAR_DEFAULT} (5e18). Bounded
        ///      `[TARIFF_K_PER_LIF_YEAR_MIN, TARIFF_K_PER_LIF_YEAR_MAX]` by the
        ///      setter. Read via {cfgTariffKPerLifYear}.
        uint256 tariffKPerLifYear;
        /// @dev #1347 (M2 PR-5a/5b) — per-loan fee-entitlement records. Keyed
        ///      by `loanId`. Zero default ⇒ neither party opted into the VPFI
        ///      discount/tariff path for that loan.
        mapping(uint256 => FeeEntitlement) feeEntitlementByLoanId;
        // #1347 (M2 PR-5a/5b) — the ACCEPTOR's Full VPFI fee-entitlement tariff
        // opt-in, injected by `OfferAcceptFacet._verifyAndBindAccept` from the
        // signed `AcceptTerms.acceptorFull` / `acceptorMaxCStar` /
        // `acceptorAllowFullDowngrade` for the post-mint `chargeFullTariff` +
        // the pre-mint borrower-LIF +10% fold to read. Same transient-injection
        // model as `acceptAckIlliquidLend`: written on every DIRECT accept entry,
        // read ONLY while `acceptAckActive == true` (so a stale value from a
        // prior accept can never leak into a keeper-match fill, which leaves
        // `acceptAckActive == false` — matcher fills carry no acceptor-signed
        // Full, so the acceptor's side stays non-Full there by construction).
        // Not cleared on exit (like `acceptAckIlliquidLend`) — the `acceptAckActive`
        // gate is the load-bearing reset, saving the high-offset SSTOREs the
        // at-EIP-170 accept facet can't spare. Zero-default ⇒ non-Full.
        // APPEND-ONLY TAIL: these MUST stay at the very end of Storage so an
        // in-place diamond refresh never shifts an existing field's slot
        // (Codex #1366 r2 P1).
        bool acceptAckAcceptorFull;
        bool acceptAckAcceptorAllowFullDowngrade;
        uint256 acceptAckAcceptorMaxCStar;
        // #1347 (Codex #1366 r5 P2) — the BORROWER's PRE-MINT free (withdrawable)
        // VPFI balance, snapshotted by `OfferAcceptFacet.chargeBorrowerLifAndDeliver`
        // (which runs BEFORE the offer-collateral lien is released + the loan is
        // minted) and passed to the post-mint `FeeEntitlementFacet.chargeFullTariff`
        // as the borrower's effective free balance in `resolveAndCharge`. Gating
        // the `C*` charge on the SAME balance the pre-mint `+10%` LIF bump was
        // confirmed against stops a direct borrower offer whose VPFI collateral
        // lien is reduced at accept from letting the freed residual pull Full with
        // no paired discount. Append-only tail; overwritten on every ERC-20 accept
        // before the charge reads it, so no cross-accept staleness.
        uint256 acceptAckBorrowerPreFreeVpfi;
        // #1353 (M2 PR-5c) — the loan-side interaction-reward cap. APPEND-ONLY
        // TAIL (kept after the acceptAck transient block; new fields extend the
        // tail without shifting any existing slot). All THREE ship DARK: the cap
        // is enforced only on POST-cutover reward days (`_isArmedDay`, i.e. the
        // ShareOfPool arming = D*), which is unarmed on every current deploy, so
        // these read/write nothing until the operator jointly arms D* with
        // PR-2 + PR-6.
        //
        // `rewardHaircutBps` — `m_reward` policy knob (BPS). `0` is a valid
        //   configured value; {cfgRewardHaircutBps} maps a never-configured `0`
        //   to {REWARD_HAIRCUT_DEFAULT_BPS} (200).
        uint16 rewardHaircutBps;
        // Per-(loanId, side) LIFETIME VPFI paid toward the loan-side cap, shared
        //   across every reward entry for that loanId+side (including after a
        //   lender-sale entry split). side: 0 = Lender, 1 = Borrower (matches
        //   {RewardSide}). Replaces the #1008 per-entry ETH-ratio cap on
        //   post-cutover days.
        mapping(uint256 => mapping(uint8 => uint256)) loanSideRewardPaidVpfi;
        // Per-(loanId, side) cumulative reward-eligible day count credited so
        //   far — the numerator of the early-close / sale-split proration
        //   `loanSideRewardCapEff = loanSideRewardCapOpen × min(days, openDays)
        //   / openDays`. Entries for a loanId+side are adjacent + non-overlapping
        //   (a sale split ends the old window where the new one begins), so the
        //   union of rewarded days equals the sum of each entry's window length.
        mapping(uint256 => mapping(uint8 => uint256)) loanSideRewardedDays;
        // #1351 (M2 PR-2, slice 2a) — the D1 absolute share-of-pool reward cap.
        // APPEND-ONLY TAIL. Ships DARK: written only for ARMED days
        // (`_isArmedDay` = the D* cutover), which is unarmed on every current
        // deploy, so none of this is read or written until the operator jointly
        // arms D* with PR-5c + PR-6.
        //
        // `userSideShareCapBps` — the D1 share knob (BPS of the day's side-half
        //   that ONE user may take on ONE side). A never-configured `0` maps to
        //   {USER_SIDE_SHARE_CAP_DEFAULT_BPS}; {ConfigFacet} range-bounds writes
        //   to [{USER_SIDE_SHARE_CAP_MIN_BPS}, {USER_SIDE_SHARE_CAP_MAX_BPS}].
        //   Lives at the Storage tail, NOT in `ProtocolConfig` — that struct is
        //   embedded ahead of live fields, so appending to it would shift every
        //   subsequent top-level slot.
        uint16 userSideShareCapBps;
        // Per-day cap FAMILY. `CapMode.LegacyEthRatio` (0) = the #1008
        //   entry-independent ETH-ratio threshold in `dayCapThreshold18`;
        //   `CapMode.ShareOfPool` (1) = the D1 absolute per-(user,side) ceiling
        //   in {dayUserSideCapVpfi18}.
        //
        //   LOAD-BEARING: this explicit write is the ONLY D1/legacy switch.
        //   NEVER infer the mode from `dayUserSideCapVpfi18[d] != 0` — a dust or
        //   zero-emission day is legitimately `C == 0` while still being
        //   ShareOfPool, and inferring would silently route it down the
        //   uncapped legacy path. Claim/sweep fail CLOSED on an armed day whose
        //   mode was never written.
        mapping(uint256 => CapMode) dayCapMode;
        // The D1 ceiling `C[d] = sideHalf[d] × userSideShareCapBps / BPS`, in
        //   VPFI 1e18 wei — an ABSOLUTE per-(user, side, day) amount, NOT an
        //   entry-scaled ratio. May legitimately be 0 on dust days.
        //   RETIRED by #1222 M3 B2-b (layout slot kept): the per-SIDE pair
        //   `dayUserSideCapLenderVpfi18` / `dayUserSideCapBorrowerVpfi18`
        //   in the B2-b tail supersedes this single value — no armed day
        //   can predate the flip, so nothing reads it any more.
        mapping(uint256 => uint256) dayUserSideCapVpfi18;
        // Durable remaining-budget ledger: VPFI already routed for
        //   `(user, side, day)` — counting payouts to the USER *and* treasury
        //   forfeit slices, because a forfeit must not open a second budget.
        //   This durability is what makes staggered loan closes safe: without
        //   it, loan A claiming its share and later loan B claiming its share
        //   would each see a full `C` and together exceed it.
        //   side: 0 = Lender, 1 = Borrower (matches {RewardSide}).
        //   Security invariant: `userSideDayPaidVpfi[u][s][d] <= C[d]`.
        mapping(address => mapping(uint8 => mapping(uint256 => uint256)))
            userSideDayPaidVpfi;
        // Per-entry day cursor for the chunked D1 claim walk. `0` means "not
        //   started" and is read as the entry's `startDay`; it advances to
        //   `d + 1` once day `d` has been settled for that entry, and the entry
        //   is marked processed once it passes `endDay`. A pool shortage must
        //   NOT advance this (the day is all-or-nothing and stays retryable).
        mapping(uint256 => uint64) rewardEntryClaimNextDay;
        // ─── #1222 M3 B1 — cross-chain recycled ledger (mesh netting) ──────
        // APPEND-ONLY TAIL. Records-only in B1: Base learns, per chain, how
        // much recycled VPFI exists (availability) and which day it was
        // absorbed on (Ā attribution); nothing reads these for funding until
        // B2 folds them into the day-pool sizing and B3 nets remittances
        // against them.
        //
        // `recycleCreditedCumulative` — LOCAL, every chain: monotonic
        //   cumulative of every recycle-bucket CREDIT ever made on this chain
        //   (incremented in `LibVpfiRecycle.credit`, never decremented — it
        //   counts inflow, not the live balance). Reported on every day-close
        //   so Base's availability ledger self-heals across missed reports.
        uint256 recycleCreditedCumulative;
        // `chainReportedRecycled` — BASE-ONLY per-chain availability ledger:
        //   the highest cumulative ever accepted from chain `c` (Base's own
        //   under its chain id). Monotonic-guarded on write; a stale or
        //   reordered report can never walk it backwards.
        //   Availability is `chainReportedRecycled[c]` less the NET claim
        //   draw `sat(consumed − released)` and less the net repatriation
        //   draw — see {LibVpfiRecycle.mirrorAvailRecycled}, which owns the
        //   operand order. That is what B2/B3 funding and netting draw
        //   against — the HARD backstop bounding every day-credit clamp.
        mapping(uint32 => uint256) chainReportedRecycled;
        // `chainConsumedRecycled` — BASE-ONLY: cumulative recycled Base has
        //   INSTRUCTED chain `c` to consume (B2 `recycleConsume`, B3
        //   netting). **NOT `keeperAllocate`** — this definition listed it
        //   until #1569 armed the field, and that listing is what a
        //   maintainer would follow to fold the earmark back in here and
        //   break the `outstanding + retired == consumed` identity this
        //   block protects. Only `commitLocal` enters the outstanding /
        //   retirement lifecycle, so only it may be counted here; the
        //   earmark has its own draw slot, `chainKeeperAllocDebited`,
        //   exactly as the C2 repatriation draw does and for the same
        //   reason (see the trap named further down this comment). Declared with the ledger so the
        //   block reads as one unit; written from B2 on. It is NOT bounded by
        //   `chainReportedRecycled[c]`: a commitment released un-spent is
        //   legitimately re-committable, so this cumulative can legally
        //   exceed the reported one (report 100 → consume 100 → release 100 →
        //   consume again is healthy at consumed 200 / reported 100). What is
        //   bounded is the NET — `sat(consumed − released) ≤ reported`.
        //   **C2 repatriation does NOT write
        //   this counter** (an earlier revision of this comment listed it as
        //   a future writer — wrong: this counter is one half of the
        //   `outstanding + retired == consumed` identity, and a repatriation
        //   charge here breaks it on the first authorization). The
        //   repatriation draw has its own pair at the struct tail:
        //   `chainRepatriationDebited` / `chainRepatriationReleased`.
        mapping(uint32 => uint256) chainConsumedRecycled;
        // Day-attribution accumulator, per chain, for the clamped
        //   `credited[d]` feed (`Ā`'s per-day attribution — see
        //   `LibVpfiRecycle.recordChainRecycled` for the acceptance rule).
        //   `chainAttributedRecycled[c]` = Σ of every accepted day credit —
        //   the clamp baseline advances ONLY by accepted credit (Codex
        //   #1413 r2), never to the reported cumulative, so the standing
        //   invariant is `chainAttributedRecycled[c] ≤
        //   chainReportedRecycled[c]`: total attributed `Ā` credit can never
        //   exceed the availability the chain actually reported, in ANY
        //   report ordering (delayed days, gaps, late quiet-day closes).
        mapping(uint32 => uint256) chainAttributedRecycled;
        // Accepted (clamped) per-day recycled credit, `[dayId][chainId]` —
        //   the mesh half of the `credited[d]` feed. B1 records it; B2 folds
        //   it into `Ā`. Base's OWN day credit is recorded here too (under
        //   its chain id), so the B2 fold must source `Ā` from this map
        //   exclusively OR exclude Base — never sum it with the local
        //   `recycledCreditedByDay` for the same day (double count).
        mapping(uint256 => mapping(uint32 => uint256)) chainDailyRecycledCredit;
        // Acceptance marker per `[dayId][chainId]` — idempotency for the
        //   attribution write, and the view's "genuine zero vs no report
        //   yet" discriminator.
        mapping(uint256 => mapping(uint32 => bool)) chainRecycledDayAccepted;
        // Per-day Σ of accepted MIRROR day credits (Base's own excluded —
        //   its credit lives in the local `recycledCreditedByDay`),
        //   ASSIGNED once by the day's finalization over exactly the chains
        //   it counted (#2645 r2 — `_finalizeAndWrite` is the one writer),
        //   so the Ā fold is O(1) per day and immune to later
        //   `expectedSourceChainIds` edits (Codex #1414 r1: folding history
        //   through the mutable list would let an ops change rewrite
        //   already-finalized credits).
        mapping(uint256 => uint256) dayMirrorRecycledCredit;
        // ─── #1222 M3 B2-a — two-pass per-chain funding resolution ─────────
        // APPEND-ONLY TAIL. Records-only in B2-a: written at ARMED-day
        // finalization; the broadcast (B2-b) ships each chain its own
        // funded figures and the consumption instructions from here.
        //
        // Per-(dayId, chainId) funded stamp — see {LibMeshFunding}. All
        //   uint256 on purpose (the plan's storage-width rule): the
        //   global-equivalent halves scale funded budgets by `1/p_c,side`,
        //   so a thin chain's tiny nonzero side weight legitimately
        //   produces values far above the actual daily pool.
        mapping(uint256 => mapping(uint32 => ChainDayFunding))
            chainDayRecycledFunding;
        // Per-chain outstanding recycled commitments for MIRROR-LOCALLY
        //   funded slices (`localFunded_c` on mirror chains): reserved at
        //   armed-day finalization, netted out of that chain's availability
        //   for later days, consumed/released from B2-b on. Base-funded
        //   shares (Base's own slice + every top-up) reserve into the
        //   GLOBAL `outstandingCommitRecycled` instead — one bucket, one
        //   ledger, never both for the same VPFI.
        mapping(uint32 => uint256) chainOutstandingRecycledCommit;
        // ─── #1222 M3 B2-b — broadcast V2 + canonical consumer flip ─────────
        // APPEND-ONLY TAIL.
        //
        // Mirror-side whole-day idempotency stamp for the broadcast
        //   ingress's V2 fields: covers every stamped field, so a
        //   re-delivered broadcast can never double-apply the per-chain
        //   funding stamp, the cap-family write, the keeper earmark or the
        //   arrival reservation.
        mapping(uint256 => bool) broadcastV2Applied;
        // Per-SIDE D1 ceilings for armed days (supersede the single
        //   `dayUserSideCapVpfi18` post-`D*`): under per-chain funding the
        //   GLOBAL per-side pools genuinely differ (Σ fundedLender_c ≠
        //   Σ fundedBorrower_c when demand weights force different
        //   funding), so one shared C would cap one side against the
        //   other's pool. Computed on Base from the GLOBAL figures and
        //   broadcast verbatim (mirrors never recompute — config drift).
        mapping(uint256 => uint256) dayUserSideCapLenderVpfi18;
        mapping(uint256 => uint256) dayUserSideCapBorrowerVpfi18;
        // ─── #1222 M3 B2-c — mirror→Base per-loan headroom commitments ──────
        // APPEND-ONLY TAIL.
        //
        // #1222 M3 B2-c — Base-side commitment-GATE state per (day, chain):
        //   `complete` (populated by the B2-d mirror→Base report) gates armed
        //   full-coverage finalization; `remitIneligible` (set by a
        //   force-finalize that closed an armed day without a mirror's complete
        //   commitments) blocks that chain's ShareOfPool remittance until
        //   operator reconciliation. Dormant until B2-d supplies the report.
        mapping(uint256 => mapping(uint32 => ChainDayCommitments))
            chainDayCommitments;
        // ─── #1222 M3 B2-d1 — mirror-side commitment-report accumulation ─────
        // APPEND-ONLY TAIL. A mirror computes its day-D per-side claimable
        // liability by accumulating keeper-fed, mirror-VERIFIED per-ENTRY
        // batches (the keeper cannot inflate or distort — the mirror recomputes
        // each entry's figures from its own storage), then reports one compact
        // per-side total to Base. The unit is the reward ENTRY, not the user:
        // per-entry `min(rawPay_entry, C_side)` is invariant under position
        // transfers (`repointRewardEntry` regroups entries across users after
        // the once-only report) and is the exact supremum of the per-user
        // capped sum over every possible ownership regrouping
        // (`min(a+b, C) ≤ min(a, C) + min(b, C)`) — so the report can never
        // under-state the eventual claimable liability (Codex #1425 r1).
        // Keyed `(dayId, side)`:
        //   `commitmentLiabilityAccum18`     Σ min(rawPay_entry, C_side) — the liability.
        //   `commitmentConservationAccum18`  Σ perDayNumeraire18 — the completeness proof:
        //                                    a side is COMPLETE iff this equals the chain's own
        //                                    `totalSideInterestNumeraire18[d]` (no maintained
        //                                    active-unit count needed — a missing entry understates
        //                                    the sum and fails the check; delays, never zeroes).
        //   `commitmentEntryCursor`          last entry id accumulated, STRICTLY INCREASING
        //                                    across and within batches ⇒ no double-count.
        // `commitmentReportSent[dayId]` marks the report dispatched to Base (whole-day idempotency,
        // both sides). Mirror-only; Base never writes these.
        mapping(uint256 => mapping(uint8 => uint256)) commitmentLiabilityAccum18;
        mapping(uint256 => mapping(uint8 => uint256)) commitmentConservationAccum18;
        mapping(uint256 => mapping(uint8 => uint256)) commitmentEntryCursor;
        mapping(uint256 => bool) commitmentReportSent;
        // ─── #1222 M3 B2-d2 — delivered-backing remit ledger ────────────────
        // APPEND-ONLY TAIL. Every reward-budget remittance reserves into a
        // `RemitReservation` BEFORE dispatch (CEI) under a Base-generated
        // `remitId` (the wire echo key — a CCIP message cannot carry its own
        // `messageId`, so the §M3 messageId binding is the post-send
        // annotation on the reservation + the reverse index below, never the
        // payload). The reservation finalizes exactly once on the mirror's
        // authenticated ack (or the ADMIN force-finalize valve) and can be
        // RELEASED (ADMIN, evidenced, never-will-execute terminal) — which
        // re-opens its days for funding and restores the emission counters
        // and outstanding commitments, but never re-credits `recycleBucket`
        // (the tokens sit locked in the CCIP token pool, genuinely outside
        // Diamond custody; re-crediting rides B2-d5's Ā-excluded
        // custody-credit class once they physically return).
        //
        // Base-only except `receivedRemits` (mirror-only receipt records the
        // ack path echoes from).
        uint256 remitReservationNonce;
        mapping(uint256 => RemitReservation) remitReservations;
        mapping(bytes32 => uint256) remitIdByCcipMessageId;
        // Terminal day-close marker: `dayClosedByRemitId[c][d]` names the
        //   reservation that closed the (chain, day) — set for EVERY armed
        //   gate-passing day a batch covers, including a clamped-to-zero day
        //   (`rewardBudgetRemitted` keeps amount semantics and cannot mark a
        //   zero), so a closed day's commitments release exactly once and the
        //   day never lingers half-open. Cleared on release (day re-fundable).
        //   #918 — an ordinary day's whole slice may go in several parts
        //   (`remitDayLedger`), each its own reservation; the marker is
        //   written when the day becomes WHOLE and names the part that
        //   completed it. A release of ANY live part of the day deletes it,
        //   whichever part set it: the day owes the released amount again.
        //   A compensation (manual) day keeps the single-reservation rule.
        mapping(uint32 => mapping(uint256 => uint256)) dayClosedByRemitId;
        // Per-chain in-flight vs ack-finalized aggregates (observability +
        //   the d3 netting inputs; the per-day clamp itself collapses to the
        //   day-close state machine above — a day's whole slice funds at
        //   most once, possibly across several parts, #918).
        mapping(uint32 => uint256) remitPendingTotal;
        mapping(uint32 => uint256) remitAckedTotal;
        // Mirror-side receipt records, keyed by the echoed `remitId` (0 =
        //   legacy pre-d2 delivery — no receipt, no ack, no reservation).
        // Keyed by keccak256(abi.encode(remitter, remitId)) — Codex #1426
        //   r4: remit ids restart per canonical DEPLOYMENT and the mirror
        //   cannot reconstruct deployment identity from local config, so the
        //   identity travels IN the remit payload (Base embeds its own
        //   address — immutable, messenger-authenticated message data) and
        //   receipts from different deployments simply CO-EXIST under
        //   distinct keys: no collision, no supersession ordering, and the
        //   ack echoes the recorded remitter for Base's self-check.
        mapping(bytes32 => ReceivedRemit) receivedRemits;
        // ─── #1222 M3 B2-d3 — RETIRED (#1944) ───────────────────────────────
        // APPEND-ONLY TAIL. Was the per-day "reservation done" flag that let
        // a replay complete a reservation a pre-d3 receiver had missed. Every
        // chain is a fresh deploy (owner decision O1 = A), so no day is ever
        // applied without its reservation: the reservation runs once, under
        // `broadcastV2Applied`. Kept for the append-only layout; nothing
        // reads or writes it.
        mapping(uint256 => bool) retiredMirrorRecycleCommitReserved;
        // ─── #1222 M3 B2-d5 — relocated-custody counter ──────────────────────
        // APPEND-ONLY TAIL. Lifetime Σ of RECYCLED VPFI that arrived on this
        // chain as a Base-funded remit top-up and was credited to
        // `recycleBucket` purely to give the claim path real backing — NOT
        // first-time absorption. A relocation advances this counter INSTEAD
        // of `recycleCreditedCumulative`, so these tokens never reach the
        // figure a mirror REPORTS to Base.
        //
        // Why the separation is load-bearing (design record §2f.2/§2f.3):
        // the day-close reports `recycleCreditedCumulative`, `recordChainRecycled`
        // ratchets `chainReportedRecycled[c]` to it, and B2-d3's
        // `_mirrorAvailable` = `reported` net of the claim and repatriation
        // draws offers the remainder to
        // Base as that mirror's committable LOCAL funding. Counting relocated
        // custody there would re-offer Base's own already-spent top-up as
        // mirror-local availability, and would additionally widen the Ā
        // attribution headroom (`min(forDay, reported − attributed)`) — so
        // skipping the `recycledCreditedByDay` day-bucket alone is NOT
        // sufficient. The bucket-composition relation (see
        // `recycleReleasedRemitStrandedCumulative`) is what lets an external
        // checker see a relocation that advanced the wrong counter.
        //
        // Never decremented.
        uint256 recycleCustodyRelocatedCumulative;
        // ─── #1222 M3 B3 — commitment-retirement signal + per-chain books ──
        // APPEND-ONLY TAIL. B2-d3 books a mirror's locally-funded slice into
        // `chainConsumedRecycled[c]` (the instruction cumulative) and
        // `chainOutstandingRecycledCommit[c]` (the reservation ledger), but
        // Base had no authenticated view of what the mirror then did with
        // those reservations — so the reservation ledger only ever grew, and
        // a commitment RELEASED un-spent (forfeit / RL-3 expiry, tokens never
        // left the bucket) was lost from Base's availability model forever.
        // B3 closes both books with two mirror-local cumulative counters
        // reported on the day-close (see the design record
        // `Vpfi1222B3SourceScopedNettingDesign.md`).
        //
        // `recycleCommitRetiredCumulative` — LOCAL, every chain: monotonic Σ
        //   of every ACTUAL decrement applied to `outstandingCommitRecycled`,
        //   whether by a claim (`consume`) or by a forfeit/expiry
        //   (`releaseCommitment`). Counts the actual decrement, never the
        //   requested amount: both primitives floor the outstanding sum at
        //   zero for bounded cap-trim dust, and counting the request would
        //   over-report retirement on a chain whose outstanding is exhausted.
        uint256 recycleCommitRetiredCumulative;
        // `recycleCommitReleasedCumulative` — LOCAL: the RELEASE-only subset
        //   of the above (retired WITHOUT a payout, so the tokens stayed in
        //   this chain's bucket and are committable again). `released ≤
        //   retired` by construction. This is the half that restores
        //   availability on Base; the consumed half is genuinely spent.
        uint256 recycleCommitReleasedCumulative;
        // `chainRetiredRecycledCommit` — BASE-ONLY per-chain ratchet of the
        //   reported retirement cumulative. Monotonic-guarded on write AND
        //   clamped to `chainConsumedRecycled[c]` on ingest, so Base trusts a
        //   mirror for TIMING only, never for magnitude — a chain can never
        //   report retiring more than Base instructed it to fund.
        //   `chainOutstandingRecycledCommit[c] == chainConsumedRecycled[c] −
        //   chainRetiredRecycledCommit[c]` holds at every instant, INCLUDING
        //   with broadcasts in flight: Base's outstanding is (instructions not
        //   yet applied) + (mirror's live outstanding) = (instructed −
        //   applied) + (applied − retired), and the `applied` term cancels.
        mapping(uint32 => uint256) chainRetiredRecycledCommit;
        // `chainReleasedRecycledCommit` — BASE-ONLY per-chain ratchet of the
        //   reported RELEASE cumulative; clamped to the ratcheted retired
        //   figure and to `chainConsumedRecycled[c]`. It re-credits
        //   availability by reducing the NET INSTRUCTION draw that is
        //   subtracted from `reported_c` ("claim draw" until #1349:
        //   `chainConsumedRecycled` is booked when Base INSTRUCTS at
        //   finalization, not when a user claims, and Base has no
        //   authenticated view of mirror claims at all) — see
        //   {LibVpfiRecycle.mirrorAvailRecycled} for
        //   the operand order; it is subtraction-first and is not restated
        //   as a sum here, because the sum form overflows on a hostile
        //   report.
        //   The clamp is the load-bearing safety bound — `released_c ≤
        //   consumed_c` forces `avail_c ≤ chainReportedRecycled[c]`, so the
        //   self-heal can never re-offer the Base-funded custody d5
        //   deliberately excluded from the reported cumulative ("phantom
        //   availability").
        mapping(uint32 => uint256) chainReleasedRecycledCommit;
        // #3851: retired. The matched lender offer's id now travels in the fill
        // value (`LibCarried.Fill.lenderOfferId`). The slot keeps its place and
        // is no longer written or read.
        uint256 retiredMatchLenderAuthOfferId;
        // ─── #1444 / #1446 — released-remit stranded cumulative ────────────
        // APPEND-ONLY TAIL. CANONICAL-WRITE-ONLY — which is NOT the same as
        // "zero on every mirror" (Codex #1448 r1). Only
        // {RewardRemittanceFacet.releaseRemitReservation} advances it and
        // that is `onlyCanonical`, so a Diamond that has only ever been a
        // mirror holds 0 — but the role is a MUTABLE admin setting, so a
        // Diamond demoted after accruing this keeps whatever it accrued.
        // A consumer must scope the allowance to the LIVE role and never
        // assume the stored value is zero.
        //
        // Why it exists: {LibVpfiRecycle.restoreReleasedRemit} is the one
        // primitive that moves a recycled ledger figure WITHOUT a matching
        // token movement, which left two external checks unable to be strict
        // (`ops/mesh-watcher`, #1443). Recording what it moved makes both
        // exact from view calls alone — no log scanning.
        //
        // `recycleReleasedRemitStrandedCumulative` — Σ of the ACTUAL
        //   `paidOutRecycled` decrements applied by a release. That is the
        //   VPFI that physically left the bucket and did not come back: it
        //   sits in the transport's custody.
        //
        //   The WHOLE sent share, a correction notwithstanding (Codex #2206
        //   r9): consumption a correction had meanwhile inherited to the
        //   fresh side is UN-INHERITED by the release first — the units
        //   return to the entry's recycled record, spent and uncharged, and
        //   the payout figure takes the consumption back through
        //   `recycleReattributedInCumulative` — so the reversal recorded here
        //   is the full physical loss and the coverage relation below sees
        //   all of it. A fresh-side twin of this counter is therefore not
        //   needed: nothing a release strands is the fresh side's.
        //
        //   Deliberately the SENT share, never the pre-clamp `recycledFull`
        //   (Codex #1448 r1 P1). A liability-clamped remit sends only part of
        //   its recycled commitment; `consume` debits that part while
        //   `releaseCommitment` retires the residual WITHOUT moving tokens —
        //   so the residual is still sitting in `recycleBucket`. Counting
        //   `recycledFull` as backing would count that residual twice and
        //   introduce `recycledFull - recycledSent` of nonexistent slack in
        //   the coverage check below, which a later real shortfall could hide
        //   inside. It also records the actual decrement rather than the
        //   request, because the reversal floors at zero — the same
        //   discipline `consume`/`releaseCommitment` apply to `retired`.
        //
        //   It completes TWO relations:
        //
        //   1. BUCKET COVERAGE — `recycleBucket + <this> >=
        //      outstandingCommitRecycled`. A release restores the commitment
        //      while deliberately not re-crediting the bucket, so plain
        //      `bucket >= outstanding` has a legitimate failure path on the
        //      canonical chain and could only ship as an advisory there.
        //      Adding the stranded total restores the relation EXACTLY:
        //      the release lowered the bucket by exactly this amount.
        //
        //   2. BUCKET COMPOSITION — checked in BOTH directions:
        //        recycleCreditedCumulative + recycleCustodyRelocatedCumulative
        //          + recycleReattributedInCumulative
        //          <= recycleBucket + paidOutRecycled + <this>
        //             + recycleRepatriatedOutCumulative
        //             + recycleReattributedOutCumulative               (exact)
        //      and the reverse, with its own slack:
        //        recycleBucket + paidOutRecycled + <this>
        //          + recycleRepatriatedOutCumulative + recycleReattributedOutCumulative
        //          <= recycleCreditedCumulative + recycleCustodyRelocatedCumulative
        //             + recycleReattributedInCumulative + slack
        //      The external checkers (`ops/mesh-watcher`, the mesh
        //      invariants) restate it from the published terms. #1568 C2
        //      added the repatriated-out
        //      destination; #1566 closure 2 cutover PR 2 the two
        //      reattribution terms of a reclassification (Codex #2206 r9).
        //
        //      The REVERSE direction is the one that catches an arrival
        //      raising `recycleBucket` WITHOUT advancing
        //      `recycleCustodyRelocatedCumulative` — that makes the forward
        //      form LOOSER, and the derived-cumulative check agrees with the
        //      chain because it reads the same missing slot. A write-site
        //      audit against the forward form alone would therefore call that
        //      regression compliant. Slack only on the reverse, because
        //      `consume`'s bucket floor widens that side only.
        //      which holds at every write site (`credit` and
        //      `creditCustodyRelocated` add to exactly one term on each side;
        //      `consume` moves bucket → paidOut; `releaseCommitment` touches
        //      neither; this primitive moves paidOut → here). An inequality
        //      rather than an equality ONLY because `consume` floors the
        //      bucket for bounded cap-trim dust, which can only widen the
        //      right side. It is what catches a regression in the B2-d5
        //      custody EXCLUSION itself (#1446): if `creditCustodyRelocated`
        //      ever also advanced `recycleCreditedCumulative`, the left side
        //      would jump by twice the credit against a right side that moved
        //      once. Comparing the reported cumulative against Base cannot see
        //      that — both derive from the same helper and inflate together.
        //
        //   NEVER DECREMENTED, and the two relations disagree about whether a
        //   future canonical physical-recovery ceremony should change that —
        //   so adding one is a design step, not a mechanical edit:
        //     - COMPOSITION requires it stay. Recovery via
        //       {creditCustodyRelocated} raises `recycleBucket` AND
        //       `recycleCustodyRelocatedCumulative` by the same amount, so
        //       both sides move together and the relation still holds.
        //       Decrementing here would lower the right side alone and page
        //       on every healthy recovery (Codex #1448 r1).
        //     - COVERAGE wants a LIVE figure. Once tokens are back in the
        //       bucket they are counted there, so continuing to add them here
        //       leaves permanent slack.
        //   Nothing re-credits released backing on the canonical chain today
        //   ({creditCustodyRelocated} runs only on the mirror-side arrival
        //   path), so live == cumulative and one counter is exact. A recovery
        //   ceremony must SPLIT them: keep this one for composition, and add
        //   a separate recovered total for coverage to net against.
        uint256 recycleReleasedRemitStrandedCumulative;
        // ── RETIRED (#2875) — the #1448 upgrade-in-place seeding state ────
        // Nine slots that existed only to migrate a Diamond refreshed over
        // live pre-#1222 / pre-#1448 state: the "recycled accounting has
        // run" flag (r4) and the released-remit stranded-seed ceremony's
        // applied flag, scan state, race baselines and the release count it
        // backfilled (r5–r14). Every chain reaches this build by fresh
        // deploy (owner decision O1 = A), so every recycled counter starts
        // at zero with the Diamond and is exact from the first credit; the
        // ceremony and the flag are removed. Kept in place, never written
        // and never read, so the layout is unchanged.
        bool retiredRecycleAccountingSeeded;
        bool retiredRecycleStrandedSeedApplied;
        uint256 retiredRecycleStrandedSeedTarget;
        uint256 retiredRecycleStrandedSeedCursor;
        uint256 retiredRecycleStrandedSeedAccum;
        uint256 retiredRecycleStrandedSeedBaseline;
        uint256 retiredRecycleStrandedSeedCounted;
        uint256 retiredRemitReleasedCount;
        uint256 retiredRecycleStrandedSeedBaselineCount;
        // ── Lender-sale listing lifecycle (appended slots) ────────────────
        // `saleRelistCooldownUntil` — per-loan timestamp before which a new
        //   lender-sale listing may not be created. Stamped whenever a live
        //   listing ends WITHOUT completing (seller cancel, expiry teardown,
        //   lazy-clear of an expired vehicle) to
        //   `block.timestamp + SALE_RELIST_COOLDOWN_SECONDS`, giving the
        //   borrower a guaranteed action window on their re-unblocked
        //   partial-repay / collateral-withdrawal paths before the freeze can
        //   be re-established. NOT stamped on completion (the position
        //   changed hands; the new lender starts unencumbered) and never
        //   read for terminal loans (they can't relist regardless).
        mapping(uint256 => uint64) saleRelistCooldownUntil;
        // `recycledCreditedPreLaunch` (#1504) — APPENDED AT THE TAIL, not
        //   placed beside `recycledCreditedByDay` where it belongs
        //   logically. Inserting it mid-struct shifts `dayPoolStamp` and
        //   every later member by a slot, so a Diamond REFRESHED IN PLACE
        //   would stop seeing its own governor, remittance and commitment
        //   state and would overwrite unrelated values on the next write
        //   (Codex #1508 r1 P1). The struct's own rule calls reordering
        //   free pre-launch, which is true of MAINNET and false of the
        //   deployed testnets, which are upgraded in place — and those are
        //   exactly where this recycling ledger is being exercised.
        //
        /// @dev Absorption credited while the emission schedule is INACTIVE,
        ///      kept out of the day series entirely (#1504).
        ///
        ///      These credits are real and the tokens are in the bucket —
        ///      `recycleBucket` and {recycleCreditedCumulative} count them
        ///      exactly as before, so backing, availability and every
        ///      cumulative are unchanged. What changes is attribution: they
        ///      used to land in `recycledCreditedByDay[0]`, which made day 0
        ///      the sum of an arbitrarily long pre-launch period AND the
        ///      first scheduled day, inseparably.
        ///
        ///      Two things went wrong with that. The published per-day series
        ///      showed a day-0 bucket that could dwarf every real day, and
        ///      `Ā` — a trailing MEAN DAILY rate — folded it in for a full
        ///      window at programme start, sizing the earliest coupled
        ///      budgets off value no single day produced. A stock must not
        ///      inflate a rate.
        ///
        ///      Deliberately NOT fed into the trailing fold: nothing is lost,
        ///      because the value still backs the bucket and still raises
        ///      availability, which is a separate clamp. It simply stops
        ///      pretending to be a day's activity.
        uint256 recycledCreditedPreLaunch;
        // `riskTierMutation` (#1522) — APPENDED AT THE TAIL (the in-place-
        //   upgrade rule above: inserting mid-struct shifts every later
        //   member's slot on the testnet diamonds that upgrade in place).
        //
        /// @dev Per-vault TIER MUTATION NONCE: incremented by EVERY tier
        ///      write (`RiskAccessFacet._applyTier`), never reset. The #1522
        ///      checked setter compares it (plus the live terms version)
        ///      against the client's observed values — a single monotonic
        ///      counter subsumes every field a tier write touches
        ///      (`userRiskAccess`, `riskTierVersionAt`, `riskTierSettled`,
        ///      `riskTierUnlockAt`), so an A→B→A sequence that restores the
        ///      raw tier + anchor still moves the nonce and reverts the
        ///      stale write (Codex #1528 r1).
        mapping(address => uint64) riskTierMutation;
        // `rewardBudgetArmedFreshReceived` + `rewardBudgetFreshUncounted`
        //   (#1434 P1-a) — APPENDED AT THE TAIL, same in-place-upgrade rule.
        //
        /// @dev ARMED-ATTRIBUTABLE DELIVERED-FRESH cumulative on this chain:
        ///      Σ of the fresh component of every reward-budget delivery that
        ///      BOTH arrived with its fresh/recycled composition established
        ///      on the wire AND covers only days at or after this chain's
        ///      `governorCommitArmedFromDay`. Anything failing either test
        ///      contributes nothing here and lands in
        ///      `rewardBudgetFreshUncounted` instead.
        ///
        ///      Exists because `poolRemaining()` is NOT a delivered-funding
        ///      bound on a mirror: it is the GLOBAL 69M cap less LOCAL
        ///      payouts, so every mirror independently believes it owns the
        ///      whole pool. What actually limits a mirror is what Base sent
        ///      it. #1497's claim-time gate bounds payout by un-earmarked
        ///      BALANCE, which is strictly better than nothing but still
        ///      lets stray VPFI (a donation, an operator top-up meant for
        ///      something else) be paid out as fresh reward without Base's
        ///      `rewardBudgetRemittedGlobal` ever seeing it.
        ///
        ///      WHY BOTH TESTS, and why neither is a baseline (Codex #1556
        ///      r1 P1 ×2): the first shape of this counter was a lifetime
        ///      receipt cumulative that a later subtraction netted against a
        ///      payout snapshot taken at arming. Baselining ONE side of a
        ///      subtraction is what made it unsound — funding delivered AND
        ///      spent before arming had its spend erased by the snapshot
        ///      while its receipt survived, reporting spent tokens as
        ///      reusable headroom. Counting only armed-attributable flow
        ///      needs no baseline on either side and cannot develop that
        ///      skew, because the pre-arming delivery never enters.
        ///
        ///      DELIBERATELY CONSERVATIVE at the cutover boundary. A remit
        ///      may cover armed and unarmed days together — `LibRemitDayLedger.planDay`
        ///      decides armedness per day and the batch carries one summed
        ///      amount — and the wire does not break the total down by day.
        ///      Such a batch is counted as ZERO fresh rather than
        ///      apportioned, which UNDER-states this chain's funding. That
        ///      direction defers a claim until more funding lands
        ///      (recoverable, and visible in `rewardBudgetFreshUncounted`);
        ///      the other direction would let a chain pay fresh nobody sent
        ///      it. Making it exact needs Base to put its per-remit armed
        ///      fresh on the wire, which rides the #1434 §2f.4 tag
        ///      evolution P2 already requires — not a second tag for this.
        ///
        ///      WRITTEN but not yet READ — P1-a is the accounting slice. The
        ///      bound it feeds (delivered fresh less armed fresh PAID) needs
        ///      the paid side, which the splits do not report today: a
        ///      loan-side-capped split keeps `armedFresh` whole for
        ///      commitment retirement while `total` sheds the capped-off
        ///      part, so no combination of the returned fields is the amount
        ///      actually paid.
        ///
        ///      #1434 P1-b LANDED that paid side as
        ///      `rewardBudgetArmedFreshPaid` (see the tail of this struct)
        ///      and lifted the mirror armed-day pricing halt this note was
        ///      waiting on, so the bound is now live: read it through
        ///      {LibInteractionRewards.deliveredFreshBound}, never by
        ///      differencing these fields by hand — it must SATURATE,
        ///      because the received side below carries an unwind and can
        ///      legitimately fall below the paid side after a released or
        ///      reclassified delivery. The paid side is charged at the TWO
        ///      outflow chokepoints (#1566 closure 2: the claim's delivery and
        ///      the reward-absorption credit) rather than derived from these
        ///      splits, precisely because of the shape described above.
        ///
        ///      #1566 closure 2 — VINTAGE-BLIND since then, despite the name:
        ///      Σ of the authenticated FRESH component of every
        ///      composition-known delivery, whatever days it funds. The
        ///      armed-attributable test was retired together with the
        ///      armed-only paid charge, because a ledger whose two sides
        ///      count different nouns cannot bound the balance both spend.
        ///      The field keeps its name: renaming a storage field is a
        ///      layout event the provenance walker gates on.
        uint256 rewardBudgetArmedFreshReceived;
        /// @dev The reconciliation counterpart: Σ of the fresh-looking value
        ///      this chain holds without counting it — an activated
        ///      delivery's transport epoch until its draws type it, and
        ///      quarantined compensation or a demoted provisional hold until
        ///      its return.
        ///
        ///      A typed (pre-activation) delivery never adds here: its split
        ///      is whole by construction (the receiver sends the fresh share
        ///      as what landed less the scaled recycled share) and the ingress
        ///      refuses any other (#2910). The unstated-composition and
        ///      flooring-residue sources this counter once caught belonged to
        ///      retired wires. Read the pair together —
        ///      `{RewardRemittanceLensFacet.getDeliveredFreshPosition}`
        ///      returns both — and a non-zero value here is the signal that
        ///      this chain's counted funding understates what Base actually
        ///      sent.
        uint256 rewardBudgetFreshUncounted;
        /// @notice #1222 M4 C1 (#1567) — the surplus-flag multiple `N`.
        ///         A chain is flagged operator-visible when its
        ///         `availRecycled` exceeds `N ×` its trailing average daily
        ///         recycled budget (window
        ///         {RECYCLE_SURPLUS_WINDOW_DAYS}).
        /// @dev **`0` means the flag is DARK** — the deploy default, and NOT
        ///      a reset-to-default sentinel. This is the
        ///      `rewardClaimHorizonDays` shape, deliberately not the
        ///      `recycleMarginBps` one: there is no safe universal `N`, and
        ///      an ops flag that fires before an operator has chosen a
        ///      threshold is noise that trains people to ignore it.
        ///      Bounded above by {RECYCLE_SURPLUS_MULTIPLE_MAX}.
        ///
        ///      Flagging only — **nothing moves**. Disposition of a flagged
        ///      surplus is C2's job (#1568), and the design is explicit that
        ///      surplus movement is always a deliberate, bounded,
        ///      protocol-controlled disposal.
        uint16 recycleSurplusMultiple;
        // ── C2 Mode-A repatriation draw ledger (#1568) ────────────────────
        // `chainRepatriationDebited` — BASE-ONLY: the NET recycled value
        //   currently drawn out of chain `c`'s availability for
        //   planned-surplus repatriation (Mode A): charged when an
        //   authorization is issued — before any mirror send — and
        //   DECREMENTED by an authenticated cancellation ACK (the only
        //   release path). Net-in-place rather than a gross cumulative
        //   (Codex #1608 r1 P2): under hostile near-max reports a cancelled
        //   near-max draw would pin a gross cumulative at ~2^256 and wedge
        //   every later authorization on overflow. Deliberately its OWN
        //   ledger: charging `chainConsumedRecycled` instead would break the
        //   `outstanding + retired == consumed` commitment identity on the
        //   first authorization (plan §M4 correction; §3.6a constraint 2).
        //   IS §3.6a's `(repatDebited − repatReleased)` net, and enters
        //   availability as the second term of
        //   `LibVpfiRecycle.mirrorAvailRecycled` — never anywhere else.
        mapping(uint32 => uint256) chainRepatriationDebited;
        // `chainRepatriationReleased` — BASE-ONLY: LIFETIME cumulative
        //   released back by authenticated cancellation ACKs. Monotonic,
        //   pure observability (the live availability term above is already
        //   net) — the watcher and operators reconstruct release history
        //   from it; nothing on-chain reads it back.
        mapping(uint32 => uint256) chainRepatriationReleased;
        // `repatAuthorizations` — BASE-ONLY: the terminal ledger for every
        //   Mode-A instruction (§3.6a constraint 5). Keyed by the Base-local
        //   `repatAuthNonce` id; the wire carries `(address(this), authId)`
        //   so a rotated Base deployment's records can never collide with a
        //   prior era's (5b's era binding — the RETURN must echo the issuing
        //   deployment and the ingress accepts only its own).
        mapping(uint256 => RepatriationAuthorization) repatAuthorizations;
        // Monotonic id source for `repatAuthorizations`. First id is 1 —
        //   0 stays "no authorization" everywhere.
        uint256 repatAuthNonce;
        // MIRROR-ONLY: the instruction state machine, ALL of it in Diamond
        //   storage deliberately — §3.6a 5b/5c's rotation gaps came from
        //   handler-local markers, and a stateless transport satellite
        //   cannot recreate them. Key = keccak256(issuingBase, authId).
        //   States: 0 none · 1 pending · 2 executed · 3 tombstoned.
        //   Execution marker and tombstone are the SAME slot, so their
        //   mutual exclusion (5c) is structural rather than checked.
        mapping(bytes32 => uint8) repatInstructionState;
        // MIRROR-ONLY: the instructed amount per instruction key — what the
        //   execute step debits and declares, exactly (6a's Mode-A
        //   exact-match binding reads it back at Base ingress).
        mapping(bytes32 => uint256) repatInstructionAmount;
        // MIRROR-ONLY: cumulative recycled value repatriated OUT of this
        //   chain's bucket (§3.6a constraint 2a's monotonic outflow
        //   counter). Enters the §7 #8 composition identity as its own
        //   destination term — never `paidOutRecycled`, which means "reward
        //   paid to users" and would book a payout that never happened.
        uint256 recycleRepatriatedOutCumulative;
        // BASE-ONLY: tracked shortfall per authorization id — a short Mode-A
        //   arrival (fee-on-transfer on the return leg) closes the
        //   authorization at its DECLARED amount with the gap recorded here,
        //   never silently resized (§3.6a constraint 6a/7 interaction: the
        //   source debit must not scale to `actualReceived`).
        mapping(uint256 => uint256) repatShortfall;
        // Transport satellites (constraint 3: the mirror Diamond is already
        //   the buyback channel's one-to-one handler, so repatriation gets
        //   its own satellites). Zero = C2 is DARK on this deployment: every
        //   repatriation entry point reverts until the operator configures
        //   them.
        address repatriationSender; //   mirror-side outbound escrow/sender
        address repatriationReceiver; // Base-side inbound endpoint
        // #1568 C2 part 2 (Codex #1618 r1→r7) — this chain's CCIP
        //   TokenAdminRegistry, through which the lane-capacity bounds
        //   resolve the ACTIVE VPFI pool live (`getPool(vpfiToken)`). A
        //   Mode-A return travels as ONE CCIP token message and consumes
        //   BOTH the mirror pool's outbound limiter and Base's inbound
        //   one; a single request above either capacity is rejected
        //   permanently, which would strand the authorization's draw
        //   until the cancellation ceremony. Five review rounds showed
        //   that ANY stored copy of transport state (recorded
        //   capacities, arming ceremonies, ordering rules — and in r7,
        //   a stored pool address across a CCT pool rotation) goes
        //   stale on some documented operator path — so the whole chain
        //   is resolved live at the point of use: registry → active
        //   pool → lane supported? → live bucket. authorize checks
        //   Base's INBOUND capacity, execute the mirror's OUTBOUND, and
        //   nothing has to be armed, recorded, ordered, or kept in
        //   sync. Zero = transport dark (fail-closed, like the
        //   endpoints); the registry itself is permanent Chainlink
        //   chain infrastructure, the one address that never rotates.
        address repatriationTokenAdminRegistry;
        // ─── #1434 P2-w1 — V3 broadcast day clock + versioned lapse schedule ─
        // BOTH SIDES: the day's frozen lapse clock. Base writes it ONCE inside
        //   `_finalizeAndWrite` (never read live at send — R2a: two sends of
        //   the same finalized day must carry byte-identical clock facts); a
        //   mirror installs it only from an authenticated V3 broadcast
        //   (`RewardReporterFacet.onRewardBroadcastV3Received`), in the same
        //   call that applies the day's figures. `finalizedAt == 0` ⇒ no
        //   clock: the day is not finalized on Base, or its broadcast has
        //   not landed on a mirror, and it is neither lapse-eligible nor
        //   priceable as a zeroed day (design §1.1 — both P2 machines gate
        //   on it).
        mapping(uint256 => DayLapseClock) dayLapseClock;
        // BASE-ONLY: frozen per-(day, destination) R1 zeroed marker — the
        //   value of `chainDayCommitments[d][dest].remitIneligible` AT
        //   finalization. The live flag is operator-clearable
        //   (`reconcileCommitmentRemitEligibility`), so re-broadcast
        //   determinism requires this frozen copy: a reconcile between two
        //   sends of the same day must not change what the wire says.
        mapping(uint256 => mapping(uint32 => bool)) dayZeroedForDest;
        // MIRROR-ONLY: this chain's R1 zeroed marker as delivered by the V3
        //   broadcast (`zeroedForDest` for THIS destination).
        mapping(uint256 => bool) dayDeliberatelyZeroed;
        // MIRROR-ONLY: the Base deployment whose V3 broadcast installed this
        //   day's clock (§2h constraint 20 era binding — the d2 ACK
        //   precedent). A V3 packet naming a different `baseDeployment` for a
        //   day with a recorded era is rejected: a delayed broadcast from a
        //   retired Base deployment must never install its clock, schedule or
        //   zeroed marker into the new era.
        mapping(uint256 => address) dayClockEra;
        // BASE-ONLY: the current lapse-schedule version (R5). 0 = no schedule
        //   has ever been set; days finalized under version 0 freeze a
        //   zero-parameter clock and are NOT lapse-eligible (the w4 lapse
        //   terminals additionally gate on a nonzero frozen version — a zero
        //   `lapseWindowSeconds` must never read as "lapse immediately").
        uint32 lapseScheduleCurrentVersion;
        // BASE-ONLY: version → parameter set. Append-only: a change is a NEW
        //   version, never an edit in place — a finalized day prices its
        //   clocks under its frozen `scheduleVersion` forever (the R5 race:
        //   a later parameter change must not retroactively move an
        //   already-finalized day's expiry).
        mapping(uint32 => LapseScheduleParams) lapseSchedules;
        // MIRROR-ONLY (#1632 r1 P1): the CURRENT Base deployment this
        //   mirror accepts V3 clock facts from — the explicit era ground
        //   truth. The per-day `dayClockEra` record alone cannot defend the
        //   FIRST install: nothing is recorded yet, and the CCIP lane
        //   authenticates the shared remote MESSENGER, not the Diamond
        //   generation behind it — so after a Base rotation, a retired
        //   deployment's in-flight packet would win the race and poison the
        //   day's era permanently. Zero = V3 ingress is DARK on this mirror
        //   (fail-closed; packets stay failed-but-re-executable CCIP
        //   messages until the operator arms this, exactly the repatriation
        //   endpoint posture). Rotated by the same ceremony that rotates
        //   the Base deployment.
        address baseRewardDeployment;
        // MIRROR-ONLY (#1632 r2): the last NONZERO era ever configured —
        //   the yardstick {RewardReporterFacet.setBaseRewardDeployment}'s
        //   rebind check reads (#1566 slice 4 PR B), tracked against the
        //   last NONZERO value (not the live config) so a disarm/re-arm
        //   cycle cannot smuggle a rebind past it.
        address rewardEraLastNonzero;
        // RETIRED (#1944): was the one-way "an era rotation happened" flag
        //   that closed the identity-less kind-2 / kind-5 broadcast wires.
        //   Those wires are gone, and every day is applied with its era
        //   recorded, so nothing is left for it to gate. Kept for the
        //   append-only layout; nothing reads or writes it.
        bool retiredRewardEraRotated;
        // ─── #1434 P2-w2 — compensation ingress + arrival reservation ────
        // MIRROR-ONLY: Σ of quarantined compensation arrivals (§2.2's
        //   token-safe rejection + §4.1). The ONE ratified subtrahend added
        //   to `LibVpfiRecycle.backingPosition`: quarantined tokens sit in
        //   the Diamond's balance awaiting the R4 return (w5), and without
        //   the reservation an ordinary fresh claim could spend them first.
        //   A protocol-maintained LEDGER like `recycleBucket` — NOT another
        //   entry in the balance-owner enumeration #1555 forbade.
        uint256 strandedRecoveryReserved;
        // MIRROR-ONLY: per-receipt quarantine records, keyed exactly like
        //   receipts (`keccak256(remitter, remitId)`) so the R4 return can
        //   name what it repatriates.
        mapping(bytes32 => StrandedRecovery) strandedRecoveries;
        // MIRROR-ONLY: per-day compensation state (§2.2 cases b/c). The
        //   per-side pools are the day's payable compensated obligation —
        //   PRICED by w3's repricing, never by the ordinary walk before it.
        mapping(uint256 => DayCompensation) dayCompensation;
        // MIRROR-ONLY: the two lapse terminals' flags (§2.1/§2.5).
        //   DECLARED in w2 so the ingress's post-lapse quarantine branch
        //   (§2.2 case d) exists from day one; their ONLY writers are the
        //   w4 lapse terminals — until those ship, both stay false and the
        //   branch is deliberately unreachable.
        mapping(uint256 => bool) dayLapsed;
        mapping(uint256 => bool) dayShortLapsed;
        // ─── #1434 P2-w3 — the conversion quote + resolved-zero ──────────
        // MIRROR-ONLY: a zeroed day whose quote came out zero on BOTH sides
        //   (no local interest after fold) — terminal on the mirror AT
        //   QUOTE TIME (§1.4: Base clearing `remitIneligible` changes no
        //   mirror-local flag, so without this the suppression gate would
        //   defer the day forever). A resolved-zero day prices zero through
        //   the ordinary walk, which is correct: L_s == 0 means no entry
        //   accrued on that side that day.
        mapping(uint256 => bool) dayResolvedZero;
        // MIRROR-ONLY: the quote accumulation (the `accumulateBatch`
        //   pattern, per §1.4's bounded-batches requirement — a busy day's
        //   single-scan quote could exceed block gas and make compensation
        //   unreachable). Keyed [dayId][sideKey]: strictly-ascending entry
        //   cursor, the capped per-side quote accumulator, and the
        //   conservation sum (Σ perDay of accumulated entries) whose
        //   equality with the day's folded side total is the completeness
        //   proof the finalize step requires.
        mapping(uint256 => mapping(uint8 => uint256)) compQuoteEntryCursor;
        mapping(uint256 => mapping(uint8 => uint256)) compQuoteAccum18;
        mapping(uint256 => mapping(uint8 => uint256)) compQuoteConservation18;
        // MIRROR-ONLY: when this day's quote was dispatched (0 = never).
        //   The quote is deterministic from frozen inputs, so there is no
        //   re-accumulation path — re-dispatch of the SAME figures is the
        //   lost-message retry lever, exactly like day reports.
        mapping(uint256 => uint64) compQuoteSentAt;
        // BASE-ONLY: the standing quote evidence per (day, chain) — the
        //   authenticated sizing bound the manual compensation dispatch is
        //   held to (§1.4: the funding step stays the operator's, but
        //   becomes evidence-bounded). Overwritable while the day is
        //   unfunded; frozen once `dayClosedByRemitId` marks it funded.
        mapping(uint256 => mapping(uint32 => CompQuote)) compQuote;
        // BASE-ONLY (#1636 r2) — the configured CURRENT mirror Diamond per
        //   chain: the quote ingress's era ground truth, the reciprocal of
        //   the mirror-side `baseRewardDeployment`. FAIL-CLOSED: while
        //   unset for a chain, that chain's quotes are refused (a failed,
        //   re-executable CCIP message) — so a delayed retired-era wire
        //   can never be the FIRST arrival that binds the standing quote
        //   or spuriously clears a day's manual-funding anchor. Updated by
        //   the operator as part of the mirror-rotation ceremony
        //   (CcipCutoverRunbook §8), alongside {clearCompQuote} for any
        //   quote standing under the retired era.
        mapping(uint32 => address) mirrorRewardDeployment;
        // ─── #1434 P2-w4 — lapse terminals + R6 gate + supplemental ───────
        // MIRROR-ONLY: the R6a loss observable each lapse terminal writes
        //   (§5.2 — best figure available at lapse time, NEVER an inline
        //   scan; overwritable by later accumulator completion;
        //   non-blocking: state + event, gating nothing).
        mapping(uint256 => LapsedDayLoss) lapsedDayLoss;
        // MIRROR-ONLY (§2.5): the short-compensated deadline inputs —
        //   first compensation credit for the day, and the last
        //   QUALIFYING one (a supplement that cut the remaining per-side
        //   shortfall by ≥ 1/4; smaller top-ups credit but never move
        //   the clock). effectiveDeadline = min(lastQualifying + window,
        //   first + 3 × window) over the day's FROZEN clock words.
        mapping(uint256 => uint64) firstCompReceiptAt;
        mapping(uint256 => uint64) lastQualifyingCompReceiptAt;
        // RETIRED (#2875): marked a pre-P2 receipt the removed legacy
        //   compensation stamp had spent. Nothing writes or reads it; the
        //   slot keeps its place (fresh deploys only, owner decision O1 = A).
        mapping(bytes32 => bool) retiredLegacyReceiptStamped;
        // BASE-ONLY (§5.1 R6): one compensation reservation in flight per
        //   chain — the manual/supplemental remitId (0 = none). Set at
        //   dispatch; cleared by the consumption ACK (w4), return
        //   settlement (w5), or recovery settlement (w6); a cancel holds
        //   it.
        mapping(uint32 => uint256) compensationOutstanding;
        // BASE-ONLY (§5.4 R6e): the enumerable outstanding-chain index —
        //   pushed on gate-set, swap-removed on clear. A mapping alone
        //   cannot back the rotation inventory, and the MUTABLE
        //   destination list would omit a chain removed from it.
        uint32[] compensationOutstandingChains;
        // BASE-ONLY (§2.5): cumulative PER-SIDE compensation funded per
        //   (chain, day) — original manual remit + every supplement. The
        //   supplemental bound is per side against the standing quote
        //   (an aggregate bound admits overfunding one side while
        //   shorting the other).
        mapping(uint32 => mapping(uint256 => uint256)) compFundedLender18;
        mapping(uint32 => mapping(uint256 => uint256)) compFundedBorrower18;
        // BASE-ONLY (#1656 r2) — the funded record EXISTS for this
        //   chain-day (stamped by the manual dispatch and every supplemental).
        //   A dedicated flag, never the (0,0) value pair: a severe short
        //   delivery's ACK reconciliation can legitimately round both
        //   sides to zero, and that day must stay supplementable.
        mapping(uint32 => mapping(uint256 => bool)) compFundedRecorded;
        // RETIRED (#2875): the lapse terminals' one-shot arming flag. It
        //   guarded only the legacy compensation migration, which a fresh
        //   deploy never runs; the terminals now work from deploy. Nothing
        //   writes or reads it; the slot keeps its place.
        bool retiredLapseTerminalsArmed;
        // MIRROR-ONLY (#1656 r11) — how many entries each side's quote
        //   accumulation walked for the day. The short-lapse scaled arm
        //   shaves this off the delivered pool before scaling Δq:
        //   `_entryWindowSplitFrom` floors ONCE over an entry's whole
        //   window, so the lapsed day's marginal can round UP by ≤1 wei
        //   independently per covering entry — aggregate settlement is
        //   bounded by `scaled + count` wei, and only `pool − count` in
        //   the numerator keeps it ≤ pool. Maintained by the batch
        //   accumulator from the feature's genesis (no deployment ever
        //   ran the w3 accumulator without it), zeroed by reset.
        mapping(uint256 => mapping(uint8 => uint256)) compQuoteEntryCount;
        // ── #1434 P2-w5 (design §4.2) — the R4 stranded-return recovery ──
        //
        // BASE-ONLY — the RECOVERY POSITION pair. `rewardBudgetRecovered`
        //   accumulates entitlement-bounded credits from authenticated B1
        //   stranded returns; `rewardBudgetRedispatched` accumulates the
        //   uncharged re-dispatches drawn from the position. The position
        //   balance is their difference (dispatch enforces redispatched ≤
        //   recovered). RECOVERY-POSITION EVIDENCE, never a cap deduction:
        //   `remaining` reads the gross `rewardBudgetRemittedGlobal` alone
        //   (#1586 ratified — a recovered parcel's cap charge happened at
        //   its ORIGINAL dispatch and never repeats).
        uint256 rewardBudgetRecovered;
        uint256 rewardBudgetRedispatched;
        // BASE-ONLY — value delivered by a B1 return ABOVE the receipt's
        //   remaining entitlement: quarantined token-safe in this
        //   operator-visible position, never credited to recovery (a
        //   faulty or compromised mirror could otherwise attach a small
        //   valid receipt to an arbitrarily large return and mint
        //   uncharged re-dispatch capacity — a 69M bypass), never
        //   reverted (the tokens are already at the Diamond; refusing
        //   the message would strand the whole delivery behind the wire).
        uint256 strandedReturnOverage;
        // BASE-ONLY — per-receipt recovered cumulative (keyed remitId,
        //   era-checked at ingress): the entitlement bound's "already
        //   recovered" term, so partial/duplicate returns can never
        //   credit past the reservation's dispatched total.
        mapping(uint256 => uint256) remitRecoveredForReceipt;
        // MIRROR-ONLY — lifetime VPFI returned to Base by the R4 stranded
        //   return (observability twin of `strandedRecoveryReserved`'s
        //   debits; the reserved sum is the LIVE earmark, this is the
        //   monotone outflow record).
        uint256 strandedReturnedCumulative;
        // BASE-ONLY (#1660 r1) — per-receipt transport shortfall of a B1
        //   return: the mirror retired its one-shot record at the DECLARED
        //   amount, so a short actual (bridge loss) leaves value that can
        //   never re-arrive. Recorded so Base's recovery ledger reconciles
        //   against the mirror's outflow cumulative from on-chain state,
        //   and so the residual entitlement is readable as transport loss
        //   (the R6d loss ceremony's evidence), not as recoverable value.
        mapping(uint256 => uint256) strandedReturnShortfall;
        // BASE-ONLY (#1660 r3) - a TERMINAL B1 chunk was observed for
        //   this receipt (mirror remainder zero): loss-evidence closure
        //   recomputes on every later chunk (out-of-order transport is
        //   configured - allowOutOfOrderExecution), and the closure
        //   unwind (day markers + funded contribution) runs exactly once.
        mapping(uint256 => bool) strandedReturnTerminalized;
        // #1659 — sale proceeds held in Diamond custody by `OfferAcceptFacet`
        //   on the resting-listing accept, consumed by
        //   `EarlyWithdrawalSettleFacet._completeLoanSaleImpl`'s net settlement so the
        //   rate shortfall is deducted from the INCOMING proceeds rather than pulled from the
        //   seller's wallet (which cannot work when the buyer is the caller).
        //   Keyed by the UNDERLYING loan id, not the sale offer id. Written and
        //   consumed inside one atomic accept-then-complete transaction, so a
        //   non-zero value observed between transactions would be a bug.
        mapping(uint256 => uint256) saleProceedsEscrow;
        // ── #1434 P2-w6 (design §5.3/§5.4) — the recovery ceremony ──
        //
        // BASE-ONLY — governance-evidenced TERMINAL LOSS recorded against
        //   a released reservation's stranded value (§5.3: the residue
        //   neither ceremony-recovered nor still in pool custody). One
        //   term of the full-custody-resolution identity the R6 gate
        //   clears on: recovered + terminalLoss == stranded (r.total).
        mapping(uint256 => uint256) ceremonyTerminalLoss;
        // BASE-ONLY (#1662 r1) — the ceremony-recovered cumulatives BY
        //   PROVENANCE component, each bounded by the reservation's own
        //   dispatched split (fresh ≤ r.fresh, recycled ≤ r.recycled): a
        //   compensation reservation is fresh-only by construction, so a
        //   ceremony crediting "recycled" custody for one would relabel
        //   fresh-provenance value into the bucket's claimable custody —
        //   the total bound alone cannot see that.
        mapping(uint256 => uint256) ceremonyFreshRecovered;
        mapping(uint256 => uint256) ceremonyRecycledRecovered;
        // BASE-ONLY (#1662 r2) — the per-receipt TERMINAL-LOSS split by
        //   provenance. Their sum is `ceremonyTerminalLoss` (kept as the
        //   custody-resolution term); the split exists because the
        //   RECYCLED half of a loss retires locally-stranded backing
        //   exactly as a recovery does — the value is gone, so an
        //   external checker must stop counting it as in-transit.
        mapping(uint256 => uint256) ceremonyFreshLoss;
        mapping(uint256 => uint256) ceremonyRecycledLoss;
        // BASE-ONLY (#1662 r2) — the per-receipt UNCHARGED re-dispatch
        //   drawn against THIS receipt's recovery credit. The position is
        //   a pooled balance, but a contradicted receipt may only ever
        //   have ITS OWN unspent credit clawed: sizing the claw on the
        //   global balance confiscates other receipts' capacity, which
        //   they can never re-credit (their per-receipt entitlement is
        //   already exhausted). Every from-recovery dispatch therefore
        //   NAMES its source receipt and is bounded by that receipt's
        //   own unspent credit.
        mapping(uint256 => uint256) recoveryRedispatchedForReceipt;
        // BASE-ONLY (#1662 r3) — the per-receipt recovery credit VOIDED by
        //   a contradicting consumed attestation. Distinct from the
        //   redispatched counter (that value was legitimately spent; this
        //   was confiscated), and load-bearing rather than cosmetic: the
        //   physical claw is bounded by the POOLED balance, so a receipt
        //   whose contradiction could only be partly absorbed would
        //   otherwise still read as having unspent credit — and become
        //   spendable again the moment ANOTHER receipt replenished the
        //   pool, drawing against backing that was never its own. The
        //   whole remaining credit is voided at the contradiction,
        //   whatever the pool could absorb at that instant.
        mapping(uint256 => uint256) recoveryClawedForReceipt;
        // BASE-ONLY (#1662 r5, re-documented r7) — every imported tuple
        //   ever seen, keyed `keccak256(abi.encode(dstChainId,
        //   oldRemitter, oldRemitId))` — the CHAIN is part of the key.
        //   Set at IMPORT and never cleared: permanent replay protection,
        //   one parcel one import. (It is a boolean marker only; the
        //   fresh-recovery attribution this once pointed at was removed
        //   in r6 along with the mint that needed it.)
        mapping(bytes32 => bool) importedTupleSeen;
        // ── RETIRED (#2910) — the #1662 recovery-attribution watermark ───
        // The reservation nonce at which per-receipt recovery attribution
        // was armed on a Diamond refreshed in place over receipts whose
        // spends were tracked only globally, and its armed flag. Receipt ids
        // come from `remitReservationNonce`, which advances only on
        // canonical-gated surfaces, and a fresh canonical deploy armed at
        // zero before its first receipt, so no receipt on this build can
        // predate attribution. Every chain reaches this build by fresh
        // deploy (owner decision O1 = A); the watermark, its arming and every
        // rule that read it are removed. Kept in place, never written and
        // never read, so the layout is unchanged.
        uint256 retiredRecoveryAttributionArmedAt;
        bool retiredRecoveryAttributionArmed;
        // BASE-ONLY (§5.4 R6e, reshaped #1662 r1) — the imported
        //   outstanding-compensation record for a chain after a Base
        //   deployment rotation: the RAW old-era tuple, not its hash —
        //   the evidenced settlement books recovered custody against the
        //   OLD-era remitId as provenance refId. While set, the chain's
        //   gate is held at the IMPORTED sentinel — OLD-ERA evidence this
        //   deployment never issued; new-era acks/returns never match it.
        //   #1662 r7 — the ADMIN evidenced settlement
        //   ({clearImportedOutstanding}) is the SOLE release. The r1 shape
        //   also let a mirror re-present its consumed attestation against
        //   this tuple, but the tuple is operator-supplied and no
        //   reachable check authenticates it, so that branch was removed
        //   and old-era acks now fail the era check outright.
        mapping(uint32 => ImportedOutstanding) importedOutstanding;
        // BASE-ONLY (#1662 r2) — Σ of the LOCALLY-stranded
        //   RECYCLED-provenance value that is no longer in transit,
        //   whether because a recovery settlement returned it to bucket
        //   custody or because governance recorded it as terminally LOST.
        //   Capped at `recycleReleasedRemitStrandedCumulative`.
        //
        //   Why it exists: the release moved `paidOutRecycled -> stranded`;
        //   a ceremony moves that same value back into `recycleBucket`
        //   WITHOUT retiring the stranded record (the composition bound
        //   needs the un-netted destination term to stay balanced). So the
        //   coverage allowance `bucket + stranded` would back the same
        //   VPFI twice forever — permanent phantom headroom on a CRITICAL
        //   invariant. External checkers net THIS out of the ALLOWANCE
        //   while reading composition un-netted (mesh-watcher's
        //   `bucket-coverage` rule).
        //
        //   Two exclusions matter. (1) TERMINAL LOSS counts here too: the
        //   tokens are gone, so leaving them in the allowance lets a dead
        //   50 back live reservations forever. (2) An IMPORTED old-era
        //   settlement does NOT count: its stranding happened on the
        //   RETIRED deployment and was never in this deployment's
        //   cumulative, so netting it would under-recognise local backing
        //   and page a false CRITICAL shortfall.
        //
        //   #1662 r3 — stored UNCAPPED, capped only where it is PUBLISHED
        //   (`RewardAggregatorFacet.getRecycleCompositionPosition`), so the
        //   counter stays the whole record of what was resolved.
        uint256 recycleReleasedRemitResolvedCumulative;
        /// @dev RETIRED (#1209 / #1808). The five fields below were the
        ///      paid-through mark (#1503 item 28, #1801): a scalar timestamp the
        ///      sale routes read to decide how much accrued interest the seller
        ///      forfeited. A sale no longer forfeits interest — the seller keeps
        ///      a claim, kept in the per-segment ledger
        ///      (`interestLedger` / `sellerInterestClaims`, {LibInterestLedger})
        ///      — so nothing writes or reads them. The slots are kept so the
        ///      storage layout does not move; do not reuse them for a new
        ///      meaning, and do not read them.
        mapping(uint256 => uint256) lenderInterestDeliveredThroughAt;
        mapping(uint256 => uint256) lenderMarkPrincipalAt;
        mapping(uint256 => bool) lenderMarkVoided;
        mapping(uint256 => uint256) lenderMarkHeldAt;
        mapping(uint256 => uint256) lenderTenureStart;

        /// @notice #1503 item 4 — the seller's FLOOR on a sale listing: the
        ///         least they will accept out of the buyer's escrowed proceeds,
        ///         after the rate shortfall is deducted.
        ///
        /// @dev    The floor is the worst case the seller accepted: the same
        ///         settlement arithmetic evaluated at BOTH ends of the listing
        ///         window, taking whichever is worse for them, plus slack for
        ///         integer truncation. Since #1209 the cost is the rate shortfall
        ///         alone (the seller's earned interest becomes a seller claim,
        ///         not a cost), so what moves the net below the floor is a
        ///         principal change the seller never reviewed. Computable only
        ///         because the expiry is mandatory and finite. See
        ///         `LibSaleListing.projectSellerBounds`.
        ///
        ///         Zero does NOT mean "no floor recorded". `projectSellerBounds`
        ///         deliberately returns zero when the projected cost reaches the
        ///         principal, and the listing is recorded all the same — so a
        ///         current listing can legitimately carry a zero floor. The
        ///         companion `saleListingBoundsRecorded` flag is the sentinel
        ///         that separates a recorded listing from one made before this
        ///         shipped, exactly as it is for a zero ceiling. Reading the
        ///         numeric floor as the sentinel would misclassify a live
        ///         listing as legacy and skip its bounds.
        mapping(uint256 => uint256) saleListingMinSellerNet;

        /// @notice #1503 item 4 — the seller's CEILING on the held balance a
        ///         sale hands to the buyer: what was parked for them when they
        ///         listed.
        ///
        /// @dev    The opposite shape to the floor, because this quantity does
        ///         not grow with time. It grows only when a partial or internal
        ///         settlement parks MORE into it between listing and
        ///         acceptance — precisely the drift this bound exists to
        ///         refuse — so the recorded value is the balance at listing and
        ///         any later park fails the sale rather than silently enlarging
        ///         what transfers.
        ///
        ///         Recorded even when zero, with a companion flag, because "no
        ///         held balance at listing" is a real bound and not the absence
        ///         of one: without the flag a listing made with nothing parked
        ///         would be indistinguishable from a legacy listing and would
        ///         accept an arbitrary later park.
        mapping(uint256 => uint256) saleListingMaxHeldTransfer;

        /// @notice #1503 item 4 — whether this loan's live listing carries the
        ///         item-4 bounds at all.
        /// @dev    Distinguishes a listing that recorded a zero ceiling from one
        ///         made before the bounds existed. Cleared with the listing.
        mapping(uint256 => bool) saleListingBoundsRecorded;

        /// @notice #1503 item 4 — the expiry the FLOOR was projected to.
        /// @dev    Stored with the bounds rather than read back off the sale
        ///         offer, so the seller's authorisation is one self-contained
        ///         record. The offer is a different lifecycle — cancel and
        ///         teardown clear it — and a bound that depends on a record
        ///         someone else may remove is a bound with a hole in it.
        ///
        ///         The floor bounds every fill INSIDE the window and says
        ///         nothing about one after it: `completeLoanSale` stays callable
        ///         past the window on purpose, and the seller invoking it
        ///         themselves is fresh authorisation rather than a race, so
        ///         enforcing a stale projection there would refuse their own
        ///         deliberate act.
        mapping(uint256 => uint256) saleListingBoundsExpiry;
        /// @notice O(1) membership map over `userLoanIds` (#1503 item 25,
        ///         Codex #1818 r1 P2): true when `loanId` is already present in
        ///         `userLoanIds[user]`, so a position migration can append the
        ///         acquired loan to the buyer's index WITHOUT the linear
        ///         lifetime-array scan the consolidation path uses — item 25
        ///         names that scan as the thing a high-volume buyer could turn
        ///         into an out-of-gas seller-burning revert.
        ///
        ///         Populated at loan creation for both original parties going
        ///         forward. Loans created BEFORE this field shipped have their
        ///         parties in the array but not the map — and holders who
        ///         acquired a position through a pre-map migration in NEITHER
        ///         (that absence is the item-25 bug itself), so no O(1) fact
        ///         separates "in the array, unstamped" from "absent". The
        ///         migration writer resolves that per LOAN via
        ///         `loanHolderIndexExact` below rather than by assuming
        ///         anything about individual holders (Codex #1818 r3 P2).
        mapping(address => mapping(uint256 => bool)) userLoanIndexed;
        /// @notice Per-loan regime marker for `userLoanIndexed` (Codex #1818
        ///         r3 P2): true when the loan was CREATED under map-aware
        ///         code, i.e. every party who ever touches it is stamped at
        ///         touch, so a false bit truly means "not in the array". Set
        ///         at creation only and never afterwards — repairing a
        ///         grandfathered loan cannot earn the flag, because its
        ///         FORMER pre-map holders stay ambiguous (an original party
        ///         is in the array unstamped; a pre-map acquirer is in
        ///         neither), and promoting the loan would hand their
        ///         reacquisition to the bare-push path. While false,
        ///         migration writers must neither trust nor blindly set any
        ///         holder's bit; `LibLoan._indexLoanForHolder` establishes
        ///         membership by a scan that each user pays at most once.
        mapping(uint256 => bool) loanHolderIndexExact;
        /// @dev #1434 P1-b — APPENDED AT THE TAIL (same in-place-upgrade
        ///      rule as every counter above). The PAID half of the
        ///      delivered-fresh bound, and the counterpart of
        ///      `rewardBudgetArmedFreshReceived`: Σ of ARMED fresh this
        ///      chain has actually paid out, written at every armed-fresh
        ///      payout site. P1-a shipped only the received half, which is
        ///      why the halt could not lift on that slice alone.
        ///
        ///      `interactionPoolPaidOut` is deliberately NOT reused as a
        ///      proxy (an earlier revision was withdrawn for exactly that,
        ///      Codex #1556 r1): it counts LIFETIME payouts including
        ///      ordinary-schedule days that no delivery ever funded, so
        ///      charging them against delivered fresh would defer every
        ///      later day on any chain with prior activity.
        ///
        ///      #1566 closure 2 — VINTAGE-BLIND since then, despite the name:
        ///      Σ of fresh reward value this chain paid out of delivered
        ///      funding, legacy and armed days alike, charged at the two
        ///      outflow chokepoints ({LibInteractionRewards.chargeDeliveredFresh}
        ///      inside the claim's delivery and {LibVpfiRecycle.absorbRewardFresh}
        ///      for the bucket credits) and REFUSED there before the transfer
        ///      when the fresh outflow exceeds `received − paid`. The
        ///      "only armed-day fresh belongs here" rule this note used to
        ///      state was the closure-2 defect: legacy payouts spent the same
        ///      backing without being charged. Written only in the `Mirror`
        ///      role; the canonical column lands with slice 4. The field
        ///      keeps its name: renaming a storage field is a layout event
        ///      the provenance walker gates on.
        ///
        ///      The bound `received − paid` MUST be evaluated SATURATING
        ///      in both terms. The received side is NOT monotone: it
        ///      carries its own saturating unwind for a released or
        ///      reclassified delivery, so a paid figure charged against a
        ///      received figure that has since shrunk would otherwise
        ///      underflow — and a reverting pricing path wedges the walk
        ///      for every later day, which is the failure mode the
        ///      withdrawn B2-d4 attempt was rejected for.
        uint256 rewardBudgetArmedFreshPaid;
        /// @dev RETIRED (#2910). Was the one-shot flag of the P1-b paid-side
        ///      seed, which carried pre-P1-b payout history into the counter
        ///      above on a mirror upgraded in place. Every chain reaches this
        ///      build by a fresh deploy, whose counter has tracked every
        ///      payout from block one, so the seed and this flag are gone. The
        ///      slot keeps its place and is no longer read or written.
        bool retiredArmedFreshPaidSeeded;
        /// @dev #1434 (Codex #1699 r7 P2) — APPENDED AT THE TAIL (same
        ///      in-place-upgrade rule as every counter above). Running totals
        ///      of what an expiring reward entry has ALREADY had credited
        ///      across its chunked settlement, so the terminal
        ///      `RewardEntryExpired` can still report the WHOLE entry.
        ///
        ///      Unifying expiry onto the day engine made a reap CHUNKED: a
        ///      long entry settles over several sweeps. Without these, the
        ///      terminal event would carry only the FINAL chunk while its
        ///      documented `total` / `recycled` decomposition still claims to
        ///      describe the whole entry — every indexer and notification
        ///      consumer reading that face value would under-report, silently.
        ///      Accumulating preserves the event's meaning rather than
        ///      redefining it under consumers that were never told.
        ///
        ///      Written only on the expiry path and read once at
        ///      terminalization; an entry that never expires never touches
        ///      them.
        mapping(uint256 => uint256) rewardEntryExpiredAccum;
        mapping(uint256 => uint256) rewardEntryExpiredRecycledAccum;
        /// @notice #1503 item 26 (Codex #1825 r1) — the DURABLE mark that a
        ///         loan record is the lender-sale transitional vehicle rather
        ///         than a position: vehicle loan id → the REAL loan whose
        ///         lender position it carried. Non-zero ⇔ vehicle.
        ///
        ///         Suppressing the vehicle's creation events and its counter
        ///         writes is not sufficient on its own, because the record
        ///         itself persists in `loans` and its id was drawn from
        ///         `nextLoanId`. Anything that enumerates by id range —
        ///         `getAllLoansPaginated`, `getLoansByStatusPaginated`, the
        ///         lifetime scans `getProtocolStats` ran before #1832 retired
        ///         them, `getGlobalCounts` — would keep finding it and keep
        ///         pricing its principal into lifetime volume. A
        ///         durable mark is what lets those surfaces exclude it; a
        ///         transient link cannot, since `saleOfferToLoanId` is
        ///         deleted at completion.
        ///
        ///         It stores the REAL loan id rather than a bare flag so the
        ///         acceptance event has something true to name: the vehicle's
        ///         own id must not reach consumers (it resolves to a record
        ///         no loan list contains), while the sale it stands for is a
        ///         real position that consumers already track.
        ///
        ///         Written at creation and never cleared — its absence on a
        ///         vehicle is exactly the legacy signal `completeLoanSale`
        ///         needs: a vehicle created before this shipped WAS announced
        ///         at creation, so its terminal must still be announced, and
        ///         that is a separate question from whether it was counted
        ///         (`activeLoanIdsListPos`, which a pre-backfill deployment
        ///         can leave zero on an announced loan).
        mapping(uint256 => uint256) internalVehicleRealLoanId;
        /// @notice Count of records marked above, so `getGlobalCounts` can
        ///         report ids-issued minus vehicles without a scan.
        uint256 internalVehicleLoanCount;
        // ── #1204 E-2 spend-gated perks (append-only tail) ──────────────
        /// @notice VPFI price of one unit of perk `perkId`, in wei.
        ///         ZERO MEANS THE PERK IS NOT FOR SALE — that is the deploy
        ///         default, so the channel ships dark and an owner arms each
        ///         perk individually by setting its price. The design's open
        ///         decisions (which perks ship, at what price) are therefore
        ///         configuration rather than code, and nothing here presumes
        ///         them.
        mapping(uint256 => uint256) perkPriceVpfi;
        /// @notice Unix second at which `user`'s entitlement to `perkId`
        ///         lapses. A purchase extends from `max(now, current)`, so
        ///         buying early stacks rather than burning the remainder.
        ///         Zero ⇒ never purchased / long lapsed.
        mapping(address => mapping(uint256 => uint64)) perkEntitlementUntil;
        /// @notice Seconds of entitlement one purchase of `perkId` grants.
        ///         Zero alongside a non-zero price ⇒ the perk is a COUNTED
        ///         consumable rather than a timed one; see `perkCredits`.
        mapping(uint256 => uint32) perkDurationSeconds;
        /// @notice Unspent counted units of `perkId` held by `user`, for
        ///         perks whose duration is zero. Consumers decrement through
        ///         {PerkFacet.consumePerkCredit}.
        mapping(address => mapping(uint256 => uint256)) perkCredits;
        /// @notice Lifetime VPFI absorbed through perk purchases, for the
        ///         operator surface. The bucket already counts it; this
        ///         separates the perk channel's contribution from the rest.
        uint256 perkSpendCumulative;
        /// @notice Units of `perkId` ever sold. Governance may re-price or
        ///         disarm a perk at any time, but once this is non-zero the
        ///         perk's MODE is frozen: a timed perk stays timed and a
        ///         counted one stays counted. Entitlements already granted
        ///         live in per-user mappings that no setter can walk, so a
        ///         mode switch would leave holders with a basis the perk no
        ///         longer has. A new meaning takes a new `perkId`; they are
        ///         opaque and free.
        mapping(uint256 => uint256) perkUnitsSold;
        // ── #1569 M4 C3 — per-chain keeper allocation (append-only tail) ──
        /// @notice BASE-ONLY. Share, in bps of a chain's REPORTED DAY
        ///         INFLOW, that Base instructs that chain to earmark for its
        ///         own keeper-incentive register. The chain's locally-funded
        ///         commit is the CAP — the earmark is bounded by the headroom
        ///         that commit leaves in the chain's availability — not the
        ///         base it is a share OF.
        ///
        ///         BASE-AUTHORIZED is the load-bearing property of the card: a
        ///         mirror must not be able to grant itself keeper budget, so
        ///         this is written only on the canonical chain and travels
        ///         outbound on the wire as `keeperAllocate`. A mirror reads the
        ///         instruction it was sent; it never sets one.
        ///
        ///         Zero — the deploy default — instructs nothing, which is the
        ///         behaviour every deployment had before this was armed.
        ///         Bounded by {RECYCLE_REGISTER_KEEPER_MAX_BPS}, the ceiling
        ///         the LOCAL register weight already carries, so neither
        ///         allocation surface can earmark more than half a bucket.
        mapping(uint32 => uint16) chainKeeperAllocateBps;
        /// @notice BASE-ONLY: the NET recycled value chain `c` has been
        ///         instructed to earmark for its keeper register — a SEPARATE
        ///         draw term of §3.6a's availability formula, exactly like
        ///         `chainRepatriationDebited` and for exactly the same reason.
        ///
        ///         It must NOT ride `chainConsumedRecycled` (Codex #2031 r2).
        ///         That counter is one half of the
        ///         `outstanding + retired == consumed` identity, and only
        ///         `commitLocal` ever enters the outstanding/retirement
        ///         lifecycle — a mirror can retire at most what it was
        ///         committed. Charging the earmark there breaks the identity
        ///         on the first non-zero allocation and leaves the difference
        ///         as phantom consumption that permanently suppresses the
        ///         chain's reported availability. The counter's own doc names
        ///         this trap for the repatriation draw; the keeper earmark is
        ///         the same class of non-claim draw and had walked into it.
        ///
        ///         Availability still nets it, so Base can never instruct the
        ///         same tokens twice — that property was the reason for the
        ///         original (wrong) placement and it is preserved here.
        ///
        ///         NET is maintained IN this slot rather than derived from a
        ///         debited/released pair, following the same Codex #1608 r1
        ///         P2 reasoning the repatriation draw records: two cumulatives
        ///         let a cancelled near-max draw pin one at ~2^256 and wedge
        ///         every later authorization on overflow.
        ///
        ///         Zero until `chainKeeperAllocateBps` is armed, so the term
        ///         is inert on every deployment built before then.
        mapping(uint32 => uint256) chainKeeperAllocDebited;
        /// @dev RETIRED (#1944): was the per-day "keeper earmark applied"
        ///      flag that let a replay complete an earmark a pre-#1569
        ///      receiver had missed. Every chain is a fresh deploy, so the
        ///      earmark is applied once, under `broadcastV2Applied`. Kept for
        ///      the append-only layout; nothing reads or writes it.
        mapping(uint256 => bool) retiredMirrorKeeperEarmarkApplied;
        /// @notice #1566 closure 3 — TRUE once either role setter has
        ///         recorded a role TRANSITION: any
        ///         {RewardReporterFacet.setBaseChainId} write, or
        ///         {RewardReporterFacet.setIsCanonicalRewardChain} when
        ///         enabling the flag or demoting a chain that was canonical.
        ///         An idempotent `setIsCanonicalRewardChain(false)` on a
        ///         never-configured chain stamps NOTHING (Codex #2070 r20/r22),
        ///         so a false bit proves only that no transition was ever
        ///         recorded — not that neither setter ever ran.
        ///
        ///         This is the ONE bit that separates a DETACHED chain from a
        ///         never-configured one. Both present as
        ///         `!isCanonicalRewardChain && baseChainId == 0`, and they need
        ///         OPPOSITE answers: a detached chain has spent delivery
        ///         backing it can no longer re-earn, so it must fail closed at
        ///         bound `0`; a single-chain deploy has no delivery, no
        ///         residual and no counterparty, and keeps the canonical
        ///         semantics {setBaseChainId}'s own natspec documents for it.
        ///
        ///         Inferring the distinction from the two existing fields is
        ///         what produced the defect — their zero values are overloaded.
        ///         Recording it at the transition cannot be ambiguous: the two
        ///         setters are the only sites that mutate the role, and both
        ///         stamp this flag, so {rewardRole} is total by construction.
        ///
        ///         Defaulting to FALSE is correct for every chain that is
        ///         canonical, a mirror, or genuinely never configured —
        ///         canonical and mirror chains resolve on the earlier arms
        ///         regardless of it, and a chain still sitting at the defaults
        ///         IS unconfigured. As of 2026-09-07 arb-sepolia and
        ///         bnb-testnet are in exactly that state, and this flag is
        ///         what keeps them working.
        ///
        ///         It is NOT correct for a Diamond that was configured and
        ///         then DETACHED under the pre-field setters: that chain is
        ///         zero-initialised here after an in-place upgrade and would
        ///         resolve `Unconfigured` — `max` bound, fail-OPEN — where it
        ///         must be `Detached`. State cannot tell the two apart (a
        ///         demoted canonical chain and a never-configured one are
        ///         byte-identical), so the upgrade BACKFILLS the record from
        ///         the operator's declaration: `RefreshAllFacetsInPlace`
        ///         requires `REWARD_ROLE_EXPECTED`, reads {rewardRole} back
        ///         while paused, and applies `setBaseChainId(0)` for a
        ///         declared-detached chain that reads Unconfigured. Any other
        ///         upgrade path MUST carry the same step.
        bool rewardRoleConfigured;
        /// @dev #1566 slice 4 PR A — APPENDED AT THE TAIL (#2092 rule). The
        ///      dedicated custody address for delivered reward funding
        ///      (`RewardCustodyHolder`). Bound ONCE by
        ///      `RewardCustodyFacet.bindRewardCustodyHolder`; changed only by
        ///      the paused replacement ceremony
        ///      (`replaceRewardCustodyHolder`), which moves the old holder's
        ///      whole balance to the successor in the same transaction that
        ///      flips this pointer. An in-place facet refresh never deploys
        ///      or rebinds a holder — a refresh that did would leave the
        ///      attributed balance at the old address while the Diamond read
        ///      an empty one. Zero until bound; no payout, gate or funding
        ///      path reads it until slice 4 PR B's role-branched cutover.
        address rewardCustodyHolder;
        /// @dev #1566 slice 4 PR A — the custody attribution ledger, keyed by
        ///      {RewardCustodyRow}. Lives HERE, not in the holder, so the
        ///      holder is replaceable without copying anything unbounded.
        ///      Credited only after a delta-checked ingress or a registered
        ///      attribution transfer, debited only by a reward outflow to a
        ///      named recipient — both of which arrive with PR B; PR A adds
        ///      no writer, so every row reads zero on a PR-A Diamond.
        mapping(RewardCustodyRow => uint256) rewardCustodyRows;
        /// @dev RETIRED (#2910). Was the one-shot guard of the paid-side
        ///      rebase, which imported a reconstructed paid total on a chain
        ///      carrying payout history the vintage-blind ledger (#1566
        ///      closure 2) charges. A fresh deploy has no such history, so
        ///      the rebase and this guard are gone. The slot keeps its place
        ///      and is no longer read or written.
        bool retiredArmedFreshPaidRebased;
        /// @dev #1566 slice 4 PR A (Codex #2158 r13 P2) — every
        ///      `RewardCustodyHolder` this Diamond CONSTRUCTED, the first and
        ///      every successor, registered at construction and never
        ///      removed. The sweeps consult this registry — not a getter an
        ///      arbitrary contract could imitate — before calling `release`
        ///      on an address, so a previous holder stays reachable for
        ///      recovery while nothing else ever is.
        mapping(address => bool) rewardCustodyHolderConstructed;
        /// @dev #1566 slice 4 PR B — whether this deployment's reward custody
        ///      reads and debits the holder. Set ONCE by the per-chain
        ///      activation ceremony (`RewardCustodyFacet.activateRewardCustody`
        ///      — ADMIN, under the manual pause, epoch-pinned) after the
        ///      recovery, overage and recycled positions have been reconciled
        ///      into the holder's rows; never by a facet refresh. `false` is
        ///      today's Diamond-custody behaviour, which an `Unconfigured`
        ///      deployment keeps forever (it cannot activate). Read through
        ///      `LibRewardCustody.active` only — that is the design's role
        ///      branch, in one place.
        bool rewardCustodyActivated;
        /// @dev RETIRED (#1566 PR C revision) — the role and source freeze. The
        ///      era registry carries a holder allocation across a role change, so
        ///      nothing arms, clears or reads this flag; kept for the append-only
        ///      layout.
        bool rewardRoleChangesFrozen;
        /// @dev #1566 slice 4 PR B (Codex #2186 r4, r5) — the COMPLETE-cut
        ///      record: the custody protocol version
        ///      (`LibRewardCustody.CUTOVER_VERSION`) and the hash of the
        ///      ROUTING — every facet address with the selectors it serves —
        ///      as they stood when a complete facet cut (`DeployDiamond`,
        ///      `RefreshAllFacetsInPlace`) recorded them, under the pause the
        ///      cut ran under. Activation and every bootstrap write require
        ///      both to be current, so custody can never be switched onto
        ///      the holder while a reward path that does not know the holder
        ///      is still routed. Re-taken by every complete cut; invalidated
        ///      by any cut in between, of a facet or of a single selector.
        uint32 rewardCustodyCutoverVersion;
        bytes32 rewardCustodyCutoverRouting;
        /// @dev #1566 closure 2 cutover PR 1 — the UNCLASSIFIED ingress
        ///      attribution's own figures, so the `Unclassified` row stays
        ///      auditable the way every other row is (rows equal figures):
        ///      `rewardCustodyUnclassifiedUncounted` is what the row holds
        ///      of untyped delivery remainders and quarantined compensation
        ///      (net of R4 returns), and it equals the row. (#2910 —
        ///      `retiredRewardCustodyUnclassifiedReturned` held stranded
        ///      returns for receipts that predated recovery attribution, which
        ///      no receipt on this build can; kept in place, never written and
        ///      never read, so the layout is unchanged.)
        ///      `strandedRecoveryReservedHeld` is the part of
        ///      `strandedRecoveryReserved` whose tokens are in the holder —
        ///      the Diamond's backing position subtracts only the rest.
        uint256 rewardCustodyUnclassifiedUncounted;
        uint256 retiredRewardCustodyUnclassifiedReturned;
        uint256 strandedRecoveryReservedHeld;
        /// @dev #1566 closure 2 cutover PR 1 — every value-bearing reward
        ///      packet by its ingress stamp, and the per-source fallback
        ///      counter for a transport that carries no message id.
        mapping(bytes32 => IngressPacket) ingressPackets;
        mapping(uint256 => uint256) ingressSequence;
        /// @dev #1566 closure 2 cutover PR 2 — the legacy reconciliation
        ///      epoch. The classification log (append-only; the order is the
        ///      immutable thing), the two queues that distribute spent-ness
        ///      among the entries, the absorbed records, the recycled
        ///      consumption record, the
        ///      per-entry replay guard, the retired envelope slot, and the two
        ///      reattribution cumulatives that keep the bucket's composition
        ///      identity stated: `bucket == credited + relocated +
        ///      reattributedIn − paidOut − repatriatedOut − reattributedOut`
        ///      (+ the released-remit correction), with the derived
        ///      absorption floor netting the same two terms.
        ReconciliationEntry[] reconciliationLog;
        /// @dev The queues (Codex #2206 r2, r4–r6): per side, one RECORD per
        ///      entry at the entry's own log index (the classification order
        ///      the design fixes — credit a correction moves re-enters at the
        ///      entry's own position, never at the tail), a FRONTIER (the
        ///      first index with anything unspent; every earlier one is
        ///      exhausted — a correction that frees credit before it moves it
        ///      back), the unspent total (what the records still hold of the
        ///      pool: the O(1) figure an outflow's take reads), the spent and
        ///      charged totals for the record, and an ORDERED backlog of
        ///      pending takes: a hot outflow's take is recorded in the totals
        ///      at once and written into the records at the frontier by a
        ///      walk bounded to `QUEUE_WALK_STEPS` entries, the rest left
        ///      here in order — so no payout can be wedged by a backlog of
        ///      exhausted entries (Codex #2206 r6 P1), anyone may advance the
        ///      queue, and a correction requires it drained. Operator paths
        ///      (a remit's consumption, a surplus repatriation) complete their
        ///      walk. The fresh queue is per era (0 until slice 4 PR C) and
        ///      its backlog also carries the restitution row's RELEASES of the
        ///      absorbed records in time order (a released part re-enters the
        ///      entry's own fresh record: free when the paid-correction moved
        ///      the custody to live, spent when the deficit was paid with it);
        ///      the recycled queue is global, as the bucket is.
        mapping(uint256 => SideRecord) freshRecords;
        mapping(uint256 => SideRecord) recycledRecords;
        mapping(uint256 => AbsorbedRecord) absorbedRecords;
        mapping(uint64 => uint256) freshFrontierByEra;
        mapping(uint64 => uint256) freshUnspentByEra;
        mapping(uint64 => uint256) freshSpentTotalByEra;
        mapping(uint64 => uint256) freshPaidTotalByEra;
        mapping(uint64 => PendingTake[]) freshPendingByEra;
        mapping(uint64 => uint256) freshPendingHeadByEra;
        uint256 recycledFrontier;
        uint256 recycledUnspent;
        uint256 recycledSpentTotal;
        uint256 recycledConsumedTotal;
        PendingTake[] recycledPending;
        uint256 recycledPendingHead;
        uint256 absorbedFrontier;
        uint256 absorbedUnreleased;
        uint256 absorbedReleasedTotal;
        /// @dev Codex #2206 r7 — what each side's pending takes still hold
        ///      unwritten, kept as counters (an outflow adds, the walk
        ///      subtracts) so the queue views never scan a backlog.
        mapping(uint64 => uint256) freshPendingAmountByEra;
        uint256 recycledPendingAmount;
        mapping(bytes32 => bool) reconciliationEntryUsed;
        /// @dev RETIRED (#2910) — the bootstrap envelope records. The import
        ///      that wrote them existed for pre-stamp inventory on a Diamond
        ///      upgraded in place; every chain is a fresh deploy (owner decision
        ///      O1 = A), so the slot keeps its place and is never written.
        mapping(bytes32 => RetiredLegacyEnvelope) retiredLegacyEnvelopes;
        uint256 recycleReattributedInCumulative;
        uint256 recycleReattributedOutCumulative;
        /// @dev #1566 transport epochs PR 3b — the transport epochs.
        ///      `transportBatches` is keyed by the batch id the admission
        ///      derives; `transportBatchesByDay` is each day's MEMBERSHIP
        ///      INDEX of the batches listing it, and
        ///      `transportDayCursor` that day's consumption cursor, so
        ///      allocation resumes where it left off instead of rescanning a
        ///      history the legacy lane can grow without bound. A bare
        ///      oldest-first scan is unbounded on a hot path: the lane can
        ///      mint arbitrarily many small batches listing one day, and a
        ///      claim or permissionless sweep forced to traverse all of them
        ///      exceeds the block gas limit — permanently blocking an
        ///      obligation behind backing that exists.
        ///
        ///      A batch's POSITION in a day's index is not an order (Codex
        ///      #2232 r3). Since #2828 the ingress itself links each epoch into
        ///      its day as it lands, so position follows landing, but the rule
        ///      is still not to read position as the order. The order is the delivery's
        ///      own `ingressPackets[batchId].arrivedAt`: written once by the
        ///      ingress that received it, immutable, and returned with every
        ///      entry so a reader never infers it from the array. Design §5c
        ///      does not allocate by this order in any case — an assignment is
        ///      computed off-chain and checked for VALIDITY, with
        ///      fewest-remaining-member-days-first (oldest on ties) as a
        ///      preparer DEFAULT — so the arrival key is what that tie-break
        ///      reads, not a priority the chain enforces.
        mapping(bytes32 => TransportBatch) transportBatches;
        mapping(uint256 => bytes32[]) transportBatchesByDay;
        mapping(uint256 => uint256) transportDayCursor;
        mapping(bytes32 => TransportRemainder) transportRemainders;
        /// @dev #1566 transport epochs PR 3b-ii-A (Codex #2276 r7), appended —
        ///      each day's epochs as an ORDERED LIST by (arrival, batch id),
        ///      kept beside the membership array `transportBatchesByDay`:
        ///      `transportDayHead` / `transportDayTail` are its ends,
        ///      `transportDayNext` / `transportDayPrev` its links (a passed
        ///      node's `prev` is `LibRewardCustody.TRANSPORT_PASSED`: never
        ///      followed, it marks the node as behind the window), and
        ///      `transportDayCursorNode` the day's consumption cursor as a
        ///      NODE (zero = the head). A list inserts in constant work given
        ///      the predecessor, which is what bounds a late epoch's indexing;
        ///      an arrival-sorted ARRAY had to shift every newer entry, which
        ///      no budget could bound for the day itself.
        ///
        ///      The LIST is a day's ONLY order and its only read source (Codex
        ///      #2296 items 2 and 4): every member is linked as it is pushed,
        ///      so the list holds every day whole from its first member, and
        ///      `transportBatchesByDay` is the membership set alone. An earlier
        ///      revision of this slice carried a second, ARRAY-ordered read
        ///      path for days indexed before the list, with a catch-up link
        ///      and a conversion; no chain ever held such a day, and the two
        ///      sources were the root of four review rounds, so the path was
        ///      removed rather than carried. `transportDayCursor` above is the
        ///      day's cursor as a POSITION in the list's order — the count of
        ///      leading exhausted epochs, exact because the cursor only
        ///      advances (Codex #2276 r11) — and `transportDayCursorNode` the
        ///      same cursor as the node it stands on.
        mapping(uint256 => bytes32) transportDayHead;
        mapping(uint256 => bytes32) transportDayTail;
        mapping(uint256 => mapping(bytes32 => bytes32)) transportDayNext;
        mapping(uint256 => mapping(bytes32 => bytes32)) transportDayPrev;
        mapping(uint256 => bytes32) transportDayCursorNode;
        // ─── #2342 — ledger-anchored VPFI fee-tier exclusion (APPENDED) ──────
        // Per-(loan, side) record of the VPFI this loan currently keeps out of
        // a vault owner's fee tier because it is owed to someone else: the loan
        // is terminal and that side's position NFT is held by a wallet other
        // than the stored party whose vault holds the funds. `*Vault` is the
        // vault owner the exclusion is charged to (zero = no exclusion on that
        // side); `*Vpfi` is the amount currently added to
        // `frozenVpfiOwedByVault[*Vault]`. The amount is DERIVED, never written
        // independently: it always equals the VPFI in that side's per-loan
        // encumbrance records (`LibEncumbrance.vpfiReservedOnSide`) or, for
        // the borrower side of a FallbackPending VPFI-collateral loan, its
        // fallback custody row (`fallbackVaultCustody`, #1566 slice 2), kept
        // in step by `LibTierExclusion.sync`, which every per-loan ledger
        // mutator, every fallback custody row move, every terminal transition
        // (and fallback entry) and every position-NFT transfer or burn
        // re-runs. Zero on the common path (untransferred or live loans).
        mapping(uint256 => address) tierExclusionLenderVault;
        mapping(uint256 => uint256) tierExclusionLenderVpfi;
        mapping(uint256 => address) tierExclusionBorrowerVault;
        mapping(uint256 => uint256) tierExclusionBorrowerVpfi;
        // ───────── 3b-ii-A2 (#2305) — staging (append-only) ─────────
        /// @dev One record per obligation-day; key = keccak256(abi.encode(user, side, day)).
        mapping(bytes32 => StagingRecord) stagingRecords;
        /// @dev Standing staging records per batch. A referenced batch is
        ///      neither parked, retired nor passed by any day's cursor.
        mapping(bytes32 => uint256) transportBatchReferences;
        /// @dev Per day, every epoch linked anywhere but at the list's tail,
        ///      in arrival order — what a record's resume walks first, so an
        ///      epoch that sorted ahead of its continuation is never skipped.
        mapping(uint256 => bytes32) transportDayLateHead;
        mapping(uint256 => bytes32) transportDayLateTail;
        mapping(uint256 => mapping(bytes32 => bytes32)) transportDayLateNext;
        mapping(uint256 => mapping(bytes32 => bytes32)) transportDayLatePrev;
        mapping(uint256 => uint256) transportDayLateCount;
        /// @dev Bumped whenever a late link lands anywhere but the chain's
        ///      tail — the chain is kept in the ledger's own order, so a link
        ///      can land behind a record's place in it; the record then
        ///      restarts its late walk.
        mapping(uint256 => uint256) transportDayLateGen;
        /// @dev Per obligation key: how many records have opened under it,
        ///      so per-record lookups keyed by (key, nonce) never read a
        ///      closed record's entries; and until when a new record may not
        ///      open after a non-settlement release.
        mapping(bytes32 => uint256) stagingNonce;
        /// @dev RETIRED by A2-ii: the obligation-keyed cooldown A2-i set at an
        ///      unwind. The design's cooldown is keyed to the BATCH
        ///      (`transportBatchWindows`); this slot stays allocated, never
        ///      read, per the append-only layout rule.
        mapping(bytes32 => uint64) stagingCooldownUntil;
        /// @dev Per (key, nonce): a batch's position in the record's list plus
        ///      one, and whether it was passed over untyped — both O(1).
        mapping(bytes32 => mapping(bytes32 => uint256)) stagingBatchIndexPlusOne;
        mapping(bytes32 => mapping(bytes32 => bool)) stagingSkippedSeen;
        /// @dev Reserved, never paid: headroom a record holds until its last
        ///      page converts it to paid or its unwind releases it. Kept apart
        ///      from the paid counters so a reservation never reads as a
        ///      payout to a concurrent one-call settlement.
        uint256 interactionPoolReserved;
        uint256 rewardBudgetArmedFreshReserved;
        uint256 liveFreshReserved;
        uint256 recycleBucketReserved;
        mapping(uint256 => mapping(uint8 => uint256)) loanSideRewardReservedVpfi;
        /// @dev 3b-ii-A2 (Codex #2308 r7) — records in `Resolving`: a page of
        ///      such a record has consumed epoch value that, while custody is
        ///      inactive, rests in the Diamond's balance under no attribution
        ///      until the last page pays it. Custody activation relocates by
        ///      attribution and would strand it, so activation refuses while
        ///      this is non-zero; a resolving record only completes, by
        ///      permissionless pages, so the refusal is never permanent.
        /// @dev 3b-ii-A2 (Codex #2308 r7, r13) — records holding a live
        ///      RESERVATION (`Reserved` or `Resolving`). A global posture
        ///      change cannot straddle one: the reward-custody activation
        ///      relocates the balance a reservation counts against, and a
        ///      reward-ROLE change moves the delivered allowance a reservation
        ///      was taken against, so both refuse while this is non-zero. One
        ///      counter, every posture gate.
        uint256 stagingEncumberedCount;
        /// @dev 3b-ii-A2 (Codex #2308 r13) — VPFI in STAGED form across every
        ///      batch: debited from the batches' balances and credited to no
        ///      one until a record resolves or unwinds. While reward custody is
        ///      inactive those tokens rest in the Diamond's own balance, so
        ///      this is an EARMARK of it — the sixth reserved source, and the
        ///      one {LibVpfiRecycle.freshBackingRoom} subtracts on that path.
        uint256 stagedEpochTotal;
        /// @dev 3b-ii-A2 (Codex #2308 r13) — the record's staged batches, by
        ///      `recordNonceKey(key, nonce)` and insertion index. Outside the
        ///      record struct so closing one is bounded; the nonce makes a
        ///      re-opened record's namespace fresh without any clearing.
        mapping(bytes32 => mapping(uint256 => StagedBatch)) stagingBatches;
        /// @dev 3b-ii-A2 (Codex #2308 r15) — per day, every batch whose
        ///      balance a record RESTORED (an unwind, or a resolution's
        ///      unconsumed excess), in the order restored. The day's third
        ///      growth signal beside its list and its late chain: a standing
        ///      record reads it from where it last read, re-offers what it
        ///      finds, and reserves nothing while an entry is unread, so a
        ///      restored epoch is never skipped for live funding.
        mapping(uint256 => bytes32[]) transportDayRestored;
        /// @dev #2407 — the refinance request (a refinance-tagged borrower
        ///      offer) recorded for each loan, by loan id; 0 = none. At most
        ///      one per loan. Read ONLY through {LibRefinanceRequest.live}: a
        ///      cancelled, accepted, expired or orphaned request stays in the
        ///      slot but is not live, so no path that ends a request has to
        ///      clear it.
        mapping(uint256 => uint256) refinanceRequestOfLoan;
        /// @dev #2374 — what each ERC-20 loan owed at its most recent default,
        ///      by loan id. Written ONLY by {LibOwedAtDefault} and never
        ///      cleared; `ClaimViewFacet.getOwedAtDefault` reports it only while
        ///      the loan stands defaulted. `recordedAt == 0` means none was
        ///      ever written (never defaulted, a default before this record
        ///      existed, or a rental).
        mapping(uint256 => OwedAtDefault) owedAtDefault;
        /// @dev #2427 — what internal matching cleared from each ERC-20 loan,
        ///      by loan id. Written ONLY by {LibOwedAtInternalMatch} and never
        ///      cleared; `ClaimViewFacet.getOwedAtInternalMatch` reports it only
        ///      while the loan stands `InternalMatched`, closed from `Active`.
        mapping(uint256 => OwedAtInternalMatch) owedAtInternalMatch;
        /// @dev A2-ii — the batch-keyed priority window ({TransportBatchWindow}).
        mapping(bytes32 => TransportBatchWindow) transportBatchWindows;
        /// @dev A2-ii — record nonce key => batch => the record found the batch
        ///      CONTESTED (fully held by other records while it stayed short),
        ///      so it may register for that batch's window.
        mapping(bytes32 => mapping(bytes32 => bool)) transportBatchWaiting;
        /// @dev A2-ii — batch => obligation key => a priority reservation was
        ///      taken: NON-RENEWABLE, permanent for the obligation on the batch.
        mapping(bytes32 => mapping(bytes32 => bool)) transportBatchPriorityUsed;
        /// @dev A2-ii — the claimant-side DOMAIN records ({StagingDomain}),
        ///      keyed `keccak256(abi.encode(user, side))`.
        mapping(bytes32 => StagingDomain) stagingDomains;
        /// @dev A2-ii — domain key => loan id => the DAYS of that loan the
        ///      domain's reserved day records carry: the proration carry the
        ///      domain's later days count as already rewarded.
        mapping(bytes32 => mapping(uint256 => uint32)) stagingDomainLoanDays;
        /// @dev A2-ii — domain key => loan id => the loan-side amount the
        ///      domain's reserved records hold: counted as PAID by the domain's
        ///      later days, and excluded from the "another holder's reservation
        ///      binds" test, since it is this domain's own.
        mapping(bytes32 => mapping(uint256 => uint256)) stagingDomainLoanReserved;
        /// @dev A2-ii — user => side => the claimant-side's entry LIFECYCLE
        ///      VERSION, bumped by every lifecycle transition of any of the
        ///      user's entries on that side ({LibInteractionRewards.noteEntryLifecycle}),
        ///      so a domain's revalidation is O(1) when nothing moved.
        mapping(address => mapping(uint8 => uint256)) rewardLifecycleVersion;
        /// @dev A2-ii (c) — how many transport batches this chain has ever
        ///      admitted: the global short-circuit that makes the legacy
        ///      slice's listed-day scan free on every chain without one.
        uint256 transportBatchesAdmitted;
        /// @dev 3b-ii-B — a day every obligation covering which has TERMINATED,
        ///      proven once by a completed closure walk. A monotone fact of a
        ///      past day (no entry can begin or stop covering it), so irreversible.
        mapping(uint256 => bool) dayObligationsClosed;
        /// @dev 3b-ii-B — closure walks by `LibRewardClosure.walkKey(day, starter, nonce)`.
        mapping(bytes32 => ClosureWalk) closureWalks;
        /// @dev 3b-ii-B — the last walk nonce each starter used.
        mapping(address => uint64) closureWalkNonce;
        /// @dev Slice 4 PR C-1 (#1566) — the custody era registry. Era 0 is
        ///      the pre-registry era every existing figure keys
        ///      (`LibRewardCustody.RECONCILIATION_QUEUE_ERA`); a role change on an
        ///      activated custody retires the live era and opens the next.
        ///      NOT the reporter's `rewardEra*` / `dayClockEra` family, which
        ///      tracks the canonical DEPLOYMENT a day's clock came from.
        uint64 custodyEraCurrent;
        mapping(uint64 => CustodyEra) custodyEras;
        /// @dev Σ `custodyEras[*].holderRow` — kept as a counter so the
        ///      attributed total stays one read, never a scan over eras.
        uint256 custodyEraRowsTotal;
        /// @dev RETIRED (#1566 PR C revision — no backfill: history is era 0).
        ///      Kept for the append-only layout; nothing reads or writes it.
        bool custodyEraBackfillComplete;
        /// @dev PR C-2 — Σ fresh absorbed into the recycle bucket that a RETIRED
        ///      era's row funded (counted apart from live-funded absorption).
        uint256 recycleEraFundedCumulative;
        /// @dev RETIRED (#1944): PR C-4's parked-message lane for kind-2 /
        ///      kind-5 broadcasts the era-rotation gate refused. Both wires
        ///      are gone, so nothing parks. Kept for the append-only layout;
        ///      nothing reads or writes them.
        mapping(uint256 => ParkedBroadcast) retiredParkedBroadcasts;
        uint256 retiredParkedBroadcastCount;
        mapping(uint64 => uint256) retiredCustodyEraParkedOpen;
        /// @dev RETIRED with the backfill (#1566 PR C revision): the packet list
        ///      and the backfill's record. Kept for the append-only layout;
        ///      nothing reads or writes them.
        bytes32[] ingressPacketHashes;
        bool custodyEraBackfillStarted;
        uint256 custodyEraBackfillPacketsSupplied;
        uint256 custodyEraBackfillPacketsCounted;
        uint256 custodyEraBackfillPacketsAttested;
        // ── #1219 (S-4) — service capacity deposits, DARK behind `serviceCapacityEnabled` ──
        /// @dev The channel's switch (admin now, governance later). While false,
        ///      posting is refused; withdrawals and the permissionless free tier
        ///      stand — the disabled path is the LAUNCH path, since VPFI is
        ///      earn-only and a required deposit would make the gated roles
        ///      unreachable (owner, 2026-08-03).
        bool serviceCapacityEnabled;
        /// @dev The deposit escrow: a `RewardCustodyHolder` instance bound once,
        ///      moving tokens only at the Diamond's instruction. NEVER the reward
        ///      holder and never this contract's own balance — the delivered-funding
        ///      bound is the remedy for new custody classes, not another
        ///      subtraction in `backingPosition`, and deposits must not commingle
        ///      with LIF custody or reward budgets.
        address serviceCapacityEscrow;
        /// @dev The VPFI rotation epoch deposits are keyed by: 0 until the first
        ///      rotation under this regime (slice 3 bumps and archives it).
        uint64 vpfiRotationEpoch;
        /// @dev `(role, operator, rotationEpoch)` → the deposit record.
        mapping(uint8 => mapping(address => mapping(uint64 => ServiceCapacityDeposit))) serviceDeposits;
        /// @dev Σ principal the escrow holds per rotation epoch — the fourth
        ///      tracked VPFI balance class, published by the facet.
        mapping(uint64 => uint256) serviceDepositEscrowByEpoch;
        /// @dev role → its capacity curve (slice 2). `freeTier == 0` — unset, or
        ///      CLEARED by a VPFI token rotation (slice 3) — means that role's limiter
        ///      is dark; the epoch counter is never reset, so a re-set curve still
        ///      retires every bucket of the old regime.
        mapping(uint8 => CapacityCurve) capacityCurves;
        /// @dev (role, actor) → the capacity bucket (slice 2).
        mapping(uint8 => mapping(address => CapacityBucket)) capacityBuckets;
        /// @dev adapter → the operator identity its fills are charged to (actor
        ///      rule 2): written by the adapter factory at creation (the keeper it
        ///      names), overridable by the admin for adapters created before this.
        mapping(address => address) adapterOperator;
        /// @dev Slice 3 — the ARMING FEE rate (1e18 = the whole newly-armed
        ///      principal) charged on the principal a post or raise ACTUALLY arms
        ///      (the part landing below `bondAt4x`). `armingFeeRate == 0` ⇒ arming
        ///      is dark: posting is refused. A positive rate sits inside the fixed
        ///      bounds in `LibServiceCapacity` (0.5%–10%).
        uint256 armingFeeRate;
        /// @dev RETIRED (#1219, 2026-10-18) — the former mutable arming-fee floor,
        ///      replaced by the fixed bounds. Never read or written; the slot stays
        ///      so the Storage layout remains append-only.
        uint256 armingFeeFloor;
        /// @dev Slice 3 — rotation epochs RETIRED by a VPFI token rotation, and the
        ///      token each epoch's principal is denominated in (the live epoch's is
        ///      `vpfiToken`; it is recorded here too, so a retired epoch keeps its
        ///      asset after the pointer moves on).
        mapping(uint64 => bool) rotationEpochArchived;
        mapping(uint64 => address) rotationEpochToken;
        /// @dev #1219 review — (role, initiator) → the FREE-TIER bucket an unbound
        ///      route (rule 4) charges: the initiator's permissionless baseline, kept apart from that address's
        ///      bonded bucket so a free-tier charge never re-clamps credit a deposit
        ///      bought, and a deposit never lifts a free-tier route.
        mapping(uint8 => mapping(address => CapacityBucket)) capacityFreeBuckets;
        /// @notice #1566 PR 1 review — Σ fresh RE-CREDITED in-holder (an era's
        ///         release, a pending-surplus drain): raised into
        ///         `rewardBudgetArmedFreshReceived` as headroom, but counted
        ///         there once already at its delivery. The counted-funding view
        ///         nets it out so a chain's counted funding still reconciles
        ///         against what Base sent.
        uint256 rewardBudgetFreshReCredited;
        /// @notice #1566 PR C revision — the HIGHEST custody era each source
        ///         chain has reported (B4 day report), keyed by chain id. The
        ///         canonical chain stamps every budget remittance to that chain
        ///         with it. Eras only grow on a chain; reports may arrive out of
        ///         order, so the record only rises.
        mapping(uint32 => uint64) chainCustodyEraReported;
        /// @notice #1566 PR C revision — the custody era each reconciliation entry
        ///         was made in, plus one (zero: made before the stamp, era 0). A
        ///         correction is admitted only in that era.
        mapping(uint256 => uint64) reconciliationEntryEraPlusOne;
        /// @notice #2459 r1 — set the first time a NONZERO sanctions oracle is
        ///         installed, never cleared. The service-capacity deposit surface
        ///         reads a disabled oracle on a chain that once screened as an
        ///         OUTAGE (design: "disabled-after-configured defers every
        ///         mutation"): with screening once live, "no persisted flag" no
        ///         longer proves an operator clean, so an off switch must not
        ///         reopen principal release. A never-configured chain runs open.
        bool sanctionsOracleEverSet;
        /// @notice #2459 r5 — provisional compensation value HELD APART: counted as
        ///         neither delivered (`rewardBudgetArmedFreshReceived`) nor uncounted
        ///         (`rewardBudgetFreshUncounted`) until the day's broadcast confirms or
        ///         demotes it, so delivered = counted + uncounted + this, always. In
        ///         custody it is the `Provisional` row; a hold made before custody
        ///         activation rests at the Diamond and is counted here alone.
        uint256 rewardBudgetFreshProvisional;
        /// @dev #2047 — ONE Base-set ceiling on the recycled credit Base ATTRIBUTES
        ///      to a mirror per day (VPFI wei; 0 = uncapped, the deploy default).
        ///      The mirror supplies both terms of `min(forDayReported, headroom)`,
        ///      so a mirror holding accumulated headroom could compress it into one
        ///      day and accelerate its own keeper earmark; this bounds the per-day
        ///      attribution — the allocation MIX and TIMING — from Base's side.
        ///      Required to be non-zero before a chain's keeper bps may be armed.
        mapping(uint32 => uint256) chainDailyAttributionCap;
        /// @dev #2047 — the credit a chain's own day figures named that the ceiling
        ///      trimmed, carried by BASE and dripped on later days at no more than the
        ///      ceiling per day, so an honest chain loses nothing to the cap and a
        ///      hostile one cannot compress it into one day. Base-tracked: the mirror
        ///      supplies neither its size (the ceiling trims it) nor its pace.
        mapping(uint32 => uint256) chainAttributionBacklog;
        /// @dev RETIRED (#1944, owner decision 2026-10-26 "Retire all three"). Was the
        ///      admin-armed first day of the mirror-side DELIVERY GATE. The gate now binds
        ///      by role: every day on a Mirror, from its first, with no arming step
        ///      (`LibRewardCustody.dayAwaitsFreshDelivery`). Same type and position; no
        ///      longer read or written.
        uint256 retiredDayDeliveryGateFromDay;
        /// @dev RETIRED (#918). Was the #1944 ingress stamp of the FIRST
        ///      batchless budget packet proven to list a day, which made the
        ///      day landed on its own. A day's slice now arrives in one or more
        ///      PARTS, so one proven lister no longer means the day has landed:
        ///      `dayDeliveryParts` (appended below) sums every landed part per
        ///      component, and `LibRewardCustody.dayDeliveryLanded` reads only
        ///      that. Same type and position; no longer read or written.
        mapping(uint256 => bytes32) retiredDayDeliveryProvedBy;
        /// @dev #1566 sanctions reward-forfeit — per wallet, the EVIDENCE CHAIN
        ///      that its sanctions flag is CONFIRMED, packed
        ///      `oracle(160) | flaggedAt(48) | lastSeenAt(48)` (the one codec is
        ///      `LibRewardSanctions.packEvidence`): the oracle the observations
        ///      were made against, when the chain started, and its latest
        ///      authoritative Flagged observation. Written ONLY by
        ///      `LibRewardSanctions.observe`, after an authoritative read, so
        ///      nobody can forge a chain or break one: a Flagged read with no
        ///      live chain (no #1123 marker, another oracle, or a gap over
        ///      `MAX_OBS_GAP_SECS`) restarts it at now; a Flagged read on a live
        ///      chain moves `lastSeenAt`; a Clean read deletes it. Undelivered
        ///      interaction reward is forfeitable only once a live chain spans
        ///      `CONFIRM_SECS`. WHY a word of its own beside
        ///      `sanctionsConfirmedFlagged`: that marker carries no time and is
        ///      set by several paths on one read, while a forfeit is
        ///      irreversible and must never follow one read. Appended — the
        ///      Storage struct is append-only.
        mapping(address => uint256) rewardSanctionsEvidence;
        /// @dev #1452 — per destination, the recycled share of every remittance
        ///      Base saw ACKNOWLEDGED: delivered custody that mirror must have
        ///      relocated (`recycleCustodyRelocatedCumulative`) at least this much
        ///      of. An arrival credited through the ordinary absorption path
        ///      instead would report Base's own top-up as the mirror's absorption
        ///      and leave this figure ahead of the mirror's — the one exclusion
        ///      variant no on-chain bound catches, observed by the mesh watcher.
        mapping(uint32 => uint256) chainRemittedRecycledAcked;
        /// @dev #1452 — the same share for FORCED finalizations: evidenced by an
        ///      operator, not acknowledged by a delivery, so kept apart.
        mapping(uint32 => uint256) chainRemittedRecycledForceFinalized;
        /// @dev RETIRED (#2910). Was the per-destination DECLARED recycled
        ///      share of remittances acknowledged before the booking existed,
        ///      booked by the #2489 history walk on a Diamond upgraded in
        ///      place. Every chain reaches this build by a fresh deploy, where
        ///      every consumption books at its acknowledgement, so the walk
        ///      and this figure are gone. The slot keeps its place and is no
        ///      longer read or written.
        mapping(uint32 => uint256) retiredChainRemittedRecycledAckedFromHistory;
        /// @dev #1566 sanctions rule (owner 2026-10-14) — per wallet, the
        ///      RECORDED windows of its ended confirmed chains, each packed
        ///      `fromDay(128) | toDay(128)` (the one codec is
        ///      `LibRewardSanctions.packWindow`): the reward days it earned
        ///      while a confirmed flag stood, from the day of the chain's first
        ///      Flagged observation through the day of its last. Append-only,
        ///      written ONLY by `LibRewardSanctions.observe` when a confirmed
        ///      chain is cleared or restarted over, so a day settled later —
        ///      by the wallet's own claim after revocation included — still
        ///      forfeits. The live chain's window is read from
        ///      `rewardSanctionsEvidence` itself.
        mapping(address => uint256[]) rewardSanctionsWindows;
        /// @dev #1566 sanctions rule (owner 2026-10-14) — per wallet, reward
        ///      earned BEFORE a confirmed flag, settled and SET APART for it
        ///      (custody row `SanctionsHeld` once custody is active; the
        ///      Diamond's balance before). Paid out by the wallet's next claim
        ///      once it is no longer barred. Already charged to the pool and
        ///      the delivered ledger when set apart, so its release spends
        ///      neither again.
        mapping(address => uint256) rewardSanctionsHeld;
        /// @dev Σ `rewardSanctionsHeld` — the figure the `SanctionsHeld` row
        ///      must equal at custody activation, and the earmark the fresh
        ///      backing room nets out of the Diamond's balance before it.
        uint256 rewardSanctionsHeldTotal;
        /// @dev #1566 slice 2 — per loan, the collateral units of the CURRENT fallback episode
        ///      held in `loan.borrower`'s vault under `loanCollateralLien[loanId]`. Non-zero only
        ///      while FallbackPending; equals the active snapshot's total; the custody
        ///      discriminator (`snapshot active && total != this` = legacy Diamond-held row).
        ///      WHY a row of its own beside `fallbackSnapshot`: the snapshot is the SPLIT (who
        ///      is owed what), this is the CUSTODY (what the vault holds for the episode). They
        ///      agree at every transaction boundary, and the one state in which they disagree is
        ///      exactly the pre-slice-2 Diamond-held row, which fails closed (owner decision
        ///      O1 = A, 2026-10-07: fresh deploy, no migration). Written ONLY through
        ///      `LibFallbackCustody`, one `FallbackCustodyMoved` event per change, and read by
        ///      the FallbackPending clause of `LibTierExclusion`.
        ///      Appended — the Storage struct is append-only.
        mapping(uint256 => uint256) fallbackVaultCustody;
        /// @dev #1219 (Codex #2556 r3–r6) — per capacity deposit record
        ///      (`role → operator → rotation epoch`), the arming fee PREPAID beyond
        ///      what the record has armed so far, in 1e18ths of one token unit
        ///      (always < 1e18). Each post charges its share less this credit,
        ///      rounded UP, and keeps the overpayment here, so no record ever pays
        ///      below `rate × everything it armed` (no split post and no fresh
        ///      operator arms anything fee-free) nor more than one smallest unit
        ///      above it. See `LibServiceCapacity.armingFeeAndCredit`.
        ///      Keyed by rotation epoch like the record itself: a VPFI token
        ///      rotation retires the epoch, and with it any credit left there
        ///      (under one smallest unit of the OLD token, which no post under the
        ///      new token can use). That sub-unit remainder is forfeited, not
        ///      refunded — disclosed in the spec (Codex #2556 r8).
        ///      Kept beside the record rather than in `ServiceCapacityDeposit` so
        ///      that struct's getter ABI is unchanged. Appended — append-only.
        mapping(uint8 => mapping(address => mapping(uint64 => uint256))) armingFeePrepaid;
        /// @dev #2550 — per lender intent (`owner → lendingAsset → collateralAsset → slot`,
        ///      the `lenderIntent` key), whether its owner opted it into priority
        ///      routing: a fill the solver's capacity would refuse may then spend
        ///      one of the owner's priority credits instead. Written ONLY through
        ///      `LibPriorityRouting.writeFlag` (one event per change): reset to
        ///      false by every `setLenderIntent` (a replacement intent never
        ///      inherits an old opt-in), cleared by `cancelLenderIntent`, toggled by
        ///      the owner on a live intent. Appended — append-only.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => bool)))) lenderIntentPriority;
        /// @dev #2559 (Codex #2563 r5) — set ONCE, by this version's
        ///      `PerkFacet.setPerkConfig`, on the first priced counted write of the
        ///      priority-routing perk (id 1): the explicit arming of its effect. A
        ///      configuration or credits of id 1 inherited from before #2550 carry
        ///      no effect until it is set (`LibPriorityRouting.deliverable` and
        ///      `.covers` both read it), and it refuses to be set while units of
        ///      id 1 sold before the effect existed are outstanding. Never cleared:
        ///      disarming (a zero price) stops sales, not credits already bought.
        ///      Appended — append-only.
        bool priorityRoutingPerkArmed;
        /// @dev #2561 — per `remitId`, the remote adapter the remittance's
        ///      message was bound to, read from the messenger at the send and
        ///      never changed after (`LibRewardRemitDispatch.dispatchRemitTail`
        ///      is the one writer). Zero only for a remit dispatched before the
        ///      record existed. Kept beside the reservation rather than in
        ///      `RemitReservation` so that struct's getter ABI is unchanged: a
        ///      keeper reading a Diamond deployed before this field decodes the
        ///      same reservation it always did. Appended — append-only.
        mapping(uint256 => address) remitRemoteMessenger;
        /// @dev #2619 — per finalized `dayId`, the chains that were on the
        ///      expected-source list when the day finalized and had not
        ///      reported, in list order: the chains whose interest counts as
        ///      zero for that day. Written only by
        ///      `RewardAggregatorFacet._finalizeAndWrite`, once per day (a
        ///      finalized day never finalizes again). Before this record a
        ///      reader could only work the set out against the list as it
        ///      stood at read time, which a later list edit changes. Together
        ///      with `chainDailyIncluded` it is the finalization's own account
        ///      of what it summed. `recorded` marks a day whose finalization
        ///      wrote the record at all, so an empty `zeroed` is never
        ///      confused with a day finalized before the record existed.
        ///      Appended — append-only.
        mapping(uint256 => DayFinalizationRecord) dayFinalizationRecord;
        /// @dev #2645 — per `[dayId][chainId]`, the recycled day credit the
        ///      chain's report CLAIMED (its `recycledForDay18`), held from
        ///      the report's arrival until the day finalizes. Attribution
        ///      (`LibVpfiRecycle.attributeChainDayRecycled`) reads it then, and
        ///      only for a chain the finalization counts, so a report the day
        ///      did not count never sizes the day's recycled budget. Written by
        ///      `LibVpfiRecycle.recordChainRecycled`. Appended — append-only.
        mapping(uint256 => mapping(uint32 => uint256)) chainDailyRecycledReported;
        /// @dev #2721 — per wallet, the most VPFI it agreed to be billed per
        ///      loan side for paid notifications; zero means no consent. Set
        ///      only by the wallet itself (`NotificationFeeFacet.setNotificationFeeConsent`,
        ///      through `LibNotificationFee.setConsent`) and read by
        ///      `LibNotificationFee.bill`, which refuses a payer whose cap is
        ///      zero or below the fee being billed. Before this record the
        ///      billing role could debit any loan party; the opt-in lived only
        ///      off-chain. Appended — append-only.
        mapping(address => uint256) notificationFeeConsentCap;
        /// @dev #2419 — the treasury fee ledger (README §13 analytics): one
        ///      timestamped entry per treasury-fee accrual, valued in the
        ///      active numeraire at accrual time by the one shared rule
        ///      (1e18-scaled, rounded down; 0 when the rule cannot value the
        ///      fee). Appended only by `LibFacet.recordTreasuryAccrual`;
        ///      read by MetricsFacet for the 24h/7d revenue windows and
        ///      `getRevenueStats(days_)`, capped per query by
        ///      MAX_FEE_EVENTS_ITER. A ledger holds one unit throughout, so it
        ///      replaces the retired `feeEventsLog` rather than continuing it:
        ///      a Diamond refreshed in place across #2419 starts this ledger
        ///      empty, and its totals count only fees accrued since.
        ///      Appended — append-only.
        FeeEvent[] feeLedger;
        /// @dev #2419 — running total of `feeLedger`'s values, so
        ///      `MetricsFacet.getTreasuryMetrics().totalFeesCollectedNumeraire`
        ///      is an O(1) read. Never decreases; stops at the uint256 maximum
        ///      rather than overflowing. Appended — append-only.
        uint256 feeLedgerTotal;
        /// @dev #2760 — governance's floor on a standing intent's smallest
        ///      fill, in the active numeraire (1e18). Zero reads as
        ///      {MIN_INTENT_FILL_NUMERAIRE_DEFAULT}; read through
        ///      {cfgMinIntentFillNumeraire}. Written only by
        ///      `LenderIntentFacet.setMinIntentFillNumeraire`, and reset to zero
        ///      by a numeraire rotation (the value was denominated in the old
        ///      unit). Appended — append-only.
        uint256 minIntentFillNumeraire;
        /// @dev #898 / #911 — what Base last delivered to each broadcast
        ///      lane for each user (user => destination chain id => lane).
        ///      A lane is owed while its `nonce` is below the user's
        ///      `userTierPushNonce`; `ProtocolBroadcastFacet` delivers each
        ///      owed lane on its own and writes this row only after a send
        ///      succeeds (or when the lane already holds the same effect, so
        ///      no message is needed). Appended — append-only.
        mapping(address => mapping(uint256 => TierLanePush)) tierLanePush;
        /// @dev RETIRED (#1277). Was the per-lane spacing window under which
        ///      the protocol budget paid a tier push that did not lower the
        ///      lane. Since #1277 the budget pays only a push that lowers what
        ///      a lane grants, and never a raise, so no window exists. The
        ///      slot keeps its place and is no longer read or written. Do not
        ///      reuse it. Appended — append-only.
        uint32 retiredTierPushSpacingSec;
        /// @dev #2748 — the SHARE of the rate-model band: the most a model may
        ///      move a quote, as basis points of the reference rate itself
        ///      (5_000 = ± 50% of the market rate). The band's half-width is
        ///      the tighter of this share and the points cap. 0 ⇒
        ///      {RATE_MODEL_RELATIVE_DEVIATION_BPS_DEFAULT}; written only by
        ///      `RateModelFacet.setRateModelBand`. Appended — append-only.
        uint16 rateModelRelativeDeviationBps;
        /// @dev #2748 — the FLOOR of the rate-model band, in absolute APR
        ///      basis points: the half-width never falls below it, so a zero
        ///      or tiny reference rate still leaves a model room to move. 0 ⇒
        ///      {RATE_MODEL_MIN_DEVIATION_BPS_DEFAULT}; written only by
        ///      `RateModelFacet.setRateModelBand`, never above the points cap.
        ///      Appended — append-only.
        uint16 rateModelMinDeviationBps;
        /// @dev #918 — Base's per-(destination, day) remit LEDGER: a day's whole
        ///      slice may go in several sends ("parts"), and this is the record
        ///      of what the whole is and how much of it has gone. Locked at the
        ///      day's first part and never changed by a release; every ordinary
        ///      day a remittance acts on goes through it, close-only days
        ///      included. Written only by `LibRemitDayLedger`. Base-only.
        ///      Appended — append-only.
        mapping(uint32 => mapping(uint256 => RemitDayLedger)) remitDayLedger;
        /// @dev #918 — the mirror's per-day DELIVERY record: the whole slice
        ///      Base said it is sending for the day, and the sum of the parts
        ///      that have landed here, per component. Written only by
        ///      `LibRewardCustody._noteDayDeliveryPart`, at the ingress of the
        ///      budget packet that names the day (#2828); `landedAt` is the one
        ///      word `LibRewardCustody.dayDeliveryLanded` reads. Mirror-only.
        ///      Appended — append-only.
        mapping(uint256 => DayDeliveryParts) dayDeliveryParts;
        /// @dev #918 (Codex #2959 r1) — fresh VPFI the LOCKED pre-commitment
        ///      (unarmed) remit days still owe their mirrors and have already
        ///      claimed against the 69M pool: the sum, over those days, of
        ///      their owed fresh less `RemitDayLedger.freshUncovered`. A day's
        ///      first part reserves its whole here, every part moves its own
        ///      fresh from here into `rewardBudgetRemittedGlobal`, so a day
        ///      sent in parts holds the pool exactly as a send of its whole in
        ///      one would. Armed days too (Codex #2959 r3): an armed day's
        ///      first part converts its whole fresh commitment
        ///      (`outstandingCommitFresh`) into this hold, because only day
        ///      sizing and sends net the commitments out of the pool, while a
        ///      claim, sweep or staging read sees this hold. Read only through `LibInteractionRewards.poolRemaining`,
        ///      the one definition of the pool's hard headroom; written only by
        ///      `LibRemitDayLedger.applyPart`. Base-only. Appended — append-only.
        uint256 remitDayFreshReserved;
        /// @dev #917 — the base chain a MIRROR detached from: written by the
        ///      reward-role setters on the effective Mirror → Detached change
        ///      (the old `baseChainId`), and cleared on every other effective
        ///      role change. It is the destination of a retired chain's
        ///      surplus return, so that destination is the chain that last
        ///      funded this mirror, never an admin argument. Mirror-only.
        ///      Appended — append-only.
        uint32 rewardDetachedFromBaseChainId;
        /// @dev #917 — the Base reward DEPLOYMENT (Diamond) the mirror
        ///      detached from: `rewardEraLastNonzero` at the same
        ///      Mirror → Detached change, written and cleared together with
        ///      `rewardDetachedFromBaseChainId` so the pair always names one
        ///      funding source. A later `setBaseRewardDeployment` while
        ///      Detached cannot move it. It rides the retired-surplus wire as
        ///      `issuingBase`, so a Base Diamond that replaced it refuses the
        ///      return instead of crediting it. Mirror-only. Appended —
        ///      append-only.
        address rewardDetachedFromBaseDeployment;
        /// @dev #917 — the one-way RETIRED flag. Set once by
        ///      `RewardReporterFacet.retireRewardChain`, only on a Detached
        ///      chain with a recorded detach origin (chain and deployment); never
        ///      cleared, and while set both reward-role setters refuse every
        ///      write. Opens `RepatriationFacet.sendRetiredSurplusReturn`.
        ///      Mirror-only. Appended — append-only.
        bool rewardChainRetired;
        /// @dev #917 — cumulative VPFI a retired mirror has sent back to Base
        ///      from its pending-surplus row. Written only by
        ///      `RepatriationFacet.sendRetiredSurplusReturn`. Mirror-only.
        ///      Appended — append-only.
        uint256 retiredSurplusReturnedCumulative;
        /// @dev #917 — per source chain, the VPFI Base credited to the recycle
        ///      bucket from that chain's retired-surplus returns: what
        ///      actually arrived, never a declared figure. Written only by
        ///      `RepatriationFacet.onRetiredSurplusReturnReceived`. Base-only.
        ///      Appended — append-only.
        mapping(uint32 => uint256) chainRetiredSurplusReturned;
        /// @dev #2963 — per destination, the first day NOT abandoned (exclusive
        ///      bound; 0 = none). Taking a chain off Base's expected-source
        ///      list abandons every day of it before the day after the removal:
        ///      no remit or compensation day below the bound is ever sent to
        ///      it again, and the pool room Base held for those days is
        ///      released by the walk below. Only raised, never lowered, so a
        ///      day once abandoned stays abandoned after the chain is re-listed.
        ///      Written only by `LibRemitDayLedger.abandonDestination`.
        ///      Base-only. Appended — append-only.
        mapping(uint32 => uint256) remitAbandonedBefore;
        /// @dev #2963 — per destination, the first day the release walk has NOT
        ///      yet released. Every day below it is abandoned and released;
        ///      the walk stops at the first unfinalized day and at the bound.
        ///      While it is below `remitAbandonedBefore`, the release is
        ///      unfinished and the chain cannot be re-listed. Written only by
        ///      `LibRemitDayLedger.walkAbandoned`. Base-only. Appended —
        ///      append-only.
        mapping(uint32 => uint256) remitReleaseCursor;
        /// @dev #2960 — per destination, the days whose ledger is LOCKED (a
        ///      part went) and not WHOLE: a day sent in part whose rest is
        ///      still owed. The mirror holds every later day behind such a day,
        ///      so the sender must continue it however old it is, and this is
        ///      the record that says which days those are without a scan of
        ///      every day ever sent. A day joins when a part leaves it owing or
        ///      a release reopens it, and leaves when it becomes whole or the
        ///      abandoned-day walk releases it. Written only by
        ///      `LibRemitDayLedger`. Base-only. Appended — append-only.
        mapping(uint32 => EnumerableSet.UintSet) remitOpenDays;
        /// @dev #1808 — per ERC-20 loan, the current lender-position holder's
        ///      interest ledger. Written only by `LibInterestLedger`. Appended
        ///      — append-only.
        mapping(uint256 => InterestLedger) interestLedger;
        /// @dev #1209 — per loan, the open seller claims, oldest first, at
        ///      most `LibInterestLedger.MAX_SELLER_CLAIMS`. Written only by
        ///      `LibInterestLedger`. Appended — append-only.
        mapping(uint256 => SellerInterestClaim[]) sellerInterestClaims;
        /// @dev #1209 — per loan, seller and asset: seller-claim interest
        ///      already paid into the seller's own vault and not yet withdrawn
        ///      by `SellerClaimFacet.claimAsSeller`. Reserved in `encumbered`
        ///      under the seller while it waits. Written only by
        ///      `SellerClaimFacet`. Appended — append-only.
        mapping(uint256 => mapping(address => mapping(address => uint256))) sellerInterestHeld;
        /// @dev #2814 — per loan and depositor: the loan's principal asset the
        ///      depositor (the borrower-position holder when they deposited)
        ///      put into their own vault for that loan's auto-extensions.
        ///      Reserved in `encumbered` under the depositor while it waits; an
        ///      extension draws it first, and the depositor may withdraw what is
        ///      left at any time. Written only by `LibEncumbrance`. Appended —
        ///      append-only.
        ///      Borrowing A: keyed by BORROWING id and depositor (was per
        ///      loan), so one reserve serves every loan of a borrowing.
        mapping(uint256 => mapping(address => uint256)) borrowingPaymentReserve;
        /// @dev #1558 — per refinance request (a borrower offer, by id): the
        ///      borrower's single-use Permit2 authorisation to pay off the loan
        ///      that request refinances. Whoever completes the refinance uses
        ///      it once; nothing else is ever authorised to pull the payoff.
        ///      Written only by `LibRefinancePayoff`. Appended — append-only.
        mapping(uint256 => RefinancePayoffPermit) refinancePayoffPermit;
        /// @dev #1832 — per ERC-20 lending asset, the principal of every loan
        ///      ever opened in it, in the asset's own units, recorded once as
        ///      the loan opens (`LibMetricsHooks.onLoanInitialized`). A
        ///      refinance opens a new loan and counts again; a lender-sale
        ///      record is not a loan and never counts. Never decreases.
        ///      Written only by `LibMetricsHooks`. Appended — append-only.
        mapping(address => uint256) lifetimePrincipalLent;
        /// @dev #1832 — per ERC-20 lending asset, the gross interest (before
        ///      the treasury's yield fee) borrowers have paid on loans in it,
        ///      in the asset's own units, recorded as each payment is made
        ///      (`LibMetricsHooks.onInterestPaid`). Never decreases from one
        ///      transaction to the next: a payment parked short takes back, in
        ///      the same transaction, only the part of what it just recorded
        ///      that did not arrive (`onInterestUndelivered`).
        ///      Written only by `LibMetricsHooks`. Appended — append-only.
        mapping(address => uint256) lifetimeInterestPaid;
        /// @dev #1832 — every asset a lifetime counter above has recorded,
        ///      so a reader can value the counters without scanning loans.
        ///      Only added to. Written only by `LibMetricsHooks`. Appended —
        ///      append-only.
        EnumerableSet.AddressSet lifetimeLendingAssets;
        /// @dev Protected account mode — per owner wallet, the account's
        ///      settings, lock and pending setting changes. Written only by
        ///      `LibProtectedAccount`. Appended — append-only.
        mapping(address => ProtectedAccount) protectedAccount;
        /// @dev Protected account mode — per owner, the active secondary
        ///      signers (at most `LibProtectedAccount.MAX_SIGNERS`). Written
        ///      only by `LibProtectedAccount`. Appended — append-only.
        mapping(address => EnumerableSet.AddressSet) protectedSigners;
        /// @dev Protected account mode — per owner and signer, a pending
        ///      signer addition or removal. Written only by
        ///      `LibProtectedAccount`. Appended — append-only.
        mapping(address => mapping(address => ProtectedSignerChange)) protectedSignerChange;
        /// @dev Protected account mode — per owner, the addresses a payout
        ///      may be sent to (at most `LibProtectedAccount.MAX_ALLOWLIST`).
        ///      Written only by `LibProtectedAccount`. Appended — append-only.
        mapping(address => EnumerableSet.AddressSet) protectedAllowlist;
        /// @dev Protected account mode — per owner and destination, a
        ///      pending allowlist addition: when it matures (zero means none)
        ///      and the change epoch it was requested in. Written only by
        ///      `ProtectedAccountFacet`. Appended — append-only.
        mapping(address => mapping(address => ProtectedAllowlistChange)) protectedAllowlistChange;
        /// @dev Protected account mode — per owner, the change epoch. A
        ///      lock, a primary replacement and a switch-off each advance it,
        ///      which voids every pending allowlist addition and signer
        ///      addition or removal requested before (they are mappings, so
        ///      they are voided by epoch, not swept). Survives a switch-off.
        ///      Written only by `ProtectedAccountFacet`. Appended —
        ///      append-only.
        mapping(address => uint64) protectedChangeEpoch;
        /// @dev Protected account mode — per owner and change epoch, the
        ///      destinations with a pending allowlist addition (at most
        ///      `LibProtectedAccount.MAX_ALLOWLIST`), so every pending
        ///      addition can be listed and cancelled. Keyed by epoch: a new
        ///      epoch starts from an empty set, so voiding needs no sweep.
        ///      Written only by `ProtectedAccountFacet`. Appended —
        ///      append-only.
        mapping(address => mapping(uint64 => EnumerableSet.AddressSet)) protectedPendingAllowlist;
        /// @dev Protected account mode — per owner and change epoch, the
        ///      nominees with a pending signer addition (at most
        ///      `LibProtectedAccount.MAX_SIGNERS`). Same epoch keying as
        ///      `protectedPendingAllowlist`. Written only by
        ///      `ProtectedAccountFacet`. Appended — append-only.
        mapping(address => mapping(uint64 => EnumerableSet.AddressSet)) protectedPendingSigners;
        /// @dev Protected account mode — every pending payout row by id.
        ///      Written only by `LibProtectedAccount`. Appended — append-only.
        mapping(uint256 => PendingPayout) pendingPayouts;
        /// @dev Protected account mode — per owner, the ids of the payout
        ///      rows still queued. Written only by `LibProtectedAccount`.
        ///      Appended — append-only.
        mapping(address => EnumerableSet.UintSet) pendingPayoutIds;
        /// @dev Protected account mode — per owner, asset and token id, the
        ///      amount held back in the owner's vault for queued payouts.
        ///      `LibEncumbrance.freeBalance` subtracts it beside the liens, so
        ///      an earmarked amount cannot be queued twice, lent or pledged.
        ///      Same key as `encumbered`. Written only by
        ///      `LibProtectedAccount`. Appended — append-only.
        /// @dev #3379 B3 — retired: the owner's vault record holds this figure.
        mapping(address => mapping(address => mapping(uint256 => uint256))) retiredPendingPayoutEarmark;
        /// @dev Protected account mode — every pending position-NFT transfer
        ///      row by id. Written only by `LibProtectedAccount`. Appended —
        ///      append-only.
        /// @dev #3205: retired; the queued position transfer was replaced by
        ///      the PositionNFT core's holder lock.
        mapping(uint256 => PendingPositionTransfer) retiredPendingPositionTransfers;
        /// @dev Protected account mode — per owner, the ids of the position
        ///      transfer rows still queued. Written only by
        ///      `LibProtectedAccount`. Appended — append-only.
        /// @dev #3205: retired.
        mapping(address => EnumerableSet.UintSet) retiredPendingTransferIds;
        /// @dev Protected account mode — per position token id, the one open
        ///      transfer row for it; zero means none. Written only by
        ///      `LibProtectedAccount`. Appended — append-only.
        /// @dev #3205: retired.
        mapping(uint256 => uint256) retiredPendingTransferByToken;
        /// @dev Protected account mode — per owner, the open proposal to
        ///      replace the primary wallet. Written only by
        ///      `LibProtectedAccount`. Appended — append-only.
        mapping(address => ReplacementProposal) replacementProposal;
        /// @dev Protected account mode — per owner, proposal round and signer:
        ///      whether that signer approved that round's nominee. Written
        ///      only by `LibProtectedAccount`. Appended — append-only.
        mapping(address => mapping(uint32 => mapping(address => bool))) replacementApproved;
        /// @dev RETIRED (Codex #3489 r5): one account per manager could not
        ///      hold a manager of two replaced accounts. Nothing reads or
        ///      writes it; `protectedManagedAccounts` replaces it. Kept for the
        ///      append-only layout; do not reuse.
        mapping(address => address) protectedRetiredAccountOf;
        /// @dev Protected account mode — the last id handed to a pending
        ///      payout or position-transfer row (one sequence for both).
        ///      Written only by `LibProtectedAccount`. Appended — append-only.
        uint256 protectedRowSeq;
        /// @dev #3204: retired. Pins live in `VaultBeacon` (`pinnedVersion`),
        ///      where no facet can write them. Never written.
        mapping(address => address) retiredVaultPinnedImplementation;
        /// @dev Depository vault — the one tracked ledger: per owner, asset
        ///      and token id (zero for an ERC-20), what the protocol put into
        ///      the owner's vault and has not taken out. Every kind of asset
        ///      the vault holds is bounded by it, so an asset that arrived
        ///      outside the protocol is never paid out until its owner adopts
        ///      it. Same key as `encumbered`. Written only by
        ///      `LibVaipakam.recordVaultDeposit` / `recordVaultWithdraw`;
        ///      read through `LibVaipakam.trackedHolding`. Replaces the
        ///      ERC-20-only `retiredProtocolTrackedVaultBalance`. Appended —
        ///      append-only.
        /// @dev #3379 B3 — retired: the owner's vault record holds this figure.
        mapping(address => mapping(address => mapping(uint256 => uint256))) retiredProtocolTrackedVaultHolding;
        /// @dev Depository vault — the depository ledger: per owner, asset
        ///      and token id (zero for an ERC-20), what is the owner's to take
        ///      out through `VaultDepositoryFacet.withdrawFromVault`: what the
        ///      owner deposited or adopted, what the protocol credited to the
        ///      owner's vault as a payment to the owner, and payouts to the
        ///      owner that were kept in the vault or cancelled; less what the
        ///      owner withdrew or spent from the vault. A loan, offer, claim or
        ///      reserve balance is never in it, so the depository withdraw can
        ///      reach none of them whether or not they are liened. Same key as
        ///      `encumbered`. Written only by `LibDepositoryLedger`. Appended —
        ///      append-only.
        mapping(address => mapping(address => mapping(uint256 => uint256))) depositoryHolding;
        /// @dev Depository vault — every asset contract that has ever had a
        ///      depository-ledger credit for the owner, in first-credit order,
        ///      so the app can find a deposited asset no loan or offer names.
        ///      Never shrinks: an asset stays listed after its holding returns
        ///      to zero (the holding view says what is there now). Written only
        ///      by `LibDepositoryLedger.credit`. Appended — append-only.
        mapping(address => address[]) depositoryAssets;
        /// @dev Whether `asset` is already in `depositoryAssets[owner]`.
        ///      Written only by `LibDepositoryLedger.credit`. Appended —
        ///      append-only.
        mapping(address => mapping(address => bool)) depositoryAssetListed;
        /// @dev Per vault proxy, the user it was created for (the reverse
        ///      of `userVaipakamVaults`); zero for any address that is not a
        ///      Vaipakam vault. Lets a vault accept an NFT another Vaipakam
        ///      vault delivers to it (a protocol move between two users'
        ///      vaults: a default to the lender, a payment credited to a
        ///      protected account's vault). Written only by
        ///      `VaultFactoryFacet.getOrCreateUserVault`. Appended —
        ///      append-only.
        mapping(address => address) vaultUserOf;
        /// @dev #2376 — cumulative VPFI this mirror has sent back to Base from
        ///      budget packets' released transport remainders (the untyped
        ///      return leg). Written only by
        ///      `RepatriationFacet.sendUntypedRemainderReturn`; each packet's
        ///      own share is its `disposed` figure. Mirror-only. Appended —
        ///      append-only.
        uint256 untypedRemainderReturnedCumulative;
        /// @dev #2376 — per source chain, the VPFI Base credited to the
        ///      recycle bucket from that chain's untyped-remainder returns:
        ///      what actually arrived, never a declared figure. Written only
        ///      by `RepatriationFacet.onUntypedRemainderReturnReceived`.
        ///      Base-only. Appended — append-only.
        mapping(uint32 => uint256) chainUntypedRemainderReturned;
        /// @dev #3242 — governance's floor on the value of an offer's
        ///      principal, in the active numeraire (1e18). Zero reads as
        ///      {MIN_OFFER_VALUE_NUMERAIRE_DEFAULT}; read through
        ///      {cfgMinOfferValueNumeraire}. Written only by
        ///      `NumeraireConfigFacet.setMinOfferValueNumeraire`, and reset to
        ///      zero by a numeraire rotation (the value was denominated in the
        ///      old unit). Appended — append-only.
        uint256 minOfferValueNumeraire;
        /// @dev #3242 — governance's cap on one wallet's open offers. Zero
        ///      reads as {MAX_OPEN_OFFERS_PER_WALLET_DEFAULT}; read through
        ///      {cfgMaxOpenOffersPerWallet}. Written only by
        ///      `ConfigFacet.setMaxOpenOffersPerWallet`. Appended —
        ///      append-only.
        uint256 maxOpenOffersPerWallet;
        /// @dev #3242 — per creator, how many of its offers are in the
        ///      active-offer index now, every offer type counted (a sale,
        ///      offset or refinance offer too). Written only by
        ///      `LibMetricsHooks` as an offer enters and leaves that index, so
        ///      it can never disagree with it. A Diamond refreshed in place
        ///      across #3242 starts every count at zero, so offers opened
        ///      before the refresh are not counted (the count can only read
        ///      low, never high). Appended — append-only.
        mapping(address => uint256) openOfferCount;
        /// @dev #3204 — the VaultBeacon every user vault resolves its code
        ///      through (each vault is a `BeaconProxy` pointing at it). Set
        ///      once at deploy by `VaultFactoryFacet.initializeVaultBeacon`.
        ///      A faulty facet rewriting it would only change the beacon of
        ///      vaults created afterwards; #3205's genuine-vault code-identity
        ///      check bounds that. Appended — append-only.
        address vaultBeacon;
        /// @dev #3205 (#3318) — the borrower position token's transfer count
        ///      when `loanId`'s refinance request was recorded
        ///      (`refinanceRequestOfLoan`). The request stands, and can be
        ///      taken, only while the count is unchanged: a transfer (even
        ///      away and back) ends it, the same rule as every other
        ///      position-bound flow. Kept on the request rather than as a
        ///      route, so it never contends with the position's one route.
        ///      Appended — append-only.
        mapping(uint256 => uint256) refinanceRequestTransferCount;
        /// @dev #3359 — the forced-sale floor settings ({SaleFloorConfig}).
        ///      Written only by `SaleFloorFacet.setSaleFloorConfig`. Appended
        ///      — append-only.
        SaleFloorConfig saleFloorCfg;
        /// @dev #3359 / #3437 — per asset and UTC hour (`timestamp / 1
        ///      hours`), the asset's checkpoint that hour
        ///      ({HourlyPriceCheckpoint}; a zero price = none). Written only
        ///      by `SaleFloorFacet.checkpointHourlyPrices` (first caller in
        ///      the hour wins), read by the calm test ({LibPairCalm}).
        mapping(address => mapping(uint256 => HourlyPriceCheckpoint)) hourlyPriceCheckpoint;
        /// @dev #3361 — every queued payout id, across all accounts: the same
        ///      ids as the union of `pendingPayoutIds`, kept as one set so a
        ///      keeper (ours, or the Chainlink backup) can find matured
        ///      payouts without knowing the accounts. Written only by
        ///      `LibProtectedAccount` beside each `pendingPayoutIds` write
        ///      (queue adds; cancel and release remove). A Diamond refreshed
        ///      in place across #3361 starts it empty, so rows queued before
        ///      the refresh are missing from it (it can only read short, never
        ///      list a closed row). Appended — append-only.
        EnumerableSet.UintSet openPayoutIds;
        /// @dev #3272 part 2 — the protocol registry through which the
        ///      Diamond finds its price guard (pointer
        ///      `RegistryKeys.PRICE_GUARD`). Set once at deploy by
        ///      `OracleAdminFacet.initializeProtocolRegistry`, together with
        ///      `numeraireSymbol` from the guard. No price setting lives in
        ///      this storage. Appended — append-only.
        address protocolRegistry;
        /// @dev #1787 — per wallet, the first position of the CLAIM WINDOW in
        ///      `userRewardEntryIds[user]`: the at most
        ///      `LibInteractionRewards.CLAIM_WINDOW_ENTRIES` entries the next
        ///      claim reads. A wallet with no more entries than that reads them
        ///      all and keeps 0 here. Written only by
        ///      `LibInteractionRewards.retireAndAdvanceClaimWindow`, at the end of each
        ///      claim; a value at or past the list's length reads as 0.
        ///      Appended — append-only.
        mapping(address => uint256) rewardClaimWindowStart;
        /// @dev #1787 — per wallet, the last time the set of entries its claim
        ///      window holds may have changed: the window moved, or an entry
        ///      left or joined an index longer than one window. The horizon
        ///      sweep never credits an executable interval that spans it,
        ///      because an entry outside the window is not claimable and its
        ///      expiry clock must not run. Written only by
        ///      `LibInteractionRewards`. Appended — append-only.
        mapping(address => uint64) rewardClaimWindowChangedAt;
        /// @dev #3358 — per offer, the maker's price-move guard
        ///      ({OfferPriceGuard}); absent = no guard. Written only by
        ///      `LibOfferPriceGuard`, read at every fill of the offer.
        ///      Appended — append-only.
        mapping(uint256 => OfferPriceGuard) offerPriceGuard;
        /// @dev #908 — the reward-emissions + keeper top-up headroom held for
        ///      the VPFI floors of every pending buyback order: the sum, over
        ///      pending orders, of `minVpfiOut` less what the order has
        ///      already delivered (never below zero). A commit is refused
        ///      unless the free headroom covers its floor, a fill may use
        ///      only its own floor plus free headroom, and a target may not
        ///      be lowered below what is held, so every committed order can
        ///      always settle at its floor. Written only by
        ///      `LibTreasuryBuyback`. Always the sum of
        ///      `buybackVpfiFloorHeld` over pending orders. Appended —
        ///      append-only.
        uint256 buybackVpfiFloorReserved;
        /// @dev #908 — the part of `buybackVpfiFloorReserved` each pending
        ///      buyback order holds, keyed by order hash: its `minVpfiOut`
        ///      at commit, less the floor its fills have met. An order
        ///      releases exactly what it recorded here, never a figure
        ///      recomputed from its terms, so an order committed before
        ///      this record existed (a Diamond refreshed in place with
        ///      orders pending) holds and releases nothing, and the
        ///      aggregate can never underflow. Cleared when the order
        ///      fills or expires. Written only by `LibTreasuryBuyback`.
        ///      Appended — append-only.
        mapping(bytes32 => uint256) buybackVpfiFloorHeld;
        /// @dev #3443 — the minimum age, in seconds, of an offer's or lender
        ///      intent's terms at fill. 0 = the default
        ///      (`LibTiming.DEFAULT_MIN_TERMS_AGE_SEC`); read only through
        ///      `LibTiming.minTermsAgeSec`. Written only by
        ///      `ConfigFacet.setMinTermsAgeSec`, bounded
        ///      `LibTiming.MIN_TERMS_AGE_SEC_MIN..MAX`. Appended — append-only.
        uint32 cfgMinTermsAgeSec;
        /// @dev #3414 — per token, the most one `convertTreasuryAsset` call
        ///      converts, in the token's raw units; 0 = the whole balance.
        ///      Written only by `TreasuryFacet.setTreasuryConvertMaxTranche`.
        ///      Appended — append-only.
        mapping(address => uint256) cfgTreasuryConvertMaxTranche;
        /// @dev Repayment-auction nonces already used, keyed the way 1inch
        ///      LOP v4's bit invalidator keys them: (maker, nonceOrEpoch).
        ///      The maker is the borrower's vault (#1566 S3e). Two live
        ///      orders of ONE maker sharing a nonce would share a bit-slot,
        ///      so the first fill would void both; orders of different
        ///      makers never collide. Written only by
        ///      `SwapToRepayIntentFacet.commitSwapToRepayIntent`; replaces
        ///      the retired global `intentNonceUsed`. Appended — append-only.
        mapping(address => mapping(uint40 => bool)) intentNonceUsedByMaker;
        /// @dev #3562 — per loan, the lender-position holder's fee-discount
        ///      standing when they took the position (origination or a sale's
        ///      migration; a plain transfer of the lender token records the
        ///      lower of the existing figure and the receiver's standing). The
        ///      yield-fee hold discount is the lower of this and the holder's
        ///      standing at settlement; a holder this does not name gets no
        ///      hold discount. Written only by
        ///      `VPFIDiscountAccumulatorFacet.stampLenderEntry`, read only by
        ///      its `lenderHoldDiscountBps` / `lenderHoldDiscountView`.
        ///      Appended — append-only.
        mapping(uint256 => LenderEntryDiscount) lenderEntryDiscount;
        /// @dev #3327 — per signer, the cancel floor of their signed offers:
        ///      every signed offer whose `nonce` is below it is cancelled.
        ///      Only rises. Written only by
        ///      `SignedOfferFacet.cancelSignedOffersBelow`; read by
        ///      `LibSignedOffer.fillFailure`. Appended — append-only.
        mapping(address => uint256) signedOfferNonceFloor;
        /// @dev #3538 — per loan, the forced sales in which every listed swap
        ///      route failed. A terminal forced sale (HF liquidation,
        ///      time-based default) enters the in-kind fallback only once the
        ///      record shows a failed sale at least `LibFallbackGate.MIN_SPAN`
        ///      before the current one; until then a failed sale changes
        ///      nothing but this record, so one caller-built try-list cannot
        ///      push a loan into the fallback. Written only by
        ///      `ForcedSaleFacet.sellToNeed` (and the test mutator); read
        ///      through `LibFallbackGate`. Appended — append-only.
        mapping(uint256 => FallbackGate) fallbackGate;
        /// @dev #3339 — the borrower position token a loan's refinance request
        ///      was recorded against, beside `refinanceRequestTransferCount`.
        ///      The count belongs to the token, and an obligation handover
        ///      mints a new borrower token whose count restarts at 0, so the
        ///      request stands only while BOTH the token and its count are
        ///      unchanged. Written only by `LibRefinanceRequest.write`.
        ///      Appended — append-only.
        mapping(uint256 => uint256) refinanceRequestTokenId;
        /// @dev #3811 — the common ledger's Set aside total per lending
        ///      asset: the sum of every lender's lending balance in it.
        ///      Written only by `LibEncumbrance`'s two balance writers.
        mapping(address => uint256) setAsideByAsset;
        /// @dev #3811 — per lender and lending asset, the record behind the
        ///      lender's share of Available: its slots' open room by closing
        ///      day, the smallest fill among its active slots, and the
        ///      schedule it last put into `availableByAsset`. Written only by
        ///      `LibMarketLedger`.
        mapping(address => mapping(address => LenderLedgerRecord)) lenderLedger;
        /// @dev #3811 — per Auto-lend slot (keyed by `intentKeyHash`), the
        ///      open room it last added to its lender's record and the day its
        ///      fill window closes. Written only by `LibMarketLedger.syncSlot`.
        mapping(bytes32 => SlotRoomRecord) slotRoomRecord;
        /// @dev Instant market §8 — the common ledger's Lent totals, per
        ///      lending asset and per pair. Written only by `LibMarketLedger`.
        mapping(address => LentTotals) lentByAsset;
        mapping(address => mapping(address => LentTotals)) lentByPair;
        /// @dev Per loan, what it last added to Lent and whether a slot
        ///      opened it. Written only by `LibMarketLedger`.
        mapping(uint256 => LentRecord) loanLentRecord;
        /// @dev Instant market (#3656) — each Auto-lend slot's instant-market
        ///      consents, keyed like `lenderIntent`. Appended — append-only.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => InstantSlot)))) instantSlot;
        /// @dev Instant market (#3656) — the master switch and fill bound.
        InstantMarketConfig instantCfg;
        /// @dev Borrowing A (BorrowingDesign §4) — the last borrowing id
        ///      issued (ids start at 1). Replaced the instant-borrow group
        ///      label's counter in place (prelive, fresh deploy).
        uint256 lastBorrowingId;
        /// @dev Per loan, the borrowing it was last added to (0 = none). The
        ///      loan counts in that borrowing only while `LibBorrowing.counts`
        ///      says so (its borrower token has not moved since the add, it
        ///      is open). A record only: each loan keeps its own collateral,
        ///      health factor and liquidation. Written only by `LibBorrowing`.
        mapping(uint256 => uint256) borrowingOf;
        /// @dev #3328 — per parent offer id, its collection-offer record
        ///      (`set.kind == None` for every other offer). Written only by
        ///      `CollectionOfferFacet`; it stays after the offer closes, as
        ///      the record of its loans. Appended — append-only.
        mapping(uint256 => CollectionOffer) collectionOffer;
        /// @dev #3328 — collection-offer limits. Appended — append-only.
        CollectionOfferConfig collectionCfg;
        /// @dev Codex #3489 r5 — per manager, every replaced account it now
        ///      manages (a manager may hold several). Written only by
        ///      `ProtectedAccountFacet` when it applies a replacement; replaces
        ///      the retired one-account `protectedRetiredAccountOf`.
        ///      Appended — append-only.
        mapping(address => EnumerableSet.AddressSet) protectedManagedAccounts;
        /// @dev #3344 — per protected account, its Ready settings (idle
        ///      period, ready-until). Written only by `LibReadyBalance`.
        ///      Appended — append-only.
        mapping(address => ReadyAccount) readyAccount;
        /// @dev #3344 — per protected account and ERC-20, its Ready amount and
        ///      any pending top-up. Written only by `LibReadyBalance`.
        ///      Appended — append-only.
        mapping(address => mapping(address => ReadyAsset)) readyAsset;
        /// @dev #3649 / #4226 — the opening fee's settings (first-period
        ///      rate, first-period days, yearly rate). Written only by
        ///      `FeeLevelsFacet.setLoanInitiationFee`; read only through
        ///      `LibInitiationFee`.
        LifTermConfig lifTermCfg;
        /// @dev #3669 — per loan, the lender side's settlement leg a token
        ///      refused to deliver, left in the payer's own vault under a lien
        ///      for the lender side. Written only by `SettlementLegFacet`
        ///      (park and release); zero `amount` and zero `payer` mean
        ///      nothing is parked. Appended — append-only.
        mapping(uint256 => ParkedLeg) parkedLenderLeg;
        /// @dev #3669 — per owner and asset, the treasury shares a token
        ///      refused to deliver, left in the owner's own vault under a lien
        ///      for the treasury. Written only by `SettlementLegFacet`;
        ///      released, permissionlessly, to the treasury the vault code
        ///      names. Appended — append-only.
        mapping(address => mapping(address => uint256)) parkedTreasury;
        /// @dev #3685 — per ERC-20 collateral asset, the amount pledged under
        ///      live collateral liens (open loans and fallback custody).
        ///      Written only by `LibEncumbrance` alongside every collateral
        ///      lien change; read by `CollateralConcentrationFacet`.
        ///      Appended — append-only.
        mapping(address => uint256) collateralPledged;
        /// @dev #3685 — the platform's concentration thresholds. Zero fields
        ///      read as their defaults; written only by
        ///      `CollateralConcentrationFacet.setConcentrationConfig`.
        ///      Appended — append-only.
        ConcentrationConfig concentrationCfg;
        /// @dev #3685 — per collateral asset, tighter thresholds than the
        ///      platform's (zero fields = the platform value). Written only by
        ///      `CollateralConcentrationFacet.setAssetConcentrationConfig`.
        ///      Appended — append-only.
        mapping(address => ConcentrationConfig) concentrationAssetCfg;
        /// @dev #3685 — per loan, its collateral's concentration level when
        ///      it opened (`LibVaipakam.CONCENTRATION_*`). Written once, by
        ///      `LoanFacet` at origination; a loan opened at Caution or above
        ///      is not eligible for the shortfall reserve. Appended —
        ///      append-only.
        mapping(uint256 => uint8) loanConcentrationAtInit;
        /// @dev #3681 — per loan and depositor, the collateral reserve: the
        ///      loan's collateral asset the depositor placed in their own
        ///      vault for the "keep my loan healthy" instruction. Not
        ///      collateral until that instruction moves it into the lien, so
        ///      no liquidation, default or health factor reads it. Encumbered
        ///      like the payment reserve; written only by `LibEncumbrance`.
        ///      Appended — append-only.
        ///      Borrowing A: keyed by BORROWING id and depositor (was per
        ///      loan).
        mapping(uint256 => mapping(address => uint256)) borrowingCollateralReserve;
        /// @dev #3681 — per loan, the borrower-position holder's standing
        ///      instructions. Written only by `StandingInstructionFacet`.
        ///      Appended — append-only.
        ///      Borrowing A: the settings moved to the borrowing record; what
        ///      stays per loan is its own run state (the last top-up and the
        ///      last reduction).
        mapping(uint256 => LoanRunState) loanRunState;
        /// @dev #3681 — the platform's bounds for the instructions. Zero
        ///      fields read as their defaults; written only by
        ///      `StandingInstructionFacet.setStandingInstructionConfig`.
        ///      Appended — append-only.
        StandingInstructionConfig standingInstructionCfg;
        /// @dev #3734 — the MINIMUM Terms version in force: a wallet is
        ///      current when it accepted a version that came into force,
        ///      numbered from this one to the latest. A small change leaves it
        ///      where it is; a material change raises it, after a notice.
        ///      Appended — append-only.
        uint32 minTosVersion;
        /// @dev #3734 — the one pending announcement (its time is zero when
        ///      none is pending): the version it concerns and that version's
        ///      fingerprint, the time it comes into force, the minimum it sets
        ///      then, and whether it introduces a NEW version (false when it
        ///      only raises the minimum to the version already latest). Read
        ///      through `LibTerms`, which counts it from its time without any
        ///      call; written only by `LegalFacet`. Appended — append-only.
        uint32 announcedTosVersion;
        bytes32 announcedTosHash;
        uint64 announcedTosEffectiveAt;
        uint32 announcedTosMinVersion;
        bool announcedTosIsNew;
        /// @dev #3734 — the highest Terms version number ever used. A
        ///      withdrawn new version's number is spent: the next must exceed
        ///      it. Appended — append-only.
        uint32 highestTosVersionAnnounced;
        /// @dev #3734 — per wallet and Terms version, that wallet's
        ///      acceptance of that version (zero when it never accepted it).
        ///      Kept per version so accepting an announced version never
        ///      overwrites the acceptance of the one in force. Written only by
        ///      `LegalFacet`. Appended — append-only.
        mapping(address => mapping(uint32 => TosAcceptance)) tosAcceptedVersion;
        /// @dev #3734 — per Terms version, the time it came into force (zero
        ///      for a version that never did: pending, or withdrawn). Only a
        ///      version with this mark can make a wallet current, so a spent
        ///      number inside the minimum-to-latest range never counts.
        ///      Written only by `LegalFacet`. Appended — append-only.
        mapping(uint32 => uint64) tosVersionInForceAt;
        /// @dev #3714, #3811 — the common ledger's Available total per
        ///      lending asset: over lenders, the lesser of the lending balance
        ///      and the open room of the lender's slots, with per-day buckets
        ///      that take room out once a slot's fill window has closed.
        ///      Written only by `LibMarketLedger`.
        mapping(address => DayCounter) availableByAsset;
        /// @dev #3811 — per owner and lending asset, the owner's ACTIVE
        ///      Auto-lend slots on that asset across every pair (their
        ///      `intentKeyHash`), bounded by `cfgMaxSlotsPerAsset`. Written
        ///      only by `LibLendingBalance.syncSlot`.
        mapping(address => mapping(address => bytes32[])) assetSlotKeys;
        /// @dev #3649 stage 3 — the treasury floors of the two fees that feed
        ///      the reserve (`ShortfallReserveDesign.md` section 8). Zero in a
        ///      field ⇒ its default. Written only by
        ///      `FeeLevelsFacet.setTreasuryFeeFloors`; read only through
        ///      `LibFeeFloor`. Appended — append-only.
        FeeFloorConfig feeFloorCfg;
        /// @dev #3649 stage 3 — per asset, the reserve's part of the fees
        ///      collected that the treasury holds because no reserve is named
        ///      yet. Only rises. Written only by `TreasuryFeeFacet`'s split.
        ///      Appended — append-only.
        mapping(address => uint256) reservePartHeldByTreasury;
        /// @dev #3682 — the integrator registry, keyed by id. Written only by
        ///      `IntegratorFacet`. Appended — append-only.
        mapping(address => IntegratorEntry) integrators;
        /// @dev #3682 — every id ever registered and not removed, for the
        ///      public list. Written only by `IntegratorFacet`.
        address[] integratorIds;
        /// @dev #3682 — the display name's lower-case hash ⇒ the id carrying
        ///      it, so no two entries carry one name. `IntegratorFacet` only.
        mapping(bytes32 => address) integratorByName;
        /// @dev #3682 — each integrator address (its id, payout account and
        ///      declared contracts) ⇒ the id it belongs to. Read by the share
        ///      (a borrower that is one earns nothing) and by the referral
        ///      binding (none may be an inviter). `IntegratorFacet` only.
        mapping(address => address) integratorOfAddress;
        /// @dev #3682 / #3722 — the shared fee-share settings.
        FeeShareConfig feeShareCfg;
        /// @dev #3682 — the integrator credited on loan id and the loan's
        ///      opening time, for its public record. Written once at
        ///      acceptance.
        mapping(uint256 => LoanIntegratorRecord) loanIntegrator;
        /// @dev #3682 — the integrator the BORROWER named on a direct accept
        ///      of a lender's offer, from its signed accept terms. Written on
        ///      every direct accept entry and read only while
        ///      `acceptAckActive`, like the other accept-ack fields.
        address acceptAckIntegrator;
        /// @dev #3851: retired. The integrator the acceptance charge settled
        ///      for now reaches the loan's creation as an argument
        ///      (`LibCarried.Charge`). The slot keeps its place and is no
        ///      longer written or read.
        address retiredAcceptIntegratorPending;
        /// @dev #3851: retired. The loan id the charge named now reaches the
        ///      loan's creation as an argument (`LibCarried.Charge`). The slot
        ///      keeps its place and is no longer written or read.
        uint256 retiredAcceptChargeLoanId;
        /// @dev The calm-price check on a lender intent slot's fills, keyed
        ///      like `lenderIntent`: true = the slot's owner switched it OFF.
        ///      Default (false) = on. Written only by
        ///      `OfferPriceGuardFacet.setIntentCalmCheck` and cleared when the
        ///      intent is cancelled, so a new intent in the slot starts with
        ///      the check on.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => bool)))) intentCalmCheckOff;
        /// @dev #3722 — the referral settings. Written only by
        ///      `ReferralFacet`'s admin setters.
        ReferralConfig referralCfg;
        /// @dev #3722 — each wallet's referral. One writer, the wallet's own
        ///      binding (`ReferralFacet.bindInviter`); the fee host and the
        ///      outflow policy only read it.
        mapping(address => ReferralRecord) referralOf;
        /// @dev #3722 — whether a wallet has been a loan's borrower: set when
        ///      a loan opens with it as borrower and when it takes over an
        ///      obligation. Read by the binding, which only a wallet that has
        ///      never borrowed may make.
        mapping(address => bool) hasBorrowed;
        /// @dev #3722 — the public counters per lending asset. Written only
        ///      by the acceptance charge.
        mapping(address => ReferralTotals) referralTotals;
        /// @dev #3669 with #3649 stage 3 — per owner and asset, the treasury's
        ///      part of `parkedTreasury`: each parked share's floor, fixed
        ///      from its own kind when it was parked, so its release splits
        ///      between the treasury and the reserve as it would have at
        ///      settlement. Never above `parkedTreasury`. Written only by
        ///      `SettlementLegFacet`. Appended — append-only.
        mapping(address => mapping(address => uint256)) parkedTreasuryFloor;
        /// @dev #3734 — per aggregator adapter, its principal: the outside
        ///      party whose own capital it lends and whose Terms standing is
        ///      the adapter's. Written once, by the factory, beside
        ///      `isAggregatorAdapter` (the adapter's principal is fixed at its
        ///      initialize, so the two cannot drift). Appended — append-only.
        mapping(address => address) adapterPrincipal;
        // #3635 A / #3713 — transients of a signed direct accept, read only
        // while `acceptAckActive` (so never cleared): the acceptor's signed
        // rate, which on a rate-linked offer is the limit the effective
        // endpoint must not pass, and the band acknowledgement.
        uint256 acceptAckRateLimitBps;
        bool acceptAckRateFarAck;
        // #3635 A / #3713 — set by `InstantFillFacet.fillInstant` around one
        // fill and cleared after it: the fill is a taker step, so its actual
        // rate is band-checked with the request's acknowledgement.
        bool instantTakerActive;
        bool instantRateFarAck; // Appended — append-only.
        /// @dev #1856 — when `user`'s latest tier push was committed
        ///      (`ProtocolBroadcastFacet._commit`), beside the committed
        ///      tuple in `lastEffectiveTier` and its siblings. An unchanged,
        ///      non-zero tuple is committed again once this is
        ///      `TIER_PUSH_RENEWAL_AGE_SEC` old, so a steady holding can renew
        ///      a mirror cache before the mirror's maximum age retires it.
        ///      Written only there. Base-only. Appended — append-only.
        mapping(address => uint40) lastTierCommitSec;
        /// @dev #3864 — when this network began closing (0 = open). While it
        ///      is non-zero no step may commit a wallet's money or standing
        ///      consent to a new position here; every position already open
        ///      runs to its own end. Written only by `LegalFacet`'s switch
        ///      (`setNetworkClosing`), read by the opening rule's host
        ///      (`LegalFacet.requireMayOpen`, through `LibTerms`). Appended —
        ///      append-only.
        uint64 networkClosingSince;
        /// @dev #3865 — the wait, in days, after which anyone may finish a
        ///      loan left in the fallback state in kind. 0 = never set, read
        ///      as `LibFallbackEnd.DEFAULT_WAIT_DAYS` (30). Written only by
        ///      `FallbackCustodyFacet.setFallbackEndWaitDays` (ADMIN_ROLE,
        ///      behind the governance timelock), bounded 14 to 90.
        uint16 fallbackEndWaitDays;
        /// @dev #3865 — per loan, when it last entered the fallback state and
        ///      the wait in force at that moment. Overwritten at every entry
        ///      (`FallbackCustodyFacet.enterFallback`, through
        ///      `LibFallbackEnd.record`) and never moved otherwise: a part
        ///      internal match and a top-up that does not cure leave it as it
        ///      is. A cure leaves a stale record behind, which no reader
        ///      treats as current: `LibFallbackEnd.endAt` reads it only while
        ///      the loan is FallbackPending under a live snapshot, which only
        ///      a new entry (that overwrites it) can bring back. Appended —
        ///      append-only.
        mapping(uint256 => FallbackEndRecord) fallbackEnd;
        /// @dev Borrowing A (BorrowingDesign §4, §6) — each borrowing: its
        ///      owner, pair, settings (the standing instructions, the exit
        ///      before liquidation with a change waiting out a protected
        ///      delay, the borrower's renewal limits) and its stored list of
        ///      loans. Written only by `LibBorrowing` and the facets that set
        ///      the settings. Replaced #3752's per-loan exit record, in its slot.
        mapping(uint256 => Borrowing) borrowings;
        /// @dev #3752 — the governed bounds for that instruction. Written
        ///      only by `ExitInstructionSettingsFacet.setExitInstructionConfig`.
        ExitInstructionConfig exitInstructionCfg;
        /// @dev #3811 — a slot's 1-based place in its owner's
        ///      `assetSlotKeys` list (0 = not listed). Appended — append-only.
        mapping(bytes32 => uint256) assetSlotPos;
        /// @dev #3811 — resolves a `balanceKeyHash` in `fundedBalanceKeys`
        ///      back to its owner and lending asset.
        mapping(bytes32 => BalanceKey) balanceKeyTuple;
        /// @dev #3811 — per owner, the lending assets carrying a lending
        ///      balance or an active slot (the owner's paged list).
        mapping(address => EnumerableSet.AddressSet) ownerLendingAssets;
        /// @dev #3811 — governed bounds on one owner's active slots on one
        ///      lending asset: how many (8 to 32) and on how many distinct
        ///      closing days (2 to 4). Zero ⇒ the default (16, 4).
        uint8 cfgMaxSlotsPerAsset;
        uint8 cfgMaxClosingDays;
        /// @dev Borrowing A — the governed bounds for borrowings (the list
        ///      cap). Zero reads as the default.
        BorrowingConfig borrowingCfg;
        /// @dev Borrowing A — per borrowing owner, the loans with a gather
        ///      queued into one of the owner's borrowings (a protected
        ///      delay). A vault lock cancels every one; bounded by
        ///      `LibBorrowing.MAX_PENDING_PER_OWNER`.
        mapping(address => EnumerableSet.UintSet) pendingGathersOf;
        /// @dev Borrowing A — per borrowing owner, the borrowings with a
        ///      settings change waiting out a protected delay: an exit
        ///      instruction change, a raise of the renewal limits, or both.
        ///      A vault lock cancels every one; bounded by
        ///      `LibBorrowing.MAX_PENDING_PER_OWNER`.
        mapping(address => EnumerableSet.UintSet) pendingExitChangesOf;
        /// @dev #3744 — an open offer's escrow that a step someone else
        ///      triggered could not pay to the holder of the offer's position
        ///      token, kept in the creator's vault under a reservation, per
        ///      position token, asset and asset token id. Written only by
        ///      `LibEncumbrance.holdForOfferToken` / `releaseOfferTokenHold`;
        ///      the token's holder collects it
        ///      (`OfferCancelFacet.collectOfferRefund`). Appended — append-only.
        mapping(uint256 => mapping(address => mapping(uint256 => uint256))) offerTokenHeld;
        /// @dev #3744 — the creator whose vault holds an offer token's held
        ///      escrow ({offerTokenHeld}). Set once, at the first hold; an
        ///      offer token belongs to one offer, so it never changes.
        ///      Appended — append-only.
        mapping(uint256 => address) offerTokenHeldFrom;
        /// @dev #3744 — the wallet that gave an offer's Full-tariff consent
        ///      (`Offer.creatorFull`), recorded with it by
        ///      `ProfileFacet.setOfferCreatorFullTariff` and by a signed
        ///      offer's materialization. The consent counts at a fill only
        ///      while this wallet holds the offer's position token
        ///      (`LibFeeEntitlement.offerFullConsented`); a transfer lapses it.
        ///      Appended — append-only.
        mapping(uint256 => address) offerFullTariffBy;
        /// @dev #3744 — the offer token's transfer count when
        ///      `offerFullTariffBy` gave the consent. The consent counts only
        ///      while the count is unchanged, so a round trip (away and back)
        ///      lapses it too. Appended — append-only.
        mapping(uint256 => uint256) offerFullTariffMoves;
        /// @dev #3844 — per borrower offer, the loan whose obligation it was
        ///      posted to take over (0 = an ordinary request). Written once, by
        ///      `OfferCreateFacet.createTakeoverOffer`, inside the creation
        ///      transaction. An obligation handover consumes only an offer
        ///      that names the loan it hands over, and an offer that names a
        ///      loan is refused by every route that would open a new loan from
        ///      it (accept, match and their previews). Appended — append-only.
        mapping(uint256 => uint256) takeoverOfferLoan;
        /// @dev #3760 — the advance against each loan's lender position, by
        ///      loan. Opened by `LenderAdvanceFacet`, then written only by
        ///      `LenderSideFacet`. Appended — append-only.
        mapping(uint256 => Advance) advances;
        /// @dev #3760 — each Auto-lend slot's consent to advance on loans,
        ///      keyed like `lenderIntent`. Written only by
        ///      `LenderAdvanceFacet.setAdvanceSlot` and cleared by
        ///      `LenderIntentFacet.setLenderIntent` / `cancelLenderIntent`.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => AdvanceSlot)))) advanceSlot;
        /// @dev #3760 — the advance feature's own switch (off at deploy).
        ///      Off refuses new advances; an open one still runs to its end.
        bool advancesEnabled;
        /// @dev #3760 — per loan, the advance's cash set aside in vaults other
        ///      than its custody, by vault ({AdvanceHold}). Written only by
        ///      `LenderSideFacet`. Appended — append-only.
        mapping(uint256 => AdvanceHold[]) advanceHolds;
        /// @dev #3667 Part B — each Auto-lend slot's consent to buy existing
        ///      loans at a price ({BuyingSlot}), keyed like `lenderIntent`.
        ///      Written only by `LenderCashOutFacet.setBuyingSlot` and
        ///      cleared by `LenderIntentFacet.setLenderIntent` /
        ///      `cancelLenderIntent`.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => BuyingSlot)))) buyingSlot;
        /// @dev #3790 K2 — per loan, its lender position holder's sale
        ///      instruction ({SaleInstruction}). Written only by
        ///      `LenderCashOutFacet.setSaleInstruction` /
        ///      `clearSaleInstruction`; deleted by any slot sale or takeover
        ///      of the loan (`InstantTakeoverFacet`).
        mapping(uint256 => SaleInstruction) saleInstruction;
        /// @dev #3748 — flash lending's governed settings. Appended.
        FlashLendingConfig flashCfg;
        /// @dev #3748 — per lending asset, governance's off switch for flash
        ///      lending. It can only remove an asset that is otherwise
        ///      eligible; it never makes one eligible. Appended.
        mapping(address => bool) flashAssetOff;
        /// @dev #3748 — each lender's flash consent per lending asset
        ///      (`FlashConsent`). Appended.
        mapping(address => mapping(address => FlashConsent)) flashConsent;
        /// @dev #3206 — per account, the withdrawal limit's 24-hour meter and
        ///      pending reservation ({OutflowMeter}). Written only by
        ///      `LibOutflowLimiter`. Appended — append-only.
        mapping(address => OutflowMeter) outflowMeter;
        /// @dev #3206 — per account, per asset, the room one vault has
        ///      ({OutflowBucket}). Written only by `LibOutflowLimiter`.
        mapping(address => mapping(address => OutflowBucket)) outflowVaultRoom;
        /// @dev #3206 — per asset, the room all vaults together have.
        ///      Written only by `LibOutflowLimiter`.
        mapping(address => OutflowBucket) outflowPlatformRoom;
        /// @dev #3206 — per account, the vault's NFT count (one per token id
        ///      sent to a wallet). Written only by `LibOutflowLimiter`.
        mapping(address => OutflowBucket) outflowNftRoom;
        /// @dev #4325 — keeper addresses governance has stopped for every
        ///      account (VLT-420). A stopped address passes no delegated
        ///      keeper check, no `KEEPER_ROLE` gate and no adapter keeper
        ///      gate. Written only by `AdminFacet.stopKeeper` (the pause
        ///      Safe or the admin, at once) and `AdminFacet.unstopKeeper`
        ///      (the admin, so the Timelock's wait after handover).
        ///      Appended — append-only.
        mapping(address => bool) keeperStopped;
        /// @dev #4191 — each Auto-lend slot's consent to the loans its owner
        ///      holds the lender position of being swapped onto the slot's
        ///      collateral asset ({SwapInSlot}), keyed like `lenderIntent`.
        ///      Written only by `CollateralSwapFacet.setSwapInSlot` and
        ///      cleared by `LenderIntentFacet.setLenderIntent` /
        ///      `cancelLenderIntent`. Appended — append-only.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => SwapInSlot)))) swapInSlot;
        /// @dev #4163 step 1 — per owner and lending asset, the time the
        ///      owner's lending balance ({lendingBalance}) has been waiting
        ///      to lend, in unix seconds (0 = never funded). Written only by
        ///      `LibEncumbrance.lienLendingBalance`: money that arrives moves
        ///      it forward in proportion to the share it adds (the weighted
        ///      average of the waiting money's times, rounded up so a wait
        ///      is never overstated); a draw or a withdrawal leaves it as it
        ///      is, so a part fill keeps the remaining money's place.
        ///      Appended — append-only.
        mapping(address => mapping(address => uint64)) lendingWaitingSince;
        /// @dev #4365 — the first id of this network's position token range
        ///      (chain id * 10^10), or 0 where never set (test Diamonds).
        ///      Written once, before the first id, by
        ///      `LibPositionTokenId.setBase`; `nextTokenId` is the highest id
        ///      taken, so ids run from this base + 1. Appended.
        uint256 positionTokenIdBase;
        /// @dev #3396 — per loan and payer, an open-loan lender payment a
        ///      token refused to deliver (a partial repayment, a periodic
        ///      payment, a rental day, a handover's payoff, a partial sale's
        ///      lender share), left in the payer's own vault under a lien for
        ///      the lender side and released into the held store by its own
        ///      call. A later payment by the same payer in the same asset adds
        ///      to the record. Written only by `SettlementLegFacet`, and ended
        ///      by `LenderSideFacet.bookHeldRelease` as it books it. Appended
        ///      — append-only.
        mapping(uint256 => mapping(address => ParkedLeg)) parkedHeldLeg;
        /// @dev #3396 — per loan, how many {parkedHeldLeg} records are open.
        ///      The lender side's terminal claim waits until it is zero.
        mapping(uint256 => uint256) parkedHeldCount;
        /// @dev Per loan, the earlier advances' figures ({AdvancePast}),
        ///      added by `LenderAdvanceFacet` when a new advance replaces a
        ///      closed one in `advances`. Appended — append-only.
        mapping(uint256 => AdvancePast) advancePast;
        /// @dev #4211 — the every-account withdrawal delay, in seconds, that
        ///      governance set (0 = never set: the default, 24 hours). Read
        ///      only through `LibWithdrawalDelay`, written only by
        ///      `VaultOutflowFacet.setWithdrawalDelay` within 12 to 72 hours.
        ///      Appended.
        uint32 withdrawalDelaySec;
        /// @dev #3934 (K3) — per slot, keyed like `lenderIntent`, the owner's
        ///      "lend again what comes back" setting: 0 = unset, which follows
        ///      the default (on for a slot with no end date), 1 = on, 2 = off.
        ///      Written only by `LendingBalanceFacet.setRelendReturns` and cleared
        ///      by `cancelLenderIntent`; read only through
        ///      {LibIntentTerms.relendOn}. Appended — append-only.
        mapping(address => mapping(address => mapping(address => mapping(uint8 => uint8)))) relendReturns;
        /// @dev #4350 — the most priority fee per gas, in wei, a keeper
        ///      reward is sized at above the block's base fee: the reward
        ///      uses min(tx.gasprice, block.basefee + this), so the caller's
        ///      own bid cannot set its size. 0 = the default
        ///      ({LibKeeperReward.DEFAULT_MAX_TIP_WEI}). Per chain; on a chain
        ///      whose base fee is zero it carries the whole price. Written
        ///      only by `TreasuryFacet.setKeeperRewardMaxTipWei`. Appended —
        ///      append-only.
        uint256 cfgKeeperRewardMaxTipWei;
        /// @dev #4350 — the most VPFI one keeper reward pays, in 18-decimal
        ///      units; a larger reward is clipped and the event says so.
        ///      0 = the default ({LibKeeperReward.DEFAULT_MAX_PER_CALL_VPFI}).
        ///      Written only by `TreasuryFacet.setKeeperRewardMaxPerCallVpfi`.
        ///      Appended — append-only.
        uint256 cfgKeeperRewardMaxPerCallVpfi;
        /// @dev #3616 — monotone count of loans that ended badly: the edge
        ///      into Defaulted (a time-based default or a liquidation) or
        ///      into InternalMatched (a match liquidation), each reachable
        ///      only from the active set, so a loan counts at most once. A
        ///      repaid loan, and the claim that moves a loan to Settled, never
        ///      count. Written only by `LibMetricsHooks.onLoanStatusChanged`;
        ///      `MetricsFacet.getProtocolStats.defaultRateBps` reads it.
        ///      Appended.
        uint256 loansEndedBadlyCount;
        /// @dev #4083 — each asset's confidence tier ({ConfidenceTier}).
        ///      Written only by `ConfidenceTierFacet`. Appended — append-only.
        mapping(address => ConfidenceTier) confidenceTier;
        /// @dev #4083 — each asset's hourly verdicts, 32 hours to a word
        ///      (key `hour >> 5`, byte `hour & 31`): bit 7 = the hour has a
        ///      verdict, bit 6 = it counts toward a step up and the proving
        ///      time, bits 0-1 = the lowest reading in it. Written only by
        ///      `ConfidenceTierFacet.recordReading`.
        mapping(address => mapping(uint256 => uint256)) confidenceHours;
        /// @dev #4083 — the confidence tier's settings.
        ConfidenceTierConfig confidenceCfg;
        /// @dev #4164 — the exposure limit [PRM-066], hundredths of a
        ///      multiple; zero reads as {EXPOSURE_LIMIT_X100_DEFAULT}.
        ///      Written only by `CollateralConcentrationFacet.setExposureLimit`.
        uint16 exposureLimitX100;
        /// @dev #4399 — each asset's pledged-total state: short, and the
        ///      running count of its live liens. Written only through
        ///      {LibPledgeRecord}.
        mapping(address => PledgeRecord) pledgeRecord;
        /// @dev #4132 — the rate auction's settings. Written only by
        ///      `RateAuctionFacet`'s ADMIN setters. Appended — append-only.
        RateAuctionConfig rateAuctionCfg;
        /// @dev #4132 — the last auction id issued (ids start at 1).
        uint256 lastRateAuctionId;
        /// @dev #4132 — each rate auction, by id.
        mapping(uint256 => RateAuction) rateAuctions;
        /// @dev #4132 — per auction, the total of the bids standing on each
        ///      ladder step (step 0 = the top). The close reads these and
        ///      never the bids.
        mapping(uint256 => mapping(uint256 => uint256)) rateAuctionStepTotal;
        /// @dev #4132 — the last bid id issued (ids start at 1, shared by
        ///      every auction).
        uint256 lastAuctionBidId;
        /// @dev #4132 — each bid, by id.
        mapping(uint256 => AuctionBid) auctionBids;
        /// @dev #4132 — per auction, its bid ids in the order placed.
        mapping(uint256 => uint256[]) rateAuctionBidIds;
        /// @dev #4132 — per auction and wallet, how many bids that wallet has
        ///      placed (at most 8, AUC-034).
        mapping(uint256 => mapping(address => uint8)) rateAuctionBidsOf;
        /// @dev #4132 — per auction, wallet and step, the wallet's bid on that
        ///      step (0 = none): a wallet's bids stand on different steps.
        mapping(uint256 => mapping(address => mapping(uint16 => uint256))) rateAuctionBidAt;
        /// @dev #4132 — per wallet, the auctions it has open (opened and not
        ///      yet cancelled, closed or ended).
        mapping(address => uint8) openRateAuctionsOf;
        /// @dev #4132 — per owner and asset, what rests under auction
        ///      collateral liens and bid liens in the owner's vault: the sum of
        ///      `RateAuction.collateralHeld` and `AuctionBid.held` over the
        ///      owner's records. Written only by `LibEncumbrance`'s auction
        ///      hold pair, beside the vault's liened figure.
        mapping(address => mapping(address => uint256)) auctionHeld;
        /// @dev #4132 — per auction and step, the step's bids in the order
        ///      they joined it (AUC-053a): a list threaded through
        ///      `AuctionBid.prevInStep` / `nextInStep`. A new bid joins the
        ///      back; an improved bid leaves its place and joins the back of
        ///      the step it is then on. The close walks the clearing step's
        ///      list from the front (AUC-053).
        mapping(uint256 => mapping(uint16 => RateAuctionStepQueue)) rateAuctionStepQueue;
        /// @dev #3334 — per loan, the price terms of a live grace-period sale
        ///      order ({GraceSaleOrder}); written by `LibGraceSale` and deleted
        ///      with the loan's intent commit at every teardown and the fill.
        mapping(uint256 => GraceSaleOrder) graceSaleOrders;
        /// @dev #3334 — the grace-period sale switch, beside the intents
        ///      switch (`cfgIntentSwapToRepayEnabled`). Off by default; gates
        ///      posting only, never a teardown or a fill already posted.
        bool cfgGraceSaleEnabled;
        /// @dev #4736 — per loan and side (true = borrower), the holder's
        ///      allowance that anyone run that side's collection once the loan
        ///      is repaid ({ClaimRunConsent}); written only by `ClaimFacet`.
        mapping(uint256 => mapping(bool => ClaimRunConsent)) claimRunConsent;
        /// @dev #4736 — the switch for collections run by others. Off by
        ///      default; gates granting and running, never a withdrawal.
        bool cfgClaimRunEnabled;
        /// @dev #4537 — each basket loan's legs, in the order they were
        ///      opened. Written only through `LibLoanCollateral`.
        mapping(uint256 => BasketLeg[]) loanBasketLegs;
        /// @dev #4537 — each basket offer's legs (a borrower's) or accepted
        ///      assets (a lender's). Written only through `LibLoanCollateral`.
        mapping(uint256 => BasketLeg[]) offerBasketLegs;
        /// @dev #4537 — the basket switch. Off stops only new basket offers,
        ///      slots and loans. Written only by `AdminFacet.setBasketsEnabled`.
        bool basketsEnabled;
        /// @dev #4537 — the basket closing line, basis points of a health
        ///      factor of 1; zero reads as {BASKET_CLOSING_LINE_BPS_DEFAULT}.
        ///      Written only by `BasketLiquidationFacet.setBasketClosingLine`.
        uint16 basketClosingLineBps;
        /// @dev #4537 A2 — the weakest-leg share, basis points; zero reads
        ///      as {BASKET_WEAKEST_LEG_SHARE_BPS_DEFAULT}. Written only by
        ///      `BasketFacet.setBasketWeakestLegShare`.
        uint16 basketWeakestLegShareBps;
        /// @dev #4537 A2 — each basket loan's leg stamps, in leg order.
        ///      Written only by `BasketFacet.stampBasketLegs`.
        mapping(uint256 => BasketLegStamp[]) loanBasketLegStamps;
        /// @dev #4537 — each basket Auto-lend slot's terms, keyed
        ///      (owner, lendingAsset, slot). A basket slot's key is
        ///      (owner, lendingAsset, address(0), slot): every walk over the
        ///      slot lists resolves a key through {intentAt}, which reads here
        ///      for that key. `maxInitLtvBps` is always zero: the legs' own
        ///      caps replace it. Written only by `BasketSlotFacet`.
        mapping(address => mapping(address => mapping(uint8 => LenderIntent))) basketIntent;
        /// @dev #4537 — each basket slot's accepted assets, each with the
        ///      lender's own cap (`lenderCapBps`, 1 to 10,000), amount and
        ///      opening cap zero. Written only by `BasketSlotFacet`.
        mapping(address => mapping(address => mapping(uint8 => BasketLeg[]))) basketIntentLegs;
        /// @dev #4537 part B — each borrower basket offer's lien on its legs
        ///      in the creator's vault, leg by leg in the offer's leg order.
        ///      Written only by `LibEncumbrance`.
        mapping(uint256 => BasketLien) offerBasketLien;
        /// @dev #4537 part B — each basket loan's collateral lien, leg by leg
        ///      in the loan's leg order. Written only by `LibEncumbrance`.
        mapping(uint256 => BasketLien) loanBasketLien;
        /// @dev #4537 C4 (Codex #4824 r2) — a borrower rest the in-kind
        ///      close-out could not release because the borrower position's
        ///      holder was flagged: loan, then leg index, to the amount held
        ///      for it. It stays in the leg record and under the lien until the
        ///      borrower claim (`ClaimFacet.claimAsBorrower`) releases it.
        ///      Written only by `BasketInKindFacet`.
        mapping(uint256 => mapping(uint256 => uint256)) basketRestHeld;
        /// @dev #4534 steps 1-2 — the shared top-up switch (VLT-159). Off by
        ///      default; gates turning a borrowing's shared top-up on and
        ///      every move, never turning one off.
        bool cfgSharedTopUpEnabled;
        /// @dev #4829 (VLT-179, PRM-133) — the lowest liquidity tier an asset
        ///      may have to be named in a basket, 1 (thinnest) to 3 (deepest);
        ///      zero reads as {BASKET_LOWEST_TIER_DEFAULT}. Written only by
        ///      `BasketFacet.setBasketLowestTier`.
        uint8 basketLowestTier;
    }

    /// @notice #4132 — the ends of one auction step's list of bids, in
    ///         joining order (0 = empty).
    struct RateAuctionStepQueue {
        uint64 head;
        uint64 tail;
        /// @dev How many bids stand on the step, so the close counts the
        ///      loans it fills without walking the steps below it.
        uint32 count;
    }

    /// @notice #3865 — when a loan entered the fallback state and the wait,
    ///         in seconds, recorded for it then. The date itself is never
    ///         stored: `LibLoanClock.fallbackEnd` derives it, adding the
    ///         paused time since entry like every other loan deadline.
    struct FallbackEndRecord {
        uint64 enteredAt;
        uint32 waitSeconds;
    }

    /// @notice #4132 — the rate auction's governed settings
    ///         (`RateAuctionDesign.md` section 4). A zero field reads as its
    ///         default (`LibRateAuction`); the opening cushion may be set to
    ///         zero, so it carries its own `cushionSet` flag.
    /// @param enabled         The master switch. Off unless switched on.
    /// @param minSizeWhole    The smallest auction size, in whole numeraire
    ///                        units (default 10,000; 1,000 to 1,000,000).
    /// @param minBidBps       The least smallest-bid share of the amount
    ///                        wanted (default 1%; 0.5% to 10%).
    /// @param maxCloseSecs    The ceiling on the closing time (default 72
    ///                        hours; 1 hour to 7 days).
    /// @param settleWindowSecs The settle window after the closing time
    ///                        (default 6 hours; 1 to 48 hours).
    /// @param cushionBps      The opening cushion over the loan-opening rule
    ///                        (default 10%; 0 to 25%).
    /// @param maxOpenPerWallet How many auctions one wallet may have open at
    ///                        once (default 2; 1 to 8).
    struct RateAuctionConfig {
        bool enabled;
        bool cushionSet;
        uint8 maxOpenPerWallet;
        uint16 minBidBps;
        uint16 cushionBps;
        uint32 minSizeWhole;
        uint32 maxCloseSecs;
        uint32 settleWindowSecs;
        /// @dev The most filled bids one settle call takes (0 = the default,
        ///      `LibRateAuction.DEFAULT_SETTLE_BATCH`).
        uint8 settleBatch;
    }

    /// @notice #4132 — one rate auction (`RateAuctionDesign.md`). Not an
    ///         offer: no position token, never accepted, matched or moved.
    /// @dev    Written only by `RateAuctionFacet` and `RateAuctionSettleFacet`.
    ///         `status` is a `LibRateAuction.STATUS_*` value. The ladder's
    ///         step `k` (0 = the top) is `maxRateBps - k * stepBps`.
    ///         `collateralPosted` is what the borrower committed in all
    ///         (posted plus every addition); `collateralHeld` is what still
    ///         rests under the auction's lien in the borrower's vault.
    struct RateAuction {
        address borrower;
        uint8 status;
        uint16 stepCount;
        uint16 stepBps;
        uint32 termDays;
        bool allowsPartialRepay;
        bool countedOpen;
        address lendingAsset;
        uint64 firstCloseAt;
        uint64 closeAt;
        address collateralAsset;
        uint32 settleWindowSecs;
        uint32 termsVersion;
        uint8 riskStanding;
        uint16 bidCount;
        address integrator;
        uint16 clearingStep;
        uint16 loansOpened;
        uint256 maxRateBps;
        uint256 amountWanted;
        uint256 leastAmount;
        uint256 smallestBid;
        uint256 collateralPosted;
        uint256 collateralHeld;
        uint256 totalBid;
        uint256 fillAmount;
        uint256 clearingLeft;
        uint256 borrowingId;
        /// @dev The borrowing's cap on open loans in force at the open: the
        ///      smallest bid is at least twice the amount wanted divided by
        ///      it (AUC-056), fixed for the auction.
        uint8 loanCap;
        /// @dev The smallest loan the platform opens, in the lending asset,
        ///      read at the open from the offer value floor (AUC-054), so the
        ///      close gives the same result whoever calls it and whenever.
        uint256 minLoanAmount;
        /// @dev Set by the close: the one bid on the clearing step filled in
        ///      part (0 = none), and what was left for it but not filled
        ///      because it is below the smallest loan (AUC-054); the amount
        ///      to fill is already lower by it.
        uint256 partialBidId;
        uint256 remainderUnfilled;
        /// @dev Set by the close: how many loans the auction fills, each a
        ///      place it keeps in its borrowing until the end time
        ///      (AUC-056b). The places still kept are `loansToFill -
        ///      loansOpened - bidsSkipped`.
        uint16 loansToFill;
        /// @dev The settle's place in the close's order (AUC-060): the step
        ///      it is on (from the lowest rate up to the clearing step) and
        ///      the next bid on it in joining order (0 = move to the next
        ///      step). `settleDone` once every filled bid has had its turn.
        uint16 settleStep;
        uint64 settleNext;
        bool settleDone;
        /// @dev Filled bids the settle skipped (AUC-063): each gives up the
        ///      place the borrowing kept for its loan.
        uint16 bidsSkipped;
        /// @dev #4475 — the borrower's bound on what every loan of the
        ///      auction stamps at its opening, stated at the open and carried
        ///      on the borrower's side of each: the lowest liquidation line
        ///      and the largest liquidation discount accepted
        ///      ({LibCollateralStamp.Bound}). Fixed for the auction.
        ///      Appended.
        uint16 minLiquidationLtvBps;
        uint16 maxLiqDiscountBps;
    }

    /// @notice #4132 — one bid in a rate auction. `amount` is the bid as it
    ///         stands (it only grows); `held` is what still rests under the
    ///         bid's lien in the bidder's vault. `state` is a
    ///         `LibRateAuction.BID_*` value.
    struct AuctionBid {
        uint256 auctionId;
        address bidder;
        uint16 step;
        uint8 state;
        uint8 riskStanding;
        uint32 termsVersion;
        uint256 amount;
        uint256 held;
        uint256 loanId;
        /// @dev The neighbours in the step's joining order (0 = none).
        uint64 prevInStep;
        uint64 nextInStep;
        /// @dev Written by the close for a bid on the clearing step: what it
        ///      fills (AUC-053). A bid below the clearing step fills its whole
        ///      amount and one above it nothing; neither is written.
        uint256 fill;
    }

    /// @notice #3344 — a protected account's Ready settings. See
    ///         `docs/DesignsAndPlans/ReadyBalanceDesign.md`.
    /// @dev    `idle` is the idle period in seconds (0 = no expiry). A
    ///         lengthening or switch-off waits the delay as `pendingIdle`
    ///         from `pendingIdleAt`, bound to `pendingEpoch`.
    struct ReadyAccount {
        uint32 idle;
        uint32 pendingIdle;
        uint64 pendingIdleAt;
        uint64 pendingEpoch;
        bool pendingIdleSet;
    }

    /// @notice #3344 — one asset's Ready amount and pending top-up.
    /// @dev    `amount` counts while `epoch` is the vault's current protection
    ///         epoch and, with an idle period set, until
    ///         `max(touched + idle, extendedUntil)`. `pending` counts from
    ///         `pendingAt` while `pendingEpoch` is current and, with an idle
    ///         period, until `pendingAt + idle`.
    struct ReadyAsset {
        uint256 amount;
        uint256 pending;
        uint64 epoch;
        uint64 pendingAt;
        uint64 pendingEpoch;
        uint64 touched;
        uint64 extendedUntil;
    }

    /// @notice #3669 — a settlement leg a token refused to move to its payee,
    ///         held in the payer's own vault under a lien for the payee until
    ///         the payee's claim releases it. See `SettlementLegFacet`.
    /// @param payer         The vault owner whose vault holds the leg.
    /// @param asset         The token.
    /// @param assetType     ERC-20, ERC-721 or ERC-1155.
    /// @param tokenId       The NFT id (0 for ERC-20).
    /// @param amount        ERC-20 amount, 1 for an ERC-721, the ERC-1155
    ///                      quantity.
    /// @param collateralLien Whether the leg is the loan's collateral, still
    ///                      under the loan's collateral lien (an in-kind
    ///                      default), rather than a payment liened on its own.
    /// @param reserveAll    #3396 — whether the released leg is reserved for
    ///                      the holder in every ERC-20 (a voluntary close-out
    ///                      that reserves all its proceeds), not only VPFI.
    /// @param interestGross #3396 — for an open-loan record, the holder's gross
    ///                      interest in `amount`, booked as held on release.
    /// @param interestNet   #3396 — the same interest net of the fee.
    /// @param purpose       #3268 — what the leg pays for (see {LegPurpose});
    ///                      `None` for an in-kind leg, which is no payment.
    /// @param principalPart #3268 — the part of `amount` that lowers the
    ///                      principal still owed. A record that grows (an
    ///                      open-loan record) adds each payment's part.
    struct ParkedLeg {
        address payer;
        address asset;
        AssetType assetType;
        bool collateralLien;
        uint256 tokenId;
        uint256 amount;
        bool reserveAll;
        uint256 interestGross;
        uint256 interestNet;
        LegPurpose purpose;
        uint256 principalPart;
        /// @dev #3268 — the leg is collateral handed over in kind (the in-kind
        ///      default's collateral, a fallback's lender slice), never a
        ///      payment: part 3 maps it to the in-kind hand-over, never to a
        ///      held payment, and it repays no principal (`purpose` None,
        ///      `principalPart` zero).
        bool inKind;
        /// @dev #3379 B3 part 2c-3b — for an open-loan record, the lender
        ///      position token its latest payment was made to (zero for a
        ///      terminal one). Every sale and takeover mints a new token, so
        ///      this tells one purchase of the loan from the next, also by
        ///      the same lender, where a wallet address cannot.
        uint256 positionTokenId;
        /// @dev #3379 B3 part 2c-3b — the part of `principalPart` parked
        ///      under `positionTokenId`: what a release states back to the
        ///      vault that funded that position. What an earlier position
        ///      was owed is not in it.
        uint256 positionPrincipal;
    }

    /// @notice #3268 — what a lender leg pays for. Part 3 of the vault work
    ///         records the same purpose on the vault's receipt or held
    ///         record, so a leg names it where it is paid, never later.
    ///         `Repayment` is the only purpose that lowers the principal
    ///         still owed. A refinance payoff is the old loan's `Repayment`.
    enum LegPurpose {
        None,
        Opening,
        Repayment,
        Purchase
    }

    /// @notice #3268 — the terms every lender leg crosses the settlement seam
    ///         with (`SettlementLegFacet`): the loan, the lender position
    ///         token it pays, what it pays for, the asset, the amount and the
    ///         part of it that is principal (never more than `amount`). The
    ///         seam refuses terms that do not name the loan's lender token.
    struct LegTerms {
        uint256 loanId;
        uint256 positionTokenId;
        LegPurpose purpose;
        address asset;
        uint256 amount;
        uint256 principalPart;
    }


    /// @notice #3681, Borrowing A — a borrowing's standing instructions,
    ///         set by its owner (or the owner's protected-account manager).
    ///         They apply to every loan that counts in the borrowing and
    ///         spend only the borrowing's reserve.
    /// @dev    Health factors are 1e18-scaled. `topUpTriggerHf == 0` means
    ///         the top-up is off.
    struct BorrowerInstructions {
        uint64 topUpTriggerHf;
        uint64 topUpTargetHf;
        bool payInterest;
        bool repayAtDue;
        uint32 repayLeadSeconds;
    }

    /// @notice Borrowing A — what stays per loan of the instructions: its own
    ///         run state. `lastTopUpAt` spaces two top-ups of the loan by the
    ///         configured interval; `lastReduceAt` does the same for two exit
    ///         reductions.
    struct LoanRunState {
        uint64 lastTopUpAt;
        uint64 lastReduceAt;
        /// @dev #4534 — when part of the loan's collateral last moved into
        ///      another loan under a shared top-up (VLT-159). A loan that gave
        ///      collateral is not drawn into in the same run.
        uint64 lastSharedOutAt;
    }

    /// @notice #4534 steps 1-2 — a borrowing's shared top-up (VLT-159): while
    ///         `on`, a loan of the borrowing below its top-up trigger whose
    ///         collateral reserve is short draws the shortfall from the
    ///         borrowing's other loans, down to `keepHf` on each.
    /// @param on     The owner turned the shared top-up on.
    /// @param keepHf The owner's keep level: no source loan's health factor
    ///               falls below it (1e18). At least the top-up target plus
    ///               the governed margin.
    struct SharedTopUp {
        bool on;
        uint64 keepHf;
    }

    /// @notice Borrowing A (BorrowingDesign §4) — one loan's membership.
    /// @param transferCount The borrower token's transfer count when the loan
    ///                      was added; the loan counts only while it is
    ///                      unchanged, so a moved token leaves for good.
    /// @param pendingTo     A gather into this borrowing waiting out the
    ///                      owner's protected delay (0 = none). Until
    ///                      `pendingAt` the loan keeps its current borrowing.
    /// @param pendingAt     When the waiting gather may complete.
    struct BorrowingEntry {
        uint64 transferCount;
        uint64 pendingAt;
        uint64 pendingTransferCount;
        uint256 pendingTo;
    }

    /// @notice Borrowing A — the borrower's renewal limits for a borrowing's
    ///         loans (BorrowingDesign §6): the highest rate an extension may
    ///         carry, the latest end, and the most added fee. `minRateBps` is
    ///         kept for the shared extension-limits shape and is not read on
    ///         the borrower side.
    struct BorrowerExtendLimits {
        bool enabled;
        uint16 minRateBps;
        uint16 maxRateBps;
        uint64 maxNewExpiry;
        uint256 maxExtensionFee;
        /// @dev The wallet that wrote these limits: the owner's manager at
        ///      the time. Limits written by a manager the account no longer
        ///      has (a protected replacement since) do not count.
        address setter;
    }

    /// @notice Borrowing A (BorrowingDesign §4) — one borrowing: a record
    ///         over a borrower's loans on one pair. It holds no debt,
    ///         collateral, lien or health factor; those stay on each loan.
    /// @param owner           The wallet whose loans these are.
    /// @param settingsVersion Rises by one on every settings change.
    /// @param instructions    The standing instructions (§6).
    /// @param exitLive        The exit before liquidation in force.
    /// @param exitPending     An exit change waiting out the owner's delay.
    /// @param exitPendingAt   When `exitPending` takes effect (0 = none).
    /// @param extendCaps      The borrower's renewal limits (§6).
    /// @param loans           The stored list, pruned lazily; never longer
    ///                        than the governed cap.
    /// @param extendCapsPending   A raise of the renewal limits waiting out
    ///                            the owner's protected delay (switching
    ///                            them on, or a higher highest rate).
    /// @param extendCapsPendingAt When `extendCapsPending` takes effect
    ///                            (0 = none).
    struct Borrowing {
        address owner;
        uint64 settingsVersion;
        uint64 exitPendingAt;
        address lendingAsset;
        address collateralAsset;
        BorrowerInstructions instructions;
        ExitSettings exitLive;
        ExitSettings exitPending;
        BorrowerExtendLimits extendCaps;
        uint256[] loans;
        BorrowerExtendLimits extendCapsPending;
        uint64 extendCapsPendingAt;
        /// @dev #3934 (K3) — the due-date plan's "term after continuing"
        ///      (DueDatePlanDesign §3), in days: the base term a loan in the
        ///      borrowing runs for after an extension. One of the base terms
        ///      ({LibAutoExtend.isBaseTerm}); 0 = unset, read as
        ///      {LibAutoExtend.DEFAULT_TERM_DAYS}.
        uint16 termAfterContinuingDays;
        /// @dev #4132 — the rate auction whose loans this borrowing was
        ///      opened for (0 = none). Until its end time the borrowing keeps
        ///      a place for each of its loans not yet opened (AUC-056b).
        uint256 rateAuctionId;
        /// @dev #4534 — the shared top-up in force (VLT-159), written only by
        ///      `SharedTopUpFacet`.
        SharedTopUp sharedLive;
        /// @dev #4534 — a loosening of the shared top-up waiting out the
        ///      owner's protected delay until `sharedPendingAt` (0 = none).
        SharedTopUp sharedPending;
        uint64 sharedPendingAt;
        /// @dev #4534 — the owner's lock generation
        ///      (`LibProtectedAccount.lockGeneration`) when the shared top-up
        ///      was last set. Any later lock ends both settings for good.
        uint256 sharedLockGeneration;
        /// @dev #4537 A4 — on a basket borrowing (zero `collateralAsset`),
        ///      the one leg asset its collateral reserve holds and its top-up
        ///      adds to; zero until the owner names it
        ///      (`StandingInstructionFacet.setReserveLeg`). Unused on a
        ///      single-asset borrowing, whose reserve holds `collateralAsset`.
        address reserveLegAsset;
    }

    /// @notice Borrowing A — the governed bounds for borrowings. `maxLoans`
    ///         is the cap on a borrowing's stored list (0 = the default).
    struct BorrowingConfig {
        uint8 maxLoans;
    }

    /// @notice #3752 — the settings of a "sell and repay before liquidation"
    ///         instruction, as they apply.
    /// @param form            `EXIT_FORM_CLOSE` (sell the least that repays
    ///                        the whole debt and close the loan) or
    ///                        `EXIT_FORM_REDUCE` (sell the least that
    ///                        restores `targetHf`, keeping the loan open).
    /// @param actInFastMarket The holder switched the calm-market wait off.
    /// @param toleranceBps    How far below the oracle value the sale may
    ///                        fill.
    /// @param levelHf         The health factor below which it runs.
    /// @param targetHf        The health factor a reduction restores (0 on
    ///                        a close).
    struct ExitSettings {
        uint8 form;
        bool actInFastMarket;
        uint16 toleranceBps;
        uint64 levelHf;
        uint64 targetHf;
    }

    /// @notice #3752 — the governed bounds for the exit instruction. Every
    ///         field reads 0 as its default (the `EXIT_*` constants).
    struct ExitInstructionConfig {
        uint64 levelMinHf;
        uint64 levelMaxHf;
        uint16 toleranceMinBps;
    }

    /// @notice #3681 — the governed bounds for the standing instructions.
    ///         Every field reads 0 as its default (see the
    ///         `STANDING_*` constants).
    struct StandingInstructionConfig {
        uint64 triggerMinHf;
        uint64 triggerMaxHf;
        uint64 targetMaxHf;
        uint64 minMarginHf;
        uint32 topUpIntervalSeconds;
    }

    /// @notice #3685 — collateral concentration thresholds. The two
    ///         multiples are in hundredths (500 = 5 times the depth
    ///         reference); `lowestTierStepBps` is the cut to the lowest
    ///         liquid tier's loan-opening cap at the High level. Every field
    ///         reads 0 as its default.
    struct ConcentrationConfig {
        uint16 cautionMultipleX100;
        uint16 highMultipleX100;
        uint16 lowestTierStepBps;
    }

    /// @notice Protected account mode — one owner wallet's settings.
    ///         See `Storage.protectedAccount` and `LibProtectedAccount`.
    /// @dev    Every time is a unix second; zero means "none pending".
    ///         `retired` is set when a replacement primary takes over: the
    ///         account then opens nothing new, and `controller` (the new
    ///         primary) is the only wallet that may manage it or move what
    ///         it still holds, always through the delay.
    struct ProtectedAccount {
        bool enabled;
        bool locked;
        /// @dev #3205: retired; NFT protection is the PositionNFT core's holder lock.
        bool retiredProtectNfts;
        bool requireCosign;
        bool retired;
        uint32 delaySeconds;
        uint32 pendingDelay;
        uint64 pendingDelayAt;
        uint64 pendingDisableAt;
        uint64 pendingUnlockAt;
        /// @dev #3205: retired with `retiredProtectNfts`.
        uint64 retiredPendingNftOffAt;
        uint64 pendingCosignOffAt;
        uint64 cooldownUntil;
        uint64 lockedAt;
        address lockedBy;
        address controller;
        /// @dev #3204: retired; a pending pin change is held by the VaultBeacon.
        uint64 retiredPendingUnpinAt;
        /// @dev Codex #3489 r5 — the vault lock count whose platform effects
        ///      (rows cancelled, pending changes voided, NFTs held) were last
        ///      applied. Appended.
        uint64 lockCountApplied;
        /// @dev Codex #3489 r9 — the vault lock count when the pending co-sign
        ///      switch-off was requested. A later lock, applied or not, voids
        ///      it. Appended.
        uint64 cosignOffLockGen;
        /// @dev Codex #3489 r14 — the vault's signers-emptied count when the
        ///      co-sign requirement was switched on. Once the last signer is
        ///      removed the count moves on and the requirement no longer
        ///      binds, applied or not. Appended.
        uint64 cosignSignerGen;
    }

    /// @notice Protected account mode — a pending change to one signer.
    /// @dev    `addAt` matures an addition (which also needs `accepted`,
    ///         set only by the nominee's own key); `removeAt` matures a
    ///         removal. Zero means none pending. `epoch` is the account's
    ///         change epoch when the change was requested: a change from an
    ///         earlier epoch (before a lock or a switch-off) is void.
    struct ProtectedSignerChange {
        uint64 addAt;
        bool accepted;
        uint64 removeAt;
        uint64 epoch;
    }

    /// @notice Protected account mode — a pending allowlist addition.
    /// @dev    `at` is when it matures (zero means none); `epoch` as in
    ///         `ProtectedSignerChange`.
    struct ProtectedAllowlistChange {
        uint64 at;
        uint64 epoch;
    }

    /// @notice Protected account mode — a payout held back in its owner's
    ///         vault until `releaseAt`. The asset never leaves the vault
    ///         while queued; `Storage.pendingPayoutEarmark` holds it back.
    /// @dev    `state`: 1 queued, 2 released, 3 cancelled. `kind` is the
    ///         `AssetType` as a `uint8`. `delivered` is what the recipient
    ///         measurably received at release (ERC-20) or the amount (NFT).
    struct PendingPayout {
        address user;
        uint8 kind;
        uint8 state;
        bool cosigned;
        uint64 releaseAt;
        address asset;
        address recipient;
        uint256 tokenId;
        uint256 amount;
        uint256 delivered;
        /// @dev Codex #3489 r8 — the account vault's lock count when the row
        ///      was queued. A later lock (applied or not) makes the row one
        ///      the release cancels. Appended — a mapping value may grow.
        uint64 lockGen;
        /// @dev Codex #3489 r11 — the generation of the destination's
        ///      allowlist activation the row was queued for (0 for a payout to
        ///      the manager). Appended — a mapping value may grow.
        uint64 destGen;
        /// @dev #3206 — why the withdrawal limit held the row
        ///      (`LibOutflowLimiter.REASON_*`; 0 = the limit did not, only
        ///      the protected delay). Appended — a mapping value may grow.
        uint8 limitReason;
        /// @dev #3206 — the row's value when queued, in whole units of the
        ///      unit of account, rounded up: what it adds to the account's
        ///      pending reservation until it is released or cancelled. A
        ///      part release takes its share off. Appended.
        uint128 limitValue;
    }

    /// @notice #3206 — one account's withdrawal meter. `sums` holds 25
    ///         hourly totals of what was paid to a wallet, in whole units of
    ///         the unit of account rounded up, as saturating 32-bit fields,
    ///         eight to a word; the total for hour `h` sits at position
    ///         `h % 25`. `hour` is the last hour written, so every position
    ///         for an hour since then is cleared before it is read.
    ///         `reserved` is the sum of the account's queued rows'
    ///         `limitValue`. `tag` is the unit of account the sums are in.
    struct OutflowMeter {
        uint256[4] sums;
        uint64 hour;
        uint128 reserved;
        bytes32 tag;
    }

    /// @notice #3206 — a room, kept as what was drawn: the room now is the
    ///         capacity less what was drawn, after the refill since `last`.
    ///         An unwritten room is full.
    struct OutflowBucket {
        uint128 drawn;
        uint64 last;
    }

    /// @notice Protected account mode — a position-NFT transfer held back
    ///         until `releaseAt`. `state`: 1 queued, 2 released, 3 cancelled.
    struct PendingPositionTransfer {
        address from;
        uint8 state;
        bool cosigned;
        uint64 releaseAt;
        address to;
        uint256 tokenId;
    }

    /// @notice Protected account mode — the open proposal to replace the
    ///         primary wallet. `readyAt` is zero until the proposal has the
    ///         approvals it needs; it is then when the replacement may be
    ///         finalized. `round` increments on every new proposal so
    ///         approvals of an older nominee never count.
    struct ReplacementProposal {
        address nominee;
        address proposedBy;
        uint64 readyAt;
        uint32 round;
        uint8 approvals;
    }

    /// @notice #1558 — a borrower's signed authorisation to pay off the loan a
    ///         refinance request targets. See `Storage.refinancePayoffPermit`.
    /// @dev `signer` signed a Permit2 `PermitWitnessTransferFrom` for up to
    ///      `maxAmount` of the loan's principal asset, with the Diamond as
    ///      spender, Permit2 nonce `nonce`, expiring at `deadline`, and the
    ///      witness `RefinancePayoff(loanId, offerId)`, so the signature pays
    ///      off this one loan through this one request and nothing else.
    ///      Permit2 burns the nonce on first use.
    struct RefinancePayoffPermit {
        address signer;
        uint256 maxAmount;
        uint256 nonce;
        uint256 deadline;
        bytes signature;
    }

    /// @notice #918 — one (destination, day)'s remit ledger on Base. See
    ///         `Storage.remitDayLedger`.
    /// @dev The WHOLE (locked at the day's first part, never changed after):
    ///      `wholeFresh` / `wholeRecycled` are the CLAMPED shares the day sends
    ///      this destination in all; `armedWholeFresh` / `armedWholeRecycled`
    ///      are the PRE-clamp armed commitments the day retires (zero on a day
    ///      before the commitment regime, `armed` false). The difference
    ///      between the pre-clamp and clamped figures is the day's clamp
    ///      RESIDUAL: committed, never sent, and retired exactly once, by the
    ///      part named in `residualRemitId`.
    ///      PROGRESS: `sentFresh` / `sentRecycled` sum the day's LIVE parts (a
    ///      released part is subtracted); `partsSent` counts every part ever
    ///      sent and `partsLive` those not released. The day is WHOLE when
    ///      both sums equal the whole and the residual is retired
    ///      (`residualRemitId != 0`); only then do the day-close markers stand.
    ///      POOL HOLD (every day, Codex #2959 r1, r3): `freshUncovered` is
    ///      the owed fresh the day has NOT reserved against the 69M pool — what
    ///      a released part gave back. The next part re-reserves it, tested
    ///      against the pool's headroom; everything else the day owes is held
    ///      in `Storage.remitDayFreshReserved`. An armed day's fresh commitment
    ///      was converted into that hold at its first part, so a release
    ///      restores none of it.
    struct RemitDayLedger {
        uint128 wholeFresh;
        uint128 wholeRecycled;
        uint128 armedWholeFresh;
        uint128 armedWholeRecycled;
        uint128 sentFresh;
        uint128 sentRecycled;
        uint256 residualRemitId;
        uint32 partsSent;
        uint32 partsLive;
        bool armed;
        bool locked;
        uint128 freshUncovered;
    }

    /// @notice #918 — one day's delivery record on a mirror. See
    ///         `Storage.dayDeliveryParts`.
    /// @dev `wholeFresh` / `wholeRecycled` are set from the FIRST part that
    ///      lands and never changed: a later part declaring a different whole
    ///      sets `wholeConflict` (which only a source breaking its own rule
    ///      could cause) and the first target stands. `landedFresh` /
    ///      `landedRecycled` sum every landed part's DECLARED components; they
    ///      may exceed the whole (an operator released a part in error and both
    ///      the original and its re-send landed), which is value-true.
    ///      `landedAt` is set once, when BOTH sums first reach the whole, and is
    ///      never cleared: the day has landed. `parts` counts landed parts and
    ///      `firstPacket` names the first.
    struct DayDeliveryParts {
        uint128 wholeFresh;
        uint128 wholeRecycled;
        uint128 landedFresh;
        uint128 landedRecycled;
        uint64 landedAt;
        uint32 parts;
        bool wholeConflict;
        bytes32 firstPacket;
        /// @dev #2961 — when the FIRST conflicting part was counted (0 = no
        ///      conflict). The skip's delay runs from it.
        uint64 conflictAt;
        /// @dev #2961 — when the day was SKIPPED (0 = not skipped): a
        ///      conflicted day closed unpaid, its funding record zeroed and
        ///      its landed value released to the recycle bucket. Set once.
        uint64 skippedAt;
        /// @dev #2961 (Codex #2990 r2) — the four halves Base's broadcast
        ///      stamped for the day, kept as they arrived when the skip zeroed
        ///      the funding record. The funding record then holds what this
        ///      chain prices the day at; these hold what Base sent, which is
        ///      what a replayed broadcast must still match.
        uint256 skippedFreshLenderHalf;
        uint256 skippedFreshBorrowerHalf;
        uint256 skippedLenderHalfEquiv;
        uint256 skippedBorrowerHalfEquiv;
    }

    /// @notice 3b-ii-A2 (#2305) — one batch a staging record staged from, with
    ///         the components it gave.
    struct StagedBatch {
        bytes32 id;
        uint256 fresh;
        uint256 recycled;
    }

    /// @notice 3b-ii-A2-ii — the PRIORITY WINDOW a non-settlement release (an
    ///         unwind page returning a record's staged coverage) puts on a
    ///         transport batch. Until `closesAt` ordinary staging from the
    ///         batch is suspended for every record — the releaser included —
    ///         while a one-call draw consumes the restored coverage directly.
    ///         Meanwhile the records that found the batch CONTESTED register,
    ///         and the oldest registrant by its record's opening time (a
    ///         running minimum: encounter order never decides) stages the
    ///         batch first once the window closes — ONE priority reservation
    ///         ever per obligation and batch, burnt whether taken or let lapse.
    ///         Ordinary staging of the unreferenced remainder resumes once the
    ///         reservation is taken, or once the right lapses untaken
    ///         (#1566 PR 1 review: the whole batch is not held for the winner). This is what bounds
    ///         the two-obligation hostage: unwind-and-restage alternation burns
    ///         each controlled obligation once, and the oldest honest waiter
    ///         is served at every burn.
    struct TransportBatchWindow {
        uint64 closesAt;
        bytes32 releasedBy;
        bytes32 oldestKey;
        bytes32 oldestNonceKey;
        uint64 oldestOpenedAt;
        bytes32 winnerNonceKey;
    }

    /// @notice #1219 (S-4) — the state of an operator's service capacity deposit:
    ///         `None` (no record), `Active`, or `SanctionsParked` — a withdrawal
    ///         parked by the FIRST authoritative sanctions flag, released only by
    ///         an authoritative clean read (frozen funds are never seized).
    enum ServiceDepositState {
        None,
        Active,
        SanctionsParked
    }

    /// @notice #1219 (S-4) — the roles a capacity deposit may buy throughput for.
    ///         `Solver` is the matcher / solver family (match fills); `Keeper` the
    ///         granted `KEEPER_ACTION_*` family. A deposit is per `(role, address)`.
    enum ServiceCapacityRole {
        Solver,
        Keeper
    }

    /// @notice #1219 (S-4) — an operator's SERVICE CAPACITY DEPOSIT for one role in
    ///         one VPFI rotation epoch: a refundable, non-yielding, non-confiscatable
    ///         deposit that buys operational capacity above the permissionless free
    ///         tier (the capacity curve is the next slice). It is never a bond: v1
    ///         has no slash, nothing is ever at risk, and nothing is unlocked by a
    ///         threshold.
    /// @dev    `rotationEpoch` is the partition KEY and `token` its attribute
    ///         (A -> B -> A is two epochs). `eligibleAmount` is the ARMED balance
    ///         the capacity rules read — equal to `amount` (the arming fee, slice 3,
    ///         is paid BESIDE the principal, never out of it). `parkedRequest` is
    ///         the CAP of a sanctions-parked withdrawal,
    ///         never a promise: the release pays `min(parkedRequest, principal)`.
    struct ServiceCapacityDeposit {
        address token;
        uint64 rotationEpoch;
        ServiceDepositState state;
        uint256 amount;
        uint256 eligibleAmount;
        uint256 parkedRequest;
        /// @dev Slice 3 — set on the first touch of a record in a RETIRED rotation
        ///      epoch: the lazy per-record materialization the epoch archival
        ///      announces (`CapacityDepositMigrated`), no walk at rotation time.
        bool migrated;
    }

    /// @notice #1219 (S-4) — one role's capacity CURVE. `freeTier` is the free
    ///         bucket's capacity (cost units, 1e18-scaled) — the permissionless
    ///         baseline, floored at one `classCost` so a zero-deposit operator can
    ///         always complete one action; `freeRatePerSec` its refill rate
    ///         (units × 1e18 per second); `bondAt4x` the deposit (VPFI wei) at which
    ///         the rate and ceiling reach 4× the free tier; `classCost` what one
    ///         executed fill or action costs (units × 1e18; one class per role in
    ///         v1). `epoch` increments on every retune — a bucket on an older epoch
    ///         is RESET (the design's conservative branch: pre-retune credit is
    ///         forfeited, never silently re-credited under the new capacity). All
    ///         zero = the role's limiter is DARK: no charge, no refusal.
    struct CapacityCurve {
        uint256 freeTier;
        uint256 freeRatePerSec;
        uint256 bondAt4x;
        uint256 classCost;
        uint64 epoch;
        /// @dev #1219 review — when the curve was last SET: a bucket settled under an
        ///      older epoch accrues under this curve from here (its old credit is
        ///      forfeited, never its future). Appended; held only as a mapping value.
        uint64 setAt;
    }

    /// @notice #1219 (S-4) — one `(role, actor)` capacity BUCKET: its balance
    ///         (units × 1e18), when it was last touched, and the curve epoch it
    ///         last settled under. An unseen bucket starts with exactly ONE free
    ///         action at its first touch — the permissionless floor every operator
    ///         has, never deposit-derived credit, so a fresh address buys no burst
    ///         — then accrues at the actor's OWN rate from its OWN last touch and
    ///         is clamped to the actor's OWN ceiling.
    struct CapacityBucket {
        uint128 balance;
        uint64 lastTouch;
        uint64 curveEpoch;
        bool seen;
    }

    /// @notice 3b-ii-A2-ii — the lifecycle of a multi-chunk claim DOMAIN
    ///         ({StagingDomain}): STAGING while the claim's preparation
    ///         stages one day record per day of the extent and pays nothing;
    ///         RESERVING while a cursor reserves each day's residual from the
    ///         live sources and the cap headroom (a day they cannot bear stops
    ///         the domain here, nothing paid); RESOLVING once every day is
    ///         reserved — irrevocable, no deadline, each record pays on its
    ///         last page in day order; UNWINDING past the deadline, on the
    ///         claimant's cancel, or on a stale commitment. CLEARED is the
    ///         domain's deletion once its live records reach zero.
    enum DomainPhase {
        None,
        Staging,
        Reserving,
        Resolving,
        Unwinding
    }

    /// @notice 3b-ii-A2-ii — one per claimant-side: a claim whose pending
    ///         armed days exceed one settlement chunk decides as a UNIT. The
    ///         committed extent is a SNAPSHOT — the entry set and the last day
    ///         fixed when the staging pass begins; an entry accruing after it
    ///         queues for the next domain — and its day records are the same
    ///         staging records a one-day settlement opens, stamped with this
    ///         domain's key, their deadline and unwind the domain's.
    /// @dev 3b-ii-B — one per-day CLOSURE WALK, keyed (day, starter, nonce): the
    ///      starter's own proof that every obligation covering `day` has
    ///      terminated. Per-side cursors (last entry id visited) and conservation
    ///      sums (Σ perDayNumeraire18 of the visited entries); a side is complete
    ///      when its sum equals the day's folded side total; the walk completes
    ///      when both are, stamping the day. A walk that omitted an id can never
    ///      complete (the cursor only advances) and is simply abandoned.
    struct ClosureWalk {
        address starter;
        uint64 day;
        uint64 nonce;
        bool lenderComplete;
        bool borrowerComplete;
        bool completed;
        uint256 lenderCursor;
        uint256 borrowerCursor;
        uint256 lenderConservation;
        uint256 borrowerConservation;
    }

    /// @notice Slice 4 PR C-1 (#1566) — one CUSTODY ERA: the span of a chain's
    ///         reward role between two role changes. The live era is
    ///         `Storage.custodyEraCurrent`; every earlier era is RETIRED and
    ///         holds, in `holderRow`, the live-fresh custody it carried at the
    ///         change — consumable by the obligations accrued in it (PR C-2)
    ///         and released only when the era is terminal (writer 2).
    /// @dev    Two counters make the terminal condition. `daysClosed` is how
    ///         many of the era's days the per-day CLOSURE PROOF (3b-ii-B) has
    ///         proven closed — "every obligation covering the day has
    ///         terminated" — written where that proof flips a day's flag, so an
    ///         era is free of outstanding reward liability exactly when every
    ///         day of its span is proven closed; nothing is written on the
    ///         entry-creation path, whose host has no byte margin left.
    ///         `openClassification` is RETIRED (#1566 PR C revision): no count
    ///         gates an era — a packet classified after its era closed routes its
    ///         value by its era — so nothing writes it; kept for the layout. The
    ///         terminal writers wait on the closed days alone. `openingDeficit` is what the
    ///         retiring baseline owed (`paid - received`) when this era opened —
    ///         carried, not erased, so the first credit covers it first (§5c).
    struct CustodyEra {
        uint256 holderRow;
        uint256 daysClosed;
        uint256 openClassification;
        uint256 openingDeficit;
        uint64 boundaryDay;
        uint64 openedAt;
        bool terminal;
        /// @dev PR C-2 — era custody HELD by standing staging reservations (the
        ///      records' era legs): the era's room nets it; a resolve consumes it
        ///      and an unwind restores it.
        uint256 stagedFresh;
    }

    /// @notice RETIRED (#1944) — the record type of the retired parked-message
    ///         lane (`retiredParkedBroadcasts`): one era-less kind-2 or kind-5
    ///         broadcast the deployment-rotation gate refused. Kept only
    ///         because that retained mapping names it; nothing builds one.
    struct ParkedBroadcast {
        uint8 kind;
        uint8 status;
        bool quarantineOnly;
        uint64 receivedAt;
        uint64 custodyEraAtReceipt;
        uint256 dayId;
        bytes32 digest;
    }

    struct StagingDomain {
        DomainPhase phase;
        address user;
        RewardSide side;
        RewardDelivery venue;
        bool venueSet;
        uint64 firstDay;
        uint64 lastDay;
        /// @dev The preparation cursor: the last day of the extent whose
        ///      record is opened (or that priced to nothing).
        uint64 preparedThrough;
        uint64 reserveCursor;
        uint64 resolveCursor;
        uint64 unwindCursor;
        /// @dev The revalidation cursor over the extent's days (addendum 1).
        uint64 revalidateCursor;
        /// @dev Records opened and not yet closed; the extent clears at zero.
        uint32 liveRecords;
        uint64 openedAt;
        uint64 deadline;
        /// @dev The claimant-side's entry lifecycle version when the extent
        ///      was committed (addenda 1–2): equal now means nothing moved.
        uint256 lifecycleVersionAtCommit;
        /// @dev The settlement chunks the extent needs — the deadline's base.
        ///      #1787: a chunk is one preparation call of the claim's work
        ///      meter ({LibClaimWork.prepCalls}), no longer a fixed day count.
        uint256 chunks;
        /// @dev The day records' own lease growth, accumulated (each record's
        ///      deadline moves are added here; the domain's deadline is its
        ///      opening plus the chunks' cadences plus this plus the grace).
        uint256 leaseAccum;
        uint256[] entryIds;
        /// @dev A2-ii (c) — a LEGACY-SLICE domain: the entry's pre-`D*` window,
        ///      prepared (listed days staged) and CONSUMED into the aggregates
        ///      below for the slice's one whole-window settlement; never
        ///      reserved from the live sources, never unwound, no deadline.
        bool legacy;
        /// @dev The epoch fresh the consumed records contributed — what the
        ///      slice's settlement pays as transport legs instead of live.
        uint256 aggFresh;
        /// @dev The part of `aggFresh` held in the `Resolving` custody row
        ///      until the settlement (custody active); released to
        ///      `Unclassified` right before the payout takes it.
        uint256 heldAgg;
        /// @dev #1566 PR 1 review — the lifecycle version the CURRENT revalidation
        ///      pass reads the extent against: a pass completes only against one
        ///      version, and anchors to it. Appended; held only as a mapping value.
        uint256 revalidatingVersion;
    }

    /// @notice #1434 P2-w4 (§5.2 R6a) — a lapsed day's recorded loss: the
    ///         best per-side figure available AT THE TERMINAL, written by
    ///         {lapseZeroedDay} (full loss — nothing was compensated) and
    ///         {lapseShortCompensatedDay} (the funded-vs-quoted shortfall).
    ///         `partial` marks a figure taken from an incomplete quote
    ///         accumulation (or none); the permissionless accumulator may
    ///         complete afterwards and overwrite it — the record gates
    ///         NOTHING (R6a ratifies the exact figure may not gate
    ///         retirement).
    struct LapsedDayLoss {
        uint256 lender18;
        uint256 borrower18;
        // A figure taken from an incomplete quote accumulation (or none).
        bool partialFigure;
        // True when written by the SHORT-compensated terminal (a funded
        // day that terminated below quote), false for the full lapse.
        bool shortLapse;
        // Set once either terminal wrote the record (a genuine zero loss
        // must be distinguishable from "never lapsed").
        bool recorded;
    }

    /// @notice #1434 P2-w3 — one chain-day's standing compensation quote on
    ///         Base (per-side, 1e18): the mirror-computed counterfactual
    ///         fair share `Σ min(perDay_e × Δq_s, C_side)`, delivered over
    ///         the kind-11 wire. A (0,0) quote is the resolved-zero signal
    ///         (§2.3) — it clears the day's remit-ineligibility and bounds
    ///         funding to zero.
    struct CompQuote {
        uint256 lender18;
        uint256 borrower18;
        uint64 receivedAt;
        /// @dev #1434 P2-w3 (#1636 r1) — the sending mirror Diamond the
        ///      standing quote is bound to (stamped by the messenger from
        ///      its own paired-diamond state, so it is authenticated).
        ///      While the day is unfunded, only the SAME era may refresh
        ///      the quote; a divergent era reverts. Like the w2
        ///      provisional-credit posture, the FIRST arrival cannot be
        ///      era-verified — the binding defends every arrival after it.
        address era;
    }

    /// @notice #1434 P2-w2 — one quarantined compensation arrival (§2.2's
    ///         token-safe rejection): the tokens were ACCEPTED into the
    ///         arrival reservation (never reverted — a revert is
    ///         re-executable into the same revert forever) and await the R4
    ///         return (w5). `reason` names the quarantine branch for the
    ///         return's evidence: 1 = not-a-zeroed-day (§2.2 case a),
    ///         2 = era mismatch (at ingress, or a provisional credit whose
    ///         V3 broadcast named a different deployment), 3 = past the
    ///         day's expiry (terminal flags, the installed clock, or the
    ///         wire-carried frozen words — §2.2 case d), 4 = a second
    ///         arrival while a provisional credit was already held (one
    ///         provisional receipt binding per day — #1634 r1), 5 = the
    ///         day is permanently V3-unhealable on a rotated mirror
    ///         (#1634 r1; the confirm/demote hook could never run), 6 =
    ///         clockless payload (#1634 r2; an honest Base refuses such a
    ///         dispatch — stale or hostile, could never settle).
    struct StrandedRecovery {
        uint256 amount;
        uint256 dayId;
        uint64 reservedAt;
        uint8 reason;
        /// @dev #1566 closure 2 cutover PR 1 — how much of `amount` is HELD
        ///      in the custody holder's `Unclassified` row (a quarantine
        ///      landed or a demotion released its hold on an ACTIVATED deployment).
        ///      The R4 return draws `held` from the row and the rest from
        ///      the Diamond's balance (a quarantine that predates the
        ///      activation). Appended: a mapped struct grows at its end.
        uint256 held;
        /// @dev The ingress stamp of the packet whose value this record
        ///      holds in the row (first binding wins), so the R4 return
        ///      steps that packet's `unclassified` figure down — not the
        ///      receipt's, which may be bound to an earlier packet.
        bytes32 packetHash;
    }

    /// @notice #1566 closure 2 cutover PR 1 — a value-bearing reward
    ///         packet as it LANDED, keyed by its ingress stamp
    ///         `keccak256(sourceChainId, transportMessageId)` (design §5c:
    ///         "identity is the ingress stamp … never an operator-supplied
    ///         tuple"). The reconciliation entries of the cutover's second
    ///         PR verify against this record; `unclassified` is what the
    ///         packet still holds in the `Unclassified` row, net of returns
    ///         and (later) classification.
    struct IngressPacket {
        uint32 sourceChainId;
        /// @dev 1 = budget delivery, 2 = compensation, 3 = stranded return,
        ///      4 = recovery-ceremony inflow (no transport packet: keyed by
        ///      the per-source sequence under source 0, its ceremony
        ///      reference in `remitId`), 5 = planned-surplus repatriation
        ///      return (Mode A, #2204; its authorization id in `remitId`).
        uint8 kind;
        uint64 arrivedAt;
        address remitter;
        uint256 remitId;
        /// @dev The destination-observed amount, never the declared total.
        uint256 actualReceived;
        uint256 freshShare;
        uint256 recycledShare;
        uint256 unclassified;
        /// @dev #1566 closure 2 cutover PR 2 — the packet's reconciliation
        ///      figures, appended. `protectedCumulative` is everything the
        ///      packet ever put into the `Unclassified` row; `classifiedFresh`
        ///      / `classifiedRecycled` are its classification exits, by
        ///      component (the total is derived, never kept alone — design
        ///      §5c); `disposed` its NON-classification exits (the R4 return).
        ///      Identity: `unclassified + classifiedFresh + classifiedRecycled
        ///      + disposed + drawn == protectedCumulative` (`drawn` is the
        ///      3b-ii-A field appended below). `freshAuthenticated` is
        ///      the EVIDENCE bounding the packet's fresh side (design §5c: a
        ///      fresh share requires authenticated source evidence; absent
        ///      it, value classifies recycled or stays): what the source
        ///      chain's own recorded split says of the remainder, written
        ///      by the transport-carried attestation only (landing with the
        ///      transport epochs) — never by an administrator. Zero until
        ///      then. `classifiedFresh` never exceeds it (Codex #2206 r3).
        uint256 protectedCumulative;
        uint256 classifiedFresh;
        uint256 classifiedRecycled;
        uint256 disposed;
        uint256 freshAuthenticated;
        /// @dev #2828 — the ONE day the packet funds, and whether it names one.
        ///
        ///      `dayId` / `dayNamed` — written ONCE by the mirror ingress in the
        ///      SAME transaction as the record ({LibRewardCustody.stampPacketDay}).
        ///      Every packet a mirror ingress records names exactly one day: a
        ///      budget delivery carries its funded day inline on the d8 wire,
        ///      and a P2 compensation names its zeroed day. `dayNamed` is the
        ///      presence fact, because day 0 is a real day. A budget packet's
        ///      day is what its epoch is drawn by and what its part counts
        ///      toward ({LibRewardCustody.dayDeliveryLanded}); a compensation's
        ///      is provenance, read by nothing that moves value.
        ///
        ///      `freshAttested` / `recycledAttested` / `attested` — the split
        ///      the packet's own budget wire carried, written ONCE at ingress
        ///      and IMMUTABLE ({LibRewardCustody.attestPacketFromWire}) — on an
        ///      ACTIVATED deployment only. A budget packet that lands before
        ///      custody activation is typed through `freshShare` /
        ///      `recycledShare` and leaves these unset. The
        ///      evidence bounding a classification is DERIVED from them at use
        ///      time ({LibRewardCustody.authenticatedFresh}), never snapshotted
        ///      into `freshAuthenticated` (Codex #2217 r3).
        uint256 dayId;
        bool dayNamed;
        uint256 freshAttested;
        uint256 recycledAttested;
        bool attested;
        /// @dev #1566 transport epochs PR 3b — the TRANSPORT BATCH this
        ///      delivery opened, appended. Zero means the packet holds no
        ///      batch balance.
        ///
        ///      Only the budget ingress opens a batch, and only over a BUDGET
        ///      packet landing on a deployment whose reward custody is
        ///      ACTIVATED; no later entry can open one. Zero is therefore the
        ///      permanent answer for a COMPENSATION packet (which never takes
        ///      an epoch) and for a budget packet that arrived before
        ///      activation, whose value sits Diamond-side and is attributed by
        ///      the activation envelope (Codex #2232 r1). Either way the
        ///      packet's part counts toward its day at ingress (#2828).
        ///
        ///      The link lives on the PACKET because 3a fixed the evidence
        ///      seam's signature at `(IngressPacket storage)` — no hash, no
        ///      storage handle — while requiring the released flag itself to
        ///      live on the BATCH, a batch being released by its obligations
        ///      terminating rather than by anything about the delivery. One
        ///      appended word satisfies both and keeps
        ///      {LibRewardCustody.packetBatchReleased} a single storage read,
        ///      which it must remain: classification reaches it through
        ///      `authenticatedFresh`, and `RewardReconciliationFacet` has
        ///      under 2 KB of EIP-170 headroom left.
        bytes32 batchId;
        /// @dev #1566 transport epochs PR 3b-ii-A, appended — what the day
        ///      draws have spent of this packet's untyped remainder on
        ///      obligations: the packet-level EXIT a draw records beside its
        ///      step-down of `unclassified`, so the packet's own identity
        ///      holds after every draw exactly as its epoch's does (Codex
        ///      #2274 r8 P1). Equals the epoch's two consumed legs
        ///      (`consumedFresh + consumedRecycled`): a leg is typed ONCE, by
        ///      the attested caps it is drawn under, and never retyped
        ///      (Codex #2276 r26 P1) — an unattested epoch is not drawn.
        uint256 drawn;
        /// @dev On the epoch path a budget packet keeps
        ///      `freshShare == recycledShare == 0` — those two record what the
        ///      INGRESS credited to the shared ledgers, which for a delivery
        ///      held whole as its own epoch is nothing; the wire's split lives
        ///      in `freshAttested` / `recycledAttested`.
        ///
        ///      The era the packet was dispatched in, as the wire stated it.
        ///      STORED, not yet validated: PR C's receive ingresses read it
        ///      against the live era; no wire before d6 carried one.
        uint64 intendedEra;
        /// @dev PR C-3 — the custody era the packet was counted into, and the
        ///      registry's view of it: `eraCounted` once unclassified value is
        ///      attributed under the packet (the ingress from this slice on; the
        ///      backfill for history), `classificationFinal` once nothing is left
        ///      unclassified under it — the era's open-classification count rises
        ///      and falls with those two marks, each at most once per opening.
        ///      #1566 PR C revision: `custodyEra` is stamped at arrival for every
        ///      packet (the era it belongs to, which every exit routes by);
        ///      `eraCounted`, `classificationFinal` and `eraQuarantined` are
        ///      RETIRED — no count gates an era, and no delivery is held inert.
        ///      Kept for the layout; nothing writes them.
        uint64 custodyEra;
        bool eraCounted;
        bool classificationFinal;
        bool eraQuarantined;
        /// @dev #918, appended — the budget wire's DECLARED part of its funded day,
        ///      per component, as Base sent it: `declaredFresh` + `declaredRecycled`
        ///      is the wire's `total`, before the receiver scales the recycled
        ///      share to a short delivery. Declared, not received, so a part
        ///      "lands" in the sense the #1944 gate has always used: Base's send
        ///      arrived (a short delivery is surfaced by the ack's received
        ///      figure, not by holding the day). Written once, at ingress; zero
        ///      on a packet that carries no budget day.
        uint128 declaredFresh;
        uint128 declaredRecycled;
        /// @dev #918, appended — the funded day's WHOLE slice per component, as
        ///      Base locked it when it sent the day's first part. Every part of
        ///      one day carries the same whole, so the mirror knows how much to
        ///      wait for without knowing how many parts there are.
        uint128 dayWholeFresh;
        uint128 dayWholeRecycled;
    }

    /// @notice #1566 transport epochs PR 3b — the TRANSPORT EPOCH of one
    ///         budget delivery: an UNTYPED balance, spendable only by the
    ///         obligations of the ONE day the delivery funds.
    /// @dev    The unit is the PACKET, so the delivery is held whole as its own
    ///         epoch rather than credited to a shared ledger: its value is
    ///         drawn first by its own day's obligations, under the attested
    ///         caps, and only what they leave reaches the shared sources.
    ///
    ///         `balance` is bounded by the packet's `actualReceived`, never
    ///         its declared total — a short delivery must shrink the funding,
    ///         not the obligations.
    ///
    ///         #2828 — the epoch is COMPLETE AT ADMISSION. The d8 wire carries
    ///         the delivery's one day inline, and the ingress links the epoch
    ///         into that day's index in the same call, so there is no
    ///         membership left to build afterwards and no state in which an
    ///         admitted epoch is waiting to be indexed. Before #2828 the d6/d7
    ///         wire carried a rooted, chunked day list sized for many days, and
    ///         admission stayed compact while the index was proven in
    ///         afterwards, page by page ("ADMISSION IS ALWAYS COMPACT", Codex
    ///         #2232 r2): per-day writes grew with a list's length without
    ///         bound, which a fixed destination gas budget could not carry.
    ///         One funded day per send (#2821) bounds them at one day's, which
    ///         the budget is derived to carry
    ///         (`LibRewardRemitDispatch.REWARD_BUDGET_DEST_GAS_LIMIT`).
    ///
    ///         `consumedFresh` / `consumedRecycled` are the transport LEG
    ///         COUNTERS: what this packet's own draws have already spent of
    ///         each component. They are read by
    ///         {LibRewardCustody.transportConsumedFresh} so a classification
    ///         can never republish fresh value the batch already paid a listed
    ///         obligation with. No draw exists until PR 3b-ii, so they are
    ///         zero until then — a real read of a real zero, not a stub.
    struct TransportBatch {
        /// @dev #1566 transport epochs PR 3b (Codex #2232 r2) — there is NO
        ///      stored packet hash: the batch is keyed BY the packet's ingress
        ///      stamp, so a field holding it would restate the key, and it
        ///      would do so with a cold storage write inside the one call that
        ///      has a destination gas budget to fit. `admitted` is the
        ///      existence marker instead — it is non-zero for every admitted
        ///      batch, because a delivery with nothing untyped in it opens none.
        uint256 balance;
        /// @dev What admission recorded, immutable afterwards — the
        ///      conservation anchor every draw, restore and disposition is
        ///      checked against.
        uint256 admitted;
        /// @dev #2828 — the one day this epoch funds, linked into that day's
        ///      index at admission. Copied from the packet's `dayId`.
        uint256 dayId;
        /// @dev Whether the batch's remainder has been parked WITH its
        ///      acknowledgment, which is the sole route by which what remains
        ///      of an old-wire packet becomes classifiable (§5c). Read by
        ///      {LibRewardCustody.packetBatchReleased}.
        bool released;
        uint256 consumedFresh;
        uint256 consumedRecycled;
        /// @dev 3b-ii-A2 (#2305), appended — the batch's STAGED components:
        ///      debited from `balance` by a standing staging record, credited
        ///      to no one until that record resolves (consumed) or unwinds
        ///      (restored). Kept per component because a capacity read is net
        ///      of consumed AND staged per leg — two stagers reading a clear
        ///      `consumedFresh` against one fresh cap could otherwise both take
        ///      it. The identity gains both terms: `admitted == balance +
        ///      parked + debited + consumedFresh + consumedRecycled +
        ///      stagedFresh + stagedRecycled`.
        uint256 stagedFresh;
        uint256 stagedRecycled;
    }

    /// @notice 3b-ii-A2 (#2305) — the operation a staging record commits to.
    ///         A sweep of one entry and a claim over several are different
    ///         obligations on the same day; the record carries which.
    enum StagingOp {
        None,
        Claim,
        Forfeit,
        Expiry,
        /// @dev A2-ii (c) — a listed pre-`D*` day of an entry's LEGACY SLICE,
        ///      staged for the slice's whole-window settlement to consume
        ///      before the schedule funds it; never reserved, never paid by
        ///      the record itself.
        LegacySlice
    }

    /// @notice 3b-ii-A2 (#2305) — where a staging record stands. `Staging`:
    ///         batches staged, nothing reserved, unwindable. `Reserved`: the
    ///         residual legs and the cap headroom are held too, still
    ///         unwindable. `Resolving`: its first irreversible batch page has
    ///         run; beyond any deadline, it only completes. `Unwinding`: its
    ///         pages are returning what it held. `None` is no record.
    enum StagingPhase {
        None,
        Staging,
        Reserved,
        Resolving,
        Unwinding
    }

    /// @notice 3b-ii-A2 (#2305) — ONE staging record per settlement
    ///         obligation-day (claimant, side, day), the A2 design's unit.
    /// @dev Staging never settles: what a record holds is debited from its
    ///      batches and the live sources and credited to no one until the
    ///      record's last page. Every figure a page needs to reverse the
    ///      record — which batch, which leg, which live source — is written
    ///      here when it is taken, so the unwind returns exactly what was
    ///      held and never recomputes a split whose ledgers may have moved.
    struct StagingRecord {
        address user;
        RewardSide side;
        StagingOp op;
        StagingPhase phase;
        RewardDelivery venue;
        bool venueSet;
        uint64 day;
        uint64 openedAt;
        uint64 deadline;
        uint64 challengeStart;
        /// @dev keccak256(abi.encode(entryIds, op)) — the commitment a
        ///      resume must match; a different set or operation is refused.
        bytes32 commitment;
        uint256[] entryIds;
        /// @dev The day's priced need at its last pricing, by destination
        ///      and by source — the four figures the resolution pays.
        uint256 needUserFresh;
        uint256 needUserRecycled;
        uint256 needTreasuryFresh;
        uint256 needTreasuryRecycled;
        /// @dev Per committed entry, its priced slice and whether the
        ///      loan-side cap counts it (what `_persistDay` writes).
        uint256[] sliceAmounts;
        bool[] sliceChargeable;
        /// @dev Staged transport by component while the record stages; the
        ///      four destination figures the epochs cover are fixed when the
        ///      record is reserved, by the same user-first rule the day
        ///      primitive applies.
        uint256 stagedFresh;
        uint256 stagedRecycled;
        uint256 epochUserFresh;
        uint256 epochUserRecycled;
        uint256 epochTreasuryFresh;
        uint256 epochTreasuryRecycled;
        /// @dev The reservation, per live source (provenance for the unwind).
        uint256 reservedLiveUserFresh;
        uint256 reservedLiveTreasuryFresh;
        uint256 reservedLiveUserRecycled;
        uint256 reservedPoolCap;
        /// @dev What the `Resolving` row holds for this record: the epoch
        ///      legs its batch pages moved there, and the live recycled its
        ///      reservation moved there.
        uint256 heldEpoch;
        uint256 heldRecycled;
        /// @dev How many batches the record has staged from, and how many of
        ///      them its resolution or unwind has processed. The batches
        ///      THEMSELVES are not held here (Codex #2308 r12, r13): they are
        ///      the record's one UNBOUNDED state, accumulated across many
        ///      preparations, and a struct that held them could not be closed
        ///      in one transaction on a mature day. They live in
        ///      `stagingBatches`, keyed by the record's nonce, so the close
        ///      deletes only bounded fields and the pages still walk them in
        ///      the order the plan staged them.
        uint256 batchCount;
        uint256 resolveCursor;
        /// @dev Where the day's scan resumes: the last list node scanned,
        ///      and the last late-chain node seen.
        bytes32 continuationNode;
        bytes32 lateSeen;
        /// @dev Whether a preparation reached the end of the day's list, and
        ///      how many members the list had then: the reservation refuses a
        ///      record whose day still has unscanned epochs — transport first
        ///      is the rule staging exists to keep (Codex #2308 r1).
        bool scanComplete;
        uint256 listCountSeen;
        /// @dev What the lifetime caps trimmed off the day at reservation —
        ///      paid to no one, but its commitment retires at payout exactly
        ///      as the ordinary claim retires it (Codex #2308 r1).
        uint256 cappedOffFresh;
        uint256 cappedOffRecycled;
        /// @dev What the resolution may CONSUME of the staged components — the
        ///      figures the reservation assigned; a staged amount beyond them
        ///      is returned to its epoch by the page that reaches it, never
        ///      consumed unpaid (Codex #2308 r1).
        uint256 consumeFreshLeft;
        uint256 consumeRecycledLeft;
        /// @dev Which opening under this key this record is; the late-chain
        ///      generation it last walked from; whether it was reserved.
        uint256 nonce;
        uint256 lateGenSeen;
        bool wasReserved;
        /// @dev Epochs the record passed over PENDING — untyped, or not yet
        ///      whole (at most one page); a preparation re-checks them first,
        ///      so one stageable since is staged before any live source is
        ///      reserved. Past the page the record can only be unwound.
        bytes32[] skippedIds;
        bool pendingOverflow;
        /// @dev The late-link count the deadline's chain work is measured
        ///      from: the day's count when the record opened, so the deadline
        ///      counts links made since and never the day's history.
        uint256 lateWorkBase;
        /// @dev How far into the day's restore log (`transportDayRestored`)
        ///      this record has read (Codex #2308 r15): set to the log's
        ///      length when the record opens — its own first scan covers
        ///      every earlier restoration — and advanced as preparations
        ///      re-offer what was restored since.
        uint256 restoredSeen;
        /// @dev The preparation pages this record was FORCED into beyond its
        ///      list's scan, cumulative (Codex #2308 r5, r10, r17, r22): every
        ///      late-chain restart adds the pages the chain it re-walks needs,
        ///      and every preparation CALLED after the scan had completed —
        ///      for a member the list gained, a restoration, a passed epoch
        ///      become stageable — adds one; each at least one page, never
        ///      rounded into another's, so the deadline counts every call a
        ///      forced rescan cost, not the items, and a one-link insertion
        ///      after a finished scan still lengthens the lease by the call
        ///      it costs. A call with nothing new adds nothing.
        uint256 forcedPages;
        /// @dev A2-ii — the domain this record belongs to ({StagingDomain}),
        ///      zero for a standalone record. A domain record's deadline,
        ///      reservation, resolution and unwind are the domain's.
        bytes32 domainKey;
        /// @dev PR C-2 — the era the record's day was live in and the era legs
        ///      it holds, user and treasury, reserved against that era's row.
        uint64 eraId;
        uint256 eraUserFresh;
        uint256 eraTreasuryFresh;
    }

    /// @notice #1566 transport epochs PR 3b — a batch's PENDING REMAINDER:
    ///         what was left when its obligations were done with it, parked
    ///         under the batch's own key with the membership that still binds
    ///         it.
    /// @dev    Keyed by the batch and not by the packet's remainder as a
    ///         whole, because a late obligation whose day is in this
    ///         membership must be able to reach it: the restore is
    ///         MEMBERSHIP-BOUND, putting value back into the epoch it came
    ///         from rather than into a general pool. The membership is the
    ///         batch's one day (`dayId`, #2828).
    ///
    ///         `acknowledged` is what releases the batch. Parking alone does
    ///         not: classification is gated behind the parked remainder AND
    ///         its recorded acknowledgment (§5c), so an operator cannot make a
    ///         packet classifiable merely by draining it.
    struct TransportRemainder {
        bytes32 batchId;
        uint256 amount;
        /// @dev #2828 — the batch's one day, copied at parking.
        uint256 dayId;
        bool acknowledged;
        /// @dev #1566 transport epochs PR 3b (Codex #2232 r3) — CUMULATIVE
        ///      value that has left this remainder through classification.
        ///      `amount` falls as classifications take from it, so without a
        ///      running total of what left, an epoch's admitted figure cannot
        ///      be reconciled against what it still holds: the arithmetic
        ///      simply stops adding up after the first classification, and
        ///      every reader is left inferring the difference. Stating the
        ///      exit is what makes `admitted == balance + parked + debited`
        ///      an identity a reader (and the conservation invariant) can
        ///      check rather than a claim that happens to hold while nothing
        ///      has been spent. PR 3b-ii's transport legs are the ledger's
        ///      other exits and are already carried on the batch.
        uint256 debited;
    }

    /// @notice #1566 closure 2 cutover PR 2 — one entry of the legacy
    ///         reconciliation epoch's classification log: what a
    ///         classification put on each side, as CURRENTLY attributed.
    /// @dev    `key` is the packet's ingress stamp. `retiredEnvelope` is
    ///         RETIRED (#2910): it marked an entry the bootstrap envelope's
    ///         import wrote, and that import is gone, so every entry is a
    ///         packet's and the field is always false. It keeps its place.
    ///         The ORDER of the log is the immutable thing (design §5c):
    ///         spent-ness is distributed among the entries FIFO by that
    ///         order. Per side, the entry's credit splits into what is
    ///         QUEUED (backed by the side's pool and consumed by its
    ///         outflows in order), what is INHERITED (spent by a debit a
    ///         correction moved in from the other side — spent without any
    ///         outflow of this side, unwound by the reverse move; Codex
    ///         #2206 r1) and, on the fresh side, what the standing deficit
    ///         ABSORBED into restitution at credit (Codex #2206 r2: not
    ///         live backing, so neither queued nor a correction's to move
    ///         for as long as the restitution row holds it; what the row
    ///         has released of the absorbed records re-enters the queue,
    ///         FIFO — Codex #2206 r3, r4).
    ///         `era` keys the fresh queue; 0 until slice 4 PR C's registry.
    ///         Its per-side figures — unspent, spent, what of the spent the
    ///         other side may inherit, what the deficit absorbed and the
    ///         restitution row still holds — are read from its own RECORDS
    ///         (`freshRecords` / `recycledRecords` / `absorbedRecords`, by
    ///         index), never inferred (Codex #2206 r5, r6).
    struct ReconciliationEntry {
        bytes32 key;
        bool retiredEnvelope;
        uint64 era;
        uint64 landedAt;
        uint256 freshCredit;
        uint256 recycledCredit;
    }

    /// @notice #1566 closure 2 cutover PR 2 (Codex #2206 r5, r6) — an entry's
    ///         RECORD on one side of a reconciliation queue, at the entry's own
    ///         position (its log index — the immutable classification order):
    ///         `amount` of its credit on that side, of which `spent` has been
    ///         taken by the pool's outflows and `charged` of that by the side's
    ///         own charge (fresh `paid`; recycled consumption) — the part the
    ///         other side may inherit as a debit. An inherited debit arrives
    ///         spent and charged; credit a correction moves unspent arrives
    ///         free — both at the entry's own position, so the order the
    ///         design fixes is kept and a frontier may move back to it.
    struct SideRecord {
        uint128 amount;
        uint128 spent;
        uint128 charged;
    }

    /// @notice An entry's absorbed record: fresh credit the standing deficit
    ///         absorbed into restitution at credit, of which `released` has
    ///         left the restitution row — each released part re-entering the
    ///         entry's own fresh record.
    struct AbsorbedRecord {
        uint128 amount;
        uint128 released;
    }

    /// @notice A pending take of a queue (Codex #2206 r6): what an outflow
    ///         recorded but a bounded walk has not yet written into the
    ///         records at the frontier — `kind` bits: 1 = charged (paid /
    ///         consumption), 2 = a restitution release, 4 = released to live.
    ///         Hot outflows walk a bounded number of entries and leave the
    ///         rest here, in order; anyone may advance the queue, and a
    ///         correction requires it drained.
    struct PendingTake {
        uint128 amount;
        uint8 kind;
    }

    /// @notice RETIRED (#2910) — the layout of the bootstrap envelope record
    ///         (#1566 closure 2 cutover PR 2), kept only so the retired
    ///         `retiredLegacyEnvelopes` slot keeps its recorded shape. Nothing
    ///         reads or writes it.
    struct RetiredLegacyEnvelope {
        uint64 importedAt;
        uint256 rawUncounted;
        uint256 holderUncounted;
        uint256 diamondReserved;
        uint256 returnedCumulative;
        uint256 netTotal;
        uint256 relocatedRecycled;
        uint256 replacedFresh;
        uint256 replacedRecycled;
        uint256 writtenDown;
        uint256 entryIndex;
    }

    /// @notice #1434 P2-w2 — one zeroed day's compensation state on a
    ///         mirror. The per-side pools are the day's payable compensated
    ///         obligation (credited by the §2.2 ingress, sized by the
    ///         authenticated per-side wire amounts); w3's repricing prices
    ///         claims from them. `provisional` marks the unstamped-arrival
    ///         case (§2.2 case b): the compensation OVERTOOK the day's V3
    ///         broadcast, so `provisionalEra` records the payload's
    ///         authenticated remitter as the assumed era — the V3 arrival
    ///         later CONFIRMS it in place (matching deployment) or DEMOTES
    ///         the whole credit to the stranded-recovery reservation
    ///         (mismatch: the confirmed era's state governs). Until then its
    ///         value is HELD APART (#2459 r5, `provisionalHeld`): counted by
    ///         neither side of the funding ledger and backing nothing, so no
    ///         era move ever carries it and a demotion takes back exactly it.
    struct DayCompensation {
        uint128 lenderPool18;
        uint128 borrowerPool18;
        // What this day's credits added to `rewardBudgetArmedFreshReceived`
        // — stored, not recomputed. A provisional credit adds nothing until
        // its confirmation counts it (#2459 r5), so a demotion has nothing
        // counted to unwind.
        uint128 armedFreshCounted;
        // The ACTUAL credited delivery total (#1634 r3): the per-side pools
        // each floor when a fee-on-transfer delivery scales, so their sum
        // can sit a wei below what physically arrived and was counted — a
        // demotion reserves THIS figure, wholesale, never the pool sum.
        uint128 creditedAmount;
        bool compensated;
        bool provisional;
        address provisionalEra;
        // The crediting receipt's id — with `provisionalEra` (= the
        // payload's authenticated remitter) it reconstructs the receipt
        // key a demotion records the quarantine under.
        uint256 remitId;
        // #2459 r5, appended — the provisional credit's value HELD APART until
        // the broadcast settles it, and where: the custody `Provisional` row
        // (`provisionalHeldInCustody`) or, for a hold made before custody
        // activation, the Diamond. Zero once confirmed (counted) or demoted.
        uint128 provisionalHeld;
        bool provisionalHeldInCustody;
    }

    /// @notice #1434 P2-w1 — one day's frozen lapse clock (design §1.1's
    ///         `dayFinalizedAt[d]` / `dayLapseScheduleVersion[d]` plus the
    ///         inline schedule parameters, packed into a single slot).
    /// @dev    Written once at Base finalization; installed on a mirror only
    ///         from an authenticated V3 broadcast. The schedule parameters
    ///         are duplicated INLINE per day (design §1.2 grants the
    ///         implementer this pick over a mirror-side version table): both
    ///         sides then derive the same expiry from the same frozen words,
    ///         with no first-appearance tracking and no cross-packet table
    ///         consistency to defend. 64+32+64+64 = 224 bits — one slot.
    struct DayLapseClock {
        uint64 finalizedAt;
        uint32 scheduleVersion;
        uint64 lapseWindowSeconds;
        uint64 dispatchCutoffGap;
    }

    /// @notice #2619 — the finalization's own record of the chains it
    ///         zeroed for one day.
    /// @dev    `recorded` is set by every finalization that writes the record,
    ///         including one that zeroed nothing, so a reader can tell "this
    ///         finalization zeroed no chain" from "this day was finalized by
    ///         code that kept no record" (a Diamond upgraded across #2619,
    ///         #2645 r2). `zeroed` is in expected-source-list order.
    struct DayFinalizationRecord {
        bool recorded;
        uint32[] zeroed;
    }

    /// @notice #1434 P2-w1 (R5) — one lapse-schedule version's parameter
    ///         pair. Stored under its version number, append-only.
    struct LapseScheduleParams {
        uint64 lapseWindowSeconds;
        uint64 dispatchCutoffGap;
    }

    /// @notice #1568 C2 Mode A — one planned-surplus repatriation
    ///         authorization (§3.6a constraint 5's terminal ledger entry).
    /// @dev    `status`: 0 none · 1 pending · 2 settled (return arrived and
    ///         closed it) · 3 released (authenticated cancellation ACK —
    ///         the ONLY release path; proven non-execution is not one, 5c).
    ///         Packed: status+chain+timestamp share a slot; amount takes the
    ///         second.
    struct RepatriationAuthorization {
        uint8 status;
        uint32 dstChainId;
        uint64 issuedAt;
        uint256 amount;
    }

    /// @notice #1222 M3 B2-a — a chain's funded recycled figures for one
    ///         armed day, stamped at finalization by the two-pass funding
    ///         resolution (governor §3.1 Phase B′ + completion-plan §M3).
    /// @dev `fundedLender`/`fundedBorrower` are the chain's per-side funded
    ///      recycled budgets (the binding caps at claim/remit);
    ///      `lenderHalfEquiv`/`borrowerHalfEquiv` are the global-equivalent
    ///      numerators (`fundedSide_c × globalSide / chainSide_c`, floor)
    ///      that make the existing per-side numerator/global-denominator
    ///      claim math yield exactly the funded budget on that chain.
    ///      `recycleConsume` — ON A MIRROR RECORD — is the capped-committable
    ///      share funded from that chain's OWN bucket (B2-b: the exact
    ///      figure Base books into `chainConsumedRecycled[c]` at
    ///      finalization and the mirror
    ///      RESERVES against its bucket at broadcast arrival, via
    ///      {LibVpfiRecycle.reserveMirrorCommit} — same number, both
    ///      ledgers; the remainder arrives via remittance). This line said
    ///      the mirror "debits from its bucket at broadcast arrival" until
    ///      #1349, which is the one thing that function is written NOT to
    ///      do: `consume` already runs at every claim on every chain, so an
    ///      arrival debit charges the same tokens twice, drains the bucket
    ///      to its floor and over-states this chain's availability to Base
    ///      (§2e.1). Reserve at arrival, debit at claim/remit.
    ///
    ///      ON THE BASE RECORD IT IS ZERO, and that is not a dust case —
    ///      `LibMeshFunding._stampOne` guards the local split with
    ///      `if (c.chainId != ctx.baseId)`, because Base's own slice comes
    ///      from the same bucket the GLOBAL reservation already governs.
    ///      So Base books nothing into `chainConsumedRecycled[Base]` and
    ///      returns its whole capped commit through `reservedBase`;
    ///      per-chain instruction books exist to track what a MIRROR holds,
    ///      and Base double-booking itself would corrupt the global
    ///      reservation and net its own bucket twice. This paragraph
    ///      described the mirror semantics as every chain's until #1349 —
    ///      an inspector reading the Base stamp would have read its zero as
    ///      "Base funded none of its own day" rather than "this field does
    ///      not apply here".
    ///      `keeperAllocate` carries the per-chain keeper allocation and is
    ///      LIVE since #1569 — sized on Base from the destination's reported
    ///      day inflow and capped by the headroom its local commit leaves.
    ///      This line said the field was 0-valued until a future resolution,
    ///      which was true until that landed and would now tell a reader the
    ///      wire field is dead. `freshLenderHalf`/`freshBorrowerHalf`
    ///      (B2-b append) are the per-side FRESH floors this chain prices
    ///      with — the global `scheduleFloor/2` on both sides until a
    ///      per-chain fresh trim mechanism exists (plan §M3: per-dest
    ///      per-side "whenever a fresh trim binds; global value otherwise").
    struct ChainDayFunding {
        uint256 fundedLender;
        uint256 fundedBorrower;
        uint256 lenderHalfEquiv;
        uint256 borrowerHalfEquiv;
        uint256 recycleConsume;
        uint256 keeperAllocate;
        bool stamped;
        uint256 freshLenderHalf;
        uint256 freshBorrowerHalf;
    }

    /// @notice #1222 M3 B2-c/B2-d1 — the Base-side per-`(day, chain)`
    ///         commitment state: has this mirror's day-`D` liability REPORT
    ///         landed (`complete` — the B2-d2 REMIT gate's input), and is its
    ///         ShareOfPool remittance blocked pending operator reconciliation
    ///         (`remitIneligible`).
    /// @dev B2-d1 retiming (design record §2b): the report always arrives
    ///      AFTER `finalizeDay(dayId)` (it prices from that finalize's own
    ///      outputs), so finalization readiness never consults `complete` —
    ///      what waits for it is the chain-day's remittance (B2-d2; a late
    ///      report delays, never zeroes). `remitIneligible` marks a chain
    ///      whose INTEREST contribution was ZEROED out of an armed day's
    ///      denominator (grace/force close over a missing report); cleared
    ///      only by operator reconciliation
    ///      (`RewardCommitmentFacet.reconcileCommitmentRemitEligibility`);
    ///      the actual funding vehicle for a zeroed chain is the B2-d2
    ///      evidenced manual path (an unbacked manual send before the
    ///      delivered-backing ledger would defeat it). Inert on a
    ///      single-chain deployment (no mirrors) and on every unarmed day.
    struct ChainDayCommitments {
        bool complete;
        bool remitIneligible;
        // ─── #1222 M3 B2-d1 — reported per-side day-D claimable liability ────
        // APPEND-ONLY (struct-in-mapping tail widening is layout-safe). The
        // mirror's commitment REPORT sets these alongside `complete`: the
        // per-ENTRY finest-split aggregate `Σ_covering-entries
        // min(perDay_e × Δ_D / 1e18, C_side)` (VPFI 1e18) — NO `paid`
        // subtraction and NO per-user/per-loan grouping (design record §2c:
        // the per-entry figure is invariant under post-report ownership
        // regrouping and never under-states the eventual per-user capped
        // claims). The B2-d2 ShareOfPool remittance clamp bounds each day's
        // remitted slice by `min(uncappedSlice, liability − remitted −
        // pending)`. 0 until reported.
        uint256 liabilityLender18;
        uint256 liabilityBorrower18;
    }

    /// @notice #1434 P2-w6 (§5.4 R6e, reshaped #1662 r1) — an imported
    ///         OLD-ERA outstanding compensation for a chain: the retired
    ///         deployment's receipt tuple, carried onto the rotated-in
    ///         deployment so its R6 gate cannot silently forget an
    ///         unresolved delivery.
    struct ImportedOutstanding {
        address oldRemitter;
        uint256 oldRemitId;
        // #1662 r6 — no parcel figures are carried: an imported
        //   settlement mints no re-dispatch capacity, so there is nothing
        //   for a fabricated figure to inflate. Rounds 4-5 carried them
        //   (operator-supplied, then read from the predecessor) to bound
        //   that mint; neither authenticates against a compromised ADMIN,
        //   who supplies the predecessor address as well.
    }

    /// @notice #1222 M3 B2-d2 — one reward-budget remittance's delivered-
    ///         backing reservation. Reserved (status = Pending) BEFORE the
    ///         CCIP dispatch under a Base-generated `remitId`; annotated with
    ///         the CCIP `messageId` right after `sendMessage` returns (§M3's
    ///         messageId binding — a message cannot carry its own id, so the
    ///         wire echoes `remitId` and the binding lives here).
    /// @dev `fresh`/`recycled` are the CLAMPED shares actually sent (what the
    ///      emission counters / bucket consumption recorded);
    ///      `armedFreshFull`/`recycledFull` are the PRE-clamp armed-day
    ///      totals whose outstanding commitments were retired/released at
    ///      send. A COMPENSATION reservation's release restores exactly
    ///      these, so a re-remit's retirement pairs off without drift; an
    ///      ordinary one's restores `recycledFull` only, because its day's
    ///      fresh commitment became the day's pool hold at its first part
    ///      (#918, Codex #2959 r3). `dayIds` is every day the
    ///      batch ACTED on (#918): the funded day's part, and each close-only
    ///      day that rode along — release re-opens them all. Since #918 an
    ///      ordinary reservation is ONE PART of its funded day: `fresh` /
    ///      `recycled` are that part, and `armedFreshFull` / `recycledFull`
    ///      the commitments that part retired: the day's whole fresh
    ///      commitment on its first part (none on a later one), and its own
    ///      recycled plus the day's recycled clamp residual when this part is
    ///      the one that retired it — see `RemitDayLedger.residualRemitId`.
    struct RemitReservation {
        uint32 dstChainId;
        // 0 = none, 1 = Pending (in flight), 2 = Acked (delivered,
        // finalized), 3 = Released (operator-evidenced never-will-execute).
        uint8 status;
        uint64 sentAt;
        bytes32 ccipMessageId;
        uint256 total;
        uint256 fresh;
        uint256 recycled;
        uint256 armedFreshFull;
        uint256 recycledFull;
        uint256[] dayIds;
        // #1434 P2-w4 (#1656 r1) — the DECLARED per-side split of a
        // COMPENSATION reservation (zero for ordinary batch remits): the
        // ACK reconciles `compFunded*` from declared down to received
        // using these, so a fee-on-transfer shortfall re-opens exactly
        // the supplemental headroom the short delivery left.
        uint256 declaredLender18;
        uint256 declaredBorrower18;
        // #1656 r3 - finalization was FORCED (operator-evidenced, no
        // received figure): the FIRST authentic ACK that later arrives
        // may still run the declared-to-received reconciliation exactly
        // once, then clears this.
        bool forcedFinalized;
        // #1434 P2-w5 (§4.2) - this reservation was funded from the
        // RECOVERY POSITION (uncharged re-dispatch): no 69M headroom was
        // charged at dispatch, so no path may ever "restore" headroom
        // for it; the R6d ceremony reads this to route a physical
        // recovery back to the position rather than the cap.
        bool fundedFromRecovery;
        // #1660 r3 - a CONSUMED acknowledgement (or its operator-forced
        // equivalent) settled this receipt: the delivered value entered
        // the mirror's compensated pools as claim backing. A consumed
        // receipt is NOT B1-recoverable - crediting a return against it
        // would reuse the original dispatch's cap lineage while the
        // consumed value still backs claims (a 69M bypass).
        bool consumedAcked;
        // #1660 r4 - the declared per-side contribution has been unwound
        // from `compFunded*` (by release OR by the B1 terminal-return
        // unwind - whichever ran first). One flag, both writers guarded:
        // a released reservation's late-returning message must not
        // subtract the same contribution twice and erase a replacement's
        // funding.
        bool declaredUnwound;
        // #1660 r5 - the ack specifically attested classification
        // QUARANTINED: the B1 return's eligibility evidence. Distinct
        // from the absence of `consumedAcked` - a non-consumed ack can
        // also describe a PROVISIONAL receipt that later confirms as
        // consumed, and only true quarantine is terminal mirror-side.
        bool quarantineAcked;
        // #1660 r9 - the classification-conflict claw ran for this
        // receipt (one-shot): the ack path is permissionlessly
        // re-presentable, and a replayed conflict must not repeatedly
        // move UNRELATED receipts' recovery credit into the overage
        // quarantine off the global position balance.
        bool conflictClawed;
        // #1566 closure 2 cutover PR 2 (Codex #2206 r5–r7) — what this
        // remit's consumption took of the CLASSIFIED recycled queue, and
        // EXACTLY which records it wrote and by how much (`entryIndex << 128
        // | amount`, in walk order), so a release reverses exactly its own
        // consumption on exactly those records — never another take's units
        // in a record the walk passed, never a backlog drained ahead of it
        // (Codex #2206 r7). Cleared by the release.
        uint256 classifiedTake;
        uint256[] classifiedTakes;
        /// @dev RETIRED — never written. It recorded that a reservation's own
        ///      wire carried its split, so the canonical chain could refuse a
        ///      split attestation for it; the attestation was removed with the
        ///      pre-d6 remit wires, every remittance now carries its split, and
        ///      nothing reads this. The slot stays so the struct's layout is
        ///      unchanged and an in-place refresh across this change stays
        ///      possible (the storage-layout guard, #1274).
        bool splitOnWire;
        /// @dev #1461, appended — the recycled share THIS reservation's release
        ///      recorded as stranded in transit (its actual reversal into
        ///      `recycleReleasedRemitStrandedCumulative`) and not yet resolved.
        ///      Resolved, once, by whichever settles the value's fate: a TRUSTED
        ///      late consumption (the mirror credited it), or the recovery
        ///      ceremony / terminal-loss record (each decrements it by what it
        ///      resolves). The two sides are exclusive — the ceremony and the loss
        ///      record are refused while consumption is trusted, and trust never
        ///      lapses once held (a quarantine stamp is refused after one).
        uint256 strandedRecycled;
        /// @dev #1452, appended — whether this reservation's recycled share is
        ///      booked in Base's per-destination delivered figures: 0 not yet,
        ///      1 under the operator's forced finalization (counted apart), 2
        ///      under the delivery's own consumed acknowledgement. Booked once,
        ///      at the first attested consumption; 1 → 2 moves it across.
        uint8 recycledBooked;
        /// @dev #2489 (Codex r2), appended — WHICH of `dayIds` this reservation
        ///      funded: bit `i` (word `i >> 8`, bit `i & 255`) is set when
        ///      `dayIds[i]` carried a non-zero slice, i.e. was listed on the wire.
        ///      Written once at dispatch and never cleared, so the funded day —
        ///      the day the wire carried — stays recoverable from the
        ///      reservation alone. The live per-day mark (`rewardBudgetRemitted`)
        ///      is not that record: a release deletes it for the days this
        ///      reservation closed, and a later remit of the same days rewrites
        ///      it. Base's release reads this to attribute the reservation's
        ///      part to its funded day (`LibRemitDayLedger.fundedDayIndex`).
        ///      Empty for a reservation with no acted day.
        uint256[] fundedDayBits;
        /// @dev RETIRED (#2910). Was whether `strandedRecycled` had been
        ///      written, so the #2489 history rule could stamp a reservation
        ///      released before that field existed on a Diamond upgraded in
        ///      place. On a fresh deploy a release writes `strandedRecycled`
        ///      in the same transaction that sets status 3, so status 3 alone
        ///      says the record is written. The field keeps its place and is
        ///      no longer read or written (it reads false).
        bool retiredStrandedStamped;
    }

    /// @notice #1222 M3 B2-d2 — a mirror's receipt record for one delivered
    ///         remittance, keyed by the echoed `remitId`. What
    ///         `sendRemitAck` reads — the ack content is mirror-computed
    ///         from this record, never caller-supplied.
    struct ReceivedRemit {
        uint32 srcChainId;
        uint64 receivedAt;
        uint256 amount;
        // Codex #1426 r3/r4 — the canonical Diamond that SENT the
        // remittance, taken from the remit PAYLOAD (Base embeds its own
        // address — immutable message data authenticated transitively by
        // the messenger allowlist), never from delivery-time channel
        // config. Remit ids restart per deployment, so the ack echoes this
        // and Base accepts only acks that name ITSELF — a stale-era
        // receipt can never finalize a same-numbered reservation on a
        // rotated deployment (receipts key by (remitter, remitId), so
        // different deployments' receipts co-exist).
        address remitter;
        // #1656 r8 - the arrival's CLASSIFICATION (0 = credited /
        //   consumed, 1 = quarantined into the stranded-recovery
        //   reservation, 2 = provisionally credited awaiting its era
        //   broadcast). The ACK wire carries `consumed = (this == 0)` so
        //   the R6 gate clears only on CONSUMPTION acks (SS5.1's ratified
        //   evidence) - a stranded delivery's clearing evidence is the w5
        //   return, never its own delivery ack. Updated by the confirm /
        //   demote hook when a provisional credit settles.
        uint8 classification;
        /// @dev #1566 closure 2 cutover PR 1 — the ingress stamp of the
        ///      packet that created this receipt (a receipt is delivered
        ///      once: a second packet under it is refused at the record), so
        ///      a later demotion or R4 return can find the packet's record.
        ///      Zero for a receipt that predates the stamp. Appended.
        bytes32 packetHash;
    }

    /// @notice Governor PR-3b (#1217 §3.1) — the per-day pool composition
    ///         stamped at finalization.
    /// @dev `scheduleFloor` = min(schedule, freshAvailable);
    ///      `recycledBudget` = schedule==0 ? 0 : min(fundable, Ā×(1−m));
    ///      `dailyPool` = the sum. uint128 is ample (daily pools are
    ///      ~2e22 wei). `aBarAtFinalize` records the trailing absorption
    ///      average the recycled term was sized from (transparency +
    ///      #1218 metrics).
    struct DayPoolStamp {
        uint128 scheduleFloor;
        uint128 recycledBudget;
        uint128 aBarAtFinalize;
        uint16 marginBpsAtFinalize;
        bool stamped;
    }

    /// @notice #393 v1-b — the originating intent of a `matchIntent` loan,
    ///         recorded per loanId so the exposure-release keys off the SIGNER's
    ///         intent, not the (sale-mutable) current lender, and releases the
    ///         ORIGINAL fill amount (`amount`) — not `loan.principal`, which a
    ///         partial repayment reduces (otherwise the partial-repaid slice
    ///         would stay permanently counted against the cap).
    struct IntentOrigin {
        address owner;
        address lendingAsset;
        address collateralAsset;
        uint256 amount;
        // #3626 — the slot the loan was filled from: the roll returns the
        // proceeds there and the exposure release decrements that slot.
        uint8 slot;
    }

    /// @notice T-092 — per-loan borrower-side refinance caps.
    /// @dev Storage occupant for `autoRefinanceCaps[loanId]` and
    ///      `defaultAutoRefinanceCaps[user]`. `setter` is recorded so
    ///      the reader can return enabled=false when the position NFT
    ///      has changed hands since the cap was set (per-loan slots
    ///      only — `defaultAutoRefinanceCaps[user]` ignores it).
    struct AutoRefinanceCaps {
        bool enabled;        // borrower opted this loan into auto-refinance
        uint16 maxRateBps;   // ceiling on the new offer's interest rate; 0 is a literal cap meaning "only 0% refinance is permitted" (NOT "any rate")
        uint64 maxNewExpiry; // ceiling on the new loan's end time (unix)
        address setter;      // who set this; reader fences caps when NFT has transferred
    }

    /// @notice T-092 — per-loan per-side extend caps. Lender's and
    ///         borrower's caps are stored separately; the executor
    ///         requires the keeper to pick terms inside BOTH.
    struct AutoExtendCaps {
        bool enabled;
        uint16 minRateBps;   // borrower stores a max; lender stores a min — the executor enforces minLender ≤ newRate ≤ maxBorrower
        uint16 maxRateBps;   //
        uint64 maxNewExpiry; // both sides store an outer bound; executor picks min(both)
        address setter;      // same NFT-transfer-staleness fence as AutoRefinanceCaps
        // #3649 — borrower side only: the largest added initiation fee an
        // extension may charge the borrower-position holder, in the lending
        // asset. 0 admits only an extension that adds no fee. The lender
        // side stores 0 and it is not read.
        uint256 maxExtensionFee;
    }

    /// @notice #407 (2026-06-12) — vault encumbrance record. One row per
    ///         lien (per loan's collateral; per offer's locked principal).
    ///         Read by `VaultFactoryFacet.vaultWithdrawERC20`'s guard
    ///         via the `encumbered[user][asset][tokenId]` aggregate,
    ///         and by per-loan / per-offer view selectors for the
    ///         dapp's "exact collateral / principal backing this
    ///         position" surface.
    ///
    ///         `released = true` rows MAY remain in storage as
    ///         tombstones (cheaper than `delete`) but MUST be ignored
    ///         by every consumer; the aggregate is the only
    ///         authoritative source for "free balance".
    ///
    /// @dev    Asset-type encoding (see `PerLoanCollateralLien.md` §3.5):
    ///         - ERC20:   `(asset, tokenId=0, amount)`
    ///         - ERC721:  `(asset, tokenId, amount=1)`
    ///         - ERC1155: `(asset, tokenId, quantity)`
    struct Encumbrance {
        address user;       // vault owner — the side whose vault is locked
        address asset;      // ERC20 / ERC721 / ERC1155 contract
        uint256 tokenId;    // 0 for ERC20; tokenId for ERC721 / ERC1155
        uint256 amount;     // ERC20 amount or ERC1155 quantity (1 for ERC721)
        AssetType assetType;
        bool released;      // tombstone marker — already released, ignore
    }

    /// @notice #4537 part B — a basket's lien as the Diamond records it: the
    ///         vault owner whose legs it locks, whether it has ended, and what
    ///         it holds of each leg, in the basket's leg order (the assets are
    ///         the basket's leg record's, fixed at opening). The vault keeps
    ///         the same lien as one row naming every leg
    ///         (`LibVaultLienTypes.Leg`).
    struct BasketLien {
        address user;
        bool released;
        /// @dev Set once by the close-out's split: the legs now hold only
        ///      what the split recorded, the lender holder's slices and a
        ///      flagged borrower's held rest, each waiting for its own
        ///      side's claim. Only a claim's hand-over of a recorded item, to
        ///      its own side's holder and never past the record, may lower
        ///      them; nothing else touches the lien.
        bool split;
        uint256[3] amounts;
    }

    /// @notice T-087 Sub 3.B — per-buyback-order state.
    /// @param token       Source asset being swapped into VPFI.
    /// @param amountIn    Amount of `token` reserved out of
    ///                    `baseBuybackBudget`.
    /// @param minVpfiOut  Codex Sub 3.B round-3 P1 #1 — VPFI floor
    ///                    the fill must clear. Operator pins this
    ///                    from the off-chain quote; the
    ///                    `postInteractionImpl` reverts if the
    ///                    delivered VPFI delta is below this slot.
    /// @param expiresAt   Unix-seconds deadline after which anyone
    ///                    can call `expireBuyback(orderHash)` to roll
    ///                    the reservation back into the budget.
    /// @param status      Lifecycle marker — Pending / Filled /
    ///                    Expired. Used to prevent double-fills +
    ///                    double-expires.
    struct BuybackOrderInfo {
        address token;       // slot 0: 20 bytes
        uint96 amountIn;     // slot 0: 12 bytes  (up to ~7.9e28 raw units)
        uint128 minVpfiOut;  // slot 1: 16 bytes  (up to ~3.4e38 raw VPFI units)
        uint64 expiresAt;    // slot 1: 8 bytes
        uint8 status;        // slot 1: 1 byte
    }

    /// @dev T-087 Sub 3.B — buyback-order status enum values. Kept
    ///      as bare constants (not an enum) so we can compare in
    ///      assembly + match storage layout exactly.
    uint8 internal constant BUYBACK_ORDER_STATUS_NONE    = 0;
    uint8 internal constant BUYBACK_ORDER_STATUS_PENDING = 1;
    uint8 internal constant BUYBACK_ORDER_STATUS_FILLED  = 2;
    uint8 internal constant BUYBACK_ORDER_STATUS_EXPIRED = 3;

    /// @dev T-087 Sub 3.B — order-kind discriminators stamped into
    ///      `s.orderHashKind` at commit time + cleared at terminal.
    ///      Keccak-of-purpose; never re-used.
    bytes32 internal constant ORDER_KIND_SWAP_TO_REPAY =
        keccak256("vaipakam.intent.kind.swap-to-repay");
    bytes32 internal constant ORDER_KIND_BUYBACK =
        keccak256("vaipakam.intent.kind.buyback");

    /// @dev One entry of the treasury-conversion target allocation
    ///      (T-600). `convertTreasuryAsset` splits the input balance
    ///      across the configured list pro-rata to `bps`; the BPS of
    ///      all entries sum to exactly 10000. Fully governance-set —
    ///      `ConfigFacet.setTreasuryConvertTargets` replaces the whole
    ///      list atomically, so add / remove / reweight is one call and
    ///      the sum invariant is never transiently broken.
    struct TreasuryConvertTarget {
        address asset; // the reserve asset this leg converts into
        uint16 bps;    // its share of each conversion, in basis points
    }

    /// @dev Founder / contributor salary stream (T-600 `PayrollFacet`).
    ///      A continuous per-second accrual paid out of treasury funds:
    ///        accrued = accruedAtAnchor
    ///                  + (paused ? 0 : (now - lastRateChangeAt) * ratePerSecond)
    ///        withdrawable = min(accrued, funded) - withdrawn
    ///      Clamping the payout to `funded` is what makes the stream a
    ///      SALARY — it dries up unless governance tops it up via
    ///      `fundPayrollStream` — rather than a perpetual claim on
    ///      protocol revenue.
    struct PayrollStream {
        address beneficiary;      // the only address that may withdraw
        address asset;            // ERC-20 paid out (WETH / a stablecoin)
        uint256 ratePerSecond;    // accrual rate, asset-wei per second
        uint256 funded;           // cumulative governance top-ups
        uint256 withdrawn;        // cumulative amount withdrawn
        uint256 accruedAtAnchor;  // accrual already settled up to the anchor
        uint64 lastRateChangeAt;  // anchor timestamp for the live accrual
        bool paused;              // accrual frozen while true
        bool exists;              // true once created — distinguishes a zeroed slot
    }

    /// @dev Cached tier-LTV reading. Updated permissionlessly via
    ///      `OracleFacet.refreshTierLtvCache()`. Stale-detection (soft +
    ///      hard TTL) drives the fallback semantics at loan init.
    struct TierLtvCacheEntry {
        uint16 ltvBps;            // 0 ⇒ never-refreshed
        uint64 lastRefreshedAt;   // unix seconds; 0 ⇒ never-refreshed
    }

    /// @dev Phase 7 of AutonomousLtvAndOracleFallback.md — per-tier
    ///      ceiling and haircut, governance-configurable so the
    ///      protocol can adjust risk tolerance over time (Aave-style)
    ///      without redeploying. Three uint16 fields = 48 bits per
    ///      tier × 3 tiers = 144 bits → all three entries pack into
    ///      a single storage slot via the mapping value layout.
    ///
    ///      A zero `ceilBps` is the indicator "never configured" and
    ///      the read accessors fall through to the library constants
    ///      (`TIER1/2/3_LTV_CEIL_BPS` / `_HAIRCUT_BPS`). Governance
    ///      overrides every tier's ceiling and haircut at once via
    ///      `ConfigFacet.setTierLtvParams` (atomic, ADMIN_ROLE).
    ///
    ///      #3547 — `retiredFloorBps` was the lower edge of the tier's
    ///      safety box, below which a peer reading was rejected. The
    ///      owner decision of 2026-11-11 honours such a reading, so the
    ///      floor governs nothing: it is no longer written or read, and
    ///      the slot keeps its place. Do not reuse it.
    struct TierLtvParams {
        uint16 retiredFloorBps;
        uint16 ceilBps;
        uint16 haircutBps;
    }

    /// @dev #3851: retired. The layout of the retired match-figures slot,
    ///      kept so the slots after it keep their place. Nothing writes or
    ///      reads it; the match's figures travel in `LibCarried.Fill`.
    struct RetiredMatchOverride {
        uint256 amount;
        uint256 rateBps;
        uint256 collateralAmount;
        address counterparty;
        address matcher;
        bool active;
        bool rateFromLink;
    }


    // ─── Setter range audit (2026-05-02) — bounds for governance-tunable
    //     parameters that previously had no min/max. The shared
    //     `ParameterOutOfRange(name, value, min, max)` error in
    //     {IVaipakamErrors} is the load-bearing guard; even a
    //     compromised governance multisig cannot push these values
    //     beyond the policy range without a contract upgrade.

    /// @dev Bounds for {setRewardGraceSeconds}. Previous setter had
    ///      no bounds. Min 5 min so a transient outage can't be
    ///      confused with a real grace; max 30 days so the grace
    ///      window can't be set to "indefinite" (defeats the purpose).
    uint64 internal constant REWARD_GRACE_MIN_SECONDS = 300;
    uint64 internal constant REWARD_GRACE_MAX_SECONDS = 30 days;

    /// @dev Bounds for {setInteractionCapVpfiPerEth}. The setter's
    ///      `value` is "whole VPFI per ETH of eligible interest"
    ///      (NOT 1e18-scaled; spec default is `500`). Previously
    ///      unbounded — a compromised admin could push to absurd
    ///      ratios. Min 1 VPFI/ETH (effectively shuts down rewards
    ///      without flipping the disable sentinel); max 1,000,000
    ///      VPFI/ETH (above any realistic interaction-rate spec).
    ///      The two intentional sentinels documented on the setter
    ///      (`0` = reset-to-default, `type(uint256).max` = disable
    ///      cap emergency knob) are preserved as escape paths.
    uint256 internal constant INTERACTION_CAP_VPFI_PER_ETH_MIN = 1;
    uint256 internal constant INTERACTION_CAP_VPFI_PER_ETH_MAX = 1_000_000;

    /// @dev Bounds for {RiskFacet.updateRiskParams.loanInitMaxLtvBps}. Min
    ///      10% — `maxLtv = 1` would effectively disable borrowing
    ///      for the asset. Upper bound stays at BASIS_POINTS via
    ///      the existing inline check.
    uint16 internal constant RISK_PARAMS_MAX_LTV_BPS_MIN = 1000;

    // NOTE: `RISK_PARAMS_LIQ_THRESHOLD_BPS_MIN` retired in PR2 of the
    //   internal-match work — the per-asset `RiskParams.liqThresholdBps`
    //   it gated no longer exists. Liquidation threshold is now
    //   per-tier; bounds live on `MIN_TIER_LIQUIDATION_LTV_BPS` /
    //   `MAX_TIER_LIQUIDATION_LTV_BPS` and are enforced by
    //   `ConfigFacet.setTierLiquidationLtvBps`.


    /// @dev Bounds for {ProfileFacet.updateKYCThresholds}. The
    ///      existing inline check enforces `tier0 < tier1`;
    ///      these bounds prevent governance from setting absurdly
    ///      low or high USD thresholds (denominated in 1e18).
    ///      KYC is OFF on the retail deploy (per CLAUDE.md), so
    ///      these bounds are belt-and-suspenders rather than
    ///      load-bearing on retail; on the industrial fork they
    ///      cap the tunable to a credible per-tier USD window.
    uint256 internal constant KYC_THRESHOLD_NUMERAIRE_MIN_FLOOR = 100e18; // $100
    uint256 internal constant KYC_THRESHOLD_NUMERAIRE_MAX_CEIL = 1_000_000e18; // $1M

    uint256 internal constant MAX_APPROVED_KEEPERS = 5;
    /// @dev #4325 — a user's keeper list may hold stopped addresses beyond
    ///      the live cap (a stop does not remove the user's own entry), but
    ///      never more than this many entries in all, so every walk of the
    ///      list stays bounded.
    uint256 internal constant MAX_KEEPER_LIST_ENTRIES = 2 * MAX_APPROVED_KEEPERS;

    // ─── Phase 6: Keeper action bitmask constants ────────────────────────────
    // Each keeper carries a `uint16` bitmask of actions they're authorised to
    // drive for a given NFT holder. Bits are OR'd together; up to 16 actions
    // (2 defined today: bits 6 and 8; bits 0–5 and 7 retired, bits 9–15 spare). The constants are `uint16` to match
    // the `approvedKeeperActions[user][keeper]` storage type. The container was
    // widened from `uint8` in #1221 (E-4/E-10 prereq): the original 8 bits
    // filled the byte, so adding a 9th action would otherwise force a storage +
    // ABI break. With the container already `uint16`, a new action is a pure
    // logic change — define its `1 << N` constant, OR it into
    // `KEEPER_ACTION_ALL`, and add the executor's `requireKeeperFor` check. No
    // storage migration (mapping values are one-per-slot, right-aligned, so a
    // value written as `uint8` reads back identically as `uint16`).
    // Bits 0–3 (0x01 COMPLETE_LOAN_SALE, 0x02 COMPLETE_OFFSET,
    // 0x04 INIT_EARLY_WITHDRAW, 0x08 INIT_PRECLOSE) are retired. K1 made the
    // early close (direct close, obligation handover, offset) the borrower
    // position holder's own and removed the external `completeOffset`; K2
    // (#3790) made the listing the lender position holder's own and removed the
    // external `completeLoanSale`, so none of the four has a reader left. They
    // are outside `KEEPER_ACTION_ALL`, so granting any of them reverts.
    // Bit 4 (0x10) was `KEEPER_ACTION_REFINANCE`, the delegation a keeper
    // needed to complete a refinance after the fact. #3042 retired that
    // completion: every refinance now completes inside the accept of its
    // tagged offer, where the caller is the Diamond itself, so the bit had no
    // reader left. It is outside `KEEPER_ACTION_ALL`, so granting it reverts.
    // Bit 5 (0x20) was `KEEPER_ACTION_EXTEND` and bit 7 (0x80)
    // `KEEPER_ACTION_AUTO_ROLL`. K3 (#3934) made the in-place extension open
    // to anyone, by rule (stopped for automated runs only by
    // `cfgAutoExtendEnabled`), and opened an Auto-lend slot's roll and
    // held-payment re-commit to anyone while the slot's "lend again what
    // comes back" setting is on (the owner always). Neither bit has a reader
    // left; both are outside `KEEPER_ACTION_ALL`, so granting either reverts.
    /// @dev #393 v1-c — authorize a solver to fill the principal owner's
    ///      standing lending INTENT (`OfferMatchIntentFacet.matchIntent`) when that
    ///      intent is set `requiresKeeperAuth`. PRE-loan / principal-keyed (the
    ///      loan doesn't exist at fill time), so it is checked via
    ///      `LibAuth.requireKeeperForPrincipal`, not the loan-keyed
    ///      `requireKeeperFor`. An un-opted intent stays openly fillable.
    uint16 internal constant KEEPER_ACTION_SIGNED_FILL = 1 << 6; // 0x40
    /// @dev All DEFINED actions — convenience for "grant everything" UX
    ///      flows, and the validation bound in
    ///      `ProfileFacet._requireValidKeeperActions`. T-092 Phase 3 (#503)
    ///      widened this from 0x1F to 0x3F at the same time the
    ///      `extendLoanInPlace` executor landed; #393 v1-c widened it 0x3F →
    ///      0x7F with SIGNED_FILL; #393 v1-d.2 widened it 0x7F → 0xFF with
    ///      AUTO_ROLL. #3042 then retired bit 4 (REFINANCE), leaving 0xEF; #3088
    ///      added LOCK_VAULT (0x1EF); K1 / K2 (#3790) retired bits 0–3,
    ///      leaving 0x1E0; K3 (#3934) retired bits 5 (EXTEND) and 7
    ///      (AUTO_ROLL), leaving 0x140. The
    ///      container is now uint16 (#1221); a bit 8–15 action, when defined,
    ///      is OR'd in here.
    /// @dev Protected account mode — the one delegation that may LOCK the
    ///      principal's protected account (`ProtectedAccountFacet.lockVaultFor`),
    ///      so a keeper acting on a linked chat's LOCK command can freeze an
    ///      account whose owner key may be stolen. Locking only stops movement;
    ///      no entry accepts this bit for an unlock or for any payout.
    ///      Principal-keyed, checked via `requireKeeperForPrincipal`.
    uint16 internal constant KEEPER_ACTION_LOCK_VAULT = 1 << 8; // 0x100
    uint16 internal constant KEEPER_ACTION_ALL = 0x140;

    /**
     * @notice Retrieves the Vaipakam storage slot.
     * @dev Uses assembly to load the struct at the predefined position.
     *      Used by all facets to access shared state.
     * @return s The Storage struct.
     */
    /// @notice PRC-533 — whether `loan` is a PRICED loan: both its assets
    ///         were recorded liquid when it opened, and it lends and pledges
    ///         ERC-20s. The one reading of a loan's standing for the pledged
    ///         total (PRC-630, PRC-637) and the exposure limit (PRC-540):
    ///         only a priced loan's collateral lien counts, and only a priced
    ///         loan's opening is asked the limit. The record is fixed at
    ///         opening, so a lien counted when made is counted when released.
    function loanPriced(Loan storage loan) internal view returns (bool) {
        return loan.principalLiquidity == LiquidityStatus.Liquid
            && loan.collateralLiquidity == LiquidityStatus.Liquid
            && loan.assetType == AssetType.ERC20
            // #4537 part B — a basket pledges only liquid, priced ERC-20
            // legs (its shape rule), each counted in its own asset's total.
            && (LibLoanCollateral.isBasket(loan) || LibLoanCollateral.assetType(loan) == AssetType.ERC20);
    }

    function storageSlot() internal pure returns (Storage storage s) {
        bytes32 position = VANGKI_STORAGE_POSITION;
        assembly {
            s.slot := position
        }
    }

    /// @dev Writes `user`'s ISO country code into shared storage. No
    ///      validation of the string here — the calling facet (ProfileFacet)
    ///      enforces length / normalization.
    /// @param user    Address whose country code to set.
    /// @param country ISO-3166 country code.
    function setUserCountry(address user, string memory country) internal {
        Storage storage s = storageSlot();
        s.userCountry[user] = country;
    }

    /// @dev Returns the KYC Tier-0 threshold in NUMERAIRE-units (1e18-
    ///      scaled). After Numeraire generalization (b1), `OracleFacet.getAssetPrice`
    ///      returns numeraire-quoted prices directly, so comparison
    ///      sites (`OfferFacet`, `RiskFacet`, `DefaultedFacet`) compute
    ///      `valueNumeraire` and compare against this return value
    ///      numeraire-vs-numeraire. The boundary conversion that lived
    ///      here under Phase 2 is removed — the numeraire abstraction
    ///      moved up to the oracle layer.
    function getKycTier0Threshold() internal view returns (uint256 threshold) {
        uint256 v = storageSlot().kycTier0ThresholdNumeraire;
        return v == 0 ? KYC_TIER0_THRESHOLD_NUMERAIRE : v;
    }

    /// @dev Returns the KYC Tier-1 threshold in NUMERAIRE-units (1e18-
    ///      scaled). Same shape as Tier-0 above. Numeraire generalization (b1).
    function getKycTier1Threshold() internal view returns (uint256 threshold) {
        uint256 v = storageSlot().kycTier1ThresholdNumeraire;
        return v == 0 ? KYC_TIER1_THRESHOLD_NUMERAIRE : v;
    }

    /// @dev Returns the effective per-user daily interaction-reward cap
    ///      (whole VPFI per 1 ETH of eligible interest). Falls back to
    ///      {INTERACTION_CAP_DEFAULT_VPFI_PER_ETH} when the admin override
    ///      is unset. A governance-stored `type(uint256).max` disables the
    ///      cap entirely (claim math short-circuits on that sentinel).
    /// @return cap Whole VPFI per 1 ETH ratio used to size the per-user
    ///             per-side per-day payout ceiling.
    function getInteractionCapVpfiPerEth() internal view returns (uint256 cap) {
        uint256 v = storageSlot().interactionCapVpfiPerEth;
        return v == 0 ? INTERACTION_CAP_DEFAULT_VPFI_PER_ETH : v;
    }

    // ─── ProtocolConfig getters (zero ⇒ constant default) ────────────
    // Every call site that previously referenced a `LibVaipakam.*_BPS`
    // constant should now route through one of these helpers so that
    // {ConfigFacet} can tune the value at runtime. Keep these in sync
    // with the `ProtocolConfig` struct layout above.

    function cfgTreasuryFeeBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.treasuryFeeBps;
        return v == 0 ? TREASURY_FEE_BPS : uint256(v);
    }

    /// @dev #4226 — the opening fee's first-period rate in force (the rate a
    ///      loan of the first period's full length pays). Kept as the one
    ///      read of the "base rate" for the views and the Full tariff's C*.
    function cfgLoanInitiationFeeBps() internal view returns (uint256) {
        LifTermConfig storage c = storageSlot().lifTermCfg;
        return c.set ? uint256(c.firstPeriodBps) : LIF_FIRST_PERIOD_BPS_DEFAULT;
    }

    function cfgLiquidationHandlingFeeBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.liquidationHandlingFeeBps;
        return v == 0 ? LIQUIDATION_HANDLING_FEE_BPS : uint256(v);
    }

    function cfgMaxLiquidationSlippageBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.maxLiquidationSlippageBps;
        return v == 0 ? MAX_LIQUIDATION_SLIPPAGE_BPS : uint256(v);
    }

    /// @notice Maximum slippage (BPS) the borrower-initiated
    ///         {SwapToRepayFacet} swap may realize. Sibling to
    ///         {cfgMaxLiquidationSlippageBps} with a tighter default
    ///         (300 vs. 600) — the borrower is not on an adversarial
    ///         clock and can wait for better price action.
    function cfgMaxSwapToRepaySlippageBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.maxSwapToRepaySlippageBps;
        return v == 0 ? MAX_SWAP_TO_REPAY_SLIPPAGE_BPS : uint256(v);
    }

    function cfgMaxLiquidatorIncentiveBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.maxLiquidatorIncentiveBps;
        return v == 0 ? MAX_LIQUIDATOR_INCENTIVE_BPS : uint256(v);
    }

    function cfgVolatilityLtvThresholdBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.volatilityLtvThresholdBps;
        return v == 0 ? VOLATILITY_LTV_THRESHOLD_BPS : uint256(v);
    }

    function cfgRentalBufferBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.rentalBufferBps;
        return v == 0 ? RENTAL_BUFFER_BPS : uint256(v);
    }

    /// @dev Effective platform-retained recycling margin (bps). `0` ⇒
    ///      {RECYCLE_MARGIN_DEFAULT_BPS}. The governor reads this once per
    ///      finalized day and stamps it, so a mid-day retune never rewrites
    ///      an already-finalized day (design §3.2).
    function cfgRecycleMarginBps() internal view returns (uint256) {
        uint16 v = storageSlot().recycleMarginBps;
        return v == 0 ? uint256(RECYCLE_MARGIN_DEFAULT_BPS) : uint256(v);
    }

    /// @dev #1347 (M2 PR-5a/5b) — effective Full-tariff coefficient `K`
    ///      (VPFI-1e18 per 1.0 numeraire-unit of list LIF per year). `0` ⇒
    ///      {TARIFF_K_PER_LIF_YEAR_DEFAULT}. This is the LIF·year successor to the
    ///      ETH·day knob, which was never wired and is removed (#1956;
    ///      formula doc §F4, rev 14+).
    function cfgTariffKPerLifYear() internal view returns (uint256) {
        uint256 v = storageSlot().tariffKPerLifYear;
        return v == 0 ? TARIFF_K_PER_LIF_YEAR_DEFAULT : v;
    }

    /// @dev #1353 (M2 PR-5c) — effective reward-cap haircut `m_reward` (BPS).
    ///      `0` ⇒ {REWARD_HAIRCUT_DEFAULT_BPS} (200). This is read ONLY at loan
    ///      open (stamped into `FeeEntitlement.rewardHaircutBpsAtOpen`); the
    ///      loan-side reward cap is then priced from the stamp, never live, so a
    ///      governance retune can't rewrite an open loan's reward ceiling.
    function cfgRewardHaircutBps() internal view returns (uint256) {
        uint16 v = storageSlot().rewardHaircutBps;
        return v == 0 ? uint256(REWARD_HAIRCUT_DEFAULT_BPS) : uint256(v);
    }

    /// @dev #1351 (M2 PR-2) — the D1 share-of-pool cap in BPS. A
    ///      never-configured `0` maps to {USER_SIDE_SHARE_CAP_DEFAULT_BPS}
    ///      (2000). Unlike {cfgRewardHaircutBps}, `0` is NOT a valid configured
    ///      value here — the setter's lower bound is
    ///      {USER_SIDE_SHARE_CAP_MIN_BPS}, so a stored `0` unambiguously means
    ///      "never configured" and can never be confused with a deliberate
    ///      zero-share policy (which would strand every claimant).
    ///
    ///      Read at FINALIZE only, to stamp the per-SIDE ceilings
    ///      `dayUserSideCapLenderVpfi18[d]` / `dayUserSideCapBorrowerVpfi18[d]`
    ///      (`LibInteractionRewards`). It used to say it stamps
    ///      `dayUserSideCapVpfi18[d]` — the single-value slot #1222 M3 B2-b
    ///      RETIRED in favour of that pair. Nothing writes the retired slot
    ///      any more, so the sentence pointed the one governance knob whose
    ///      blast radius is every claimant's ceiling at a mapping that is
    ///      now permanently zero. Days already finalized keep the `C` they
    ///      were stamped with, so a governance retune cannot retroactively
    ///      reprice a past day's ceiling.
    function cfgUserSideShareCapBps() internal view returns (uint256) {
        uint16 v = storageSlot().userSideShareCapBps;
        return v == 0 ? uint256(USER_SIDE_SHARE_CAP_DEFAULT_BPS) : uint256(v);
    }

    /// @dev #1347 (M2 PR-5a/5b) — whether the Full VPFI tariff is EFFECTIVELY
    ///      enabled. `false` (the post-deploy default) keeps the feature DARK:
    ///      every Full opt-in fails closed and no `C*` is pulled. No `0 ⇒ default`
    ///      sentinel — a bool defaults to `false`, which is exactly the safe
    ///      state.
    ///
    ///      The canonical-VPFI-chain requirement is folded into the EFFECTIVE
    ///      read, not just the {ConfigFacet.setFeeEntitlementEnabled} setter: a
    ///      `C*` absorbed on a mirror chain would strand in a mirror-local
    ///      recycle bucket the Base governor can't fund. Gating only the setter
    ///      would still arm Full if the stored bit were already true (an
    ///      in-place-refreshed mirror enabled before the gate) or if
    ///      `setCanonicalVPFIChain(false)` were later flipped. Every consumer
    ///      (`_fullTariffShouldRun`, `fullOptInConfirmed`, `resolveAndCharge`)
    ///      reads through here, so the invariant "Full never operates off the
    ///      canonical VPFI chain" holds regardless of stored/flag order (Codex
    ///      #1366 r4 P2).
    function cfgFeeEntitlementEnabled() internal view returns (bool) {
        Storage storage s = storageSlot();
        return s.feeEntitlementEnabled && s.isCanonicalVpfiChain;
    }

    /// @dev #1193 (Pass-2 D3) — the rental buffer BPS an offer FUNDED, read from
    ///      the create-time snapshot so a later `cfgRentalBufferBps()` governance
    ///      retune can't desync a cancel refund / Option-2 buffer reset from the
    ///      amount actually vaulted at create. `0` ⇒ legacy offer (snapshot did
    ///      not exist yet) → fall back to the live config, matching the
    ///      pre-#1193 behaviour for offers created before this field.
    function effectiveRentalBufferBps(Offer storage offer) internal view returns (uint256) {
        return rentalBufferBpsFrom(offer.rentalBufferBpsAtCreate);
    }

    /// @dev {effectiveRentalBufferBps} from the offer's create-time figure,
    ///      for an offer carried as a value (#3851).
    function rentalBufferBpsFrom(uint16 atCreate) internal view returns (uint256) {
        return atCreate == 0 ? cfgRentalBufferBps() : uint256(atCreate);
    }

    /// @dev Fallback-path split, with zero-is-default fall-through to the
    ///      compile-time constants. Callers at `initiateLoan` read these
    ///      once to snapshot onto the `Loan`; settlement (`LibFallback`)
    ///      reads from the loan's snapshot fields, not from here.
    function cfgFallbackLenderBonusBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.fallbackLenderBonusBps;
        return v == 0 ? FALLBACK_LENDER_BONUS_BPS : uint256(v);
    }

    function cfgFallbackTreasuryBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.fallbackTreasuryBps;
        return v == 0 ? FALLBACK_TREASURY_BPS : uint256(v);
    }

    /// @dev #4226 — the matcher's slice of the initiation fee charged, in
    ///      basis points, default resolved. Set through
    ///      `FeeLevelsFacet.setLifMatcherFeeBps`; zero is a rate.
    function cfgLifMatcherFeeBps() internal view returns (uint256) {
        FeeShareConfig storage c = storageSlot().feeShareCfg;
        return c.matcherSet ? uint256(c.matcherBps) : LIF_MATCHER_FEE_BPS;
    }

    /// @dev #4829 (PRM-133) — the lowest liquidity tier allowed in a basket
    ///      now, 1 (thinnest) to 3 (deepest); unset reads the deepest.
    function cfgBasketLowestTier() internal view returns (uint8) {
        uint8 v = storageSlot().basketLowestTier;
        return v == 0 ? BASKET_LOWEST_TIER_DEFAULT : v;
    }

    /// @dev #4537 A2 — the weakest-leg share in force, basis points.
    function cfgBasketWeakestLegShareBps() internal view returns (uint256) {
        uint16 v = storageSlot().basketWeakestLegShareBps;
        return v == 0 ? uint256(BASKET_WEAKEST_LEG_SHARE_BPS_DEFAULT) : uint256(v);
    }

    /// @dev Phase 2 liquidator hardening (item 2) — close-factor ceiling
    ///      for `RiskFacet.triggerPartialLiquidation`. Governance-tunable
    ///      via `ConfigFacet.setMaxPartialLiquidationCloseFactorBps`;
    ///      falls back to MAX_PARTIAL_LIQUIDATION_CLOSE_FACTOR_BPS_DEFAULT
    ///      (10_000 = 100%, no cap) when unset. Setter caps the configured
    ///      value at 10_000 — a partial fraction above 100% has no
    ///      semantic meaning (would swap more than the loan's remaining
    ///      collateral). Read once at the partial-liquidation entry point
    ///      to enforce `fractionBps ≤ cap`.
    /// @dev #4537 — the basket closing line as a 1e18 health factor
    ///      (0.90 by default); zero in storage reads as the default.
    function cfgBasketClosingLineHf() internal view returns (uint256) {
        uint16 v = storageSlot().basketClosingLineBps;
        return (v == 0 ? uint256(BASKET_CLOSING_LINE_BPS_DEFAULT) : uint256(v)) * HF_SCALE / BASIS_POINTS;
    }

    function cfgMaxPartialLiquidationCloseFactorBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.maxPartialLiquidationCloseFactorBps;
        return v == 0 ? MAX_PARTIAL_LIQUIDATION_CLOSE_FACTOR_BPS_DEFAULT : uint256(v);
    }

    /// @dev #395 — graduated partial-liquidation sizing (Approach A). All
    ///      three read `protocolCfg` with a `0 ⇒ library default` fallback;
    ///      `RiskFacet._assertPartialSizing` consumes them. Values are
    ///      range-clamped at the setter, so reads are trusted unconditionally.
    function cfgPartialLiqTargetHfCeilingBps() internal view returns (uint256) {
        uint16 v = storageSlot().partialLiqTargetHfCeilingBps;
        return v == 0 ? PARTIAL_LIQ_TARGET_HF_CEILING_BPS_DEFAULT : uint256(v);
    }

    function cfgPartialLiqDeepUnderwaterHfBps() internal view returns (uint256) {
        uint16 v = storageSlot().partialLiqDeepUnderwaterHfBps;
        return v == 0 ? PARTIAL_LIQ_DEEP_UNDERWATER_HF_BPS_DEFAULT : uint256(v);
    }

    /// @dev 0 ⇒ dust handling DISABLED (no default substitution) — see the
    ///      storage-field note. Governance opts in with a floor in the active
    ///      numeraire; `RiskFacet._assertPartialSizing` skips both the dust
    ///      waiver and the dust-prevention check while this is 0.
    ///      A stored value below {MIN_LIQUIDATION_DUST_FLOOR_NUMERAIRE} reads
    ///      as 0 (#2419): the setter never writes one, so such a value can
    ///      only be a floor written on the earlier whole-unit scale, and it
    ///      is reported and applied as what it now is, no floor, rather than
    ///      as a floor of a fraction of a cent. The reader and the getter
    ///      both go through here, so they cannot disagree.
    function cfgLiquidationDustFloorNumeraire() internal view returns (uint256) {
        uint256 v = storageSlot().liquidationDustFloorNumeraire;
        return v < MIN_LIQUIDATION_DUST_FLOOR_NUMERAIRE ? 0 : v;
    }

    /// @dev #400 — active quote-time rate model; `address(0)` ⇒ identity
    ///      (user-supplied rate stands). Consumed only by `RateModelFacet`.
    function cfgRateModel() internal view returns (address) {
        return storageSlot().rateModel;
    }

    /// @dev #400 (hardening) / #2748 — the band's points cap, in absolute APR
    ///      basis points; 0 ⇒ default.
    function cfgRateModelMaxDeviationBps() internal view returns (uint256) {
        uint16 v = storageSlot().rateModelMaxDeviationBps;
        return v == 0 ? RATE_MODEL_MAX_DEVIATION_BPS_DEFAULT : uint256(v);
    }

    /// @dev #2748 — the band's share of the reference rate, in basis points of
    ///      that rate; 0 ⇒ default.
    function cfgRateModelRelativeDeviationBps() internal view returns (uint256) {
        uint16 v = storageSlot().rateModelRelativeDeviationBps;
        return v == 0 ? RATE_MODEL_RELATIVE_DEVIATION_BPS_DEFAULT : uint256(v);
    }

    /// @dev #2748 — the band's EFFECTIVE points floor, in absolute APR basis
    ///      points: the stored value (0 ⇒ default), never above the effective
    ///      points cap. The setter refuses a floor above the cap, but the
    ///      floor field is appended storage: a Diamond refreshed in place
    ///      keeps a cap set under the old single-knob setter (as low as 50)
    ///      while the new floor field reads 0, which would resolve to the
    ///      100-point default and widen the band past that cap. Bounding it
    ///      here makes "the floor never exceeds the cap" hold for every
    ///      storage state, not only for one the setter wrote.
    function cfgRateModelMinDeviationBps() internal view returns (uint256) {
        uint16 v = storageSlot().rateModelMinDeviationBps;
        uint256 floor = v == 0 ? RATE_MODEL_MIN_DEVIATION_BPS_DEFAULT : uint256(v);
        uint256 cap = cfgRateModelMaxDeviationBps();
        return floor < cap ? floor : cap;
    }

    /// @dev #2748 — the ONE rule for the rate-model band's half-width around
    ///      a reference rate, in absolute APR basis points:
    ///      `max(floor, min(cap, ref × share / 10_000))`. The effective floor
    ///      is never above the effective cap ({cfgRateModelMinDeviationBps}),
    ///      so the result never exceeds the cap, whatever the storage holds.
    function cfgRateModelBandHalfWidthBps(uint256 refBps) internal view returns (uint256) {
        uint256 cap = cfgRateModelMaxDeviationBps();
        uint256 share = (refBps * cfgRateModelRelativeDeviationBps()) / BASIS_POINTS;
        uint256 half = share < cap ? share : cap;
        uint256 floor = cfgRateModelMinDeviationBps();
        return half > floor ? half : floor;
    }

    /// @dev #394 Lever A — the live loan-ADMISSION Health Factor floor (the
    ///      value the non-tiered init gate, plus the restore/maintain/preview
    ///      HF checks, compare against). `0` override ⇒ `MIN_HEALTH_FACTOR`
    ///      (1.5e18 — today's behaviour), so nothing moves until governance
    ///      sets it. The setter range-clamps to
    ///      `[MIN_ADMISSION_HEALTH_FACTOR, MAX_ADMISSION_HEALTH_FACTOR]`, so
    ///      this getter needs no re-clamp. Does NOT govern the liquidation
    ///      trigger (`HF_LIQUIDATION_THRESHOLD`) or the tiered-regime init
    ///      floor — both stay 1e18.
    function minHealthFactor() internal view returns (uint256) {
        uint64 v = storageSlot().minHealthFactorOverride;
        return v == 0 ? MIN_HEALTH_FACTOR : uint256(v);
    }

    /// @dev The admission HF floor a NEW loan is held to now, branch-aware:
    ///      the depth-tiered regime admits at `HF_LIQUIDATION_THRESHOLD`
    ///      (1e18; the tier LTV cap is the binding buffer), the untiered
    ///      regime at the tunable {minHealthFactor}. The one rule for every
    ///      admission check, preview and init snapshot, so the knob never
    ///      leaks into the tiered regime and no path holds a new loan to a
    ///      fixed default.
    function admissionHealthFactorFloor() internal view returns (uint256) {
        return cfgDepthTieredLtvEnabled() ? HF_LIQUIDATION_THRESHOLD : minHealthFactor();
    }

    /// @dev #394 Lever A (Codex #647 P1) — the admission HF floor a SPECIFIC
    ///      open loan was created under, read from its `minHealthFactorAtInit`
    ///      snapshot. Every post-admission HF check for that loan uses this
    ///      (NOT the live `minHealthFactor()`), so a governance retune never
    ///      retroactively moves an open loan's collateral buffer. `0` (illiquid
    ///      or pre-#394 loan) ⇒ `MIN_HEALTH_FACTOR` (1.5e18) — the conservative
    ///      legacy floor.
    function effectiveLoanMinHealthFactor(uint64 atInit) internal pure returns (uint256) {
        return atInit == 0 ? MIN_HEALTH_FACTOR : uint256(atInit);
    }

    /// @dev #394 Lever A (Codex #647 round-3 P1) — the init-LTV cap a SPECIFIC
    ///      open loan was admitted under, from its `initLtvCapBpsAtInit`
    ///      snapshot. Post-admission withdrawal / max-withdrawable / cure
    ///      enforce this (not the live per-asset cap), so a depth-tiered loan
    ///      keeps the tighter `min(assetCap, tierCap)` buffer it was born with.
    ///      `0` (illiquid or pre-#394 loan) ⇒ the live per-asset
    ///      `loanInitMaxLtvBps` passed in as `liveCapBps`.
    function effectiveLoanInitLtvCapBps(
        uint16 atInit,
        uint256 liveCapBps
    ) internal pure returns (uint256) {
        return atInit == 0 ? liveCapBps : uint256(atInit);
    }

    /// @dev #2696 — the per-asset init-LTV ceiling for new borrowing against
    ///      `asset`, in BPS. The ONE reading of `RiskParams.loanInitMaxLtvBps`
    ///      every LTV gate, preview and snapshot goes through.
    ///
    ///      The per-asset value is an OPTIONAL tightening (the spec's "asset
    ///      ceiling"): any ERC-20 that passes the liquidity test may back a
    ///      loan, and a fresh deployment needs no per-asset LTV setting. So an
    ///      unset row (`0`) means NO per-asset ceiling and returns the full
    ///      `BASIS_POINTS`; what binds is then the tier cap in the
    ///      depth-tiered regime, or the admission health-factor floor in the
    ///      standard one. `updateRiskParams` cannot write `0` (its floor is
    ///      `RISK_PARAMS_MAX_LTV_BPS_MIN`), so `0` only ever means "never
    ///      set". Stopping new borrowing against an asset is the remove-only
    ///      `pauseAsset` lever (and tier 0 in the depth-tiered regime), never
    ///      an unset row.
    function assetInitLtvCeilingBps(address asset) internal view returns (uint256) {
        uint256 ceiling = storageSlot().assetRiskParams[asset].loanInitMaxLtvBps;
        return ceiling == 0 ? BASIS_POINTS : ceiling;
    }

    /// @dev #2696 — whether governance has set a per-asset init-LTV ceiling
    ///      for `asset`. Views report it beside the effective ceiling so an
    ///      unset row is disclosed as unset rather than as a 100% setting.
    function assetInitLtvCeilingSet(address asset) internal view returns (bool) {
        return storageSlot().assetRiskParams[asset].loanInitMaxLtvBps != 0;
    }

    /// @dev #957 (#921 item 6) — the treasury-fee BPS a SPECIFIC open loan was
    ///      originated under, read from its `treasuryFeeBpsAtInit` snapshot.
    ///      Every settlement / close-out treasury split for that loan uses
    ///      this (NOT the live `cfgTreasuryFeeBps()`), so a mid-loan
    ///      governance retune never changes the economics of a loan already
    ///      originated. `0` (pre-#957 loan) ⇒ the FROZEN legacy default
    ///      `LEGACY_TREASURY_FEE_BPS` (100 = 1%), NOT the live knob — the
    ///      #1352 rev-8 fee freeze bumped the live DEFAULT to 200 (2%), and
    ///      falling back to the live knob would retroactively reprice every
    ///      pre-#957 open loan at repay, in EITHER DIRECTION: `setTreasuryFeeBps`
    ///      bounds the override only from above, so the live knob is any
    ///      value in 1..`MAX_FEE_BPS`, and an override below 100 would
    ///      reprice a grandfathered loan DOWNWARD. Every caller splits a
    ///      fixed amount (`LibEntitlement.splitTreasury`, the sizing read in
    ///      `LibVPFIDiscount`, and since #2740 the collateral-sale legs in
    ///      `LibCollateralSettlement.saleLegs`), so the borrower's outlay is
    ///      fixed and the value moves between LENDER and treasury;
    ///      `RiskPreviewFacet` only compares. This line
    ///      "1% → 2%" until #1349, which
    ///      named only the untuned-deploy case; {RiskPreviewFacet}'s
    ///      inherited-fee gate has always reasoned about the sub-legacy
    ///      knob, so the two files disagreed. Freezing the fallback
    ///      at 100 grandfathers those loans (the grandfather resolver of
    ///      redesign §"Fee-default migration"; new loans stamp
    ///      `cfgTreasuryFeeBps()` at origination via
    ///      `LoanFacet._snapshotFeeBps:936` — the CONFIGURED rate, which is
    ///      200 only on an untuned deploy). This said "the live 200" until
    ///      #1349, four lines below the sentence explaining that the knob
    ///      is any value in 1..`MAX_FEE_BPS` — the same docblock asserting
    ///      both that the rate is variable and that new loans stamp a
    ///      constant.
    function effectiveTreasuryFeeBps(
        Loan storage loan
    ) internal view returns (uint256) {
        uint16 atInit = loan.treasuryFeeBpsAtInit;
        return atInit == 0 ? LEGACY_TREASURY_FEE_BPS : uint256(atInit);
    }

    /// @dev #3534 — the liquidation handling fee `loan` originated under, from
    ///      its `liquidationHandlingFeeBpsAtInit` stamp. Every origination
    ///      stamps it (the live setting never reads as zero), so a zero stamp
    ///      means a record written without origination; it reads the protocol
    ///      default, never the live setting, so no retune reaches an open loan.
    function effectiveLiquidationHandlingFeeBps(Loan storage loan) internal view returns (uint256) {
        uint16 atInit = loan.liquidationHandlingFeeBpsAtInit;
        return atInit == 0 ? LIQUIDATION_HANDLING_FEE_BPS : uint256(atInit);
    }

    /// @dev #3534 — the protocol cap on the liquidator's incentive `loan`
    ///      originated under, from its `maxLiquidatorIncentiveBpsAtInit`
    ///      stamp; a zero stamp reads the protocol default, as above. The
    ///      collateral's own ceiling (`assetRiskParams.liqBonusBps`) still
    ///      lowers it where set.
    function effectiveMaxLiquidatorIncentiveBps(Loan storage loan) internal view returns (uint256) {
        uint16 atInit = loan.maxLiquidatorIncentiveBpsAtInit;
        return atInit == 0 ? MAX_LIQUIDATOR_INCENTIVE_BPS : uint256(atInit);
    }

    /// @dev Phase 1 follow-up — auto-pause duration (seconds) used by
    ///      `LibPausable.autoPause`. Governance-tunable via
    ///      `ConfigFacet.setAutoPauseDurationSeconds` within
    ///      [MIN_AUTO_PAUSE_SECONDS, MAX_AUTO_PAUSE_SECONDS]. Falls
    ///      back to AUTO_PAUSE_DURATION_DEFAULT (1800 = 30 min)
    ///      when unset.
    function cfgAutoPauseDurationSeconds() internal view returns (uint256) {
        uint32 v = storageSlot().protocolCfg.autoPauseDurationSeconds;
        return v == 0 ? AUTO_PAUSE_DURATION_DEFAULT : uint256(v);
    }

    /// @dev Maximum offer duration in days (Findings 00025).
    ///      Governance-tunable via `ConfigFacet.setMaxOfferDurationDays`
    ///      within [MIN_OFFER_DURATION_DAYS_FLOOR,
    ///      MAX_OFFER_DURATION_DAYS_CEIL]. Falls back to
    ///      MAX_OFFER_DURATION_DAYS_DEFAULT (365) when unset.
    function cfgMaxOfferDurationDays() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.maxOfferDurationDays;
        return v == 0 ? MAX_OFFER_DURATION_DAYS_DEFAULT : uint256(v);
    }

    /// @dev T-032 / Recycling M1 (#1346) — Notification tariff in **native
    ///      VPFI wei** (1e18 scaled), a flat quantity. Governance-tunable
    ///      via `ConfigFacet.setNotificationFee` within
    ///      [MIN_NOTIFICATION_FEE_FLOOR, MAX_NOTIFICATION_FEE_CEIL].
    ///      Falls back to `NOTIFICATION_FEE_DEFAULT` (0.5 VPFI) when unset.
    ///      No numeraire/oracle conversion — `LibNotificationFee.bill`
    ///      reads this value as the VPFI amount to bill directly.
    function cfgNotificationFee() internal view returns (uint256) {
        uint256 v = storageSlot().protocolCfg.notificationFee;
        return v == 0 ? NOTIFICATION_FEE_DEFAULT : v;
    }

    // ─── Depth-tiered LTV (Piece B) — config accessors ────────────────
    // See docs/DesignsAndPlans/MarketRateWidgetAndDepthTieredLTV.md §4.2.
    // Every "size" is PAD × 1e6 units; every `*Bps` is basis points.

    /// @dev Master kill-switch for the depth-tiered init-LTV cap. While
    ///      `false` (the fresh-deploy default), `OracleFacet.getLiquidityTier`
    ///      still resolves a tier (read-only — for the keeper / UI) but
    ///      the loan-init gate and the `matchOffers` synthetic-HF check
    ///      ignore the per-tier LTV cap → exactly today's `HF ≥ 1.5`
    ///      behaviour. Flipped on per chain by `ConfigFacet.setDepthTieredLtvEnabled`
    ///      after that chain's slippage census + audit.
    function cfgDepthTieredLtvEnabled() internal view returns (bool) {
        return storageSlot().protocolCfg.depthTieredLtvEnabled;
    }

    /// @dev #671 — master kill-switch for the progressive risk-access gate.
    ///      Default `false` ⇒ every gate site (create / accept / match /
    ///      refinance / obligation-transfer) no-ops, so a fresh deploy is
    ///      unchanged. Flipped on per chain by
    ///      `ConfigFacet.setRiskAccessGateEnabled` after that chain's liquidity
    ///      census, mirroring the `depthTieredLtvEnabled` rollout. Lives at the
    ///      `Storage` tail (NOT in `ProtocolConfig`, which would shift every
    ///      subsequent top-level slot).
    function cfgRiskAccessGateEnabled() internal view returns (bool) {
        return storageSlot().riskAccessGateEnabled;
    }

    /// @dev #671 (O6) — membership test for the configured PAA quote-asset
    ///      basket (the numeraire set the depth oracle measures every other
    ///      asset against). A member is blue-chip BY CONSTRUCTION — you cannot
    ///      use a non-deep asset as the measuring stick — so the risk gate
    ///      treats the basket as tier-3-equivalent even though a numeraire
    ///      can't route-quote against itself. WETH is handled separately in
    ///      `LibRiskAccess._isBlueChip` (it is the implicit single-element PAA
    ///      fallback when `paaAssets` is empty), so this checks only the
    ///      explicitly-configured array.
    function isPaaAsset(address asset) internal view returns (bool) {
        if (asset == address(0)) return false;
        address[] storage paa = storageSlot().paaAssets;
        uint256 n = paa.length;
        for (uint256 i; i < n; ++i) {
            if (paa[i] == asset) return true;
        }
        return false;
    }

    /// @dev Slippage bound (bps) a simulated fixed-size swap must clear
    ///      for the asset's pool to count toward a tier. `0 ⇒
    ///      LIQUIDITY_SLIPPAGE_BPS_DEFAULT` (200). Setter-bounded
    ///      `[MIN_LIQUIDITY_SLIPPAGE_BPS, MAX_LIQUIDITY_SLIPPAGE_BPS]`.
    function cfgLiquiditySlippageBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.liquiditySlippageBps;
        return v == 0 ? LIQUIDITY_SLIPPAGE_BPS_DEFAULT : uint256(v);
    }

    /// @dev Pool spot-vs-own-TWAP agreement band (bps) — manipulation
    ///      guard in `getLiquidityTier`. `0 ⇒ TWAP_CONSISTENCY_BPS_DEFAULT`
    ///      (300). Setter-bounded `[MIN_TWAP_CONSISTENCY_BPS, MAX_…]`.
    function cfgTwapConsistencyBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.twapConsistencyBps;
        return v == 0 ? TWAP_CONSISTENCY_BPS_DEFAULT : uint256(v);
    }

    /// @dev TWAP observation window (seconds) for the consistency guard.
    ///      `0 ⇒ TWAP_WINDOW_SEC_DEFAULT` (1800). Setter-bounded
    ///      `[MIN_TWAP_WINDOW_SEC, MAX_TWAP_WINDOW_SEC]`.
    function cfgTwapWindowSec() internal view returns (uint256) {
        uint32 v = storageSlot().protocolCfg.twapWindowSec;
        return v == 0 ? TWAP_WINDOW_SEC_DEFAULT : uint256(v);
    }

    /// @dev Binary `Liquid`/`Illiquid` floor — the simulated-swap test
    ///      size below which an asset is `Illiquid`. `0 ⇒
    ///      FLOOR_SIZE_PAD_DEFAULT` (5,000 PAD). (Becomes the active
    ///      `_v3DepthLiquid` threshold once §4.4-step-3-proper lands;
    ///      until then `MIN_LIQUIDITY_PAD` is.)
    function cfgFloorSizePad() internal view returns (uint256) {
        uint64 v = storageSlot().protocolCfg.floorSizePad;
        return v == 0 ? FLOOR_SIZE_PAD_DEFAULT : uint256(v);
    }

    /// @dev Tier-1 simulated-swap test size. `0 ⇒ TIER1_SIZE_PAD_DEFAULT` (50k PAD).
    function cfgTier1SizePad() internal view returns (uint256) {
        uint64 v = storageSlot().protocolCfg.tier1SizePad;
        return v == 0 ? TIER1_SIZE_PAD_DEFAULT : uint256(v);
    }

    /// @dev Tier-2 simulated-swap test size. `0 ⇒ TIER2_SIZE_PAD_DEFAULT` (500k PAD).
    function cfgTier2SizePad() internal view returns (uint256) {
        uint64 v = storageSlot().protocolCfg.tier2SizePad;
        return v == 0 ? TIER2_SIZE_PAD_DEFAULT : uint256(v);
    }

    /// @dev Tier-3 simulated-swap test size. `0 ⇒ TIER3_SIZE_PAD_DEFAULT` (5M PAD).
    function cfgTier3SizePad() internal view returns (uint256) {
        uint64 v = storageSlot().protocolCfg.tier3SizePad;
        return v == 0 ? TIER3_SIZE_PAD_DEFAULT : uint256(v);
    }

    /// @dev Convenience: the simulated-swap test size for tier `n`
    ///      (1, 2, or 3). Tier 0 returns the binary `Liquid` floor
    ///      (`cfgFloorSizePad`). Reverts for `n > MAX_LIQUIDITY_TIER`
    ///      — callers iterate over the known tier range.
    function cfgTierSizePad(uint8 tier) internal view returns (uint256) {
        if (tier == 0) return cfgFloorSizePad();
        if (tier == 1) return cfgTier1SizePad();
        if (tier == 2) return cfgTier2SizePad();
        if (tier == 3) return cfgTier3SizePad();
        revert IVaipakamErrors.ParameterOutOfRange(
            "liquidityTier", uint256(tier), 0, uint256(MAX_LIQUIDITY_TIER)
        );
    }

    /// @dev Tier-1 init-LTV cap (bps). `0 ⇒ TIER1_MAX_INIT_LTV_BPS_DEFAULT` (5000).
    function cfgTier1MaxInitLtvBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.tier1MaxInitLtvBps;
        return v == 0 ? TIER1_MAX_INIT_LTV_BPS_DEFAULT : uint256(v);
    }

    /// @dev Tier-2 init-LTV cap (bps). `0 ⇒ TIER2_MAX_INIT_LTV_BPS_DEFAULT` (6000).
    function cfgTier2MaxInitLtvBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.tier2MaxInitLtvBps;
        return v == 0 ? TIER2_MAX_INIT_LTV_BPS_DEFAULT : uint256(v);
    }

    /// @dev Tier-3 init-LTV cap (bps). `0 ⇒ TIER3_MAX_INIT_LTV_BPS_DEFAULT` (6500).
    function cfgTier3MaxInitLtvBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.tier3MaxInitLtvBps;
        return v == 0 ? TIER3_MAX_INIT_LTV_BPS_DEFAULT : uint256(v);
    }

    /// @dev The init-LTV cap (bps) at tier `n`. Tier 0 (below the
    ///      `Liquid` floor) ⇒ `0` — no borrow against it. Reverts for
    ///      `n > MAX_LIQUIDITY_TIER`. Only consulted while
    ///      `depthTieredLtvEnabled`; the effective init cap is
    ///      `min(assetRiskParams.loanInitMaxLtvBps, cfgTierMaxInitLtvBps(tier))`.
    function cfgTierMaxInitLtvBps(uint8 tier) internal view returns (uint256) {
        if (tier == 0) return 0;
        if (tier == 1) return cfgTier1MaxInitLtvBps();
        if (tier == 2) return cfgTier2MaxInitLtvBps();
        if (tier == 3) return cfgTier3MaxInitLtvBps();
        revert IVaipakamErrors.ParameterOutOfRange(
            "liquidityTier", uint256(tier), 0, uint256(MAX_LIQUIDITY_TIER)
        );
    }

    /// @dev Tier-1 LIQUIDATION threshold (bps). `0 ⇒ DEFAULT_TIER1_LIQUIDATION_LTV_BPS` (8000 = 80%).
    function cfgTier1LiquidationLtvBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.tier1LiquidationLtvBps;
        return v == 0 ? uint256(DEFAULT_TIER1_LIQUIDATION_LTV_BPS) : uint256(v);
    }

    /// @dev Tier-2 LIQUIDATION threshold (bps). `0 ⇒ DEFAULT_TIER2_LIQUIDATION_LTV_BPS` (8500 = 85%).
    function cfgTier2LiquidationLtvBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.tier2LiquidationLtvBps;
        return v == 0 ? uint256(DEFAULT_TIER2_LIQUIDATION_LTV_BPS) : uint256(v);
    }

    /// @dev Tier-3 LIQUIDATION threshold (bps). `0 ⇒ DEFAULT_TIER3_LIQUIDATION_LTV_BPS` (9000 = 90%).
    function cfgTier3LiquidationLtvBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.tier3LiquidationLtvBps;
        return v == 0 ? uint256(DEFAULT_TIER3_LIQUIDATION_LTV_BPS) : uint256(v);
    }

    /// @dev Per-tier liquidation threshold (bps) by liquidity tier. Tier 0
    ///      covers two distinct cases: (1) a genuinely ILLIQUID loan never
    ///      enters the HF path (it reverts `IlliquidLoanNoRiskMath` in
    ///      `RiskFacet`), so tier 0 there is a never-reached fail-safe the
    ///      gating site should already have rejected; and (2) a LIQUID-but-thin
    ///      asset (post-#1007: clears the $5k floor but not the $50k Tier-1
    ///      probe) legitimately sits at tier 0 and `LibRiskMath` uses this
    ///      threshold as its REAL HF bound. Either way tier 0 returns Tier-1
    ///      (the most conservative, 80% — post-#999 flip).
    function cfgTierLiquidationLtvBps(uint8 tier) internal view returns (uint256) {
        // #999 (S1) — tier 0 is the "untierable" / thinnest bucket (an asset that
        // can't clear the $5k floor, or post-#1007 the $50k tier-1 probe). It must
        // get the MOST CONSERVATIVE (lowest) threshold. Pre-#999 this aliased to
        // Tier 3, which was correct only while Tier 3 was the low end (80%) under
        // the inverted gradient; after the flip Tier 3 is the HIGHEST (90%), so
        // tier 0 now aliases to Tier 1 (the new conservative low, 80%). Leaving it
        // on Tier 3 would hand the thinnest collateral a 90% threshold — the exact
        // bad-debt shape #999 removes.
        if (tier == 0) return cfgTier1LiquidationLtvBps();
        if (tier == 1) return cfgTier1LiquidationLtvBps();
        if (tier == 2) return cfgTier2LiquidationLtvBps();
        if (tier == 3) return cfgTier3LiquidationLtvBps();
        revert IVaipakamErrors.ParameterOutOfRange(
            "liquidityTier", uint256(tier), 0, uint256(MAX_LIQUIDITY_TIER)
        );
    }

    /// @dev Internal-liquidation match path (B.2) — kill-switch flag.
    function cfgInternalMatchEnabled() internal view returns (bool) {
        return storageSlot().protocolCfg.internalMatchEnabled;
    }

    /// @dev #393 v1 — LenderIntentVault standing-intent fill path kill-switch.
    function cfgLenderIntentEnabled() internal view returns (bool) {
        return storageSlot().protocolCfg.lenderIntentEnabled;
    }

    /// @dev #2760 — the effective floor on a standing intent's smallest fill,
    ///      1e18 numeraire: the governance value, or the default while unset.
    /// @notice #3242 — the floor on an offer principal's value in effect
    ///         (1e18 numeraire): the configured value, or the default while
    ///         it is unset.
    function cfgMinOfferValueNumeraire() internal view returns (uint256) {
        uint256 v = storageSlot().minOfferValueNumeraire;
        return v == 0 ? MIN_OFFER_VALUE_NUMERAIRE_DEFAULT : v;
    }

    /// @notice #3359 — the forced-sale floor settings in effect, each field
    ///         resolved to its default while unset.
    function cfgSaleFloor() internal view returns (SaleFloorConfig memory c) {
        c = storageSlot().saleFloorCfg;
        if (c.tier1Bps == 0) c.tier1Bps = SALE_FLOOR_TIER1_BPS_DEFAULT;
        if (c.tier2Bps == 0) c.tier2Bps = SALE_FLOOR_TIER2_BPS_DEFAULT;
        if (c.tier3Bps == 0) c.tier3Bps = SALE_FLOOR_TIER3_BPS_DEFAULT;
        if (c.calmMoveBps == 0) c.calmMoveBps = SALE_FLOOR_CALM_MOVE_BPS_DEFAULT;
        if (c.cushionBps == 0) c.cushionBps = SALE_FLOOR_CUSHION_BPS_DEFAULT;
    }

    /// @notice #3242 — the cap on one wallet's open offers in effect: the
    ///         configured value, or the default while it is unset.
    function cfgMaxOpenOffersPerWallet() internal view returns (uint256) {
        uint256 v = storageSlot().maxOpenOffersPerWallet;
        return v == 0 ? MAX_OPEN_OFFERS_PER_WALLET_DEFAULT : v;
    }

    function cfgMinIntentFillNumeraire() internal view returns (uint256) {
        uint256 v = storageSlot().minIntentFillNumeraire;
        return v == 0 ? MIN_INTENT_FILL_NUMERAIRE_DEFAULT : v;
    }

    /// @dev #633 — aggregator-adapter (#398) feature pause (default false=active).
    function cfgAggregatorAdaptersPaused() internal view returns (bool) {
        return storageSlot().protocolCfg.aggregatorAdaptersPaused;
    }

    /// @dev #633 — global delegated-keeper pause (default false=active).
    /// @notice #4325 — governance stopped `keeper` for every account.
    function keeperStopped(address keeper) internal view returns (bool) {
        return storageSlot().keeperStopped[keeper];
    }

    function cfgKeepersPaused() internal view returns (bool) {
        return storageSlot().protocolCfg.keepersPaused;
    }

    /// @dev #633 — peer-protocol LTV reads pause (default false=active).
    function cfgPeerLtvReadsPaused() internal view returns (bool) {
        return storageSlot().protocolCfg.peerLtvReadsPaused;
    }

    /// @dev #1566 slice 2 — the AddCollateral top-up a FallbackPending loan
    ///      carries in the borrower's vault BEYOND its fallback custody: the
    ///      loan's active collateral lien minus the custody row
    ///      (`fallbackVaultCustody`). Fallback entry re-liens the custody it
    ///      returns to that vault, so the lien is `custody + top-up` and the
    ///      top-up is the excess. The one home of that subtraction, so the
    ///      "topped-up" figure cannot be derived two ways: every consumer
    ///      that needs the top-up amount reads it here. 0 when the loan is not FallbackPending, the lien is
    ///      released, or no top-up landed. A pre-slice-2 Diamond-held row has
    ///      a zero custody row, so its top-up reads as the whole lien, exactly
    ///      the pre-slice-2 figure. ERC-20-only (the lien is ERC-20-gated per
    ///      D-1).
    function fallbackTopUp(uint256 loanId) internal view returns (uint256) {
        Storage storage s = storageSlot();
        if (s.loans[loanId].status != LoanStatus.FallbackPending) return 0;
        Encumbrance storage lien = s.loanCollateralLien[loanId];
        if (lien.released) return 0;
        uint256 custody = s.fallbackVaultCustody[loanId];
        // Saturating: only mid-flow (a retry restore between its custody
        // credit and its lien increment) can the lien fall short of the row,
        // and nothing reads the top-up there.
        return lien.amount > custody ? lien.amount - custody : 0;
    }

    /// @dev #591 — the collateral a loan can contribute to an internal match.
    ///      #1566 slice 2 — for a FallbackPending loan that is its fallback
    ///      custody row (`fallbackVaultCustody`): the custody sits in the
    ///      borrower's vault under the loan's lien and each match leg debits
    ///      it, while an AddCollateral top-up in the same vault
    ///      ({fallbackTopUp}) stays the borrower's and is never matched. For
    ///      every other loan it is the full `collateralAmount`.
    ///
    ///      CRITICAL (Codex #605 P1): this can be `0` while `collateralAmount`
    ///      stays `> 0` — a topped-up FallbackPending loan whose custody was
    ///      fully consumed by an earlier partial match still carries the vault
    ///      top-up. Such a leg has NOTHING to contribute, so every
    ///      internal-match eligibility gate treats `== 0` as non-matchable;
    ///      otherwise it would receive a one-sided match that drains the
    ///      counterparty's collateral with no reciprocal debt reduction. A
    ///      pre-slice-2 Diamond-held row has a zero custody row and so reads 0
    ///      here too: it is never matched, so no match can pay it out of the
    ///      Diamond (every custody consumer refuses it,
    ///      `FallbackCustodyNotVaultHeld`). Single source of truth for
    ///      `RiskMatchLiquidationFacet` (leg sizing + gate) and `MetricsFacet`
    ///      (candidate scan).
    function internalMatchableCollateral(uint256 loanId) internal view returns (uint256) {
        Storage storage s = storageSlot();
        // #2322 — a loan with a live swap-to-repay intent has NO collateral
        // available to match: part of it is committed to the auction (in the
        // borrower's vault until the fill takes it, owed to the order) and the rest is the pledge that
        // backs the borrower's claim once the auction settles. Answering 0
        // keeps such a loan out of every internal match — the candidate scan,
        // the auto-dispatch and the explicit legs (which force-cancel a live
        // intent first, so they read the post-cancel value) — through the one
        // helper they all share, instead of each path re-deriving it.
        if (s.intentCommits[loanId].orderHash != bytes32(0)) return 0;
        Loan storage loan = s.loans[loanId];
        if (loan.status == LoanStatus.FallbackPending) {
            return s.fallbackVaultCustody[loanId];
        }
        return LibLoanCollateral.amount(loan);
    }

    /// @dev Internal-liquidation match path (B.2) — global LTV
    ///      window above each loan's per-tier liquidation threshold
    ///      where external `triggerLiquidation` is gated to give
    ///      internal matchers a clean priority slot. `0` ⇒ default
    ///      200 BPS (2% LTV).
    function cfgExternalLiquidationPriorityWindowBps() internal view returns (uint256) {
        uint16 v = storageSlot().protocolCfg.externalLiquidationPriorityWindowBps;
        return v == 0
            ? uint256(DEFAULT_EXTERNAL_LIQUIDATION_PRIORITY_WINDOW_BPS)
            : uint256(v);
    }

    /// @dev Internal-liquidation match path (B.2) — the matcher's fee per
    ///      leg in BPS, the real rate (0 is a fee of zero). Stored as the
    ///      rate plus one; a stored `0` was never set and reads as the
    ///      default 150 BPS (#4131).
    function cfgInternalMatchIncentivePerLegBps() internal view returns (uint256) {
        // #4131 — stored as the rate plus one: 0 = never set (the default),
        // 1 = a fee of exactly zero.
        uint16 v = storageSlot().protocolCfg.internalMatchIncentivePerLegBps;
        return v == 0
            ? uint256(DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG)
            : uint256(v) - 1;
    }

    /// @dev T-600 — per-token numeraire-value (1e18) accumulation
    ///      threshold that makes a treasury conversion eligible.
    function cfgTreasuryConvertUsdThreshold() internal view returns (uint256) {
        uint256 v = storageSlot().protocolCfg.treasuryConvertUsdThreshold;
        return v == 0 ? TREASURY_CONVERT_USD_THRESHOLD_DEFAULT : v;
    }

    /// @dev T-600 — max days between treasury conversions (time leg of
    ///      the eligibility gate).
    function cfgTreasuryConvertMaxIntervalDays() internal view returns (uint256) {
        uint32 v = storageSlot().protocolCfg.treasuryConvertMaxIntervalDays;
        return v == 0
            ? uint256(TREASURY_CONVERT_MAX_INTERVAL_DAYS_DEFAULT)
            : uint256(v);
    }

    /// @dev The "predominantly available assets" the liquidity check
    ///      probes pools against (see `Storage.paaAssets`). Empty
    ///      config ⇒ `[WETH]` (the price guard's WETH, #3272), the state of
    ///      a fresh Diamond before its configure phase: non-WETH assets still
    ///      find a WETH route, but WETH itself has none (#2747), so the launch
    ///      readiness check refuses an empty list and `setPaaAssets` never
    ///      writes one. Returns a fresh memory array; callers must tolerate a
    ///      single-element fallback (and a zero element if the guard's WETH
    ///      is unset, which `OracleFacet` already skips).
    function effectivePaaAssets() internal view returns (address[] memory) {
        Storage storage s = storageSlot();
        uint256 n = s.paaAssets.length;
        if (n == 0) {
            address[] memory one = new address[](1);
            one[0] = LibPriceGuard.weth();
            return one;
        }
        address[] memory out = new address[](n);
        for (uint256 i; i < n; ++i) out[i] = s.paaAssets[i];
        return out;
    }

    /// @dev #2747 — whether the configured quote-asset (PAA) list names an
    ///      asset other than WETH (the price guard's, #3272). The tier search
    ///      skips the quote equal to the asset being tiered, so with only
    ///      WETH to quote against (an explicit `[WETH]`, or the empty list's
    ///      implicit `[WETH]` fallback) WETH has no route and resolves to tier
    ///      0. The tier is read whatever the depth-tier switch says: it is
    ///      stamped as every liquid loan's liquidation threshold, it decides
    ///      the discounted-liquidation discount (which refuses tier 0), and it
    ///      caps new loans while depth-tiered LTV is on. Reads the stored list,
    ///      never the fallback: an empty list answers false.
    function paaHasNonWethQuote() internal view returns (bool) {
        Storage storage s = storageSlot();
        address weth = LibPriceGuard.weth();
        uint256 n = s.paaAssets.length;
        for (uint256 i; i < n; ++i) {
            if (s.paaAssets[i] != weth) return true;
        }
        return false;
    }

    /// @dev #2747 — the invariant "a configured quote list keeps a quote
    ///      other than WETH". An empty list is the not-yet-configured state
    ///      of a fresh Diamond, which the launch readiness check refuses and
    ///      which nothing can return to once a list is set: `setPaaAssets`
    ///      refuses any list without such a quote, empty included, and
    ///      switching depth-tiered LTV on refuses an empty list too
    ///      ({ConfigFacet.setDepthTieredLtvEnabled}). WETH itself is the
    ///      price guard's delayed entry (#3272), which the Diamond cannot
    ///      veto: re-pointing it at a list's only non-WETH member would
    ///      break the invariant, so the launch readiness check reads it live
    ///      and that change is one to refuse in the guard's review window.
    function assertPaaHasNonWethQuote() internal view {
        if (!paaHasNonWethQuote()) revert IVaipakamErrors.PaaNeedsNonWethQuote();
    }

    /// @dev Returns the four tier thresholds (T1 min, T2 min, T3 min, T4 min-exclusive).
    function cfgVpfiTierThresholds()
        internal
        view
        returns (uint256 t1, uint256 t2, uint256 t3, uint256 t4Excl)
    {
        ProtocolConfig storage c = storageSlot().protocolCfg;
        t1 = c.vpfiTier1Min == 0 ? VPFI_TIER1_MIN : c.vpfiTier1Min;
        t2 = c.vpfiTier2Min == 0 ? VPFI_TIER2_MIN : c.vpfiTier2Min;
        t3 = c.vpfiTier3Min == 0 ? VPFI_TIER3_MIN : c.vpfiTier3Min;
        t4Excl = c.vpfiTier4Threshold == 0
            ? VPFI_TIER4_THRESHOLD
            : c.vpfiTier4Threshold;
    }

    /// @dev Discount BPS for a tier index 1..4. Tier 0 is always zero.
    function cfgVpfiTierDiscountBps(
        uint8 tier
    ) internal view returns (uint256) {
        if (tier == 0) return 0;
        ProtocolConfig storage c = storageSlot().protocolCfg;
        if (tier == 4)
            return
                c.vpfiTier4DiscountBps == 0
                    ? VPFI_TIER4_DISCOUNT_BPS
                    : uint256(c.vpfiTier4DiscountBps);
        if (tier == 3)
            return
                c.vpfiTier3DiscountBps == 0
                    ? VPFI_TIER3_DISCOUNT_BPS
                    : uint256(c.vpfiTier3DiscountBps);
        if (tier == 2)
            return
                c.vpfiTier2DiscountBps == 0
                    ? VPFI_TIER2_DISCOUNT_BPS
                    : uint256(c.vpfiTier2DiscountBps);
        if (tier == 1)
            return
                c.vpfiTier1DiscountBps == 0
                    ? VPFI_TIER1_DISCOUNT_BPS
                    : uint256(c.vpfiTier1DiscountBps);
        return 0;
    }

    /// @dev Duration-tiered grace period used by DefaultedFacet, RepayFacet,
    ///      RiskFacet. T-044 made the schedule admin-configurable; when
    ///      `Storage.graceBuckets` is empty (the post-deploy default) this
    ///      function falls back to the original compile-time schedule
    ///      below, extended with a new ≥ 365 days bucket per T-044's spec.
    ///
    ///      Default schedule (used when `graceBuckets.length == 0`):
    ///        durationDays < 7    → 1 hour
    ///        durationDays < 30   → 1 day
    ///        durationDays < 90   → 3 days
    ///        durationDays < 180  → 1 week
    ///        durationDays < 365  → 2 weeks
    ///        durationDays >= 365 → 30 days   (T-044 — new bucket)
    ///
    ///      Configured-array semantics: walk buckets in storage order; the
    ///      first bucket whose `maxDurationDays > durationDays` wins. The
    ///      final bucket carries `maxDurationDays == 0` as the catch-all
    ///      marker. Setter validation (see ConfigFacet.setGraceBuckets)
    ///      guarantees the array is sorted, monotonic, and fully bounded.
    ///
    ///      Note: this used to be `pure`. T-044 changed it to `view`
    ///      because it now reads `s.graceBuckets`. Every existing caller
    ///      is `view` or `nonpayable` — no signature impact downstream.
    /// @param durationDays Loan duration in days.
    /// @return grace Grace period in seconds.
    function gracePeriod(
        uint256 durationDays
    ) internal view returns (uint256 grace) {
        GraceBucket[] storage buckets = storageSlot().graceBuckets;
        uint256 len = buckets.length;
        if (len == 0) {
            // Compile-time default schedule (T-044 extended).
            if (durationDays < 7) return 1 hours;
            if (durationDays < 30) return 1 days;
            if (durationDays < 90) return 3 days;
            if (durationDays < 180) return 1 weeks;
            if (durationDays < 365) return 2 weeks;
            return 30 days;
        }
        // Storage-driven path. Last entry's maxDurationDays == 0 marks
        // the catch-all; any bucket whose threshold strictly exceeds
        // durationDays wins, walked in array order.
        for (uint256 i = 0; i < len; i++) {
            uint256 maxD = buckets[i].maxDurationDays;
            if (maxD == 0) return buckets[i].graceSeconds;
            if (durationDays < maxD) return buckets[i].graceSeconds;
        }
        // Defensive fallback — setter validation prevents reaching here
        // (every valid array ends in a maxDurationDays == 0 catch-all),
        // but if storage is somehow malformed return the last entry's
        // grace rather than reverting.
        return buckets[len - 1].graceSeconds;
    }

    /// @notice T-086 Round-7 (Issue #355) — canonical "is loan in its
    ///         grace window" predicate: `loanEnd <= block.timestamp <
    ///         gracePeriodEnd`. Used by `cancelPrepayListing` (sets the
    ///         auto-list opt-out flag only on grace-window cancels)
    ///         and by `autoListAtFloorOnGrace` (revert outside the
    ///         window). Pulling the comparison into a single helper
    ///         avoids the off-by-one risk of duplicating the
    ///         `>=`/`<` pair at every call site.
    /// @dev    `loanEnd` and `gracePeriodEnd` are the loan's effective
    ///         maturity and grace end from {LibLoanClock}, which add the
    ///         time the protocol was paused since the loan started (#668 /
    ///         #935).
    ///         The lower bound is inclusive (`>=`) because the loan is
    ///         "in grace" the moment it crosses its repayment deadline;
    ///         the upper bound is exclusive (`<`) because
    ///         `DefaultedFacet.markDefaulted` runs at strict equality
    ///         `block.timestamp == gracePeriodEnd` (Codex round-1 P3
    ///         fix on PR #356).
    function isGraceWindow(Loan storage loan) internal view returns (bool) {
        return block.timestamp >= LibLoanClock.maturity(loan) && block.timestamp < LibLoanClock.graceEnd(loan);
    }

    /// @notice Pass-2 D1 (#1188) — a rental loan's REMAINING prepaid days.
    /// @dev    Rental amortisation (`autoDeductDaily`, rental `repayPartial`)
    ///         keeps `durationDays` IMMUTABLE (the origination term, so
    ///         `startTime + durationDays × 1 day` stays the fixed maturity every
    ///         consumer already relies on — the #641 "term tuple is fixed"
    ///         convention). Days consumed are tracked by `lastDeductTime`, which
    ///         advances by one day per auto-deduction (and by `partialAmount`
    ///         days per rental partial). Remaining = term − consumed. Non-rental
    ///         loans never advance `lastDeductTime` past `startTime`, so this
    ///         returns the full `durationDays` for them.
    /// @notice Pass-2 D1 (#1188) — rental days ALREADY consumed, tracked by
    ///         `lastDeductTime` advancing (auto-deduct: +1/day; rental partial:
    ///         +partialAmount days).
    /// @dev    Guarded: a loan whose `lastDeductTime` was never advanced past
    ///         `startTime` (init sets it to `startTime`; a legacy/imported loan
    ///         may have 0) has consumed nothing — `lastDeductTime <= startTime`
    ///         ⇒ 0, rather than underflowing. This is the single guarded
    ///         consumed-days derivation every caller should use.
    function consumedRentalDays(Loan storage loan) internal view returns (uint256) {
        uint256 ldt = uint256(loan.lastDeductTime);
        uint256 st = uint256(loan.startTime);
        return ldt > st ? (ldt - st) / 1 days : 0;
    }

    /// @notice Pass-2 D1 (#1188) — a rental loan's REMAINING prepaid days
    ///         = immutable term − consumed. Non-rental loans never advance
    ///         `lastDeductTime`, so this returns the full `durationDays`.
    /// @dev    ASSUMES `durationDays` is the IMMUTABLE origination term (the
    ///         D1 model). Loans created after the D1 upgrade satisfy this;
    ///         mainnet rollouts are always fresh (no pre-upgrade rentals carry
    ///         over — see RefreshAllFacetsInPlace policy), so the derivation is
    ///         exact there.
    function remainingRentalDays(Loan storage loan) internal view returns (uint256) {
        uint256 consumed = consumedRentalDays(loan);
        // Clamp so a view can never revert even if consumed overruns the term.
        return consumed >= uint256(loan.durationDays) ? 0 : uint256(loan.durationDays) - consumed;
    }

    /// @notice #901 — the rental days that have ACCRUED and are not yet paid,
    ///         as of now: the rental days USED since `startTime` (any part of a
    ///         day counts as the whole day, and at least one day is owed),
    ///         capped at the agreed term, minus the days already consumed
    ///         (`consumedRentalDays`).
    /// @dev    #2741 — counting only COMPLETED days let a renter accept, use
    ///         what the user right unlocks, and return the NFT the same day
    ///         (or in the same transaction) for nothing. So elapsed time rounds
    ///         UP to whole days, with a one-day minimum for a close in the
    ///         acceptance block. Rounding up, rather than counting every day
    ///         that has begun, keeps an exact day boundary from billing a day
    ///         nobody used, which matters at an obligation handover, where the
    ///         incoming renter's own days start at that instant. A day already
    ///         paid by the daily deduction or a rental partial is consumed and
    ///         is not billed twice.
    ///
    ///         The single rule for in-term rent owed at a close. Rent is never
    ///         billed past the agreed term: a rental closed after maturity owes
    ///         at most its remaining prepaid days, and the overdue time is
    ///         charged as the rental late fee (drawn from the buffer), not as
    ///         extra rent days — so a fully-overdue rental consumes exactly its
    ///         whole remaining prepayment. Without the cap, a rental repaid
    ///         inside grace with days left undeducted billed more days than the
    ///         prepayment funds and reverted `InsufficientPrepay`, leaving
    ///         default as the only way out. Days prepaid ahead of time by a
    ///         rental partial (`lastDeductTime` in the future) count as
    ///         consumed, so they read as zero owed rather than underflowing.
    ///         Never exceeds `remainingRentalDays`.
    function accruedUnpaidRentalDays(Loan storage loan) internal view returns (uint256) {
        uint256 st = uint256(loan.startTime);
        uint256 used = 0;
        if (block.timestamp >= st) {
            used = (block.timestamp - st + 1 days - 1) / 1 days;
            if (used == 0) used = 1;
        }
        uint256 term = uint256(loan.durationDays);
        if (used > term) used = term;
        uint256 consumed = consumedRentalDays(loan);
        return used > consumed ? used - consumed : 0;
    }

    /// @notice #641 — a loan's interest-accrual ORIGIN: the dedicated
    ///         `interestAccrualStart` clock (re-stamped by a partial WITHOUT
    ///         moving the term/maturity), falling back to the immutable
    ///         `startTime` for loans that predate the field. The canonical
    ///         accessor every interest computation (in `LibEntitlement` AND the
    ///         inline ones in Preclose / EarlyWithdrawal / AutoLifecycle /
    ///         Defaulted / Refinance) reads, so a partial's reduced-principal
    ///         re-anchor is honoured everywhere. `interestAccrualStart` is set
    ///         to a real timestamp at origination, so `!= 0` cleanly tells a
    ///         post-#641 loan from a legacy one.
    function interestAccrualStartOf(Loan storage loan) internal view returns (uint256) {
        return loan.interestAccrualStart != 0
            ? uint256(loan.interestAccrualStart)
            : uint256(loan.startTime);
    }

    /// @notice T-034 — interval-in-days lookup for a cadence enum value.
    /// @dev Pure helper (no storage reads) so callers can fold it inline
    ///      cheaply. Returns 0 for `None` (the no-cadence sentinel) so
    ///      arithmetic that adds the result to a timestamp short-circuits
    ///      to "no checkpoint" automatically. See
    ///      docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §2.4.
    function intervalDays(
        PeriodicInterestCadence cadence
    ) internal pure returns (uint256) {
        if (cadence == PeriodicInterestCadence.Monthly)
            return PERIODIC_INTERVAL_MONTHLY_DAYS;
        if (cadence == PeriodicInterestCadence.Quarterly)
            return PERIODIC_INTERVAL_QUARTERLY_DAYS;
        if (cadence == PeriodicInterestCadence.SemiAnnual)
            return PERIODIC_INTERVAL_SEMI_ANNUAL_DAYS;
        if (cadence == PeriodicInterestCadence.Annual)
            return PERIODIC_INTERVAL_ANNUAL_DAYS;
        return 0; // None
    }

    /// @notice External view exposing the current grace-bucket schedule.
    ///         Returns an empty array when storage is unconfigured (the
    ///         compile-time defaults in `gracePeriod()` are in force).
    /// @dev Read by the admin console's GraceBucketsCard via
    ///      ConfigFacet.getGraceBuckets — kept here as a library helper
    ///      so callers don't have to know storage layout.
    function getGraceBucketsConfigured()
        internal
        view
        returns (GraceBucket[] memory)
    {
        return storageSlot().graceBuckets;
    }

    /// @notice Per-slot policy bounds for the fixed 6-slot grace schedule
    ///         (T-044). Returns the inclusive bounds the setter validates
    ///         each slot against; the admin console reads the same view
    ///         to render per-row min/max hints.
    ///
    ///         Slot semantics:
    ///         | Slot | Default tier | maxDays bounds | grace bounds |
    ///         |------|--------------|----------------|--------------|
    ///         | 0    | < 7 days     | [1, 14]        | [1h,  5d]    |
    ///         | 1    | < 30 days    | [7, 60]        | [1h, 15d]    |
    ///         | 2    | < 90 days    | [30, 180]      | [1d, 30d]    |
    ///         | 3    | < 180 days   | [90, 270]      | [3d, 45d]    |
    ///         | 4    | < 365 days   | [180, 540]     | [7d, 60d]    |
    ///         | 5    | catch-all    | (must == 0)    | [14d, 90d]   |
    ///
    /// @param slot 0-indexed slot id (must be < GRACE_BUCKETS_FIXED_COUNT).
    /// @return minDays Lower bound on `maxDurationDays` for this slot.
    ///         For slot 5 (catch-all) returns 0 to indicate the only
    ///         legal value is 0.
    /// @return maxDays Upper bound on `maxDurationDays`. For slot 5
    ///         returns 0 to enforce the catch-all marker.
    /// @return minGrace Lower bound on `graceSeconds` for this slot.
    /// @return maxGrace Upper bound on `graceSeconds` for this slot.
    function graceSlotBounds(
        uint256 slot
    )
        internal
        pure
        returns (
            uint256 minDays,
            uint256 maxDays,
            uint256 minGrace,
            uint256 maxGrace
        )
    {
        if (slot == 0) return (1, 14, 1 hours, 5 days);
        if (slot == 1) return (7, 60, 1 hours, 15 days);
        if (slot == 2) return (30, 180, 1 days, 30 days);
        if (slot == 3) return (90, 270, 3 days, 45 days);
        if (slot == 4) return (180, 540, 7 days, 60 days);
        if (slot == 5) return (0, 0, 14 days, 90 days);
        revert("graceSlotBounds: slot out of range");
    }

    /// @dev Late fee schedule: 1% on the first day past due, +0.5% each
    ///      subsequent day, capped at 5% of principal. Returns 0 until the
    ///      loan's effective maturity ({LibLoanClock.maturity}), so no late
    ///      fee is charged for time the protocol was paused (#668 / #935).
    ///      The maturity is worked out here, never passed in, so no caller
    ///      can price the fee against a deadline the pause credit missed.
    /// @param loanId  Loan id.
    /// @return fee    Late fee in principal units (BPS-scaled).
    function calculateLateFee(uint256 loanId) internal view returns (uint256 fee) {
        return calculateLateFeeAt(loanId, block.timestamp);
    }

    /// @dev #2740 — {calculateLateFee} priced at `asOfTimestamp` instead of
    ///      now. The collateral-sale floor reads a loan's settlement at a
    ///      chosen instant (a Dutch listing's legs are fixed at the auction's
    ///      end), and a sale that closes the loan inside grace is a repayment
    ///      that owes the late fee like any other.
    function calculateLateFeeAt(uint256 loanId, uint256 asOfTimestamp)
        internal
        view
        returns (uint256 fee)
    {
        Loan storage loan = storageSlot().loans[loanId];
        return lateFeeOnPrincipal(loan, loan.principal, asOfTimestamp);
    }

    /// @dev The late-fee rate `loan` owes at `asOfTimestamp`, in BPS of the
    ///      principal it is charged on: {lateFeeBpsAt} measured from the
    ///      loan's own late-fee start ({LibLoanClock.lateFeeStart}). The one
    ///      reading of the schedule for an ERC-20 loan; every late fee below
    ///      is this rate on some principal.
    function loanLateFeeBpsAt(Loan storage loan, uint256 asOfTimestamp) internal view returns (uint256) {
        return lateFeeBpsAt(LibLoanClock.lateFeeStart(loan, asOfTimestamp), asOfTimestamp);
    }

    /// @dev The late fee on `principalAmount` of `loan`'s principal at
    ///      `asOfTimestamp` ({loanLateFeeBpsAt}, rounded down). The whole
    ///      principal for a full settlement ({calculateLateFeeAt}); the part a
    ///      partial repayment retires after the due date, so retiring the
    ///      principal in parts never escapes the fee the whole would owe.
    function lateFeeOnPrincipal(Loan storage loan, uint256 principalAmount, uint256 asOfTimestamp)
        internal
        view
        returns (uint256)
    {
        return (principalAmount * loanLateFeeBpsAt(loan, asOfTimestamp)) / BASIS_POINTS;
    }

    /// @dev The late-fee schedule, in BPS of the principal the fee is based
    ///      on: 1% on the first day past due, 0.5% more each further day,
    ///      capped at 5%. Constants, not settings: no role can change them.
    uint256 internal constant LATE_FEE_FIRST_DAY_BPS = 100;
    uint256 internal constant LATE_FEE_PER_DAY_BPS = 50;
    uint256 internal constant LATE_FEE_CAP_BPS = 500;

    /// @dev #2427 — the late-fee rate {calculateLateFee} applies, in BPS of
    ///      principal: 0 within `endTime`, then 1% on the first day past due,
    ///      +0.5% each subsequent day, capped at 5%. Split out so a caller can
    ///      price the fee on a principal other than the loan's stored one.
    function lateFeeBps(uint256 endTime) internal view returns (uint256) {
        return lateFeeBpsAt(endTime, block.timestamp);
    }

    /// @dev #2740 — {lateFeeBps} at `asOfTimestamp` instead of now.
    ///      The one late-fee schedule: {LATE_FEE_FIRST_DAY_BPS} on the first
    ///      day past due, {LATE_FEE_PER_DAY_BPS} more each further day, never
    ///      above {LATE_FEE_CAP_BPS}. The ERC-20 and the rental late fees both
    ///      read it, and `ConfigFacet.getLateFeeSchedule` reports it.
    function lateFeeBpsAt(uint256 endTime, uint256 asOfTimestamp) internal pure returns (uint256) {
        if (asOfTimestamp <= endTime) return 0;

        uint256 daysLate = (asOfTimestamp - endTime) / 1 days;
        uint256 feeBps = LATE_FEE_FIRST_DAY_BPS + (daysLate * LATE_FEE_PER_DAY_BPS);
        if (feeBps > LATE_FEE_CAP_BPS) feeBps = LATE_FEE_CAP_BPS;
        return feeBps;
    }

    /// @dev NFT-rental late fee (#998 S8 / #1004). The shared
    ///      {calculateLateFee} bases the fee on `loan.principal`, which is
    ///      correct for an ERC-20 loan (whole principal) but wrong for a
    ///      rental — there `loan.principal` is the PER-DAY fee, so the fee
    ///      never scaled with the size of the overdue obligation. This
    ///      rental variant bases the fee on the WHOLE AGREED RENT
    ///      `principal × durationDays`, where `durationDays` is the immutable
    ///      origination term (#1188). It is not reduced by the days already
    ///      paid, whether by `autoDeductDaily` or a `repayPartial` prepayment:
    ///      the fee prices holding the NFT past maturity, and basing it on
    ///      the days still owed let a rental prepaid in full owe no late fee
    ///      at all (#3170, owner decision 2026-11-05).
    ///
    ///      The fee is capped two ways: the historical 5% penalty ceiling on
    ///      the slope, AND — load-bearingly — clamped to the loan's OWN
    ///      pre-funded `bufferAmount`. The clamp reads the per-loan
    ///      `loan.bufferAmount` (snapshotted at origination) rather than the
    ///      live `rentalBufferBps` config: a rental opened while the config was
    ///      below 5% pre-funded a smaller buffer, and if governance later
    ///      raised the config a live-config cap would compute a fee the buffer
    ///      can't cover, reverting `InsufficientPrepay` and bricking the very
    ///      close-out this protects (Codex #1096 P1). Clamping to the actual
    ///      pre-funded buffer guarantees `fee <= bufferAmount` under ANY later
    ///      config change — RepayFacet funds the rental late fee from
    ///      `bufferAmount`.
    ///      Like {calculateLateFee}, it runs from the rental's effective
    ///      maturity, so paused time is never charged (#668 / #935).
    /// @param loanId  Rental loan id.
    /// @return fee    Late fee in prepay-asset units.
    function calculateRentalLateFee(uint256 loanId) internal view returns (uint256 fee) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 endTime = LibLoanClock.lateFeeStart(loan, block.timestamp);

        // The same schedule as the ERC-20 late fee ({lateFeeBpsAt}).
        uint256 feePercent = lateFeeBpsAt(endTime, block.timestamp);
        if (feePercent == 0) return 0;

        // #3170 (owner decision 2026-11-05) — base the fee on the WHOLE agreed
        // rent (daily fee × the immutable `durationDays` term). The fee prices
        // keeping the NFT past maturity, so it must not depend on how the rent
        // was paid: on the remaining days (#1188) a rental prepaid in full by a
        // partial repay owed no late fee for the whole grace window.
        fee = (loan.principal * uint256(loan.durationDays) * feePercent) / 10000;

        // Clamp to the loan's ACTUAL pre-funded buffer (per-loan snapshot, not
        // the mutable global config), so the buffer always covers the fee.
        if (fee > loan.bufferAmount) fee = loan.bufferAmount;
    }

    /**
     * @notice Sets trade allowance between two countries (owner-only).
     * @dev Bidirectional by default (sets both A->B and B->A); for asymmetric, call twice.
     *      Uses keccak256 for string hashing to save gas.
     *      Callable via a facet (e.g., ProfileFacet) by Diamond owner.
     * @param countryA ISO code for country A.
     * @param countryB ISO code for country B.
     * @param allowed True to allow trade, false to block.
     */
    function setTradeAllowance(
        string memory countryA,
        string memory countryB,
        bool allowed
    ) internal {
        // Access control enforced by calling facet via onlyRole modifier
        Storage storage s = storageSlot();
        bytes32 hashA = keccak256(bytes(countryA));
        bytes32 hashB = keccak256(bytes(countryB));
        s.allowedTrades[hashA][hashB] = allowed;
        s.allowedTrades[hashB][hashA] = allowed; // Bidirectional; remove if asymmetric needed
    }

    /**
     * @notice Checks if two countries can trade.
     * @dev PHASE 1 BEHAVIOR: country-pair restrictions are disabled at the
     *      protocol level. This always returns `true` regardless of the
     *      `allowedTrades` mapping, so any two users may transact
     *      irrespective of the countries stored on their profiles. The
     *      mapping and its setter {setTradeAllowance} are preserved so
     *      governance can re-activate pair-based sanctions in Phase 2
     *      without a storage migration — callers should treat the return
     *      value as load-bearing even though it's a no-op today.
     *      (silences unused-parameter warnings — `countryA` / `countryB`
     *      are read in the Phase-2 branch below.)
     * @param countryA ISO code for country A.
     * @param countryB ISO code for country B.
     * @return canTrade Always `true` in Phase 1.
     */
    function canTradeBetween(
        string memory countryA,
        string memory countryB
    ) internal pure returns (bool canTrade) {
        countryA;
        countryB;
        return true;
    }

    /**
     * @notice Gated, default-DENY country-pair check. Returns `true` only
     *         when governance has explicitly whitelisted the pair via
     *         {setTradeAllowance}; an unset entry (and self-trade) is
     *         denied.
     * @dev    NOT used by the retail Vaipakam deploy. The retail flow goes
     *         through {canTradeBetween} which is hardcoded to `true`.
     *         This helper exists for two reasons:
     *           1. The industrial-fork variant of the protocol switches
     *              the gate on without a storage-layout migration; that
     *              fork's facets call this function instead of the pure
     *              one.
     *           2. Test coverage: `CountryPairGatedTest` exercises the
     *              storage-driven semantics (whitelist, symmetry, missing
     *              pair => deny) so the gated branch stays truthful even
     *              while it's dormant on retail.
     *         Both helpers share the same `s.allowedTrades` storage —
     *         {setTradeAllowance} writes are visible to both, so the
     *         retail deploy can ship pre-populated whitelists for a
     *         later cutover without rewriting the setter API.
     * @param  countryA ISO-3166 alpha-2 / alpha-3 code (whatever the
     *         operator standardised on; comparison is keccak-by-bytes).
     * @param  countryB Same encoding as `countryA`.
     * @return canTrade  `true` iff `s.allowedTrades[hashA][hashB]` is set.
     */
    function _canTradeBetweenStorageGated(
        string memory countryA,
        string memory countryB
    ) internal view returns (bool canTrade) {
        Storage storage s = storageSlot();
        bytes32 hashA = keccak256(bytes(countryA));
        bytes32 hashB = keccak256(bytes(countryB));
        return s.allowedTrades[hashA][hashB];
    }

    /// @dev Set the v3-style AMM factory used by OracleFacet's liquidity
    ///      classification. Owner-only. Setting to `address(0)` fail-closes
    ///      every asset to Illiquid.
    /// @param newUniswapV3Factory v3-style AMM factory contract address.
    function setUniswapV3Factory(address newUniswapV3Factory) internal {
        LibDiamond.enforceIsContractOwner();
        Storage storage s = storageSlot();
        emit UniswapV3FactorySet(s.uniswapV3Factory, newUniswapV3Factory);
        s.uniswapV3Factory = newUniswapV3Factory;
    }

    // ─── #2685 — every chain-level oracle setting announces its change ──
    // Each setter above emits the previous and the new value, so off-chain
    // monitoring and the indexer's config snapshot see a change in the
    // transaction that made it. Until #2685 these eight wrote silently.

    /// @notice Emitted when the v3-style AMM factory used for liquidity
    ///         classification changes.
    /// @custom:event-category informational/config
    event UniswapV3FactorySet(address indexed previous, address indexed next);

    /// @notice Emitted on every change to the autonomous tier-LTV
    ///         peer-protocol read addresses (Phase 3 of
    ///         AutonomousLtvAndOracleFallback.md). Off-chain monitoring
    ///         watches this so a governance change is publicly
    ///         observable.
    /// @custom:event-category informational/config
    event PeerProtocolAddressesSet(
        address aaveV3PoolDataProvider,
        address compoundV3Comet,
        address morphoBlue
    );

    /// @notice Emitted on every change to a tier's reference asset
    ///         list (Phase 4 of AutonomousLtvAndOracleFallback.md).
    ///         Constitution-level setting; off-chain monitoring
    ///         watches for governance changes.
    /// @custom:event-category informational/config
    event TierReferenceAssetsSet(uint8 indexed tier, address[] assets);

    /// @dev #3547 — the tier's GOVERNANCE CEILING: no tier init-LTV, peer
    ///      derived or default, is ever above it. Tier indices 1, 2, 3
    ///      (Tier 0 is "untierable" and returns 0: the asset is not
    ///      accepted at all).
    ///
    ///      Reads the governance override from `s.tierLtvParams[tier]`
    ///      when set (non-zero ceil = "configured" indicator); otherwise
    ///      the library constants (55 / 69 / 82%). Bounded by
    ///      `MAX_TIER_INIT_LTV_BPS_CEIL` at the setter.
    function tierLtvCeilBps(uint8 tier) internal view returns (uint16) {
        if (tier == 0 || tier > MAX_LIQUIDITY_TIER) return 0;
        uint16 ceil = storageSlot().tierLtvParams[tier].ceilBps;
        if (ceil != 0) return ceil;
        if (tier == 1) return TIER1_LTV_CEIL_BPS;
        if (tier == 2) return TIER2_LTV_CEIL_BPS;
        return TIER3_LTV_CEIL_BPS;
    }

    /// @dev Per-tier haircut (BPS) applied to the peer-consensus
    ///      reading before it is cached. Reads governance override
    ///      from `s.tierLtvParams[tier].haircutBps`; zero falls
    ///      through to the library constant (Phase 7).
    ///
    ///      Note: a configured-haircut value of zero can't be
    ///      distinguished from "never configured" at the storage
    ///      level — the convention is that callers configure the ceiling
    ///      and haircut together (atomically, for every tier), and a
    ///      non-zero ceil acts as the "configured" indicator for both. A governance-set 0pp haircut is therefore
    ///      indistinguishable from the library 0pp default for Tier 1 /
    ///      Tier 2 (which already default to 0pp), and for Tier 3 the
    ///      library default of 500 (5pp) is what governance would
    ///      typically inherit anyway.
    function tierLtvHaircutBps(uint8 tier) internal view returns (uint16) {
        if (tier == 0 || tier > MAX_LIQUIDITY_TIER) return 0;
        TierLtvParams storage p = storageSlot().tierLtvParams[tier];
        if (p.ceilBps != 0) {
            return p.haircutBps;
        }
        if (tier == 1) return TIER1_LTV_HAIRCUT_BPS;
        if (tier == 2) return TIER2_LTV_HAIRCUT_BPS;
        return TIER3_LTV_HAIRCUT_BPS;
    }

    /// @dev Effective tier-LTV the loan-init gate consults. Every reader
    ///      (loan init, offer bounds, the match path, the views) goes
    ///      through here, so the rule below is the only one.
    ///
    ///      #3547 (owner decision 2026-11-11) — two numbers per tier:
    ///      - the DEFAULT, `cfgTierMaxInitLtvBps(tier)` (50 / 60 / 65% until
    ///        `setTierMaxInitLtvBps` sets others), and
    ///      - the GOVERNANCE CEILING, {tierLtvCeilBps} (55 / 69 / 82% until
    ///        `setTierLtvParams` sets others).
    ///      A USABLE peer reading replaces the default, lower or higher; the
    ///      result is then never above the ceiling:
    ///
    ///          value = usable peer reading ? cached : default
    ///          return min(value, ceiling)
    ///
    ///      A peer reading is usable while peer reads are not paused (#633)
    ///      and its cache entry is at most 14 days old. A reading above the
    ///      ceiling is clipped to it here, at the read, so a ceiling
    ///      governance lowers binds the next loan with no refresh (#2736),
    ///      and one it raises admits a stored reading up to the new ceiling.
    ///      A reading below the old box floor is honoured: peers lowering
    ///      what they lend against lowers ours. A paused or stale reading
    ///      falls back to the default, never to an older peer value.
    ///      Tier 0 always returns 0 (asset not classified: the caller
    ///      rejects before reaching this).
    function effectiveTierMaxInitLtvBps(uint8 tier) internal view returns (uint16) {
        if (tier == 0 || tier > MAX_LIQUIDITY_TIER) return 0;
        Storage storage s = storageSlot();
        uint256 value = cfgTierMaxInitLtvBps(tier);
        if (!s.protocolCfg.peerLtvReadsPaused) {
            TierLtvCacheEntry storage entry = s.tierLtvCache[tier];
            if (
                entry.lastRefreshedAt > 0 &&
                block.timestamp - uint256(entry.lastRefreshedAt) <= TIER_LTV_CACHE_HARD_TTL
            ) {
                value = entry.ltvBps;
            }
        }
        uint256 ceil = tierLtvCeilBps(tier);
        return uint16(value < ceil ? value : ceil);
    }

    // ─── FlashLoanLiquidationPath.md — per-tier discount accessors ─────

    /// @dev Per-tier liquidator-discount bounds (BPS). Constitution-
    ///      level: changing these requires a source change + audit,
    ///      not a config call. The setter clamps governance writes
    ///      inside this box; loan-side reads never consult bounds
    ///      directly — they go through `effectiveTierLiqDiscountBps`.
    function tierLiqDiscountBoundsBps(uint8 tier)
        internal
        pure
        returns (uint16 floorBps, uint16 ceilBps)
    {
        if (tier == 1) return (TIER1_LIQ_DISCOUNT_FLOOR_BPS, TIER1_LIQ_DISCOUNT_CEIL_BPS);
        if (tier == 2) return (TIER2_LIQ_DISCOUNT_FLOOR_BPS, TIER2_LIQ_DISCOUNT_CEIL_BPS);
        if (tier == 3) return (TIER3_LIQ_DISCOUNT_FLOOR_BPS, TIER3_LIQ_DISCOUNT_CEIL_BPS);
        return (0, 0);
    }

    /// @dev Library default discount per tier — used when the
    ///      `protocolCfg.tier{N}LiqDiscountBps` slot is zero (i.e.
    ///      governance has never overridden). Sit at the user-ratified
    ///      figures inside their respective safety boxes.
    function tierLiqDiscountLibraryDefaultBps(uint8 tier)
        internal
        pure
        returns (uint16)
    {
        if (tier == 1) return TIER1_LIQ_DISCOUNT_DEFAULT_BPS;
        if (tier == 2) return TIER2_LIQ_DISCOUNT_DEFAULT_BPS;
        if (tier == 3) return TIER3_LIQ_DISCOUNT_DEFAULT_BPS;
        return 0;
    }

    /// @dev Effective liquidator-discount the
    ///      `triggerLiquidationDiscounted` settlement consults. Reads
    ///      the governance override if set (non-zero), else falls
    ///      through to the library default. Tier 0 (unclassified)
    ///      always returns 0 — caller must reject before reaching the
    ///      settlement math. Pre-handover the override slot is
    ///      ADMIN_ROLE-tunable; post-handover it's TimelockController-
    ///      gated (48h).
    function effectiveTierLiqDiscountBps(uint8 tier) internal view returns (uint16) {
        if (tier == 0 || tier > MAX_LIQUIDITY_TIER) return 0;
        ProtocolConfig storage cfg = storageSlot().protocolCfg;
        uint16 override_;
        if (tier == 1) override_ = cfg.tier1LiqDiscountBps;
        else if (tier == 2) override_ = cfg.tier2LiqDiscountBps;
        else override_ = cfg.tier3LiqDiscountBps;
        if (override_ != 0) return override_;
        return tierLiqDiscountLibraryDefaultBps(tier);
    }

    /// @dev Master kill-switch view for the discount path. Mirrors
    ///      the `cfgDepthTieredLtvEnabled` pattern. Default `false`
    ///      on a fresh deploy ⇒ `triggerLiquidationDiscounted` reverts.
    function cfgDiscountPathEnabled() internal view returns (bool) {
        return storageSlot().protocolCfg.discountPathEnabled;
    }

    /// @dev Owner-only setter for a tier's reference asset list. Used
    ///      by `OracleAdminFacet.setTierReferenceAssets`. Passing an
    ///      empty array clears the tier (refreshes for that tier will
    ///      then no-op with `no-reference-assets`).
    function setTierReferenceAssets(uint8 tier, address[] memory assets) internal {
        LibDiamond.enforceIsContractOwner();
        require(
            tier >= 1 && tier <= MAX_LIQUIDITY_TIER,
            "tier out of range"
        );
        Storage storage s = storageSlot();
        delete s.tierReferenceAssets[tier];
        for (uint256 i = 0; i < assets.length; ++i) {
            require(assets[i] != address(0), "zero asset in reference list");
            s.tierReferenceAssets[tier].push(assets[i]);
        }
        emit TierReferenceAssetsSet(tier, assets);
    }

    /// @dev Read a tier's reference asset list. Used by the
    ///      refreshTierLtvCache aggregator + the
    ///      `OracleAdminFacet.getTierReferenceAssets` view.
    function getTierReferenceAssets(uint8 tier) internal view returns (address[] memory) {
        if (tier == 0 || tier > MAX_LIQUIDITY_TIER) return new address[](0);
        return storageSlot().tierReferenceAssets[tier];
    }

    /// @dev Set the per-chain peer-lending-protocol addresses the
    ///      autonomous tier-LTV cache reads. Owner-only — after the
    ///      governance handover the owner is the TimelockController,
    ///      so every change is 48h-gated. Setting any to `address(0)`
    ///      skips that peer in the aggregation (treat as "peer not
    ///      deployed on this chain").
    function setPeerProtocolAddresses(
        address aaveV3PoolDataProvider,
        address compoundV3Comet,
        address morphoBlue
    ) internal {
        LibDiamond.enforceIsContractOwner();
        Storage storage s = storageSlot();
        s.aaveV3PoolDataProvider = aaveV3PoolDataProvider;
        s.compoundV3Comet = compoundV3Comet;
        s.morphoBlue = morphoBlue;
        emit PeerProtocolAddressesSet(aaveV3PoolDataProvider, compoundV3Comet, morphoBlue);
    }

    // ─── Phase 7b.2: Tellor + API3 + chain-level secondary config ──

    // ─── T-033 — Pyth setters + readers with bounded ranges ────────────────

    /// @notice Emitted when the chain's sanctions oracle address changes.
    ///         Off-chain monitoring should alert on a transition to or
    ///         from `address(0)`: zero disables the Tier-1 check, and on a
    ///         chain that has ever configured an oracle it FREEZES the
    ///         service-capacity deposit surface (see {setSanctionsOracle}),
    ///         so the event is worth a human review either way.
    /// @custom:event-category informational/config
    event SanctionsOracleSet(address indexed previous, address indexed next);

    /// @notice Installs the chain's sanctions oracle address (any
    ///         `ISanctionsList`). Owner-only — timelock-gated after the
    ///         governance handover. Setting to `address(0)` disables the
    ///         Tier-1 sanctions screen (it fails open). The service-capacity
    ///         deposit surface is the exception, and it fails CLOSED: once any
    ///         oracle has been installed (the never-cleared
    ///         `sanctionsOracleEverSet` latch, #2459), a zero oracle reads as an
    ///         outage there, so every deposit post and withdrawal defers until an
    ///         oracle — a vendor's, or governance's attested snapshot — is
    ///         installed again. Never set it to
    ///         Chainalysis's retired on-chain oracle (#2443): it still
    ///         answers but no longer updates.
    /// @param oracle The sanctions oracle contract address, or zero.
    function setSanctionsOracle(address oracle) internal {
        LibDiamond.enforceIsContractOwner();
        // #3929 — a non-zero screen must answer: code at the address, and a
        // probe `isSanctioned(address(0))` that returns one well-formed bool.
        // A `try` at the read sites does not catch a return it cannot decode,
        // so a bad address here would hard-revert every screened step instead
        // of following the outage rule. Zero still turns the screen off.
        if (oracle != address(0)) _requireAnsweringScreen(oracle);
        Storage storage s = storageSlot();
        address prev = s.sanctionsOracle;
        s.sanctionsOracle = oracle;
        if (oracle != address(0)) s.sanctionsOracleEverSet = true; // the latch never clears (#2459 r1)
        emit SanctionsOracleSet(prev, oracle);
    }

    /// @dev #3929 — refuse a screen address that cannot answer a read.
    function _requireAnsweringScreen(address oracle) private view {
        if (oracle.code.length == 0) revert IVaipakamErrors.SanctionsOracleInvalid(oracle);
        (bool ok, bytes memory ret) =
            oracle.staticcall(abi.encodeWithSelector(ISanctionsList.isSanctioned.selector, address(0)));
        if (!ok || ret.length != 32) revert IVaipakamErrors.SanctionsOracleInvalid(oracle);
        if (abi.decode(ret, (uint256)) > 1) revert IVaipakamErrors.SanctionsOracleInvalid(oracle);
    }

    /// @notice #1222 M3 B2-b — TRUE when this chain is a reward-mesh
    ///         MIRROR: explicitly non-canonical AND a canonical chain is
    ///         configured (the same pair `RewardReporterFacet.closeDay`
    ///         forks on). An unconfigured deployment (both defaults) behaves
    ///         canonically, so single-chain deploys and the canonical Base
    ///         chain keep the canonical claim semantics. Used to fail-closed
    ///         mirror armed-day pricing until B2-d arms mirror consumption.
    function isMirrorRewardChain(
        Storage storage s
    ) internal view returns (bool) {
        return rewardRole(s) == RewardRole.Mirror;
    }

    /// @notice #1566 closure 3 — this Diamond's reward-mesh role, resolved
    ///         TOTALLY. Replaces reading the two-valued
    ///         {isMirrorRewardChain} negation at fourteen sites, each of
    ///         which independently decided *am I bounded* and *do I record*
    ///         from one boolean that had no case for a chain which is
    ///         neither canonical nor a mirror.
    ///
    ///         That missing case failed in two directions at once — the same
    ///         expression made the delivered bound `max` (fail-OPEN) while
    ///         stopping every paid-side writer, and made mirror-only
    ///         authorization gates deny (fail-CLOSED). No single boolean
    ///         value is right for both, which is why the fix is a role rather
    ///         than a better boolean.
    ///
    ///         **Four states, not three.** `!canonical && baseChainId == 0`
    ///         is not the detached role — it is the detached role UNIONED
    ///         with a never-configured deployment, and the two want opposite
    ///         behaviour. {Storage.rewardRoleConfigured} carries the bit that
    ///         separates them; see its natspec for why the distinction cannot
    ///         be inferred from the other two fields.
    ///
    /// @dev    {isMirrorRewardChain} is now defined AS `role == Mirror` and is
    ///         exactly equivalent to the expression it replaced — the Mirror
    ///         arm is reached only when `!isCanonicalRewardChain` (Canonical
    ///         returned already) and `baseChainId != 0`. So every existing
    ///         reader keeps its behaviour verbatim, and the roles they had no
    ///         way to distinguish become nameable without a flag day. Callers
    ///         that must treat `Detached` differently read {rewardRole}
    ///         directly.
    /// @param s Diamond storage.
    /// @return The resolved role.
    function rewardRole(
        Storage storage s
    ) internal view returns (RewardRole) {
        if (s.isCanonicalRewardChain) return RewardRole.Canonical;
        if (s.baseChainId != 0) return RewardRole.Mirror;
        return s.rewardRoleConfigured
            ? RewardRole.Detached
            : RewardRole.Unconfigured;
    }

    /// @notice #903 — the chain this deployment takes Base's reward word
    ///         from, by kind of traffic.
    ///         - A Mirror takes both kinds (tier traffic and the day
    ///           broadcast) from its configured `baseChainId`.
    ///         - A Detached deployment takes the DAY BROADCAST ONLY, and only
    ///           from the base it detached from
    ///           (`rewardDetachedFromBaseChainId`): a day the old Base
    ///           finalized before the detach must still land. Tier traffic
    ///           there has no authorised source; it is refused and stays a
    ///           failed, re-executable CCIP message.
    ///         - A canonical or never-configured deployment receives no
    ///           Base-to-mirror reward traffic of either kind.
    /// @param s Diamond storage.
    /// @param dayBroadcast True for the day broadcast, false for tier
    ///        traffic (tier push, tier-table version bump).
    /// @return The authorised source chain id, or 0 when there is none.
    function rewardBaseSourceChainId(
        Storage storage s,
        bool dayBroadcast
    ) internal view returns (uint32) {
        RewardRole role = rewardRole(s);
        if (role == RewardRole.Mirror) return s.baseChainId;
        if (role == RewardRole.Detached && dayBroadcast) {
            return s.rewardDetachedFromBaseChainId;
        }
        return 0;
    }

    /// @notice #903 — the ONE source-chain rule for every Base-to-mirror
    ///         reward ingress. The messenger authenticates the CCIP lane and
    ///         the remote peer; this binds the message to the Base chain the
    ///         deployment answers to for that kind of traffic
    ///         (`rewardBaseSourceChainId`), so a second Diamond misconfigured
    ///         as canonical and wired as a peer can neither write tiers nor
    ///         install a day's denominators here. Fails closed when there is
    ///         no such chain.
    /// @param s Diamond storage.
    /// @param sourceChainId The CCIP source chain the messenger authenticated.
    /// @param dayBroadcast True for the day broadcast, false for tier traffic.
    function requireRewardBaseSource(
        Storage storage s,
        uint256 sourceChainId,
        bool dayBroadcast
    ) internal view {
        uint32 expected = rewardBaseSourceChainId(s, dayBroadcast);
        if (expected == 0 || sourceChainId != expected) {
            revert IVaipakamErrors.WrongSourceChain(sourceChainId, expected);
        }
    }

    /// @notice Read-through helper: true iff the configured oracle
    ///         reports `who` as currently sanctioned. Returns false
    ///         when no oracle is configured (the gate is disabled)
    ///         OR when the oracle call reverts (fail-open on
    ///         infrastructure failure — the alternative would brick
    ///         every interaction on the chain whenever the oracle has
    ///         an outage, which would over-react to an availability
    ///         issue).
    ///
    /// ─── Sanctions enforcement policy (Phase 1, retail deploy) ───
    ///
    /// The retail deploy may have a sanctions oracle configured (on
    /// mainnets, Vaipakam's own `SanctionsList`, #2443). When set, the gate splits the
    /// callable surface into two tiers:
    ///
    /// **Tier 1 — BLOCK** when `msg.sender` is sanctioned (revert
    /// with `ProfileFacet.SanctionedAddress(who)`). Any entry point
    /// that creates new state or routes funds TO the caller:
    ///   - `OfferCreateFacet.createOffer` / `OfferAcceptFacet.acceptOffer`
    ///     (creator + acceptor checks)
    ///   - `VaultFactoryFacet.getOrCreateUserVault` (no vault ever
    ///     exists for a sanctioned wallet)
    ///   - `ClaimFacet.claimAsLender` / `claimAsBorrower` (funds OUT)
    ///   - `RewardClaimFacet.claimInteractionRewards` /
    ///     `claimInteractionRewardsTo` (funds OUT) — screened with
    ///     {assertRecipientNotBarred}, not this helper: a wallet carrying a
    ///     committed flag is refused during an oracle outage too, so the claim
    ///     pauses in step with the reward-expiry clock, which reads the same
    ///     predicate
    ///   - `VPFIDiscountFacet.depositVPFIToVault` / `withdrawVPFIFromVault`
    ///     (no VPFI accumulates in, or leaves, a sanctioned wallet's vault)
    ///   - every liquidation and every periodic settlement, single-asset or
    ///     basket (`RiskFacet` and its split, discounted and match siblings,
    ///     `BasketLiquidationFacet`, `RepayPeriodicFacet`,
    ///     `BasketOpenStepFacet`): the caller picks the route and may be paid.
    ///     Screened with {assertRecipientNotBarred} (see the line below)
    ///   - `EarlyWithdrawalFacet.createLoanSaleOffer` /
    ///     `EarlyWithdrawalDirectFacet.sellLoanViaBuyOffer` (lender exits early)
    ///   - `PrecloseFacet.transferObligationViaOffer` (funds + state)
    ///   - a refinance (funds + new loan state), screened through the
    ///     accept of its tagged offer and `RefinanceFacet`'s holder screen
    ///
    /// **Tier 2 — ALLOW** even when `msg.sender` is sanctioned. Each
    /// entry point either CLOSES exposure to the sanctioned party or
    /// is a permissionless safety action that benefits the
    /// non-sanctioned counterparty:
    ///   - `RepayFacet.repayLoan` / `repayPartial` — closes the loan,
    ///     unsanctioned lender gets paid. Refusing this would force
    ///     default → liquidation, which routes the same value through
    ///     a worse path; counter-productive for compliance.
    ///   - `AddCollateralFacet.addCollateral` — borrower puts MORE
    ///     skin in to keep loan healthy; pro-protocol.
    ///   - `StandingInstructionFacet.runPayments` and
    ///     `FallbackCustodyFacet.finishFallbackInKind` — the caller picks
    ///     nothing and is paid nothing (PLT-063).
    ///
    /// The line for a step anyone may send (PLT-066): where the caller picks
    /// the sale route, a flagged caller is refused, a party to the loan or
    /// not. The defaults (`DefaultedFacet.triggerDefault`,
    /// `BasketLiquidationFacet.triggerBasketDefault`), the exit runs
    /// (`ExitInstructionFacet` / `BasketExitFacet`), the liquidations and the
    /// periodic settlements screen `msg.sender` with
    /// {assertRecipientNotBarred}: open while the list can't be read, except
    /// to a wallet already confirmed flagged (PLT-065). The reward of each is
    /// decided with its bool twin, {isRecipientBarred}. They screen the caller only: a
    /// flagged lender, borrower or instruction holder never holds back
    /// someone else's call, and what it is owed is held.
    ///
    /// ─── Legal reasoning for Tier-2 carve-outs ───
    ///
    /// Liquidation of a sanctioned-borrower's collateral is allowed
    /// because the lender's claim was established BEFORE the
    /// sanction (security interest in the collateral, contractually
    /// pledged at loan-init). Executing on a pre-existing security
    /// interest is the pattern OFAC General Licenses authorize for
    /// "wind-down of contracts entered into prior to designation".
    /// The sanctioned party's residual interest (collateral surplus
    /// after debt + bonus) stays frozen in their own vault — Tier-1
    /// blocks `claimAsBorrower`, so no value flows to the sanctioned
    /// wallet. Lender (unsanctioned) receives principal+interest;
    /// liquidator (must be unsanctioned, Tier-1 blocks the bonus)
    /// receives the 3% bonus. Sanctioned residue is held but not
    /// transferred to any other address.
    ///
    /// ─── What about funds frozen in a sanctioned wallet's vault? ───
    ///
    /// The protocol does not seize, redirect, or release these funds.
    /// They remain in the sanctioned wallet's own vault and become
    /// claimable again if the oracle delists the address. This is
    /// the same behaviour as Circle's USDC blocklist — frozen, not
    /// seized. The frontend communicates this to a sanctioned wallet
    /// when it connects; the public Terms of Service carries one
    /// generic disclosure line about restricted access. Interaction
    /// rewards have their own rule — see the next section.
    ///
    /// ─── Interaction rewards: held apart; forfeited only while flagged ───
    ///
    /// Owner decision 2026-10-14, superseding the 2026-10-02 rule that
    /// forfeited every undelivered entry once a flag CONFIRMED (that rule
    /// never reached a live chain). Two parts, implemented in
    /// `LibRewardSanctions` and applied by every reward settlement path:
    ///  * Reward earned BEFORE the flag is the wallet's. A confirmed wallet's
    ///    undelivered interaction reward is settled into a SET-ASIDE balance
    ///    the Diamond holds (`RewardCustodyRow.SanctionsHeld`) — never
    ///    forfeited — and paid once the flag is revoked, through its own
    ///    claim entry (`claimHeldInteractionRewards`) or the wallet's next
    ///    ordinary claim.
    ///  * Reward earned WHILE a CONFIRMED flag stood is FORFEITED into the
    ///    recycle bucket as `RecycleSource.ForfeitedReward`, by REWARD DAY: a
    ///    confirmed chain of observations names the days from its first
    ///    flagged observation through its last (recorded as a window when
    ///    the chain ends), and a day inside a window forfeits on whichever
    ///    path settles it — the claim walk, a staged day, the legacy per-day
    ///    window or the legacy slice — including the wallet's own claim after
    ///    the flag was revoked. Days nobody observed are not counted, and a
    ///    chain that ended before the interaction launch names no day.
    /// CONFIRMED is `LibRewardSanctions`' rule: the wallet reads Flagged on a
    /// chain of committed, authoritative observations against one oracle that
    /// spans `CONFIRM_SECS` with no gap over `MAX_OBS_GAP_SECS` (anyone may
    /// observe). NEVER on an outage, an unset oracle, a first flag or a broken
    /// chain: until confirmed, a barred wallet's reward is only WITHHELD — its
    /// claim refused, its entries' expiry clock paused, a staged payout
    /// waiting. Reward value already delivered into the wallet's vault stays
    /// frozen with everything else there, and loan value — principal,
    /// interest, collateral, claimables — is
    /// untouched. WHY the split: a loan's value rests on a contract entered
    /// before the listing (the wind-down reasoning above), and reward earned
    /// before the flag is likewise already the wallet's; reward emitted to a
    /// wallet while it stood confirmed-flagged would be the protocol paying a
    /// listed party, which it must not do.
    ///
    /// @param who The address to check.
    function isSanctionedAddress(address who) internal view returns (bool) {
        address oracle = storageSlot().sanctionsOracle;
        if (oracle == address(0)) return false;

        // Recovery-induced ban (T-054 PR-3): if `who` previously
        // declared a sanctioned source via the recovery flow, treat
        // them as sanctioned for as long as that source IS still
        // sanctioned. Source-tracked rather than persistent so the
        // ban auto-unlocks if the underlying address is de-listed.
        address bannedSource = storageSlot().vaultBannedSource[who];
        if (bannedSource != address(0)) {
            try ISanctionsList(oracle).isSanctioned(bannedSource) returns (bool sourceFlagged) {
                if (sourceFlagged) return true;
                // Else fall through: source de-listed → ban lifted →
                // direct check on `who` decides.
            } catch {
                // Oracle call failed — fall through. Direct check on
                // `who` retains the existing fail-open behaviour
                // documented at the top of this block.
            }
        }

        try ISanctionsList(oracle).isSanctioned(who) returns (bool flagged) {
            return flagged;
        } catch {
            return false;
        }
    }

    /// @notice True when an offer's GTT deadline has elapsed. Single
    ///         source-of-truth for the GTC short-circuit (`expiresAt
    ///         == 0`), so every accept / match / preview / cancel call
    ///         reads the deadline through the same predicate.
    /// @dev    Pure of storage writes; takes a storage-pointer so the
    ///         caller pays only the one SLOAD for `expiresAt` (packed
    ///         next to `createdAt` in slot 17 of the Offer struct, so
    ///         on the hot accept-path it usually piggybacks on a slot
    ///         already in the warm cache).
    ///
    ///         `>= expiresAt` (not `>`) — the deadline is exclusive of
    ///         its own second to keep the boundary unambiguous: an offer
    ///         created with `expiresAt = T` cannot be accepted at
    ///         `block.timestamp == T`. The matching MAX_OFFER_EXPIRY_HORIZON
    ///         cap and the createOffer `expiresAt > block.timestamp`
    ///         check use the same convention.
    /// @param offer Storage pointer to the offer being queried.
    /// @return expired `true` iff `expiresAt != 0 && block.timestamp >= expiresAt`.
    function isOfferExpired(Offer storage offer) internal view returns (bool expired) {
        return offerExpiryPassed(offer.expiresAt);
    }

    /// @notice The expiry rule of {isOfferExpired}, on the offer's
    ///         `expiresAt`: 0 is good till cancelled and never expires. The
    ///         reader for an offer held in memory (a match slice, a stored
    ///         offer copied for a preview, or one a fill would create, #3552);
    ///         a memory overload of {isOfferExpired} would be ambiguous for
    ///         every storage caller.
    function offerExpiryPassed(uint64 expiresAt) internal view returns (bool) {
        if (expiresAt == 0) return false;
        return block.timestamp >= uint256(expiresAt);
    }

    /// @notice Mirrors `ProfileFacet.SanctionedAddress` (same name +
    ///         same args ⇒ same EVM selector). Declared here so
    ///         LibVaipakam doesn't have to import ProfileFacet,
    ///         which would create a circular dependency. Consumers
    ///         see identical revert data regardless of which file
    ///         emits.
    error SanctionedAddress(address who);

    /// @notice Tier-1 enforcement helper. Reverts with
    ///         `SanctionedAddress(who)` (selector identical to
    ///         `ProfileFacet.SanctionedAddress`) when `who` is
    ///         flagged by the configured oracle. No-op when the
    ///         oracle is unset or fails open. See the policy block
    ///         above for the full Tier-1 / Tier-2 split.
    /// @dev Plant this at every Tier-1 entry point. Co-located here
    ///      so a single edit point dedups the boilerplate.
    function _assertNotSanctioned(address who) internal view {
        if (isSanctionedAddress(who)) {
            revert SanctionedAddress(who);
        }
    }

    // ─── PLT-065 — the strict OPENING screen ─────────────────────────
    //
    // Two named gates, one read rule ({sanctionsStatus}):
    //  * {assertMayOpenScreen} — for a step that opens a position, takes a
    //    new commitment, brings new money into a vault (other than a cure of
    //    an open loan) or buys from the platform. While the screen is SET and
    //    cannot be read, such a step is refused and nothing moves.
    //  * {_assertNotSanctioned} (above, fail-open) — for a wallet's own
    //    withdrawal and collection and every close-out, which stay open while
    //    the screen cannot be read.
    // An UNSET screen (address zero, the deploy window) passes both: a network
    // with no screen set checks nothing. `contracts/script/check-sanctions-
    // screens.mjs` (pre-deploy step 1d3s) holds the list of opening sites and
    // refuses one that asks the fail-open gate.

    /// @notice Whether the opening screen refuses `who` now: the screen is set
    ///         and `who` is flagged (directly or through a vault's banned
    ///         adoption source, VLT-173), or the screen is set and cannot be read.
    /// @dev    The bool twin of {assertMayOpenScreen} for a step that SKIPS a
    ///         refused party (a fill source, a slot) instead of reverting.
    function openingScreenBlocks(address who) internal view returns (bool) {
        if (storageSlot().sanctionsOracle == address(0)) return false;
        return sanctionsStatus(who) != SanctionsRead.Clean;
    }

    /// @notice {assertMayOpenScreen}'s refusal as encoded revert data (empty
    ///         when it passes), for a step that lists every refusal instead of
    ///         reverting on the first (a preview, a refusal list).
    function openingScreenRefusal(address who) internal view returns (bytes memory) {
        if (storageSlot().sanctionsOracle == address(0)) return "";
        SanctionsRead st = sanctionsStatus(who);
        if (st == SanctionsRead.Flagged) return abi.encodeWithSelector(SanctionedAddress.selector, who);
        if (st == SanctionsRead.Unavailable) {
            return abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        }
        return "";
    }

    /// @notice PLT-065 opening gate. Reverts `SanctionedAddress(who)` when
    ///         `who` reads flagged, and `SanctionsOracleUnavailable()` when the
    ///         screen is set but its read fails (either leg, the vault's banned
    ///         source included). No-op when the screen is unset.
    function assertMayOpenScreen(address who) internal view {
        if (storageSlot().sanctionsOracle == address(0)) return;
        SanctionsRead st = sanctionsStatus(who);
        if (st == SanctionsRead.Flagged) revert SanctionedAddress(who);
        if (st == SanctionsRead.Unavailable) revert IVaipakamErrors.SanctionsOracleUnavailable();
    }

    /// @notice The screen for a SETTING (O* rows of the PLT-065 site list):
    ///         a change that widens what the wallet commits (turns a consent on,
    ///         raises a cap) asks the strict opening gate; one that narrows or
    ///         turns off asks only the fail-open gate, so a wallet can always
    ///         step back while the screen cannot be read.
    function assertSettingScreen(address who, bool widening) internal view {
        if (widening) assertMayOpenScreen(who);
        else _assertNotSanctioned(who);
    }

    /// @notice The committed outage backstop for `who`: the wallet carries a
    ///         confirmed-flagged marker, or its vault is banned from an adoption
    ///         whose source carries one (VLT-173: the ban is the vault's, keyed
    ///         by the account, so it binds the owner wallet in force).
    /// @dev    The one reader of `sanctionsConfirmedFlagged` for an "is this
    ///         party barred while the screen cannot be read" decision. Writers
    ///         (register / self-heal) still write the mapping directly.
    function confirmedFlagged(address who) internal view returns (bool) {
        Storage storage s = storageSlot();
        if (s.sanctionsConfirmedFlagged[who]) return true;
        address src = s.vaultBannedSource[who];
        return src != address(0) && s.sanctionsConfirmedFlagged[src];
    }

    /// @notice FAIL-CLOSED twin of {isSanctionedAddress}/{_assertNotSanctioned}
    ///         (#998 S10 / #1006). Reverts `SanctionedAddress(who)` when `who`
    ///         (or its recovery-declared source) is flagged, AND reverts
    ///         `SanctionsOracleUnavailable()` whenever the oracle is unset or its
    ///         call reverts — i.e. every fail-OPEN `return false` / `catch { return
    ///         false }` leg of {isSanctionedAddress} becomes a fail-CLOSED revert.
    /// @dev    Used ONLY at the sanctioned-locked-proceeds release gate, applied to
    ///         the RECORDED frozen-claimant address (not `msg.sender`), so that
    ///         confirmed-at-close-out freezes cannot silently lift during a
    ///         sanctions-oracle outage. Ordinary (never-locked) claims keep using
    ///         the fail-open {_assertNotSanctioned} on `msg.sender`, so an oracle
    ///         blip never bricks honest users. Mirrors the fail-closed pattern in
    ///         `VaultDepositoryFacet.adoptUntracked`. Reuses the shared
    ///         `IVaipakamErrors.SanctionsOracleUnavailable` + local
    ///         `SanctionedAddress` errors.
    function assertNotSanctionedFailClosed(address who) internal view {
        address oracle = storageSlot().sanctionsOracle;
        // Leg 1 — oracle unset ⇒ fail CLOSED (isSanctionedAddress returns false).
        if (oracle == address(0)) revert IVaipakamErrors.SanctionsOracleUnavailable();

        // Leg 2 — recovery-induced ban: a `who` whose declared recovery source is
        // still flagged is treated as sanctioned. A screen that checked only
        // `who`'s own EOA would let a recovery-banned owner withdraw locked funds
        // once their EOA reads clean, so this leg is load-bearing. On an oracle
        // revert here we must fail CLOSED (isSanctionedAddress falls through /
        // catches to false).
        address bannedSource = storageSlot().vaultBannedSource[who];
        if (bannedSource != address(0)) {
            try ISanctionsList(oracle).isSanctioned(bannedSource) returns (bool sourceFlagged) {
                if (sourceFlagged) revert SanctionedAddress(who);
                // Source de-listed → ban lifted → fall through to the direct check.
            } catch {
                revert IVaipakamErrors.SanctionsOracleUnavailable();
            }
        }

        // Leg 3 — direct check on `who`. Flagged ⇒ SanctionedAddress; oracle
        // revert ⇒ fail CLOSED; clean ⇒ proceed.
        try ISanctionsList(oracle).isSanctioned(who) returns (bool flagged) {
            if (flagged) revert SanctionedAddress(who);
        } catch {
            revert IVaipakamErrors.SanctionsOracleUnavailable();
        }
    }

    /// @notice #1144 (S10 Invariant B) — registry-aware "is this recipient barred
    ///         from a prepay-sale INLINE payout / fill?" read. The fail-closed
    ///         BACKSTOP the prepay-sale fill path consults, with the SAME
    ///         outage-only-registry semantics as the `_assertMovePartyNotSanctioned`
    ///         position-move gate (Codex #1146-r1 P2):
    ///           - no oracle configured (`address(0)`, the disabled regime) ⇒ NOT
    ///             barred (the committed registry is ignored entirely, per §1349);
    ///           - authoritative `Flagged` ⇒ barred;
    ///           - authoritative `Clean` ⇒ NOT barred — a stale/not-yet-refreshed
    ///             marker on a now-clean (or de-listed) wallet never bars, and the
    ///             sync path self-heals it via `syncBuyerSanctionsFlag`;
    ///           - `Unavailable` (oracle set but unreachable — a genuine outage) ⇒
    ///             barred ONLY if the wallet carries a COMMITTED
    ///             `sanctionsConfirmedFlagged` marker (the outage backstop).
    ///         Deliberately NOT `assertNotSanctionedFailClosed`, which hard-reverts
    ///         on ANY outage (bricking an honest holder). `address(0)` (a burned-NFT
    ///         holder resolved via `_ownerOfRaw`) is never barred.
    function isRecipientBarred(address who) internal view returns (bool barred) {
        (barred, ) = recipientBarredRead(who);
    }

    /// @notice #1566 — {isRecipientBarred}'s ONE body, returning also the read
    ///         it decided on. `LibRewardSanctions` splits "barred" into Hold
    ///         and Forfeit by `st` (Flagged vs. the outage backstop) and must
    ///         never re-decide "barred" itself, so the predicate lives here
    ///         once and both readers take it from this function.
    /// @dev    `st` is `Unavailable` WITHOUT a read when `who == 0` or the
    ///         regime is disabled (oracle unset); `barred` is false then, and
    ///         `st` makes no claim about the oracle.
    /// @param  who The recipient to screen.
    /// @return barred Whether `who` is barred, exactly as {isRecipientBarred}.
    /// @return st     The {sanctionsStatus} read `barred` was decided on.
    function recipientBarredRead(address who) internal view returns (bool barred, SanctionsRead st) {
        st = SanctionsRead.Unavailable;
        if (who == address(0)) return (false, st);
        if (storageSlot().sanctionsOracle == address(0)) return (false, st); // disabled regime
        st = sanctionsStatus(who);
        if (st == SanctionsRead.Flagged) return (true, st); // oracle-up authoritative flag
        if (st == SanctionsRead.Clean) return (false, st); // oracle-up clean — stale marker ignored
        return (confirmedFlagged(who), st); // Unavailable ⇒ outage backstop (VLT-173 source included)
    }

    /// @notice #4379 — the owner wallet's own listing, as the steps that pay
    ///         an account's recovery address read it: the clawback, the sweep,
    ///         and the escape when it pays a recovery address. Those steps pay
    ///         an address fixed in advance and screened itself, so they read
    ///         `who` directly, with no declared-source leg; every other screen
    ///         of an owner keeps the full read ({sanctionsStatus}).
    /// @dev    No screen set refuses nothing. Flagged refuses by name. While
    ///         the screen cannot be read, `hard` refuses every call
    ///         (`SanctionsOracleUnavailable`); otherwise `who`'s confirmed-
    ///         flagged marker refuses only while `who` has no declared source.
    ///         The marker's writers record the full read, so for an account
    ///         with a declared source it may stand for that source rather than
    ///         `who`'s own listing, and is not read as `who`'s own.
    function assertOwnerOwnListingClear(address who, bool hard) internal view {
        Storage storage s = storageSlot();
        address oracle = s.sanctionsOracle;
        if (oracle == address(0)) return;
        try ISanctionsList(oracle).isSanctioned(who) returns (bool flagged) {
            if (flagged) revert SanctionedAddress(who);
            return;
        } catch {}
        if (hard) revert IVaipakamErrors.SanctionsOracleUnavailable();
        if (s.vaultBannedSource[who] == address(0) && s.sanctionsConfirmedFlagged[who]) {
            revert SanctionedAddress(who);
        }
    }

    /// @notice Revert `SanctionedAddress(who)` when {isRecipientBarred} holds.
    function assertRecipientNotBarred(address who) internal view {
        if (isRecipientBarred(who)) revert SanctionedAddress(who);
    }

    /// @notice The tracked holding of `asset` / `tokenId` in `user`'s vault:
    ///         what the protocol put in and has not taken out (zero `tokenId`
    ///         for an ERC-20). The one accessor every reader uses; nothing
    ///         else indexes `protocolTrackedVaultHolding`.
    /// @dev    Excludes anything that reached the vault outside the protocol
    ///         (an unsolicited transfer), which only an adoption
    ///         (`VaultDepositoryFacet.adoptUntracked`) brings into it.
    function trackedHolding(address user, address asset, uint256 tokenId)
        internal
        view
        returns (uint256)
    {
        // #3379 B3 — the figure lives in the vault's own balance record.
        return LibVaultLedger.tracked(user, asset, tokenId);
    }

    /// @notice Record an ERC-20 the protocol put into `user`'s vault.
    function recordVaultDeposit(address user, address token, uint256 amount) internal {
        recordVaultDeposit(user, token, 0, amount);
    }

    /// @notice Record an ERC-20 the protocol took out of `user`'s vault.
    function recordVaultWithdraw(address user, address token, uint256 amount) internal {
        recordVaultWithdraw(user, token, 0, amount);
    }

    /// @notice Internal accountant for every asset kind the protocol puts
    ///         into a user's vault: raises the tracked holding of
    ///         `(asset, tokenId)` by `amount` (one for an ERC-721).
    /// @dev    Called by the vault deposit routes on `VaultFactoryFacet`
    ///         and by an adoption. Checked arithmetic.
    function recordVaultDeposit(
        address user,
        address asset,
        uint256 tokenId,
        uint256 amount
    ) internal {
        Storage storage s = storageSlot();
        // #3379 B3 — booked in the vault's own balance record, not here.
        LibVaultLedger.adjust(user, LibVaultLedger.TRACKED, asset, tokenId, amount, true);
        // #1820 — this and {recordVaultWithdraw} are the only writers of the
        // tracked holding the VPFI fee-discount tier reads, so a change to a
        // user's tracked VPFI refreshes their tier record here, on every
        // path, instead of at each facet that moves VPFI (see LibTierRecord).
        if (amount != 0 && tokenId == 0 && asset == s.vpfiToken && asset != address(0)) {
            LibTierRecord.refresh(user);
        }
    }

    /// @notice Internal accountant for every asset kind the protocol takes
    ///         out of a user's vault.
    /// @dev    Underflow reverts — a decrement greater than the tracked
    ///         holding means a withdraw fired without a matching deposit,
    ///         an accounting bug upstream that must surface loudly.
    function recordVaultWithdraw(
        address user,
        address asset,
        uint256 tokenId,
        uint256 amount
    ) internal {
        Storage storage s = storageSlot();
        // #3379 B3 — the vault's record refuses a decrement past the figure.
        LibVaultLedger.adjust(user, LibVaultLedger.TRACKED, asset, tokenId, amount, false);
        // #1820 — see {recordVaultDeposit}.
        if (amount != 0 && tokenId == 0 && asset == s.vpfiToken && asset != address(0)) {
            LibTierRecord.refresh(user);
        }
    }

    // ─── #1123 — fail-closed position-movement restriction ─────────────

    /// @notice Authoritative tri-state sanctions read used ONLY to MUTATE the
    ///         `sanctionsConfirmedFlagged` registry (#1123). Unlike the fail-open
    ///         {isSanctionedAddress} (which returns `false` for both clean AND
    ///         outage), this NEVER conflates a clean read with an unavailable one:
    ///         a registry write must act only on a definitive `Clean`/`Flagged`,
    ///         so a mid-outage refresh can't wrongly clear a still-flagged wallet.
    /// @dev    Folds in the recovery-ban leg (`vaultBannedSource`) exactly as
    ///         {isSanctionedAddress}. `Unavailable` covers BOTH the oracle-unset
    ///         and oracle-reverts cases; callers that must distinguish "regime
    ///         disabled" from "outage" check `sanctionsOracle == address(0)`
    ///         themselves first (see {assertPositionMoveNotSanctioned}).
    enum SanctionsRead { Clean, Flagged, Unavailable }

    function sanctionsStatus(address who) internal view returns (SanctionsRead) {
        address oracle = storageSlot().sanctionsOracle;
        if (oracle == address(0)) return SanctionsRead.Unavailable;

        // Recovery-ban leg: a `who` whose declared recovery source is still
        // flagged is Flagged. A de-listed (clean) source falls through to the
        // direct check below. A FAILED source read must NOT mask a direct flag
        // (Codex #1126 r4 P2): still try the direct `who` read — a directly
        // sanctioned wallet is authoritatively Flagged regardless of the source
        // outage — but a clean/failed direct read stays Unavailable, because with
        // the source unreadable we can neither confirm nor CLEAR the recovery-ban
        // flag, so we must not downgrade `who` to Clean.
        address bannedSource = storageSlot().vaultBannedSource[who];
        if (bannedSource != address(0)) {
            try ISanctionsList(oracle).isSanctioned(bannedSource) returns (bool srcFlagged) {
                if (srcFlagged) return SanctionsRead.Flagged;
            } catch {
                try ISanctionsList(oracle).isSanctioned(who) returns (bool flagged) {
                    return flagged ? SanctionsRead.Flagged : SanctionsRead.Unavailable;
                } catch {
                    return SanctionsRead.Unavailable;
                }
            }
        }

        try ISanctionsList(oracle).isSanctioned(who) returns (bool flagged) {
            return flagged ? SanctionsRead.Flagged : SanctionsRead.Clean;
        } catch {
            return SanctionsRead.Unavailable;
        }
    }

    /// @notice #1123 — FAIL-CLOSED position-movement gate. Replaces the fail-open
    ///         `_assertNotSanctioned(from)+(to)` pair at every user-initiated
    ///         position-NFT MOVEMENT path (ERC-721 `transferFrom`/`safeTransferFrom`,
    ///         and the burn/mint sale-vehicle / obligation-transfer migrations).
    ///         A wallet CONFIRMED flagged while the oracle was reachable cannot
    ///         move a position during an outage, which closes the S10
    ///         laundering-chain class (#1006).
    /// @dev    Mutating (may self-heal-clear a de-listed party on an authoritative
    ///         clean read). Three-way by oracle state:
    ///           - oracle UNSET      → ignore registry, allow (regime disabled);
    ///           - oracle set+reachable, Flagged → revert (registry write would be
    ///             rolled back by the revert, so none is attempted here —
    ///             population is done by the non-reverting park/refresh paths);
    ///           - oracle set+reachable, Clean  → clear registry, allow;
    ///           - oracle set+outage (Unavailable) → fail-closed on the registry.
    ///         `from` MUST be the LIVE `ownerOf(positionTokenId)` at the migration
    ///         sites (captured before any loan-row rewrite) — the ERC-721
    ///         entrypoints already pass the live owner.
    function assertPositionMoveNotSanctioned(address from, address to) internal {
        // Regime disabled — ignore the registry entirely (matches the existing
        // "oracle unset ⇒ no screening" semantics; stale entries must not block).
        if (storageSlot().sanctionsOracle == address(0)) return;
        _assertMovePartyNotSanctioned(from);
        _assertMovePartyNotSanctioned(to);
    }

    /// @notice Whether {assertPositionMoveNotSanctioned} would refuse `party`
    ///         right now: the oracle is set and `party` is flagged, or the
    ///         oracle is unavailable and `party` carries a confirmed flag.
    /// @dev    The read-only half of the fail-closed move gate (#1841): the
    ///         sale-exit verdict reports the direct sale's holder screen by it.
    ///         The gate itself also self-heals a stale registry entry on a clean
    ///         read, which a view cannot do and this does not try to.
    function positionMovePartyBlocked(address party) internal view returns (bool) {
        if (party == address(0) || storageSlot().sanctionsOracle == address(0)) return false;
        SanctionsRead st = sanctionsStatus(party);
        if (st == SanctionsRead.Flagged) return true;
        if (st == SanctionsRead.Clean) return false;
        return confirmedFlagged(party);
    }

    function _assertMovePartyNotSanctioned(address party) private {
        if (party == address(0)) return;
        SanctionsRead st = sanctionsStatus(party);
        if (st == SanctionsRead.Flagged) {
            // Authoritative flag — block. (No registry write: it would be rolled
            // back by this revert; population is via the park/refresh paths.)
            revert SanctionedAddress(party);
        } else if (st == SanctionsRead.Clean) {
            // Authoritative clean — self-heal any stale registry entry.
            delete storageSlot().sanctionsConfirmedFlagged[party];
        } else {
            // Unavailable here means OUTAGE (oracle is set — checked above), so
            // fail CLOSED on a previously-confirmed flag.
            if (confirmedFlagged(party)) {
                revert SanctionedAddress(party);
            }
        }
    }

    /// @notice #1123 — sync the registry for a party observed on a non-reverting
    ///         path that must NOT be blocked (a sale BUYER whose flagged receive is
    ///         frozen-not-bricked per #831, but who must still be barred from later
    ///         MOVING the position during an outage). Authoritative `Flagged` ⇒
    ///         register; authoritative `Clean` ⇒ **self-heal-clear** any stale entry
    ///         (Codex #1126 r2 — a de-listed buyer's clean receive must lift the
    ///         restriction, mirroring `_assertMovePartyNotSanctioned`); `Unavailable`
    ///         ⇒ no-op (never mutate on an unconfirmed read). Never reverts.
    function syncBuyerSanctionsFlag(address who) internal {
        if (who == address(0)) return;
        SanctionsRead st = sanctionsStatus(who);
        if (st == SanctionsRead.Flagged) {
            storageSlot().sanctionsConfirmedFlagged[who] = true;
        } else if (st == SanctionsRead.Clean) {
            delete storageSlot().sanctionsConfirmedFlagged[who];
        }
    }

    /// @notice #1123 — movement gate for the protocol SALE vehicles (lender-sale).
    ///         Unlike a raw transfer / obligation transfer (both parties blocked),
    ///         a sale's BUYER receive is intentionally NOT blocked — the sale
    ///         completes and the buyer's proceeds are FROZEN (#831). So: block a
    ///         flagged/registered SELLER (the offload — the laundering vector), and
    ///         REGISTER a flagged BUYER (so they can't later move the position
    ///         during an outage) without blocking their receive. No-op when the
    ///         oracle is unset (regime disabled).
    function assertPositionSaleMoveNotSanctioned(address seller, address buyer) internal {
        if (storageSlot().sanctionsOracle == address(0)) return;
        _assertMovePartyNotSanctioned(seller);
        syncBuyerSanctionsFlag(buyer);
    }

    // ─────────────────────────────────────────────────────────────
    //  T-090 v1.1 (#389) — documented config defaults
    //  Codex round-1 PR #420 P2 #4: storage-zero values must
    //  fall back to the documented defaults so a fresh deploy
    //  where governance enables the surface without explicitly
    //  setting every knob doesn't ship with broken invariants
    //  (HF gate disabled, zero auction window, zero buffer, etc.).
    // ─────────────────────────────────────────────────────────────
    uint256 internal constant DEFAULT_INTENT_MIN_COMMIT_HF = 1.2e18;
    uint16 internal constant DEFAULT_INTENT_MIN_OUTPUT_BUFFER_BPS = 200;
    uint32 internal constant DEFAULT_INTENT_MIN_AUCTION_SECONDS = 60;
    uint32 internal constant DEFAULT_INTENT_MAX_AUCTION_SECONDS = 600;
    uint32 internal constant DEFAULT_INTENT_CANCEL_GRACE_SECONDS = 86_400;

    function cfgIntentMinCommitHFEffective() internal view returns (uint256) {
        uint256 v = storageSlot().cfgIntentMinCommitHF;
        return v == 0 ? DEFAULT_INTENT_MIN_COMMIT_HF : v;
    }
    function cfgIntentMinOutputBufferBpsEffective() internal view returns (uint16) {
        uint16 v = storageSlot().cfgIntentMinOutputBufferBps;
        return v == 0 ? DEFAULT_INTENT_MIN_OUTPUT_BUFFER_BPS : v;
    }
    function cfgIntentMinAuctionSecondsEffective() internal view returns (uint32) {
        uint32 v = storageSlot().cfgIntentMinAuctionSeconds;
        return v == 0 ? DEFAULT_INTENT_MIN_AUCTION_SECONDS : v;
    }
    function cfgIntentMaxAuctionSecondsEffective() internal view returns (uint32) {
        uint32 v = storageSlot().cfgIntentMaxAuctionSeconds;
        return v == 0 ? DEFAULT_INTENT_MAX_AUCTION_SECONDS : v;
    }
    function cfgIntentCancelGraceSecondsEffective() internal view returns (uint32) {
        uint32 v = storageSlot().cfgIntentCancelGraceSeconds;
        return v == 0 ? DEFAULT_INTENT_CANCEL_GRACE_SECONDS : v;
    }

    // ── T-087 Sub 1.A — ring-buffer TWA + mirror-cache defaults ─────────
    //
    // Hardcoded defaults align with the design doc §5 launch values;
    // any zero in storage falls through to these so a fresh deploy
    // behaves correctly with no post-deploy governance calls.
    uint8 internal constant DEFAULT_TWA_RECENT_DAYS = 7;
    uint8 internal constant DEFAULT_TWA_WINDOW_DAYS = 30;
    uint8 internal constant DEFAULT_TWA_RECENT_WEIGHT = 3;
    uint8 internal constant DEFAULT_TWA_MIN_STAKED_DAYS = 3;

    // #3459 — the setter bounds, stated once so `ConfigFacet`'s setters and
    // `VPFIDiscountFacet.getTwaConfig` read the same numbers (design §5).
    uint8 internal constant TWA_RECENT_DAYS_MIN = 1;
    uint8 internal constant TWA_RECENT_DAYS_MAX = 14;
    uint8 internal constant TWA_WINDOW_DAYS_MIN = 14;
    /// @dev The window cannot exceed the 30-slot day ring buffer.
    uint8 internal constant TWA_WINDOW_DAYS_MAX = 30;
    uint8 internal constant TWA_RECENT_WEIGHT_MIN = 1;
    uint8 internal constant TWA_RECENT_WEIGHT_MAX = 10;
    /// @dev Raised from 1 by Codex round-6 P2 #13: 1 reopens same-day
    ///      flash staking.
    uint8 internal constant TWA_MIN_STAKED_DAYS_MIN = 2;
    uint8 internal constant TWA_MIN_STAKED_DAYS_MAX = 14;
    /// @dev The day ring buffer's length: the lowest-tier look-back over
    ///      the current holding never reaches further back than this.
    uint8 internal constant TWA_RING_DAYS = 30;
    uint32 internal constant DEFAULT_MIRROR_TIER_MAX_AGE_SEC = 5_184_000; // 60 days
    /// @dev The bounds `ConfigFacet.setMirrorTierMaxAgeSec` enforces (30 and
    ///      180 days). Named so the renewal age below is pinned against the
    ///      lower one (#1856).
    uint32 internal constant MIN_MIRROR_TIER_MAX_AGE_SEC = 2_592_000; // 30 days
    uint32 internal constant MAX_MIRROR_TIER_MAX_AGE_SEC = 15_552_000; // 180 days
    /// @dev #1856 — how old a delivered non-zero tier push may be before an
    ///      unchanged tuple is owed again as a renewal. Half the LOWEST
    ///      maximum age a mirror may be configured with
    ///      (`MIN_MIRROR_TIER_MAX_AGE_SEC`), so a holder whose tier has
    ///      not moved can always renew with at least 15 days to spare, on
    ///      every mirror whatever its configuration. A renewal extends a
    ///      discount, so like any raise it goes out on the caller's value
    ///      (`ProtocolBroadcastFacet._budgetPays`), at most once per this age.
    uint32 internal constant TIER_PUSH_RENEWAL_AGE_SEC = 15 days;

    function cfgTwaRecentDaysEffective() internal view returns (uint8) {
        uint8 v = storageSlot().cfgTwaRecentDays;
        return v == 0 ? DEFAULT_TWA_RECENT_DAYS : v;
    }

    function cfgTwaWindowDaysEffective() internal view returns (uint8) {
        uint8 v = storageSlot().cfgTwaWindowDays;
        return v == 0 ? DEFAULT_TWA_WINDOW_DAYS : v;
    }

    function cfgTwaRecentWeightEffective() internal view returns (uint8) {
        uint8 v = storageSlot().cfgTwaRecentWeight;
        return v == 0 ? DEFAULT_TWA_RECENT_WEIGHT : v;
    }

    function cfgTwaMinStakedDaysEffective() internal view returns (uint8) {
        uint8 v = storageSlot().cfgTwaMinStakedDays;
        return v == 0 ? DEFAULT_TWA_MIN_STAKED_DAYS : v;
    }

    function cfgMirrorTierMaxAgeSecEffective() internal view returns (uint32) {
        uint32 v = storageSlot().cfgMirrorTierMaxAgeSec;
        return v == 0 ? DEFAULT_MIRROR_TIER_MAX_AGE_SEC : v;
    }

    /**
     * @notice T-090 v1.1 (#389) — `IntentPending` guard helper.
     *         Reverts `IntentPending(loanId)` when an intent-based
     *         swap-to-repay commit is live for the loan. Wired at
     *         the top of every voluntary-close / collateral-mutating
     *         entry point that touches `loan.borrower`'s vault, per
     *         design §5.8.
     *
     *         Lender-protection entry points (HF-liquidation,
     *         time-default, periodic-shortfall) call
     *         `SwapToRepayIntentFacet.forceCancelIntentFor(loanId,
     *         reason)` instead — it force-cancels the intent when the
     *         trigger the caller names holds now (HF below threshold,
     *         past grace, or a periodic shortfall due, #2732) AND
     *         reverts `IntentPending` otherwise.
     *
     * @dev    Internal one-liner so each call site stays a
     *         single-line edit. Uses the cheap inline reads on
     *         `storageSlot().intentCommits[loanId]` (single SLOAD on
     *         the first struct slot — `orderHash` is the first field
     *         + is set non-zero on commit + cleared on every cancel
     *         / fill / force-cancel path).
     */
    function assertNoLiveIntentCommit(uint256 loanId) internal view {
        if (storageSlot().intentCommits[loanId].orderHash != bytes32(0)) {
            revert IVaipakamErrors.IntentPending(loanId);
        }
    }
}
