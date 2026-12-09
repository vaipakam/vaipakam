// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibMarketLedger} from "./LibMarketLedger.sol";
import {LibIntegrator} from "./LibIntegrator.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/// @title LibMetricsHooks
/// @notice Central bookkeeping for the MetricsFacet O(1) counter / active-set
///         index layer. Every loan/offer lifecycle edge that affects analytics
///         routes through one of the hook entry points here — no facet writes
///         to the counter storage directly.
///
/// @dev Hook coverage (must stay exhaustive):
///        • {onLoanInitialized}     — called from LoanFacet after the loan
///          struct is fully populated (lender, borrower, asset fields all set).
///        • {onInternalVehicleInitialized} — the same moment, for the
///          lender-sale vehicle: a loan RECORD that is not a counted
///          POSITION (#1503 item 26). Registries yes, counters no.
///        • {onLoanStatusChanged}   — called from LibLifecycle.transition /
///          transitionFromAny for every status edge. FallbackPending ↔ Active
///          is a no-op for counts because both states are "active" under
///          MetricsFacet._isActive.
///        • {onOfferCreated}        — called from OfferFacet.createOffer once
///          the offer struct is populated.
///        • {onOfferAccepted}       — called from OfferFacet.acceptOffer,
///          PrecloseFacet acceptance, and EarlyWithdrawalFacet acceptance.
///        • {onOfferCancelled}      — called from OfferFacet.cancelOffer.
///
/// @dev Active-set indices use the swap-and-pop pattern with a 1-based position
///      map so a stored `0` unambiguously means "not in the list." List
///      mutations are O(1); enumeration is O(results).
///
/// @dev Migration: if this library is introduced on a diamond that already
///      holds live loans/offers, the counters will reflect only NEW activity
///      until a one-time backfill runs. Pre-mainnet deployments are unaffected.
library LibMetricsHooks {
    using EnumerableSet for EnumerableSet.AddressSet;

    /// @notice A sale vehicle was registered without the real loan it carries.
    /// @dev    Guards the one input that makes the mark meaningful: the mark
    ///         IS the real loan id, so zero would both fail to identify the
    ///         vehicle and leave the acceptance event nothing true to name.
    error InternalVehicleNeedsRealLoan();
    /// @dev #3205 — `tokenId` is already the position token of loan `boundLoanId`.
    error PositionTokenBoundToAnotherLoan(uint256 tokenId, uint256 boundLoanId);

    /// @notice #3755 — a settlement paid `gross` of interest on loan `loanId`.
    ///         Emitted at the one step every interest payment passes
    ///         ({onInterestPaid}), so every route states it the same way: a
    ///         repayment, a partial repayment, a preclose, a refinance payoff,
    ///         a swap-to-repay, a prepay-listing sale, a forced sale and a
    ///         discounted liquidation.
    /// @param  loanId The loan that paid it.
    /// @param  asset  The asset it was paid in (the loan's principal asset).
    /// @param  gross  The interest the settlement charged, late fee included
    ///                where the route charges one, before the treasury's
    ///                yield fee. The same figure `lifetimeInterestPaid` grows
    ///                by. A forced sale states what it recovered, not what was
    ///                owed. It states what the loan PAID, not who received it:
    ///                on a sold loan the seller-claim events state the split.
    /// @dev    Not emitted for a fallback recovery (it settles principal,
    ///         interest and the fallback bonus as one figure, so no interest
    ///         amount can be stated for it) nor for an NFT rental.
    /// @custom:event-category state-change/loan-mutation
    event LoanInterestPaid(uint256 indexed loanId, address indexed asset, uint256 gross);

    /// @notice #3755 — `gross` of the interest a {LoanInterestPaid} on loan
    ///         `loanId` stated did not arrive at the lender side and is still
    ///         owed: a payout parked for the holder arrived short. A later
    ///         payment that settles it states it again in its own
    ///         {LoanInterestPaid}, so the interest a loan has paid is the sum
    ///         of its {LoanInterestPaid} amounts less the sum of these.
    /// @param  loanId The loan.
    /// @param  asset  The asset (the loan's principal asset).
    /// @param  gross  The gross interest taken back. The counter it mirrors
    ///                saturates at zero; this states the full amount.
    /// @custom:event-category state-change/loan-mutation
    event LoanInterestUndelivered(uint256 indexed loanId, address indexed asset, uint256 gross);

    // ───────────────────────── Loan hooks ─────────────────────────

    /// @notice #1832 — records `gross` of interest paid on `loan`: the
    ///         interest (late fee included) a settlement charged the borrower,
    ///         before the treasury's yield fee, keyed by the loan's principal
    ///         asset. The ONE place `lifetimeInterestPaid` grows.
    /// @dev    Called exactly once per settlement, at one of two seams: every
    ///         payout on a loan that stays open (and the offset completion)
    ///         passes through `LibInterestLedger.paySellersFirst`, which calls
    ///         this; every other terminal settlement calls it where its
    ///         interest figure is final. A forced sale records what it
    ///         recovered, not what was owed. A fallback recovery (in kind, or
    ///         the claim-time retry) is NOT recorded: it settles principal,
    ///         interest and the fallback bonus as one figure, so no interest
    ///         amount can be stated for it. NFT rentals are not loans of an
    ///         ERC-20 and never record. Emits {LoanInterestPaid} (#3755).
    function onInterestPaid(LibVaipakam.Loan storage loan, uint256 gross) internal {
        if (gross == 0 || loan.assetType != LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.storageSlot().lifetimeInterestPaid[loan.principalAsset] += gross;
        emit LoanInterestPaid(loan.id, loan.principalAsset, gross);
    }

    /// @notice #1832 — takes back `gross` that {onInterestPaid} recorded for a
    ///         payout to the lender side that then arrived short and left that
    ///         interest owed. The ONE place the counter falls; its only caller
    ///         is `LibInterestLedger.holderParked`, the ledger's measurement of
    ///         a parked share's arrival, so the counter states interest the
    ///         loan has settled, never interest a later payment will settle and
    ///         record again. Saturates at zero. Emits {LoanInterestUndelivered}
    ///         (#3755).
    function onInterestUndelivered(LibVaipakam.Loan storage loan, uint256 gross) internal {
        if (gross == 0 || loan.assetType != LibVaipakam.AssetType.ERC20) return;
        mapping(address => uint256) storage paid = LibVaipakam.storageSlot().lifetimeInterestPaid;
        uint256 cur = paid[loan.principalAsset];
        paid[loan.principalAsset] = cur > gross ? cur - gross : 0;
        emit LoanInterestUndelivered(loan.id, loan.principalAsset, gross);
    }

    /// @notice Registers a freshly-created loan in every analytics index.
    /// @dev Call from LoanFacet after the loan struct has been fully
    ///      populated (lender, borrower, asset fields, tokenIds). Safe to
    ///      call exactly once per loan id.
    function onLoanInitialized(LibVaipakam.Loan storage loan) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 id = loan.id;

        s.activeLoansCount += 1;
        s.totalLoansEverCreated += 1;
        s.interestRateBpsSum += loan.interestRateBps;

        // #1832 — lifetime principal lent, per ERC-20 asset, at the figure the
        // loan opened with (a later partial repay shrinks `loan.principal`, so
        // reading it back at any later point would undercount). Read by
        // `MetricsFacet.getProtocolStats` and `getLifetimeLendingTotals`
        // without a scan of loan ids.
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            s.lifetimePrincipalLent[loan.principalAsset] += loan.principal;
            s.lifetimeLendingAssets.add(loan.principalAsset);
        }

        // Active-set list for O(results) global enumeration.
        s.activeLoanIdsList.push(id);
        s.activeLoanIdsListPos[id] = s.activeLoanIdsList.length; // 1-based

        // EC-003 Phase 2 — per-(principal, collateral) asset-pair index
        // of matchable loans. Mirrors `assetPairActiveOfferIds` for the
        // offer side. Powers `MetricsFacet.hasInternalMatchCandidate(...)`
        // and the Phase 3 auto-dispatch in
        // `triggerLiquidation` / `triggerDefault` /
        // `claimAsLenderWithRetry`. Loans stay in the index across
        // Active ↔ FallbackPending edges (both are matchable); terminal
        // transitions remove via swap-and-pop in `onLoanStatusChanged`.
        s.assetPairActiveLoanIds[loan.principalAsset][loan.collateralAsset].push(id);
        s.assetPairActiveLoanIdsPos[loan.principalAsset][loan.collateralAsset][id] =
            s.assetPairActiveLoanIds[loan.principalAsset][loan.collateralAsset].length;
        // Instant market §8 — the loan now counts toward Lent.
        LibMarketLedger.syncLoan(s, loan);

        // Unique-user tracking — both sides counted exactly once across
        // all their lifetime activity (offers + loans).
        _markUserSeen(s, loan.lender);
        _markUserSeen(s, loan.borrower);

        // Per-collection NFT vault counts (active legs only).
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20 &&
            loan.principalAsset != address(0)
        ) {
            s.nftsInVaultByCollection[loan.principalAsset] += 1;
        }
        if (
            loan.collateralAssetType != LibVaipakam.AssetType.ERC20 &&
            loan.collateralAsset != address(0)
        ) {
            s.nftsInVaultByCollection[loan.collateralAsset] += 1;
        }

        // Position NFT → loan id reverse mapping (O(1) NFT-rental lookup). On
        // a direct accept the consumed offer's tokenId carries over from
        // offer-position to loan-position; a match slice takes fresh tokens on
        // both sides (#3205, LoanFacet._mintCounterpartyPosition). Clear the
        // offer-side reverse mapping so `getUserPositionOffers` no longer
        // returns a carried-over tokenId as an OPEN offer position. A token
        // already bound to another loan is refused (#3205).
        _registerPositionTokens(s, loan, id);
    }

    /// @notice Registers the lender-sale VEHICLE — a loan record that is not a
    ///         counted position — in the registries that describe records,
    ///         while entering none of the indices that count positions.
    /// @dev #1503 item 26. The distinction this draws is between the two kinds
    ///      of work {onLoanInitialized} does, which is why the vehicle needs
    ///      its own entry point rather than a caller-side skip of the whole
    ///      hook: a skip would silently drop whatever else the hook grows.
    ///
    ///      NOT done here — the position-counting effects, each of which
    ///      {onLoanStatusChanged} reverses on the terminal edge the vehicle
    ///      takes through {LibLifecycle.transitionInternalVehicle} (which runs
    ///      no hook at all): the active count, the active-id list, the
    ///      asset-pair match-candidate index, and the per-collection
    ///      NFT-in-vault counts. Never counted and never uncounted, so every
    ///      write balances exactly. Also not done: `totalLoansEverCreated` and
    ///      `interestRateBpsSum`, which no terminal reverses — those are
    ///      excluded on the same intent rather than by symmetry, because they
    ///      describe real positions and the vehicle would inflate the first
    ///      and skew the second by the SALE's rate forever.
    ///
    ///      DONE here — the effects that are about records and holders rather
    ///      than about positions, and which no terminal reverses either:
    ///      unique-user marking (a buyer acquiring a position is a protocol
    ///      participant even though the vehicle is not their loan) and the
    ///      position-token registry handover (the vehicle consumes the sale
    ///      offer's position NFT, so the offer-side reverse entry must be
    ///      released or the SELLER keeps showing a consumed listing as an open
    ///      offer position until the token is burned at completion).
    ///      ALSO done here, and load-bearing beyond bookkeeping (Codex #1825
    ///      r1): the DURABLE mark, `internalVehicleRealLoanId`. Suppressing
    ///      writes and events is not enough on its own — the record persists
    ///      in `loans` under an id drawn from `nextLoanId`, so every
    ///      enumerate-by-id-range surface would keep finding it. The mark is
    ///      what those surfaces filter on, and what tells a later completion
    ///      whether this vehicle belongs to the silent regime at all.
    /// @param realLoanId The loan whose lender position the vehicle carries.
    ///        Must be non-zero — a zero mark is indistinguishable from an
    ///        unmarked record, which would silently re-admit the vehicle to
    ///        every surface this exists to exclude.
    function onInternalVehicleInitialized(
        LibVaipakam.Loan storage loan,
        uint256 realLoanId
    ) internal {
        if (realLoanId == 0) revert InternalVehicleNeedsRealLoan();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.internalVehicleRealLoanId[loan.id] = realLoanId;
        s.internalVehicleLoanCount += 1;
        _markUserSeen(s, loan.lender);
        _markUserSeen(s, loan.borrower);
        _registerPositionTokens(s, loan, loan.id);
    }

    /// @notice True when `loanId` is a lender-sale transitional vehicle
    ///         created under the #1503 item 26 regime — i.e. a record that no
    ///         loan-enumerating surface may return.
    /// @dev    One reader for every filter site, so "what counts as a vehicle"
    ///         is defined once rather than re-derived per view.
    function isInternalVehicle(
        LibVaipakam.Storage storage s,
        uint256 loanId
    ) internal view returns (bool) {
        return s.internalVehicleRealLoanId[loanId] != 0;
    }

    /// @dev Position-NFT registry upkeep shared by the real-loan and
    ///      sale-vehicle entry points: point each position token at this loan,
    ///      and release the offer-side entry the token carried before it became
    ///      a loan position.
    function _registerPositionTokens(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 id
    ) private {
        _bindPositionToken(s, loan.lenderTokenId, id);
        _bindPositionToken(s, loan.borrowerTokenId, id);
    }

    /// @dev #3205 — one position token per loan side, never shared across
    ///      loans: a token already bound to another loan is refused, so two
    ///      loans can never answer to one NFT.
    function _bindPositionToken(LibVaipakam.Storage storage s, uint256 tokenId, uint256 id) private {
        if (tokenId == 0) return;
        uint256 bound = s.loanIdByPositionTokenId[tokenId];
        if (bound != 0 && bound != id) revert PositionTokenBoundToAnotherLoan(tokenId, bound);
        s.loanIdByPositionTokenId[tokenId] = id;
        delete s.offerIdByPositionTokenId[tokenId];
    }

    /// @notice Updates counters and the active-set list for a loan status edge.
    /// @dev Called by LibLifecycle on every transition. Uses the legal-edge
    ///      invariant: Active ↔ FallbackPending preserves "active", every
    ///      other transition either enters or leaves the active set.
    function onLoanStatusChanged(
        LibVaipakam.Loan storage loan,
        LibVaipakam.LoanStatus from,
        LibVaipakam.LoanStatus to
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 id = loan.id;

        bool wasActive = _isActive(from);
        bool isActive = _isActive(to);

        if (wasActive && !isActive) {
            // Loan exits the active set → decrement count, swap-pop, and
            // release per-collection NFT counts for any NFT legs.
            if (s.activeLoansCount > 0) s.activeLoansCount -= 1;
            _removeFromActiveLoanList(s, id);
            // EC-003 Phase 2 — also drop the loan from the per-asset-pair
            // index. The Active ↔ FallbackPending case is already
            // excluded by the `wasActive && !isActive` guard (both
            // statuses are "active" per `_isActive`).
            _removeFromAssetPairLoanList(s, loan);

            if (
                loan.assetType != LibVaipakam.AssetType.ERC20 &&
                loan.principalAsset != address(0) &&
                s.nftsInVaultByCollection[loan.principalAsset] > 0
            ) {
                s.nftsInVaultByCollection[loan.principalAsset] -= 1;
            }
            if (
                loan.collateralAssetType != LibVaipakam.AssetType.ERC20 &&
                loan.collateralAsset != address(0) &&
                s.nftsInVaultByCollection[loan.collateralAsset] > 0
            ) {
                s.nftsInVaultByCollection[loan.collateralAsset] -= 1;
            }
            // #393 v1-b — the intent live-principal release does NOT live here:
            // this hook inlines into every loan-transition facet and RiskFacet
            // is at the EIP-170 edge. It is instead released at lender-claim time
            // (ClaimFacet → LenderIntentFacet.releaseIntentExposure, loan-sale-
            // safe via `intentOrigin`), when the principal actually returns to
            // the lender's vault and becomes re-lendable.
        }

        // terminalBadOrSettledCount tracks the "defaulted or settled" set
        // that MetricsFacet.getProtocolStats' defaultRateBps consumes. Only
        // the transition INTO the set counts — Defaulted → Settled stays
        // within the set and must not double-count.
        bool wasTerminal = from == LibVaipakam.LoanStatus.Defaulted ||
            from == LibVaipakam.LoanStatus.Settled;
        bool isTerminal = to == LibVaipakam.LoanStatus.Defaulted ||
            to == LibVaipakam.LoanStatus.Settled;
        if (!wasTerminal && isTerminal) s.terminalBadOrSettledCount += 1;
        // Instant market §8 — a loan leaving the active set stops counting
        // toward Lent (an Active <-> FallbackPending edge changes nothing).
        LibMarketLedger.syncLoan(s, loan);
        // #3720 — an integrator's public record counts a loan it brought that
        // defaulted or was liquidated within 7 days of opening. Only the two
        // edges that END a loan badly count: into Defaulted (a time-based
        // default or a liquidation) and into InternalMatched (a match
        // liquidation). Both are reachable only from the active set, so each
        // loan counts at most once. Settled is NOT one of them: a repaid loan
        // settles too, and Defaulted / InternalMatched -> Settled is the same
        // bad end being claimed, already counted.
        if (to == LibVaipakam.LoanStatus.Defaulted || to == LibVaipakam.LoanStatus.InternalMatched) {
            LibIntegrator.onLoanBadEnd(loan);
        }
    }

    // ───────────────────────── Offer hooks ────────────────────────

    /// @notice Registers a newly-created offer in the active-offer index.
    function onOfferCreated(LibVaipakam.Offer storage offer) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 id = offer.id;

        s.activeOffersCount += 1;
        s.activeOfferIdsList.push(id);
        s.activeOfferIdsListPos[id] = s.activeOfferIdsList.length;

        // Per-asset-pair active index — the OfferBook 2-filter
        // surface reads from this map. Push + record 1-based pos.
        s.assetPairActiveOfferIds[offer.lendingAsset][offer.collateralAsset].push(id);
        s.assetPairActiveOfferIdsPos[offer.lendingAsset][offer.collateralAsset][id] =
            s.assetPairActiveOfferIds[offer.lendingAsset][offer.collateralAsset].length;

        // #3242 — the creator's open-offer count moves with this index, in
        // and out, so the cap reads exactly what the index holds.
        s.openOfferCount[offer.creator] += 1;

        _markUserSeen(s, offer.creator);
    }

    /// @notice Removes an offer from the active-offer index when accepted.
    /// @dev Idempotent — a re-entry via a second acceptance path is a no-op.
    ///      The offer slot must still hold its asset addresses at call
    ///      time; every prod call site fires the hook before any
    ///      mutation that could blank `lendingAsset` / `collateralAsset`.
    function onOfferAccepted(uint256 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _removeFromActiveOfferList(s, offerId);
        _removeFromAssetPairOfferList(s, offerId);
    }

    /// @notice Removes an offer from the active-offer index when cancelled.
    function onOfferCancelled(uint256 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _removeFromActiveOfferList(s, offerId);
        _removeFromAssetPairOfferList(s, offerId);
    }

    // ───────────────────────── Internal helpers ───────────────────

    /// @dev #940 — the canonical "is this loan in the active set" predicate:
    ///      Active OR FallbackPending (a FallbackPending loan is still curable by
    ///      the borrower until the lender claims). `internal` so read views that
    ///      enumerate the active set (e.g. {MetricsDashboardFacet}) share this one
    ///      definition instead of re-deriving `status != Active` and silently
    ///      dropping FallbackPending.
    function _isActive(LibVaipakam.LoanStatus st) internal pure returns (bool) {
        return
            st == LibVaipakam.LoanStatus.Active ||
            st == LibVaipakam.LoanStatus.FallbackPending;
    }

    function _markUserSeen(LibVaipakam.Storage storage s, address u) private {
        if (u == address(0) || s.userSeen[u]) return;
        s.userSeen[u] = true;
        s.uniqueUserCount += 1;
    }

    /// @notice #594 — internal wrapper over {_markUserSeen} so other libraries
    ///         (e.g. {LibConsolidation}) can mark a freshly-anchored holder
    ///         `userSeen` / bump `uniqueUserCount` when a transferred position is
    ///         consolidated into their vault — otherwise a holder with no prior
    ///         offers/loans becomes loan-attributable while still excluded from
    ///         the unique-user count. Idempotent (no-op if already seen).
    function markUserSeen(LibVaipakam.Storage storage s, address u) internal {
        _markUserSeen(s, u);
    }

    /// @dev Swap-and-pop removal from `activeLoanIdsList`. Position map is
    ///      1-based; a stored 0 means "not present."
    function _removeFromActiveLoanList(
        LibVaipakam.Storage storage s,
        uint256 id
    ) private {
        uint256 pos = s.activeLoanIdsListPos[id]; // 1-based
        if (pos == 0) return; // not in list
        uint256 lastIdx = s.activeLoanIdsList.length - 1;
        uint256 idx = pos - 1;
        if (idx != lastIdx) {
            uint256 tail = s.activeLoanIdsList[lastIdx];
            s.activeLoanIdsList[idx] = tail;
            s.activeLoanIdsListPos[tail] = pos;
        }
        s.activeLoanIdsList.pop();
        delete s.activeLoanIdsListPos[id];
    }

    function _removeFromActiveOfferList(
        LibVaipakam.Storage storage s,
        uint256 id
    ) private {
        uint256 pos = s.activeOfferIdsListPos[id];
        if (pos == 0) return;
        uint256 lastIdx = s.activeOfferIdsList.length - 1;
        uint256 idx = pos - 1;
        if (idx != lastIdx) {
            uint256 tail = s.activeOfferIdsList[lastIdx];
            s.activeOfferIdsList[idx] = tail;
            s.activeOfferIdsListPos[tail] = pos;
        }
        s.activeOfferIdsList.pop();
        delete s.activeOfferIdsListPos[id];

        if (s.activeOffersCount > 0) s.activeOffersCount -= 1;
        // #3242 — the offer leaves its creator's open-offer count with the
        // index. Every caller fires this hook before the offer row is
        // deleted, so `creator` is still readable. The guard covers an offer
        // opened before a refresh introduced the count.
        address creator = s.offers[id].creator;
        if (s.openOfferCount[creator] > 0) s.openOfferCount[creator] -= 1;
    }

    /// @dev Swap-pop removal from `assetPairActiveOfferIds`. Reads the
    ///      offer's lending + collateral asset to find the right
    ///      sub-array; idempotent (no-op if pos == 0). Caller must
    ///      ensure the offer's asset addresses are still readable
    ///      from storage.
    function _removeFromAssetPairOfferList(
        LibVaipakam.Storage storage s,
        uint256 id
    ) private {
        LibVaipakam.Offer storage o = s.offers[id];
        address la = o.lendingAsset;
        address ca = o.collateralAsset;
        uint256 pos = s.assetPairActiveOfferIdsPos[la][ca][id];
        if (pos == 0) return;
        uint256[] storage list = s.assetPairActiveOfferIds[la][ca];
        uint256 lastIdx = list.length - 1;
        uint256 idx = pos - 1;
        if (idx != lastIdx) {
            uint256 tail = list[lastIdx];
            list[idx] = tail;
            s.assetPairActiveOfferIdsPos[la][ca][tail] = pos;
        }
        list.pop();
        delete s.assetPairActiveOfferIdsPos[la][ca][id];
    }

    /// @dev EC-003 Phase 2 — swap-pop removal from
    ///      `assetPairActiveLoanIds`. Mirrors
    ///      `_removeFromAssetPairOfferList` exactly. Takes the loan
    ///      struct (not the id) because the caller is
    ///      `onLoanStatusChanged`, which already has a storage pointer
    ///      to the loan AND needs to read `loan.principalAsset` /
    ///      `loan.collateralAsset` (which may not match the loan that
    ///      `s.loans[id]` resolves to in some edge re-entry shapes).
    ///      Idempotent — no-op if `pos == 0`.
    function _removeFromAssetPairLoanList(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan
    ) private {
        _removeFromPairLoanList(s, loan.id, loan.principalAsset, loan.collateralAsset);
    }

    function _removeFromPairLoanList(LibVaipakam.Storage storage s, uint256 id, address pa, address ca) private {
        uint256 pos = s.assetPairActiveLoanIdsPos[pa][ca][id];
        if (pos == 0) return;
        uint256[] storage list = s.assetPairActiveLoanIds[pa][ca];
        uint256 lastIdx = list.length - 1;
        uint256 idx = pos - 1;
        if (idx != lastIdx) {
            uint256 tail = list[lastIdx];
            list[idx] = tail;
            s.assetPairActiveLoanIdsPos[pa][ca][tail] = pos;
        }
        list.pop();
        delete s.assetPairActiveLoanIdsPos[pa][ca][id];
    }

    /// @notice #4191 — the loan's collateral asset changed from
    ///         `oldCollateral` to `loan.collateralAsset` (a collateral swap):
    ///         the pair-keyed records move with it, the active-loans-by-pair
    ///         index and the market ledger's Lent figures by pair. Called by
    ///         {LibLoanCollateral.replaceAsset} only.
    function onCollateralAssetChanged(LibVaipakam.Loan storage loan, address oldCollateral) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 id = loan.id;
        address pa = loan.principalAsset;
        if (s.assetPairActiveLoanIdsPos[pa][oldCollateral][id] != 0) {
            _removeFromPairLoanList(s, id, pa, oldCollateral);
            address ca = loan.collateralAsset;
            s.assetPairActiveLoanIds[pa][ca].push(id);
            s.assetPairActiveLoanIdsPos[pa][ca][id] = s.assetPairActiveLoanIds[pa][ca].length;
        }
        LibMarketLedger.movePair(s, loan, oldCollateral);
    }
}
