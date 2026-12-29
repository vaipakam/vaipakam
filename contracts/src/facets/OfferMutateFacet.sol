// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibDueBy} from "../libraries/LibDueBy.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibOfferBounds} from "../libraries/LibOfferBounds.sol";
import {LibOfferShape} from "../libraries/LibOfferShape.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibCadenceAdmission} from "../libraries/LibCadenceAdmission.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OfferCreateFacet} from "./OfferCreateFacet.sol";
import {CadenceAdmissionFacet} from "./CadenceAdmissionFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {OfferBookFacet} from "./OfferBookFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";

/**
 * @title OfferMutateFacet
 * @author Vaipakam Developer Team
 * @notice #193 — in-place offer modification. Replaces the cancel +
 *         recreate two-tx flow with a single state-mutating call that
 *         changes the offer's range terms without taking the offer
 *         off-book or charging LIF (LIF is a loan-init fee, not an
 *         offer-mutation fee).
 *
 *         Hosted entry points:
 *           - `setOfferAmount(offerId, newAmount, newAmountMax)` —
 *             principal range. Lender ERC-20 path pulls / refunds the
 *             delta in `lendingAsset`. Borrower NFT-rental path pulls /
 *             refunds the prepay delta in `prepayAsset`. Other paths
 *             update storage without vault movement (no creator-side
 *             escrow is involved on those offer shapes).
 *           - `setOfferRate(offerId, newRateBps, newRateBpsMax)` —
 *             rate range. Never moves vaulted funds.
 *           - `setOfferCollateral(offerId, newCollateralAmount,
 *             newCollateralAmountMax)` — collateral range. Borrower
 *             ERC-20 path pulls / refunds the delta in `collateralAsset`.
 *             Other paths update storage without vault movement.
 *           - `modifyOffer(offerId, OfferModifyParams)` — combined
 *             atomic helper. Runs the union of invariants and the
 *             union of deltas, emits a single `OfferModified` event.
 *
 *         Invariants enforced on every entry point:
 *           - msg.sender holds the offer's position token (`NotOfferHolder`,
 *             #3744); a raise of the escrow also needs the creator
 *             (`OfferSetAsideRaiseByCreatorOnly`).
 *           - !offer.accepted (`OfferAlreadyAccepted`).
 *           - Range invariants identical to {OfferCreateFacet} so the
 *             post-mutation offer satisfies the same shape any
 *             createOffer call would have to satisfy:
 *               * amount > 0, amountMax > 0, amountMax >= amount.
 *               * interestRateBpsMax >= interestRateBps,
 *                 interestRateBpsMax <= MAX_INTEREST_BPS.
 *               * collateralAmount > 0, collateralAmountMax > 0,
 *                 collateralAmountMax >= collateralAmount.
 *               * Lender single-value collateral:
 *                 collateralAmountMax == collateralAmount.
 *           - Partial-fill bound: amountMax >= amountFilled and
 *             collateralAmountMax >= collateralAmountFilled (the
 *             portion already committed to live loans cannot be
 *             shrunk away — would orphan collateral backing real
 *             obligations).
 *           - Per-asset pause + sanctions screening on the creator.
 *
 *         Carved out into its own facet (vs. extending OfferCreateFacet)
 *         to keep the create-time surface tight under EIP-170 review
 *         and to mirror the OfferCancelFacet / OfferMatchFacet
 *         precedent of one facet per lifecycle concern.
 */
contract OfferMutateFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    // ── Events ──────────────────────────────────────────────────────

    /// @notice #193 — emitted on every offer-state mutation, whether
    ///         from one of the per-field setters or from the combined
    ///         `modifyOffer`. Carries the full post-mutation snapshot
    ///         of every field the modify surface can touch, so indexers
    ///         can update their stored offer row from a single event
    ///         without a follow-up `getOffer` view-call.
    /// @dev    The "before" snapshot is intentionally omitted — it's
    ///         recoverable from the indexer's prior `OfferCreated` /
    ///         `OfferModified` row. Keeping the payload to a single
    ///         post-image keeps the event under viaIR's emit-site
    ///         stack budget and the calldata cheap.
    /// @custom:event-category state-change/offer-mutation
    event OfferModified(
        uint256 indexed offerId,
        address indexed creator,
        uint256 amount,
        uint256 amountMax,
        uint256 interestRateBps,
        uint256 interestRateBpsMax,
        uint256 collateralAmount,
        uint256 collateralAmountMax,
        // #3719 — the integrator named at creation (address(0) = none),
        // restated so a modified offer still names its door.
        address integrator,
        // #3635 A — the market link on the rate limit after the edit.
        uint8 linkKind,
        int16 linkMarginBps,
        // #3719 / #3713 — the warnings the offer's checked rate (a lender's
        // floor, a borrower's ceiling) carries after the edit: bit 1 far
        // above the term average, bit 2 far below. Never a caller input.
        uint8 warnings,
        // #3744 — who changed it: the holder of the offer's token (or its
        // manager); `creator` stays the offer's identity.
        address by,
        // #3719 — the offer's subject, restated so an edit names its own
        // assets and term without an earlier record. One tuple, so the emit
        // stays within the stack (like OfferCreatedDetails' `fields`).
        OfferSubject subject
    );

    /// @notice #3719 — what an offer is about: its lending asset, its
    ///         collateral asset and its term in days. No edit changes them;
    ///         a due-by request's term is the whole days left to its date at
    ///         the edit (#4734), the figure the edit was checked on.
    struct OfferSubject {
        address lendingAsset;
        address collateralAsset;
        uint256 durationDays;
    }

    // ── Errors ──────────────────────────────────────────────────────

    /// Re-declared locally for ABI continuity with the other lifecycle
    /// facets (`OfferAcceptFacet`, `OfferCancelFacet`) that emit the
    /// same selector. Mutations are blocked on already-accepted offers
    /// for the same reason cancellations are: the offer's terms are
    /// load-bearing on the spawned loan, and post-hoc edits would
    /// silently change what the borrower agreed to.
    error OfferAlreadyAccepted();

    /// `offers[offerId].creator == address(0)` — the storage slot was
    /// never written or was cleared by a prior cancel. Re-declared
    /// locally for ABI continuity with `OfferAcceptFacet` /
    /// `LoanFacet` / `ProfileFacet`, all of which emit the same
    /// selector for "offer does not exist."
    error InvalidOffer();

    /// `setOfferCollateral` called on an offer shape where collateral
    /// is not a creator-side concept (today: borrower NFT-rental
    /// offers, which vault prepay in `prepayAsset` rather than
    /// collateral in `collateralAsset`). Allowing storage writes
    /// without vault movement on that shape would create a divergence
    /// between the offer's claimed collateralAmount and whatever the
    /// matching path would actually require, so we reject loud.
    error CollateralMutationUnsupportedForShape();
    /// @notice #595 §3.5 — the offer is refinance-tagged; its amount is FROZEN
    ///         to the target loan's outstanding principal while tagged (a
    ///         carry-over offer must remain a faithful refinance of exactly its
    ///         target). Cancel + re-create to retarget.
    error AmountMutationUnsupportedForShape();

    /// `setOfferAmount` would set `amountMax` below `amountFilled`, or
    /// `setOfferCollateral` would set `collateralAmountMax` below
    /// `collateralAmountFilled`. The portion already committed to live
    /// loans (partial fills) cannot be shrunk away — those loans
    /// reference this offer for their terms; collapsing the cap below
    /// what's already filled would orphan real obligations. Surfaces
    /// `(provided, alreadyFilled)` so the UI can render the floor.
    error ModifyBelowFilledFloor(uint256 provided, uint256 alreadyFilled);

    // ── Constructors / modifiers inherited from
    //    DiamondReentrancyGuard, DiamondPausable. ────────────────────

    // ════════════════════════════════════════════════════════════════
    // Public entry points
    // ════════════════════════════════════════════════════════════════

    /**
     * @notice Update the principal range (`amount` floor + `amountMax`
     *         ceiling) on an unaccepted offer the caller created.
     * @dev    Reverts: NotOfferHolder, OfferAlreadyAccepted,
     *         AmountMustBePositive, AmountMaxMustBePositive,
     *         InvalidAmountRange, ModifyBelowFilledFloor,
     *         SanctionedAddress, plus per-asset pause reverts.
     * @param  offerId       Offer to modify.
     * @param  newAmount     New floor of the principal range.
     * @param  newAmountMax  New ceiling. Must be >= `amountFilled`.
     * @param  validUntil    The caller's MANDATORY transaction deadline
     *         (#3412): changing an offer's terms is price-exposed, so a
     *         change that lands after it reverts. The same rule, and the same
     *         parameter, as every terms setter here and {createOffer}.
     */
    function setOfferAmount(
        uint256 offerId,
        uint256 newAmount,
        uint256 newAmountMax,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        _assertMutableBy(offer);
        // #595 §3.5 (ratified) — freeze the amount of a refinance-tagged offer.
        if (offer.refinanceTargetLoanId != 0) {
            revert AmountMutationUnsupportedForShape();
        }

        // Snapshot BOTH old values before the storage write — the
        // borrower NFT-rental delta path needs `oldAmount` (the prepay
        // formula's load-bearing input) and the lender ERC-20 delta
        // path needs `oldAmountMax`. Reading these after the writes
        // below would return the new values.
        uint256 oldAmount = offer.amount;
        uint256 oldAmountMax = offer.amountMax;
        _assertAmountInvariants(offer, newAmount, newAmountMax);
        // Codex round-3 P2 — re-validate the T-034 cadence threshold
        // against the NEW amount. createOffer rejects (amount, cadence)
        // pairs that violate the principal-vs-threshold rule; modify
        // must enforce the same so a creator can't post above the
        // threshold with a finer cadence and then shrink amount below
        // it while keeping the finer cadence.
        _revalidatePeriodicCadenceForAmount(offer, newAmount);
        // #3242 — the new amount meets the same value floor creation applies.
        OfferBookFacet(address(this)).requireOfferValueAdmitted(
            offer.lendingAsset, offer.assetType, newAmount
        );

        offer.amount = newAmount;
        offer.amountMax = newAmountMax;

        _assertOfferBoundsForMutate(offer);

        _settleAmountDelta(offerId, offer, oldAmount, oldAmountMax, newAmount, newAmountMax);

        _emitModified(offerId, offer, RateLinkFacet(address(this)).admitOfferRate(offerId, true, false));
    }

    /**
     * @notice Update the interest-rate range (`interestRateBps` floor +
     *         `interestRateBpsMax` ceiling) on an unaccepted offer the
     *         caller created.
     * @dev    Never moves vaulted funds — rate is metadata, not an
     *         escrow-pulled quantity. Reverts: NotOfferHolder,
     *         OfferAlreadyAccepted, InvalidRateRange,
     *         InterestRateAboveCeiling, SanctionedAddress, plus
     *         per-asset pause reverts.
     *         #3635 A / #3713 — also sets the market link on the rate
     *         limit, and refuses a new checked rate (a lender's floor, a
     *         borrower's ceiling) outside the warning band unless
     *         `rateFarFromAverageAcknowledged` is set. An edit that leaves
     *         the checked rate unchanged asks for no new flag.
     * @param  linkKind   The link (`IRateReference.LinkKind`; 0 none).
     * @param  linkMarginBps The link's signed margin; 0 without a link.
     * @param  rateFarFromAverageAcknowledged The creator's acknowledgement.
     * @param  validUntil The caller's MANDATORY transaction deadline,
     *         as {setOfferAmount}.
     */
    function setOfferRate(
        uint256 offerId,
        uint256 newRateBps,
        uint256 newRateBpsMax,
        uint8 linkKind,
        int16 linkMarginBps,
        bool rateFarFromAverageAcknowledged,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        _assertMutableBy(offer);
        _assertRateInvariants(newRateBps, newRateBpsMax);
        (, uint256 oldChecked) = RateLinkFacet(address(this)).offerCheckedRate(offerId);

        offer.interestRateBps = newRateBps;
        offer.interestRateBpsMax = newRateBpsMax;
        offer.linkKind = linkKind;
        offer.linkMarginBps = linkMarginBps;

        _emitModified(offerId, offer, _admitRate(offerId, oldChecked, rateFarFromAverageAcknowledged, true));
    }

    /**
     * @notice Update the collateral range (`collateralAmount` floor +
     *         `collateralAmountMax` ceiling) on an unaccepted offer
     *         the caller created.
     * @dev    Reverts: NotOfferHolder, OfferAlreadyAccepted,
     *         CollateralMustBePositive, CollateralAmountMaxMustBePositive,
     *         InvalidCollateralAmountRange, LenderCollateralRangeNotAllowed,
     *         CollateralMutationUnsupportedForShape, ModifyBelowFilledFloor,
     *         SanctionedAddress, plus per-asset pause reverts.
     *
     *         Borrower ERC-20 offers vault `collateralAmountMax` in
     *         `collateralAsset` at create — this path pulls / refunds
     *         the delta. Other shapes (lender ERC-20, lender NFT
     *         rental) keep storage in sync with no vault movement;
     *         borrower NFT-rental reverts `CollateralMutationUnsupportedForShape`
     *         because that shape pre-vaults prepay (in `prepayAsset`)
     *         rather than collateral.
     * @param  validUntil The caller's MANDATORY transaction deadline,
     *         as {setOfferAmount}.
     */
    function setOfferCollateral(
        uint256 offerId,
        uint256 newCollateralAmount,
        uint256 newCollateralAmountMax,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        _assertMutableBy(offer);

        uint256 oldCollateralAmountMax = offer.collateralAmountMax;
        _assertCollateralInvariants(
            offer,
            newCollateralAmount,
            newCollateralAmountMax
        );

        offer.collateralAmount = newCollateralAmount;
        offer.collateralAmountMax = newCollateralAmountMax;

        _assertOfferBoundsForMutate(offer);

        _settleCollateralDelta(
            offerId,
            offer,
            oldCollateralAmountMax,
            newCollateralAmountMax
        );

        _emitModified(offerId, offer, RateLinkFacet(address(this)).admitOfferRate(offerId, true, false));
    }

    /**
     * @notice Atomic combined modify — change any subset of the three
     *         field clusters in a single call. Carries one
     *         `OfferModified` event with the post-image of all six
     *         fields, so indexers see a single mutation instead of
     *         three.
     * @dev    Caller supplies the existing value for fields they
     *         don't intend to change (the frontend reads `getOffer`
     *         first anyway). Validates the union of per-setter
     *         invariants and settles the union of deltas. Atomic —
     *         either every change lands, or none do (the whole tx
     *         reverts on the first violation).
     * @param  validUntil The caller's MANDATORY transaction deadline,
     *         as {setOfferAmount}.
     */
    function modifyOffer(
        uint256 offerId,
        LibVaipakam.OfferModifyParams calldata params,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        _assertMutableBy(offer);

        // Snapshot every old value before writes — the delta helpers
        // and the unchanged-field short-circuits below need pre-mutation
        // reads (storage is about to change).
        uint256 oldAmount = offer.amount;
        uint256 oldAmountMax = offer.amountMax;
        uint256 oldRateBps = offer.interestRateBps;
        uint256 oldRateBpsMax = offer.interestRateBpsMax;
        uint256 oldCollateralAmount = LibLoanCollateral.amount(offer);
        uint256 oldCollateralAmountMax = offer.collateralAmountMax;

        // #193 — per-cluster idempotency. Each cluster (amount, rate,
        // collateral) is only validated + settled when the caller is
        // ACTUALLY changing that cluster's values. Skipping unchanged
        // clusters keeps `modifyOffer` usable on offer shapes where
        // one cluster is structurally non-mutable — borrower NFT-
        // rental can call `modifyOffer` to change amount + rate
        // without tripping `CollateralMutationUnsupportedForShape`,
        // and a lender shape with zero-valued collateral (legacy
        // shapes that don't satisfy today's `>0` invariant) can
        // still update amount + rate. The trade-off: a caller who
        // wants to set unchanged-but-zero collateral on a fresh
        // mutate call must use `setOfferCollateral` directly; modify
        // treats "supplied == existing" as "leave this cluster alone."

        bool amountChanged =
            params.amount != oldAmount || params.amountMax != oldAmountMax;
        bool rateChanged =
            params.interestRateBps != oldRateBps
            || params.interestRateBpsMax != oldRateBpsMax
            || params.linkKind != offer.linkKind
            || params.linkMarginBps != offer.linkMarginBps;
        (, uint256 oldChecked) = RateLinkFacet(address(this)).offerCheckedRate(offerId);
        bool collateralChanged =
            params.collateralAmount != oldCollateralAmount
            || params.collateralAmountMax != oldCollateralAmountMax;

        if (amountChanged) {
            // #595 §3.5 (ratified) — freeze the amount of a refinance-tagged
            // offer (mirror of the setOfferAmount guard).
            if (offer.refinanceTargetLoanId != 0) {
                revert AmountMutationUnsupportedForShape();
            }
            _assertAmountInvariants(offer, params.amount, params.amountMax);
            // Codex round-3 P2 — same revalidation hook as
            // `setOfferAmount`; the new amount must still satisfy the
            // (amount, cadence) compatibility rule createOffer enforces.
            _revalidatePeriodicCadenceForAmount(offer, params.amount);
            // #3242 — the new amount meets creation's value floor.
            OfferBookFacet(address(this)).requireOfferValueAdmitted(
                offer.lendingAsset, offer.assetType, params.amount
            );
        }
        if (rateChanged) {
            _assertRateInvariants(
                params.interestRateBps,
                params.interestRateBpsMax
            );
        }
        if (collateralChanged) {
            _assertCollateralInvariants(
                offer,
                params.collateralAmount,
                params.collateralAmountMax
            );
        }

        if (amountChanged) {
            offer.amount = params.amount;
            offer.amountMax = params.amountMax;
        }
        if (rateChanged) {
            offer.interestRateBps = params.interestRateBps;
            offer.interestRateBpsMax = params.interestRateBpsMax;
            offer.linkKind = params.linkKind;
            offer.linkMarginBps = params.linkMarginBps;
        }
        if (collateralChanged) {
            offer.collateralAmount = params.collateralAmount;
            offer.collateralAmountMax = params.collateralAmountMax;
        }

        // #998 S15 (#900) — re-check the floor/ceiling bound whenever a
        // fund-affecting field moved (rate-only changes can't breach it).
        if (amountChanged || collateralChanged) {
            _assertOfferBoundsForMutate(offer);
        }

        if (amountChanged) {
            _settleAmountDelta(
                offerId,
                offer,
                oldAmount,
                oldAmountMax,
                params.amount,
                params.amountMax
            );
        }
        if (collateralChanged) {
            _settleCollateralDelta(
                offerId,
                offer,
                oldCollateralAmountMax,
                params.collateralAmountMax
            );
        }

        _emitModified(
            offerId, offer, _admitRate(offerId, oldChecked, params.rateFarFromAverageAcknowledged, rateChanged)
        );
    }

    // ════════════════════════════════════════════════════════════════
    // Internal helpers

    /// @dev #998 S15 (#900) — enforce the same system-derived floor/ceiling
    ///      admission bound `createOffer` applies, so a mutate can't move a
    ///      liquid-both-legs ERC-20 offer into a shape `createOffer` would
    ///      reject (raise `amountMax` past the ceiling, drop collateral below
    ///      the floor). Reads the post-write `offer` fields. Shares the single
    ///      {LibOfferBounds} definition with create + internal-match slice.
    ///
    ///      No sale-vehicle exemption is needed here: a linked sale / offset /
    ///      refinance vehicle is already frozen from mutation by
    ///      {_assertMutableBy} (`SaleVehicleImmutable` / `OffsetVehicleImmutable`
    ///      / the refinance-freeze), so it never reaches this bound.
    function _assertOfferBoundsForMutate(
        LibVaipakam.Offer storage offer
    ) private view {
        LibOfferBounds.assertOfferBounds(
            offer.offerType == LibVaipakam.OfferType.Lender,
            offer.assetType,
            LibLoanCollateral.assetType(offer),
            offer.amountMax,
            LibLoanCollateral.amount(offer),
            offer.collateralAmountMax == 0
                ? LibLoanCollateral.amount(offer)
                : offer.collateralAmountMax,
            offer.lendingAsset,
            LibLoanCollateral.asset(offer),
            false
        );
    }
    // ════════════════════════════════════════════════════════════════

    /// @dev Common pre-mutation gate: caller must own the offer, the
    ///      offer must not be accepted, neither leg may be paused, and
    ///      the caller's address must not be sanctioned. Sanctions
    ///      screening fires here (and not in the per-setter entry)
    ///      because every mutation either moves the creator's vaulted
    ///      assets (delta path) or changes the terms a future match
    ///      would land at — both behaviours are "creator initiates a
    ///      protocol state change," which is the Tier-1 boundary in
    ///      the sanctions policy.
    function _assertMutableBy(LibVaipakam.Offer storage offer) private view {
        if (offer.creator == address(0)) revert InvalidOffer();
        LibAuth.requireOfferHolder(offer);
        if (offer.accepted) revert OfferAlreadyAccepted();
        // #3328 — a collection offer's terms are fixed; it changes only by
        // lowering its loans (`reduceCollectionLoans`) or by cancel.
        if (LibVaipakam.storageSlot().collectionOffer[offer.id].set.kind != LibVaipakam.CollateralSetKind.None) {
            revert CollectionParentNotFillable(offer.id);
        }
        // Per-asset pause: a paused leg blocks every mutation including
        // pure-storage rate changes, because resuming after a pause
        // should never surface an offer the operator wouldn't have
        // approved at resume-time.
        LibFacet.requireAssetNotPaused(offer.lendingAsset);
        LibFacet.requireAssetNotPaused(LibLoanCollateral.asset(offer));
        LibFacet.requireAssetNotPaused(offer.prepayAsset);
        // Sanctions: catches the case where a creator was clean when
        // they posted the offer but got flagged before modifying it.
        // PLT-065: an edit can widen the offer, so it asks the strict opening
        // screen; cancelling (OfferCancelFacet) stays open through an outage.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        // The offer stays a commitment to a new position, so every edit asks
        // the opening rule as posting does; cancelling asks nothing.
        LibTerms.requireMayOpen(msg.sender);
        // T-086 Round-8 (#358) §19.6 round-3.4 — parallel-sale lock.
        // When an offer has a LIVE parallel-sale Seaport listing, any
        // mutation of the 5 load-bearing fields (amount,
        // interestRateBps, collateralAsset, collateralTokenId,
        // expiresAt — all of which feed the canonical Seaport order
        // hash via OfferContext + Offer struct fields) would
        // invalidate the live order's hash invariant and let a buyer
        // race a stale-priced fill. Every mutator on this facet
        // touches at least one of those 5 fields, so the lock is
        // applied universally here. Borrower MUST call
        // `releaseParallelSaleLock(offerId)` first to non-destructively
        // unwind, then re-post after the mutation.
        if (offer.parallelSaleOrderHash != bytes32(0)) {
            revert OfferLockedByParallelSale();
        }
        // Codex round-6 P2 #5 — after a Scenario A parallel sale,
        // `markOfferConsumedBySale` clears `offer.parallelSaleOrderHash`
        // via the cleanup helper, so the lock check above no longer
        // blocks. But the offer is now in a terminal state (collateral
        // is gone in the Seaport sale, proceeds credited to borrower
        // vault). Mutating it would emit fresh `OfferModified` events
        // and let the creator change terms for an offer whose
        // collateral no longer exists. Block all mutations on consumed
        // offers — same posture as the existing `accepted` block
        // above.
        uint256 offerId = offer.id;
        if (
            offerId != 0 &&
            LibVaipakam.storageSlot().offerConsumedBySale[offerId]
        ) revert OfferAlreadyConsumedBySaleMutate();
        // #951 (redesign D4) — a linked lender-sale vehicle is immutable. Once
        // `createLoanSaleOffer` links a Borrower offer to a live loan
        // (`saleOfferToLoanId[offerId] != 0`), its economics are pinned to that
        // loan (amount == principal, zero collateral, the rate the seller listed
        // at) until a buyer accepts or the seller cancels. Letting the creator
        // lower `amount`, change the rate, or set a positive collateral after
        // linking would desync the vehicle from the live loan and corrupt the
        // accept / settlement math. See LenderSaleVehicleRedesign.md D4.
        if (
            offerId != 0 &&
            LibVaipakam.storageSlot().saleOfferToLoanId[offerId] != 0
        ) revert SaleVehicleImmutable();
        // #1001 (S3, Codex #1070) — a linked Preclose-Option-3 offset offer is
        // likewise immutable. It is pinned to the original loan it offsets
        // (amount == that loan's principal, collateral >= the loan's, a maturity
        // that can't outrun the original). `_completeOffsetImpl` settles the old
        // lender from the offer's LIVE rate/term, so a rate mutation no longer
        // undercompensates the lender — but letting the creator move the amount,
        // collateral, or maturity after linking would still desync the offset
        // vehicle from the loan it is bound to. Freeze it until accepted or
        // cancelled, same posture as the sale vehicle above.
        if (
            offerId != 0 &&
            LibVaipakam.storageSlot().offsetOfferToLoanId[offerId] != 0
        ) revert OffsetVehicleImmutable();
    }

    /// @notice Codex round-6 P2 #5 — raised when a creator attempts
    ///         to mutate an offer whose Scenario A parallel sale has
    ///         already filled. Mirrors OfferAlreadyAccepted's
    ///         posture: the offer is terminal, mutation makes no
    ///         sense.
    error OfferAlreadyConsumedBySaleMutate();
    /// @notice #951 (redesign D4) — a Borrower offer linked as a lender
    ///         position-sale vehicle (`saleOfferToLoanId[offerId] != 0`) is
    ///         immutable until accepted or cancelled; its terms are pinned to the
    ///         live loan. See LenderSaleVehicleRedesign.md.
    error SaleVehicleImmutable();
    /// @notice #1001 (S3, Codex #1070) — a Lender offer linked as a Preclose
    ///         Option-3 offset vehicle (`offsetOfferToLoanId[offerId] != 0`) is
    ///         immutable until accepted or cancelled; its terms are pinned to the
    ///         original loan it offsets.
    error OffsetVehicleImmutable();

    /// @notice T-086 Round-8 (#358) §19.6 — raised by every mutator
    ///         when a live parallel-sale Seaport listing is bound to
    ///         the offer. Borrower must release the lock first.
    error OfferLockedByParallelSale();

    /// @notice #3744 — only the offer's creator, still holding its token, may
    ///         raise the amount set aside for it (the extra is pulled into the
    ///         creator's vault). The
    ///         token's other holders may lower it, change its terms, or
    ///         cancel it.
    error OfferSetAsideRaiseByCreatorOnly();

    /// @dev #2749 — the offer-shape rules are {LibOfferShape}'s, the same
    ///      definition `createOffer` applies, so the edited offer satisfies
    ///      every create-time shape rule by construction. Before, this helper
    ///      kept its own copy and never read `fillMode`: an all-or-nothing
    ///      offer could be edited from 1000/1000 to 1/1000, a match for 1 then
    ///      passed the AON gate (which compares against `amount`), and the
    ///      rest of the vaulted principal was stranded until cancel.
    function _assertAmountInvariants(
        LibVaipakam.Offer storage offer,
        uint256 newAmount,
        uint256 newAmountMax
    ) private view {
        LibOfferShape.assertAmount(
            offer.assetType, offer.fillMode, newAmount, newAmountMax
        );
        LibOfferShape.assertRentalQuantity(offer.assetType, offer.quantity);
        // Modify-specific bound: the new ceiling cannot fall below the
        // portion already committed to live loans. Without this, a
        // creator could shrink amountMax to amountFilled-1 and the
        // remaining open-loan exposure would exceed the offer's
        // stated cap — a divergence the matching path's
        // `lenderRemaining = amountMax - amountFilled` computation
        // would underflow on.
        if (newAmountMax < offer.amountFilled) {
            revert ModifyBelowFilledFloor(newAmountMax, offer.amountFilled);
        }
    }

    function _assertRateInvariants(
        uint256 newRateBps,
        uint256 newRateBpsMax
    ) private pure {
        LibOfferShape.assertRate(newRateBps, newRateBpsMax);
    }

    /// @dev Borrower NFT-rental offers have no creator-side collateral
    ///      escrow (the prepay sits in `prepayAsset` and travels with
    ///      `setOfferAmount`, not this setter), so this path must
    ///      reject mutations rather than let storage drift away from
    ///      the actual escrow.
    function _assertCollateralInvariants(
        LibVaipakam.Offer storage offer,
        uint256 newCollateralAmount,
        uint256 newCollateralAmountMax
    ) private view {
        // #576 Codex P2 — freeze collateral on a refinance-tagged offer.
        // Such an offer's collateral is pinned to the targeted loan's
        // (RefinanceFacet + LibAutoRefinanceCheck.validate enforce exact
        // identity), and the create-time deposit decision
        // (`LibAutoRefinanceCheck.isCarryOver`) is computed FROM these very
        // fields: a carry-over offer vaults NO collateral batch. Allowing a
        // post-create collateral mutation would silently desync that decision
        // from the physical vault — a mutated offer that flips carry-over
        // on/off would later try to refund/withdraw/settle a batch that was
        // never deposited (or skip refunding one that was). Both mutation
        // entry points (`setOfferCollateral`, `modifyOffer`) route their
        // collateral cluster through here, so blocking it here freezes
        // `isCarryOver`'s inputs for the offer's whole life. Amount/rate
        // mutation stays allowed (those don't feed the deposit decision); a
        // borrower who needs different collateral cancels and re-posts.
        if (offer.refinanceTargetLoanId != 0) {
            revert CollateralMutationUnsupportedForShape();
        }
        if (
            offer.offerType == LibVaipakam.OfferType.Borrower
            && offer.assetType != LibVaipakam.AssetType.ERC20
        ) {
            revert CollateralMutationUnsupportedForShape();
        }

        // #2729 / #2749 — the collateral-range rules are {LibOfferShape}'s,
        // shared with create. An edit is never the lender-sale vehicle (that
        // offer is frozen by {_assertMutableBy}), so it gets no zero-collateral
        // exception: an ERC-20 loan against ERC-20 collateral keeps a positive
        // floor and ceiling through every edit, and a rental keeps naming no
        // collateral (#2949).
        LibOfferShape.assertCollateral(
            offer.offerType,
            offer.assetType,
            LibLoanCollateral.asset(offer),
            LibLoanCollateral.assetType(offer),
            newCollateralAmount,
            newCollateralAmountMax,
            LibLoanCollateral.tokenId(offer),
            LibLoanCollateral.quantity(offer),
            false
        );

        // Modify-specific bound on the partial-filled portion (only
        // borrower offers track collateralAmountFilled today). Same
        // rationale as the amount-floor: collapsing the cap below
        // what's backing live loans would orphan real obligations.
        if (
            offer.offerType == LibVaipakam.OfferType.Borrower
            && newCollateralAmountMax < offer.collateralAmountFilled
        ) {
            revert ModifyBelowFilledFloor(
                newCollateralAmountMax,
                offer.collateralAmountFilled
            );
        }
    }

    /// @dev Move the principal-side delta in or out of the creator's
    ///      vault. Only fires when the offer's pre-vault shape
    ///      actually depends on `amountMax` (lender ERC-20 path) OR
    ///      on `amount` via the derived prepay (borrower NFT-rental
    ///      path); other shapes don't pre-vault anything keyed on
    ///      either field, so a no-op is correct.
    /// @param  offer          Storage pointer.
    /// @param  oldAmount      Pre-mutation `amount` (load-bearing for
    ///                        the borrower-NFT-rental prepay delta).
    /// @param  oldAmountMax   Pre-mutation `amountMax` (load-bearing
    ///                        for the lender-ERC-20 principal delta).
    /// @param  newAmount      Post-mutation `amount`.
    /// @param  newAmountMax   Post-mutation `amountMax`.
    function _settleAmountDelta(
        uint256 offerId,
        LibVaipakam.Offer storage offer,
        uint256 oldAmount,
        uint256 oldAmountMax,
        uint256 newAmount,
        uint256 newAmountMax
    ) private {
        if (
            offer.offerType == LibVaipakam.OfferType.Lender
            && offer.assetType == LibVaipakam.AssetType.ERC20
        ) {
            // Lender ERC-20: pre-vault is exactly `amountMax` in
            // `lendingAsset`, so the delta is the simple difference.
            if (newAmountMax != oldAmountMax) {
                // T-407-C (#566) — keep the offer-principal lock in step
                // with the principal moving in / out of the creator's
                // vault. The lock delta equals the principal delta
                // exactly. On a SHRINK the refund withdraw below would
                // otherwise be blocked by its own still-active lock, so
                // the lock is dropped FIRST; on a GROW the deposit lands
                // before the lock widens (a deposit never touches the
                // withdraw chokepoint, so order there is cosmetic).
                if (newAmountMax < oldAmountMax) {
                    LibFacet.crossFacetCall(
                        abi.encodeWithSelector(
                            EncumbranceMutateFacet.decrementOfferPrincipalLien.selector,
                            offerId,
                            oldAmountMax - newAmountMax
                        ),
                        bytes4(0)
                    );
                    _pullOrRefundErc20(offerId, offer, offer.lendingAsset, oldAmountMax, newAmountMax);
                } else {
                    _pullOrRefundErc20(offerId, offer, offer.lendingAsset, oldAmountMax, newAmountMax);
                    LibFacet.crossFacetCall(
                        abi.encodeWithSelector(
                            EncumbranceMutateFacet.incrementOfferPrincipalLien.selector,
                            offerId,
                            newAmountMax - oldAmountMax
                        ),
                        bytes4(0)
                    );
                }
            }
            return;
        }

        if (
            offer.offerType == LibVaipakam.OfferType.Borrower
            && (
                offer.assetType == LibVaipakam.AssetType.ERC721
                || offer.assetType == LibVaipakam.AssetType.ERC1155
            )
        ) {
            // Borrower NFT-rental: pre-vault is the rental prepay
            // computed from `amount × durationDays × (1 + bufferBps)`.
            // `amountMax` doesn't enter the prepay formula on this
            // shape (NFT rentals are structurally single-value, see
            // `_pullCreatorAssetsClassic`); `amount` is what moves
            // the prepay. Re-derive both sides using the offer's
            // `durationDays` (immutable per #193's scope).
            // #1193 (Pass-2 D3) — both sides of the diff use the offer's
            // create-time buffer snapshot (`rentalBufferBpsAtCreate`), not live
            // config. The buffer RATE is fixed at create; modify only changes
            // `amount`, so re-deriving `oldPrepay` at the snapshot reflects what
            // was actually vaulted and `newPrepay` re-vaults at the same rate —
            // keeping the vault total at `newAmount × durationDays × (1 +
            // snapshotBps)` for a later cancel refund to match exactly. (This
            // closes the governance-retune skew the prior comment flagged.)
            if (newAmount != oldAmount) {
                uint256 bufBps = LibVaipakam.effectiveRentalBufferBps(offer);
                uint256 oldPrepay = _nftRentalPrepayTotal(oldAmount, offer.durationDays, bufBps);
                uint256 newPrepay = _nftRentalPrepayTotal(newAmount, offer.durationDays, bufBps);
                // The offer's lien follows its prepayment: lowered before a
                // refund leaves, raised after an addition arrives.
                if (newPrepay < oldPrepay) {
                    LibFacet.crossFacetCall(
                        abi.encodeWithSelector(
                            EncumbranceMutateFacet.decrementOfferPrincipalLien.selector, offerId, oldPrepay - newPrepay
                        ),
                        bytes4(0)
                    );
                }
                _pullOrRefundErc20(offerId, offer, offer.prepayAsset, oldPrepay, newPrepay);
                if (newPrepay > oldPrepay) {
                    LibFacet.crossFacetCall(
                        abi.encodeWithSelector(
                            EncumbranceMutateFacet.incrementOfferPrincipalLien.selector, offerId, newPrepay - oldPrepay
                        ),
                        bytes4(0)
                    );
                }
            }
            return;
        }

        // All other shapes (lender NFT rental, borrower ERC-20) have
        // no creator-side principal escrow keyed on `amount` /
        // `amountMax`, so updating storage alone is correct.
    }

    /// @dev Borrower ERC-20 path: pre-vault was `collateralAmountMax`
    ///      in `collateralAsset`. Delta math is the simple diff.
    function _settleCollateralDelta(
        uint256 offerId,
        LibVaipakam.Offer storage offer,
        uint256 oldCollateralAmountMax,
        uint256 newCollateralAmountMax
    ) private {
        if (newCollateralAmountMax == oldCollateralAmountMax) return; // idempotent

        if (
            offer.offerType == LibVaipakam.OfferType.Borrower
            && offer.assetType == LibVaipakam.AssetType.ERC20
            && LibLoanCollateral.assetType(offer) == LibVaipakam.AssetType.ERC20
        ) {
            // #573 — keep the offer-collateral lock (the borrower-side
            // creator escrow) in step with the collateral moving in / out
            // of the vault, ordered so a SHRINK's refund isn't blocked by
            // its own still-active lock (symmetric to `_settleAmountDelta`'s
            // principal-lock handling). On a GROW the deposit lands before
            // the lock widens (a deposit never hits the withdraw guard).
            if (newCollateralAmountMax < oldCollateralAmountMax) {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.decrementOfferPrincipalLien.selector,
                        offerId,
                        oldCollateralAmountMax - newCollateralAmountMax
                    ),
                    bytes4(0)
                );
                _pullOrRefundErc20(
                    offerId,
                    offer,
                    LibLoanCollateral.asset(offer),
                    oldCollateralAmountMax,
                    newCollateralAmountMax
                );
            } else {
                _pullOrRefundErc20(
                    offerId,
                    offer,
                    LibLoanCollateral.asset(offer),
                    oldCollateralAmountMax,
                    newCollateralAmountMax
                );
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.incrementOfferPrincipalLien.selector,
                        offerId,
                        newCollateralAmountMax - oldCollateralAmountMax
                    ),
                    bytes4(0)
                );
            }
        }
        // Other shapes: no creator-side collateral escrow keyed on
        // `collateralAmountMax`, so storage-only update is correct.
    }

    /// @dev Generic ERC-20 vault delta on the offer's escrow, which sits in
    ///      the CREATOR's vault. A raise pulls the difference from the
    ///      creator's wallet into that vault, so only the creator, still
    ///      holding the offer's token, may raise it (#3744: anyone else
    ///      would be funding someone else's vault). It is the creator's own
    ///      money entering their own vault, so it runs the checks a fresh
    ///      post's does ({VaultFactoryFacet.vaultDepositERC20}). A cut returns the
    ///      difference to the vault of whoever holds the offer's token now,
    ///      as free balance ({LibOfferRefund}: held for the token when that
    ///      vault cannot be paid), the same rule a cancel follows.
    function _pullOrRefundErc20(
        uint256 offerId,
        LibVaipakam.Offer storage offer,
        address token,
        uint256 oldAmount,
        uint256 newAmount
    ) private {
        if (newAmount > oldAmount) {
            if (msg.sender != offer.creator) revert OfferSetAsideRaiseByCreatorOnly();
            LibFacet.crossFacetCall(
                abi.encodeCall(VaultFactoryFacet.vaultDepositERC20, (msg.sender, token, newAmount - oldAmount)),
                VaultDepositFailed.selector
            );
        } else {
            LibOfferRefund.refund(offerId, LibVaultOutflow.ERC20, token, 0, oldAmount - newAmount, true);
        }
    }

    /// @dev Codex round-3 P2 — re-admit the offer's periodic-interest cadence
    ///      against the post-mutation `amount`. Without this, a creator could
    ///      open an offer above the `minPrincipalForFinerCadence` threshold
    ///      with a finer cadence (e.g. Monthly), then shrink `amount` via
    ///      `setOfferAmount` or `modifyOffer` below the threshold while
    ///      keeping Monthly — a state `createOffer` rejects with
    ///      `CadenceNotAllowed`. #3009 — the check is the shared rule
    ///      ({LibCadenceAdmission}) read whole, not a copy of its threshold
    ///      rows: with the switch off a non-`None` cadence is refused here as
    ///      at create (`PeriodicInterestDisabled`), and a multi-year `None`
    ///      offer passes wherever the `Annual` floor does not bind.
    function _revalidatePeriodicCadenceForAmount(
        LibVaipakam.Offer storage offer,
        uint256 newAmount
    ) private view {
        // #3009 — the new amount is re-admitted by the one rule offer
        // creation applies ({LibCadenceAdmission}, through the same self-call
        // to CadenceAdmissionFacet), against the liquidity
        // classes the offer recorded at creation. Only the amount moves, so
        // only the threshold rows can change their answer while the switch
        // and the legs stand as they were; but the rule is read whole, so a
        // mutation can never admit what a create on the same terms would
        // refuse. A due-by request is asked on the term a fill takes now
        // (#4734), the figure its loan's own cadence check reads.
        CadenceAdmissionFacet(address(this)).requireCadenceAdmitted(
            LibCadenceAdmission.Terms({
                lendingAsset: offer.lendingAsset,
                amount: newAmount,
                durationDays: LibDueBy.term(offer.durationDays, offer.dueBy),
                cadence: offer.periodicInterestCadence,
                assetType: offer.assetType,
                collateralAssetType: LibLoanCollateral.assetType(offer),
                principalLiquidity: offer.principalLiquidity,
                collateralLiquidity: offer.collateralLiquidity
            })
        );
    }

    /// @dev Rental prepay total = amount × days + (amount × days ×
    ///      rentalBufferBps / BASIS_POINTS). Mirrors the helper in
    ///      `OfferCreateFacet._nftRentalPrepayTotal` so create + modify
    ///      share the formula.
    function _nftRentalPrepayTotal(
        uint256 amount,
        uint256 durationDays,
        uint256 bufferBps
    ) private pure returns (uint256) {
        uint256 prepayAmount = amount * durationDays;
        uint256 buffer = (prepayAmount * bufferBps) / LibVaipakam.BASIS_POINTS;
        return prepayAmount + buffer;
    }

    /// @dev #3635 A / #3713 — admits the offer's rate terms after an edit
    ///      through their one host: the link when this edit wrote it, and
    ///      the band check on the checked rate, which asks for the
    ///      acknowledgement only when the edit changed that rate. Returns the
    ///      warnings mask `OfferModified` states.
    function _admitRate(uint256 offerId, uint256 oldChecked, bool acknowledged, bool linkWritten)
        private
        view
        returns (uint8)
    {
        (, uint256 newChecked) = RateLinkFacet(address(this)).offerCheckedRate(offerId);
        return RateLinkFacet(address(this)).admitOfferRate(
            offerId, acknowledged || newChecked == oldChecked, linkWritten
        );
    }

    /// @dev Emit the post-image snapshot in a single helper so the
    ///      three per-setter entries + the combined `modifyOffer` all
    ///      lay down identical events. Indexers filter by topic0.
    ///      `warnings` is the mask the offer's checked rate carries after
    ///      the edit.
    function _emitModified(uint256 offerId, LibVaipakam.Offer storage offer, uint8 warnings) private {
        // #3443 — the terms changed now, so the offer fills again only once
        // the new terms have stood the minimum age.
        LibTiming.stampOfferTerms(offer);
        // #3413 — the offer's terms changed: its token cools down, so a sale
        // of the offer position cannot fill against terms changed just before.
        LibPositionNFT.markOfferValueOut(offerId);
        emit OfferModified(
            offerId,
            offer.creator,
            offer.amount,
            offer.amountMax,
            offer.interestRateBps,
            offer.interestRateBpsMax,
            LibLoanCollateral.amount(offer),
            offer.collateralAmountMax,
            offer.integrator,
            offer.linkKind,
            offer.linkMarginBps,
            warnings,
            msg.sender,
            OfferSubject(
                offer.lendingAsset, LibLoanCollateral.asset(offer), LibDueBy.term(offer.durationDays, offer.dueBy)
            )
        );
    }
}
