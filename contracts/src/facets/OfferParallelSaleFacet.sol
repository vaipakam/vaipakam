// src/facets/OfferParallelSaleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OfferAcceptFacet} from "./OfferAcceptFacet.sol";
import {LibListingEscrow} from "../libraries/LibListingEscrow.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../libraries/LibGraceSchedule.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibPrepayOrder} from "../libraries/LibPrepayOrder.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {IOfferListingHost, LibOfferListing} from "../libraries/LibOfferListing.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibPrepayListingWiring} from "../libraries/LibPrepayListingWiring.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IListingExecutorRecorder} from "../seaport/IListingExecutorRecorder.sol";
import {VaipakamVaultImplementation} from "../VaipakamVaultImplementation.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {
    FeeLeg,
    MAX_FEE_LEGS,
    OfferContext,
    PREPAY_MODE_PRE_LOAN_FIXED_PRICE,
    GTC_SEAPORT_END_TIME
} from "../seaport/PrepayTypes.sol";

/**
 * @title OfferParallelSaleFacet
 * @author Vaipakam Developer Team
 * @notice T-086 Round-8 (#358) — borrow-OR-sell parallel-sale entry
 *         points (§19.5 + §19.7f). Pulled into its own facet for two
 *         reasons:
 *           1. EIP-170 headroom — the alternative (mounting these on
 *              `OfferCreateFacet`) overflowed solc's viaIR optimizer's
 *              internal jump-table reservation (the "Tag too large for
 *              reserved space" ICE class).
 *           2. Topology consistency with the existing per-loan prepay
 *              facets (`NFTPrepayListingFacet` / `NFTPrepayAutoListFacet`
 *              / `NFTPrepayListingAtomicFacet`) — the parallel-sale
 *              surface is the offer-keyed mirror of those.
 * @dev   Part of the Diamond Standard (EIP-2535). Reentrancy-guarded,
 *        pausable. Selectors are added to `_getOfferParallelSaleSelectors`
 *        in `DeployDiamond.s.sol` + the matching helper getter in
 *        `HelperTest.sol`.
 */
contract OfferParallelSaleFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors,
    IOfferListingHost
{
    // ─── Events ────────────────────────────────────────────────────────

    /// @notice §19.5 — emitted when the borrower posts a parallel-sale
    ///         (pre-loan) Seaport listing for their open offer.
    ///         Indexer breadcrumb so the dapp can publish the order
    ///         JSON to OpenSea's `v2/orders` endpoint + render the
    ///         "this offer has a parallel OpenSea listing live at floor
    ///         $X" banner.
    /// @param  borrower The holder of the offer's token, who posted it.
    /// @custom:event-category state-change/offer-mutation
    event PostParallelSaleListing(
        uint96 indexed offerId,
        address indexed borrower,
        bytes32 indexed orderHash,
        uint256 askPrice,
        address executor,
        address conduit,
        bytes32 conduitKey,
        uint256 salt,
        FeeLeg[] feeLegs
    );

    /// @notice §19.7f — an offer's collateral sale listing was ended by
    ///         {releaseParallelSaleLock}; the offer, and any loan opened from
    ///         it, stays as it is.
    /// @param  borrower The holder of the position the listing was on (the
    ///                  offer's token, or the loan's borrower token), whoever
    ///                  sent the call.
    /// @custom:event-category state-change/offer-mutation
    event ParallelSaleLockReleased(uint96 indexed offerId, address indexed borrower);

    /// @notice #2735 — a parallel-sale lock was released but the follow-on
    ///         consolidation of the borrower side to the current holder did
    ///         not complete (`reason` is its revert data). The release stands:
    ///         cancelling a listing must never depend on a collateral move.
    ///         Nothing is lost; the holder can run the same move later with
    ///         `ConsolidationFacet.consolidateCollateralToHolder(loanId)`.
    /// @custom:event-category informational/settlement
    event ParallelSaleReleaseConsolidationDeferred(
        uint96 indexed offerId,
        uint256 indexed loanId,
        bytes reason
    );

    /// @notice #1144 (S10 Invariant B) — emitted by `syncPrepaySaleOffer`. When
    ///         `flaggedFound` is true, at least one live consideration recipient
    ///         (a fee-leg recipient, or — for an accepted-offer Scenario B — a live
    ///         position holder the settlement pays) was sanctions-flagged, was
    ///         registered in `sanctionsConfirmedFlagged`, and the offer-keyed
    ///         listing was cancelled. When false the listing is untouched.
    /// @custom:event-category state-change/offer-mutation
    event PrepaySaleOfferSynced(
        uint96 indexed offerId,
        address indexed caller,
        bool flaggedFound
    );

    // ─── Errors ────────────────────────────────────────────────────────
    //
    // `NotOfferCreator()` inherits from IVaipakamErrors (parameterless,
    // same shape OfferCreateFacet uses for its creator-only paths).

    error ParallelSaleNotEnabled(uint96 offerId);

    /// @notice #1144 — `syncPrepaySaleOffer` was called for an offer with no live
    ///         offer-keyed parallel-sale listing (`offerPrepayListingOrderHash == 0`).
    error ParallelSaleListingNotFound(uint96 offerId);
    /// @notice T-086 Round-8 (#358) Codex round-2 P1 #3 — raised when
    ///         `s.cfgPrepayListingEnabled` is false at post time.
    ///         Mirrors `NFTPrepayListingFacet.PrepayListingDisabled`.
    error PrepayListingDisabled();
    /// @notice T-086 Round-8 (#358) Codex round-3 P2 #3 — raised when
    ///         `askPrice > type(uint192).max`. Mirrors the loan-keyed
    ///         executor's `AskPriceOverflow` guard.
    error AskPriceOverflow(uint256 askPrice);
    /// @notice T-086 Round-8 (#358) Codex round-4 P1 #2 — raised when
    ///         `postParallelSaleListing` is called against an offer
    ///         that already had at least one partial fill via
    ///         `OfferMatchFacet.matchOffers`. The partial-fill model
    ///         creates multiple loans against a single offer's
    ///         collateral, which the `s.offerIdToLoanId[offerId]`
    ///         single-loan lookup my split-on-fill path uses cannot
    ///         disambiguate. Catastrophic if allowed; explicitly
    ///         rejected here.
    error ParallelSalePartialFillConflict(uint96 offerId);
    /// @notice T-086 Round-8 (#358) Codex round-4 P1 #2 — raised when
    ///         `postParallelSaleListing` is called against an offer
    ///         whose `fillMode` is `Partial`. Same root cause as
    ///         {ParallelSalePartialFillConflict} but caught BEFORE
    ///         any partial fill has happened so the borrower can
    ///         switch to `Aon` (all-or-nothing) or `Ioc` (immediate-
    ///         or-cancel) on a fresh offer if they want parallel-sale.
    error ParallelSaleRequiresSingleFill(uint96 offerId);
    /// @notice Codex round-6 P2 #3 — raised when a fee leg's
    ///         recipient is address(0). Would route fees to the burn
    ///         address otherwise.
    error FeeLegZeroRecipient(uint256 index);
    /// @notice Codex round-6 P2 #3 — raised when a fee leg's
    ///         startAmount is zero. Mirrors the loan-keyed
    ///         FeeLegZeroAmount enforcement (which fires at fill time;
    ///         this fires at create time so the borrower fails fast).
    error FeeLegZeroAmountAtCreate(uint256 index);
    /// @notice Codex round-6 P2 #3 — raised when a fee leg's
    ///         startAmount != endAmount. v1 is fixed-price only per
    ///         §19.11; Dutch decay is §19.11 out-of-scope.
    error FeeLegNotFixedPrice(uint256 index);
    error ParallelSaleListingAlreadyPosted(uint96 offerId, bytes32 existingOrderHash);
    error OfferTerminal(uint96 offerId); // accepted / cancelled / consumed-by-sale
    error UnsupportedCollateralForParallelSale(LibVaipakam.AssetType collateralType);
    error UnsupportedPrincipalForParallelSale(LibVaipakam.AssetType principalType);
    error AskBelowPreLoanFloor(uint96 offerId, uint256 askPrice, uint256 minAsk);
    error PrepayListingBufferNotConfigured();
    error AutoListExecutorNotSet();
    error AutoListConduitNotConfigured();
    error FeeLegsExceedCap(uint256 supplied, uint256 cap);
    error VaultNotDeployed(address borrower);

    // ─── Internal stack-relief struct ──────────────────────────────────

    /// @dev Bundles intermediate locals into a single memory slot so
    ///      viaIR's stack scheduler can route them as one slot rather
    ///      than 5 separate ones.
    struct _PostLocals {
        address vaultAddr;
        address executor;
        address conduit;
        uint256 salt;
        uint64 endTime;
    }

    // ─── Public entry points ───────────────────────────────────────────

    /// @notice §19.3 + §19.5 — borrower-only opt-in to expose the
    ///         offer's collateral NFT for sale on OpenSea (or
    ///         Seaport-conformant) in parallel to the offer being open
    ///         for lender acceptance. Whichever path fires first
    ///         (lender-accept vs buyer-fill) wins; the other is
    ///         structurally blocked.
    /// @dev    Gated on `offer.creator == msg.sender`. The offer must
    ///         have been created with `allowsParallelSale == true` and
    ///         not be in a terminal state (`!accepted`, `!offerCancelled`,
    ///         `!offerConsumedBySale`) and not already have a live
    ///         parallel-sale binding.
    ///
    ///         Pre-loan floor: the most the live floor
    ///         (`LibCollateralSettlement.liveFloor` = principal + interest
    ///         + late fee) can reach before the grace boundary if a lender
    ///         accepts first, grossed up by the listing buffer:
    ///           `floor = (principal + worstCaseInterest + maxLateFee)
    ///                    × (10000 + cfgPrepayListingBufferBps) / 10000`
    ///         where `worstCaseInterest` is pro-rata at the offer's highest
    ///         acceptable rate over `durationDays + grace`, and `maxLateFee`
    ///         is the late fee at the grace boundary (#2740). The treasury
    ///         share is a cut of that interest, so it needs no addend.
    ///
    ///         Fee-aware: the per-leg fee schedule lifts the floor by
    ///         `sum(feeLegs.startAmount)`; comparison runs against the
    ///         fee-inclusive minimum.
    /// @param  offerId    Offer to attach the parallel-sale listing to.
    /// @param  askPrice   Borrower's listing ask (≥ pre-loan floor).
    /// @param  conduitKey Seaport conduit key the listing routes through.
    /// @param  feeLegs    Seller-baked OpenSea / creator fee schedule
    ///                    (hashed into the canonical order — round-3.2
    ///                    against Codex round-3.2 P2 #5 line 4759).
    /// @return orderHash  Canonical Seaport orderHash; the dapp uses
    ///                    this to publish the order JSON to OpenSea.
    function postParallelSaleListing(
        uint96 offerId,
        uint256 askPrice,
        bytes32 conduitKey,
        FeeLeg[] calldata feeLegs
    ) external nonReentrant whenNotPaused returns (bytes32 orderHash) {
        // #921 item 2 (sanctions sweep) — Tier-1 gate, mirroring the structurally
        // identical per-loan siblings (`NFTPrepayListingFacet.postPrepayListing`
        // et al., which screen both here). Posting a parallel-sale listing stages
        // the offer's collateral for sale with a seller-baked fee schedule, i.e. a
        // value-flow entry point. `createOffer` screened the creator at creation,
        // but a wallet flagged AFTERWARDS could otherwise list here; and the
        // fee-leg recipients must be screened so sale proceeds can't be routed to
        // a sanctioned address. (Caller == the offer creator, enforced inside
        // `_validatePostParallelSale`.)
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibPrepayListingWiring.assertListingAuthorized(msg.sender, feeLegs);
        // A listing whose position moved is ended here, so the holder's own
        // starts clean; a live one refuses below.
        LibOfferListing.endUnlessLive(offerId);
        _validatePostParallelSale(offerId, askPrice, conduitKey, feeLegs);

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[uint256(offerId)];

        _PostLocals memory loc;
        loc.vaultAddr = s.userVaipakamVaults[offer.creator];
        loc.executor = s.collateralListingExecutor;
        loc.conduit = LibPrepayOrder.resolveConduit(
            IListingExecutorRecorder(loc.executor).seaport(),
            conduitKey
        );
        if (!IListingExecutorRecorder(loc.executor).approvedConduits(loc.conduit)) {
            revert AutoListConduitNotConfigured();
        }

        // Per-offer nonce-mixed salt defeats same-block sale + recreate
        // collisions (§19.10 Q3 — round-3.2 against Raja P3 #2).
        uint64 nonce = s.parallelSaleNonce[offerId];
        s.parallelSaleNonce[offerId] = nonce + 1;
        loc.salt = uint256(keccak256(
            abi.encode(offerId, block.timestamp, msg.sender, nonce)
        ));

        // GTC offer expiry handling per §19.6 round-3.2 + round-3.7:
        // `offer.expiresAt == 0` is the GTC sentinel on the diamond's
        // side; map to `block.timestamp + GTC_SEAPORT_END_TIME` so
        // Seaport's `endTime` is finite far-future-bound.
        loc.endTime = offer.expiresAt == 0
            ? uint64(block.timestamp) + GTC_SEAPORT_END_TIME
            : offer.expiresAt;

        orderHash = _recordAndWireOfferOrder(
            offer, offerId, askPrice, conduitKey, feeLegs, loc
        );

        emit PostParallelSaleListing(
            offerId,
            msg.sender, // the offer token's holder ({LibAuth.requireOfferHolder})
            orderHash,
            askPrice,
            loc.executor,
            loc.conduit,
            conduitKey,
            loc.salt,
            feeLegs
        );
    }

    /// @notice §19.7f — end the parallel-sale listing: a live one by its
    ///         seller, one whose position moved by anyone. Clears the executor + vault
    ///         bindings + the 3 diamond mirror slots WITHOUT touching
    ///         `offerCancelled` / `accepted` / `offerConsumedBySale`
    ///         (the offer itself stays alive — only the parallel-sale
    ///         binding is unwound).
    /// @dev    Added round-3.4 against Codex round-3 P2 line 4892 — to
    ///         give the borrower a non-destructive option to repair a
    ///         stale floor input (e.g. when mutating one of the 5
    ///         load-bearing OfferMutateFacet-locked fields) without
    ///         abandoning the offer's accumulated discovery (age +
    ///         lender views + indexer state).
    ///
    ///         Idempotent: calling on an offer without a live parallel-
    ///         sale binding is a no-op (LibPrepayCleanup.clearOfferListing
    ///         early-returns when `s.offerPrepayListingOrderHash[offerId] == 0`).
    function releaseParallelSaleLock(uint96 offerId)
        external
        nonReentrant
        whenNotPaused
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        // A live listing is its seller's to end: the manager of the wallet
        // holding the position it stands on, the offer's token before a loan
        // and the borrower's after ({LibOfferListing}). One whose position has
        // moved, closed or been replaced sells nothing, and anyone may end it.
        (uint256 tokenId,) = LibOfferListing.positionOf(offerId);
        address holder = tokenId == 0 ? address(0) : LibPositionNFT.holderOrZero(tokenId);
        if (s.offerPrepayListingOrderHash[offerId] == bytes32(0) || LibOfferListing.isLive(offerId)) {
            if (holder == address(0) || LibProtectedAccount.manager(holder) != msg.sender) revert NotOfferHolder();
        }

        // Nothing is listed, so nothing is released: no record of a release
        // that did not happen, and no collateral moved on its account.
        if (s.offerPrepayListingOrderHash[offerId] == bytes32(0)) return;

        LibPrepayCleanup.clearOfferListing(offerId);

        // #656b (#594) — AFTER clearing the offer-keyed listing lock (so the
        // borrower side is no longer `_isExcludedLive`-excluded by the
        // `offerPrepayListingOrderHash`), consolidate that side to the current
        // holder if the offer has become a loan. Re-anchors the position +
        // moves the collateral to the holder's vault so the lien/reward/VPFI
        // follow it instead of locking out under the (now-cleared) listing.
        // No-op when no loan yet (pre-acceptance) or the loan is terminal
        // (`consolidateToHolder` status-gate). Cross-facet eager entry (Tier2
        // skip-not-block).
        //
        // #2735 — BEST-EFFORT here, unlike the listing-CREATION paths (which
        // must consolidate first, because the listing binds the holder's
        // vault). A release is the holder withdrawing exposure: if the move
        // reverts (a vault withdrawal, a non-standard NFT transfer), a
        // bubbling call would roll the clear back with it and leave the
        // collateral listed against a stale fill. So a failed move is
        // recorded and the release stands. Safe to swallow because
        // nothing is lost: whoever calls, a failed move leaves the collateral
        // where it was under its lien, and the same move stays
        // available standalone (`consolidateCollateralToHolder`) now that the
        // listing no longer excludes it.
        uint256 saleLoanId = s.offerIdToLoanId[uint256(offerId)];
        if (saleLoanId != 0) {
            (bool moved, bytes memory reason) = address(this).call(
                abi.encodeWithSelector(
                    ConsolidationFacet.eagerConsolidateToHolder.selector,
                    saleLoanId,
                    /* isLenderSide */ false
                )
            );
            if (!moved) {
                emit ParallelSaleReleaseConsolidationDeferred(offerId, saleLoanId, reason);
            }
        }

        emit ParallelSaleLockReleased(offerId, holder);
    }

    /// @notice A loan opened from `offerId`, which has a listing recorded: a
    ///         live listing moves to the loan's borrower token, and one that is
    ///         not live ends here ({LibOfferListing.bindToLoan}).
    /// @dev    Diamond-only: `LoanFacet` calls it once the loan's position
    ///         tokens are recorded, and only for an offer with a listing.
    function bindOfferListingToLoan(uint96 offerId, uint256 loanId) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibOfferListing.bindToLoan(offerId, loanId);
    }

    /// @inheritdoc IOfferListingHost
    /// @dev    Diamond-only: a consolidation of the loan's borrower side calls
    ///         it when a listing is recorded ({LibConsolidation}).
    function endOfferListingUnlessLive(uint96 offerId) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibOfferListing.endUnlessLive(offerId);
    }

    /// @notice An offer's collateral sale listing as it stands.
    /// @return orderHash The recorded order (0 = no listing).
    /// @return live      Whether it still stands: the position it was posted
    ///                   for has not moved, closed or been replaced, and its
    ///                   holder has not been locked since.
    /// @return seller    The wallet the proceeds belong to while it is live (0
    ///                   otherwise).
    /// @return loanId    The loan opened from the offer (0 = none yet).
    /// @return fillable  Whether a buyer can fill it now: live, and no wait or
    ///                   lock of the loan's borrower side stands in the way.
    /// @return opensAt   When the wait of a borrower side newly held ends (0
    ///                   when none applies): the listing stands meanwhile.
    function offerListing(uint96 offerId)
        external
        view
        returns (bytes32 orderHash, bool live, address seller, uint256 loanId, bool fillable, uint256 opensAt)
    {
        orderHash = LibVaipakam.storageSlot().offerPrepayListingOrderHash[offerId];
        live = LibOfferListing.isLive(offerId);
        if (live) (seller, loanId) = LibOfferListing.requireLive(offerId);
        else (, loanId) = LibOfferListing.positionOf(offerId);
        fillable = live;
        if (live && loanId != 0) {
            uint8 code;
            (code, opensAt) = LibHolderStepGuard.blockerViaHost(
                loanId, LibVaipakam.storageSlot().loans[loanId].borrower
            );
            fillable = code == LibHolderStepGuard.OPEN;
            if (fillable) opensAt = 0;
        }
    }

    // ─── #1144 (S10 Invariant B): syncPrepaySaleOffer ───────────────────

    /// @notice Permissionless sanctions sync for an OFFER-keyed parallel-sale
    ///         listing (the surface is offer-keyed via
    ///         `offerPrepayListingOrderHash[offerId]`, and pre-loan Scenario A has
    ///         no loan at all, so a loan-only sync couldn't reach it). Reads every
    ///         party the fill screens — the recorded fee-leg recipients, plus the
    ///         seller before acceptance (Scenario A) or the current
    ///         borrower-position holder after it (Scenario B). The lender-position
    ///         holder is not read: the sale books the lender's share to a claim row
    ///         screened at the claim (#2876). On an authoritative oracle-up
    ///         `Flagged` read it COMMITS the
    ///         flag to `sanctionsConfirmedFlagged` and CANCELS the listing so it can
    ///         no longer fill.
    /// @dev    The offer-keyed twin of `NFTPrepayListingFacet.syncPrepaySaleListing`;
    ///         same rationale — the parallel sale pays holders INLINE inside the
    ///         atomic Seaport fill, so the registration must be committed by this
    ///         separate non-reverting call and the fill path
    ///         (`CollateralListingExecutor._recipientBarred` +
    ///         `PrepayListingFacet._settleLoanFromParallelSale`'s
    ///         `assertRecipientNotBarred`) consults the registry fail-closed as the
    ///         backstop. Permissionless like `refreshSanctionsFlag`; never reverts
    ///         on a flag (it acts on it); reverts only when there is no live listing.
    ///         See docs/DesignsAndPlans/S10CentralEnforcement.md §2 Invariant B.
    function syncPrepaySaleOffer(uint96 offerId) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        bytes32 orderHash = s.offerPrepayListingOrderHash[offerId];
        if (orderHash == bytes32(0)) {
            revert ParallelSaleListingNotFound(offerId);
        }

        address[] memory parties = _offerListingParties(s, offerId, orderHash);
        bool flaggedFound = false;
        for (uint256 i = 0; i < parties.length; ) {
            flaggedFound = _syncRecipientFlag(parties[i]) || flaggedFound;
            unchecked {
                ++i;
            }
        }

        if (flaggedFound) {
            LibPrepayCleanup.clearOfferListing(offerId);
        }
        emit PrepaySaleOfferSynced(offerId, msg.sender, flaggedFound);
    }

    /// @notice The live offer-keyed parallel-sale listing for `offerId` and the
    ///         parties {syncPrepaySaleOffer} screens for it: `orderHash` is
    ///         `bytes32(0)` (and `parties` empty) when no listing is live.
    /// @dev    Read side of the sync, built by the SAME party rule
    ///         (`_offerListingParties`), so an off-chain caller (the keeper's
    ///         sanctions backstop, #2984) decides whether a sync is due from
    ///         exactly the set the sync would screen. A party may be
    ///         `address(0)` (a burned position NFT) or repeated; the sync skips
    ///         the first and screens the second once per entry.
    function prepaySaleOfferParties(uint96 offerId)
        external
        view
        returns (bytes32 orderHash, address[] memory parties)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        orderHash = s.offerPrepayListingOrderHash[offerId];
        if (orderHash != bytes32(0)) {
            parties = _offerListingParties(s, offerId, orderHash);
        }
    }

    /// @dev The parties the fill of `offerId`'s listing pays, which the sync
    ///      screens: the seller-signed fee-leg recipients the pinned executor
    ///      recorded (value recipients in BOTH scenarios), then the sale's own.
    ///      - the holder of the position the listing stands on: the offer's
    ///        token before a loan, the borrower's after. The fill screens the
    ///        same wallet (`requireOfferListingLive`, the settlement). A retired
    ///        token reads address(0), so this never reverts.
    function _offerListingParties(
        LibVaipakam.Storage storage s,
        uint96 offerId,
        bytes32 orderHash
    ) private view returns (address[] memory parties) {
        FeeLeg[] memory legs;
        address pinnedExecutor = s.offerPrepayListingExecutor[offerId];
        if (pinnedExecutor != address(0)) {
            legs = IListingExecutorRecorder(pinnedExecutor).offerFeeLegs(orderHash);
        }
        (uint256 tokenId,) = LibOfferListing.positionOf(offerId);
        parties = new address[](legs.length + 1);
        for (uint256 i = 0; i < legs.length; ) {
            parties[i] = legs[i].recipient;
            unchecked {
                ++i;
            }
        }
        parties[legs.length] = tokenId == 0 ? address(0) : LibPositionNFT.holderOrZero(tokenId);
    }

    /// @dev Register `who`'s live sanctions status into the committed registry
    ///      (`syncBuyerSanctionsFlag`: registers on an authoritative Flagged,
    ///      self-heals a stale marker on a Clean read, no-ops on an outage / disabled
    ///      regime). Reports "found" ONLY on an AUTHORITATIVE `Flagged` read (Codex
    ///      #1146-r2 P2), so a stale marker under a disabled oracle or a genuine
    ///      outage never cancels an otherwise-clean listing — mirroring the
    ///      outage-only `isRecipientBarred` fill backstop.
    function _syncRecipientFlag(address who) private returns (bool) {
        if (who == address(0)) return false;
        LibVaipakam.syncBuyerSanctionsFlag(who);
        return LibVaipakam.sanctionsStatus(who) == LibVaipakam.SanctionsRead.Flagged;
    }

    // ─── Private helpers ───────────────────────────────────────────────

    /// @dev All preconditions + the pre-loan floor computation. Reverts
    ///      on any gate failure. Pure validation — no state mutation.
    function _validatePostParallelSale(
        uint96 offerId,
        uint256 askPrice,
        bytes32 conduitKey,
        FeeLeg[] calldata feeLegs
    ) private view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[uint256(offerId)];

        // ── Caller-gate (the offer token's holder, #3744) ─────────
        LibAuth.requireOfferHolder(offer);

        // ── Offer-shape preconditions (§19.5 opt-in) ──────────────
        if (!offer.allowsParallelSale) revert ParallelSaleNotEnabled(offerId);
        // #576 — defense in depth: a refinance-tagged offer can never carry
        // `allowsParallelSale` (OfferCreateFacet rejects the combination at
        // create), so this is structurally unreachable — but assert it here too
        // so the invariant "a refinance-tagged offer's collateral is never
        // listed for sale" is enforced at the listing entry point itself, not
        // only at create. On a carry-over offer the listed NFT would be the
        // refinance target loan's already-encumbered collateral.
        if (offer.refinanceTargetLoanId != 0) {
            revert ParallelSaleNotEnabled(offerId);
        }

        // ── Terminal-state preconditions ──────────────────────────
        if (offer.accepted) revert OfferTerminal(offerId);
        if (s.offerCancelled[uint256(offerId)]) revert OfferTerminal(offerId);
        if (s.offerConsumedBySale[uint256(offerId)]) revert OfferTerminal(offerId);
        // An offer past its last date opens no loan, so its collateral is not
        // put on sale under it either.
        if (LibVaipakam.isOfferExpired(offer)) revert OfferAcceptFacet.OfferExpired(offerId, offer.expiresAt);

        // ── Already-listed gate ───────────────────────────────────
        bytes32 existing = s.offerPrepayListingOrderHash[offerId];
        if (existing != bytes32(0)) {
            revert ParallelSaleListingAlreadyPosted(offerId, existing);
        }

        // ── Collateral / principal asset gates ────────────────────
        if (
            LibLoanCollateral.assetType(offer) != LibVaipakam.AssetType.ERC721 &&
            LibLoanCollateral.assetType(offer) != LibVaipakam.AssetType.ERC1155
        ) revert UnsupportedCollateralForParallelSale(LibLoanCollateral.assetType(offer));
        if (offer.assetType != LibVaipakam.AssetType.ERC20) {
            revert UnsupportedPrincipalForParallelSale(offer.assetType);
        }

        // ── Partial-fill incompatibility gate (Codex round-4 P1 #2) ──
        //
        // When `partialFillEnabled` is on at the protocol level,
        // borrower offers can have multiple lender-side fills landing
        // sequentially via `OfferMatchFacet.matchOffers`. Each
        // partial fill creates a SEPARATE loan against a SLICE of the
        // offer's collateral; my `s.offerIdToLoanId[offerId]` lookup
        // can only track one loanId. A later parallel-sale fill on
        // such a partially-filled offer would either:
        //   (a) hit the `Scenario A` branch (accepted == false) and
        //       credit the FULL proceeds to the borrower, leaving the
        //       partial loans completely unsettled while the
        //       collateral leaves the vault to the Seaport buyer, OR
        //   (b) hit the `Scenario B` branch picking up the FIRST loan
        //       only and silently abandoning the subsequent ones.
        // Both outcomes are catastrophic (lender funds stranded,
        // collateral stolen). Reject parallel-sale entirely for any
        // offer that already had a partial fill OR is marked as a
        // partial-fill-mode offer (so future fills don't trigger the
        // bug). Borrower can `releaseParallelSaleLock` + post a fresh
        // single-fill-mode offer if they want both features.
        if (offer.amountFilled > 0) {
            revert ParallelSalePartialFillConflict(offerId);
        }
        // Codex round-5 P1 #1 — IOC offers also leave `accepted == false`
        // after OfferMatchFacet.matchOffers increments fill counters
        // (only Aon gives clean single-fill semantics through the
        // matcher). Reject IOC too — only `Aon` is compatible with
        // parallel-sale's single-loan assumption.
        if (offer.fillMode != LibVaipakam.FillMode.Aon) {
            revert ParallelSaleRequiresSingleFill(offerId);
        }

        // ── Config-gate ───────────────────────────────────────────
        // Codex round-2 P1 #3 — honor the master kill-switch that
        // governance flips during incidents / on chains where the
        // prepay-listing feature isn't open. Every loan-keyed post
        // path (NFTPrepayListingFacet / Dutch / Atomic / AutoList)
        // already gates on this; the no-loan branch must too.
        if (!s.cfgPrepayListingEnabled) revert PrepayListingDisabled();
        if (s.cfgPrepayListingBufferBps == 0) revert PrepayListingBufferNotConfigured();
        if (s.collateralListingExecutor == address(0)) revert AutoListExecutorNotSet();
        if (conduitKey == bytes32(0)) revert AutoListConduitNotConfigured();

        // ── Fee-leg cap + per-leg shape (Codex round-6 P2 #3) ─────
        //
        // Mirrors the loan-keyed fixed-price listing path's per-leg
        // checks. Without this, a borrower could record an order with
        // a zero-recipient or zero-amount fee leg — Seaport / the
        // executor's content gate would later reject the fill, OR a
        // zero-recipient leg would route fees to address(0). v1 is
        // fixed-price-only (§19.11), so startAmount must equal
        // endAmount.
        if (feeLegs.length > MAX_FEE_LEGS) {
            revert FeeLegsExceedCap(feeLegs.length, MAX_FEE_LEGS);
        }
        for (uint256 i = 0; i < feeLegs.length; ) {
            if (feeLegs[i].recipient == address(0)) {
                revert FeeLegZeroRecipient(i);
            }
            if (feeLegs[i].startAmount == 0) {
                revert FeeLegZeroAmountAtCreate(i);
            }
            if (feeLegs[i].startAmount != feeLegs[i].endAmount) {
                revert FeeLegNotFixedPrice(i);
            }
            unchecked { ++i; }
        }

        // ── Ask-price bounds check (Codex round-3 P2 #3) ──────────
        // `askPrice` is recorded in OfferContext as uint192 (3-slot
        // packing); any value above `type(uint192).max` would silently
        // truncate on the explicit downcast and let the order sign
        // for far less than the displayed value. Mirrors the loan-
        // keyed executor's `AskPriceOverflow` guard.
        if (askPrice > type(uint192).max) {
            revert AskPriceOverflow(askPrice);
        }

        // ── Vault must be deployed ────────────────────────────────
        if (s.userVaipakamVaults[offer.creator] == address(0)) {
            revert VaultNotDeployed(offer.creator);
        }

        // ── Pre-loan floor computation (§19.3, Codex round-3 + 4 +
        //    user-direction) ────────────────────────────────────────
        //
        // The pre-loan floor hedges the FULL DURATION's interest (and,
        // since #2740, the late fee). This makes the pre-loan and active-
        // loan floors converge: a buyer fill post-acceptance always
        // covers the lender's settlement entitlement (which routes
        // through `LibEntitlement.settlementInterest` — full coupon
        // for `useFullTermInterest=true` loans, pro-rata max for
        // `useFullTermInterest=false` loans, both bounded by
        // `proRataInterest(amount, rateBps, durationDays)`).
        //
        // **Why 365-day cap is the structural reality**: existing
        // T-034 validation in `_validateCadence` rejects any loan with
        // an illiquid leg (NFT collateral, NFT principal, illiquid
        // ERC20 either side) AND `durationDays > 365` — because Filter
        // 0 forces `cadence == None` for illiquid AND Filter 2 forces
        // `cadence != None` for multi-year. The protocol structurally
        // caps NFT-collateral loans (the parallel-sale collateral
        // class) at 365 days. The 365-day cap here matches that
        // ceiling exactly. Defensive guard for the structurally-
        // impossible case rather than load-bearing.
        //
        // **No treasury addend (#2740)**: the treasury's share is a cut
        // OF the interest, not a charge on top of it — the live floor a
        // fill must clear is `lenderLeg + treasuryLeg = principal +
        // interest + late fee` (`LibCollateralSettlement.liveFloor`), so
        // hedging the interest hedges the treasury share with it.
        //
        // **Late-fee addend (#2740)**: a fill inside grace closes the loan
        // as a late repayment and owes the late fee. Hedge the largest one
        // reachable before the grace boundary (the fee only grows, and
        // fills past the boundary are refused).
        // Codex round-6 P2 #1 — keep-listing-live + the post-grace
        // block (round-5 P1 #2) means fills can still happen up to
        // `graceEnd = startTime + durationDays*1d + grace`.
        // For pro-rata loans, `accruedInterestToTime` at graceEnd
        // equals the pro-rata interest over the term plus the grace,
        // which exceeds my prior `durationDays`-only hedge. Hedge the
        // worst-case grace-window interest too. Cap at the same
        // structural max (NFT loans are 365 days max via T-034 cadence
        // rules; grace adds typically a few weeks; total stays well
        // bounded).
        // No loan yet, so the schedule in force now: the one a loan opened
        // from this offer today would record. The floor asked at the fill
        // reads the loan's own.
        uint256 grace = LibGraceSchedule.period(offer.durationDays, LibGraceSchedule.current());
        // Codex round-5 P2 #2 — borrower offers can be accepted (and
        // matched) at a rate up to `offer.interestRateBpsMax`, NOT
        // just `offer.interestRateBps`. The pre-loan floor MUST hedge
        // for the WORST-case rate the lender could lock in, so a
        // borrower can't list at a price valid only for the minimum
        // rate and have a higher-rate accept then settle the loan
        // under-collateralized. `interestRateBpsMax == 0` falls back
        // to `interestRateBps` (the offer didn't set a range — single-
        // rate offer; floor formula unchanged from the pre-fix
        // single-rate case).
        uint256 worstCaseRateBps = offer.interestRateBpsMax == 0
            ? offer.interestRateBps
            : offer.interestRateBpsMax;
        // In seconds: a grace period need not be whole days, and the fill
        // counts interest to the second.
        uint256 interest = LibEntitlement.proRataInterestSeconds(
            offer.amount, worstCaseRateBps, offer.durationDays * 1 days + grace
        );
        uint256 lateFeeHedge = (offer.amount
            * LibVaipakam.lateFeeBpsAt(0, grace))
            / LibVaipakam.BASIS_POINTS;
        uint256 floor = (
            (offer.amount + interest + lateFeeHedge)
                * (10_000 + s.cfgPrepayListingBufferBps)
        ) / 10_000;
        uint256 feeSum = 0;
        for (uint256 i = 0; i < feeLegs.length; ) {
            feeSum += uint256(feeLegs[i].startAmount);
            unchecked { ++i; }
        }
        uint256 minAsk = floor + feeSum;
        if (askPrice < minAsk) revert AskBelowPreLoanFloor(offerId, askPrice, minAsk);
    }

    /// @dev Build the canonical OfferContext + hash, write the 3
    ///      mirror slots, call the executor's `recordOfferOrder`, and
    ///      bind the orderHash on the vault. Returns the canonical
    ///      orderHash.
    function _recordAndWireOfferOrder(
        LibVaipakam.Offer storage offer,
        uint96 offerId,
        uint256 askPrice,
        bytes32 conduitKey,
        FeeLeg[] calldata feeLegs,
        _PostLocals memory loc
    ) private returns (bytes32 orderHash) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        OfferContext memory ctx = OfferContext({
            offerId: offerId,
            conduit: loc.conduit,
            conduitKey: conduitKey,
            salt: loc.salt,
            startTime: uint64(block.timestamp),
            askPrice: uint192(askPrice),
            endTime: loc.endTime,
            principalAsset: offer.lendingAsset,
            mode: PREPAY_MODE_PRE_LOAN_FIXED_PRICE,
            // #3205 part 2 — the order's offerer: the vault for an ERC-721,
            // the vault's escrow for this listing for an ERC-1155.
            borrowerVault: _offererOf(loc.vaultAddr, LibLoanCollateral.assetType(offer), offerId),
            borrowerWallet: offer.creator,
            // T-086 Round-8 Step 7 — collateral content pinned at
            // post-time. The parallel-sale lock guarantees these
            // fields can't drift while the order is live, so the
            // executor's fill-time content check reads them directly
            // from the recorded OfferContext.
            //
            // Codex round-2 P1 #2 — for borrower offers with ERC1155
            // collateral the stake count lives in
            // `offer.collateralQuantity`, NOT `offer.quantity`
            // (`offer.quantity` is the PRINCIPAL-side quantity, normally
            // zero for ERC20-principal/NFT-collateral offers). The
            // round-1 fix corrected the argument-order swap but left
            // `offer.quantity` in place; this round-2 fix routes
            // through `offer.collateralQuantity` for both the
            // OfferContext pin AND the `buildAndHashOfferMem` call
            // below. For ERC721 the field's default of 1 still works
            // because `LibPrepayOrder._componentsOfferAtMemory`
            // ignores quantity in the ERC721 branch (hard-coded to 1).
            collateralAsset: LibLoanCollateral.asset(offer),
            collateralAssetType: uint8(LibLoanCollateral.assetType(offer)),
            collateralTokenId: LibLoanCollateral.tokenId(offer),
            collateralQuantity: LibLoanCollateral.quantity(offer)
        });

        // Codex P1 round-1 #1 + Codex round-2 P1 #2 — argument order
        // MUST be (collateralTokenId, collateralQuantity), AND the
        // quantity field MUST be `offer.collateralQuantity` (NOT
        // `offer.quantity` — that's the principal-side qty).
        orderHash = _registerOfferOrder(offer, offerId, ctx, feeLegs, loc);

        // ── Effects (3 mirror-slot writes per §19.5 + §19.7d) ─────
        // The listing belongs to this holder of the offer's token
        // ({LibOfferListing}): the route keeps the token's transfer count, and
        // the listing the holder's lock generation.
        LibOfferListing.open(offerId);
        offer.parallelSaleOrderHash = orderHash;
        s.offerPrepayListingOrderHash[offerId] = orderHash;
        s.offerPrepayListingExecutor[offerId] = loc.executor;

        // ── Interactions (executor + vault) ───────────────────────
        IListingExecutorRecorder(loc.executor).recordOfferOrder(orderHash, ctx, feeLegs);
        // #3431 — the vault registered the order from its terms when the
        // builder hashed it, so there is no separate hash registration.

        // #3205 part 2 — no approval at listing time. An ERC-721 is approved
        // to the fill's conduit inside the fill (the executor's
        // authorizeOrder); an ERC-1155 lot moves into the vault's escrow for
        // this listing, the order's offerer and the only holder of the
        // conduit approval. Teardown brings it back.
        if (LibLoanCollateral.assetType(offer) == LibVaipakam.AssetType.ERC1155) _openEscrow(offer, offerId, loc.vaultAddr, loc.conduit);
    }

    /// @dev #3431 — build the offer-keyed listing order and have the vault
    ///      register it from its terms (it computes the hash). Its own frame:
    ///      {_recordAndWireOfferOrder} is at its stack budget.
    function _registerOfferOrder(
        LibVaipakam.Offer storage offer,
        uint96 offerId,
        OfferContext memory ctx,
        FeeLeg[] calldata feeLegs,
        _PostLocals memory loc
    ) private returns (bytes32) {
        return LibPrepayOrder.buildAndHashOfferMem(
            ctx,
            LibLoanCollateral.asset(offer),
            LibLoanCollateral.assetType(offer),
            LibLoanCollateral.tokenId(offer),
            LibLoanCollateral.quantity(offer),
            LibPrepayOrder.offerLister(loc.vaultAddr, offerId),
            loc.executor,
            IListingExecutorRecorder(loc.executor).seaport(),
            feeLegs
        );
    }

    /// @dev #3205 part 2 — the listing's offerer: the vault for an ERC-721,
    ///      the vault's escrow for this offer-keyed listing for an ERC-1155.
    ///      Its own frame: {_recordAndWireOfferOrder} is at its stack budget.
    function _offererOf(address vault, LibVaipakam.AssetType assetType, uint96 offerId)
        private
        view
        returns (address)
    {
        return LibListingEscrow.offerer(vault, assetType, LibListingEscrow.key(true, offerId));
    }

    /// @dev #3205 part 2 — move an ERC-1155 listing's lot into the vault's
    ///      escrow for it and approve the conduit there. Its own frame, as
    ///      {_offererOf}.
    function _openEscrow(LibVaipakam.Offer storage offer, uint96 offerId, address vault, address conduit) private {
        LibListingEscrow.open(
            offer.creator,
            vault,
            LibLoanCollateral.asset(offer),
            LibLoanCollateral.tokenId(offer),
            LibLoanCollateral.quantity(offer),
            conduit,
            LibListingEscrow.key(true, offerId),
            offerId
        );
    }

}
