// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibTiming} from "./LibTiming.sol";
import {LibAutoRefinanceCheck} from "./LibAutoRefinanceCheck.sol";
import {LibOfferRefund} from "./LibOfferRefund.sol";
import {RiskPreviewFacet} from "../facets/RiskPreviewFacet.sol";
import {RateLinkFacet} from "../facets/RateLinkFacet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibDueBy} from "./LibDueBy.sol";

/**
 * @title LibOfferMatch
 * @notice Shared matching core for Range Orders Phase 1 (see
 *         docs/RangeOffersDesign.md §4 + §5 + §10). PR3 ships the
 *         **preview surface** + the **1% LIF matcher-fee split helpers**
 *         consumed by `OfferFacet._acceptOffer` + the future
 *         `OfferFacet.matchOffers` entry point. The full `executeMatch`
 *         core (which fully refactors `_acceptOffer` into a wrapper) is
 *         a planned follow-up — its scope is large enough that splitting
 *         the work along this seam keeps each PR reviewable.
 *
 *         Today's surface:
 *           - `previewMatch(L, B)` view: validates the match-validity
 *             matrix from §4.1 + computes the match terms from §4.2 (largest acceptable amount, #3326; midpoint rate) +
 *             returns a structured `MatchResult` so bots can filter
 *             candidate pairs without submitting reverting txs.
 *           - `splitLifToMatcher` helper: splits a fee amount 99/1 and
 *             routes the matcher's slice from the lender's vault to
 *             the matcher address. Treasury receives the 99% slice via
 *             the caller's existing path. Used by `_acceptOffer` on the
 *             lender-asset path.
 *           - `matcherShareOf(totalFee)` pure helper: 1% slice math.
 *
 *         No storage; all state reads pass through `LibVaipakam.storageSlot()`.
 */
library LibOfferMatch {
    /// Match-validity error codes returned via `MatchResult.errorCode`.
    /// Kept as enum so the preview API has structured failure semantics
    /// without bloating the revert ABI on the executeMatch path (which
    /// uses typed reverts directly).
    enum MatchError {
        Ok,
        AssetMismatch,            // lending / collateral asset differ
        AssetTypeMismatch,        // assetType / collateralAssetType differ
        DurationMismatch,         // #3615 — terms differ (full-term), or the borrower term exceeds the lender's (pro-rata)
        AmountNoOverlap,          // [maxMin, minMax] empty
        RateNoOverlap,
        CollateralBelowRequired,  // what the borrower's offer states for this amount (its share of one figure, or the line of its range) does not cover the lender's pro-rated requirement, or is more than its earlier parts left
        OfferAccepted,            // either offer already terminal
        WrongOfferType,           // L isn't Lender or B isn't Borrower
        HFTooLow,                 // (depthTieredLtvEnabled off) synthetic HF at matched amount + collateral < 1.5e18
        LtvAboveTier,             // (depthTieredLtvEnabled on) synthetic init-LTV at matched amount + collateral > the effective tier cap (or collateral is Tier 0 / no-borrow)
        SelfTrade,                // #194 — both offers carry the same `creator`. The actual revert lives in `_acceptOffer` (`SelfTradeForbidden(party)`); this variant lets bots short-circuit at preview time.
        OfferExpired,             // #195 — either offer's GTT deadline (`expiresAt != 0 && block.timestamp >= expiresAt`) has lapsed. The actual revert lives in `_acceptOffer` (`OfferExpired(offerId, expiresAt)`); this variant lets matching bots short-circuit at preview time. Either side can carry the lapse — both lender and borrower offers are GTT-eligible.
        AonRequiresFullFill,      // #125 — either offer carries `fillMode = Aon` but the would-be matchAmount isn't its full single-shot fill (`offer.amount`), or the offer already has a non-zero `amountFilled`. AON offers admit exactly one fill, sized to the AON-side's `amount`; any divergence aborts. Create-time invariant `amount == amountMax` keeps the "AON-required fill size" unambiguous.
        RefinanceTagged,          // #576/#595 — a refinance-tagged offer that is NOT an admissible AON carry-over match: a lender-tagged offer, or a borrower carry-over offer whose target fails the exhaustive admission mirror (`LibAutoRefinanceCheck.matchAdmissible` — stale target, transferred NFT, gated caps/kill-switch, live intent, diverged retag key, etc.). `matchOffers` reverts `RefinanceTaggedOfferNotMatchable`. Lets bots skip the pair at preview time.
        RefinanceCarryOverCollateralShortfall, // #595 — an admitted carry-over match where the lender's pro-rated collateral requirement exceeds the carried (pinned) amount; carry-over pledges no fresh collateral to top it up.
        SaleVehicleTagged,        // #951 (Codex #959) — the borrower offer is a lender-sale vehicle (linked via `saleOfferToLoanId`). It is fillable ONLY through `acceptOffer` (which auto-completes the linked sale); `matchOffers` reverts `SaleVehicleNotMatchable`. Lets bots skip the pair at preview time.
        OffsetVehicleTagged, // #1001 (S3, Codex #1070 r4) — the LENDER offer is a linked Preclose Option-3 offset vehicle (`offsetOfferToLoanId`). It settles ONLY through `acceptOffer` → `completeOffsetInternal`; `matchOffers` reverts `OffsetVehicleNotMatchable`. Appended LAST to keep every prior ordinal ABI-stable. Lets bots skip the pair at preview time.
        // #1219 review — the filler's capacity cannot cover this fill. Checked LAST,
        // exactly where `matchOffers` / `matchSignedOffer` now take the charge.
        CapacityExhausted,
        // #2812 — `matchOffers`'s own entry guards, which run BEFORE the match
        // core. Reported only by `OfferMatchFacet.previewMatch` (the guards are
        // the facet's, so this library's `previewMatch` never returns them), in
        // the order `matchOffers` checks them, so `Ok` keeps meaning the match
        // would succeed at this block. Appended last to keep every prior
        // ordinal ABI-stable.
        Paused,                   // diamond globally paused (whenNotPaused)
        Sanctioned,               // the opening screen refuses `matcher`: flagged → SanctionedAddress(matcher), unreadable → SanctionsOracleUnavailable
        MatcherDisabled,          // partialFillEnabled OFF → FunctionDisabled(3)
        // #2727 — the two offers differ on a lifecycle term the loan carries
        // (full-term vs pro-rata interest, partial repay, prepay listing, the
        // periodic-interest cadence). A match binds BOTH parties to the
        // loan's terms, so it admits
        // only a pair that offered the same ones. `matchOffers` reverts
        // `LifecycleTermsMismatch`. Appended last to keep every prior ordinal
        // ABI-stable.
        LifecycleTermsMismatch,
        // #3025 — loan creation would refuse the cadence on the matched loan
        // (the borrower offer's terms at the matched amount): the switch, the
        // threshold or a leg's liquidity has moved since the offers were
        // posted. Reported only by `OfferMatchFacet.previewMatch`, after the
        // capacity check, because loan creation runs after the match core and
        // the charge. The exact refusal is
        // `CadenceAdmissionFacet.requireOriginationCadenceAdmitted`'s revert for
        // the borrower offer and `matchAmount`. Appended last to keep every
        // prior ordinal ABI-stable.
        CadenceNotAdmitted,
        // #3358 — a price-move guard on either offer would refuse the fill
        // (loan creation checks both makers' guards). Reported only by
        // `OfferMatchFacet.previewMatch`, after the cadence check, in loan
        // creation's order. The exact refusal is
        // `OfferPriceGuardFacet.requireOfferPriceGuardsClear`'s revert for the
        // two offers. Appended last to keep every prior ordinal ABI-stable.
        PriceGuardRefused,
        // #3443 — either offer's terms were set (created or last edited) less
        // than the minimum age ago (`LibTiming.minTermsAgeSec`). `matchOffers`
        // reverts `LibTiming.OfferTermsTooFresh(offerId, readyAt)`. Transient:
        // the pair becomes matchable on its own a few seconds later. Appended
        // last to keep every prior ordinal ABI-stable.
        TermsTooFresh,
        // #3328 — the lender offer is a collection offer, which fills only
        // through `CollectionOfferFacet`. `matchOffers` reverts
        // `CollectionParentNotFillable(lenderOfferId)`. Appended last.
        CollectionParent,
        // #3734 — a party of the loan has not accepted the Terms in force
        // (`LibTerms.TermsNotAccepted`); `LegalFacet.openingBlocker` names it.
        // Reported by the match and intent previews. Appended.
        TermsNotAccepted,
        // #3635 A — a maker's rate limit is linked to the rate reference and
        // the link cannot be used now: the reference is not available for the
        // window this loan's term reads (`ReferenceUnavailable`), or the term
        // is over 30 days and the reference is unusual or not known
        // (`ReferenceUnusual`). `matchOffers` reverts
        // `RateLinkUnavailable(refusal)`. Transient. Appended.
        ReferenceUnavailable,
        ReferenceUnusual,
        // #3864 — the network is closing (`LibTerms.NetworkClosing`): no new
        // loan opens here, whatever the makers' Terms. Reported by the match
        // and intent previews before `TermsNotAccepted`; `matchOffers`
        // reverts `NetworkClosing(since)`. Appended.
        NetworkClosing,
        // #3744 — the holder of either offer's position token, who owns the
        // loan side that offer creates, is flagged by the sanctions oracle.
        // The match reverts `SanctionedAddress(holder)`. Reported by
        // the match and intent previews. Appended.
        OfferHolderFlagged,
        // #3844 — the borrower offer was posted to take over a loan's
        // obligation; only that loan's handover consumes it, so `matchOffers`
        // reverts `TakeoverOfferNotFillable`. Appended.
        TakeoverOffer,
        // #4164 — the loan's collateral would take its asset's pledged value
        // past the exposure limit (PRC-540); loan creation reverts
        // `ExposureLimitReached`. Reported by the match and intent previews.
        // Appended.
        ExposureLimitReached,
        // #4399 (PRC-636) — the collateral asset's pledged total is short, so
        // new exposure in it is stopped until the record is corrected; loan
        // creation reverts `PledgeRecordShort`. Appended.
        PledgeRecordShort,
        // #4475 — the collateral's opening stamp is outside the bound the
        // borrower offer carries; loan creation reverts
        // `OpeningStampBelowBound`. Reported by the match and intent
        // previews. Appended.
        OpeningStampOutsideBound,
        // The offers are for an NFT rental: a match opens loans of ERC-20
        // tokens only, and a rental offer is accepted directly.
        // `matchOffers` reverts `RentalNotMatchable`. Appended.
        RentalNotMatchable,
        // PRC-663 — the loan's principal would take what open priced loans
        // owe in the lent asset past its limit; loan creation reverts
        // `LendingLimitReached`. Appended.
        LendingLimitReached,
        // An asset of the loan is paused; loan creation reverts
        // `AssetPaused`. Appended.
        LoanAssetPaused,
        // An asset is no longer what a maker agreed to, liquid or not, or its
        // price cannot be trusted now; loan creation reverts
        // `AssetLiquidityNotAsAgreed` or the price's own error. Appended.
        AssetsNotAsAgreed,
        // VLT-034 — a borrower offer's token is held by a wallet with no vault
        // to receive the principal; the match refuses
        // `PayeeHasNoVault(holder)`. Appended.
        PayeeHasNoVault
    }

    /// @notice Structured return from `previewMatch`. Bots check
    ///         `errorCode == MatchError.Ok` before submitting `matchOffers`.
    /// @dev    `matchAmount` / `matchRateBps` / `reqCollateral` are
    ///         meaningful only when `errorCode == Ok`. On error they
    ///         carry whatever partial computation completed — bots
    ///         should ignore them.
    struct MatchResult {
        MatchError errorCode;
        uint256 matchAmount;
        uint256 matchRateBps;
        uint256 reqCollateral;
        uint256 lenderRemainingPostMatch;
        // #3635 A — a maker's market link set the bound the rate overlap
        // used (a linked floor above the typed floor, or a linked ceiling
        // below the typed ceiling). The loan records it as `rateFromLink`.
        bool rateFromLink;
    }

    /// @notice Why `previewIntent` says a standing-intent fill would be
    ///         refused, outside the shared match core (whose verdict is
    ///         `matchError`) and the risk-access levels (`riskBlock`). The
    ///         preview runs the fill's own checks in the fill's own order and
    ///         reports the first that refuses, so the code names the error the
    ///         fill would raise. `Ok` means none of these refused.
    enum IntentError {
        Ok,
        Paused,                  // diamond globally paused (whenNotPaused)
        Sanctioned,              // the opening screen refuses the solver or the lender: flagged, or it cannot be read
        MatcherDisabled,         // partialFillEnabled OFF  → FunctionDisabled(3)
        IntentDisabled,          // lenderIntentEnabled OFF → FunctionDisabled(4)
        AggregatorPaused,        // aggregator-adapter intent frozen (#633)
        Inactive,                // LenderIntentInactive
        RetiredVpfiLending,      // never returned since #2860 (VPFI may be an intent's lending asset); kept so later ordinals stay stable
        KeeperUnauthorized,      // requiresKeeperAuth + this solver not delegated
        BelowMinFill,            // LenderIntentFillBelowMin
        ExposureExceeded,        // LenderIntentExposureExceeded
        DurationTooLong,         // LenderIntentDurationTooLong
        FullTermRequired,        // LenderIntentFullTermRequired
        PartialRepayNotAllowed,  // LenderIntentPartialRepayNotAllowed
        CollateralUnresolvable,  // LenderIntentCollateralUnresolvable
        CapitalInsufficient,     // owner's lending balance < fillAmount (LendingBalanceInsufficient, #3811); checked after the match core, where the fill draws the balance
        // Retired: the four codes a mirrored copy of the offer creation rule
        // reported. The preview runs the fill's own build step and reports
        // `LenderSideRefused` with its error. Kept so later members keep
        // their numbers.
        RetiredSliceDuration,
        RetiredSlicePausedAsset,
        RetiredSliceCollateralFloor,
        RetiredSliceMultiYear,
        AcceptGateBlocked,       // the request can no longer be accepted (`refusal` carries the error), or a screen or KYC refuses its owner
        // Retired: a lender-sale vehicle is refused by the fill's own check of
        // the stored request, reported as `RequestNotMatchable`. Kept so later
        // members keep their numbers.
        RetiredSaleVehicle,
        // #1219 review — the solver's capacity cannot cover this fill (the route's
        // actor, as the fill resolves it). Checked LAST, where `matchIntent` now
        // takes the charge. APPENDED — prior ordinals stay stable.
        CapacityExhausted,
        // Retired: see `LenderSideRefused`. Kept so later members keep their
        // numbers.
        RetiredSliceMinValue,
        // #3443 — the intent's terms were set less than the minimum age ago
        // (`IntentTermsTooFresh`); it can be filled within seconds. Checked
        // right after `Inactive`, where `matchIntent` checks it. APPENDED.
        TermsTooFresh,
        // #3618 — the loan's agreed maturity (now + the request's term) falls
        // after the intent's lend-until time (`LenderIntentPastLendUntil`).
        // Checked right after `DurationTooLong`, where `matchIntent` checks it.
        // APPENDED.
        PastLendUntil,
        // The intent slot's calm-price check refuses the fill
        // (`OfferPriceGuardFacet.requireIntentPairCalm`): a checkpoint for one
        // of the last two hours is missing, the pair moved past the calm
        // bound, or a price cannot be read. Checked right after
        // `PastLendUntil` and the lifecycle rule, where `matchIntent` checks
        // it. APPENDED.
        PairNoCheckpoint,
        PairNotCalm,
        PairUnpriced,
        // Retired (#4137): the daily limit of the platform's own lending
        // vault, retired with it. No fill reports it; kept so later members
        // keep their numbers.
        RetiredDailyLimit,
        // Retired: see `RequestNotMatchable`. Kept so later members keep their
        // numbers.
        RetiredTakeoverOffer,
        // #4734 — the counterparty request names a due-by date with less than
        // one whole day left; `matchIntent` reverts `LibDueBy.DueByTooClose`.
        // Checked before the slot's terms, which read the request's term.
        // APPENDED.
        DueByTooClose,
        // The five below carry the refusing step's own error in `refusal`.
        // APPENDED, in the order they were added, not the order they are
        // checked.
        LenderCannotOpen,        // the slot owner's account is locked, retired or recovered; checked right after `TermsTooFresh`
        RequestNotStored,        // the request id is zero; checked right after `KeeperUnauthorized`
        LenderSideRefused,       // building the slot's lender side was refused (term cap, paused asset, risk access, bounds, cadence, value floor and the rest of the creation rule); checked right after `CollateralUnresolvable`
        RequestNotMatchable,     // the stored request is not a match candidate (a lender-sale vehicle, a takeover offer, a refinance request that fails admission); checked right after `LenderSideRefused`
        BorrowerCannotOpen       // the request's owner's account is locked, retired or recovered; checked after `AcceptGateBlocked`
    }

    /// @notice Structured outcome of `IntentPreviewFacet.previewIntent`. `ok` is
    ///         true iff EVERY layer cleared: `intentError == Ok` AND
    ///         `matchError == Ok` AND `riskBlock == 0`. The numeric figures
    ///         mirror what the on-chain fill would lock, so a solver can size a
    ///         fill from a single call.
    /// @dev    `matchError` is `Ok` and the figures are zero when an
    ///         check before the match core refused (the core was never
    ///         reached). Filled by `IntentPreviewFacet`.
    struct IntentPreviewResult {
        bool ok;
        IntentError intentError;  // the check outside the match core that refused
        MatchError matchError;    // shared match-core verdict (Ok if not reached)
        uint8 riskBlock;          // #671 risk-access gate code for the two sides against the request's pair; 0 = clear
        uint256 matchAmount;      // principal the fill would draw (== fillAmount on Ok)
        uint256 matchRateBps;     // midpoint rate the resulting loan would carry
        uint256 reqCollateral;    // collateral the borrower must post
        uint256 lendingBalance;   // #3811 — the owner's lending balance in the asset, which every slot of the owner on it draws
        /// @dev #2559 (Codex #2563 r4) — WHICH clear case an Ok preview is: false =
        ///      the solver's service capacity covers the fill (or the limiter is
        ///      dark) and it will be charged; true = capacity would refuse it and the
        ///      intent owner's priority credit carries it instead, so the fill will
        ///      spend one credit and charge the solver nothing. Always false when
        ///      `ok` is false. Appended last so readers by name are unaffected.
        bool spendsPriorityCredit;
        /// @dev The refusing step's own error, byte for byte, where the refusal
        ///      comes from a step the preview runs itself: what the fill would
        ///      revert with. Empty otherwise. Appended last.
        bytes refusal;
    }

    /// @notice Asset-continuity check between an existing loan and a
    ///         replacement offer (Preclose's `transferObligationViaOffer`
    ///         + `RefinanceFacet`'s payoff). Returns `true` iff the
    ///         offer carries the same lendingAsset, collateralAsset,
    ///         collateralAssetType, and prepayAsset as the loan.
    /// @dev    Returns bool (rather than reverting) so each caller can
    ///         wrap in its own facet-specific revert (`InvalidOfferTerms`
    ///         in Preclose, `InvalidRefinanceOffer` in Refinance) — the
    ///         test suites depend on those typed errors. Single source
    ///         of truth for the per-asset invariants; flow-specific
    ///         amount / duration / collateral-amount checks stay
    ///         inlined per caller (their semantics differ — Preclose
    ///         requires exact principal match, Refinance allows overage).
    function assertAssetContinuity(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer
    ) internal view returns (bool) {
        if (offer.lendingAsset != loan.principalAsset) return false;
        if (LibLoanCollateral.asset(offer) != LibLoanCollateral.asset(loan)) return false;
        if (LibLoanCollateral.assetType(offer) != LibLoanCollateral.assetType(loan)) return false;
        if (offer.prepayAsset != loan.prepayAsset) return false;
        return true;
    }

    /// @notice #4226 — the matcher's slice (default 20%) of `fee`, the
    ///         initiation fee the borrower is charged.
    /// @dev    The single source of the matcher's rate, so its meaning never
    ///         drifts between call sites. The rate is a setting
    ///         (`FeeLevelsFacet.setLifMatcherFeeBps`), bounded with the other
    ///         slices so the remainder is never under half of the fee charged.
    function matcherShareOf(uint256 fee) internal view returns (uint256) {
        return (fee * LibVaipakam.cfgLifMatcherFeeBps()) / LibVaipakam.BASIS_POINTS;
    }

    /// @notice The collateral a borrower offer can still post to a match: its
    ///         ceiling (its posted amount when it states one figure) less what
    ///         its earlier parts locked. The one figure the sizing, the share
    ///         and the collateral check in {_previewMatchCore} read.
    function _borrowerCollateralAvailable(LibVaipakam.Offer memory B) private view returns (uint256) {
        uint256 ceiling = _borrowerCollateralCeiling(B);
        return ceiling > B.collateralAmountFilled ? ceiling - B.collateralAmountFilled : 0;
    }

    /// @dev The most collateral a borrower offer puts up over all its parts.
    function _borrowerCollateralCeiling(LibVaipakam.Offer memory B) private view returns (uint256) {
        return B.collateralAmountMax == 0 ? LibLoanCollateral.amountMem(B) : B.collateralAmountMax;
    }

    /// @notice The collateral the borrower offer itself states for a part of
    ///         `matchAmount`, before the lender's requirement is asked.
    ///
    ///         One figure stated: it is the collateral for the whole amount,
    ///         so a part locks its share of what is left, rounded up, and the
    ///         part that ends the offer locks everything left. The share is
    ///         also the most the part may lock: the collateral belongs to the
    ///         parts still to come as much as to this one.
    ///
    ///         A range stated: `collateralAmount` goes with `amount` and
    ///         `collateralAmountMax` with `amountMax`, and an amount between
    ///         them is held to the straight line between the two, rounded up.
    ///         The result is the least the part locks; the borrower agreed to
    ///         anything up to the ceiling.
    /// @param remaining The borrower offer's amount not yet matched.
    /// @param left      {_borrowerCollateralAvailable}.
    /// @param ranged    Whether the offer states a range of collateral.
    function _statedCollateral(
        LibVaipakam.Storage storage s,
        LibVaipakam.Offer memory B,
        uint256 matchAmount,
        uint256 remaining,
        uint256 left,
        bool ranged
    ) private view returns (uint256) {
        if (ranged) {
            uint256 low = LibLoanCollateral.amountMem(B);
            if (matchAmount <= B.amount) return low;
            return low
                + Math.mulDiv(
                    _borrowerCollateralCeiling(B) - low, matchAmount - B.amount, B.amountMax - B.amount, Math.Rounding.Ceil
                );
        }
        // The part ends the offer exactly when `_applyBorrowerFill` closes it:
        // a side built in the call, a single-fill offer, or less than the
        // offer's own least part left over.
        if (B.id == 0 || !s.protocolCfg.partialFillEnabled || remaining - matchAmount < B.amount) return left;
        return Math.mulDiv(left, matchAmount, remaining, Math.Rounding.Ceil);
    }

    /// @notice The largest amount whose collateral on a ranged offer's own
    ///         line ({_statedCollateral}) is still covered by `left`.
    ///         Unbounded for an offer that states one figure: a share is
    ///         always covered by what it is a share of.
    function _largestAmountOnLine(LibVaipakam.Offer memory B, uint256 left) private view returns (uint256) {
        uint256 low = LibLoanCollateral.amountMem(B);
        uint256 ceiling = _borrowerCollateralCeiling(B);
        if (ceiling <= low || left >= ceiling || B.amountMax <= B.amount) return type(uint256).max;
        if (left <= low) return B.amount;
        return B.amount + Math.mulDiv(left - low, B.amountMax - B.amount, ceiling - low);
    }

    /// @notice #3326 — the largest amount whose pro-rated lender collateral
    ///         requirement (`L.collateralAmount * amount / L.amountMax`,
    ///         rounded down) is at most `available`. Unbounded when the lender
    ///         asks for no collateral, its requirement does not scale with
    ///         the amount, or `available` already covers the requirement at
    ///         `L.amountMax` (every candidate amount is at most `L.amountMax`).
    ///         That last case also keeps the arithmetic below in range: with
    ///         `available < c`, the result is at most `L.amountMax`.
    function _largestAmountCovered(LibVaipakam.Offer memory L, uint256 available) private view returns (uint256) {
        uint256 required = LibLoanCollateral.amountMem(L);
        if (L.amountMax == 0 || required == 0 || available >= required) {
            return type(uint256).max;
        }
        // floor(c * a / m) <= available  <=>  c * a < (available + 1) * m.
        return Math.mulDiv(available + 1, L.amountMax, required, Math.Rounding.Ceil) - 1;
    }

    // Note: `_effBorrowerAmountMax` was deleted in #183 (Canonical
    // Limit-Order Phase 2). Under the new invariant `amountMax > 0`
    // enforced at create time, storage never holds the legacy GTC
    // sentinel `0`, so the derivation that resolved that case is dead
    // code. Callers read `B.amountMax` directly. See
    // `docs/DesignsAndPlans/CanonicalLimitOrderPhase2Design.md` §5 for
    // the full rationale; the frontend now derives the borrower's max
    // client-side at offer-create time (oracle × tier-LTV) and ships
    // the explicit non-zero value to `OfferCreateFacet`.

    /// @notice Validate a candidate match between two offers and
    ///         compute the concrete (amount, rateBps, reqCollateral)
    ///         the resulting loan would carry. Pure of side effects;
    ///         no state writes. The synthetic init-gate check mirrors
    ///         `LibNewLoanRisk.requireAdmissible` — `HF >= 1.5e18` while
    ///         `depthTieredLtvEnabled` is off (`MatchError.HFTooLow` on
    ///         fail), the per-tier LTV cap when it's on (`MatchError.LtvAboveTier`)
    ///         — so a bot can filter pairs the binding gate would revert
    ///         without paying for the reverting tx.
    /// @dev    Post-#102, both sides support partial-fill symmetrically.
    ///         Lender remaining = `L.amountMax - L.amountFilled`. Borrower
    ///         remaining = `effBorrowerAmountMax - B.amountFilled` where
    ///         `effBorrowerAmountMax` applies the ADR-0010 §3 fallback:
    ///         when `B.amountMax == 0` (GTC default), derive the ceiling
    ///         from `maxLendingForLtvCap(collateralAmountMax, init-LTV cap)`
    ///         using the SAME effective init-LTV cap that
    ///         `LibNewLoanRisk.requireAdmissible` consults at admission.
    ///
    ///         The Phase 1 borrower single-fill rule (offer becomes
    ///         `accepted = true` after one match, destroying the unused
    ///         range) is preserved when `partialFillEnabled` is OFF —
    ///         `OfferAcceptFacet._acceptOffer` flips `accepted = true`
    ///         unconditionally in that case, so `previewMatch`'s
    ///         `B.accepted` guard naturally cascade-skips subsequent
    ///         matches. When `partialFillEnabled` is ON, the accept
    ///         flip is deferred to `OfferMatchFacet.matchOffers`' dust-
    ///         close branch, allowing repeated matches to consume the
    ///         borrower's remaining capacity until dust. See
    ///         RangeOffersDesign §17.3 / ADR-0010 for the full design.
    function previewMatch(uint256 lenderOfferId, uint256 borrowerOfferId)
        internal
        view
        returns (MatchResult memory r)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #951 (Codex #959 round-4) — a lender-sale vehicle is a borrower offer
        // linked via `saleOfferToLoanId`. `matchOffers` reverts
        // `SaleVehicleNotMatchable` on it (D3), so preview MUST mirror that here
        // or a bot would see an `Ok` verdict for a pair that always reverts on
        // submit. Checked on the stored id (unavailable in `_previewMatchCore`,
        // which sees only offer VALUES); the #625 intent path never targets a
        // sale vehicle and is already `executeMatch`-guarded.
        if (s.saleOfferToLoanId[borrowerOfferId] != 0) {
            r.errorCode = MatchError.SaleVehicleTagged;
            return r;
        }
        // #1001 (S3, Codex #1070 r4) — the LENDER offer being a linked offset
        // vehicle likewise always reverts `OffsetVehicleNotMatchable` on submit;
        // mirror it here so a bot doesn't see an `Ok` for a pair that can't match.
        if (s.offsetOfferToLoanId[lenderOfferId] != 0) {
            r.errorCode = MatchError.OffsetVehicleTagged;
            return r;
        }
        if (s.collectionOffer[lenderOfferId].set.kind != LibVaipakam.CollateralSetKind.None) {
            r.errorCode = MatchError.CollectionParent;
            return r;
        }
        if (s.takeoverOfferLoan[borrowerOfferId] != 0) {
            r.errorCode = MatchError.TakeoverOffer;
            return r;
        }
        // Delegate to the struct-based core so the identical match-admission
        // mirror serves both stored-offer matches and a synthesized #625
        // auto-lend intent slice — the latter has no stored lender offer to
        // pass an id for (it is materialised only inside the state-changing
        // `matchIntent`), so `IntentPreviewFacet.previewIntent` builds the slice
        // in memory and previews it through this same core.
        return _previewMatchCore(
            s.offers[lenderOfferId], s.offers[borrowerOfferId], s
        );
    }

    /// @notice #3851 — {previewMatch} on two offer values: a stored offer as
    ///         its entry loaded it, or a side built in the call (id 0). The
    ///         checks keyed by a stored id (sale and offset vehicles,
    ///         collection parents) are the entry's, which a value never is.
    function previewMatchValues(LibVaipakam.Offer memory L, LibVaipakam.Offer memory B)
        internal
        view
        returns (MatchResult memory r)
    {
        return _previewMatchCore(L, B, LibVaipakam.storageSlot());
    }

    /// @notice Struct-based core of `previewMatch` — runs the full
    ///         match-admission mirror on offer VALUES instead of stored ids.
    /// @dev    Both legs are values (#3851), so a side built in the call (an
    ///         intent slice, the instant borrower's request) is checked by the
    ///         SAME predicates as a stored offer. A refinance request (B with
    ///         a refinance target) exists only on the book, so its admission
    ///         reads the stored record by its id. An `Offer memory` param is a
    ///         single memory pointer (not a 40-field stack spill), so this
    ///         carries no viaIR stack cost. `previewMatch` loads both stored
    ///         offers and delegates here.
    /// @param  L Lender-side offer value (a stored lender offer copied to
    ///         memory, or a slot's side built in the call).
    /// @param  B Borrower-side offer value.
    /// @param  s Diamond storage pointer (refinance-target + risk-param reads).
    function _previewMatchCore(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B,
        LibVaipakam.Storage storage s
    )
        internal
        view
        returns (MatchResult memory r)
    {
        // Both offers must exist and be Lender + Borrower respectively.
        if (
            L.creator == address(0)
            || B.creator == address(0)
            || L.offerType != LibVaipakam.OfferType.Lender
            || B.offerType != LibVaipakam.OfferType.Borrower
        ) {
            r.errorCode = MatchError.WrongOfferType;
            return r;
        }

        if (L.accepted || B.accepted) {
            r.errorCode = MatchError.OfferAccepted;
            return r;
        }

        // #595 — carry-over-aware matched refinance. A refinance-tagged BORROWER
        // offer is admissible ONLY as an AON carry-over match whose target
        // passes the exhaustive admission mirror of
        // `RefinanceFacet._refinanceLoanLogic` (see
        // `LibAutoRefinanceCheck.matchAdmissible`). This is the source of truth
        // shared with the on-chain `matchOffers` guard, so preview can't admit a
        // pair the atomic retag would reject (no bot false positives) and an AON
        // single full fill always reaches the dust-close retag hook in the same
        // tx (no uncollateralized window — design §2/§3). A LENDER offer is never
        // refinance-tagged; any non-admissible tagged offer → `RefinanceTagged`.
        bool borrowerCarryOver;
        if (L.refinanceTargetLoanId != 0) {
            r.errorCode = MatchError.RefinanceTagged;
            return r;
        }
        if (B.refinanceTargetLoanId != 0) {
            // A refinance request exists only on the book (#3851): a value
            // built in the call never carries one.
            if (
                B.id == 0 ||
                !LibAutoRefinanceCheck.matchAdmissible(
                    s, B.refinanceTargetLoanId, s.offers[B.id]
                )
            ) {
                r.errorCode = MatchError.RefinanceTagged;
                return r;
            }
            // #595 round-2 — the carried NFT's identity is held by the
            // token-identity rule below, which binds every match.
            borrowerCarryOver = true;
        }

        // #195 — GTT lazy-enforcement on the match path. Either side's
        // lapsed deadline kills the match — both lender and borrower
        // can carry an `expiresAt`. Routes through the shared
        // `isOfferExpired` predicate so the GTC short-circuit
        // (`expiresAt == 0`) is co-located with every other consumer.
        // Sits BEFORE the SelfTrade check because expiry is a more
        // fundamental terminal — an expired offer that also happens
        // to be self-trade is still primarily expired, not a
        // racing self-trade attempt; the indexer-facing classifier
        // should reflect that.
        // Both sides are values (#3851), read through the same rule on their
        // `expiresAt`.
        if (LibVaipakam.offerExpiryPassed(L.expiresAt) || LibVaipakam.offerExpiryPassed(B.expiresAt)) {
            r.errorCode = MatchError.OfferExpired;
            return r;
        }
        // #4734 — a due-by request's term is the whole days left to its date,
        // taken now ({LibDueBy}); every check below (the term agreement, the
        // cadence, the rate link's window, the fee) reads it from `B`. The
        // caller's value is updated in place, so `executeMatchValues` carries
        // the same term into the accept and the loan. A request that has not
        // expired always has a whole day left (its end is at least a day
        // before its date), so none is ever missing past the check above; the
        // accept's own {LibDueBy.resolve} would refuse it by name.
        LibDueBy.tryResolve(B);
        // #194 — self-trade short-circuit. Matching two offers from the
        // same creator would land both lender and borrower on a single
        // address; `_acceptOffer` reverts `SelfTradeForbidden(party)`
        // when that happens (the load-bearing gate). Surfacing it here
        // as a typed `MatchError` saves bots an `acceptOfferInternal`
        // submission + revert + gas burn for an obviously-bad pair.
        // Each side is its creator and the holder of its offer's token
        // (#3744), and neither may be found on the other side.
        if (LibOfferRefund.sharedPartyOf(L, B) != address(0)) {
            r.errorCode = MatchError.SelfTrade;
            return r;
        }

        // Asset continuity: both legs must reference the same contracts
        // and asset types so the resulting loan struct's fields are
        // unambiguous.
        // #4537 — the lender side's collateral asset, read once and handed
        // to the risk-bound reads below.
        address lColl = LibLoanCollateral.assetMem(L);
        if (L.lendingAsset != B.lendingAsset || lColl != LibLoanCollateral.assetMem(B)) {
            r.errorCode = MatchError.AssetMismatch;
            return r;
        }
        LibVaipakam.AssetType lcType = LibLoanCollateral.assetTypeMem(L);
        if (L.assetType != B.assetType || lcType != LibLoanCollateral.assetTypeMem(B)) {
            r.errorCode = MatchError.AssetTypeMismatch;
            return r;
        }
        // A match lends ERC-20 tokens only. A rental offer is accepted
        // directly: the accept brings the lent NFT and the rent in itself.
        if (B.assetType != LibVaipakam.AssetType.ERC20) {
            r.errorCode = MatchError.RentalNotMatchable;
            return r;
        }
        // The loan carries the BORROWER offer's token ids (the match accepts
        // it), so NFT collateral must be the same token and quantity on both
        // offers.
        if (
            lcType != LibVaipakam.AssetType.ERC20
                && (LibLoanCollateral.tokenIdMem(L) != LibLoanCollateral.tokenIdMem(B)
                    || LibLoanCollateral.quantityMem(L) != LibLoanCollateral.quantityMem(B))
        ) {
            r.errorCode = MatchError.AssetMismatch;
            return r;
        }
        // #3615 — the loan runs the BORROWER offer's term (a match accepts
        // the borrower offer and `LoanFacet` copies its duration). See
        // {_durationsAgree} for which lender terms admit it.
        if (!_durationsAgree(L, B)) {
            r.errorCode = MatchError.DurationMismatch;
            return r;
        }
        // #2727 — the loan takes its lifecycle terms from the borrower offer
        // (`LoanFacet` copies them from the offer `acceptOfferInternal` runs),
        // so a lender is bound to them too. Admit only a pair that offered the
        // same terms: nobody joins a loan whose interest model, repayment
        // options, collateral-sale consent or settlement cadence differs from
        // what they signed. (`allowsParallelSale` is not compared: it governs
        // the borrower offer while it is open, never the loan, and only a
        // borrower offer can carry it.)
        if (!_lifecycleTermsAgree(L, B)) {
            r.errorCode = MatchError.LifecycleTermsMismatch;
            return r;
        }

        // Lender's remaining capacity = amountMax - amountFilled.
        uint256 lenderRemaining = L.amountMax - L.amountFilled;
        // Borrower's effective amountMax — direct storage read post-#183.
        // The GTC derivation `_effBorrowerAmountMax` is deleted; storage
        // always holds an explicit non-zero ceiling (frontend computes
        // `collateralAmountMax × tier-LTV-cap` and ships the value at
        // create-time). See CanonicalLimitOrderPhase2Design §5.
        //
        // The underflow guard below stays load-bearing: `B.amountFilled`
        // accumulates per match, and a third-party caller (script, fork)
        // could in theory create an offer with `amountMax < amountFilled`
        // after an upgrade pause (no path exists today, but the guard
        // costs nothing and forces a clean `AmountNoOverlap` instead of
        // a panic revert).
        uint256 effBorrowerAmountMax = B.amountMax;
        if (effBorrowerAmountMax <= B.amountFilled) {
            r.errorCode = MatchError.AmountNoOverlap;
            return r;
        }
        uint256 borrowerRemaining = effBorrowerAmountMax - B.amountFilled;
        // Range overlap on amount: [max(L.min, B.min), min(lenderRemaining, borrowerRemaining)].
        uint256 lo = L.amount > B.amount ? L.amount : B.amount;
        uint256 hi = lenderRemaining < borrowerRemaining ? lenderRemaining : borrowerRemaining;
        if (lo > hi) {
            r.errorCode = MatchError.AmountNoOverlap;
            return r;
        }
        if (borrowerCarryOver) {
            // §3.2 — a carry-over refinance is AON single-full-fill: force the
            // matched amount to the borrower's full `amount` (the largest amount could
            // exceed it against an open lender range and trip AonRequiresFullFill,
            // blocking a lender from staying partially open). KEEP every
            // lender-side bound: `lo = max(L.amount, B.amount)` and
            // `hi = min(lenderRemaining, borrowerRemaining)`, so requiring
            // `lo <= B.amount <= hi` rejects exactly the cases where B.amount is
            // below the lender's min fill (`L.amount > B.amount`) or above the
            // lender's remaining capacity — only the amount *selection* is
            // bypassed, never the legal window. The lender AON gate below then
            // correctly checks `B.amount == L.amount` for a lender-AON offer.
            if (B.amount < lo || B.amount > hi) {
                r.errorCode = MatchError.AmountNoOverlap;
                return r;
            }
            r.matchAmount = B.amount;
        } else {
            // #3326 (owner decision 2026-11-08) — the LARGEST amount both
            // sides accept, not the midpoint of the window: both parties said
            // they take anything in it, and every extra match is another loan,
            // more gas and another matcher share. "Accept" includes the
            // collateral: the lender takes an amount only with its pro-rated
            // requirement covered, so the top of the window is capped at the
            // most the borrower's available collateral covers. Below `lo`
            // nothing is acceptable, so the amount never drops under it; a
            // borrower who cannot cover even `lo` is refused by the collateral
            // check below, as before. The lender also accepts an amount only
            // when the loan passes the initiation risk gate, so the top is
            // capped as well at the most that collateral supports under it;
            // the collateral pick below then locks at least the gate's floor.
            // The rate stays at the midpoint of the rate overlap.
            uint256 available = _borrowerCollateralAvailable(B);
            uint256 top = hi;
            uint256 coverable = _largestAmountCovered(L, available);
            if (coverable < top) top = coverable;
            (,, coverable) = _initRiskBounds(L, lColl, 0, available);
            if (coverable < top) top = coverable;
            // And at the most the borrower's own ranged statement covers.
            coverable = _largestAmountOnLine(B, available);
            if (coverable < top) top = coverable;
            r.matchAmount = top > lo ? top : lo;
        }

        // #125 — AON enforcement. An AON offer admits exactly one fill,
        // sized to its full `amount`. The create-time invariant
        // `amount == amountMax` (enforced in `OfferCreateFacet`'s
        // `_writeOfferPrincipalFields`) guarantees the AON-required
        // fill size is `offer.amount` unambiguously. Two conditions
        // must hold per AON side:
        //   (1) the would-be matchAmount equals the AON side's amount,
        //       i.e. the largest acceptable amount is the AON-required
        //       full fill;
        //   (2) `amountFilled == 0` — no prior partial fill has
        //       accumulated. Defensive: AON should naturally never
        //       admit a prior fill (it reverts every partial attempt),
        //       so this check is a belt-and-suspenders against any
        //       future code path that bypasses the gate.
        // Both lender + borrower sides are AON-eligible; if both
        // carry AON, both conditions must hold, which implies
        // `L.amount == B.amount`.
        if (L.fillMode == LibVaipakam.FillMode.Aon) {
            if (r.matchAmount != L.amount || L.amountFilled != 0) {
                r.errorCode = MatchError.AonRequiresFullFill;
                return r;
            }
        }
        if (B.fillMode == LibVaipakam.FillMode.Aon) {
            if (r.matchAmount != B.amount || B.amountFilled != 0) {
                r.errorCode = MatchError.AonRequiresFullFill;
                return r;
            }
        }

        // Rate: the overlap of each maker's EFFECTIVE bounds (the typed range
        // tightened by its market link for this loan's term) and its
        // midpoint, by the one rule on `RateLinkFacet` (#3635 A).
        {
            uint8 rateRefusal;
            (r.matchRateBps, rateRefusal, r.rateFromLink) = RateLinkFacet(address(this)).matchRate(
                RateLinkFacet.PairRates({
                    asset: L.lendingAsset,
                    termDays: B.durationDays,
                    lenderFloor: L.interestRateBps,
                    lenderMax: L.interestRateBpsMax,
                    lenderKind: L.linkKind,
                    lenderMargin: L.linkMarginBps,
                    borrowerFloor: B.interestRateBps,
                    borrowerMax: B.interestRateBpsMax,
                    borrowerKind: B.linkKind,
                    borrowerMargin: B.linkMarginBps
                })
            );
            if (rateRefusal != 0) {
                r.errorCode = rateRefusal == 3
                    ? MatchError.RateNoOverlap
                    : rateRefusal == 1 ? MatchError.ReferenceUnavailable : MatchError.ReferenceUnusual;
                return r;
            }
        }

        // Pro-rated collateral required for THIS match (§10.4).
        // Lender's `collateralAmount` is the requirement at amountMax;
        // pro-rate against the matched amount.
        uint256 reqFromLender = LibLoanCollateral.amountMem(L);
        if (L.amountMax != 0) reqFromLender = (reqFromLender * r.matchAmount) / L.amountMax;
        // #3326 — the initiation risk gate's collateral floor at the matched
        // amount (0 when the gate does not apply), and which regime set it.
        (uint256 riskFloor, bool tieredRisk,) = _initRiskBounds(L, lColl, r.matchAmount, 0);
        // What the match locks starts from what the borrower's own offer
        // states for this amount ({_statedCollateral}), never from the
        // lender's requirement alone:
        //
        //   (1) One figure stated: the part's share, exactly. A part whose
        //       share is under the lender's requirement or the initiation risk
        //       floor is refused, never topped up from the other parts'
        //       collateral.
        //
        //   (2) A range stated: at least the straight line for the amount, and
        //       up to the lender's requirement or the risk floor, whichever is
        //       higher, while the borrower's ceiling holds it.
        // #4537 — the borrower's posted collateral, read once.
        uint256 bPosted = LibLoanCollateral.amountMem(B);
        if (borrowerCarryOver) {
            // §3.3 — collateral is PINNED to the carried amount (== the old
            // loan's, by the carry-over predicate). The lender's pro-rated
            // requirement must not exceed it: carry-over pledges no fresh
            // collateral to top up, so a higher requirement is unfillable. When
            // it fits, lock the full carried amount (the borrower keeps it; the
            // lender is at-least-fully-secured). The synthetic HF/LTV gate below
            // then runs on this pinned value — so a lender asking for LESS
            // collateral than carried can't spuriously trip it (design §3.3).
            if (reqFromLender > bPosted) {
                r.errorCode = MatchError.RefinanceCarryOverCollateralShortfall;
                return r;
            }
            r.reqCollateral = bPosted;
        } else {
            uint256 left = _borrowerCollateralAvailable(B);
            bool ranged = _borrowerCollateralCeiling(B) > bPosted;
            uint256 picked = _statedCollateral(s, B, r.matchAmount, borrowerRemaining, left, ranged);
            if (ranged && reqFromLender > picked) picked = reqFromLender;
            if (picked > left || picked < reqFromLender) {
                r.errorCode = MatchError.CollateralBelowRequired;
                return r;
            }
            // #3326 — a range goes up to the initiation risk floor when the
            // borrower's ceiling holds it. A floor above what may be locked is
            // left for the gate below to refuse with its own reason.
            if (ranged && riskFloor > picked && riskFloor <= left) picked = riskFloor;
            r.reqCollateral = picked;
        }

        // Synthetic init-gate check at the matched (amount, reqCollateral)
        // — must mirror `LibNewLoanRisk.requireAdmissible` so a bot's
        // preview never admits a pair the binding gate would revert, nor
        // refuses one it would admit. #2956 — it runs under the SAME rule as
        // the binding gate ({LibInitRiskGate.applies}) on the same live
        // liquidity reads: a pair with an illiquid leg
        // carries no init-LTV check, so a consented illiquid pair is
        // matchable whichever regime is on. The floor comes from
        // {RiskPreviewFacet.initRiskBounds}: under depth-tiered LTV the
        // init-LTV cap a new loan on the pair gets
        // ({CollateralConcentrationFacet.newLoanFigures}), as
        // `LibNewLoanRisk.requireAdmissible` reads it; otherwise (the
        // default) HF >= the admission floor via
        // `LibRiskMath.minCollateralForLending`. A floor
        // of 0 is no bound (a zero amount, or an illiquid leg).
        if (r.reqCollateral < riskFloor) {
            r.errorCode = tieredRisk ? MatchError.LtvAboveTier : MatchError.HFTooLow;
            return r;
        }

        r.lenderRemainingPostMatch = lenderRemaining - r.matchAmount;
        // #3443 — both offers' terms must have stood the minimum age, so
        // neither side can be created or re-priced and matched in the same
        // block. A signed slice materialized for this fill carries no age.
        // Checked LAST: it is the one refusal that clears by itself within
        // seconds, so a pair that can never match reports why first, and a
        // pair that only needs to wait reports the computed terms with it.
        if (
            !LibTiming.offerAged(L.termsSetAt, L.refinanceTargetLoanId)
                || !LibTiming.offerAged(B.termsSetAt, B.refinanceTargetLoanId)
        ) {
            r.errorCode = MatchError.TermsTooFresh;
            return r;
        }
        r.errorCode = MatchError.Ok;
        return r;
    }

    /// @dev #3326 — the initiation risk gate's bounds for this pair, from
    ///      its one host ({RiskPreviewFacet.initRiskBounds}): the collateral
    ///      floor for `amount`, whether the depth-tiered regime set it, and
    ///      the largest amount `collateral` supports.
    function _initRiskBounds(LibVaipakam.Offer memory L, address collateralAsset, uint256 amount, uint256 collateral)
        private
        view
        returns (uint256 floor, bool tiered, uint256 amountCap)
    {
        return RiskPreviewFacet(address(this)).initRiskBounds(L.lendingAsset, collateralAsset, amount, collateral);
    }

    /// @dev #2727 — whether the two offers agree on every term the loan
    ///      carries beyond amount, rate, duration and collateral: the interest
    ///      model, partial repay, prepay-listing consent and the
    ///      periodic-interest cadence.
    /// @dev #3615 — whether the lender offer admits the borrower offer's term,
    ///      which is the term the loan runs for.
    ///      - Full-term interest on either side: the term is a price term (the
    ///        borrower owes interest for all of it), so the terms must be equal,
    ///        except under the lender's "this term or shorter" mark below.
    ///      - Pro-rata interest on BOTH sides: interest accrues only for time
    ///        actually held and the borrower may repay at any second, so the
    ///        lender's term is the longest it lends for. A borrower term at or
    ///        below it is inside what both parties agreed to; the borrower gets
    ///        exactly its own term and the lender never lends longer than it
    ///        offered. Nothing is derived or split between the two terms.
    ///      - Full-term interest on BOTH sides, and the lender offer marked
    ///        "this term or shorter" ({LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM}):
    ///        the lender agreed to lend for any term up to its own with
    ///        interest owed for the term the loan runs. The borrower's shorter
    ///        term is the loan's term, so the borrower owes interest for
    ///        exactly the term it asked for.
    ///      A pair that differs on the interest mode with equal terms passes
    ///      here and is refused by {_lifecycleTermsAgree}, as before.
    function _durationsAgree(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B
    ) internal pure returns (bool) {
        uint256 bTerm = B.durationDays;
        if (L.durationDays == bTerm) return true;
        if (bTerm > L.durationDays || L.useFullTermInterest != B.useFullTermInterest) return false;
        return !L.useFullTermInterest || L.lifecycleFlex & LibVaipakam.LIFECYCLE_FLEX_SHORTER_TERM != 0;
    }

    /// @dev #3621 — partial repayment and the prepay listing agree when the
    ///      two offers name the same value OR the lender offer marks the
    ///      option "either" ({LibVaipakam.Offer.lifecycleFlex}); the loan then
    ///      takes the borrower offer's value, as it does for every lifecycle
    ///      term. The interest mode and the cadence stay exact.
    function _lifecycleTermsAgree(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B
    ) internal pure returns (bool) {
        uint8 flex = L.lifecycleFlex;
        return L.useFullTermInterest == B.useFullTermInterest
            && (L.allowsPartialRepay == B.allowsPartialRepay
                || flex & LibVaipakam.LIFECYCLE_FLEX_PARTIAL_REPAY != 0)
            && (L.allowsPrepayListing == B.allowsPrepayListing
                || flex & LibVaipakam.LIFECYCLE_FLEX_PREPAY_LISTING != 0)
            && L.periodicInterestCadence == B.periodicInterestCadence;
    }
}
