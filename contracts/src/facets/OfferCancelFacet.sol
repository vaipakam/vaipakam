// src/facets/OfferCancelFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibScanPage} from "../libraries/LibScanPage.sol";
// #195 / #3744 — an inline access gate admits the manager of the offer
// token's holder OR any caller against an expired offer; see
// `cancelOffer` for the full rule.
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibSaleListing} from "../libraries/LibSaleListing.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibRefinancePayoff} from "../libraries/LibRefinancePayoff.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";

/**
 * @title OfferCancelFacet
 * @author Vaipakam Developer Team
 * @notice Cancellation of unaccepted offers + read-only views over the
 *         offer book. Carved out of `OfferFacet` to bring it under the
 *         EIP-170 24576-byte runtime ceiling — same precedent as
 *         `OfferMatchFacet`. Selectors land on the diamond identically,
 *         so frontend / keeper-bot bindings are unaffected by the
 *         move. Conceptually the cut also makes sense: cancel + read
 *         are a separate concern from create + accept.
 *
 *         Hosted entry points:
 *           - `cancelOffer(offerId)` — the offer token holder's manager
 *             (anyone once expired); returns whatever was locked at
 *             create-time to that holder's vault, retires the position
 *             NFT, and emits `OfferCanceled` + `OfferCanceledDetails`
 *             + `OfferClosed(reason=Cancelled)`.
 *           - `getCompatibleOffers(user, offset, limit)` — paginated
 *             open-book scan filtered by trade-pair compatibility.
 *           - `getOffer(offerId)` / `getOfferDetails(offerId)` —
 *             struct-returning views; latter is the README §13.3
 *             alias.
 */
contract OfferCancelFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /// @dev Re-declared from OfferFacet so the same topic0 lands on
    ///      every cancel regardless of which facet emits — indexers
    ///      filter by signature, so this stays compatible with
    ///      whatever was indexing OfferFacet.OfferCanceled before
    ///      the split.
    ///      `by` (#3744) is the caller: the holder of the offer's token, its
    ///      manager, or anyone clearing an expired or dead offer; `creator`
    ///      stays the offer's identity (#195).
    /// @custom:event-category state-change/offer-mutation
    event OfferCanceled(uint256 indexed offerId, address indexed creator, address by);

    /// @dev Re-declared from OfferFacet for the same reason. Frontend
    ///      "Your Offers / Cancelled" surfaces hydrate cancelled rows
    ///      from this event.
    /// @custom:event-category state-change/offer-mutation
    event OfferCanceledDetails(
        uint256 indexed offerId,
        address indexed creator,
        LibVaipakam.OfferType offerType,
        LibVaipakam.AssetType assetType,
        address lendingAsset,
        uint256 amount,
        uint256 tokenId,
        address collateralAsset,
        uint256 collateralAmount,
        uint256 interestRateBps,
        uint256 durationDays,
        uint256 amountMax,
        uint256 interestRateBpsMax,
        uint256 amountFilled
    );

    /// @dev Re-declared from OfferFacet / OfferMatchFacet for ABI
    ///      continuity. Topic0 is identical across all three facets.
    enum OfferCloseReason { FullyFilled, Dust, Cancelled }
    /// @custom:event-category state-change/offer-mutation
    event OfferClosed(uint256 indexed offerId, OfferCloseReason reason);

    /// @notice PLT-129 — `by` marked an open offer closed while the platform
    ///         was paused: its end time is `endsAt` now, so nobody can fill it
    ///         any more. Nothing moved; what the offer holds stays where it is
    ///         until somebody clears it after the pause ({cancelOffer}).
    /// @param  offerId The offer.
    /// @param  holder  The holder of the offer's position token.
    /// @param  by      Who marked it: the holder, or the holder's manager.
    /// @param  endsAt  The offer's end time from now on.
    /// @custom:event-category state-change/offer-mutation
    event OfferClosedInPause(uint256 indexed offerId, address indexed holder, address indexed by, uint64 endsAt);

    // ── Errors ──────────────────────────────────────────────────────
    /// @notice No open offer has this id.
    error InvalidOffer();
    /// @notice PLT-129 — only the holder of the offer's position token, or
    ///         the holder's manager, may mark it closed.
    error OnlyOfferHolderMayClose(address holder, address caller);
    error OfferAlreadyAccepted();
    /// @notice T-086 Round-8 (#358) Codex round-2 P1 #1 — raised when
    ///         cancelOffer is called on an offer already consumed by a
    ///         parallel sale (Scenario A terminal). Without this gate
    ///         an ERC1155 borrower could double-withdraw collateral
    ///         that's already gone in the Seaport sale.
    error OfferAlreadyConsumedBySale(uint96 offerId);
    /// Cancel fired before `MIN_OFFER_CANCEL_DELAY` elapsed since
    /// `Offer.createdAt` and `amountFilled == 0` (no match landed yet).
    /// Partial-filled offers can be cancelled immediately and don't
    /// raise this.
    error CancelCooldownActive();
    /// #195 / #3744 — the caller manages neither the holder of the offer's
    /// position token nor is cancelling an expired offer. Surfaces
    /// `(holder, expiresAt)`: the first field is the token's HOLDER (the
    /// creator until the token moves; the name predates #3744 and is kept
    /// for the decoders that read it), so a UI can render either "you do not
    /// hold this offer" or "this offer hasn't expired yet" without another
    /// read. On the expired cleanup the refund still goes to the holder's
    /// vault, so the cleaner gets no kickback — the SSTORE-clear gas refund
    /// is its only incentive, bounded by EIP-3529.
    error NotCreatorOrNotExpired(address holder, uint64 expiresAt);
    /// @notice #3744 — the refund entry is the Diamond's own.
    error OfferRefundOnlyDiamond();
    /// @notice #3744 — nothing is held for `positionToken` in that asset.
    error NothingHeldForOfferToken(uint256 positionToken, address asset, uint256 tokenId);

    /// @notice #3744 — an offer's escrow went back to the holder of the
    ///         offer's position token: it is free balance in `holder`'s vault
    ///         now. `amount` is what left the offer; `received` is what
    ///         `holder`'s vault measured, less only when the token itself
    ///         delivers less than it is sent.
    /// @custom:event-category state-change/vault-mutation
    event OfferEscrowReturned(
        uint256 indexed offerId,
        uint256 indexed positionToken,
        address indexed holder,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 received
    );

    /// @notice #3744 — the holder of the offer's position token could not be
    ///         paid during a step someone else triggered, so the offer's
    ///         escrow stays in the creator's vault, held for the token, until
    ///         its holder collects it ({collectOfferRefund}). Nothing has
    ///         reached `holder` yet.
    /// @custom:event-category state-change/vault-mutation
    event OfferRefundHeld(
        uint256 indexed offerId,
        uint256 indexed positionToken,
        address indexed holder,
        address asset,
        uint256 tokenId,
        uint256 amount
    );

    /// @notice #3744 — the holder of `positionToken` collected escrow held
    ///         for it into its vault's free balance. `amount` is what was
    ///         held and is held no more; `received` is what the vault
    ///         measured, less only when the token itself delivers less than
    ///         it is sent.
    /// @custom:event-category state-change/vault-mutation
    event OfferRefundCollected(
        uint256 indexed positionToken,
        address indexed holder,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 received
    );

    // ─── #3744 — the offer's escrow follows its position token ────────────

    /**
     * @notice Return `amount` of offer `offerId`'s escrow to the vault of the
     *         holder of the offer's position token, as free balance. The
     *         Diamond's own entry ({LibOfferRefund.refund}); every step that
     *         returns an offer's escrow reaches it, and the caller has
     *         already dropped the escrow's lien by the amount.
     * @dev    When the creator still holds the token, nothing moves (the
     *         policy's same-vault payout). Otherwise the escrow moves from the
     *         creator's vault into the holder's. For a step someone else
     *         triggered (`byHolder` false) a holder who cannot be paid (a
     *         barred wallet, a vault that cannot be made) never blocks it:
     *         the amount stays in the creator's vault, held for the token.
     */
    function refundOfferEscrow(
        uint256 offerId,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool byHolder
    ) external {
        if (msg.sender != address(this)) revert OfferRefundOnlyDiamond();
        LibVaipakam.Offer storage offer = LibVaipakam.storageSlot().offers[offerId];
        address creator = offer.creator;
        uint256 token = offer.positionTokenId;
        address holder = LibOfferRefund.holder(offer);
        bool held;
        uint256 received;
        if (token == 0 || offer.refinanceTargetLoanId != 0) {
            // No position token (none is minted for every offer shape), or a
            // refinance request, which is always its creator's (its token,
            // once moved, carries nothing to its holder): the escrow is
            // already in the creator's vault and only becomes free there.
            received =
                LibVaultOutflow.releaseOwn(creator, kind, asset, tokenId, amount, offerId, OutflowReason.OFFER_REFUND);
        } else {
            // The creator is only the funding anchor once the token has moved:
            // a flag on it after the transfer must not strand the clean
            // holder's escrow. Open the move-out window pinned to the creator
            // (the one `LibConsolidation` uses); the holder's own vault is
            // still screened.
            LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
            if (holder != creator) LibSanctionedLock.beginMoveOut(s, creator);
            if (holder == creator || byHolder) {
                received = LibVaultOutflow.toOfferHolder(creator, kind, asset, tokenId, amount, offerId, token);
            } else {
                held = LibVaipakam.isRecipientBarred(holder);
                if (!held) {
                    bool ok;
                    (ok, received) = _tryToHolder(creator, kind, asset, tokenId, amount, offerId, token);
                    held = !ok;
                }
                if (held) LibEncumbrance.holdForOfferToken(creator, token, kind, asset, tokenId, amount);
            }
            if (holder != creator) LibSanctionedLock.endMoveOut(s);
        }
        if (held) emit OfferRefundHeld(offerId, token, holder, asset, tokenId, amount);
        else emit OfferEscrowReturned(offerId, token, holder, asset, tokenId, amount, received);
    }

    /// @dev The payout of a step someone else triggered, tried under the one
    ///      attempt rule ({LibLegAttempt}): false when the token or the
    ///      holder's vault refuses it. A step short of gas reverts and is
    ///      never held. A return of the holder's own money pays what arrives:
    ///      a token that delivers less than it is sent leaves `ok` true, and
    ///      `received` is what the holder's vault measured.
    function _tryToHolder(
        address creator,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        uint256 offerId,
        uint256 token
    ) private returns (bool ok, uint256 received) {
        bytes memory ret;
        (ok, ret) = LibLegAttempt.attempt(
            LibVaultOutflow.offerHolderCall(creator, kind, asset, tokenId, amount, offerId, token)
        );
        if (ok) received = abi.decode(ret, (uint256));
        else {
            LibLegAttempt.requireRefused(
                LibLegAttempt.vaultHolds(creator, kind, asset, tokenId, amount, true, offerId), ret
            );
        }
    }

    /**
     * @notice Collect what a step someone else triggered kept for offer
     *         position token `positionToken` in `asset` / `tokenId` (kind 0
     *         ERC-20, 1 ERC-721, 2 ERC-1155) into the vault of the token's
     *         holder, as free balance. For the holder's account manager.
     *         Tier-1 sanctions-gated.
     */
    function collectOfferRefund(uint256 positionToken, uint8 kind, address asset, uint256 tokenId)
        external
        nonReentrant
        whenNotPaused
    {
        // The token's holder of record, read from the core, retired or not:
        // a cancel retires the offer's token, and what was held for it is
        // still its holder's to collect.
        address holder = LibPositionNFT.core().holderOf(positionToken);
        if (holder == address(0) || msg.sender != LibProtectedAccount.manager(holder)) revert NotNFTOwner();
        LibVaipakam._assertNotSanctioned(msg.sender);
        if (kind == LibVaultOutflow.ERC20) tokenId = 0;
        (address creator, uint256 amount) = LibEncumbrance.releaseOfferTokenHold(positionToken, asset, tokenId);
        if (amount == 0) revert NothingHeldForOfferToken(positionToken, asset, tokenId);
        // The creator is only the funding anchor: a flag on it must not
        // strand the holder's escrow (see `refundOfferEscrow`).
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (holder != creator) LibSanctionedLock.beginMoveOut(s, creator);
        uint256 received = LibVaultOutflow.toOfferHolder(creator, kind, asset, tokenId, amount, 0, positionToken);
        if (holder != creator) LibSanctionedLock.endMoveOut(s);
        emit OfferRefundCollected(positionToken, holder, asset, tokenId, amount, received);
    }

    /// @notice What is held for offer position token `positionToken` in
    ///         `asset` / `tokenId`, collectable by its holder.
    function getOfferRefundHeld(uint256 positionToken, address asset, uint256 tokenId)
        external
        view
        returns (uint256)
    {
        return LibVaipakam.storageSlot().offerTokenHeld[positionToken][asset][tokenId];
    }

    /**
     * @notice Cancels an unaccepted offer and returns the locked assets.
     * @dev Access gate (#195, #3744):
     *      - The account manager of the holder of the offer's position
     *        token can cancel at any time.
     *      - ANYONE can cancel an offer whose GTT deadline has elapsed
     *        (`expiresAt != 0 && block.timestamp >= expiresAt`). The
     *        refund still goes to that holder's vault — the cleaner pays
     *        gas and earns only the SSTORE-clear gas-refund discount
     *        on their own tx (capped at 1/5 per EIP-3529). This is the
     *        lazy permissionless-clear path; no keeper sweep, no
     *        bounty, no treasury cut.
     *
     *      Releases whatever was actually locked during
     *      {OfferFacet.createOffer}: principal (Lender side) or
     *      collateral / rental prepay+buffer (Borrower side), matching
     *      the original asset type. Burns the offer position NFT.
     *      Range Orders Phase 1: when partial-fills exist
     *      (`amountFilled > 0`) the storage record is preserved and
     *      `accepted = true`; otherwise the slot is deleted for the gas
     *      refund. Reverts NotCreatorOrNotExpired, OfferAlreadyAccepted,
     *      or CancelCooldownActive.
     * @param offerId The offer ID to cancel.
     */
    /// @dev #3205 — whether `offerId` is an offset or lender-sale vehicle whose
    ///      route on its position is dead ({LibPositionNFT.routeIsDead}), or
    ///      (#3336) a refinance request whose position moved since it was
    ///      recorded. False for every other offer.
    ///      #3753 — an offset vehicle or a refinance request is also dead once
    ///      its loan has closed (any status but Active or FallbackPending): completion
    ///      refuses a loan that is not Active (`LoanNotActive`,
    ///      `RefinanceTargetNotActive`), and a closed loan never returns to
    ///      Active. FallbackPending is NOT closed, since a cure returns it to
    ///      Active. A lender-sale listing on a closed loan keeps its own
    ///      teardown (`teardownStaleSaleListing`), which clears more than a
    ///      cancel does.
    function _vehicleRouteDead(LibVaipakam.Storage storage s, uint256 offerId) private view returns (bool) {
        uint256 loanId = s.offsetOfferToLoanId[offerId];
        if (loanId != 0) {
            return _loanClosed(s, loanId)
                || LibPositionNFT.routeIsDead(s.loans[loanId].borrowerTokenId, LibPositionNFT.RouteReason.PrecloseOffset);
        }
        loanId = s.saleOfferToLoanId[offerId];
        if (loanId != 0) {
            return LibPositionNFT.routeIsDead(s.loans[loanId].lenderTokenId, LibPositionNFT.RouteReason.EarlyWithdrawalSale);
        }
        // #3336 — a refinance request is dead once it is no longer its loan's
        // recorded request on an unmoved position: the borrower position moved
        // since it was recorded, or a later request displaced it. Either way
        // it can never be taken ({LibRefinanceRequest.assertTakeable}).
        loanId = s.offers[offerId].refinanceTargetLoanId;
        if (loanId != 0) return _loanClosed(s, loanId) || !LibRefinanceRequest.unmoved(s, loanId, offerId);
        return false;
    }

    /// @dev #3753 — whether `loanId` has closed for good: any status other
    ///      than Active and FallbackPending (a FallbackPending loan can be
    ///      cured back to Active). Written as "not open" so a terminal status
    ///      added later is closed by default.
    function _loanClosed(LibVaipakam.Storage storage s, uint256 loanId) private view returns (bool) {
        LibVaipakam.LoanStatus st = s.loans[loanId].status;
        return st != LibVaipakam.LoanStatus.Active && st != LibVaipakam.LoanStatus.FallbackPending;
    }

    /// @dev #4537 — cancel a borrower's basket offer: release the one lien
    ///      naming its legs, then return each leg to its holder as a single
    ///      offer's collateral is returned.
    function _refundBasketLegs(uint256 offerId, LibVaipakam.Offer storage offer, bool byHolder) private {
        LibEncumbrance.releaseOfferBasket(offerId);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(offer);
        for (uint256 i; i < legs.length; ++i) {
            LibOfferRefund.refund(offerId, LibVaultOutflow.ERC20, legs[i].asset, 0, legs[i].amount, byHolder);
        }
    }

    /// @notice #3336 — whether anyone may cancel `offerId` because the route it
    ///         is bound to is dead: an offset or lender-sale vehicle whose
    ///         position moved (or whose route was closed), a refinance
    ///         request that moved or was displaced, or (#3753) an offset or
    ///         refinance request whose loan has closed. The same rule
    ///         {cancelOffer} applies, served so a keeper finds such offers
    ///         without a simulation per offer. False for every other offer.
    ///         Says nothing about the offer's other refusals (accepted,
    ///         consumed by a sale, the protocol paused); the cancel decides.
    function isOfferRouteDead(uint256 offerId) external view returns (bool) {
        return _vehicleRouteDead(LibVaipakam.storageSlot(), offerId);
    }

    /// @notice PLT-129 — mark an open offer closed while the platform is
    ///         paused. Its end time becomes this moment (an earlier one
    ///         stays), so no fill can take it once the pause ends. No money
    ///         and no token moves; after the pause anyone may clear the offer
    ///         with {cancelOffer}, which returns what it holds to its holder's
    ///         vault.
    /// @dev    Only in a pause: at any other time the holder cancels. The end
    ///         time is the one record every fill already asks
    ///         ({LibVaipakam.isOfferExpired}), and no step moves it forward
    ///         after an offer is posted. An account lock does not refuse this,
    ///         because nothing moves.
    /// @param  offerId The offer, partly filled or not.
    function closeOfferInPause(uint256 offerId) external nonReentrant whenPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (offer.creator == address(0)) revert InvalidOffer();
        // As in {cancelOffer}: the offer's own state is refused first.
        if (offer.accepted) revert OfferAlreadyAccepted();
        if (s.offerConsumedBySale[offerId]) revert OfferAlreadyConsumedBySale(uint96(offerId));
        address holder = LibOfferRefund.holder(offer);
        if (msg.sender != LibProtectedAccount.manager(holder)) revert OnlyOfferHolderMayClose(holder, msg.sender);

        if (!LibVaipakam.isOfferExpired(offer)) offer.expiresAt = uint64(block.timestamp);
        emit OfferClosedInPause(offerId, holder, msg.sender, offer.expiresAt);
    }

    function cancelOffer(uint256 offerId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        // #3744 — the offer's escrow and the right to withdraw it follow the
        // holder of the offer's position token. Its account manager (the
        // holder's own wallet, or its controller once a protected-account
        // replacement retired it) may cancel at any time; anyone may clear an
        // expired offer. The escrow always returns to that holder's vault
        // (`refundOfferEscrow`), never to the caller, so a cleaner gains
        // nothing but the storage-clear refund.
        // (#195 opened the expired cleanup to anyone.)
        address creator = offer.creator;
        address holder = LibOfferRefund.holder(offer);
        bool byHolder = msg.sender == LibProtectedAccount.manager(holder);
        // #3246 part 2 — and anyone against an offer of a RECOVERED account
        // (its creator's or its holder's): a clawed-back account opens
        // nothing, so the offer can never fill, and its owner key may be
        // lost. The backing returns to the holder's vault, where a recovered
        // account's sweep moves it to the recovery address.
        // #3205 — and anyone against an offset or sale vehicle whose route is
        // dead: the position it is bound to moved (or its route was closed),
        // so it can never complete, and only its holder could otherwise
        // clear it, leaving the position's new holder encumbered.
        bool routeDead = _vehicleRouteDead(s, offerId) || LibProtectedAccount.isRecovered(creator)
            || LibProtectedAccount.isRecovered(holder);
        // The offer's own state is refused first: a filled or sold offer
        // has no live token to authorise against, and its caller should see
        // why rather than an authority refusal.
        if (offer.accepted) revert OfferAlreadyAccepted();
        // T-086 Round-8 (#358) Codex round-2 P1 #1 — block cancel of a
        // sold offer. The §19.4 Scenario A terminal already marked the
        // offer consumed (the collateral NFT is gone, proceeds credited
        // to the borrower's vault). Without this gate, an ERC1155
        // borrower whose vault still holds the same (collection, id)
        // backing another open position could call cancelOffer to
        // double-withdraw `collateralQuantity`, draining collateral
        // from the OTHER offer / loan. The §19.7e ConsumedBySale
        // terminal is final; subsequent cancel attempts MUST revert.
        if (s.offerConsumedBySale[offerId]) {
            revert OfferAlreadyConsumedBySale(uint96(offerId));
        }
        // #3744 — the right to cancel follows the offer's token: the manager
        // of whoever holds it (the creator while it still does). The refunds
        // below pay that holder, from the creator's vault where the escrow
        // sits ({LibVaultOutflow.toOfferHolder}).
        if (!byHolder && !LibVaipakam.isOfferExpired(offer) && !routeDead) {
            revert NotCreatorOrNotExpired(holder, offer.expiresAt);
        }

        // ── Cancel cooldown (#664) ──────────────────────────────────
        // Applies to EVERY unfilled offer, whichever path will bind it: for
        // the first `MIN_OFFER_CANCEL_DELAY` (5 seconds) after creation, the
        // time in which it cannot fill yet, so nobody can post and cancel in
        // one transaction. Past that, a cancel and a fill of the same offer
        // are an ordinary race, and whichever lands first wins.
        //
        // Partial-filled offers (`amountFilled > 0`) bypass it — the
        // creator already committed value through prior matches.
        //
        // #195 — EXPIRED offers also bypass it. Every accept / match path
        // refuses to bind an expired offer (the `isOfferExpired` gate in
        // `_acceptOffer` and `previewMatch`), so a cancel against one
        // cannot grief anyone, and an offer whose expiry falls inside the
        // window would otherwise be "expired but uncleanable" until the
        // window separately elapsed.
        //
        // #3336 — a vehicle whose route is dead bypasses it for the same
        // reason: no accept or match can bind it any more, so there is no
        // race to protect, and the position's new holder should not wait.
        if (
            offer.amountFilled == 0
            && offer.createdAt != 0
            && block.timestamp < uint256(offer.createdAt) + LibVaipakam.MIN_OFFER_CANCEL_DELAY
            && !LibVaipakam.isOfferExpired(offer)
            && !routeDead
        ) {
            revert CancelCooldownActive();
        }

        // T-086 Round-8 (#358) §19.7c — parallel-sale teardown. If the
        // borrower opted into a parallel-sale listing AND posted one,
        // the executor + vault + diamond bindings must be cleared
        // BEFORE the refund path attempts to interact with the
        // collateral NFT (a stale executor binding would let a buyer's
        // Seaport fill route around the cancel until the executor's
        // dispatch-disjoint invariant catches it). Idempotent — no-op
        // when no listing is live.
        LibPrepayCleanup.clearOfferListing(uint96(offerId));

        // ── Strategic-flow NFT unlock on cancel ─────────────────────────────
        // The access gate above admitted the holder's manager, or anyone on an
        // expired or dead offer.
        // For the native-lock design the position NFT never leaves its
        // owner; we only clear the LibERC721 lock to restore ordinary
        // transfer rights.
        //
        // (a) Preclose Option 3 offset: release the borrower position NFT.
        // #1001 (S3, Codex #1070 redesign) — the offset settles the old lender
        // ONLY at completion, so a still-un-matched offer has parked NOTHING for
        // the lender: cancel just unlocks the borrower NFT and drops the link.
        // Alice's own new-offer principal (pre-vaulted at `createOffer`) is
        // returned by the ordinary Lender-cancel refund branch below.
        uint256 lockedOffsetLoanId = s.offsetOfferToLoanId[offerId];
        if (lockedOffsetLoanId != 0) {
            // #3205 — close the offset route on the borrower position. Closing
            // reads no holder (the route record lives in Diamond storage), so it
            // runs whatever became of the position meanwhile (repaid, defaulted,
            // claimed and retired), and the creator's principal is refunded
            // either way.
            LibPositionNFT.closeRouteIfHeldBy(s.loans[lockedOffsetLoanId].borrowerTokenId, LibPositionNFT.RouteReason.PrecloseOffset);
            delete s.offsetOfferToLoanId[offerId];
            delete s.loanToOffsetOfferId[lockedOffsetLoanId];
        }

        // (b) EarlyWithdrawal loan sale: release the lender position NFT.
        uint256 lockedSaleLoanId = s.saleOfferToLoanId[offerId];
        if (lockedSaleLoanId != 0) {
            LibPositionNFT.closeRouteIfHeldBy(s.loans[lockedSaleLoanId].lenderTokenId, LibPositionNFT.RouteReason.EarlyWithdrawalSale);
            delete s.saleOfferToLoanId[offerId];
            delete s.loanToSaleOfferId[lockedSaleLoanId];
            // #1503 item 4 — bounds die with the listing they describe.
            LibSaleListing.clearSellerBounds(s, lockedSaleLoanId);
            // #951 v2 (Codex #959 bind-to-live) — no collateral snapshot to clear
            // (removed; the accept binds `>=` live collateral directly).
            //
            // Borrower action window — this cancel just ended a live listing
            // without a completed sale, re-opening the borrower's
            // partial-repay / collateral-withdrawal paths. Stamp the relist
            // cooldown so the seller cannot immediately relist and front-run
            // the borrower's unblocked transaction (chained bounded listings
            // would otherwise recreate the indefinite freeze the mandatory
            // expiry removes). Harmlessly stamped for a terminal loan too —
            // the cooldown is only ever read at listing creation, which a
            // terminal loan can't reach.
            s.saleRelistCooldownUntil[lockedSaleLoanId] = uint64(
                block.timestamp + LibVaipakam.SALE_RELIST_COOLDOWN_SECONDS
            );
        }

        // #3744 — every refund below returns the escrow to the holder of the
        // offer's position token, through `refundOfferEscrow`, never to
        // `msg.sender`: on the expired cleanup the caller is a stranger.
        if (offer.offerType == LibVaipakam.OfferType.Lender) {
            if (offer.assetType == LibVaipakam.AssetType.ERC20) {
                // T-407-C (#566) — release the offer-principal lock
                // BEFORE the refund withdraw. The remaining lien covers
                // exactly the unfilled principal about to be returned;
                // if it stayed active, the vault-withdraw chokepoint
                // would treat that principal as encumbered and block the
                // creator's own refund. Idempotent + a no-op on offers
                // that never carried a lien (covers the partial-filled
                // case too — prior matches already decremented it).
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.releaseOfferPrincipalLien.selector,
                        offerId
                    ),
                    bytes4(0)
                );
                // Range Orders Phase 1 — refund only the UNFILLED
                // portion. createOffer pre-vaulted `amountMax`; each
                // partial match consumed a slice. Legacy single-value
                // offers satisfy `amountMax == amount && amountFilled
                // == 0`, so the refund equals `amount`.
                uint256 effAmountMax = offer.amountMax == 0
                    ? offer.amount
                    : offer.amountMax;
                uint256 refund = effAmountMax - offer.amountFilled;
                if (refund > 0) {
                    LibOfferRefund.refund(offerId, LibVaultOutflow.ERC20, offer.lendingAsset, 0, refund, byHolder);
                }
            } else if (offer.assetType == LibVaipakam.AssetType.ERC721) {
                LibOfferRefund.refund(offerId, LibVaultOutflow.ERC721, offer.lendingAsset, offer.tokenId, 1, byHolder);
            } else if (offer.assetType == LibVaipakam.AssetType.ERC1155) {
                LibOfferRefund.refund(offerId, LibVaultOutflow.ERC1155, offer.lendingAsset, offer.tokenId, offer.quantity, byHolder);
            }
        } else if (lockedSaleLoanId == 0) {
            // #3318 — a lender-sale VEHICLE (a Borrower-type offer the
            // seller's listing created) deposited NOTHING: `createOffer` skips
            // the whole borrower-side pull for it (`saleVehicleCreate`). Its
            // collateral fields mirror the LOAN's (kind, token id, quantity),
            // so running this refund would withdraw the loan's collateral or
            // an NFT rental's prepayment, which are not the creator's. The
            // refund mirrors the deposit: a sale vehicle refunds nothing.
            // Borrower: unlock what was actually deposited at create.
            // #576 — a CARRY-OVER refinance offer pledged NO fresh collateral
            // and created no escrow lock (both skipped at create), so there is
            // nothing to refund on cancel; trying to withdraw never-deposited
            // collateral would revert. The collateral-return withdraws below
            // are therefore gated on `!carryOver`. (The
            // `releaseOfferPrincipalLien` is idempotent — a no-op when no lock
            // exists — so it stays unconditional.)
            //
            // #576 Codex P2 — read the PERSISTED create-time decision, NOT a
            // recomputation. The target loan's `borrower` can change
            // (`transferObligationViaOffer`) between create and cancel; a
            // recomputed predicate would then flip to "not carry-over" and try
            // to withdraw collateral the offer never deposited — reverting (and
            // wedging cancel) or, worse, draining unrelated free balance from
            // the creator's vault. The stored flag is immune to that drift.
            bool carryOver = offer.refinanceCarryOver;
            if (offer.assetType == LibVaipakam.AssetType.ERC20) {
                // #573 — release the offer's own lien, over ERC-20 and NFT
                // collateral alike, BEFORE the refund withdraw: the lien
                // covers exactly the unfilled collateral about to be
                // returned, and the vault withdraws only what no lien holds.
                // A no-op on an offer that carried none
                // (a basket has its own, released below); prior matches of a
                // partial fill already lowered it.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(EncumbranceMutateFacet.releaseOfferPrincipalLien.selector, offerId), bytes4(0)
                );
                if (LibLoanCollateral.isBasket(offer)) {
                    // #4537 — a borrower's basket offer: release its one lien
                    // and return every leg (a basket offer fills whole, so
                    // nothing of a leg was used).
                    _refundBasketLegs(offerId, offer, byHolder);
                } else if (LibLoanCollateral.assetType(offer) == LibVaipakam.AssetType.ERC20) {
                    // Issue #164 — `createOffer` pre-vaults the
                    // UPPER bound (`collateralAmountMax`, post auto-
                    // collapse). Legacy fallback (`collateralAmountMax
                    // == 0` from a pre-#164 storage row) reads as
                    // `collateralAmount`.
                    //
                    // Codex P0 on #102 round-1 — under partial-fill,
                    // a borrower offer can be cancelled AFTER some
                    // matches have already minted loans against it
                    // (`offer.accepted` stays false until dust-close).
                    // The cancel-refund must subtract
                    // `collateralAmountFilled` (the portion of pre-
                    // vaulted collateral that's BACKING LIVE LOANS),
                    // otherwise the borrower withdraws collateral that
                    // still collateralises open obligations — a real
                    // fund-lock vector. Symmetric with the lender
                    // side's `effAmountMax - amountFilled` refund.
                    uint256 borrowerColMax = offer.collateralAmountMax == 0
                        ? LibLoanCollateral.amount(offer)
                        : offer.collateralAmountMax;
                    uint256 borrowerColRefund = borrowerColMax - offer.collateralAmountFilled;
                    if (borrowerColRefund > 0 && !carryOver) {
                        LibOfferRefund.refund(offerId, LibVaultOutflow.ERC20, LibLoanCollateral.asset(offer), 0, borrowerColRefund, byHolder);
                    }
                } else if (LibLoanCollateral.assetType(offer) == LibVaipakam.AssetType.ERC721) {
                    if (!carryOver) {
                        LibOfferRefund.refund(offerId, LibVaultOutflow.ERC721, LibLoanCollateral.asset(offer), LibLoanCollateral.tokenId(offer), 1, byHolder);
                    }
                } else if (LibLoanCollateral.assetType(offer) == LibVaipakam.AssetType.ERC1155) {
                    if (!carryOver) {
                        LibOfferRefund.refund(offerId, LibVaultOutflow.ERC1155, LibLoanCollateral.asset(offer), LibLoanCollateral.tokenId(offer), LibLoanCollateral.quantity(offer), byHolder);
                    }
                }
            } else if (
                offer.assetType == LibVaipakam.AssetType.ERC721 ||
                offer.assetType == LibVaipakam.AssetType.ERC1155
            ) {
                // NFT rental borrower offer: ERC-20 prepayment was deposited.
                // #1193 (Pass-2 D3) — refund the buffer the offer actually
                // vaulted at create (its snapshot), NOT live `cfgRentalBufferBps()`.
                // A governance raise between create and cancel would otherwise
                // over-withdraw (bricking cancel on a vault shortfall); a cut
                // would strand the difference in the vault.
                uint256 prepayAmount = offer.amount * offer.durationDays;
                uint256 buffer = (prepayAmount * LibVaipakam.effectiveRentalBufferBps(offer)) /
                    LibVaipakam.BASIS_POINTS;
                uint256 totalPrepay = prepayAmount + buffer;
                // The offer's lien holds exactly this prepayment: released
                // before the refund moves it, as for the ERC-20 stakes above.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.releaseOfferPrincipalLien.selector,
                        offerId
                    ),
                    bytes4(0)
                );
                LibOfferRefund.refund(offerId, LibVaultOutflow.ERC20, offer.prepayAsset, 0, totalPrepay, byHolder);
            }
        }

        // Burn position NFT (not the underlying asset tokenId).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector,
                offer.positionTokenId
            ),
            NFTBurnFailed.selector
        );

        // Stamp the cancel marker BEFORE any storage delete so
        // `offers[id]` going zero isn't mistaken for "never existed"
        // by readers. The `userOfferIds` reverse index still contains
        // the id — indexers that want to display "cancelled" as a
        // terminal state read this map.
        s.offerCancelled[offerId] = true;
        LibMetricsHooks.onOfferCancelled(offerId);

        // Emit the detail variant BEFORE the storage delete so the
        // field values are still readable. Frontend "Your Offers /
        // Cancelled" surfaces hydrate cancelled rows from this event;
        // the companion `OfferCanceled` keeps emitting for historical
        // consumers that only need identity (id + creator).
        //
        // #195 — log the creator (NOT `msg.sender`) so a lazy-clear
        // landed by a third party still attributes the cancelled offer
        // back to its real creator. Indexers that key on the second
        // topic for "Your Offers / Cancelled" need this; otherwise an
        // expired offer cleared by bob would vanish from alice's
        // history when she should still see it as terminal.
        emit OfferCanceledDetails(
            offerId,
            creator,
            offer.offerType,
            offer.assetType,
            offer.lendingAsset,
            offer.amount,
            offer.tokenId,
            // #4537 — a basket offer names no single collateral here.
            LibLoanCollateral.pairKeyAsset(offer),
            LibLoanCollateral.isBasket(offer) ? 0 : LibLoanCollateral.amount(offer),
            offer.interestRateBps,
            offer.durationDays,
            offer.amountMax,
            offer.interestRateBpsMax,
            offer.amountFilled
        );

        // Range Orders Phase 1 — preserve storage on partial-filled
        // cancel. The N existing loans spawned by prior matches still
        // reference this offer's terms via `Loan.offerId`. Mark
        // `accepted = true` so the open-book queries skip it; the
        // storage slot stays intact. Zero-fill cancels (no matches)
        // delete normally — frees the slot for gas refund.
        //
        // Clear the offer-NFT reverse mapping in both branches: the
        // offer is no longer "open" so `getUserPositionOffers` should
        // not return it for the current NFT holder. The NFT itself
        // stays around (the holder keeps it as a historical artifact
        // or burns it via the existing burn path).
        delete s.offerIdByPositionTokenId[offer.positionTokenId];
        // #3744 — a cancelled refinance request's payoff permit goes with it.
        if (offer.refinanceTargetLoanId != 0) LibRefinancePayoff.discard(offerId);
        if (offer.amountFilled > 0) {
            offer.accepted = true;
        } else {
            delete s.offers[offerId];
        }

        // #195 — attribute the cancellation to the original creator,
        // not `msg.sender`. Same rationale as `OfferCanceledDetails`
        // above; both events must keep the creator as their indexed
        // address so historical filters continue to work.
        emit OfferCanceled(offerId, creator, msg.sender);
        emit OfferClosed(offerId, OfferCloseReason.Cancelled);
    }

    /// @notice The loan has no live lender-sale listing to tear down (either
    ///         none was ever linked, it was already completed/cancelled, or its
    ///         sale offer is already accepted and mid-completion).
    error NoStaleSaleListing();
    /// @notice The linked loan is still Active (or curably FallbackPending), so
    ///         its listing is legitimately live — nothing stale to clean up.
    error SaleListingLoanStillLive();

    /**
     * @notice #951 v2 — permissionlessly tear down a stale lender-sale listing
     *         whose underlying loan has reached a terminal state without the sale
     *         completing (the borrower repaid it, it defaulted, or it was
     *         liquidated). Unlocks the seller's lender position NFT, marks the
     *         dangling sale offer cancelled so it drops out of the open book, and
     *         clears both link directions.
     * @dev Permissionless by design — the cleanup moves no value (it only frees
     *      the terminal seller's own NFT and cancels their own dead offer), so
     *      anyone (the seller, a keeper sweep, the frontend) may trigger it. This
     *      mirrors the #195 lazy-clear of expired offers. It is a LAZY entry
     *      rather than an automatic hook on the terminal transition because the
     *      three facets that drive terminal transitions (Repay / Defaulted / Risk)
     *      sit at the EIP-170 ceiling and cannot absorb the teardown code (see
     *      {LibSaleListing}). Fund-safety never depended on it: a stale listing
     *      can't be over-accepted because `LoanFacet.initiateLoan` rejects a
     *      sale-vehicle accept whose linked loan is not Active.
     * @param loanId The terminal loan whose dangling listing should be cleaned up.
     */
    function teardownStaleSaleListing(uint256 loanId)
        external
        nonReentrant
    {
        // Deliberately NOT `whenNotPaused` (design item 14): this cleanup
        // moves no value — the sale vehicle escrows nothing at creation, so
        // the unwind only releases the seller's own NFT lock, cancels their
        // own dead offer, and re-opens the BORROWER's partial-repay /
        // collateral-withdrawal paths. Pausing exists to stop value movement,
        // not to strand third-party affordances: inheriting the pause here
        // would let an incident that begins while an expired listing stands
        // hold the borrower frozen until governance unpauses — reinstating
        // exactly the indefinite freeze the mandatory expiry removes, at the
        // moment the escape matters most.
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 saleOfferId = s.loanToSaleOfferId[loanId];
        // No live listing, or a mid-completion (accepted) sale that settles via
        // completeLoanSale — nothing stale for this entry to clean up.
        //
        // #1851 — skipping ACCEPTED offers here looks, on its own, like it
        // pairs with `_completeLoanSaleImpl`'s non-Active rejection to strand a
        // listing that can neither complete nor tear down. It cannot, and the
        // reason is deliberately recorded here because it lives in three other
        // files and two readers have now had to reassemble it:
        //
        //   * `_acceptOffer` auto-completes a linked sale in the SAME
        //     transaction as the accept, and a completion that cannot succeed
        //     reverts the whole acceptance — so `accepted` and "completed" are
        //     set together or not at all.
        //   * The one path that flips `accepted` without that block is the
        //     deferred partial-fill flip, which requires a match fill;
        //     a sale vehicle is unmatchable (`LibOfferMatch` reverts
        //     `SaleVehicleNotMatchable`), so it can never take that path.
        //   * A terminal linked loan is refused at accept with `InvalidOffer`
        //     before any value moves, leaving the listing un-accepted and this
        //     teardown available.
        //
        // Pinned by `test_item1851_terminalLinkedLoan_cannotStrandAnAccepted
        // Listing`. If that test is ever deleted, this reasoning is unguarded.
        if (saleOfferId == 0 || s.offers[saleOfferId].accepted) {
            revert NoStaleSaleListing();
        }
        // Two teardown cases:
        //   1. LIVE loan (Active, or FallbackPending which can still cure back
        //      to Active) — teardown is permitted only once the listing's
        //      MANDATORY expiry has passed (design item 1). Stamps the relist
        //      cooldown so the borrower gets a real action window before the
        //      seller can list again.
        //   2. TERMINAL loan — the pre-existing stale-listing hygiene path:
        //      the loan can never be sold, so the dangling listing is cleared
        //      regardless of its expiry. No cooldown (a terminal loan cannot
        //      relist).
        LibVaipakam.LoanStatus st = s.loans[loanId].status;
        if (
            st == LibVaipakam.LoanStatus.Active ||
            st == LibVaipakam.LoanStatus.FallbackPending
        ) {
            // A PRE-UPGRADE listing carries the GTC sentinel
            // (`expiresAt == 0`) — `isOfferExpired` short-circuits false for
            // it FOREVER, which would leave exactly the indefinite borrower
            // freeze this teardown exists to remove (and, during a pause,
            // with no seller `cancelOffer` escape either). The design retires
            // GTC listings outright, so a legacy vehicle is admitted to
            // teardown immediately: the borrower's held paths re-open, and
            // the seller may relist under the bounded rules once the stamped
            // cooldown passes. Post-upgrade vehicles always carry a non-zero
            // expiry (`_boundListingExpiry` refuses 0), so this branch can
            // never claw back a live bounded listing (Codex #1505 r1 P1).
            LibVaipakam.Offer storage saleOffer = s.offers[saleOfferId];
            if (
                saleOffer.expiresAt != 0 &&
                !LibVaipakam.isOfferExpired(saleOffer)
            ) {
                revert SaleListingLoanStillLive();
            }
            LibSaleListing.teardownExpired(s, loanId);
        } else {
            LibSaleListing.teardownOnLoanExit(s, loanId);
        }
        // Codex #1505 r2 — emit the CANONICAL cancellation event alongside the
        // library's sale-specific `LoanSaleListingTornDown`. The indexer's
        // offer-status path flips a row terminal only on `OfferCanceled` /
        // `OfferClosed`, and a torn-down vehicle — especially a pre-upgrade
        // GTC one whose `expires_at == 0` defeats the API's time-expiry
        // predicate — would otherwise sit `active` in the indexed book forever
        // after its links and position NFT are already gone. Attributed to the
        // offer's CREATOR (the seller), not the permissionless caller — same
        // #195 rationale as cancelOffer. Emitted here (not in LibSaleListing)
        // so the event isn't double-declared in this facet's exported ABI;
        // both teardown paths flow through this entry.
        emit OfferCanceled(saleOfferId, s.offers[saleOfferId].creator, msg.sender);
    }

    /// @notice Open offer IDs whose creator's country is trade-compatible
    ///         with `user`'s, one bounded scan of the active-offer list at a
    ///         time.
    /// @dev    Consults {ProfileFacet.getUserCountry} for both sides and
    ///         {LibVaipakam.canTradeBetween}. Walks `activeOfferIdsList`
    ///         (maintained by LibMetricsHooks), so cancelled and accepted
    ///         offers are never inspected.
    ///
    ///         #2930 — bounded by rows READ ({LibScanPage}): reads at most
    ///         `maxScan` rows from `cursor`. The cursor is a position in the
    ///         active list, not a count of matches; a page may be empty with
    ///         the scan unfinished, and the end is `nextCursor` reaching the
    ///         list's length. (It used to take an offset counted in matches,
    ///         so a filter few offers passed read the whole book per call.)
    /// @param  user       The user whose country drives the filter.
    /// @param  cursor     Position in the active-offer list to start from.
    /// @param  maxScan    Most list rows this call reads.
    /// @return offerIds   The compatible offer IDs among the rows read.
    /// @return nextCursor Position to resume from; the list's length once
    ///                    the scan has reached the end.
    function getCompatibleOffers(
        address user,
        uint256 cursor,
        uint256 maxScan
    ) external view returns (uint256[] memory offerIds, uint256 nextCursor) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[] storage src = s.activeOfferIdsList;
        (uint256 i, uint256 end) = LibScanPage.window(src.length, cursor, maxScan);
        uint256[] memory buffer = new uint256[](end - i);
        uint256 filled;
        if (i < end) {
            string memory userCountry = ProfileFacet(address(this)).getUserCountry(user);
            for (; i < end; ++i) {
                uint256 id = src[i];
                string memory creatorCountry = ProfileFacet(address(this))
                    .getUserCountry(s.offers[id].creator);
                if (LibVaipakam.canTradeBetween(userCountry, creatorCountry)) {
                    buffer[filled++] = id;
                }
            }
        }
        offerIds = LibScanPage.trim(buffer, filled);
        nextCursor = end;
    }

    /**
     * @notice Gets details of an offer.
     * @dev View function for off-chain/test queries. Returns full Offer struct.
     * @param offerId The offer ID.
     * @return offer The Offer struct.
     */
    function getOffer(
        uint256 offerId
    ) external view returns (LibVaipakam.Offer memory offer) {
        return LibVaipakam.storageSlot().offers[offerId];
    }

    /// @notice README §13.3 alias for {getOffer}. Returns the full Offer struct.
    function getOfferDetails(
        uint256 offerId
    ) external view returns (LibVaipakam.Offer memory) {
        return LibVaipakam.storageSlot().offers[offerId];
    }

    /// @notice The loan a lender-sale-vehicle (`createLoanSaleOffer`) or
    ///         preclose-offset offer is linked to — the position an accept of
    ///         this offer auto-buys/closes. 0 for a normal offer.
    /// @dev    #662/#725 — the `acceptOffer` AcceptTerms binding requires the
    ///         acceptor to sign `linkedLoanId == saleOfferToLoanId[offerId]`
    ///         (else `offsetOfferToLoanId[offerId]`), checked in
    ///         `OfferAcceptFacet._bindTermsToOffer`. The frontend/keeper read
    ///         this view to fill that field correctly for linked offers; there
    ///         was no on-chain getter for those mappings before. Mirrors the
    ///         precedence in `_bindTermsToOffer` (sale takes precedence).
    function getOfferLinkedLoanId(uint256 offerId) external view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 linked = s.saleOfferToLoanId[offerId];
        if (linked == 0) linked = s.offsetOfferToLoanId[offerId];
        return linked;
    }
}
