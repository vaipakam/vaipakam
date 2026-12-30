// src/facets/MetricsDashboardFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibMetricsTypes} from "../libraries/LibMetricsTypes.sol";
import {LibScanPage} from "../libraries/LibScanPage.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibCollateralFigures} from "../libraries/LibCollateralFigures.sol";
import {IClaimPartsHost, ClaimPart, ClaimPartView} from "../interfaces/IClaimPartsHost.sol";
// #1306 follow-up — previewInteractionRewards moved to the read-only lens.
import {InteractionRewardsLensFacet} from "./InteractionRewardsLensFacet.sol";

/**
 * @title MetricsDashboardFacet
 * @author Vaipakam Developer Team
 * @notice Per-user dashboard surface — bundles every read the
 *         frontend Dashboard makes on first paint into one scalar
 *         snapshot call, two paged counts and three paginated lists.
 *         AnalyticalGettersDesign.md §3.1, decisions D1–D4.
 *
 *         Replaces the ~13 RPC calls (or ~18 on indexer-fallback)
 *         the legacy multi-hook approach issues with a scalar
 *         read, a loans page and an offers page.
 *
 *         Below-fold tabs (filled offers, claimables history) lazy
 *         fetch on tab-click via the same paginated endpoints with
 *         a different `bool` flag.
 *
 * @dev Carved out of {MetricsFacet} to keep that contract under the
 *      EIP-170 24576-byte runtime ceiling — same precedent as
 *      `OfferMatchFacet` / `OfferCancelFacet`. Same Diamond, same
 *      storage; selectors land identically. Every entry point
 *      is a `view`.
 *
 *      Pagination: `limit` is hard-capped at 100 server-side per D2;
 *      the frontend's default is 20. The contract enforces the cap
 *      via {LimitTooLarge} so a misbehaving caller can't OOG-itself
 *      across thousands of items.
 *
 *      Iteration: (#3214) the loan and claim listers walk the position
 *      tokens the user HOLDS, not the loans the user was recorded on, so
 *      a position received by transfer shows for its holder and leaves
 *      its sender's view, and a claim is listed for the wallet it pays.
 *      The offer lister walks the user's own offer index and keeps only
 *      what {LibMetricsTypes.deriveOfferState} calls open (or accepted).
 *      Each (#2930) reads at most `maxScan` rows per call from a
 *      caller-held cursor ({LibScanPage}), so a call's cost is bounded by
 *      the rows it reads, not by the user's history. The counts page the
 *      same way ({countUserDashboardPositions}, {countUserDashboardOffers});
 *      the snapshot walks no list at all.
 */
contract MetricsDashboardFacet {
    /// @notice Pagination cap (D2). Callers asking a paginated lister to
    ///         read more than 100 rows (`maxScan > 100`) revert.
    uint256 public constant MAX_PAGE_LIMIT = 100;

    /// @notice Hard-cap exceeded.
    error LimitTooLarge(uint256 requested, uint256 max);

    /// @notice #1025 — max id-array length for the bulk batch-by-id views
    ///         {getOffersWithState} / {getLoansBatch}. Sized with headroom over
    ///         the frontend's `PAGE = 200` chunk so a correctly-configured
    ///         client never trips it; the cap only bounds worst-case response
    ///         size against a hand-rolled oversized call. A `view` over
    ///         `eth_call` can't OOG the chain, but an unbounded 30-field-per-id
    ///         array can still blow the RPC's response-size / time budget and
    ///         fail the whole refresh — the very large-inventory failure mode
    ///         these views exist to fix (#1025 design §5.2).
    uint256 public constant MAX_BATCH_IDS = 250;

    /// @notice #1025 — batch id array exceeded {MAX_BATCH_IDS}. A NAMED revert
    ///         (not a generic OOG / zero-data) so the frontend's revert-probe
    ///         can tell a cap violation apart from a missing-selector old-deploy
    ///         and surface the config bug instead of silently falling back to
    ///         per-id hydration (design §5.4).
    error BatchTooLarge(uint256 got, uint256 max);

    /// @notice #3214 — {getClaimPendingBatch} was given `sides` side flags
    ///         for `ids` loan ids; the two arrays are read in pairs.
    error BatchLengthMismatch(uint256 ids, uint256 sides);

    /// @notice Always-small scalar snapshot for the dashboard's
    ///         headline cards. EventSourcingAudit-friendly: every
    ///         field is recoverable from a single `eth_call` so the
    ///         IPFS-hosted frontend doesn't depend on the indexer
    ///         layer.
    /// @param vaultVpfiBalance         User's shown vault VPFI: the
    ///        smaller of the vault's record and its holding, so VPFI
    ///        sent in outside a platform step is not counted (VLT-114,
    ///        #4271). Drives the discount tier indicator.
    /// @param vpfiTier                  Discount tier (0–4) derived
    ///        from `vaultVpfiBalance` against the configured tier
    ///        thresholds.
    /// @param vpfiDiscountConsented     `s.vpfiDiscountConsent[user]`
    ///        — whether vaulted VPFI may be spent on protocol-fee
    ///        discounts.
    /// @param nextClaimRewards          VPFI the user's next reward claim
    ///        pays, at least ({InteractionRewardsLensFacet
    ///        .previewInteractionRewards}). Never the whole pending reward
    ///        by itself: read it with the two flags below.
    /// @param rewardsKnown              The reward read answered. While it is
    ///        false, `nextClaimRewards` is 0 because it is not known.
    /// @param rewardsNextStepOnly       The user has more reward entries than
    ///        one claim reads, so further claims can pay more.
    struct DashboardScalars {
        uint256 vaultVpfiBalance;
        uint8 vpfiTier;
        bool vpfiDiscountConsented;
        uint256 nextClaimRewards;
        bool rewardsKnown;
        bool rewardsNextStepOnly;
    }

    /// @notice What one page of the positions a user holds counts to.
    /// @param lenderLoans    Active loans held as lender.
    /// @param borrowerLoans  Active loans held as borrower.
    /// @param lenderClaims   Lender sides with a claim pending.
    /// @param borrowerClaims Borrower sides with a claim pending.
    struct PositionCounts {
        uint32 lenderLoans;
        uint32 borrowerLoans;
        uint32 lenderClaims;
        uint32 borrowerClaims;
    }

    /// @notice Loan + computed risk for a paginated dashboard row.
    /// @param loan          Lean flat {LibMetricsTypes.LoanSummary}
    ///        projection (omits rental/periodic/snapshot fields to keep
    ///        the viaIR array-coder shallow — consumers needing those
    ///        call the single-struct getLoanDetails view).
    /// @param ltvBps        Current LTV in basis points, when `ltvKnown`.
    /// @param healthFactor  Current HF (1e18 scale), when `healthKnown`.
    /// @param ltvKnown      The LTV could be read. While false, `ltvBps` is 0
    ///        and says nothing about the loan.
    /// @param healthKnown   The health factor could be read, likewise.
    struct LoanWithRisk {
        LibMetricsTypes.LoanSummary loan;
        uint256 ltvBps;
        uint256 healthFactor;
        bool ltvKnown;
        bool healthKnown;
    }

    /// @notice {LoanWithRisk} extended with a side tag for the
    ///         unified-table dashboard surface — the page renders
    ///         lender + borrower loans together with a role chip,
    ///         so the per-row tag lets it filter / colour without
    ///         a separate per-side fetch.
    /// @param loan          Lean flat {LibMetricsTypes.LoanSummary}
    ///        projection (see {LoanWithRisk}).
    /// @param ltvBps        Current LTV in basis points, when `ltvKnown`.
    /// @param healthFactor  Current HF (1e18 scale), when `healthKnown`.
    /// @param ltvKnown      The LTV could be read. While false, `ltvBps` is 0
    ///        and says nothing about the loan.
    /// @param healthKnown   The health factor could be read, likewise.
    /// @param borrowerSide  `true` when the queried user is the
    ///        borrower of this loan; `false` when they're the lender.
    struct LoanWithRiskAndSide {
        LibMetricsTypes.LoanSummary loan;
        uint256 ltvBps;
        uint256 healthFactor;
        bool ltvKnown;
        bool healthKnown;
        bool borrowerSide;
    }

    // ─── Scalar snapshot ─────────────────────────────────────────────────

    /**
     * @notice One-call dashboard headline read. Returns the scalar
     *         snapshot the frontend renders above the fold; the
     *         paginated list calls fetch lazily once this lands.
     * @param  user The wallet address whose dashboard is being viewed.
     */
    function getUserDashboardSnapshot(address user)
        external
        view
        returns (DashboardScalars memory snap)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        snap.vaultVpfiBalance = LibVPFIDiscount.shownVpfiBalance(user);
        snap.vpfiTier = LibVPFIDiscount.tierOf(snap.vaultVpfiBalance);
        snap.vpfiDiscountConsented = s.vpfiDiscountConsent[user];

        InteractionRewardsLensFacet lens = InteractionRewardsLensFacet(address(this));
        try lens.previewInteractionRewards(user) returns (uint256 atLeast, uint256, uint256) {
            try lens.getRewardClaimWindow(user) returns (uint256 from, uint256 to, uint256 total, uint64) {
                snap.nextClaimRewards = atLeast;
                snap.rewardsKnown = true;
                snap.rewardsNextStepOnly = to - from < total;
            } catch {}
        } catch {}
    }

    // ─── Paged counts ────────────────────────────────────────────────────

    /**
     * @notice Counts one page of the positions `user` holds: active loans and
     *         pending claims, by side, in one walk. A caller adds the pages up,
     *         read at one block, until the cursor reaches the inventory's
     *         length; before that the sum is "at least".
     * @dev    The tests are the lists' own ({getUserDashboardLoans},
     *         {getUserDashboardClaimables}); a claim counts once per side,
     *         however many parts it owes. Cursor rule: {getUserDashboardLoans}.
     * @param  user       The wallet whose positions are counted.
     * @param  cursor     Position in its token inventory to start from.
     * @param  maxScan    Most tokens this call reads (≤ {MAX_PAGE_LIMIT}).
     * @return counts     What this page holds.
     * @return nextCursor Position to resume from.
     */
    function countUserDashboardPositions(address user, uint256 cursor, uint32 maxScan)
        external
        view
        returns (PositionCounts memory counts, uint256 nextCursor)
    {
        if (maxScan > MAX_PAGE_LIMIT) revert LimitTooLarge(maxScan, MAX_PAGE_LIMIT);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 i;
        (i, nextCursor) = LibScanPage.window(LibPositionNFT.balanceOf(user), cursor, maxScan);
        for (; i < nextCursor; ++i) {
            (uint256 lid, bool borrowerSide) = _heldLoanAt(s, user, i);
            if (lid == 0) continue;
            if (LibMetricsHooks._isActive(s.loans[lid].status)) {
                if (borrowerSide) ++counts.borrowerLoans;
                else ++counts.lenderLoans;
            }
            if (_claimPending(s, lid, borrowerSide)) {
                if (borrowerSide) ++counts.borrowerClaims;
                else ++counts.lenderClaims;
            }
        }
    }

    /**
     * @notice Counts one page of the offers `user` created: open, and filled.
     * @dev    The state rule and the cursor are {getUserDashboardOffers}'s;
     *         pages add up as in {countUserDashboardPositions}.
     * @param  user       The offer creator.
     * @param  cursor     Position in the user's offer index to start from.
     * @param  maxScan    Most index rows this call reads (≤ {MAX_PAGE_LIMIT}).
     * @return open       Offers open now, in this page.
     * @return filled     Offers accepted, in this page.
     * @return nextCursor Position to resume from.
     */
    function countUserDashboardOffers(address user, uint256 cursor, uint32 maxScan)
        external
        view
        returns (uint32 open, uint32 filled, uint256 nextCursor)
    {
        if (maxScan > MAX_PAGE_LIMIT) revert LimitTooLarge(maxScan, MAX_PAGE_LIMIT);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[] storage userOffers = s.userOfferIds[user];
        uint256 i;
        (i, nextCursor) = LibScanPage.window(userOffers.length, cursor, maxScan);
        for (; i < nextCursor; ++i) {
            LibMetricsTypes.OfferState st = LibMetricsTypes.deriveOfferState(s, userOffers[i]);
            if (st == LibMetricsTypes.OfferState.Accepted) ++filled;
            else if (st == LibMetricsTypes.OfferState.Open) ++open;
        }
    }

    // ─── Paginated companions ────────────────────────────────────────────

    /**
     * @notice Per-side paginated view of active loans for a user,
     *         each with current LTV + Health-Factor pre-computed.
     * @param  user         The user to query.
     * @dev    #2930 — bounded by rows READ ({LibScanPage}): reads at most
     *         `maxScan` of the position tokens the user holds from `cursor`
     *         (#3214: keyed on the holder, not the loan's recorded party).
     *         The cursor is a position in that inventory, not a count of
     *         matches; a page may be empty with the scan unfinished, and the
     *         end is `nextCursor` reaching the inventory's length.
     * @param  borrowerSide `true` → loans whose borrower position the user
     *                      holds; `false` → whose lender position.
     * @param  cursor       Position in the user's position-token inventory
     *                      to start from.
     * @param  maxScan      Most index rows this call reads
     *                      (≤ {MAX_PAGE_LIMIT}).
     * @return loans        The matching {LoanWithRisk} records among the
     *                      rows read.
     * @return nextCursor   Position to resume from; the inventory's (or
     *                      index's) length once the scan has reached the end.
     */
    function getUserDashboardLoans(
        address user,
        bool borrowerSide,
        uint256 cursor,
        uint32 maxScan
    ) external view returns (LoanWithRisk[] memory loans, uint256 nextCursor) {
        if (maxScan > MAX_PAGE_LIMIT) revert LimitTooLarge(maxScan, MAX_PAGE_LIMIT);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Walk the position tokens the user holds (#3214) — O(user's
        // inventory) — instead of the protocol-wide `activeLoanIdsList`.
        (uint256 i, uint256 end) = LibScanPage.window(LibPositionNFT.balanceOf(user), cursor, maxScan);

        LoanWithRisk[] memory buf = new LoanWithRisk[](end - i);
        uint256 written;

        for (; i < end; ++i) {
            (uint256 lid, bool heldBorrowerSide) = _heldLoanAt(s, user, i);
            if (lid == 0 || heldBorrowerSide != borrowerSide) continue;
            LibVaipakam.Loan storage l = s.loans[lid];
            // The dashboard's "Your Loans" panel is the active subset.
            // #940 — the active dashboard set is Active OR FallbackPending (a
            // FallbackPending loan is still borrower-curable until the lender
            // claims). Share the protocol-wide predicate instead of a bare
            // `!= Active`, which silently dropped FallbackPending loans and could
            // let a borrower miss the cure window.
            if (!LibMetricsHooks._isActive(l.status)) continue;
            buf[written].loan = LibMetricsTypes.toLoanSummary(l);
            (buf[written].ltvKnown, buf[written].ltvBps, buf[written].healthKnown, buf[written].healthFactor) =
                _riskOf(l);
            written += 1;
        }

        // Trim to actual count.
        loans = new LoanWithRisk[](written);
        for (uint256 j = 0; j < written; j++) {
            loans[j] = buf[j];
        }
        nextCursor = end;
    }

    /**
     * @notice Paginated view of every active loan the user
     *         participates in — lender side AND borrower side
     *         merged into one stream, with each row tagged
     *         `borrowerSide` so the frontend's unified table can
     *         render + filter without a per-side fetch.
     * @dev    Architectural cleanliness over raw RPC count: the
     *         Dashboard page renders a single role-chip-filterable
     *         table of every loan the wallet touches, so a per-
     *         side {getUserDashboardLoans} forces two parallel
     *         fetches + client-side merge that defeats the
     *         contract-side pagination. This function preserves
     *         the unified UX in one call.
     *
     *         When the user is BOTH lender and borrower on the same
     *         loan (only possible via a borrower-buys-back-from-self
     *         exit path, currently unreachable), the row is emitted
     *         with `borrowerSide = true` (borrower side wins —
     *         matches the role the user is liable for).
     *
     *         #2930 — bounded by rows READ, with the cursor rule of
     *         {getUserDashboardLoans}.
     * @param  user       The user to query.
     * @param  cursor     Position in the user's position-token inventory
     *                    to start from.
     * @param  maxScan    Most index rows this call reads
     *                    (≤ {MAX_PAGE_LIMIT}).
     * @return rows       The matching {LoanWithRiskAndSide} records among
     *                    the rows read, each carrying the loan struct, live
     *                    LTV / HF, and the side tag.
     * @return nextCursor Position to resume from; the index's length once
     *                    the scan has reached the end.
     */
    function getUserDashboardLoansBothSides(
        address user,
        uint256 cursor,
        uint32 maxScan
    ) external view returns (LoanWithRiskAndSide[] memory rows, uint256 nextCursor) {
        if (maxScan > MAX_PAGE_LIMIT) revert LimitTooLarge(maxScan, MAX_PAGE_LIMIT);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Walk the position tokens the user holds (#3214), as
        // {getUserDashboardLoans} does. A wallet holding both sides of one
        // loan gets one row per side, each tagged with its side.
        (uint256 i, uint256 end) = LibScanPage.window(LibPositionNFT.balanceOf(user), cursor, maxScan);

        LoanWithRiskAndSide[] memory buf = new LoanWithRiskAndSide[](end - i);
        uint256 written;

        for (; i < end; ++i) {
            (uint256 lid, bool isBorrower) = _heldLoanAt(s, user, i);
            if (lid == 0) continue;
            LibVaipakam.Loan storage l = s.loans[lid];
            // #940 — the active dashboard set is Active OR FallbackPending (a
            // FallbackPending loan is still borrower-curable until the lender
            // claims).
            if (!LibMetricsHooks._isActive(l.status)) continue;
            buf[written].loan = LibMetricsTypes.toLoanSummary(l);
            buf[written].borrowerSide = isBorrower;
            (buf[written].ltvKnown, buf[written].ltvBps, buf[written].healthKnown, buf[written].healthFactor) =
                _riskOf(l);
            written += 1;
        }

        rows = new LoanWithRiskAndSide[](written);
        for (uint256 j = 0; j < written; j++) {
            rows[j] = buf[j];
        }
        nextCursor = end;
    }

    /**
     * @notice Paginated user-created offers — open (un-accepted) or
     *         filled (accepted) split by `filledOnly` flag (D4).
     * @param  user       The offer creator to query.
     * @dev    #2930 — bounded by rows READ, with the cursor rule of
     *         {getUserDashboardLoans} over the user's offer index.
     * @param  filledOnly `true` → only accepted offers; `false` →
     *                    only currently open offers.
     * @param  cursor     Position in the user's offer index to start from.
     * @param  maxScan    Most index rows this call reads
     *                    (≤ {MAX_PAGE_LIMIT}).
     * @return offers     The matching {LibMetricsTypes.OfferSummary}
     *                    records among the rows read (lean flat
     *                    projection — see
     *                    {MetricsFacet.getUserAllOffersWithDetails}).
     * @return nextCursor Position to resume from; the index's length once
     *                    the scan has reached the end.
     */
    function getUserDashboardOffers(
        address user,
        bool filledOnly,
        uint256 cursor,
        uint32 maxScan
    ) external view returns (LibMetricsTypes.OfferSummary[] memory offers, uint256 nextCursor) {
        if (maxScan > MAX_PAGE_LIMIT) revert LimitTooLarge(maxScan, MAX_PAGE_LIMIT);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Walk the user's lifetime offer index. The `accepted`
        // boolean partitions the same set into open vs filled —
        // one pass covers both the chip-filter cases without
        // touching the protocol-wide active list or the lifetime
        // offer space. O(user's offer count).
        uint256[] storage userOffers = s.userOfferIds[user];
        (uint256 i, uint256 end) = LibScanPage.window(userOffers.length, cursor, maxScan);
        LibMetricsTypes.OfferSummary[] memory buf = new LibMetricsTypes.OfferSummary[](end - i);
        uint256 written;
        for (; i < end; ++i) {
            uint256 offerId = userOffers[i];
            LibVaipakam.Offer storage o = s.offers[offerId];
            // Codex round-3 P2 #5 — exclude offers that landed in the
            // §19.7e ConsumedBySale terminal. They're not "open" (the
            // collateral is gone in a Seaport sale) and not "filled"
            // by an accept (no loan exists), so they don't belong in
            // either bucket the dashboard surfaces. The §19.7e read
            // path uses `MetricsFacet.getUserOffersByStatePaginated`
            // with `OfferState.ConsumedBySale` to render the
            // "Sold via OpenSea" history row.
            // #3214 — the one offer-state rule: a cancelled offer (deleted,
            // its id still in the index), an expired one and one consumed by
            // a sale are neither open nor filled.
            LibMetricsTypes.OfferState st = LibMetricsTypes.deriveOfferState(s, offerId);
            if (st != (filledOnly ? LibMetricsTypes.OfferState.Accepted : LibMetricsTypes.OfferState.Open)) continue;
            buf[written] = LibMetricsTypes.toOfferSummary(o);
            written += 1;
        }
        offers = new LibMetricsTypes.OfferSummary[](written);
        for (uint256 j = 0; j < written; j++) offers[j] = buf[j];
        nextCursor = end;
    }

    /**
     * @notice Paginated claimables for a user (lender or borrower
     *         side per D3). Includes lender post-resolution proceeds,
     *         borrower collateral refunds and NFT rental returns.
     * @param  user         The user to query.
     * @dev    #2930 — bounded by rows READ, with the cursor rule of
     *         {getUserDashboardLoans}.
     * @param  borrowerSide `true` → claims on borrower positions the user
     *                      holds; `false` → on lender positions.
     * @param  cursor       Position in the user's position-token inventory
     *                      to start from.
     * @param  maxScan      Most index rows this call reads
     *                      (≤ {MAX_PAGE_LIMIT}).
     * @return loanIds      The loan of each part, aligned with `parts`: a loan
     *                      that owes several parts repeats.
     * @return parts        What is owed, one row per part
     *                      ({IClaimPartsHost.getClaimParts}): its token, its
     *                      amount and whose vault it waits in. The side's own
     *                      claim (`claimAsLender` / `claimAsBorrower`) collects
     *                      every part of the loan. A row with amount 0 owes
     *                      nothing: the claim only closes the position.
     * @return nextCursor   Position to resume from; the inventory's (or
     *                      index's) length once the scan has reached the end.
     */
    function getUserDashboardClaimables(
        address user,
        bool borrowerSide,
        uint256 cursor,
        uint32 maxScan
    )
        external
        view
        returns (
            uint256[] memory loanIds,
            ClaimPartView[] memory parts,
            uint256 nextCursor
        )
    {
        if (maxScan > MAX_PAGE_LIMIT) revert LimitTooLarge(maxScan, MAX_PAGE_LIMIT);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Walk the position tokens the user holds (#3214): a claim pays the
        // position's holder, so it is listed for that wallet, whoever the
        // loan first recorded.
        (uint256 i, uint256 end) = LibScanPage.window(LibPositionNFT.balanceOf(user), cursor, maxScan);

        uint256[] memory idBuf = new uint256[](end - i);
        ClaimPartView[][] memory owed = new ClaimPartView[][](end - i);
        uint256 sides;
        uint256 total;
        for (; i < end; ++i) {
            (uint256 lid, bool heldBorrowerSide) = _heldLoanAt(s, user, i);
            if (lid == 0 || heldBorrowerSide != borrowerSide) continue;
            // #941 — list exactly what the claim call would pay.
            if (!_claimPending(s, lid, borrowerSide)) continue;
            idBuf[sides] = lid;
            owed[sides] = _partsOwed(s, lid, borrowerSide);
            total += owed[sides].length;
            ++sides;
        }

        loanIds = new uint256[](total);
        parts = new ClaimPartView[](total);
        uint256 n;
        for (uint256 j; j < sides; ++j) {
            for (uint256 k; k < owed[j].length; ++k) {
                loanIds[n] = idBuf[j];
                parts[n++] = owed[j][k];
            }
        }
        nextCursor = end;
    }

    // ─── #1025 bulk wallet-dashboard batch-by-id views ───────────────────────

    /**
     * @notice #1025 — hydrate an arbitrary array of offer ids into flat
     *         {LibMetricsTypes.OfferView} DTOs, each already carrying its
     *         canonical {LibMetricsTypes.OfferState}. Aave-`UiPoolDataProvider`
     *         shaped: one `eth_call` replaces the per-id `getOffer` +
     *         `getOfferState` pair the wallet dashboard issues for every
     *         enumerated offer, cutting `2×N` reads to `⌈N/PAGE⌉` chunked calls.
     * @dev    STRICTLY POSITIONAL — `views[i]` corresponds to `offerIds[i]`,
     *         duplicates preserved, NOT deduped (design §5.2). An unknown /
     *         never-existed / cancel-deleted id yields a zero-value element with
     *         `state == Cancelled` (matching {LibMetricsTypes.deriveOfferState}'s
     *         `o.id == 0` legacy-compat contract) — the batch does NOT revert on
     *         a stale id, so one bad id can't blank a whole refresh. The caller
     *         MUST chunk its id set into ≤ {MAX_BATCH_IDS} slices (the frontend's
     *         `PAGE = 200` is well within); an over-cap array reverts
     *         {BatchTooLarge}. Pure `view`.
     * @param  offerIds The offer ids to hydrate (caller-bounded, ≤ MAX_BATCH_IDS).
     * @return views    Positional, non-deduped {OfferView} array.
     */
    function getOffersWithState(uint256[] calldata offerIds)
        external
        view
        returns (LibMetricsTypes.OfferView[] memory views)
    {
        uint256 n = offerIds.length;
        if (n > MAX_BATCH_IDS) revert BatchTooLarge(n, MAX_BATCH_IDS);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        views = new LibMetricsTypes.OfferView[](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 id = offerIds[i];
            // Derive state from the SAME source of truth MetricsFacet uses, then
            // project the row once. A never-existed id derives to `Cancelled`
            // and projects a zero-value `Offer` — the frontend filters it
            // exactly as its per-id guard does today.
            LibMetricsTypes.OfferState st = LibMetricsTypes.deriveOfferState(s, id);
            views[i] = LibMetricsTypes.toOfferView(s.offers[id], st);
        }
    }

    /**
     * @notice #1025 — hydrate an arbitrary array of loan ids into flat
     *         {LibMetricsTypes.LoanView} DTOs (lean {LibMetricsTypes.LoanSummary}
     *         + the two counterparty display addresses). One `eth_call` replaces
     *         the per-id `getLoanDetails` fat-struct read the wallet dashboard
     *         issues for every held loan position.
     * @dev    STRICTLY POSITIONAL and NON-DEDUPED — load-bearing for dual-role
     *         holders: when a wallet holds BOTH the lender and borrower position
     *         NFTs for the same loan, the frontend's holder enumeration returns
     *         that `loanId` twice (paired with two `heldTokenId`s); echoing the
     *         duplicate as two identical elements lets the consumer zip each back
     *         to its role. A collapse-on-dedupe would hide one side from
     *         Positions/Claimables (design §5.2/§5.4). An unknown id yields a
     *         zero-value element (`lender == 0 && borrower == 0`) — no revert on a
     *         stale id. Caller MUST chunk to ≤ {MAX_BATCH_IDS}; over-cap reverts
     *         {BatchTooLarge}. Pure `view`.
     * @param  loanIds The loan ids to hydrate (caller-bounded, ≤ MAX_BATCH_IDS).
     * @return views   Positional, non-deduped {LoanView} array.
     */
    function getLoansBatch(uint256[] calldata loanIds)
        external
        view
        returns (LibMetricsTypes.LoanView[] memory views)
    {
        uint256 n = loanIds.length;
        if (n > MAX_BATCH_IDS) revert BatchTooLarge(n, MAX_BATCH_IDS);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        views = new LibMetricsTypes.LoanView[](n);
        for (uint256 i = 0; i < n; i++) {
            views[i] = LibMetricsTypes.toLoanView(s.loans[loanIds[i]]);
        }
    }

    /**
     * @notice #3214 — whether each loan side still has a claim PENDING: the
     *         one claim-pending rule ({LibCloseoutFreeze.lenderClaimPending} /
     *         {borrowerClaimPending}, #941) the claimables views and the claim
     *         calls use, per position. Lets a wallet holding a position it
     *         received on an ended loan learn whether a claim is still open
     *         on it, without re-implementing the rule. The rule reads the
     *         loan, not the caller; the claim itself pays whoever holds the
     *         side's position token.
     *
     *         Pending is not "pays now". The claim call can still refuse a
     *         pending side: its own holder and sanctions checks, and on the
     *         lender side a lender leg parked at settlement because its
     *         token refused it (#3669), which the claim first moves to the
     *         lender's vault and which reverts the claim while the token
     *         still refuses. A caller that needs the outcome simulates the
     *         claim itself.
     * @dev    STRICTLY POSITIONAL, like {getLoansBatch}: `pending[i]` answers
     *         `loanIds[i]` on side `borrowerSide[i]`. An unknown id answers
     *         false. Caller MUST chunk to ≤ {MAX_BATCH_IDS}; over-cap reverts
     *         {BatchTooLarge}, and arrays of different lengths revert
     *         {BatchLengthMismatch}. Pure `view`.
     * @param  loanIds      The loans to ask about.
     * @param  borrowerSide Per loan: `true` for the borrower side, `false`
     *                      for the lender side.
     * @return pending      Positional answers.
     */
    function getClaimPendingBatch(uint256[] calldata loanIds, bool[] calldata borrowerSide)
        external
        view
        returns (bool[] memory pending)
    {
        uint256 n = loanIds.length;
        if (n > MAX_BATCH_IDS) revert BatchTooLarge(n, MAX_BATCH_IDS);
        if (borrowerSide.length != n) revert BatchLengthMismatch(n, borrowerSide.length);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        pending = new bool[](n);
        for (uint256 i = 0; i < n; i++) {
            pending[i] = _claimPending(s, loanIds[i], borrowerSide[i]);
        }
    }

    // ─── Internal helpers ────────────────────────────────────────────────

    /// @dev #3214 — the loan whose position token `user` holds at `index`
    ///      of its inventory, and whether it is the borrower side; loan 0 for
    ///      an offer token or a retired one (a claimed position kept as a
    ///      receipt). The one holder rule every loan and claim view here uses.
    function _heldLoanAt(LibVaipakam.Storage storage s, address user, uint256 index)
        internal
        view
        returns (uint256 loanId, bool borrowerSide)
    {
        uint256 tokenId = LibPositionNFT.tokenOfOwnerByIndex(user, index);
        if (LibPositionNFT.isRetired(tokenId)) return (0, false);
        loanId = s.loanIdByPositionTokenId[tokenId];
        if (loanId != 0) borrowerSide = s.loans[loanId].borrowerTokenId == tokenId;
    }

    /// @dev Whether that side's claim call would pay or close something.
    function _claimPending(LibVaipakam.Storage storage s, uint256 loanId, bool borrowerSide)
        private
        view
        returns (bool)
    {
        return borrowerSide
            ? LibCloseoutFreeze.borrowerClaimPending(s, loanId)
            : LibCloseoutFreeze.lenderClaimPending(s, loanId);
    }

    /// @dev A pending side's parts. One that owes nothing any more keeps one
    ///      row at amount 0, so the position it still closes is not lost from
    ///      the list.
    function _partsOwed(LibVaipakam.Storage storage s, uint256 loanId, bool borrowerSide)
        private
        view
        returns (ClaimPartView[] memory parts)
    {
        parts = IClaimPartsHost(address(this)).getClaimParts(loanId, !borrowerSide);
        if (parts.length != 0) return parts;
        LibVaipakam.ClaimInfo storage row = borrowerSide ? s.borrowerClaims[loanId] : s.lenderClaims[loanId];
        LibVaipakam.Loan storage loan = s.loans[loanId];
        parts = new ClaimPartView[](1);
        parts[0].part = borrowerSide ? ClaimPart.BorrowerRow : ClaimPart.LenderRow;
        parts[0].asset = row.asset;
        parts[0].vaultOwner = borrowerSide ? loan.borrower : loan.lender;
    }

    /// @dev A row's risk figures and whether each is known, for both loan
    ///      lists. A price that cannot be read leaves the row in the list.
    function _riskOf(LibVaipakam.Loan storage loan)
        private
        view
        returns (bool ltvKnown, uint256 ltv, bool healthKnown, uint256 health)
    {
        (ltvKnown, ltv) = LibCollateralFigures.ltvBps(loan);
        (healthKnown, health) = LibCollateralFigures.healthFactor(loan);
    }
}
