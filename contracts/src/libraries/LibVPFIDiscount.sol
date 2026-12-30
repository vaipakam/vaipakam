// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "./LibFeeLevels.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibInitiationFee} from "./LibInitiationFee.sol";
import {LibInterestLedger} from "./LibInterestLedger.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {VPFIDiscountAccumulatorFacet} from "../facets/VPFIDiscountAccumulatorFacet.sol";

/**
 * @title LibVPFIDiscount
 * @author Vaipakam Developer Team
 * @notice Shared quote / apply helpers for both VPFI fee discount paths
 *         (docs/TokenomicsTechSpec.md §6):
 *           - Borrower Loan Initiation Fee discount — applied directly
 *             to the lending-asset LIF at acceptance
 *             ({holdOnlyBorrowerLif}); no VPFI moves for it (#1352). The
 *             peg-custody path that took the borrower's LIF in VPFI and
 *             rebated it at settlement was removed in #1980.
 *           - Lender Yield Fee discount
 *         Both paths share the same effective-tier gate and the same
 *         platform-level consent flag `s.vpfiDiscountConsent[user]`.
 * @dev Tier semantics (`LibVaipakam` constants):
 *
 *        Tier | Vault VPFI range              | Discount
 *          0  | x < 100                        |   0%  (no discount)
 *          1  | 100    ≤ x < 1,000             |  10%
 *          2  | 1,000  ≤ x < 5,000             |  15%
 *          3  | 5,000  ≤ x ≤ 20,000            |  20%  (20k inclusive)
 *          4  |          x > 20,000            |  24%
 *
 *      Tier resolution is a pure VPFI balance check — no Chainlink
 *      dependency — so the tier gate is deterministic and cheap.
 *
 *      The lender's discount lowers the interest fee in the asset the fee
 *      is taken in ({directReductionYieldFee}); no VPFI moves for it and no
 *      price is read.
 *
 *      Library functions execute in the caller facet's context under the
 *      diamond's `delegatecall`, so `address(this)` resolves to the diamond.
 */
library LibVPFIDiscount {
    // ─── Tier helpers ────────────────────────────────────────────────────────

    /**
     * @notice Resolve the VPFI discount tier for a given vault balance.
     * @dev `view`, not `pure`: the tier table is admin-configurable
     *      through {FeeLevelsFacet} and resolved via
     *      {LibFeeLevels.tierThresholds}. Defaults (100 / 1k / 5k /
     *      20k) apply when no override is set. The T3/T4 split remains
     *      strict: exactly the T4 threshold is T3, not T4.
     * @param vaultBal The user's vault VPFI balance (18 decimals).
     * @return tier 0..4 — 0 means no discount.
     */
    function tierOf(uint256 vaultBal) internal view returns (uint8 tier) {
        (uint256 t1, uint256 t2, uint256 t3, uint256 t4Excl) =
            LibFeeLevels.tierThresholds();
        if (vaultBal > t4Excl) return 4;
        if (vaultBal >= t3) return 3;
        if (vaultBal >= t2) return 2;
        if (vaultBal >= t1) return 1;
        return 0;
    }

    /**
     * @notice Discount BPS for a given tier. T0 is 0 (no discount).
     * @dev `view`, not `pure`: discount BPS are admin-configurable via
     *      {FeeLevelsFacet}. Defaults (10% / 15% / 20% / 24%) apply until
     *      an override is set; the setter enforces monotonicity across
     *      tiers so a higher-balance user can never receive a smaller
     *      discount than a lower-balance one.
     * @param tier Tier index 0..4.
     * @return bps Discount applied to the NORMAL fee (e.g. 1000 = 10% off).
     */
    function discountBpsForTier(uint8 tier) internal view returns (uint256 bps) {
        return LibFeeLevels.tierDiscountBps(tier);
    }

    /**
     * @notice The VPFI figure shown for `user`'s vault (VLT-114, #4271): the
     *         smaller of the vault's own record of VPFI the platform put in
     *         and the VPFI the vault actually holds. VPFI sent to the vault
     *         outside a platform step is untracked: it counts for nothing,
     *         so it is never shown as the user's either. Returns 0 when the
     *         vault does not exist or VPFI is not registered on this chain.
     * @dev    Every surface that reports a user's vault VPFI reads this one
     *         rule: the tier read, the dashboard figure and the deposit and
     *         withdrawal events. It replaces the raw `balanceOf` read, which
     *         counted untracked VPFI.
     * @param user Address whose vault figure to read.
     * @return The shown VPFI figure (18 decimals), or 0 if unavailable.
     */
    function shownVpfiBalance(address user) internal view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address vpfi = s.vpfiToken;
        if (vpfi == address(0)) return 0;
        address vault = s.userVaipakamVaults[user];
        if (vault == address(0)) return 0;
        uint256 held = IERC20(vpfi).balanceOf(vault);
        uint256 recorded = LibVaipakam.trackedHolding(user, vpfi, 0);
        return held < recorded ? held : recorded;
    }

    /// @notice Returns the protocol-tracked VPFI balance for `user`,
    ///         used to clamp the yield-bearing balance against
    ///         unsolicited dust. Mirrors {shownVpfiBalance}'s
    ///         defensive zero-returns when VPFI / vault are
    ///         unset.
    function trackedVpfiBalance(address user) internal view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.vpfiToken == address(0)) return 0;
        return LibVaipakam.trackedHolding(user, s.vpfiToken, 0);
    }

    /**
     * @notice The VPFI balance that should drive `user`'s fee-tier stamp:
     *         their post-mutation vault balance MINUS any VPFI frozen in
     *         their vault but economically owed to a delistable position
     *         holder (`s.frozenVpfiOwedByVault[user]`), floored at 0.
     *
     * @dev    Sanctions close-outs (swap-to-repay full / Fusion intent-fill)
     *         can freeze a transferred position's VPFI surplus / proceeds
     *         into the STORED party's vault (§1.1 / §2.1). That VPFI lands in
     *         `protocolTrackedVaultBalance` — which the tier ring buffer is
     *         stamped from — yet belongs to the current NFT holder, not the
     *         vault owner. Subtracting the dedicated
     *         `frozenVpfiOwedByVault` counter (bumped ONLY for the
     *         transferred-position case, never a flagged self-holder) keeps
     *         those funds out of the vault owner's tier without touching the
     *         shared `s.encumbered` bucket — which legitimately holds the
     *         user's OWN liens / intent / offer capital and must stay in-tier.
     *
     *         The tier record reads it with the tracked balance as it stands
     *         after the write that triggered the refresh (#1820).
     *
     * @param user            Vault owner whose tier balance is being computed.
     * @param postMutationBal The vault owner's tracked VPFI balance.
     * @return The frozen-adjusted balance to stamp the tier from.
     */
    function tierVpfiBalance(
        address user,
        uint256 postMutationBal
    ) internal view returns (uint256) {
        uint256 frozen = LibVaipakam.storageSlot().frozenVpfiOwedByVault[user];
        return postMutationBal > frozen ? postMutationBal - frozen : 0;
    }

    /// @notice Pure clamp helper — returns
    ///         `min(actualBalance, trackedAfter)`. Used by every
    ///         staking-checkpoint and discount-accumulator caller to
    ///         exclude unsolicited dust from yield + tier accrual.
    /// @dev    The two arguments are the post-mutation values the
    ///         caller already computed (typically `prevBal ± amount`
    ///         and `prevTracked ± amount`). For legitimate flows
    ///         post-T-051 the two numbers track each other, so the
    ///         clamp is a no-op. Where the actual balance is inflated
    ///         by direct `IERC20.transfer` dust the protocol never
    ///         saw, the tracked side is unchanged and the clamp
    ///         excludes the dust.
    function clampToTracked(
        uint256 actualBalance,
        uint256 trackedAfter
    ) internal pure returns (uint256) {
        return actualBalance < trackedAfter ? actualBalance : trackedAfter;
    }

    // ─── Time-weighted discount record (§5.2a) ───────────────────────────────
    //
    // #1820 — the record is refreshed at the two writers of the tier
    // balance (`LibVaipakam.recordVaultDeposit` / `recordVaultWithdraw`, and
    // the frozen-owed writes in `LibTierExclusion` / `LibCloseoutFreeze`),
    // through `LibTierRecord.refresh`, never at the facet that moved the
    // VPFI. See `docs/DesignsAndPlans/TierRecordSeamDesign.md`.

    /// @notice T-087 Sub 1.B — read entry point used by every fee-charging
    ///         path on Base. Returns the user's EFFECTIVE_TIER and the
    ///         BPS to apply, both already past the min-history gate and
    ///         the min-tier-over-history clamp.
    /// @dev    Pure view. Rollup belongs at MUTATION sites, NOT immediately
    ///         before this read: the day history is written when a balance
    ///         moves, and `_effectiveDayClose` / `_effectiveDayMin` extend
    ///         the last written day forward for every day since. Fee paths
    ///         deliberately read without rolling up — a rollup here would
    ///         put the mirror-broadcast lifecycle inside read-only fee
    ///         resolution, and into the inlined bytecode of every settlement
    ///         facet that resolves a fee (T-087 Sub 1.B: `PrecloseFacet`
    ///         would breach EIP-170). Mirror chains
    ///         read from `s.userTierCache[user]` instead (Sub 1.C wires
    ///         that path).
    function effectiveTierAndBps(address user)
        internal
        view
        returns (uint8 effTier, uint16 effBps)
    {
        // T-087 Sub 1.C — dispatch by chain identity. On Base
        // (canonical VPFI chain) the call routes through the
        // accumulator facet's cross-facet staticcall (the heavy
        // ring-buffer + min-tier scan stays out of every consumer
        // facet's inlined bytecode per Sub 1.B's EIP-170 carve).
        // On mirror chains the read goes against the cached
        // per-user `CachedTier` slot — written by the CCIP
        // `TierUpdated` inbound handler (Sub 2) — and applies
        // the per-design freshness gates locally without a Base
        // round-trip.
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.isCanonicalVpfiChain) {
            return _baseEffectiveTierAndBps(user);
        }
        return _mirrorEffectiveTierAndBps(s, user);
    }

    /// @dev Base-side: cross-facet staticcall to the accumulator
    ///      facet. Silent (0, 0) fallback keeps minimal-fixture
    ///      tests that don't cut the accumulator facet working
    ///      (rollup becomes a no-op on those fixtures).
    function _baseEffectiveTierAndBps(address user)
        private
        view
        returns (uint8 effTier, uint16 effBps)
    {
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeWithSelector(
                VPFIDiscountAccumulatorFacet.effectiveTierAndBps.selector,
                user
            )
        );
        if (!ok || ret.length < 64) return (0, 0);
        (effTier, effBps) = abi.decode(ret, (uint8, uint16));
    }

    /// @dev Mirror-side: read from `s.userTierCache[user]` and
    ///      apply all three freshness gates locally:
    ///       1. The cached effective tier must be non-zero
    ///          (a fresh / never-pushed cache entry means
    ///          "no propagated tier yet" → no discount).
    ///       2. The cached `tierTableVersion` must match
    ///          `s.currentTierTableVersion` so a governance
    ///          tier-threshold change on Base invalidates every
    ///          cached entry until a fresh push catches it up
    ///          (Codex design round-6 P1 #10 + round-10 P1 #1).
    ///       3. `now < tierExpirySec` — the projected decay
    ///          expiry baked into the cached tier at push time
    ///          (round-3 P1 #1 + sentinel `type(uint40).max`
    ///          round-6 P1 #9). Sub 1.B / 1.C ship with the
    ///          sentinel set on every write so the gate is
    ///          effectively "never expires from decay alone"
    ///          until Sub 2 wires the projected-trajectory scan.
    ///       4. `now - lastUpdateSec <= cfgMirrorTierMaxAgeSec`
    ///          is the secondary backstop for the "stake then
    ///          never return + no broadcast" worst case
    ///          (round-2 P1 #3); default 60 days.
    ///
    ///      The cached `effectiveBps` is applied directly so a
    ///      governance change to the per-tier BPS table on Base
    ///      reaches mirrors atomically with the version bump
    ///      (round-11 P1 #6); mirrors deliberately do NOT call
    ///      `discountBpsForTier(tier)` against their local
    ///      constants.
    function _mirrorEffectiveTierAndBps(
        LibVaipakam.Storage storage s,
        address user
    ) private view returns (uint8 effTier, uint16 effBps) {
        // Sub 1.C round-1 P2 #3: a mirror with a valid cached
        // entry but no local `vpfiToken` set gives no discount: a
        // chain without VPFI has nothing to hold.
        if (s.vpfiToken == address(0)) return (0, 0);
        LibVaipakam.CachedTier storage cache = s.userTierCache[user];
        if (cache.effectiveTier == 0) return (0, 0);
        if (cache.tierTableVersion != s.currentTierTableVersion) return (0, 0);
        if (block.timestamp >= uint256(cache.tierExpirySec)) return (0, 0);
        uint256 ageBudget =
            uint256(LibVaipakam.cfgMirrorTierMaxAgeSecEffective());
        if (block.timestamp > uint256(cache.lastUpdateSec) + ageBudget) {
            return (0, 0);
        }
        return (cache.effectiveTier, cache.effectiveBps);
    }

    // Heavy ring-buffer + lifecycle helpers live in
    // {VPFIDiscountAccumulatorFacet}; this library accesses them
    // via the cross-facet wrappers above so the consumers
    // (RepayFacet / PrecloseFacet / RefinanceFacet) don't inline
    // ~2 kB of bytecode each and breach EIP-170.


    /**
     * @notice The lender's hold-tier discount BPS for this loan: the LOWER
     *         of their discount when they took the lender position and their
     *         discount at the moment of the call, each from their EFFECTIVE
     *         tier and clamped to `MAX_FEE_DISCOUNT_BPS` (#3562, owner
     *         decision 2026-11-11, replacing the settlement-only rule of
     *         #1981). 0 when no entry is recorded for `lender` on this loan.
     *         The entry is recorded whenever the lender position gets a new
     *         holder ({VPFIDiscountAccumulatorFacet.stampLenderEntry}), so a
     *         lender who stakes shortly before settlement does not get a
     *         discount on interest earned while they held no tier. Rollup is required at
     *         MUTATION sites, NOT immediately before this read — see the
     *         developer note on {effectiveTierAndBps}. A
     *         zero `loan.startTime` or a zero-duration window (loan
     *         accepted and repaid in the same block) returns 0 — no
     *         discount on degenerate loans, which matches settlement-math
     *         sanity.
     *
     * @dev    NOT an average over the loan's own window. It was until
     *         T-087 Sub 1.B, and the name said so until #1981 —
     *         `lenderTimeWeightedDiscountBps` — which is the likeliest
     *         reason CLAUDE.md, the whitepaper and the user guides all
     *         went on asserting a per-loan average long after the code
     *         stopped taking one. The time-weighting is real but lives one
     *         level down, in {VPFIDiscountAccumulatorFacet.effectiveTierAndBps}:
     *         CONTINUOUS non-zero stake tenure past
     *         `cfgTwaMinStakedDaysEffective()`, a recency-weighted TWA over
     *         `cfgTwaWindowDaysEffective()` days (bounded 14–30, floored at
     *         `currentStakeStartDayId`), and a clamp to the minimum tier
     *         observed over the stake's own history, capped at the ring
     *         buffer's 30 days.
     *
     *         Two things NOT to write about that combination (#1981 r1):
     *         the two windows are DIFFERENT — the min-tier clamp is not
     *         bounded by the TWA window and can bind on a dip that has
     *         already left the average — and it binds tighter than the
     *         loan average it replaced only against the brief-top-up
     *         vector. It is not uniformly stricter: the clamp's history
     *         is capped at 30 days, so a long loan's early low-tier
     *         period rolls out of it where a loan-lifetime average kept
     *         it for the whole term.
     */
    function lenderHoldTierDiscountBps(
        LibVaipakam.Loan storage loan,
        address lender
    ) internal view returns (uint256 bps) {
        // A zero-duration loan (accepted and repaid in the same block)
        // returns 0, as it always has.
        if (loan.startTime == 0 || block.timestamp <= loan.startTime) return 0;
        // #3562 — the lower of `lender`'s discount when they took the lender
        // position and their discount now, resolved in ONE place
        // (`VPFIDiscountAccumulatorFacet.lenderHoldDiscountBps`, beside the
        // one writer of the entry record). 0 when no entry names `lender`.
        //
        // #1383 — keyed on the passed `lender`, not `loan.lender`: the
        // secondary settlement paths resolve the discount for the CURRENT
        // position-NFT holder, which the non-consolidated ones do not fold
        // back into `loan.lender`; the entry record follows that holder.
        //
        // Silent 0 when the host is not cut (minimal test fixtures): no
        // discount, the treasury keeps its whole fee. The host applies the
        // uniform 50% ceiling (#1352) to both figures.
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeWithSelector(
                VPFIDiscountAccumulatorFacet.lenderHoldDiscountBps.selector,
                loan.id,
                lender
            )
        );
        if (!ok || ret.length < 32) return 0;
        bps = abi.decode(ret, (uint16));
    }

    /**
     * @notice #1354 (M2 PR-6) — the TOTAL lender yield-fee discount BPS for a
     *         settlement: the consent-gated hold-tier discount plus the +10%
     *         Full-tariff bump, capped at the uniform 50% ceiling. This is the
     *         `d = min(d_hold + d_tariff, 5000)` of formula §F2, and it is what
     *         {directReductionYieldFee} lowers the fee by.
     *
     * @dev Unlike {lenderHoldTierDiscountBps} — a pure hold-tier primitive
     *      that assumes the caller already verified consent — this wrapper
     *      internalises the §F2 consent split:
     *        - `d_hold` counts ONLY when `vpfiDiscountConsent[lender]` is set;
     *          without consent the hold slice is 0.
     *        - `d_tariff` (+10%) counts whenever the lender absorbed the Full
     *          `C*` tariff (`feeEntitlementByLoanId[loan.id].lenderMode ==
     *          Full`, #1347). The Full opt-in is itself the consent, so the
     *          bump applies even to a lender with no separate hold consent —
     *          symmetric with the borrower LIF bump in {holdOnlyBorrowerLif}.
     *
     *      DARK until the Full tariff path (#1347) is enabled: no loan carries
     *      a `Full` lender stamp yet, so `d_tariff` is 0 for every current loan
     *      and this returns exactly the pre-#1354 consent-gated hold discount.
     */
    function _effectiveYieldFeeDiscountBps(
        LibVaipakam.Loan storage loan,
        address lender
    ) private view returns (uint256 d) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // d_hold — the VPFI-contingent hold-tier slice, gated on the lender's
        // platform VPFI-discount consent (§F2).
        // #1383 — `lender` is the settling party (current holder on the
        // non-consolidated secondary paths), so the consent + hold tier both
        // key on the party actually being paid, never a stale `loan.lender`.
        if (s.vpfiDiscountConsent[lender]) {
            d = lenderHoldTierDiscountBps(loan, lender);
        }
        // d_tariff — +10% PAID Full own-side bump (the lender absorbed `C*` at
        // origination, #1347). Not contingent on holding VPFI or on the hold
        // consent.
        if (
            s.feeEntitlementByLoanId[loan.id].lenderMode ==
            LibVaipakam.FeeEntitlementMode.Full
        ) {
            d += LibVaipakam.FULL_MODE_FEE_DISCOUNT_BONUS_BPS;
        }
        // Uniform 50% ceiling — `min(d_hold + d_tariff, 5000)` (§F2).
        if (d > LibVaipakam.MAX_FEE_DISCOUNT_BPS) {
            d = LibVaipakam.MAX_FEE_DISCOUNT_BPS;
        }
    }

    /**
     * @notice #1354 (M2 PR-6) — whether a loan's lender qualifies for ANY
     *         yield-fee discount at settlement, i.e. whether the settlement
     *         sites should attempt the discount delivery at all.
     *
     * @dev Eligibility is `consent OR lenderMode == Full`. A lender who
     *      absorbed the Full `C*` tariff earns the +10% even with no separate
     *      hold-discount consent (§F2/§F3 — the Full opt-in is the consent), so
     *      the pre-#1354 consent-only gate would have wrongly skipped them. The
     *      actual discount magnitude (0 when neither slice applies) is computed
     *      by {_effectiveYieldFeeDiscountBps}; this is only the cheap
     *      attempt-or-skip guard the call sites branch on.
     *
     *      DARK-safe: while no loan is `Full`-stamped this reduces to the
     *      original `vpfiDiscountConsent[lender]` gate.
     */
    function lenderYieldFeeEligible(
        LibVaipakam.Loan storage loan,
        address lender
    ) internal view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #1383 — consent keys on the settling `lender` (current holder on the
        // non-consolidated paths); the Full stamp is loan-scoped (keyed on
        // `loan.id`) and so is holder-independent.
        return
            s.vpfiDiscountConsent[lender] ||
            s.feeEntitlementByLoanId[loan.id].lenderMode ==
            LibVaipakam.FeeEntitlementMode.Full;
    }

    /**
     * @notice HoldOnly hybrid borrower Loan-Initiation Fee (#1352, redesign
     *         §F3) — the LENDING-ASSET LIF reduced by the borrower's
     *         consent-gated hold-tier discount. Two-step per §F3:
     *         `baseLifAsset = principal × LIF_BPS / BPS`, then
     *         `lifAsset = baseLifAsset × (BPS − d_borrower) / BPS`.
     * @dev    `d_borrower` is the borrower's effective hold-tier discount bps
     *         (0 without platform consent), clamped to `MAX_FEE_DISCOUNT_BPS`
     *         (50%). Resolved from the LIVE tier at the call — callers invoke
     *         it at ACCEPT so it is pinned at origination (no settle-time
     *         top-up gaming). No VPFI is moved: a pure direct reduction, NOT
     *         the retired peg-custody path. Shared by `_acceptOffer` (the
     *         charge) and `OfferPreviewFacet` (the quote), so those two agree to
     *         the wei — including the two-step rounding. The `OfferMatched`
     *         matcher-fee field is deliberately NOT computed from this helper:
     *         it logs the GROSS list-rate matcher slice (folding the discount in
     *         pushed `OfferMatchFacet` past EIP-170), so the actual matcher
     *         transfer on a HoldOnly-discounted fill is lower than the event
     *         reports — treat that field as a display-only upper bound, never
     *         the charged amount. The discount applies on LIQUID lending assets
     *         only (see `isLiquid`); illiquid loans pay the full LIF.
     * @param  borrower  The borrowing party whose tier is read.
     * @param  principal The loan principal in lending-asset wei.
     * @param  isLiquid  Whether the lending asset is liquid. The discount
     *                   applies ONLY on a liquid asset (illiquid loans pay the
     *                   full LIF — the legacy §6b posture); pass `false` to
     *                   force the un-discounted LIF.
     * @param  fullMode  #1347 — whether the borrower's per-party Full VPFI
     *                   tariff opt-in was CONFIRMED for this loan (kill-switch
     *                   on, `C* ≤ maxCStar`, vault funded). When true the
     *                   own-side discount is bumped by
     *                   `FULL_MODE_FEE_DISCOUNT_BONUS_BPS` (`+10%`) —
     *                   `min(d_hold + 1000, 5000)` (§F3) — on the liquid path
     *                   ONLY, and independent of `vpfiDiscountConsent` (the
     *                   Full opt-in is itself the consent). Callers pass `false`
     *                   whenever the Full opt-in was not confirmed (the dark
     *                   default, and every non-Full accept), so behaviour is
     *                   byte-identical to the pre-#1347 path.
     * @param termDays   The loan's agreed term in days (#3649): the fee is
     *                   the term rate of `LibInitiationFee`.
     * @return lifAsset  The discounted LIF in lending-asset wei.
     */
    function holdOnlyBorrowerLif(
        address borrower,
        uint256 principal,
        uint256 termDays,
        bool isLiquid,
        bool fullMode
    ) internal view returns (uint256 lifAsset) {
        // baseLifAsset = the fee for the loan's agreed term (#3649,
        // `LibInitiationFee`), replacing the flat `principal × LIF_BPS / BPS`;
        // discounted = baseLifAsset × (BPS − d_borrower) / BPS.
        lifAsset = borrowerLifDiscounted(
            borrower, LibInitiationFee.feeOf(principal, termDays), isLiquid, fullMode
        );
    }

    /// @notice `baseFee` (an initiation fee in the lending asset) after the
    ///         borrower's discount: the hold-tier discount with consent,
    ///         plus the Full bonus when `fullMode`, liquid only, capped at
    ///         `MAX_FEE_DISCOUNT_BPS`. The acceptance charge and an
    ///         extension's added fee (#3649) both take it.
    function borrowerLifDiscounted(
        address borrower,
        uint256 baseFee,
        bool isLiquid,
        bool fullMode
    ) internal view returns (uint256 lifAsset) {
        uint256 dBorrower;
        if (isLiquid && LibVaipakam.storageSlot().vpfiDiscountConsent[borrower]) {
            ( , uint16 effBps) = effectiveTierAndBps(borrower);
            dBorrower = uint256(effBps);
            if (dBorrower > LibVaipakam.MAX_FEE_DISCOUNT_BPS) {
                dBorrower = LibVaipakam.MAX_FEE_DISCOUNT_BPS;
            }
        }
        // #1347 §F3 — Full own-side bump: `min(d_hold + 1000, 5000)`, liquid
        // only (an illiquid loan pays full LIF and cannot be Full — it has no
        // numeraire price for `C*`). Applied on top of any hold-tier discount,
        // and even with no `vpfiDiscountConsent` (the Full opt-in is the
        // consent). `fullMode` is only ever true when the borrower's Full
        // opt-in is CONFIRMED, so the LIF bonus and the `C*` charge stay in
        // lockstep.
        if (fullMode && isLiquid) {
            dBorrower += LibVaipakam.FULL_MODE_FEE_DISCOUNT_BONUS_BPS;
            if (dBorrower > LibVaipakam.MAX_FEE_DISCOUNT_BPS) {
                dBorrower = LibVaipakam.MAX_FEE_DISCOUNT_BPS;
            }
        }
        lifAsset = (baseFee * (LibVaipakam.BASIS_POINTS - dBorrower)) /
            LibVaipakam.BASIS_POINTS;
    }

    // ─── The lender's interest fee ───────────────────────────────────────────

    /**
     * @notice By how much a settlement's treasury fee is lowered for the
     *         lender: `treasuryShareFull` times the lender's discount, in the
     *         asset the fee is taken in. No token moves for it. The caller
     *         leaves `reduction` with the lender and hands the treasury the
     *         rest.
     * @dev    {_effectiveYieldFeeDiscountBps} is the whole discount: the
     *         hold-tier part, which needs the lender's consent, and the paid
     *         Full tariff's part, which does not. This is the only way the
     *         discount is given: it was also payable in VPFI from the
     *         lender's vault until that way was removed (owner decision
     *         2026-12-26).
     * @param  loan              The loan being settled.
     * @param  lender            The party being paid (the current holder).
     * @param  treasuryShareFull The undiscounted treasury fee.
     * @return reduction         What moves from the treasury's part to the
     *                           lender's. Zero without a discount.
     */
    function directReductionYieldFee(
        LibVaipakam.Loan storage loan,
        address lender,
        uint256 treasuryShareFull
    ) internal view returns (uint256 reduction) {
        if (treasuryShareFull == 0) return 0;
        uint256 effBps = _effectiveYieldFeeDiscountBps(loan, lender);
        reduction = (treasuryShareFull * effBps) / LibVaipakam.BASIS_POINTS;
    }

    /**
     * @notice The lender's interest fee for ONE settlement: how much of the
     *         treasury's part the lender keeps, and what is left for the
     *         treasury. `lenderExtra + treasuryRemaining == treasuryShare`
     *         always.
     * @dev    #1383: settlement paths reach this through one running copy,
     *         {VPFIDiscountFacet.resolveLenderYieldFeeFor}, by
     *         {LibLenderYieldFeeHost.resolve}.
     *
     *         `lender` is the party being paid, the CURRENT holder of the
     *         lender position: consent and the hold tier are read for that
     *         wallet. The Full tariff's part belongs to the loan, so it
     *         applies to whoever holds the position.
     *
     *         #1209: open seller claims take their part of this interest
     *         first, and each pays the loan's own fee on it. `lender` is not
     *         paid that interest, so their discount does not price it; the
     *         sellers' part of the fee stays with the treasury in full.
     * @param  loan          The loan being settled.
     * @param  lender        The party being paid.
     * @param  interest      The interest (and late fee) the fee was cut from,
     *                       before the split.
     * @param  treasuryShare The undiscounted treasury fee.
     * @return lenderExtra       What is added to the lender's part.
     * @return treasuryRemaining What the treasury is paid.
     */
    function resolveLenderYieldFeeFor(
        LibVaipakam.Loan storage loan,
        address lender,
        uint256 interest,
        uint256 treasuryShare
    ) internal view returns (uint256 lenderExtra, uint256 treasuryRemaining) {
        if (treasuryShare == 0 || !lenderYieldFeeEligible(loan, lender)) {
            return (0, treasuryShare);
        }
        uint256 sellers = LibInterestLedger.sellersPart(LibVaipakam.storageSlot(), loan.id, interest);
        uint256 holderFee = treasuryShare;
        if (sellers != 0) {
            if (sellers == interest) return (0, treasuryShare);
            holderFee = (treasuryShare * (interest - sellers)) / interest;
        }
        lenderExtra = directReductionYieldFee(loan, lender, holderFee);
        treasuryRemaining = treasuryShare - lenderExtra;
    }
}
