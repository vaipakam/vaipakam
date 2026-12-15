// src/libraries/LibMetricsTypes.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title LibMetricsTypes
 * @notice Lean FLAT projections of {LibVaipakam.Loan}/{Offer} for the
 *         paginated dashboard array-views, plus shared storage->DTO
 *         converters. Returning an array of the FULL struct inflates the
 *         viaIR ABI-coder's peak stack; a flat ~18-field projection keeps
 *         the array coder shallow. Lossy vs the full struct on purpose
 *         (rental/periodic/listing/snapshot fields omitted) — consumers
 *         needing those call the single-struct getLoanDetails/getOffer* views.
 * @dev    #1025 — also home to the canonical {OfferState} enum + its
 *         {deriveOfferState} derivation (hoisted out of MetricsFacet so both
 *         MetricsFacet and MetricsDashboardFacet's bulk `getOffersWithState`
 *         share ONE terminal-precedence definition — no drift), plus the
 *         {OfferView}/{LoanView} bulk-by-id DTOs those views return.
 */
library LibMetricsTypes {
    /// @notice #1025 (hoisted from MetricsFacet, #955) — the canonical
    ///         lifecycle state of an offer. `ConsumedBySale` is the
    ///         no-loan parallel-sale terminal (Scenario A) — a distinct
    ///         surface from `Cancelled` so the frontend can render
    ///         "Sold — no loan opened". Appended last so existing indexed
    ///         value bindings (0=Open,1=Accepted,2=Cancelled) are preserved.
    ///         Enum is `uint8` at the ABI boundary, so hoisting the type is
    ///         wire-compatible; only the exported `internalType` string moves
    ///         from `MetricsFacet.OfferState` to `LibMetricsTypes.OfferState`.
    // #1195 B2 (Pass-2, §1075) — `Expired` appended at the END so existing
    // ordinals (Open=0 … ConsumedBySale=3) are unchanged and the `uint8` wire
    // encoding stays compatible; a lapsed GTT offer now reads `Expired` instead
    // of masquerading as `Open`.
    enum OfferState { Open, Accepted, Cancelled, ConsumedBySale, Expired }
    struct OfferSummary {
        uint256 id;
        LibVaipakam.OfferType offerType;
        bool accepted;
        uint64 createdAt;
        uint64 expiresAt;
        address lendingAsset;
        LibVaipakam.AssetType assetType;
        uint256 amount;
        uint256 amountMax;
        uint256 interestRateBps;
        uint256 interestRateBpsMax;
        uint256 durationDays;
        uint256 tokenId;
        uint256 amountFilled;
        address collateralAsset;
        LibVaipakam.AssetType collateralAssetType;
        uint256 collateralAmount;
        uint256 collateralTokenId;
        uint256 collateralQuantity;
        /// @dev #4537 — Basket: the five collateral fields above are empty and
        ///      the assets are read from `BasketFacet.getOfferCollateral`.
        LibVaipakam.CollateralKind collateralKind;
    }

    struct LoanSummary {
        uint256 id;
        uint256 offerId;
        uint256 principal;
        address principalAsset;
        LibVaipakam.AssetType assetType;
        uint256 tokenId;
        uint256 interestRateBps;
        uint256 durationDays;
        uint64 startTime;
        LibVaipakam.LoanStatus status;
        address collateralAsset;
        uint256 collateralAmount;
        LibVaipakam.AssetType collateralAssetType;
        uint256 collateralTokenId;
        uint256 lenderTokenId;
        uint256 borrowerTokenId;
        bool allowsPartialRepay;
        uint16 liquidationLtvBpsAtInit;
        // #394 Lever A (Codex #647 round-6) — the loan's snapshotted admission
        // HF floor (1e18-scaled). Carried in the dashboard projection so the HF
        // gauge colours each open loan against the floor IT was admitted under
        // (not a stale 1.5) after a governance retune. uint64 holds ≫ 2e18.
        uint64 minHealthFactorAtInit;
        /// @dev #4537 — Basket: the four collateral fields above are empty and
        ///      the assets are read from `BasketFacet.getLoanCollateral`.
        LibVaipakam.CollateralKind collateralKind;
    }

    /// @dev #625 WI-2a / #3811 — one slot row of `LenderIntentViewFacet`'s feeds
    ///      (`getOwnerAssetSlots`, `getLenderIntentsByOwner`): the lender's
    ///      standing bounds plus the two figures a keeper needs to size a fill —
    ///      `livePrincipal` (exposure already out) and `couldFill` (what the slot
    ///      could lend now: the lesser of its unused exposure and its owner's
    ///      lending balance in the asset, zero below its smallest fill or once its
    ///      fill window has closed). The owner's other slots on the asset draw on
    ///      the same balance, and the first fill is served. `requiresKeeperAuth`
    ///      lets the keeper skip a slot it isn't delegated to fill.
    struct LenderIntentSummary {
        address owner;
        address lendingAsset;
        address collateralAsset;
        // #3626 — which of the owner's intents on the pair this row is; a fill
        // names it to `matchIntent`.
        uint8 slot;
        uint256 maxExposure;
        uint256 minRateBps;
        uint16 maxInitLtvBps;
        uint32 maxDurationDays;
        uint256 minFillAmount;
        bool requiresKeeperAuth;
        uint256 livePrincipal;
        uint256 couldFill;
        // #3618 — the intent's lend-until time (0 = none): a fill whose agreed
        // maturity falls after it is refused.
        uint64 lendUntil;
        // #3619 — the intent also fills pro-rata requests.
        bool acceptsProRata;
    }

    function toLenderIntentSummary(
        LibVaipakam.IntentKey memory key,
        LibVaipakam.LenderIntent storage i,
        uint256 livePrincipal,
        uint256 couldFill
    ) internal view returns (LenderIntentSummary memory s) {
        s = LenderIntentSummary({
            owner: key.owner,
            lendingAsset: key.lendingAsset,
            collateralAsset: key.collateralAsset,
            slot: key.slot,
            maxExposure: i.maxExposure,
            minRateBps: i.minRateBps,
            maxInitLtvBps: i.maxInitLtvBps,
            maxDurationDays: i.maxDurationDays,
            minFillAmount: i.minFillAmount,
            requiresKeeperAuth: i.requiresKeeperAuth,
            livePrincipal: livePrincipal,
            couldFill: couldFill,
            lendUntil: i.lendUntil,
            acceptsProRata: i.acceptsProRata
        });
    }

    /// @dev #3811 — one row of `LenderIntentViewFacet.getFundedBalances`, the
    ///      keeper feed: a lending balance whose owner has an active slot on the
    ///      asset and which is at least the smallest fill of those slots.
    ///      `getOwnerAssetSlots(owner, lendingAsset)` returns the slots.
    struct FundedBalance {
        address owner;
        address lendingAsset;
        uint256 balance;
        uint256 activeSlots;
    }

    /// @dev #755 — one row of `LenderIntentViewFacet.getLenderIntentsByOwner`: the
    ///      lender's own standing intent PLUS an `active` flag. Since #3811 the
    ///      per-owner registry lists active slots only (a slot holds no money,
    ///      so nothing is left to manage once it is switched off), so `active`
    ///      is true on every row the registry returns; it stays so a reader
    ///      never has to infer it.
    struct OwnerLenderIntentSummary {
        LenderIntentSummary intent;
        bool active;
    }

    function toOwnerLenderIntentSummary(
        LibVaipakam.IntentKey memory key,
        LibVaipakam.LenderIntent storage i,
        uint256 livePrincipal,
        uint256 couldFill
    ) internal view returns (OwnerLenderIntentSummary memory s) {
        s = OwnerLenderIntentSummary({
            intent: toLenderIntentSummary(key, i, livePrincipal, couldFill),
            active: i.active
        });
    }

    /// @dev #625 WI-2c — one row of `LenderIntentFacet.getRollableIntentLoans`: a
    ///      fully-repaid intent-originated loan a keeper can AUTO-ROLL via
    ///      `LenderIntentFacet.rollIntentLoan(loanId)`. `owner` /
    ///      `lendingAsset` / `collateralAsset` come from the per-loan
    ///      `intentOrigin` (NOT the live `loan.lender`, which a position sale
    ///      mutates — a sold position is reported but `rollIntentLoan` rejects
    ///      it, so the keeper still keys auth off `owner`). `amount` is the
    ///      ORIGINAL fill, the exposure the roll releases. What the roll
    ///      re-liens is the lender claim (principal + interest as repaid), which
    ///      differs from it: it adds interest, and after a partial repayment
    ///      (#3619) it carries only the remainder.
    struct RollableIntentLoan {
        uint256 loanId;
        address owner;
        address lendingAsset;
        address collateralAsset;
        // #3626 — the slot the loan was filled from; the roll returns to it.
        uint8 slot;
        uint256 amount;
        // #3629 — true for an OPEN loan with payments held for the position
        // (a `recommitHeldToIntent` candidate); false for a fully repaid loan
        // (a `rollIntentLoan` candidate).
        bool open;
        // #3629 — what is held for the lender position now.
        uint256 held;
    }

    function toRollableIntentLoan(
        uint256 loanId,
        LibVaipakam.IntentOrigin memory io,
        bool open,
        uint256 held
    ) internal pure returns (RollableIntentLoan memory r) {
        r = RollableIntentLoan({
            loanId: loanId,
            owner: io.owner,
            lendingAsset: io.lendingAsset,
            collateralAsset: io.collateralAsset,
            slot: io.slot,
            amount: io.amount,
            open: open,
            held: held
        });
    }

    /// @notice #4537 — an offer's collateral for a batched row: its one
    ///         collateral, or empty with kind Basket for a basket offer. A
    ///         batched read never refuses a whole page for one basket row; the
    ///         row states its kind and its assets are read from BasketFacet.
    function collateralOf(LibVaipakam.Offer storage o)
        internal view returns (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k)
    {
        if (LibLoanCollateral.isBasket(o)) return (c, LibVaipakam.CollateralKind.Basket);
        c = LibLoanCollateral.single(o);
    }

    /// @notice As {collateralOf}, for a loan.
    function collateralOf(LibVaipakam.Loan storage l)
        internal view returns (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k)
    {
        if (LibLoanCollateral.isBasket(l)) return (c, LibVaipakam.CollateralKind.Basket);
        c = LibLoanCollateral.single(l);
    }

    function toOfferSummary(LibVaipakam.Offer storage o)
        internal view returns (OfferSummary memory s)
    {
        (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = collateralOf(o);
        s = OfferSummary({
            id: o.id, offerType: o.offerType, accepted: o.accepted,
            createdAt: o.createdAt, expiresAt: o.expiresAt,
            lendingAsset: o.lendingAsset, assetType: o.assetType,
            amount: o.amount, amountMax: o.amountMax,
            interestRateBps: o.interestRateBps, interestRateBpsMax: o.interestRateBpsMax,
            durationDays: o.durationDays, tokenId: o.tokenId, amountFilled: o.amountFilled,
            collateralAsset: c.asset, collateralAssetType: c.assetType,
            collateralAmount: c.amount, collateralTokenId: c.tokenId,
            collateralQuantity: c.quantity,
            collateralKind: k
        });
    }

    function toLoanSummary(LibVaipakam.Loan storage l)
        internal view returns (LoanSummary memory s)
    {
        (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = collateralOf(l);
        s = LoanSummary({
            id: l.id, offerId: l.offerId, principal: l.principal,
            principalAsset: l.principalAsset, assetType: l.assetType, tokenId: l.tokenId,
            interestRateBps: l.interestRateBps, durationDays: l.durationDays,
            startTime: l.startTime, status: l.status,
            collateralAsset: c.asset, collateralAmount: c.amount,
            collateralAssetType: c.assetType, collateralTokenId: c.tokenId,
            lenderTokenId: l.lenderTokenId, borrowerTokenId: l.borrowerTokenId,
            allowsPartialRepay: l.allowsPartialRepay,
            liquidationLtvBpsAtInit: l.liquidationLtvBpsAtInit,
            minHealthFactorAtInit: l.minHealthFactorAtInit,
            collateralKind: k
        });
    }

    // ─── #1025 bulk wallet-dashboard views: state derivation + DTOs ──────────

    /// @notice #1025 (hoisted from MetricsFacet `_offerStateOf`, #955) — the
    ///         canonical {OfferState} of `offerId` from storage, with terminal
    ///         precedence Accepted > Cancelled > ConsumedBySale > Open. SINGLE
    ///         source of truth: both `MetricsFacet.getOfferState` /
    ///         `get*OffersByStatePaginated` and the bulk
    ///         `MetricsDashboardFacet.getOffersWithState` call this, so the two
    ///         facets can never disagree on an offer's lifecycle.
    /// @dev    Matches the terminal flags set by `OfferFacet.acceptOffer`
    ///         (accepted) and `cancelOffer` (offerCancelled + storage-delete).
    ///         A never-existed / cancel-deleted id (`o.id == 0`) returns
    ///         `Cancelled` — legacy-compat; callers that must distinguish
    ///         "never existed" pre-filter via getGlobalCounts/getAllOffersPaginated.
    ///         The keep-listing-live design lets an offer be BOTH accepted AND
    ///         sold, so `accepted` is checked first (the loan exists — "Accepted"
    ///         is the right surface state even if a parallel sale later settles).
    function deriveOfferState(LibVaipakam.Storage storage s, uint256 offerId)
        internal
        view
        returns (OfferState)
    {
        LibVaipakam.Offer storage o = s.offers[offerId];
        if (o.id != 0 && o.accepted) return OfferState.Accepted;
        if (s.offerCancelled[offerId]) return OfferState.Cancelled;
        if (o.id == 0) return OfferState.Cancelled; // never-existed OR cancel-deleted
        if (s.offerConsumedBySale[offerId]) return OfferState.ConsumedBySale;
        // #1195 B2 (Pass-2, §1075) — a lapsed GTT offer is distinguished as
        // `Expired` (fills already refuse it via `expiresAt`); sits just above
        // `Open` so the terminal states (Accepted/Cancelled/ConsumedBySale) keep
        // precedence. `deriveOfferState` is already `view`; this only widens the
        // returned domain (a previously-`Open` id can now read `Expired` once
        // `block.timestamp >= expiresAt`), with no state write.
        if (LibVaipakam.isOfferExpired(o)) return OfferState.Expired;
        return OfferState.Open;
    }

    /// @notice #1025 — one element of `getOffersWithState`. A FLAT projection of
    ///         the exact offer render-set the wallet dashboard draws (the 19
    ///         {OfferSummary} fields + the 10 it omits that the row needs) PLUS
    ///         the derived {OfferState}, so one bulk call replaces the per-id
    ///         `getOffer` + `getOfferState` pair. Flat (not a nested
    ///         {OfferSummary}) on purpose — sub-structing an ABI-boundary type
    ///         DEEPENS the array coder's peak stack, the opposite of what the
    ///         lean-DTO rule wants (#603 lever).
    struct OfferView {
        // --- the 19 OfferSummary render fields ---
        uint256 id;
        LibVaipakam.OfferType offerType;
        bool accepted;
        uint64 createdAt;
        uint64 expiresAt;
        address lendingAsset;
        LibVaipakam.AssetType assetType;
        uint256 amount;
        uint256 amountMax;
        uint256 interestRateBps;
        uint256 interestRateBpsMax;
        uint256 durationDays;
        uint256 tokenId;
        uint256 amountFilled;
        address collateralAsset;
        LibVaipakam.AssetType collateralAssetType;
        uint256 collateralAmount;
        uint256 collateralTokenId;
        uint256 collateralQuantity;
        // --- the 10 fields OfferSummary omits but the dashboard row renders ---
        address creator;
        LibVaipakam.LiquidityStatus principalLiquidity;
        LibVaipakam.LiquidityStatus collateralLiquidity;
        uint256 quantity;
        uint256 positionTokenId;
        address prepayAsset;
        bool useFullTermInterest;
        bool creatorRiskAndTermsConsent;
        bool allowsPartialRepay;
        LibVaipakam.FillMode fillMode;
        // --- the reason this view exists ---
        OfferState state;
        /// @dev #4537 — Basket: the five collateral fields above are empty and
        ///      the assets are read from `BasketFacet.getOfferCollateral`.
        LibVaipakam.CollateralKind collateralKind;
    }

    /// @notice #1025 — one element of `getLoansBatch`. The lean {LoanSummary}
    ///         (which already carries `status`, both position tokenIds for role
    ///         derivation, and every rendered numeric/asset field) PLUS the two
    ///         counterparty display addresses it omits. Mirrors the proven
    ///         `MetricsDashboardFacet.LoanWithRisk` wrapper shape (LoanSummary
    ///         nested + scalar tail) — one-level nesting that ships today.
    struct LoanView {
        LoanSummary loan;
        address lender;
        address borrower;
    }

    /// @notice #1025 — project a storage `Offer` (+ its already-derived state)
    ///         into the flat {OfferView}. `state` is passed in (not re-derived)
    ///         so the caller loads the row once and derives once.
    function toOfferView(LibVaipakam.Offer storage o, OfferState st)
        internal view returns (OfferView memory v)
    {
        (LibLoanCollateral.Single memory c, LibVaipakam.CollateralKind k) = collateralOf(o);
        v = OfferView({
            id: o.id, offerType: o.offerType, accepted: o.accepted,
            createdAt: o.createdAt, expiresAt: o.expiresAt,
            lendingAsset: o.lendingAsset, assetType: o.assetType,
            amount: o.amount, amountMax: o.amountMax,
            interestRateBps: o.interestRateBps, interestRateBpsMax: o.interestRateBpsMax,
            durationDays: o.durationDays, tokenId: o.tokenId, amountFilled: o.amountFilled,
            collateralAsset: c.asset, collateralAssetType: c.assetType,
            collateralAmount: c.amount, collateralTokenId: c.tokenId,
            collateralQuantity: c.quantity,
            creator: o.creator,
            principalLiquidity: o.principalLiquidity,
            collateralLiquidity: o.collateralLiquidity,
            quantity: o.quantity,
            positionTokenId: o.positionTokenId,
            prepayAsset: o.prepayAsset,
            useFullTermInterest: o.useFullTermInterest,
            creatorRiskAndTermsConsent: o.creatorRiskAndTermsConsent,
            allowsPartialRepay: o.allowsPartialRepay,
            fillMode: o.fillMode,
            state: st,
            collateralKind: k
        });
    }

    /// @notice #1025 — project a storage `Loan` into the {LoanView} (lean
    ///         summary + the two counterparty addresses).
    function toLoanView(LibVaipakam.Loan storage l)
        internal view returns (LoanView memory v)
    {
        v = LoanView({
            loan: toLoanSummary(l),
            lender: l.lender,
            borrower: l.borrower
        });
    }
}
