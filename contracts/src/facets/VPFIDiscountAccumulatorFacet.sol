// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibFillLock} from "../libraries/LibFillLock.sol";
import {LibTierRecord} from "../libraries/LibTierRecord.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/**
 * @title VPFIDiscountAccumulatorFacet
 * @author Vaipakam Developer Team
 * @notice T-087 Sub 1.B — single-home facet for the heavy
 *         ring-buffer math + lifecycle bookkeeping the new
 *         time-weighted VPFI-discount surface depends on.
 *
 * @dev Why a separate facet:
 *
 *      The Solidity compiler inlines `internal` library functions
 *      into every consumer's bytecode. The T-087 ring-buffer
 *      accumulator (`_computeTwa` + `_computeRingBufferMinTier` +
 *      `_effectiveBalanceForDay` + `EnumerableSet.add/remove` +
 *      lifecycle bookkeeping) is ~2 kB of bytecode per inliner.
 *      With four settlement facets currently calling
 *      `LibVPFIDiscount.tryApplyYieldFee` (`RepayFacet`,
 *      `PrecloseFacet`, `RefinanceFacet`, plus the loan-init
 *      snapshot site in `LoanFacet`), inlining would breach
 *      EIP-170 on `RepayFacet` (≈26.9 kB > 24.6 kB) and
 *      `PrecloseFacet` (≈25.2 kB).
 *
 *      Carving the heavy code into ONE facet — accessed by every
 *      caller via a cross-facet delegatecall — keeps the
 *      consumer bytecode small (only the selector + calldata +
 *      `CALL` opcode) and the heavy math is a single bytecode
 *      blob the diamond routes to.
 *
 *      Self-call gate: every external method is restricted to
 *      `msg.sender == address(this)` so an EOA can NEVER invoke
 *      these directly. The wrappers in `LibVPFIDiscount` route
 *      through the Diamond's fallback (a `delegatecall`); from
 *      the facet's perspective, `msg.sender` resolves to the
 *      Diamond — i.e. `address(this)` inside the executing
 *      library context — passing the gate. A direct EOA call
 *      reverts.
 */
contract VPFIDiscountAccumulatorFacet {
    using EnumerableSet for EnumerableSet.AddressSet;

    error InternalCallerOnly();

    modifier onlyInternal() {
        if (msg.sender != address(this)) revert InternalCallerOnly();
        _;
    }

    /// @notice The tier push host (`ProtocolBroadcastFacet`) is not routed
    ///         while a reward messenger is configured: a deploy mistake, never
    ///         read as "the accumulator is not cut".
    error TierPushHostMissing();

    /// @notice #1820 — refresh `user`'s tier record from the tier balance now
    ///         in storage (tracked vault VPFI less VPFI frozen for a
    ///         transferred position's holder), then push their tier to the
    ///         mirrors, or queue the push for the end of the action.
    /// @dev    Reached only through {LibTierRecord.refresh}, from the two
    ///         writers of the tier balance and from the callers that refresh
    ///         with no balance change (`pokeMyTier`, the loan-start
    ///         snapshots). The balance is read here, never passed, so no
    ///         caller can stamp the wrong one.
    ///
    ///         While a guarded action is in progress, or a fill holds the fill
    ///         lock, the user is queued and the guard's release pushes each
    ///         queued user once ({LibReentrancyGuard._exit}). Otherwise the
    ///         push runs now. Nothing is pushed or queued while no reward
    ///         messenger is configured.
    ///
    ///         A push host missing from the route reverts
    ///         {TierPushHostMissing} instead of bubbling
    ///         `FunctionDoesNotExist()`, so that selector, seen by
    ///         {LibTierRecord.refresh}, can only mean this facet is not cut.
    function syncTierRecord(address user) external onlyInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #4184 rule 1 — a network that is not the token's canonical one
        // keeps no tier history: every tier read there takes the tier the
        // canonical network last pushed, and nothing reads the local rows,
        // markers or queue. Keyed on the same setting the tier reads key on.
        if (!s.isCanonicalVpfiChain) return;
        // A move under a fixed gas allowance defers the rollup to its caller
        // (LibTierRecord deferral, #3669).
        if (LibTierRecord.deferring()) {
            LibTierRecord.defer(user);
            return;
        }
        bool changed = _rollupCore(
            s,
            user,
            LibVPFIDiscount.tierVpfiBalance(user, LibVPFIDiscount.trackedVpfiBalance(user))
        );
        if (s.rewardMessenger == address(0)) return;
        // #4184 rule 3 — nothing changed, no stake and no tier ever pushed:
        // the push would resolve tier 0 against a committed tier 0 and owe
        // no lane, so it is not queued. Any change (the one that ends a
        // holding included) is queued; so is a party with a stake (time
        // alone can raise a tier) and one with a tier pushed before (an
        // undelivered lowering is tried again).
        if (!changed && s.currentStakeStartSec[user] == 0 && s.userTierPushNonce[user] == 0) return;
        if (LibReentrancyGuard.entered() || LibFillLock.heldBy() != bytes32(0)) {
            LibTierRecord.enqueue(user);
            return;
        }
        // slither-disable-next-line low-level-calls
        (bool ok, bytes memory returnData) = address(this).call(
            abi.encodeWithSignature("protocolBroadcastTierUpdate(address)", user)
        );
        if (!ok) {
            if (returnData.length >= 4 && bytes4(returnData) == bytes4(keccak256("FunctionDoesNotExist()"))) {
                revert TierPushHostMissing();
            }
            assembly ("memory-safe") {
                revert(add(32, returnData), mload(returnData))
            }
        }
    }

    /// @dev The local-write body of {syncTierRecord}: staker-lifecycle
    ///      maintenance and the ring-buffer advance. Returns whether the
    ///      balance changed.
    ///
    ///      #4184 rule 2 — a refresh whose balance equals the last balance
    ///      recorded writes nothing. No read needs it: every read takes a day
    ///      with no row of its own from the last recorded balance, so the
    ///      rows such a refresh would write change no result. The projected
    ///      expiry is not written either: it is a constant, and every reader
    ///      treats an unwritten one as that constant ({getTierExpirySec},
    ///      the push commit).
    function _rollupCore(
        LibVaipakam.Storage storage s,
        address user,
        uint256 balPostMutation
    ) private returns (bool changed) {
        uint16 prevUpdateDay = s.lastUpdateDayId[user];
        uint120 prevBal = _readLastKnownBalance(s, user, prevUpdateDay);
        uint120 newBal = uint120(balPostMutation);
        if (newBal == prevBal) return false;
        uint16 today = _todayId();
        _maintainStakerLifecycle(s, user, prevBal, newBal, today);
        _advanceRingBuffer(s, user, newBal, today, prevBal, prevUpdateDay);
        return true;
    }

    /// @notice T-087 Sub 2.A — read the user's projected tier-expiry
    ///         timestamp: what the `TierUpdated` CCIP payload carries and
    ///         what mirror caches enforce locally. Always
    ///         `type(uint40).max`, the "no expiry" sentinel (round-6 P1 #9).
    /// @dev    Public read; off-chain monitoring + tests both consume
    ///         this. NOT `onlyInternal` because there's no security
    ///         posture against reading a public timestamp.
    ///
    ///         Why the projection is a constant (Codex Sub 2.A round-1 P1):
    ///         the min-tier-over-history clamp already lowers the
    ///         effective tier the day a fall in balance is recorded, so a
    ///         projection that holds the current balance forever can never
    ///         forecast a lower tier. Mirror freshness rests on the other
    ///         three gates (`_mirrorEffectiveTierAndBps`: a non-zero pushed
    ///         tier, a matching tier-table version, the maximum-age
    ///         backstop). Since #4184 the rollup no longer writes the
    ///         constant on every refresh; the slot stays unwritten and
    ///         every reader (this view, the push commit) reads an unwritten
    ///         one as the sentinel.
    function getTierExpirySec(address user) external view returns (uint40) {
        // Codex Sub 2.A round-3 P2 — fall through to the sentinel
        // when storage reads 0. A never-rolled-up user (state
        // predates this facet cut, or first-rollup-not-yet-fired)
        // would otherwise surface `0`, which any
        // `block.timestamp < tierExpirySec` consumer would read as
        // "expired since epoch". Sentinel is the correct null
        // semantics — "no projected expiry".
        uint40 stored = LibVaipakam.storageSlot().tierExpirySec[user];
        return stored == 0 ? type(uint40).max : stored;
    }

    /// @notice Resolve the user's current EFFECTIVE_TIER and
    ///         EFFECTIVE_BPS via the ring-buffer accumulator —
    ///         post-min-history gate and post-min-tier-over-history
    ///         clamp. Gated to internal cross-facet calls only.
    /// @dev    #3459 — resolved by {_resolve}, the one body
    ///         {explainTier} also reads, so the explanation can never
    ///         describe a different rule from the one the fee path applies.
    ///         This path stops at the first gate that zeroes the tier.
    function effectiveTierAndBps(address user)
        external
        view
        onlyInternal
        returns (uint8 effTier, uint16 effBps)
    {
        TierExplanation memory e = _resolve(LibVaipakam.storageSlot(), user, false);
        return (e.effTier, e.effBps);
    }

    // ─── #3562 lender entry standing ─────────────────────────────────────

    /// @notice A lender position's holder changed and their standing at
    ///         entry was recorded: their effective tier and its discount
    ///         (after the uniform ceiling) at that moment.
    event LenderEntryStamped(uint256 indexed loanId, address indexed holder, uint8 tier, uint16 bps);

    /**
     * @notice #3562 — record `holder`'s fee-discount standing as they take
     *         the lender position of `loanId`. The ONE writer of
     *         `Storage.lenderEntryDiscount`.
     * @dev    Gated to internal cross-facet calls. `VaipakamNFTFacet` calls
     *         it whenever a loan's live lender token gets a holder.
     *
     *         `carryLower` false — a new holding with its own interest slice:
     *         the token minted for a loan (origination, a sale's migration, a
     *         refinance's new loan) or an offer's token becoming a loan's.
     *         The record is the holder's standing now. A past holder's sale
     *         claim pays the loan's own fee (`LibInterestLedger.takeForSellers`),
     *         so the new holder's discount reaches only interest they hold.
     *
     *         `carryLower` true — a plain transfer of the token. It splits no
     *         interest, so the receiver is paid on interest accrued before
     *         they held the position; the record becomes the LOWER of the
     *         recorded figure and the receiver's standing now. A transfer can
     *         therefore keep or lower the figure, never raise it, and a self
     *         transfer or a round trip cannot re-anchor a stake taken late.
     *         A loan with no record carries 0.
     */
    function stampLenderEntry(uint256 loanId, address holder, bool carryLower) external onlyInternal {
        (uint8 tier, uint16 bps) = _standing(holder);
        LibVaipakam.LenderEntryDiscount storage rec = LibVaipakam.storageSlot().lenderEntryDiscount[loanId];
        if (carryLower && rec.bps < bps) (tier, bps) = (rec.tier, rec.bps);
        rec.holder = holder;
        rec.tier = tier;
        rec.bps = bps;
        rec.at = uint40(block.timestamp);
        emit LenderEntryStamped(loanId, holder, tier, bps);
    }

    /**
     * @notice #3562 — the yield-fee hold discount `lender` gets on `loanId`:
     *         the lower of their discount when they took the lender position
     *         and their discount now, each after the uniform ceiling. 0 when
     *         no entry is recorded for `lender` on this loan.
     * @dev    Gated to internal cross-facet calls; the fee path reaches it
     *         through `LibVPFIDiscount.lenderHoldTierDiscountBps`, which also
     *         applies the consent gate's caller-side rules. The entry figure
     *         is the discount the holder qualified for then, so a later raise
     *         of the tier table does not lift it, while a later cut lowers
     *         the figure for now, which the lower of the two then takes.
     */
    function lenderHoldDiscountBps(uint256 loanId, address lender)
        external
        view
        onlyInternal
        returns (uint16 bps)
    {
        LibVaipakam.LenderEntryDiscount memory entry =
            LibVaipakam.storageSlot().lenderEntryDiscount[loanId];
        if (entry.holder != lender || entry.bps == 0) return 0;
        (, uint16 nowBps) = _standing(lender);
        return entry.bps < nowBps ? entry.bps : nowBps;
    }

    /// @notice #3562 — what an app needs to show a lender their expected
    ///         hold discount on `loanId` and why it is what it is.
    /// @dev    `entryHolder` is the holder the entry was recorded for (0 =
    ///         none yet). `nowTier` / `nowBps` are `lender`'s standing now.
    ///         `holdBps` is the lower of the entry and now when the entry
    ///         names `lender`, else 0. It is the hold slice only: the fee path
    ///         also requires the lender's discount consent and adds the Full
    ///         tariff's bonus, both under the uniform ceiling. Public read.
    struct LenderHoldView {
        address entryHolder;
        uint8 entryTier;
        uint16 entryBps;
        uint40 enteredAt;
        uint8 nowTier;
        uint16 nowBps;
        uint16 holdBps;
    }

    /// @notice #3562 — `lender`'s hold discount on `loanId`, with the entry
    ///         and current figures it is taken from. See {LenderHoldView}.
    function lenderHoldDiscountView(uint256 loanId, address lender)
        external
        view
        returns (LenderHoldView memory v)
    {
        LibVaipakam.LenderEntryDiscount memory entry =
            LibVaipakam.storageSlot().lenderEntryDiscount[loanId];
        v.entryHolder = entry.holder;
        v.entryTier = entry.tier;
        v.entryBps = entry.bps;
        v.enteredAt = entry.at;
        (v.nowTier, v.nowBps) = _standing(lender);
        if (entry.holder == lender) v.holdBps = entry.bps < v.nowBps ? entry.bps : v.nowBps;
    }

    /// @dev `user`'s effective tier and discount now, after the uniform
    ///      ceiling: the canonical chain resolves the three gates here, a
    ///      mirror reads the tier the canonical chain last pushed.
    function _standing(address user) private view returns (uint8 tier, uint16 bps) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.isCanonicalVpfiChain) {
            TierExplanation memory e = _resolve(s, user, false);
            (tier, bps) = (e.effTier, e.effBps);
        } else {
            (tier, bps) = LibVPFIDiscount.effectiveTierAndBps(user);
        }
        if (bps > LibVaipakam.MAX_FEE_DISCOUNT_BPS) bps = uint16(LibVaipakam.MAX_FEE_DISCOUNT_BPS);
    }

    /// @notice #3459 — which holding rule keeps a tier below the tier the
    ///         counted balance alone would reach.
    /// @dev    None: nothing does. NoHolding: there is no current holding.
    ///         HoldingTooYoung: the current holding is younger than the
    ///         minimum holding period. Average: the weighted average over the
    ///         window is in a lower tier. LookbackDip: the balance touched a
    ///         lower tier during the look-back over the current holding.
    ///         MirrorCache: this is not the canonical chain; the tier applied
    ///         here is the one the canonical chain last pushed, and the rules
    ///         are evaluated there.
    enum TierLimit {
        None,
        NoHolding,
        HoldingTooYoung,
        Average,
        LookbackDip,
        MirrorCache
    }

    /// @notice #3459 — how a user's fee-discount tier is resolved, rule by
    ///         rule. Every field is what the tier resolution itself reads.
    /// @dev    countedBalance / balanceTier: the VPFI counted toward the tier
    ///         now and the tier it alone would reach. stakeStartSec: when the
    ///         current holding began (0 = none). minHoldingEndsSec: when the
    ///         minimum holding period ends. twa / rawTier: the weighted
    ///         average and its tier. lookbackTier: the lowest tier over the
    ///         look-back. effTier / effBps: the tier and discount that apply
    ///         with the discount consent on, after the uniform discount
    ///         ceiling (the fee path applies none while consent is off).
    ///         On a mirror chain only effTier / effBps / heldBy are filled.
    struct TierExplanation {
        bool canonical;
        uint256 countedBalance;
        uint8 balanceTier;
        uint40 stakeStartSec;
        uint40 minHoldingEndsSec;
        uint256 twa;
        uint8 rawTier;
        uint8 lookbackTier;
        uint8 effTier;
        uint16 effBps;
        TierLimit heldBy;
    }

    /// @notice #3459 — explain `user`'s fee-discount tier: each rule's value
    ///         and which one, if any, holds it down. Public read, whatever
    ///         the user's discount consent, so an app can say what would
    ///         apply with consent on.
    function explainTier(address user) external view returns (TierExplanation memory e) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        e.countedBalance =
            LibVPFIDiscount.tierVpfiBalance(user, LibVPFIDiscount.trackedVpfiBalance(user));
        e.balanceTier = LibVPFIDiscount.tierOf(e.countedBalance);
        if (!s.isCanonicalVpfiChain) {
            (e.effTier, e.effBps) = LibVPFIDiscount.effectiveTierAndBps(user);
            e.heldBy = TierLimit.MirrorCache;
        } else {
            TierExplanation memory r = _resolve(s, user, true);
            e.canonical = true;
            e.stakeStartSec = r.stakeStartSec;
            e.minHoldingEndsSec = r.minHoldingEndsSec;
            e.twa = r.twa;
            e.rawTier = r.rawTier;
            e.lookbackTier = r.lookbackTier;
            e.effTier = r.effTier;
            e.effBps = r.effBps;
            if (e.effTier >= e.balanceTier) e.heldBy = TierLimit.None;
            else if (e.stakeStartSec == 0) e.heldBy = TierLimit.NoHolding;
            else if (block.timestamp < e.minHoldingEndsSec) e.heldBy = TierLimit.HoldingTooYoung;
            else if (e.lookbackTier < e.rawTier) e.heldBy = TierLimit.LookbackDip;
            else e.heldBy = TierLimit.Average;
        }
        if (e.effBps > LibVaipakam.MAX_FEE_DISCOUNT_BPS) e.effBps = uint16(LibVaipakam.MAX_FEE_DISCOUNT_BPS);
    }

    /// @dev The three gates, in order: minimum holding period, weighted
    ///      average, lowest tier over the look-back. With `full` false it
    ///      returns as soon as the tier is known to be 0 (the fee path);
    ///      with `full` true it computes every rule's value for
    ///      {explainTier}. effTier / effBps are the same either way, and are
    ///      left uncapped (the fee path caps them where it applies them).
    function _resolve(LibVaipakam.Storage storage s, address user, bool full)
        private
        view
        returns (TierExplanation memory e)
    {
        e.stakeStartSec = s.currentStakeStartSec[user];
        if (e.stakeStartSec == 0) return e;
        uint8 minDays = LibVaipakam.cfgTwaMinStakedDaysEffective();
        e.minHoldingEndsSec = uint40(uint256(e.stakeStartSec) + uint256(minDays) * 1 days);
        bool young = block.timestamp < uint256(e.minHoldingEndsSec);
        if (young && !full) return e;

        uint16 today = _todayId();
        e.twa = _computeTwa(s, user, today);
        e.rawTier = LibVPFIDiscount.tierOf(e.twa);
        if (e.rawTier == 0 && !full) return e;
        e.lookbackTier = _computeRingBufferMinTier(s, user, today);
        if (young) return e;
        uint8 t = e.rawTier < e.lookbackTier ? e.rawTier : e.lookbackTier;
        if (t == 0) return e;
        e.effTier = t;
        e.effBps = uint16(LibVPFIDiscount.discountBpsForTier(t));
    }

    // ─── Private helpers (see LibVPFIDiscount design comments for the
    //     rationale on each one; this file owns the implementations
    //     so they live in ONE bytecode blob) ─────────────────────────

    function _todayId() private view returns (uint16) {
        return uint16(block.timestamp / 1 days);
    }

    function _readLastKnownBalance(
        LibVaipakam.Storage storage s,
        address user,
        uint16 prevUpdateDay
    ) private view returns (uint120) {
        // Returns the close-of-day balance from the last written
        // slot — this is the "balance the user actually held at the
        // end of that day", which gap-fill should extend forward,
        // NOT the dayMin (which is the conservative tier-clamp
        // value for that specific day).
        if (s.currentStakeStartSec[user] == 0) return 0;
        LibVaipakam.DaySnapshot storage snap =
            s.dayBalances[user][prevUpdateDay % 30];
        return snap.dayId == prevUpdateDay ? snap.dayClose : 0;
    }

    /// @dev Write a change of balance into the day rows. Reached only when
    ///      the balance changed (#4184 rule 2).
    ///
    ///      A holding that CONTINUES (`prevBal > 0`):
    ///        - rule 4: each day since the last write (at most the last 29)
    ///          gets a row holding `prevBal`, the balance held through it,
    ///          so the change does not lose those days;
    ///        - rule 5: today's lowest balance is the lower of the balance
    ///          carried into the day and the new one, also when this is the
    ///          day's first write. Before #4184 a rise that was the day's
    ///          first write recorded the higher balance as the day's lowest,
    ///          while the same rise after an earlier refresh that day kept
    ///          the lower one. The functional specification asks for the
    ///          day's lowest balance, so the stricter result now holds
    ///          always (a divergence found and closed). Same-day writes keep
    ///          the minimum so dust-then-bulk cannot erase the dust morning
    ///          (round-10 P1 #5); `dayClose` takes the latest balance so the
    ///          next gap extends what the holder holds now (Sub 1.B round-3
    ///          P2 #3).
    ///      A holding that STARTS (`prevBal == 0`), rule 6: only today's
    ///      row, with the new balance as both figures. No row is written for
    ///      the days before it: both look-backs start at the holding's first
    ///      day, so no read ever looks at them.
    function _advanceRingBuffer(
        LibVaipakam.Storage storage s,
        address user,
        uint120 newBal,
        uint16 today,
        uint120 prevBal,
        uint16 prevUpdateDay
    ) private {
        uint120 dayMin = newBal;
        if (prevBal > 0) {
            if (prevUpdateDay < today) {
                // The 29-day lower bound caps the loop and is all a read
                // reaches (the ring holds 30 days, today included).
                uint16 gapStart = prevUpdateDay + 1;
                uint16 lowerBound = today > 29 ? today - 29 : 0;
                if (gapStart < lowerBound) gapStart = lowerBound;
                for (uint16 d = gapStart; d < today; d++) {
                    s.dayBalances[user][d % 30] =
                        LibVaipakam.DaySnapshot({dayId: d, dayMin: prevBal, dayClose: prevBal});
                }
                if (prevBal < dayMin) dayMin = prevBal;
            } else {
                uint120 lo = s.dayBalances[user][today % 30].dayMin;
                if (lo < dayMin) dayMin = lo;
            }
        }
        s.dayBalances[user][today % 30] =
            LibVaipakam.DaySnapshot({dayId: today, dayMin: dayMin, dayClose: newBal});
        s.lastUpdateDayId[user] = today;
    }

    function _maintainStakerLifecycle(
        LibVaipakam.Storage storage s,
        address user,
        uint120 prevBal,
        uint256 newBal,
        uint16 today
    ) private {
        bool wasPositive = prevBal > 0;
        bool nowPositive = newBal > 0;
        if (!wasPositive && nowPositive) {
            s.currentStakeStartDayId[user] = today;
            s.currentStakeStartSec[user] = uint40(block.timestamp);
            s.activeStakerRegistry.add(user);
        } else if (wasPositive && !nowPositive) {
            s.currentStakeStartDayId[user] = 0;
            s.currentStakeStartSec[user] = 0;
            s.activeStakerRegistry.remove(user);
        }
    }

    function _computeTwa(
        LibVaipakam.Storage storage s,
        address user,
        uint16 today
    ) private view returns (uint256) {
        if (s.currentStakeStartSec[user] == 0) return 0;
        uint16 startDay = s.currentStakeStartDayId[user];
        uint16 windowDays = uint16(LibVaipakam.cfgTwaWindowDaysEffective());
        uint16 recentDays = uint16(LibVaipakam.cfgTwaRecentDaysEffective());
        uint256 recentWeight = LibVaipakam.cfgTwaRecentWeightEffective();
        uint16 windowFloor = today >= windowDays
            ? today - windowDays + 1
            : 0;
        if (startDay > windowFloor) windowFloor = startDay;
        uint16 recentFloor = today >= recentDays
            ? today - recentDays + 1
            : 0;
        uint256 weightedSum;
        uint256 weightSum;
        // Sub 1.C: TWA scan reads `dayClose` — the day's end-of-day
        // balance is the best single-value approximation we have
        // for the day's average contribution to the user's history.
        for (uint16 d = windowFloor; d <= today; d++) {
            uint120 bal = _effectiveDayClose(s, user, d);
            uint256 w = d >= recentFloor ? recentWeight : 1;
            weightedSum += w * uint256(bal);
            weightSum += w;
        }
        if (weightSum == 0) return 0;
        return weightedSum / weightSum;
    }

    /// @dev Day-`d` close-of-day balance — read by the TWA + by
    ///      gap-fill extension to days past `lastUpdateDayId`. Falls
    ///      back to the slot at `lastUpdateDayId` when day `d` was
    ///      not directly written; returns 0 when the user has no
    ///      current stake.
    function _effectiveDayClose(
        LibVaipakam.Storage storage s,
        address user,
        uint16 d
    ) private view returns (uint120) {
        LibVaipakam.DaySnapshot storage snap = s.dayBalances[user][d % 30];
        if (snap.dayId == d) return snap.dayClose;
        if (s.currentStakeStartSec[user] == 0) return 0;
        uint16 lastUpdate = s.lastUpdateDayId[user];
        if (lastUpdate >= d) return 0;
        LibVaipakam.DaySnapshot storage lastSnap =
            s.dayBalances[user][lastUpdate % 30];
        return lastSnap.dayId == lastUpdate ? lastSnap.dayClose : 0;
    }

    /// @dev Day-`d` minimum balance — read by the
    ///      min-tier-over-history clamp. For directly-written days,
    ///      returns `dayMin` (the lowest balance observed on that
    ///      day, the field that holds dust-history through a
    ///      same-day overwrite). For gap-filled days (no mutation
    ///      since `lastUpdateDayId`), the user held the
    ///      close-of-day balance throughout — so `dayMin = dayClose`
    ///      for those days and the helper extends the last slot's
    ///      `dayClose` forward.
    function _effectiveDayMin(
        LibVaipakam.Storage storage s,
        address user,
        uint16 d
    ) private view returns (uint120) {
        LibVaipakam.DaySnapshot storage snap = s.dayBalances[user][d % 30];
        if (snap.dayId == d) return snap.dayMin;
        if (s.currentStakeStartSec[user] == 0) return 0;
        uint16 lastUpdate = s.lastUpdateDayId[user];
        if (lastUpdate >= d) return 0;
        LibVaipakam.DaySnapshot storage lastSnap =
            s.dayBalances[user][lastUpdate % 30];
        return lastSnap.dayId == lastUpdate ? lastSnap.dayClose : 0;
    }

    /// @dev The lowest tier in the look-back: every day of the CURRENT
    ///      continuous holding, from `currentStakeStartDayId` to today,
    ///      capped at the ring buffer's 30 days. Never a day before the
    ///      holding began: such a day has no balance and would report a dip
    ///      the holder never had (#3475 r1).
    ///
    ///      Sub 1.C round-1 P2 #4 is why the scan reaches back to the start
    ///      day rather than only `today - minDays + 1`: a dust-then-bulk
    ///      holder whose dust day has left a minDays-wide window is still
    ///      caught. Once the minimum holding has passed, the start day is
    ///      always at or before `today - minDays`, so the fee path scans the
    ///      same days it did when this helper also took the minDays window;
    ///      the window only ever mattered while the holding was young, which
    ///      the fee path never reaches.
    function _computeRingBufferMinTier(
        LibVaipakam.Storage storage s,
        address user,
        uint16 today
    ) private view returns (uint8) {
        if (s.currentStakeStartSec[user] == 0) return 0;
        uint16 windowFloor = s.currentStakeStartDayId[user];
        uint16 lowerCap = today > 29 ? today - 29 : 0;
        if (windowFloor < lowerCap) windowFloor = lowerCap;
        uint8 minTier = type(uint8).max;
        bool anyHit;
        for (uint16 d = windowFloor; d <= today; d++) {
            uint120 bal = _effectiveDayMin(s, user, d);
            uint8 t = LibVPFIDiscount.tierOf(uint256(bal));
            if (t < minTier) minTier = t;
            if (minTier == 0) return 0;
            anyHit = true;
        }
        return anyHit ? minTier : 0;
    }
}
