// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibScanPage} from "../libraries/LibScanPage.sol";
import {LibVpfiRecycle} from "../libraries/LibVpfiRecycle.sol";
import {LibRewardSanctions} from "../libraries/LibRewardSanctions.sol";
import {LibRewardEntryProgress} from "../libraries/LibRewardEntryProgress.sol";

/**
 * @title InteractionRewardsLensFacet
 * @author Vaipakam Developer Team
 * @notice Read-only lens for {InteractionRewardsFacet}
 *         (docs/TokenomicsTechSpec.md §4). Hosts every external
 *         view/pure getter of the platform-interaction reward surface —
 *         launch timestamp, per-day counters, pool-cap snapshot, claim
 *         previews, claimability inspection, and the per-user reward
 *         entry enumeration.
 *
 * @dev These getters were EXTRACTED verbatim from
 *      {InteractionRewardsFacet} to reclaim EIP-170 runtime-bytecode
 *      headroom on that facet: its mutating claim/sweep/admin surface plus
 *      the diamond-internal reward-lifecycle hooks had grown the facet
 *      toward the 24,576-byte limit. Both facets share the same
 *      `LibVaipakam` storage, so routing these selectors to a sibling
 *      lens facet is behaviour-neutral — the Diamond dispatches by
 *      selector regardless of which facet owns the code.
 *
 *      Every function here reads only library functions + shared storage;
 *      there are no cross-facet writes, no access control, no reentrancy /
 *      pausable guards, and no token movement. The one cross-facet READ is
 *      #1944's delivery-gate staticcall
 *      ({RewardRemittanceLensFacet.dayAwaitsFreshDelivery}), reached through
 *      the window clamp on a gate-armed mirror only. The one EXTERNAL read
 *      beyond storage is the sanctions oracle (at most two staticcalls per
 *      read): {getRewardSanctionsStatus} reaches it through the classifier,
 *      exactly as the writing observation does, and {getRewardEntryExpiry}
 *      through the countdown's barred-screen mirror
 *      ({LibVaipakam.isRecipientBarred}).
 */
contract InteractionRewardsLensFacet {
    // ─── Public views ────────────────────────────────────────────────────────

    /// @notice UNIX seconds at which day 0 of the emission schedule
    ///         begins. Zero means admin has not seeded emissions yet.
    /// @return UNIX seconds of the emissions launch; zero if unseeded.
    function getInteractionLaunchTimestamp()
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().interactionLaunchTimestamp;
    }

    /**
     * @notice Absorption this chain credited BEFORE the emission schedule
     *         started — real value in the recycle bucket that belongs to no
     *         programme day (#1504).
     * @dev    Published rather than merely excluded. The point of #1504 is
     *         that this value stops being mis-attributed to day 0, not that
     *         it stops being visible: it backs the bucket, it is inside
     *         {getRecycleBackingSnapshot}'s balance and inside the recycled
     *         cumulative, and a reader reconciling those against the day
     *         series needs to see the term that explains the difference.
     *
     *         It is deliberately NOT part of `Ā`'s trailing fold. `Ā` is a
     *         mean DAILY rate and this is a stock accumulated over an
     *         arbitrary period; folding it in would inflate the earliest
     *         coupled budgets off value no single day produced. Nothing is
     *         lost by the exclusion — the tokens still raise availability,
     *         which is a separate clamp.
     * @return VPFI wei credited while the schedule was inactive.
     */
    function getRecycledCreditedPreLaunch() external view returns (uint256) {
        return LibVaipakam.storageSlot().recycledCreditedPreLaunch;
    }

    /// @notice Effective per-user daily VPFI cap (whole VPFI per 1 ETH of
    ///         eligible interest). Reflects the admin override when set,
    ///         otherwise {LibVaipakam.INTERACTION_CAP_DEFAULT_VPFI_PER_ETH}.
    /// @return The ratio currently applied in claim + preview math.
    function getInteractionCapVpfiPerEth() external view returns (uint256) {
        return LibVaipakam.getInteractionCapVpfiPerEth();
    }

    /// @notice Raw (unresolved) admin override for the cap. Zero means
    ///         "use default"; otherwise matches the last value passed to
    ///         {setInteractionCapVpfiPerEth}.
    /// @return The stored override value (0 when unset).
    function getInteractionCapVpfiPerEthRaw() external view returns (uint256) {
        return LibVaipakam.storageSlot().interactionCapVpfiPerEth;
    }

    /// @notice Current day index and active flag.
    /// @return day    Zero-based index of today relative to the launch timestamp.
    /// @return active True iff emissions have been seeded and day is in-schedule.
    function getInteractionCurrentDay()
        external
        view
        returns (uint256 day, bool active)
    {
        return LibInteractionRewards.currentDayOrZero();
    }

    /// @notice Annual emission rate (bps) applied on `day` of the schedule.
    /// @param day Zero-based day index.
    /// @return    Annual rate (basis points) for that day's band.
    function getInteractionAnnualRateBps(uint256 day)
        external
        pure
        returns (uint256)
    {
        return LibInteractionRewards.annualRateBpsForDay(day);
    }

    /// @notice VPFI split on either the lender or borrower side for `day`.
    /// @param day Zero-based day index.
    /// @return    Half-pool VPFI wei reserved per side for that day.
    function getInteractionHalfPoolForDay(uint256 day)
        external
        pure
        returns (uint256)
    {
        return LibInteractionRewards.halfPoolForDay(day);
    }

    /// @notice Last day the caller has fully claimed. Zero means they've
    ///         never claimed.
    /// @param user User to query.
    /// @return    Highest day index already claimed by `user`.
    function getInteractionLastClaimedDay(address user)
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().interactionLastClaimedDay[user];
    }

    /// @notice `user`'s raw per-day USD counters and the day totals — for
    ///         transparency + frontend reconciliation.
    /// @param day  Zero-based day index to inspect.
    /// @param user User whose per-day contribution is returned.
    /// @return userLenderNumeraire18    USD-18 lender interest credited to `user` on `day`.
    /// @return userBorrowerNumeraire18  USD-18 borrower interest credited to `user` on `day`.
    /// @return totalLenderNumeraire18   USD-18 lender total for `day` across all users.
    /// @return totalBorrowerNumeraire18 USD-18 borrower total for `day` across all users.
    function getInteractionDayEntry(uint256 day, address user)
        external
        view
        returns (
            uint256 userLenderNumeraire18,
            uint256 userBorrowerNumeraire18,
            uint256 totalLenderNumeraire18,
            uint256 totalBorrowerNumeraire18
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (
            s.userLenderInterestNumeraire18[day][user],
            s.userBorrowerInterestNumeraire18[day][user],
            s.totalLenderInterestNumeraire18[day],
            s.totalBorrowerInterestNumeraire18[day]
        );
    }

    /**
     * @notice A CONSERVATIVE preview of `user`'s claimable reward: the
     *         legacy window and the legacy legs exactly as the claim prices
     *         them, plus — per side — the first pending armed day priced
     *         against PREPARED coverage (the one batch at the day's cursor;
     *         a day a staging record holds is the record's to settle and
     *         counts nothing here, in any phase) and the live sources, and
     *         stopping at the first side the claim would stop on. A LOWER
     *         BOUND on what the claim pays, never above it
     *         (A2-iii; design question 10): nothing is scanned and no
     *         settlement is run, so a wide unprepared day reads as nothing
     *         yet. The EXACT figure is the claim itself run in a reverting
     *         frame — {RewardClaimFacet.simulateClaimInteractionRewards}
     *         through `eth_call` — which the app's read path uses; this view
     *         serves the static consumers ({MetricsDashboardFacet}).
     *         #1787 — like the claim, it reads only the wallet's claim
     *         window ({getRewardClaimWindow}): for a wallet with more entries
     *         than the window holds, it is the next claim's figure, not the
     *         wallet's whole pending reward.
     * @param user    User whose next-window claim is previewed.
     * @return amount  VPFI wei the user would receive now, at least.
     * @return fromDay First day index the preview walks (inclusive).
     * @return toDay   Last day index the preview walks (inclusive).
     */
    function previewInteractionRewards(address user)
        external
        view
        returns (uint256 amount, uint256 fromDay, uint256 toDay)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.interactionLaunchTimestamp == 0) return (0, 0, 0);
        (uint256 today, bool active) = LibInteractionRewards.currentDayOrZero();
        if (!active || today == 0) return (0, 0, 0);

        // Entry-path reward always contributes to the preview regardless
        // of the legacy-window state. A deferral on a staging reservation is
        // the CLAIM's, on its aggregate (3b-ii-A2; Codex #2308 r7): the
        // claim reverts as a whole, so the preview reports nothing — the
        // window's part included, which would otherwise be added below.
        bool deferred;
        (amount, deferred) = LibInteractionRewards.previewForUserEntries(user);
        if (deferred) return (0, 0, 0);

        uint256 last = s.interactionLastClaimedDay[user];
        uint256 lastFinalized = today - 1;
        if (last >= lastFinalized) return (amount, 0, 0);

        fromDay = last + 1;
        uint256 windowLast = fromDay + LibVaipakam.MAX_INTERACTION_CLAIM_DAYS - 1;
        toDay = windowLast < lastFinalized ? windowLast : lastFinalized;

        // Mirror the live claim path's §4a gate: only walk the contiguous
        // finalized prefix for the legacy window.
        (uint256 effectiveTo, bool any) = LibInteractionRewards.clampToFinalized(
            fromDay,
            toDay
        );
        if (!any) {
            fromDay = 0;
            toDay = 0;
            return (amount, 0, 0);
        }
        toDay = effectiveTo;
        amount += LibInteractionRewards.previewForUserWindow(user, fromDay, toDay);
    }

    /**
     * @notice Inspect the §4a finalization gate for `user`'s next claim
     *         window. Lets frontends distinguish "nothing to claim yet"
     *         from "claim blocked waiting for the cross-chain global
     *         denominator to be broadcast" without a round-trip through
     *         {RewardReporterFacet.getKnownGlobalInterestNumeraire18}.
     * @param user    User whose next-window status is inspected.
     * @return fromDay           First day the next claim would walk
     *                           (inclusive); 0 when nothing is claimable.
     * @return windowToDay       Last day the uncropped window would walk
     *                           (inclusive); 0 when nothing is claimable.
     * @return effectiveTo       Last day inside the contiguous finalized
     *                           prefix; equals `fromDay - 1` when
     *                           `fromDay` itself is not yet finalized.
     * @return finalizedPrefix  True iff `fromDay` has its global broadcast
     *                           — i.e. at least one day is claimable now.
     * @return waitingForDay    When `finalizedPrefix == false`, the day
     *                           the claim is waiting on; zero otherwise.
     */
    function getInteractionClaimability(address user)
        external
        view
        returns (
            uint256 fromDay,
            uint256 windowToDay,
            uint256 effectiveTo,
            bool finalizedPrefix,
            uint256 waitingForDay
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.interactionLaunchTimestamp == 0) return (0, 0, 0, false, 0);
        (uint256 today, bool active) = LibInteractionRewards.currentDayOrZero();
        if (!active || today == 0) return (0, 0, 0, false, 0);
        uint256 last = s.interactionLastClaimedDay[user];
        uint256 lastFinalized = today - 1;
        if (last >= lastFinalized) return (0, 0, 0, false, 0);

        fromDay = last + 1;
        uint256 windowLast = fromDay + LibVaipakam.MAX_INTERACTION_CLAIM_DAYS - 1;
        windowToDay = windowLast < lastFinalized ? windowLast : lastFinalized;
        (uint256 eTo, bool any) = LibInteractionRewards.clampToFinalized(
            fromDay,
            windowToDay
        );
        if (!any) {
            return (fromDay, windowToDay, 0, false, fromDay);
        }
        return (fromDay, windowToDay, eTo, true, 0);
    }

    /// @notice The 69M interaction pool's HARD headroom: `cap − paidOut −
    ///         rewardBudgetRemittedGlobal − remitDayFreshReserved` (the last is
    ///         what partly sent remit days hold for their mirrors, #918), the
    ///         lifetime figure the pool's cap is measured against. What a settlement may spend NOW is less
    ///         by what staging records have reserved (3b-ii-A2, #2305) —
    ///         {getRewardReservations} reports both, so this figure is never
    ///         read as spendable (Codex #2308 r5).
    /// @return Remaining VPFI wei of lifetime headroom.
    function getInteractionPoolRemaining() external view returns (uint256) {
        return LibInteractionRewards.poolRemaining();
    }

    /// @notice 3b-ii-A2 (#2305) — what staging records have RESERVED of each
    ///         live source, and what each has AVAILABLE net of it (Codex
    ///         #2308 r5): a settlement that fits a hard figure but not the
    ///         available one defers on the reservation, and these are the
    ///         figures that say why.
    /// @return poolReserved      Pool headroom reserved by standing records.
    /// @return poolAvailable     Pool headroom spendable now: the hard figure
    ///                           less `poolReserved`.
    /// @return armedFreshReserved The delivered fresh ledger's reserved
    ///                           charge (the ledger's `remaining` on
    ///                           {RewardRemittanceLensFacet.getDeliveredFreshBound}
    ///                           is already net of it).
    /// @return liveFreshReserved Live fresh reserved by count on the row (the
    ///                           row itself is never reduced by a reservation).
    /// @return liveFreshAvailable The live fresh a settlement may draw now —
    ///                           the gates' room, net of `liveFreshReserved`:
    ///                           the holder's row where custody is activated,
    ///                           the un-earmarked Diamond balance otherwise
    ///                           (Codex #2308 r9) — the figure behind
    ///                           `InteractionRewardBackingShort`. On the
    ///                           INACTIVE path it is net of
    ///                           `stagedEpochEarmark` as well, those tokens
    ///                           resting in that same balance (r13, r14).
    /// @return stagedEpochEarmark Epoch value in staged form, or consumed by a
    ///                           record's pages and not yet paid out: debited
    ///                           from its batches and owed to the record that
    ///                           staged it. While custody is inactive it is an
    ///                           earmark of the Diamond's balance and is
    ///                           already subtracted from `liveFreshAvailable`
    ///                           (Codex #2308 r14).
    /// @return bucketReserved    Recycled runway reserved from the bucket.
    /// @return bucketAvailable   The bucket less `bucketReserved` — what the
    ///                           claim walk draws against.
    function getRewardReservations()
        external
        view
        returns (
            uint256 poolReserved,
            uint256 poolAvailable,
            uint256 armedFreshReserved,
            uint256 liveFreshReserved,
            uint256 liveFreshAvailable,
            uint256 stagedEpochEarmark,
            uint256 bucketReserved,
            uint256 bucketAvailable
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        poolReserved = s.interactionPoolReserved;
        poolAvailable = LibInteractionRewards.poolAvailable();
        armedFreshReserved = s.rewardBudgetArmedFreshReserved;
        liveFreshReserved = s.liveFreshReserved;
        liveFreshAvailable = LibVpfiRecycle.freshBackingRoom(s);
        stagedEpochEarmark = s.stagedEpochTotal;
        bucketReserved = s.recycleBucketReserved;
        bucketAvailable = LibVpfiRecycle.bucketAvailable(s);
    }

    /// @notice 3b-ii-A2 (#2305) — what staging records have reserved of one
    ///         loan side's lifetime reward cap (Codex #2308 r5): encumbered,
    ///         never paid, and a day that fits the side's hard headroom but
    ///         not what is left after this defers rather than trims.
    function getLoanSideRewardReserved(uint256 loanId, LibVaipakam.RewardSide side) external view returns (uint256) {
        return LibVaipakam.storageSlot().loanSideRewardReservedVpfi[loanId][uint8(side)];
    }

    /// @notice Cumulative VPFI already paid out from the interaction pool.
    /// @return Cumulative VPFI wei paid to claimers so far.
    function getInteractionPoolPaidOut() external view returns (uint256) {
        return LibVaipakam.storageSlot().interactionPoolPaidOut;
    }

    /// @notice Interaction pool transparency snapshot.
    /// @return cap        69M VPFI hard cap.
    /// @return paidOut    Cumulative VPFI claimed so far.
    /// @return remaining  The pool's HARD headroom: `cap − paidOut −
    ///                    rewardBudgetRemittedGlobal` (#776 — matches
    ///                    {getInteractionPoolRemaining} and the lifetime claim
    ///                    cap, so the three never disagree). Spendable now is
    ///                    less by standing reservations — see
    ///                    {getRewardReservations} (Codex #2308 r5).
    /// @return launch     Launch timestamp (0 if not started).
    /// @return today      Current day index (0 if not started).
    /// @return aprBps     Annual rate for today (from schedule).
    function getInteractionSnapshot()
        external
        view
        returns (
            uint256 cap,
            uint256 paidOut,
            uint256 remaining,
            uint256 launch,
            uint256 today,
            uint256 aprBps
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        cap = LibVaipakam.VPFI_INTERACTION_POOL_CAP;
        paidOut = s.interactionPoolPaidOut;
        remaining = LibInteractionRewards.poolRemaining();
        launch = s.interactionLaunchTimestamp;
        (uint256 d, bool active) = LibInteractionRewards.currentDayOrZero();
        if (active) {
            today = d;
            aprBps = LibInteractionRewards.annualRateBpsForDay(d);
        }
    }

    /// @notice Enumerate every reward entry registered for `user` —
    ///         lender-side and borrower-side rows for each loan they
    ///         participated in. Frontends use this to render a
    ///         "contributing loans" breakdown alongside the
    ///         {previewInteractionRewards} headline so users can see
    ///         which loans drove their daily share of the pool.
    /// @dev    Storage is sequential (`userRewardEntryIds[user]` →
    ///         `rewardEntries[id]`); this view materialises both in one
    ///         call. A loan that involved the user on both sides has
    ///         two entries — one per side. Closed-but-unsettled entries are
    ///         surfaced (claimable, or expiring mid-reap); SETTLED entries are
    ///         RETIRED from the index lazily (Codex #2489 r17 — by the wallet's
    ///         own claim and by {InteractionRewardsFacet.compactRewardEntryIndex}),
    ///         so this is the wallet's UNSETTLED participation, not a lifetime
    ///         history: a settled entry stays readable by id through
    ///         {getRewardEntriesRange} and by its events. The array is bounded
    ///         by the wallet's unsettled entries.
    /// @param  user Address whose entries to enumerate.
    /// @return entries Full {RewardEntry} struct array in registration order.
    function getUserRewardEntries(address user)
        external
        view
        returns (LibVaipakam.RewardEntry[] memory entries)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[] storage ids = s.userRewardEntryIds[user];
        entries = new LibVaipakam.RewardEntry[](ids.length);
        for (uint256 i = 0; i < ids.length; ++i) {
            entries[i] = s.rewardEntries[ids[i]];
        }
    }

    /// @notice #1222 M3 B2-d1 — a page of the GLOBAL reward-entry sequence:
    ///         entries `fromId .. fromId+count-1` (ids are allocated
    ///         sequentially from 1 by `_allocEntry`). Ids past
    ///         `nextRewardEntryId` return zeroed structs (`user == 0`).
    /// @dev    The commitment-report keeper's enumeration primitive: it walks
    ///         this sequence from the on-chain entry cursor, filters
    ///         day-covering entries locally, and feeds
    ///         {RewardCommitmentFacet.submitCommitmentBatch}. Entry ids are
    ///         creation-ordered, so `startDay` is non-decreasing along the
    ///         walk and a scan for day `D` can stop at the first entry with
    ///         `startDay > D`. `count` is clamped to 500 per call (RPC-node
    ///         friendliness — callers page).
    /// @param  fromId First entry id to return (1-based).
    /// @param  count  Page size (clamped to 500).
    /// @return entries Full {RewardEntry} structs, `entries[i]` = id
    ///         `fromId + i`.
    function getRewardEntriesRange(uint256 fromId, uint256 count)
        external
        view
        returns (LibVaipakam.RewardEntry[] memory entries)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (count > 500) count = 500;
        entries = new LibVaipakam.RewardEntry[](count);
        for (uint256 i = 0; i < count; ++i) {
            entries[i] = s.rewardEntries[fromId + i];
        }
    }

    /// @notice #3012 — each listed entry's SETTLEMENT PROGRESS: whether it is
    ///         settled or forfeited, its settlement cursor, its side's
    ///         cumulative pricing cursor and its legacy-slice domain's phase
    ///         and cursors. These are exactly the fields the close-out steps
    ///         compare to report `progressed`
    ///         ({InteractionRewardsFacet.sweepForfeitedInteractionRewards},
    ///         {RewardHorizonSweepFacet.retireZeroPricedRemainders}), so a
    ///         reader can see where a forfeited entry's settlement stands
    ///         without replaying events. A legacy phase of 1 (staging) means a
    ///         step is pending: the next sweep of the entry's loan, or
    ///         {RewardStagingDomainFacet.stepLegacySlice}, does it. An id with
    ///         no entry reads as all zeros.
    /// @param  entryIds The entries to read.
    /// @return progress `progress[i]` is entry `entryIds[i]`'s.
    function getRewardEntrySettlementProgress(uint256[] calldata entryIds)
        external
        view
        returns (LibRewardEntryProgress.EntryProgress[] memory progress)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        progress = new LibRewardEntryProgress.EntryProgress[](entryIds.length);
        for (uint256 i = 0; i < entryIds.length; ) {
            progress[i] = LibRewardEntryProgress.read(s, entryIds[i]);
            unchecked { ++i; }
        }
    }

    /// @notice #3012 — the progress mark of staging record `key`: a digest of
    ///         every field of the record a consumption or preparation page
    ///         can write ({LibRewardEntryProgress.recordMark}). Two reads
    ///         agree iff nothing in the record moved between them. The
    ///         legacy-slice step reads it around each page it runs and
    ///         reports work only when it changed, so a reader holds the same
    ///         figure the step compares. A closed or never-opened record
    ///         marks as the digest of all zeros.
    function getStagingRecordMark(bytes32 key) external view returns (bytes32) {
        return LibRewardEntryProgress.recordMark(LibVaipakam.storageSlot().stagingRecords[key]);
    }

    /// @notice RL-3 (#1305) — the storage ids backing {getUserRewardEntries},
    ///         same length and order, so keepers and the Claim Center can
    ///         address {getRewardEntryExpiry} /
    ///         {InteractionRewardsFacet.sweepExpiredInteractionRewards} (both
    ///         id-keyed) without reconstructing internal storage off-chain.
    ///         UNSETTLED entries only (r17; see {getUserRewardEntries}); the
    ///         order is registration order disturbed by swap-pops (a retirement
    ///         or repoint moves the tail into the vacated slot).
    /// @param  user Address whose entry ids to enumerate.
    /// @return ids Entry ids.
    function getUserRewardEntryIds(address user)
        external
        view
        returns (uint256[] memory ids)
    {
        return LibVaipakam.storageSlot().userRewardEntryIds[user];
    }

    /// @notice #1787 — the CLAIM WINDOW: which positions of
    ///         {getUserRewardEntryIds} the wallet's next claim reads. A claim
    ///         settles, prices and starts the expiry clock only for entries in
    ///         `[from, to)`; the window holds at most 128 positions, so a
    ///         wallet with more entries than that is served over several
    ///         claims, each moving the window on (back to the start after the
    ///         last position). An entry outside the window is not lost and its
    ///         expiry clock does not run: it waits for a claim whose window
    ///         reaches it. While `total <= 128` the window is the whole index.
    /// @param  user Address whose claim window to report.
    /// @return from  First index position the next claim reads.
    /// @return to    One past the last position the next claim reads.
    /// @return total The index's length, so a reader can say how much of it
    ///               the next claim covers.
    /// @return changedAt When the entries the window holds last changed (0 =
    ///               never). The expiry clock of every entry of the wallet
    ///               counts no executable time from before it.
    function getRewardClaimWindow(address user)
        external
        view
        returns (uint256 from, uint256 to, uint256 total, uint64 changedAt)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (from, to) = LibInteractionRewards.claimWindow(s, user);
        total = s.userRewardEntryIds[user].length;
        changedAt = s.rewardClaimWindowChangedAt[user];
    }

    /// @notice Codex #2489 r14 — the LIVE entries among `[offset, offset + limit)`
    ///         of `user`'s index: not yet settled (`processed`) and not already
    ///         expiring (`expiryBegun`) — the only entries a claim-deadline
    ///         countdown can concern. The index holds the wallet's UNSETTLED
    ///         entries (a settled one is retired lazily, Codex #2489 r17 — see
    ///         {InteractionRewardsFacet.compactRewardEntryIndex}; an expiring one
    ///         stays until its reap completes), so this page's filter removes
    ///         the expiring entries and any settled entry not yet retired, in a
    ///         few storage reads per id, and the reader prices only what it
    ///         returns.
    /// @param  user   Address whose index to scan.
    /// @param  offset Position in registration order to start at.
    /// @param  limit  How many index positions to scan (not how many to return).
    /// @return ids    The live entries among the scanned positions, in order.
    /// @return total  The index's length, so a reader knows when it scanned all.
    function getUserLiveRewardEntryIdsPage(address user, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, uint256 total)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[] storage all = s.userRewardEntryIds[user];
        total = all.length;
        (uint256 start, uint256 end) = LibScanPage.window(total, offset, limit);
        uint256 n;
        for (uint256 i = start; i < end; ) {
            if (LibInteractionRewards.isEntryLive(s.rewardEntries[all[i]])) { unchecked { ++n; } }
            unchecked { ++i; }
        }
        ids = new uint256[](n);
        uint256 k;
        for (uint256 i = start; i < end && k < n; ) {
            uint256 id = all[i];
            if (LibInteractionRewards.isEntryLive(s.rewardEntries[id])) {
                ids[k] = id;
                unchecked { ++k; }
            }
            unchecked { ++i; }
        }
    }

    /// @notice Codex #2489 r16/r17 — the SOONEST removal estimate among `user`'s
    ///         LIVE reward entries over ONE bounded page of its index, computed
    ///         on chain, so the Claim Center countdown costs a number of calls
    ///         that follows the wallet's live rewards rather than its lifetime
    ///         history: the index holds the wallet's UNSETTLED entries (settled
    ///         ones are retired from it lazily — see
    ///         {InteractionRewardsFacet.compactRewardEntryIndex}), so the pages
    ///         are over live-or-expiring entries only. A page scans at most
    ///         `limit` positions (a few storage reads each) and prices at most
    ///         `maxLive` live entries ({getRewardEntryExpiry} each — the costly
    ///         part); it ends at whichever bound is reached first and says where
    ///         to continue. It always makes progress: at least one live entry is
    ///         priced per non-empty page whatever `maxLive` says.
    /// @param  user    Address whose index to scan.
    /// @param  offset  Position to start at.
    /// @param  limit   Index positions to scan at most.
    /// @param  maxLive Live entries to price at most.
    /// @return soonestId        The live entry with the earliest NON-ZERO
    ///                          estimate on this page (0 = none on this page: a
    ///                          dark horizon, unstarted or forfeited entries).
    /// @return soonestExpiresAt Its estimate, unix seconds (0 = none).
    /// @return nextOffset       The first position this page did NOT cover; the
    ///                          walk is complete once `nextOffset >= total`.
    /// @return total            The index's length.
    function getUserSoonestRewardExpiry(address user, uint256 offset, uint256 limit, uint256 maxLive)
        external
        view
        returns (uint256 soonestId, uint64 soonestExpiresAt, uint256 nextOffset, uint256 total)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[] storage all = s.userRewardEntryIds[user];
        total = all.length;
        uint256 i = offset;
        // Saturating: an offset past the end scans nothing and reports itself,
        // which is already `>= total`; a huge `limit` is the whole remainder.
        uint256 end = total;
        if (i < total && total - i > limit) end = i + limit;
        uint256 priced;
        while (i < end) {
            uint256 id = all[i];
            if (LibInteractionRewards.isEntryLive(s.rewardEntries[id])) {
                // The page ends BEFORE an entry it will not price, so the next
                // page prices it; the first live entry is always priced.
                if (priced != 0 && priced >= maxLive) break;
                unchecked { ++priced; }
                (, uint64 exp) = LibInteractionRewards.rewardEntryExpiry(id);
                if (exp != 0 && (soonestExpiresAt == 0 || exp < soonestExpiresAt)) {
                    soonestExpiresAt = exp;
                    soonestId = id;
                }
            }
            unchecked { ++i; }
        }
        nextOffset = i;
    }

    /// @notice {getUserRewardEntryIds}, one PAGE at a time (Codex #2489 r5): a
    ///         prolific account's list can outgrow one response (settled entries
    ///         are retired from it only lazily — r17), and a reader that must
    ///         consider EVERY entry pages through it with `total` as its proof
    ///         of completeness.
    /// @param  user   Address whose entry ids to enumerate.
    /// @param  offset Position in registration order to start at.
    /// @param  limit  At most this many ids.
    /// @return ids    `[offset, offset + limit)` of the order, clipped to its end.
    /// @return total  The order's length, so a reader knows when it has them all.
    function getUserRewardEntryIdsPage(address user, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, uint256 total)
    {
        uint256[] storage all = LibVaipakam.storageSlot().userRewardEntryIds[user];
        total = all.length;
        uint256 n = offset >= total ? 0 : (total - offset < limit ? total - offset : limit);
        ids = new uint256[](n);
        for (uint256 i; i < n; ) {
            ids[i] = all[offset + i];
            unchecked { ++i; }
        }
    }

    /// @notice RL-3 — claim-center countdown view: the horizon state of a
    ///         reward entry.
    /// @param  entryId Entry to inspect.
    /// @return firstClaimableAt Accumulator start (0 = not started / dark).
    /// @return expiresAt        Earliest terminal-removal instant ASSUMING
    ///         the entry stays continuously claim-executable and observed
    ///         from now (0 = dark or unstarted). A forward estimate, not a
    ///         fixed deadline: a funding outage or a sanctions bar (the owner
    ///         flagged, or carrying a committed flag (the #1123 marker) while
    ///         the oracle is unreachable) pauses accrual. A FORFEITED entry reads
    ///         0: it never expires — the forfeit sweeps settle it into the
    ///         recycle bucket.
    function getRewardEntryExpiry(uint256 entryId)
        external
        view
        returns (uint64 firstClaimableAt, uint64 expiresAt)
    {
        return LibInteractionRewards.rewardEntryExpiry(entryId);
    }

    /// @notice #1944 (host split) — the expiry clock's TRANSFER TEST for
    ///         `user`'s claim of `need`: whether custody could pay it now.
    /// @dev    The expiry sweep on {RewardSweepWalkFacet} reaches this by a
    ///         self-staticcall ({LibInteractionRewards.callClaimTransferable})
    ///         instead of inlining the test. WHY: the test pulls in the
    ///         capped fresh total, the window reserve and the window clamp —
    ///         which #1944 extends with the delivery-gate rung — and
    ///         SweepWalk has no EIP-170 room for that growth. This facet
    ///         already inlines the same body for {getRewardEntryExpiry}, so
    ///         hosting the test here makes "one transfer test for the clock
    ///         and its view mirror" literally one body. Reads only; moves no
    ///         value, and any caller gets the same verdict the sweep reads.
    /// @param  user The claimant whose claim is tested.
    /// @param  need The grouped armed need the sweep priced for the entry.
    function claimTransferable(address user, LibInteractionRewards.ArmedNeed calldata need)
        external
        view
        returns (bool)
    {
        return LibInteractionRewards._claimTransferable(LibVaipakam.storageSlot(), user, need);
    }

    // ─── #1566 sanctions rule — the reads ─────────────────────────────────────

    /// @notice #1566 sanctions rule — where `who` stands: what the owner settlement
    ///         ({RewardClaimFacet.settleSanctionedInteractionRewards}) would decide if
    ///         it observed now, and the chain a keeper must keep alive.
    /// @dev    Reads the ONE classifier ({LibRewardSanctions.decide}: the writing
    ///         observation's predicates, no writes), so this view and the settlement
    ///         cannot disagree. A view records nothing: a Hold one observation short
    ///         of Confirmed stays Hold here until someone observes
    ///         ({RewardHorizonSweepFacet.recordRewardSanctionsEvidence}, or the
    ///         settlement). The deadlines are derived from the classifier's two
    ///         constants, never restated.
    /// @param  who The wallet to classify.
    /// @return decision       0 Deliver, 1 Hold, 2 Confirmed.
    /// @return flaggedAt      Start of the observation chain, as `decide` reports it
    ///                        (0 = none).
    /// @return lastSeenAt     Latest Flagged observation of the chain (0 = none).
    /// @return forfeitableAt  `flaggedAt + CONFIRM_SECS`: the earliest instant the
    ///                        chain can confirm — from then, reward earned while
    ///                        flagged is forfeitable (0 = no chain).
    /// @return observeBy      `lastSeenAt + MAX_OBS_GAP_SECS`: the chain breaks, and
    ///                        the window restarts, unless it is observed again by then
    ///                        — a keeper's deadline (0 = no chain).
    /// @return evidenceOracle The oracle the stored evidence was recorded under; a
    ///                        different live oracle restarts the window.
    /// @return marker         The committed flag (the #1123 marker,
    ///                        `sanctionsConfirmedFlagged`): the outage backstop, one read,
    ///                        no time — not the confirmed observation chain.
    function getRewardSanctionsStatus(address who)
        external
        view
        returns (
            uint8 decision,
            uint64 flaggedAt,
            uint64 lastSeenAt,
            uint64 forfeitableAt,
            uint64 observeBy,
            address evidenceOracle,
            bool marker
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibRewardSanctions.Decision d;
        (d, flaggedAt, lastSeenAt) = LibRewardSanctions.decide(s, who);
        decision = uint8(d);
        if (flaggedAt != 0) forfeitableAt = uint64(uint256(flaggedAt) + LibRewardSanctions.CONFIRM_SECS);
        if (lastSeenAt != 0) observeBy = uint64(uint256(lastSeenAt) + LibRewardSanctions.MAX_OBS_GAP_SECS);
        (evidenceOracle, , ) = LibRewardSanctions.unpackEvidence(s.rewardSanctionsEvidence[who]);
        marker = s.sanctionsConfirmedFlagged[who];
    }

    /// @notice #1566 sanctions rule — the reward days `who` earned while a
    ///         CONFIRMED flag stood: every recorded window, then the stored chain's
    ///         window when that chain is confirmed. Reward on these days
    ///         (inclusive) is forfeited whenever it settles.
    /// @dev    Enumerates through {LibRewardSanctions.windowAt}, the one
    ///         enumeration the settlement paths read, so the list cannot drift
    ///         from what they forfeit. Two windows may share a boundary day (one
    ///         chain ending and the next restarting on one day).
    /// @param  who The wallet.
    /// @return fromDays First day of each window.
    /// @return toDays   Last day of each window.
    function getRewardSanctionsWindows(address who)
        external
        view
        returns (uint256[] memory fromDays, uint256[] memory toDays)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 n = LibRewardSanctions.windowSlots(s, who);
        fromDays = new uint256[](n);
        toDays = new uint256[](n);
        uint256 k;
        for (uint256 i; i < n; ++i) {
            (bool ok, uint256 a, uint256 b) = LibRewardSanctions.windowAt(s, who, i);
            if (!ok) continue;
            fromDays[k] = a;
            toDays[k] = b;
            ++k;
        }
        assembly ("memory-safe") {
            mstore(fromDays, k)
            mstore(toDays, k)
        }
    }

    /// @notice #1566 sanctions rule — reward set apart for `who` (earned before a
    ///         confirmed flag), which its first claim pays once it is no longer
    ///         barred, and the total set apart for every wallet.
    /// @return held      `who`'s held balance.
    /// @return heldTotal Σ every wallet's held balance — what the `SanctionsHeld`
    ///                   custody row holds once custody is active.
    function getSanctionsHeldReward(address who) external view returns (uint256 held, uint256 heldTotal) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.rewardSanctionsHeld[who], s.rewardSanctionsHeldTotal);
    }

    // ─── #1218 M5 — recycling transparency series ────────────────────────────

    /// @notice {getRecycleDayMetrics} answers for the GLOBAL day pool, which
    ///         only the canonical reward chain computes. Declared on this
    ///         facet rather than in the shared errors interface so the ABI
    ///         churn stays confined to the one facet that can raise it.
    error RecycleDayMetricsCanonicalChainOnly();
    //
    // The seven figures the governor design §9 ratified for the public
    // dashboard are all derivable from state the protocol ALREADY persists —
    // this slice adds no storage and no new event. Five were reachable
    // before it (`scheduleFloor`/`recycledBudget` via `getDayPoolStamp`,
    // `selfFundingRatio` and `runwayExtensionDays` derived from that series,
    // `platformRetained` from `getRecycleBucket` + `getGovernorCommitState`,
    // but only while the keeper register is dark — see that figure's own
    // natspec below for the third term the two-getter derivation misses).
    // The two below close what was missing.

    /**
     * @notice #1218 M5 — day `dayId`'s pool composition and what was actually
     *         drawn against it, for the transparency dashboard's per-day
     *         series (governor design §9).
     * @dev    Adds the two figures the pre-existing reads could not supply.
     *
     *         **`absorbedMirror`** had no AGGREGATE getter, and its absence was
     *         the failure that would have shipped a WRONG number rather than
     *         a missing one. Global absorption is the SUM of the local and
     *         mirror terms — {RewardAggregatorFacet._stampGovernorDayPool}
     *         sums both when it sizes `Ā`. A dashboard built on the one
     *         exposed getter (`getRecycledCreditedByDay`) would have
     *         published Base-only absorption while labelling it global, and
     *         it would have looked entirely plausible. Both terms are
     *         returned separately rather than pre-summed: the split is
     *         itself informative, and a caller that wants the total performs
     *         an addition it cannot get wrong.
     *
     *         **`freshDrawdown`** is `netEmission[D]` under the governor.
     *         It is NOT reconstructible from the claim side — the fresh
     *         counter (`interactionPoolPaidOut`) has no day dimension, the
     *         claim event spans a day RANGE with one fresh-plus-recycled
     *         total, and a whole-claim cap truncation rescales the fresh
     *         shares after the per-day walk. It IS reconstructible from the
     *         finalize side, which is what this does: {committableForDay} is
     *         a pure view over per-day aggregates finalization already
     *         persists, so day D's fresh commitment is recomputable by
     *         anyone, at any later time, from the same inputs — and this
     *         call is the exact one finalization makes to size its own
     *         reservation.
     *
     *         Read against `scheduleFloor` it is "budgeted ceiling versus
     *         what real activity actually earned a claim on"; the remainder
     *         is never minted. That pairing is only meaningful with both
     *         terms on the SAME day index, which is also why attributing
     *         drawdown to the CLAIM day would be wrong even though it would
     *         be cheaper — a claim spanning days D-30…D would be scored
     *         against day D's floor alone.
     *
     *         FIVE bounds, stated here so a consumer cannot mistake the
     *         figure for something stronger than it is. (This header read
     *         "Three" for one revision after the fourth landed, and "FOUR"
     *         after the fifth — the
     *         same prose-count-versus-list drift this very PR corrects in
     *         `DeployDiamond.s.sol`. Nothing mechanical checks either one;
     *         if a sixth is added, this word is part of the edit.)
     *
     *         1. EXACT for the armed-day global reservation — same call,
     *            same inputs.
     *         2. An APPROXIMATION before arming: unarmed claim pricing reads
     *            {halfPoolForDay} directly (the UNCAPPED half), while the
     *            stamp records `min(schedule, freshAvailable)`. The two
     *            coincide except near pool exhaustion.
     *         3. Above actual near the 69M cap, where claim-level truncation
     *            pays out less than was committed.
     *         4. BELOW actual on a day whose chain contribution was zeroed.
     *            {RewardRemittanceFacet.remitManualBudget} can later send an
     *            operator-sized, fresh-only amount for that same day; it
     *            advances `rewardBudgetRemittedGlobal` but retires no
     *            finalize-time commitment, because none existed (that
     *            function's own natspec records it). The drawdown is real and
     *            this recomputation cannot see it.
     *
     *         5. BELOW the POOL's view of the day on a released-then-re-sent
     *            remittance. `releaseRemitReservation` restores the day's
     *            fresh commitment but deliberately leaves
     *            `rewardBudgetRemittedGlobal` charged, and the re-send
     *            charges it again — two real fresh outflows against the 69M
     *            cap for one finalize-time commitment. This recomputation
     *            reports the commitment, so the published series and the
     *            allocation counter legitimately disagree by the re-sent
     *            amount (Codex #1487 r2 P2).
     *
     *            Both readings are defensible and they answer different
     *            questions: the first outflow is stranded in transport and
     *            reaches no user, so the day's EMISSION is the commitment,
     *            while the day's POOL CONSUMPTION is the larger figure.
     *            Anyone reconciling this series against
     *            `rewardBudgetRemittedGlobal` must expect the gap rather
     *            than treat it as corruption.
     *
     *         So it is NOT a pure upper bound — 3 pushes one way and 4/5 the
     *         other. An earlier revision of this comment claimed an upper
     *         bound outright (Codex #1487 r1 P2), which held only until the
     *         zeroed-chain manual path is used.
     *
     *         Which regime a given day is in is NOT readable from this call —
     *         compare `dayId` against `armedFromDay` from
     *         {RewardAggregatorFacet.getGovernorCommitState}, one global read
     *         a dashboard makes once for the whole series.
     *
     *         The recomputation is stable over time only because every input
     *         is day-scoped and written ONCE at finalization: the day's cap
     *         threshold (set by {snapshotDayCapThreshold}, or broadcast to
     *         mirrors from Base's snapshot), the finalized global denominators,
     *         and the stamp's `scheduleFloor`. That is a real dependency, not
     *         an incidental one — making any of them mutable after finalize
     *         would let this published figure drift away from the reservation
     *         it claims to report, silently and retroactively.
     *
     *         Forfeits are deliberately not netted out. A forfeited entry's
     *         fresh share WAS emitted and then absorbed, so it belongs in
     *         `freshDrawdown` and reappears in the absorbed terms — the two
     *         are complementary, and subtracting here would double-count in
     *         the opposite direction.
     * @param  dayId Interaction-reward schedule day index.
     * @return stamped        True once THIS Diamond finalized the day as
     *         the canonical chain — per-day provenance, not merely that a
     *         stamp exists. A broadcast-written stamp from a mirror era
     *         reads false here on purpose. While false the
     *         three POOL figures are zero and must not be read as real
     *         zeros — an unfinalized day has no pool, not an empty one.
     *
     *         The two ABSORBED figures are still returned while `stamped` is
     *         false, but they are NOT equally live and an earlier revision of
     *         this comment wrongly said they were. `absorbedLocal` genuinely
     *         is: a credit lands on the day it happens, so gating it on the
     *         stamp would hide real absorption on the day in progress.
     *         `absorbedMirror` LAGS — it advances only when a mirror's report
     *         for that day is accepted, and a mirror cannot close day D until
     *         its own clock has passed D. So mid-day-D the mirror term is
     *         STRUCTURALLY zero however much those chains absorbed. Summing
     *         the pair on an unfinalized day therefore understates global
     *         absorption, by an amount that is not bounded by anything
     *         readable here. Read the sum as global only for a FINALIZED day;
     *         before that, read `absorbedLocal` as this chain's own figure and
     *         do not present the total as global.
     * @return scheduleFloor  Fresh half of the day's pool: the SCHEDULED
     *                          figure, itself capped by the remaining 69M
     *                          allowance (which is a spending ceiling, not a
     *                          balance created at deploy). This is not the
     *                          amount charged against that allowance — where
     *                          activity earns less than the schedule, the
     *                          charge is smaller. `freshDrawdown` below is
     *                          the actual draw.
     * @return recycledBudget Absorption-coupled recycled half. With
     *         `scheduleFloor` this gives `dailyPool` and hence
     *         `selfFundingRatio[D]`.
     * @return freshDrawdown  `netEmission[D]` — the schedule floor actually
     *         drawn fresh, subject to the five bounds above.
     * @return absorbedLocal  This chain's own day-`dayId` recycle credits.
     *
     *         **Day 0 now means the first scheduled day and nothing else**
     *         (#1504). It used to be a catch-all: {LibVpfiRecycle.credit}
     *         mapped every credit taken while the emission schedule was
     *         inactive to day 0, so this figure reported an arbitrarily long
     *         pre-launch period and the first schedule day added together,
     *         inseparably (Codex #1487 r3 P2). Pre-launch credits now
     *         accumulate in their own slot, readable via
     *         {getRecycledCreditedPreLaunch}, and a plotted series needs no
     *         day-0 caveat.
     *
     *         The LOCAL term is exact from the fix onward. A chain upgraded
     *         in place keeps whatever its day-0 slot already held, so its
     *         historical day 0 stays conflated — the fix cannot rewrite
     *         credits already taken. On a fresh deploy (the pre-live
     *         posture) day 0 is clean by construction.
     * @return absorbedMirror Day-`dayId` credits accepted from mirror
     *         chains' reports. `absorbedLocal + absorbedMirror` is the
     *         global `absorbed[D]`.
     *
     *         A LOWER bound once the day is finalized, and it is stated here
     *         because the sibling `freshDrawdown` carries five stated bounds
     *         and this one carried none. The ingress rejects reports for a
     *         finalized day, so a mirror whose report arrives late
     *         contributes nothing to this figure — ever. The absorption was
     *         real and is counted in that chain's own cumulative; only its
     *         attribution to THIS day is lost. Treat a rising series as
     *         evidence of absorption and never a flat one as evidence of its
     *         absence.
     */
    function getRecycleDayMetrics(uint256 dayId)
        external
        view
        returns (
            bool stamped,
            uint256 scheduleFloor,
            uint256 recycledBudget,
            uint256 freshDrawdown,
            uint256 absorbedLocal,
            uint256 absorbedMirror
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #1218 M5 (Codex #1487 r1 P2) — these are GLOBAL figures and only
        // the canonical chain computes them. A mirror is not merely missing
        // data, it would answer WRONGLY: the broadcast DOES install a
        // `dayPoolStamp` there, but `dailyGlobal*InterestNumeraire18` is
        // written only by Base's `finalizeDay`, so `committableForDay` would
        // read unset denominators and return a `freshDrawdown` of zero next
        // to a real floor — a plausible number rather than an obviously
        // absent one, which is precisely the failure this PR fixes for
        // `absorbed[D]`.
        //
        // Failing loudly is the right answer and costs a mirror nothing: its
        // own local absorption is already readable through
        // {ConfigFacet.getRecycledCreditedByDay}, and the per-chain mesh
        // ledger through {RewardAggregatorFacet}. Nothing here is the only
        // route to anything a mirror legitimately holds.
        // PROVENANCE first, role only as the fallback (Codex #1487 r4 P2).
        //
        // `dailyGlobalFinalized[dayId]` is written solely by
        // `_finalizeAndWrite`, in the same call as the denominators and the
        // stamp, and is never cleared. It is therefore an IMMUTABLE record
        // that THIS Diamond finalized THIS day as the canonical chain — a
        // fact about history, not about the present.
        //
        // An earlier revision gated on the CURRENT role alone and had this
        // backwards. Demoting a canonical Diamond with
        // `setIsCanonicalRewardChain(false)` — a role migration or a
        // failover — made every day it had legitimately finalized
        // unreadable, while the promoted replacement could not serve them
        // either (its own provenance flag is false for those days). The
        // whole historical series would vanish until the old Diamond was
        // re-promoted: a worse outcome than the mirror bug the gate was
        // added for.
        //
        // So a day carrying local provenance is served whatever the current
        // role, and the role check applies only to days WITHOUT it — where
        // this Diamond genuinely has no canonical data, and a mirror would
        // otherwise receive a plausible-looking `stamped == false` rather
        // than a clear refusal.
        bool provenanced = s.dailyGlobalFinalized[dayId];
        if (!provenanced && !s.isCanonicalRewardChain) {
            revert RecycleDayMetricsCanonicalChainOnly();
        }
        LibVaipakam.DayPoolStamp storage p = s.dayPoolStamp[dayId];
        absorbedLocal = s.recycledCreditedByDay[dayId];
        absorbedMirror = s.dayMirrorRecycledCredit[dayId];
        // Per-DAY provenance, not just the chain's CURRENT role (Codex #1487
        // r3 P2). `setIsCanonicalRewardChain` is a mutable admin setter that
        // flips either way and neither clears nor tags historical state, so a
        // Diamond promoted from mirror to canonical passes the role check
        // above while still holding broadcast-written `dayPoolStamp` entries
        // from its mirror era — days for which it never wrote the canonical
        // `dailyGlobal*` denominators. Trusting `p.stamped` there would
        // resurrect exactly the false-global reading the role gate exists to
        // prevent.
        //
        // `dailyGlobalFinalized[dayId]` is the right marker because it has a
        // single writer, `_finalizeAndWrite`, in the same block as the
        // denominators and the stamp itself — so it is true only for days
        // THIS Diamond finalized as the canonical chain, and it cannot be
        // false for a day whose denominators exist.
        if (!provenanced || !p.stamped) {
            return (false, 0, 0, 0, absorbedLocal, absorbedMirror);
        }
        stamped = true;
        scheduleFloor = p.scheduleFloor;
        recycledBudget = p.recycledBudget;
        // `scheduleFloor / 2` — the per-side half, matching the finalize
        // call EXACTLY (integer division included). A divergence here would
        // publish a figure the protocol never reserved.
        (freshDrawdown, ) = LibInteractionRewards.committableForDay(
            s,
            dayId,
            scheduleFloor / 2,
            0
        );
    }

    /**
     * @notice #1218 M5 — the recycle bucket's cumulative position and, with
     *         it, whether the tokens behind the published reserve actually
     *         exist.
     * @dev    `platformRetained` (governor design §9) is
     *         `bucket − outstandingRecycled − keeperBudget`, floored at zero.
     *
     *         The keeper term is NOT decorative, and it has TWO writers
     *         (#1569 M4 C3, Codex #2031 r7). The local one: once
     *         `recycleRegisterKeeperBps` is non-zero, `_applyRecycleRegister`
     *         earmarks part of each day's realized margin into
     *         `recycleKeeperBudget`. The cross-chain one: on a MIRROR, an
     *         arriving broadcast carrying a Base-authorized `keeperAllocate`
     *         credits the same slot, and that path does not consult the local
     *         knob at all — so a mirror with `recycleRegisterKeeperBps` unset
     *         can still hold a non-zero budget. Both are earmarks from INSIDE
     *         the bucket, so `recycleBucket` does not move either way, and
     *         the governor's own
     *         `_recycleFundable` nets it right alongside
     *         `outstandingCommitRecycled`. A consumer following a two-term
     *         formula therefore counts the entire keeper earmark as platform
     *         reserve, overstating it by exactly that amount for as long as
     *         the register is active. It is returned here rather than left to
     *         a second call against
     *         {ConfigFacet.getRecycleRegisterState} precisely because a
     *         second call is the kind of thing a dashboard omits and nobody
     *         notices — the register is dark today, so the error would appear
     *         only when it is switched on. It is returned
     *         as its three RAW terms rather than pre-computed, following the
     *         #1448 posture: the contracts publish the counters, consumers
     *         derive, and an independent re-derivation is what catches a
     *         relabelled figure. The netting is not optional — raw bucket
     *         growth overstates the reserve by counting committed-but-
     *         unclaimed user liabilities as retained margin.
     *
     *         That justification covers only the OVERSTATING direction, and
     *         the error runs the other way too: `platformRetained` can read a
     *         FALSE ZERO on the canonical chain. When a wedged recycled
     *         remittance is released, {LibVpfiRecycle.restoreReleasedRemit}
     *         adds the full amount back to `outstandingCommitRecycled` while
     *         deliberately NOT re-crediting `recycleBucket` — those tokens
     *         are locked in transport, so re-crediting would mint unbacked
     *         ledger. The subtraction then goes negative and floors at zero,
     *         reporting no retained reserve where value genuinely remains.
     *         The gap is not lost: it is what moved into
     *         `recycleReleasedRemitStrandedCumulative`, readable through
     *         {RewardAggregatorFacet.getRecycleCompositionPosition}. Read
     *         that beside this, or a stranded remittance renders as a
     *         depleted platform reserve.
     *
     *         `vpfiBalance` / `unearmarked` are NOT in §9. They are here
     *         because every other figure on this surface is computed from
     *         stored COUNTERS, and counters cannot notice that the tokens
     *         behind them have left. #1460 was exactly that: a fresh-only
     *         claim could spend VPFI backing the recycle bucket, after which
     *         `platformRetained` kept reporting reserve that was no longer
     *         there. Publishing a dashboard figure that is silently wrong is
     *         a worse outcome than publishing one alongside the balance that
     *         can falsify it.
     *
     *         This view MEASURES that quantity; the FIX landed separately in
     *         {RewardClaimFacet}, which now refuses any claim whose fresh
     *         components exceed `unearmarked` (#1460, closed — an earlier
     *         revision here said the defect remained open and a hard arming
     *         prerequisite, which was true when written). The view keeps its
     *         value after the fix: the gate stops NEW corruption, it does not
     *         attest that a Diamond carrying pre-fix history is sound, and
     *         `unearmarked` is still what separates a deployment that is
     *         actually corrupted from one that is merely fully consumed.
     * @return vpfiBalance         Diamond's live VPFI balance, all labels.
     * @return bucket              VPFI wei labelled as recycled runway.
     * @return unearmarked         THREE floored subtractions in sequence:
     *         `vpfiBalance − bucket`, then `strandedRecoveryReserved`, then
     *         the recovery position — the two terms this same view returns
     *         below, published so a reader can reproduce this figure. Said
     *         `vpfiBalance − bucket` alone until #1349: the pre-#1434
     *         formula, left on the RETURN DOC of the view whose whole
     *         purpose is letting an outside reader recompute the number.
     *         A zero here is ambiguous by construction — fully consumed and
     *         in breach look identical. Separating them takes four of the
     *         values this view returns — it returns eight, and "ALL FOUR"
     *         until #1349 was one more miscount from a comment about
     *         miscounts: compare `vpfiBalance` against
     *         `bucket + strandedRecoveryReserved + recoveryPositionReserved`.
     *         Comparing it against `bucket` alone — what this said until
     *         #1349 — misreads the case the recovery terms exist for:
     *         balance ten over bucket with twenty reserved floors
     *         `unearmarked` to zero while `vpfiBalance > bucket` still
     *         reads as healthy.
     *
     *         **Scoped to #1460, and NOT a general solvency figure.** It nets
     *         ONE custody class. {LibVpfiRecycle}'s separation invariant names
     *         TWO — `unclaimedRewardBudget + recycleBucket` — and nets only
     *         the second. (Borrower LIF custody, once a third class, was
     *         removed with the peg-custody path in #1980.) The canonical
     *         statement of the classes lives on
     *         {LibVpfiRecycle.backingPosition} and is deliberately not
     *         restated here.
     *         Its relationship to #1460's third condition needs stating
     *         carefully. The completion plan §M7 step 0 defines that
     *         condition as `balanceOf − recycleBucket`, and this value is
     *         no longer that expression — it is that expression MINUS the
     *         two recovery reservations, so it can never exceed the PLAN'S
     *         BOUND and can floor to zero while the plan's expression is
     *         still positive. That is the whole of what the subtraction
     *         proves. It does NOT mean the value cannot overstate genuinely
     *         free tokens — {LibVpfiRecycle.backingPosition} is an UPPER
     *         BOUND with other balance owners known and unsubtracted, and
     *         "can never overstate free tokens" until #1349 contradicted
     *         that in as many words. Conservative
     *         in the right direction for detecting a scheduled payout
     *         eating recycle backing, which is what the condition is for —
     *         but "defines it as exactly" was left standing here after
     *         #1434 added the two terms, so a reader reconciling this
     *         against the plan would find a mismatch and not know which
     *         side was wrong.
     *         But a payout consuming LIF custody is a DIFFERENT defect, and
     *         this number cannot see it. Do not read a healthy value here as
     *         "the Diamond is solvent across all custody classes".
     * @return outstandingRecycled Σ armed recycled commitments not yet
     *         consumed — the subtrahend of `platformRetained`.
     * @return paidOutRecycled     The bucket's LIVE net consumed figure —
     *         NOT a monotonic cumulative and NOT lifetime outflow (Codex
     *         #1487 r1 P2 corrected this label, which claimed both).
     *         {LibVpfiRecycle.consume} advances it when a recycled
     *         remittance is SENT, before any delivery acknowledgement, and
     *         {LibVpfiRecycle.restoreReleasedRemit} DECREMENTS it when that
     *         remittance is released. So during an in-flight send it counts
     *         tokens nobody has been paid, and after a release it omits
     *         tokens that physically left the Diamond and are stranded in
     *         transport. The released amount is not lost to accounting —
     *         it moves to `recycleReleasedRemitStrandedCumulative`, readable
     *         via {RewardAggregatorFacet.getRecycleCompositionPosition};
     *         read the two together to reconstruct gross outflow.
     * @return keeperBudget        VPFI earmarked INSIDE the bucket for the
     *         keeper-incentive register. On the CANONICAL chain, zero while
     *         `recycleRegisterKeeperBps` is unset, which is the default. On a
     *         MIRROR that is not sufficient: a Base-authorized broadcast
     *         earmark credits this slot without consulting that knob, so a
     *         non-zero budget beside an unset local register is a valid
     *         mirror state, not a corruption. An earlier revision of this
     *         line said zero-while-unset unconditionally, which told an
     *         operator reconciling this against
     *         {ConfigFacet.getRecycleRegisterState} that a legitimate state
     *         was impossible (Codex #2031 r7).
     *         The THIRD term of `platformRetained` — see the note above for
     *         why omitting it overstates the reserve rather than merely
     *         rounding it.
     */
    /// @dev #1566 slice 4 PR B — on an ACTIVATED deployment (reward custody
    ///      switched onto the holder) `bucket` and `recoveryPositionReserved`
    ///      are custody of the HOLDER, not subtrahends of `vpfiBalance`, and
    ///      `unearmarked` is `vpfiBalance − strandedRecoveryReserved`. The
    ///      legacy relation `vpfiBalance ≥ bucket + strandedRecoveryReserved
    ///      + recoveryPositionReserved` no longer holds there BY DESIGN; a
    ///      watcher recomposes the backing from
    ///      `RewardCustodyFacet.getRecycleBackingSnapshotV2`, which returns
    ///      these eight fields unchanged plus the activation flag and the
    ///      holder's balance and attributed total. This view keeps its shape
    ///      so an eight-field reader keeps decoding.
    function getRecycleBackingSnapshot()
        external
        view
        returns (
            uint256 vpfiBalance,
            uint256 bucket,
            uint256 unearmarked,
            uint256 outstandingRecycled,
            uint256 paidOutRecycled,
            uint256 keeperBudget,
            // #1434 P2-w2 — the arrival reservation (§4.1): quarantined
            // compensation value awaiting the R4 return, already
            // SUBTRACTED inside `unearmarked` and published here so the
            // watcher's backing figures can alarm on a fresh claim
            // spending recovery-reserved tokens.
            uint256 strandedRecoveryReserved,
            // #1434 P2-w5 — the Base recovery-position earmark (§4.2):
            // position balance (recovered − redispatched) + the overage
            // quarantine, i.e. exactly the second protocol-ledger term
            // `backingPosition` subtracts. Published for the same parity
            // reason as the term above — the watcher recomputes
            // `unearmarked` from components and must see every
            // subtrahend. Zero on mirrors.
            uint256 recoveryPositionReserved
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (vpfiBalance, bucket, unearmarked) = LibVpfiRecycle.backingPosition(s);
        outstandingRecycled = s.outstandingCommitRecycled;
        paidOutRecycled = s.paidOutRecycled;
        keeperBudget = s.recycleKeeperBudget;
        // #1566 closure 2 cutover PR 1 — the DIAMOND-SIDE reservation (the
        // part the holder backs is netted out), which is what `unearmarked`
        // above subtracts; identical to the raw counter on a deployment
        // whose custody is not activated.
        {
            uint256 reservedAll = s.strandedRecoveryReserved;
            uint256 held = s.strandedRecoveryReservedHeld;
            strandedRecoveryReserved = reservedAll > held ? reservedAll - held : 0;
        }
        recoveryPositionReserved = s.rewardBudgetRecovered
            - s.rewardBudgetRedispatched
            + s.strandedReturnOverage;
    }
}
