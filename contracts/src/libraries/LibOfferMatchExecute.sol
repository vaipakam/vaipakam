// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibCarried} from "./LibCarried.sol";
import {LibInitiationFee} from "./LibInitiationFee.sol";
import {LibTiming} from "./LibTiming.sol";
import {RateLinkFacet} from "../facets/RateLinkFacet.sol";
import {LibOfferMatch} from "./LibOfferMatch.sol";
import {LibAutoRefinanceCheck} from "./LibAutoRefinanceCheck.sol";
import {LibVaultOutflow} from "./LibVaultOutflow.sol";
import {LibOfferRefund} from "./LibOfferRefund.sol";
import {LibFacet} from "./LibFacet.sol";
import {VaipakamNFTFacet} from "../facets/VaipakamNFTFacet.sol";
import {RefinanceFacet} from "../facets/RefinanceFacet.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {OfferAcceptFacet} from "../facets/OfferAcceptFacet.sol";
import {OfferAcceptTermsFacet} from "../facets/OfferAcceptTermsFacet.sol";
import {VaultFactoryFacet} from "../facets/VaultFactoryFacet.sol";
import {EncumbranceMutateFacet} from "../facets/EncumbranceMutateFacet.sol";
import {OfferCreateFacet} from "../facets/OfferCreateFacet.sol";
import {RiskAccessFacet} from "../facets/RiskAccessFacet.sol";
import {LibRiskAccess} from "./LibRiskAccess.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibRefinanceNetting} from "./LibRefinanceNetting.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibOfferMatchExecute — the match-execution core every match host shares.
 * @author Vaipakam Developer Team
 * @notice `executeMatch` is the audited core `matchOffers` and `matchSignedOffer`
 *         (OfferMatchFacet) and `matchIntent` (OfferMatchIntentFacet) all run:
 *         the validity matrix and midpoint terms, the vault pulls, the loan
 *         initiation through the accept path, the excess-collateral refund, the
 *         lender dust-close and the matcher kickback. It is an INTERNAL library
 *         function, inlined into each host, so `msg.sender` is the host's own
 *         caller: the fill's `matcher`, the `OfferMatched` matcher and
 *         the LIF split resolve to the original external caller in every host.
 * @dev    #1219 (S-4) — extracted from `OfferMatchFacet` when `matchIntent`
 *         moved to its own facet (EIP-170): one source, two hosts. The events
 *         and errors the core owns live here with it; solc includes a library's
 *         events and errors in every host's ABI, so indexers and decoders see
 *         them unchanged (the `OfferMatched` topic is the one OfferFacet's
 *         indexers already filter on).
 */
library LibOfferMatchExecute {
    /// @dev Re-declared from OfferFacet so the same topic0 lands on
    ///      every match regardless of which facet emits — indexers
    ///      filter by signature, so this stays compatible with
    ///      whatever was indexing OfferFacet.OfferMatched before
    ///      the split.
    /// @notice Phase 1 Day 3 — extended (per EventSourcingAudit §3.4)
    ///         with the borrower-side post-match state so consumers no
    ///         longer need a parallel `getOffer(borrowerOfferId)` read.
    /// @param borrowerAmountFilled Post-match `s.offers[borrowerOfferId]
    ///        .amountFilled`. Phase 1 borrower offers are single-fill,
    ///        so this is `borrowerOffer.amount` once accepted; the
    ///        field becomes load-bearing in Phase 2 (borrower partials).
    /// @param borrowerAccepted Post-match `s.offers[borrowerOfferId]
    ///        .accepted` boolean — true once the borrower offer is
    ///        fully consumed.
    /// @custom:event-category state-change/offer-mutation
    event OfferMatched(
        uint256 indexed lenderOfferId,
        uint256 indexed borrowerOfferId,
        uint256 indexed loanId,
        address matcher,
        uint256 matchAmount,
        uint256 matchRateBps,
        uint256 lenderRemainingPostMatch,
        uint256 lifMatcherFee,
        uint256 borrowerAmountFilled,
        bool borrowerAccepted
    );

    /// @dev Re-declared from OfferFacet for the same reason.
    enum OfferCloseReason { FullyFilled, Dust, Cancelled }
    /// @custom:event-category state-change/offer-mutation
    event OfferClosed(uint256 indexed offerId, OfferCloseReason reason);

    /// @notice One of the two offers is on the wrong side: a match takes a
    ///         lender's offer first and a borrower's second.
    error InvalidOfferType();
    /// @notice No offer is stored under this id.
    error MatchOfferNotFound(uint256 offerId);
    /// @notice The match core refused with a verdict that has no error of its
    ///         own (`LibOfferMatch.MatchError`, by its number).
    error MatchRefused(uint8 verdict);
    /// @notice The accept of the matched offer stopped and gave no reason.
    error MatchAcceptFailed();
    error OfferAlreadyAccepted();
    error FunctionDisabled(uint8 whichFlag);
    error AssetMismatch();
    error AmountNoOverlap();
    error RateNoOverlap();
    error CollateralBelowRequired();
    error DurationMismatch();
    /// @notice #2727 — the two offers differ on a lifecycle term the loan
    ///         would carry; see `LibOfferMatch.MatchError.LifecycleTermsMismatch`.
    error LifecycleTermsMismatch();
    error MatchHFTooLow();
    /// @notice The matched loan's loan-to-value would be above what the
    ///         collateral's liquidity tier allows.
    error MatchLtvAboveTier();
    /// @notice #576 — a refinance-tagged offer was passed to `matchOffers`.
    ///         Refinance-tagged offers carry a collateral carry-over contract
    ///         that only the direct accept-and-refinance path can honour
    ///         atomically, so they are excluded from the partial-fill matcher.
    error RefinanceTaggedOfferNotMatchable();
    /// @notice #951 (redesign D3) — a lender position-sale vehicle (a Borrower
    ///         offer linked via `saleOfferToLoanId`) cannot be filled through the
    ///         range matcher; it is a full, all-or-nothing transfer accepted only
    ///         through the direct `acceptOffer` path. See LenderSaleVehicleRedesign.md.
    error SaleVehicleNotMatchable();
    /// @notice The offers are for an NFT rental. A match opens loans of ERC-20
    ///         tokens only; a rental offer is accepted directly.
    error RentalNotMatchable();
    /// @notice #1001 (S3, Codex #1070) — a linked Preclose Option-3 offset offer
    ///         (`offsetOfferToLoanId[lenderOfferId] != 0`) cannot be filled
    ///         through the matcher; it must settle via the direct `acceptOffer` →
    ///         `completeOffsetInternal` path so the old lender is paid at
    ///         completion. Bots skip it at preview.
    error OffsetVehicleNotMatchable();
    /// @notice #595 — an admitted carry-over match where the lender's pro-rated
    ///         collateral requirement exceeds the carried (pinned) amount.
    error RefinanceCarryOverCollateralShortfall();
    /// @notice The slice materialize cross-facet call reverted with no data.
    error SignedOfferMaterializeFailed();
    /// @notice Burning the consumed transient lender-slice position NFT failed.
    error NFTBurnFailed();

    /// @notice A value built in the call named a lender side the match core
    ///         cannot fund: in stage 2 only an Auto-lend slot builds a lender
    ///         value, and its principal is the owner's lending balance.
    error ValueLenderSourceUnsupported(LibVaipakam.LoanSource kind);

    /// @dev #671 phase 2 (#728 PR-2b) — re-assert the progressive-risk gate for
    ///      BOTH paired sides at the matcher, against the LIVE tier/consent
    ///      state, mirroring the create-time chokepoint (`OfferCreateFacet`).
    ///      Both actors are gated against the BORROWER side's pair (the loan
    ///      copies its token ids / prepay from that side, so the lender must
    ///      consent to the pair it actually joins). A sale vehicle never
    ///      reaches a match (refused in {executeMatchFor}), so the
    ///      seller-exempt split `RiskPreviewFacet.assertMatchAllowed` keeps for
    ///      previews does not arise here. #3851 — read from the two values,
    ///      so a side built in the call is gated the same way: its party is
    ///      its creator (it has no token). The rule itself stays on
    ///      `RiskAccessFacet.requireActorMayTransact`, one self-call per
    ///      actor. No-op unless `riskAccessGateEnabled`.
    function _assertMatchCreatorsRiskAccess(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B
    ) private view {
        if (!LibVaipakam.cfgRiskAccessGateEnabled()) return;
        LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
            lendAsset: B.lendingAsset,
            lendType: B.assetType,
            lendTokenId: B.tokenId,
            collAsset: LibLoanCollateral.assetMem(B),
            collType: LibLoanCollateral.assetTypeMem(B),
            collTokenId: LibLoanCollateral.tokenIdMem(B),
            prepayAsset: B.prepayAsset
        });
        RiskAccessFacet(address(this)).requireActorMayTransact(LibOfferRefund.holderOfMemory(L), pair);
        RiskAccessFacet(address(this)).requireActorMayTransact(LibOfferRefund.holderOfMemory(B), pair);
    }

    /// @notice Shared match-execution core for `matchOffers`, the v0.6
    ///         `matchSignedOffer` and `matchIntent`. `msg.sender` (the matcher /
    ///         LIF recipient) is preserved because this is an internal call from
    ///         every entry — there is no `address(this)` cross-facet hop, so the
    ///         the fill's `matcher`, the `OfferMatched` `msg.sender`, and
    ///         the LIF split all resolve to the original external caller.
    /// @param lenderOfferId    The lender (lend) offer being matched.
    /// @param borrowerOfferId  The borrower (borrow) offer being matched.
    /// @return loanId          The newly initiated loan.
    function executeMatch(
        uint256 lenderOfferId,
        uint256 borrowerOfferId
    )
        internal
        returns (uint256 loanId)
    {
        return executeMatchFor(lenderOfferId, borrowerOfferId, msg.sender);
    }

    /// @notice {executeMatch} with the matcher named instead of taken from
    ///         `msg.sender`. Instant market (#3656): a borrower's own instant
    ///         borrow names no matcher (`address(0)`), so no match share is
    ///         paid and the whole initiation fee goes to the treasury, as the
    ///         design requires ("the borrower is never paid a share").
    /// @dev    #3851 — loads both stored offers ONCE, runs the checks only a
    ///         stored id can fail (the vehicles, the collection parent, the
    ///         refinance request), and hands the two values to
    ///         {executeMatchValues}, whose source is the lender offer on the
    ///         book.
    /// @param matcher The match-share recipient, or `address(0)` for none.
    function executeMatchFor(
        uint256 lenderOfferId,
        uint256 borrowerOfferId,
        address matcher
    )
        internal
        returns (uint256 loanId)
    {
        // Both sides are stored offers named by id. Id zero is the mark of a
        // value built in the call, so it is refused by name here; the loaded
        // core then reads each record once and refuses an id with no record,
        // so an unknown id never passes as a value.
        if (lenderOfferId == 0 || borrowerOfferId == 0) revert MatchOfferNotFound(0);
        LibVaipakam.Offer memory L;
        L.id = lenderOfferId;
        LibVaipakam.Offer memory B;
        B.id = borrowerOfferId;
        return executeMatchLoaded(
            L, B, matcher, LibVaipakam.LoanSource.BookMatch, bytes32(lenderOfferId)
        );
    }

    /// @notice The match core for a fill that builds one side in the call
    ///         (#3851): a side named by a non-zero id is loaded from storage
    ///         here, once, whatever else the caller put in it, and is held to
    ///         the refusals keyed by a stored offer; a side with id zero is
    ///         the value its builder (the slot rule or the instant borrow)
    ///         checked and built in this call.
    function executeMatchLoaded(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B,
        address matcher,
        LibVaipakam.LoanSource kind,
        bytes32 ref
    ) internal returns (uint256 loanId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (L.id != 0) L = _loadStored(s, L.id);
        if (B.id != 0) B = _loadStored(s, B.id);
        // The refusals keyed by a stored offer's id are written once in this
        // library ({requireStoredMatchable}) and run on the accept-terms host,
        // a Diamond-only view self-call, for the match facet's EIP-170 room.
        OfferAcceptTermsFacet(address(this)).requireStoredMatchable(L.id, B.id);
        return executeMatchValues(L, B, matcher, kind, ref);
    }

    /// @dev A stored offer as a value; an id with no stored offer is refused.
    function _loadStored(LibVaipakam.Storage storage s, uint256 offerId)
        private
        view
        returns (LibVaipakam.Offer memory o)
    {
        o = s.offers[offerId];
        if (o.id != offerId) revert MatchOfferNotFound(offerId);
    }

    /// @notice The refusals keyed by a stored offer's id, which a value built
    ///         in the call can never meet. Run only by
    ///         `OfferAcceptTermsFacet.requireStoredMatchable`, which the match
    ///         core self-calls, so the rule is compiled into one facet.
    function requireStoredMatchable(
        LibVaipakam.Storage storage s,
        uint256 lenderOfferId,
        uint256 borrowerOfferId
    ) internal view {
        // #595 — carry-over-aware matched refinance. A refinance-tagged BORROWER
        // offer is matchable ONLY as an AON carry-over match that passes the
        // exhaustive admission mirror of `RefinanceFacet._refinanceLoanLogic`
        // (`LibAutoRefinanceCheck.matchAdmissible` — the SAME predicate
        // `previewMatch` uses, so on-chain and preview agree). An AON single
        // full fill consumes the borrower offer in one slice, so the dust-close
        // retag hook below fires in the SAME tx (no uncollateralized window —
        // design §2/§3), the matched collateral is pinned to the carried amount
        // (no identity-gate divergence), and the old lien is retagged atomically.
        // A LENDER offer is never refinance-tagged. Anything tagged that fails
        // admission reverts here, exactly as the atomic path would.
        // A side built in the call (id 0) has none of these rows: skipped
        // by name, so no id-keyed row is ever read for it.
        if (lenderOfferId != 0) _requireStoredLenderMatchable(s, lenderOfferId);
        if (borrowerOfferId != 0) _requireStoredBorrowerMatchable(s, borrowerOfferId);
    }

    /// @dev The lender-side refusals keyed by a stored offer's id.
    function _requireStoredLenderMatchable(LibVaipakam.Storage storage s, uint256 lenderOfferId) private view {
        if (s.offers[lenderOfferId].refinanceTargetLoanId != 0) {
            revert RefinanceTaggedOfferNotMatchable();
        }
        // #1001 (S3, Codex #1070 r4) — a linked Preclose Option-3 offset offer is
        // a LENDER offer that MUST settle through `completeOffsetInternal`, which
        // only fires on the direct `acceptOffer` path (the auto-complete hop keys
        // on the accepted offer's `offsetOfferToLoanId`). On the match path the
        // accepted-flip defers to the dust-close block and the offset auto-
        // complete never runs, so a matched offset would consume the vehicle
        // WITHOUT settling the old lender. Reject up front (bots skip it at
        // preview), exactly as a sale vehicle is rejected on the borrower side.
        if (s.offsetOfferToLoanId[lenderOfferId] != 0) {
            revert OffsetVehicleNotMatchable();
        }
        // #3328 — a collection offer fills only through its own entry, which
        // matches a one-token slice of it, never the offer itself.
        if (s.collectionOffer[lenderOfferId].set.kind != LibVaipakam.CollateralSetKind.None) {
            revert IVaipakamErrors.CollectionParentNotFillable(lenderOfferId);
        }
    }

    /// @dev The borrower-side refusals keyed by a stored offer's id.
    function _requireStoredBorrowerMatchable(LibVaipakam.Storage storage s, uint256 borrowerOfferId)
        private
        view
    {
        // #951 (redesign D3) — a lender position-sale vehicle is a full-principal,
        // all-or-nothing transfer accepted ONLY through the direct `acceptOffer`
        // path, where `offer.accepted` is set before the auto-complete hop. On the
        // match path `_acceptOffer` defers the accepted-flip to the dust-close
        // block (partialFillEnabled), which runs AFTER the auto-complete would
        // call `completeLoanSaleInternal` — so a matched sale vehicle reverts
        // `SaleOfferNotAccepted`. Reject the pair up front (bots skip it at
        // preview), rather than thread the flip earlier: a position sale is not a
        // range/partial order. See LenderSaleVehicleRedesign.md D3.
        if (s.saleOfferToLoanId[borrowerOfferId] != 0) {
            revert SaleVehicleNotMatchable();
        }
        // #3844 — a borrower offer posted to take over a loan's obligation is
        // consumed only by that loan's handover, never matched into a new loan.
        if (s.takeoverOfferLoan[borrowerOfferId] != 0) {
            revert IVaipakamErrors.TakeoverOfferNotFillable(borrowerOfferId);
        }
        uint256 bRefiTarget = s.offers[borrowerOfferId].refinanceTargetLoanId;
        if (
            bRefiTarget != 0 &&
            !LibAutoRefinanceCheck.matchAdmissible(s, bRefiTarget, s.offers[borrowerOfferId])
        ) {
            revert RefinanceTaggedOfferNotMatchable();
        }
    }

    /// @notice The match core on two offer values (#3851). Each side is a
    ///         stored offer its entry loaded once (`id != 0`), or a side built
    ///         in the call by one of the closed list of builders (`id == 0`):
    ///         a lender side from an Auto-lend slot or a rate auction's filled
    ///         bid, a borrower side from the instant borrower's request or a
    ///         rate auction's borrower. Every match check runs on both. The
    ///         steps that apply a fill to a resting offer (its lien, its
    ///         remaining amount, its close, its token, its events) run only
    ///         for a side that rests on the book.
    /// @dev    Funds are never free of a lien in between: a slot side's
    ///         principal leaves the owner's lending balance (a rate auction
    ///         bid's principal, the fill lien) in the step just
    ///         before the accept delivers it, exactly where a stored lender
    ///         offer's lien is reduced; a built borrower side's collateral is
    ///         under the fill lien its builder placed when it funded it, and
    ///         that lien is released only after the loan's own collateral lien
    ///         exists, so no fee the accept draws can spend it.
    /// @param kind The loan's source kind; `ref` its reference
    ///        ({LibVaipakam.LoanSource}).
    function executeMatchValues(
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B,
        address matcher,
        LibVaipakam.LoanSource kind,
        bytes32 ref
    ) internal returns (uint256 loanId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        // Pre-flight via the shared core; map structured errors into
        // typed reverts declared on this library.
        // #4734 — the preview sets a due-by request's term to the whole days
        // left now ({LibDueBy}), in `B` itself, so the accept and the loan
        // below carry that term.
        LibOfferMatch.MatchResult memory mr = LibOfferMatch.previewMatchValues(L, B);
        if (mr.errorCode != LibOfferMatch.MatchError.Ok) _revertMatchError(mr, L, B);

        _assertMatchCreatorsRiskAccess(L, B);

        // ── The fill's agreed figures (#3851): carried as a value into the
        // accept and loan creation, never stored. `mr.reqCollateral` already
        // reflects the signed-borrower floor, so the loan, the lien decrement
        // and the refund all key off the SAME value. The lender offer's id
        // travels with them (zero for a slot side): its creator's Full-tariff
        // authorization (#1369) and its token's holder (#3744) belong to the
        // loan's lender side.
        LibCarried.Fill memory fill = LibCarried.Fill({
            isMatch: true,
            amount: mr.matchAmount,
            rateBps: mr.matchRateBps,
            rateFromLink: mr.rateFromLink, // #3635 A
            collateralAmount: mr.reqCollateral,
            counterparty: L.creator,
            matcher: matcher,
            lenderOfferId: L.id,
            taker: address(0),
            chargeLoanId: 0,
            integrator: address(0),
            sourceKind: kind,
            sourceRef: ref,
            // #4475 — a match accepts the borrower side `B`, whose own bound
            // loan creation applies; the fill carries none.
            boundMinLiquidationLtvBps: 0,
            boundMaxLiqDiscountBps: 0,
            lenderLendingLiquidity: L.principalLiquidity,
            lenderCollateralLiquidity: L.collateralLiquidity
        });

        // T-407-C (#566) — release this fill's principal from its hold BEFORE
        // `acceptOfferInternal` withdraws the same `mr.matchAmount` from the
        // lender's vault. A stored lender offer's lien shrinks by the slice
        // (the rest is released at the dust-close below). A slot side (#3851)
        // draws it from the owner's lending balance here, in the step that
        // delivers it, never earlier.
        if (L.id != 0) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    EncumbranceMutateFacet.decrementOfferPrincipalLien.selector, L.id, mr.matchAmount
                ),
                bytes4(0)
            );
        } else if (kind == LibVaipakam.LoanSource.Slot) {
            LibEncumbrance.unlienLendingBalance(L.creator, L.lendingAsset, mr.matchAmount);
        } else if (kind == LibVaipakam.LoanSource.RateAuction) {
            // #4132 — a rate auction's filled bid: its builder moved exactly
            // the fill from the bid's lien to the fill lien; it leaves that
            // lien here, in the step that delivers it.
            LibEncumbrance.releaseFillPrincipal(L.creator, L.lendingAsset, mr.matchAmount);
        } else {
            revert ValueLenderSourceUnsupported(kind);
        }

        // Cross-facet call into the accept's internal entry — same body as
        // `acceptOffer`, without re-acquiring the (already-held) nonReentrant
        // lock. The borrower side goes as the value loaded or built above.
        loanId = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeWithSelector(
                    OfferAcceptFacet.acceptOfferInternal.selector,
                    B,
                    /* acceptorRiskAndTermsConsent */ true,
                    fill
                ),
                MatchAcceptFailed.selector
            ),
            (uint256)
        );

        // #573 — the borrower side's collateral hold comes down only AFTER the
        // accept (Codex P1): the accept pays its fees before loan creation
        // creates the loan's collateral lien, so a hold released earlier would
        // let a fee drawn in the collateral asset spend the loan's collateral.
        // By now the loan's lien covers `reqCollateral`. A stored borrower
        // offer's lien shrinks by the fill (the rest is released at its
        // close), and one over an NFT, which one fill takes whole, is released;
        // a built borrower side's whole fill lien is released, which
        // frees exactly what the loan did not take.
        if (B.id != 0) {
            LibFacet.crossFacetCall(
                LibLoanCollateral.assetTypeMem(B) == LibVaipakam.AssetType.ERC20
                    ? abi.encodeCall(EncumbranceMutateFacet.decrementOfferPrincipalLien, (B.id, mr.reqCollateral))
                    : abi.encodeCall(EncumbranceMutateFacet.releaseOfferPrincipalLien, (B.id)),
                bytes4(0)
            );
            if (!s.protocolCfg.partialFillEnabled) _closeSingleFillBorrower(s, B.id, mr.reqCollateral);
        } else {
            LibEncumbrance.releaseFillCollateral(B.creator, LibLoanCollateral.assetMem(B), _collateralPosted(B));
        }

        uint256 lenderRemaining = L.id != 0 ? _applyLenderFill(s, L.id, mr.matchAmount) : 0;
        // #3413 — a match draws on both offers' deposits, partial or whole,
        // so a resting offer's own token cools down. A side built in the call
        // has none (the mark skips id 0).
        LibPositionNFT.markOffersValueOut(L.id, B.id);
        if (B.id != 0 && s.protocolCfg.partialFillEnabled) _applyBorrowerFill(s, B.id, mr);
        // #3205 — the slice's loan took fresh position tokens on both sides,
        // so each offer's own token belongs to the offer alone: retire it for
        // whichever of the two offers this match made terminal (id 0 skipped).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(VaipakamNFTFacet.retireTerminalOfferTokens.selector, L.id, B.id),
            NFTBurnFailed.selector
        );
        // A side built in the call emits no offer event (#3851); the match
        // event stays while either side rests on the book, naming the built
        // side's id as zero, and the loan's own event names its source.
        if (L.id != 0 || B.id != 0) _emitMatched(s, L, B, loanId, matcher, mr, lenderRemaining);
    }

    /// @dev Map a refusing match verdict to the typed revert the entry has
    ///      always raised. Reads only the two values.
    function _revertMatchError(
        LibOfferMatch.MatchResult memory mr,
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B
    ) internal view {
        LibOfferMatch.MatchError e = mr.errorCode;
        if (e == LibOfferMatch.MatchError.AssetMismatch || e == LibOfferMatch.MatchError.AssetTypeMismatch) {
            revert AssetMismatch();
        }
        if (e == LibOfferMatch.MatchError.AmountNoOverlap) revert AmountNoOverlap();
        if (e == LibOfferMatch.MatchError.RateNoOverlap) revert RateNoOverlap();
        // #3635 A — a maker's linked rate limit cannot be read now
        // (`RateLinkFacet.RateLinkUnavailable`, refusal 1 or 2).
        if (e == LibOfferMatch.MatchError.ReferenceUnavailable) revert RateLinkFacet.RateLinkUnavailable(1);
        if (e == LibOfferMatch.MatchError.ReferenceUnusual) revert RateLinkFacet.RateLinkUnavailable(2);
        if (e == LibOfferMatch.MatchError.CollateralBelowRequired) revert CollateralBelowRequired();
        if (e == LibOfferMatch.MatchError.OfferAccepted) revert OfferAlreadyAccepted();
        if (e == LibOfferMatch.MatchError.DurationMismatch) revert DurationMismatch();
        if (e == LibOfferMatch.MatchError.LifecycleTermsMismatch) revert LifecycleTermsMismatch();
        if (e == LibOfferMatch.MatchError.HFTooLow) revert MatchHFTooLow();
        if (e == LibOfferMatch.MatchError.LtvAboveTier) revert MatchLtvAboveTier();
        // #194 — same party on both sides: the SAME typed error the
        // direct-accept path returns, with the wallet found on both.
        if (e == LibOfferMatch.MatchError.SelfTrade) {
            revert OfferAcceptFacet.SelfTradeForbidden(LibOfferRefund.sharedPartyOf(L, B));
        }
        // #3443 — name the offer whose terms are too fresh, lender first.
        if (e == LibOfferMatch.MatchError.TermsTooFresh) {
            LibTiming.requireOfferAged(L.id, L.termsSetAt, L.refinanceTargetLoanId);
            LibTiming.requireOfferAged(B.id, B.termsSetAt, B.refinanceTargetLoanId);
        }
        // #195 — the expired side (lender first when both lapsed).
        if (e == LibOfferMatch.MatchError.OfferExpired) {
            if (LibVaipakam.offerExpiryPassed(L.expiresAt)) revert OfferAcceptFacet.OfferExpired(L.id, L.expiresAt);
            revert OfferAcceptFacet.OfferExpired(B.id, B.expiresAt);
        }
        // #125 — an all-or-nothing side the match would only part fill
        // (lender first when both are all-or-nothing).
        if (e == LibOfferMatch.MatchError.AonRequiresFullFill) {
            if (L.fillMode == LibVaipakam.FillMode.Aon) {
                revert OfferAcceptFacet.AonRequiresFullFill(L.id, L.amount, mr.matchAmount);
            }
            revert OfferAcceptFacet.AonRequiresFullFill(B.id, B.amount, mr.matchAmount);
        }
        // #595 — an admitted carry-over match whose pro-rated collateral
        // requirement exceeds the carried (pinned) amount.
        if (e == LibOfferMatch.MatchError.RefinanceCarryOverCollateralShortfall) {
            revert RefinanceCarryOverCollateralShortfall();
        }
        if (e == LibOfferMatch.MatchError.WrongOfferType) revert InvalidOfferType();
        if (e == LibOfferMatch.MatchError.RentalNotMatchable) revert RentalNotMatchable();
        revert MatchRefused(uint8(e));
    }

    /// @dev The collateral a borrower side posted: its ceiling for a ranged
    ///      request, else its amount.
    function _collateralPosted(LibVaipakam.Offer memory B) private view returns (uint256) {
        return B.collateralAmountMax == 0 ? LibLoanCollateral.amountMem(B) : B.collateralAmountMax;
    }

    /// @dev Borrower-side excess-collateral refund for a stored borrower
    ///      offer when partial fill is off (Range Orders Phase 1, #164,
    ///      Issue #102): the single fill consumes the offer, so its remaining
    ///      lien is released and the unused tail `posted - reqCollateral` is
    ///      refunded to the vault of the holder of its position token (#3744),
    ///      as free balance (held for that token if its holder cannot be
    ///      paid). ERC-20 collateral only: NFT collateral is whole-or-nothing.
    function _closeSingleFillBorrower(LibVaipakam.Storage storage s, uint256 borrowerOfferId, uint256 reqCollateral)
        private
    {
        LibVaipakam.Offer storage B = s.offers[borrowerOfferId];
        if (LibLoanCollateral.assetType(B) != LibVaipakam.AssetType.ERC20) return;
        // #573 — after the per-fill decrement the lock equals exactly the
        // excess about to be returned, so it is released first.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(EncumbranceMutateFacet.releaseOfferPrincipalLien.selector, borrowerOfferId),
            bytes4(0)
        );
        uint256 posted = B.collateralAmountMax == 0 ? LibLoanCollateral.amount(B) : B.collateralAmountMax;
        if (posted > reqCollateral) {
            LibOfferRefund.refund(
                borrowerOfferId, LibVaultOutflow.ERC20, LibLoanCollateral.asset(B), 0, posted - reqCollateral, false
            );
        }
    }

    /// @dev Lender-side post-match accounting for a stored lender offer: the
    ///      filled amount grows, and when the leftover cannot meet its
    ///      per-match minimum (or it is fully filled) its remaining lien is
    ///      released (T-407-C #566), the dust refunded to the vault of the
    ///      holder of its position token (#3744), and it closes and leaves
    ///      the active index (#3242).
    /// @return lenderRemaining The offer's unfilled amount after the match.
    function _applyLenderFill(LibVaipakam.Storage storage s, uint256 lenderOfferId, uint256 matchAmount)
        internal
        returns (uint256 lenderRemaining)
    {
        LibVaipakam.Offer storage L = s.offers[lenderOfferId];
        L.amountFilled += matchAmount;
        lenderRemaining = L.amountMax - L.amountFilled;
        if (lenderRemaining < L.amount) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(EncumbranceMutateFacet.releaseOfferPrincipalLien.selector, lenderOfferId),
                bytes4(0)
            );
            if (lenderRemaining > 0) {
                LibOfferRefund.refund(lenderOfferId, LibVaultOutflow.ERC20, L.lendingAsset, 0, lenderRemaining, false);
            }
            L.accepted = true;
            LibMetricsHooks.onOfferAccepted(lenderOfferId);
            emit OfferClosed(
                lenderOfferId,
                lenderRemaining == 0 ? OfferCloseReason.FullyFilled : OfferCloseReason.Dust
            );
        }
    }

    /// @dev Borrower-side post-match accounting for a stored borrower offer
    ///      under partial fill (Issue #102; symmetric with the lender side):
    ///      the filled amount and collateral grow, and on dust-close its
    ///      remaining collateral lien is released (#573) and the residual
    ///      refunded (skipped for a carry-over refinance request, #595 §3.4,
    ///      which pledged no fresh collateral), it closes, leaves the active
    ///      index, and a refinance request chains into
    ///      `RefinanceFacet.refinanceLoanFromMatch` (T-092-H #549, #2349,
    ///      #3042).
    function _applyBorrowerFill(
        LibVaipakam.Storage storage s,
        uint256 borrowerOfferId,
        LibOfferMatch.MatchResult memory mr
    ) private {
        LibVaipakam.Offer storage bm = s.offers[borrowerOfferId];
        if (bm.accepted) return;
        bm.amountFilled += mr.matchAmount;
        bm.collateralAmountFilled += mr.reqCollateral;
        uint256 borrowerRemaining = bm.amountMax - bm.amountFilled;
        if (borrowerRemaining >= bm.amount) return;
        if (LibLoanCollateral.assetType(bm) == LibVaipakam.AssetType.ERC20 && !bm.refinanceCarryOver) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(EncumbranceMutateFacet.releaseOfferPrincipalLien.selector, borrowerOfferId),
                bytes4(0)
            );
            uint256 pulled = bm.collateralAmountMax == 0 ? LibLoanCollateral.amount(bm) : bm.collateralAmountMax;
            if (pulled > bm.collateralAmountFilled) {
                LibOfferRefund.refund(
                    borrowerOfferId, LibVaultOutflow.ERC20, LibLoanCollateral.asset(bm), 0, pulled - bm.collateralAmountFilled, false
                );
            }
        }
        bm.accepted = true;
        LibMetricsHooks.onOfferAccepted(borrowerOfferId);
        emit OfferClosed(
            borrowerOfferId,
            borrowerRemaining == 0 ? OfferCloseReason.FullyFilled : OfferCloseReason.Dust
        );
        if (LibRefinanceNetting.isRefinanceAccept(bm)) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    RefinanceFacet.refinanceLoanFromMatch.selector, bm.refinanceTargetLoanId, borrowerOfferId
                ),
                bytes4(0)
            );
        }
    }

    /// @dev The match event (§3.4 borrower-side post-match snapshot). A side
    ///      built in the call is named by id zero; its post-match state is the
    ///      whole fill, taken (#3851).
    function _emitMatched(
        LibVaipakam.Storage storage s,
        LibVaipakam.Offer memory L,
        LibVaipakam.Offer memory B,
        uint256 loanId,
        address matcher,
        LibOfferMatch.MatchResult memory mr,
        uint256 lenderRemaining
    ) internal {
        uint256 borrowerEffFilled = mr.matchAmount;
        bool borrowerAccepted = true;
        if (B.id != 0) {
            LibVaipakam.Offer storage bm = s.offers[B.id];
            // Pre-#102 (single-fill): `amountFilled` stays 0 when accepted;
            // the event reports the effective fill (the offer's `amount`).
            borrowerEffFilled = (s.protocolCfg.partialFillEnabled || bm.amountFilled > 0)
                ? bm.amountFilled
                : (bm.accepted ? bm.amount : 0);
            borrowerAccepted = bm.accepted;
        }
        emit OfferMatched(
            L.id,
            B.id,
            loanId,
            matcher,
            mr.matchAmount,
            mr.matchRateBps,
            lenderRemaining,
            // lifMatcherFee (event display, gross): the matcher slice of the
            // LIST-rate fee. The slice actually paid is of the fee CHARGED
            // (after the holder's discount and the invited reduction, #4226),
            // so it can be lower than this figure; `MatcherSliceSettled`
            // states the slice paid and whether it was delivered. Computed
            // at the list rate here on purpose: threading the borrower's
            // hold-tier discount into this facet inlines the discount resolver
            // and pushes OfferMatchFacet past the EIP-170 runtime-size limit,
            // and this is a convenience estimate, not the authoritative amount.
            // #3649 — the fee for the borrower offer's term (the loan's); no
            // matcher (an instant fill) takes no share.
            matcher == address(0) ? 0 : (LibInitiationFee.feeOf(mr.matchAmount, B.durationDays)
                * LibVaipakam.cfgLifMatcherFeeBps()) / LibVaipakam.BASIS_POINTS,
            borrowerEffFilled,
            borrowerAccepted
        );
    }
}
