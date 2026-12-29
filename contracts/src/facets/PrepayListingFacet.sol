// src/facets/PrepayListingFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibListingEscrow} from "../libraries/LibListingEscrow.sol";
import {LibListingFill} from "../libraries/LibListingFill.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibOfferListing} from "../libraries/LibOfferListing.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {VaultOutflowTypes} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibVaultArrival} from "../libraries/LibVaultArrival.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibCollateralSettlement} from "../libraries/LibCollateralSettlement.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibLenderYieldFeeHost} from "../libraries/LibLenderYieldFeeHost.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IVaipakamPrepayContext} from "../seaport/IVaipakamPrepayContext.sol";
import {IVaipakamPrepayCallbacks} from "../seaport/IVaipakamPrepayCallbacks.sol";
import {LibLastSale} from "../libraries/LibLastSale.sol";
import {LibNftSale} from "../libraries/LibNftSale.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";

/// @notice The one executor read the executor setter needs: the Diamond the
///         executor was initialized for.
interface IListingExecutorBinding {
    function vaipakamDiamond() external view returns (address);
}

/**
 * @title PrepayListingFacet
 * @author Vaipakam Developer Team
 * @notice T-086 step 5 (commit 2): the diamond's surface for the
 *         `CollateralListingExecutor` singleton to talk to.
 *
 *         This facet hosts three responsibilities:
 *
 *           1. **`getPrepayContext(loanId, asOfTimestamp)`** — a single
 *              bundled view the executor reads for every fill. Runs
 *              the live-floor + grace + recipient resolution
 *              inside the diamond's storage context (where the
 *              libraries it consults — `LibCollateralSettlement`,
 *              `LibGraceSchedule.period` — actually have the storage
 *              they expect). Codex P0 on PR #288 Round 1 caught that
 *              the executor was calling those libraries directly, in
 *              its own (empty) storage context. The view here is the
 *              fix: the executor goes through this facet for every
 *              storage read.
 *
 *           2. **`executorFinalizePrepaySale(loanId, proceeds)`** — the
 *              privileged finalization callback. Called by the
 *              executor's `validateOrder` post-transfer hook. Gated
 *              by `msg.sender == storedExecutor`; the executor
 *              singleton is the ONLY caller authorized to close a
 *              loan through a collateral sale. The sale settles as a
 *              repayment funded by the proceeds the Diamond received
 *              (#2876, {_settleSale}, shared with the offer-keyed
 *              parallel sale): the loan goes Active → Repaid, the
 *              lender's leg waits in the stored lender's vault for
 *              `claimAsLender`, the treasury is paid, and the
 *              borrower's remainder is paid to the holder's wallet or
 *              held for their claim. The close also releases the
 *              listing lock (LockReason.PrepayCollateralListing from
 *              #285).
 *
 *           3. **`setCollateralListingExecutor(address)`** — ADMIN_ROLE-
 *              gated setter. Governance configures which executor
 *              address the diamond trusts. Rotating means a new
 *              executor singleton can take over with no diamond redeploy.
 *
 * @dev   Pausable. The borrower-facing flow (post / update / cancel /
 *         cancelExpired listings) lives in step 6's
 *         `NFTPrepayListingFacet`; this facet is just the
 *         executor↔diamond trust boundary.
 */
contract PrepayListingFacet is
    DiamondPausable,
    DiamondAccessControl,
    DiamondReentrancyGuard,
    IVaipakamErrors,
    IVaipakamPrepayContext,
    IVaipakamPrepayCallbacks
{
    // ─── Events ─────────────────────────────────────────────────────────

    /// @custom:event-category state-change/loan-mutation
    event PrepayCollateralSaleSettled(uint256 indexed loanId, address indexed executor);

    /// @custom:event-category informational/admin
    event CollateralListingExecutorUpdated(address indexed previous, address indexed next);

    // ─── Errors ─────────────────────────────────────────────────────────

    error NotExecutor(address caller, address expected);
    error ExecutorNotSet();
    /// @notice Deploy step 4: `setCollateralListingExecutor` refuses an
    ///         address that is zero, has no code, or is an executor bound
    ///         to another Diamond.
    error CollateralListingExecutorInvalid(address executor);
    error PrepayLoanNotActive(uint256 loanId, LibVaipakam.LoanStatus actual);
    /// @notice T-086 Round-8 (#358) §19.7d — the 3 new offer-keyed
    ///         callbacks revert this when called from anyone other
    ///         than the executor pinned at offer-create time
    ///         (`s.offerPrepayListingExecutor[offerId]`). The gate is
    ///         per-offer (not the global `collateralListingExecutor`
    ///         singleton) so a governance rotation between
    ///         offer-create and pre-loan fill can't authorize a
    ///         different executor to call against an already-recorded
    ///         offer.
    error NotOfferExecutor(uint96 offerId, address caller);

    /// @notice A step only the Diamond itself takes was called from outside.
    error OnlyDiamondInternal();

    /// @dev How the buyer of the collateral came in: through a listing the
    ///      borrower side posted, through the grace-period sale's own order
    ///      ({LibNftSale}), or by paying the Diamond ({settleNftPurchase}).
    enum SaleDoor { Listing, ForcedOrder, Purchase }

    /// @dev A marketplace fill's callback for `loanId` (0 = a listing posted on
    ///      an offer): runs under the Diamond's guard, taken here unless the
    ///      Diamond's own match of that loan holds it ({LibListingFill}). The
    ///      caller gate is the entry's own.
    modifier listingFill(uint256 loanId) {
        bool took = LibListingFill.enter(loanId);
        _;
        LibListingFill.exit(took);
    }

    // ─── View: getPrepayContext (called by the executor) ────────────────

    /// @inheritdoc IVaipakamPrepayContext
    function getPrepayContext(uint256 loanId, uint256 asOfTimestamp)
        external
        view
        override
        returns (IVaipakamPrepayContext.PrepayContext memory ctx)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        ctx.status = loan.status;
        ctx.assetType = loan.assetType;
        ctx.collateralAssetType = LibLoanCollateral.assetType(loan);
        ctx.principalAsset = loan.principalAsset;
        ctx.collateralAsset = LibLoanCollateral.asset(loan);
        ctx.collateralTokenId = LibLoanCollateral.tokenId(loan);
        ctx.collateralQuantity = LibLoanCollateral.quantity(loan);

        // Floor legs — the repayment split at `asOfTimestamp`, through
        // `LibCollateralSettlement` (#2740). This call runs inside the
        // diamond, so the library reads the DIAMOND's loan record.
        (ctx.lenderLeg, ctx.treasuryLeg) =
            LibCollateralSettlement.saleLegs(loanId, asOfTimestamp);

        // The end of the loan's grace, by the schedule it opened with.
        ctx.graceEnd = LibLoanClock.graceEnd(loan);

        // Current borrower-position holder: the sale is that side's own
        // dealing, so the executor screens it at fill. The lender-position
        // holder is not a sale recipient: its share is deposited into the
        // lender's vault behind a claim row, and the claim is screened
        // instead, so a flagged lender never blocks the sale (#2876).
        ctx.borrowerNftOwner = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        ctx.forcedSale = LibNftSale.isForcedOrder(loanId);

        // #306 architectural fix — borrower's per-user vault.
        // The diamond's `NFTPrepayListingFacet.postPrepayListing`
        // consumes this when constructing the canonical Seaport
        // order shape; the executor's zone callback re-verifies
        // `params.offerer == borrowerVault` at fill time as
        // defense-in-depth. #3205 part 2 — the OFFERER: the vault for an
        // ERC-721, the vault's escrow for this listing for an ERC-1155.
        ctx.borrowerVault = LibListingEscrow.offerer(
            s.userVaipakamVaults[loan.borrower], LibLoanCollateral.assetType(loan), LibListingEscrow.key(false, loanId)
        );
    }

    // ─── Callback: executorFinalizePrepaySale ───────────────────────────

    /// @inheritdoc IVaipakamPrepayCallbacks
    function executorFinalizePrepaySale(uint256 loanId, uint256 proceeds)
        external
        override
        whenNotPaused
        listingFill(loanId)
    {
        // ── Privileged-caller gate ─────────────────────────────────────
        // The diamond accepts finalization callbacks ONLY from the
        // configured collateralListingExecutor address. Setting the
        // executor is ADMIN_ROLE-gated (see
        // {setCollateralListingExecutor} below), so an unauthorized
        // contract can't impersonate the executor to force-close loans.
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address expected = s.collateralListingExecutor;
        if (expected == address(0)) revert ExecutorNotSet();
        if (msg.sender != expected) revert NotExecutor(msg.sender, expected);

        // ── Loan-state precondition (defense-in-depth) ─────────────────
        // The executor itself already asserts the loan is Active in its
        // precondition stack, but we re-check here so this method is
        // safe to invoke independently (or against a future executor
        // implementation that misses the check).
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            revert PrepayLoanNotActive(loanId, loan.status);
        }

        // ── Split + proper close (#2876) ───────────────────────────────
        // The order paid its whole proceeds to the Diamond; the executor
        // measured them arriving in full. The split and the close are the
        // ones the offer-keyed parallel sale runs, so the two listing
        // types cannot pay different parties different amounts for the
        // same sale.
        // The guard is held throughout: by this callback, or by the Diamond's
        // own match of this loan ({LibListingFill}).
        // #3334 — the grace-period sale's own order: a forced close, paid at
        // least the price of this second (with the end the order was made
        // for; the live floor is checked below as for every sale).
        bool forced = LibNftSale.isForcedOrder(loanId);
        if (forced) {
            LibVaipakam.NftSale storage sale = s.nftSales[loanId];
            uint256 price = LibNftSale.priceAt(sale, sale.endPrice, LibLastSale.ranSince(sale.startedAt));
            if (proceeds < price) revert LibNftSale.NftSaleBelowPrice(loanId, proceeds, price);
        }
        _settleSale(loan, 0, proceeds, forced ? SaleDoor.ForcedOrder : SaleDoor.Listing);

        // The loan is over: its listing record and auto-list state go. The
        // executor clears its own record of this fill after this returns. A
        // listing of the loan's offer cannot stand beside this one; one whose
        // position moved may still be recorded, and ends here too.
        LibPrepayCleanup.clearFilledLoanListing(loan, loanId);
        LibPrepayCleanup.clearOfferListing(uint96(loan.offerId));

        emit PrepayCollateralSaleSettled(loanId, msg.sender);
    }

    // ─── T-086 Round-8 (#358) — Offer-keyed callbacks ──────────────────

    /// @notice Settle the purchase of an overdue loan's NFT at the Diamond
    ///         (#3334), once `proceeds` is on it: the split, the close and the
    ///         events of a filled listing, in one place. Diamond only
    ///         (`GraceNftSaleFacet`, which holds the guard, checks the sale
    ///         and the price, and hands the NFT over afterwards).
    /// @param  loanId   The loan, in its grace period.
    /// @param  proceeds What the buyer paid, in the loan's asset.
    function settleNftPurchase(uint256 loanId, uint256 proceeds) external {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            revert PrepayLoanNotActive(loanId, loan.status);
        }
        _settleSale(loan, 0, proceeds, SaleDoor.Purchase);
    }

    /// @dev Internal gate: revert unless caller is the offer's pinned
    ///      executor. Round-3.2 against Codex round-3.2 P1 #4 line 4803
    ///      — per-offer pin (not the global singleton) so a governance
    ///      rotation between offer-create and pre-loan fill can't
    ///      authorize a different executor to call against an
    ///      already-recorded offer.
    function _assertOfferExecutor(uint96 offerId) private view {
        address pinned = LibVaipakam.storageSlot().offerPrepayListingExecutor[offerId];
        if (pinned == address(0) || msg.sender != pinned) {
            revert NotOfferExecutor(offerId, msg.sender);
        }
    }

    /// @inheritdoc IVaipakamPrepayCallbacks
    /// @dev #3205 part 2 — the listing's ERC-721, approved to the fill's
    ///      conduit for this transaction only (§3.5). The vault checks the
    ///      conduit against the registry's conduit set. ERC-1155 collateral
    ///      never takes a vault approval: it lists through an escrow.
    function executorOpenListingGrant(uint256 loanId, uint96 offerId, address conduit)
        external
        override
        whenNotPaused
        listingFill(loanId)
    {
        (address owner, address asset, uint256 tokenId, uint8 lienClass, uint256 ref) =
            _listingGrantSubject(loanId, offerId);
        if (offerId != 0) _requireFillable(offerId);
        if (owner == address(0)) return;
        LibVaultOutflow.grant(
            owner, LibVaultOutflow.ERC721, asset, tokenId, 1, conduit, VaultOutflowTypes.GrantClass.Conduit, lienClass, ref
        );
    }

    /// @inheritdoc IVaipakamPrepayCallbacks
    function executorCloseListingGrant(uint256 loanId, uint96 offerId)
        external
        override
        listingFill(loanId)
        returns (uint256 consumed)
    {
        (address owner,,,,) = _listingGrantSubject(loanId, offerId);
        if (owner == address(0)) return 0;
        consumed = LibVaultOutflow.closeGrant(owner);
    }

    /// @dev The vault owner and the listed ERC-721 of exactly one listing, with
    ///      the caller checked against the executor that listing names. A
    ///      listing whose collateral is not an ERC-721 takes no vault grant:
    ///      `owner` is 0.
    function _listingGrantSubject(uint256 loanId, uint96 offerId)
        private
        view
        returns (address owner, address asset, uint256 tokenId, uint8 lienClass, uint256 ref)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if ((loanId == 0) == (offerId == 0)) revert NotExecutor(msg.sender, address(0));
        if (loanId != 0) {
            address expected = s.collateralListingExecutor;
            if (expected == address(0)) revert ExecutorNotSet();
            if (msg.sender != expected) revert NotExecutor(msg.sender, expected);
            LibVaipakam.Loan storage loan = s.loans[loanId];
            if (LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC721) return (owner, asset, tokenId, lienClass, ref);
            return (
                loan.borrower, LibLoanCollateral.asset(loan), LibLoanCollateral.tokenId(loan), LibVaultLienTypes.COLLATERAL, loanId
            );
        }
        address pinned = s.offerPrepayListingExecutor[offerId];
        if (pinned == address(0) || msg.sender != pinned) revert NotOfferExecutor(offerId, msg.sender);
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (LibLoanCollateral.assetType(offer) != LibVaipakam.AssetType.ERC721) return (owner, asset, tokenId, lienClass, ref);
        // The loan opened from the offer, once there is one: its lien covers
        // the collateral then, and its borrower side's wait and lock are asked.
        (, uint256 openLoan) = LibOfferListing.positionOf(offerId);
        return (
            offer.creator,
            LibLoanCollateral.asset(offer),
            LibLoanCollateral.tokenId(offer),
            openLoan == 0 ? LibVaultLienTypes.OFFER_PRINCIPAL : LibVaultLienTypes.COLLATERAL,
            openLoan == 0 ? offerId : openLoan
        );
    }

    /// @inheritdoc IVaipakamPrepayCallbacks
    function markOfferConsumedBySale(uint96 offerId) external override whenNotPaused nonReentrant {
        _assertOfferExecutor(offerId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Codex round-6 P2 #4 — only stamp `offerConsumedBySale` for
        // TRUE Scenario A (no loan ever existed). For the keep-listing-
        // live Scenario B (loan was accepted, sale-fill settled the
        // loan), `_settleLoanFromParallelSale` has already transitioned
        // the loan Active → Repaid and emitted
        // `PrepayCollateralSaleSettled`; the offer terminal stays as
        // `Accepted` (which the round-3 user-directed redesign codified
        // in `MetricsFacet.getOfferState`'s precedence order:
        // accepted-first, then consumed-by-sale).
        //
        // Indexer + frontend cascades treat `ConsumedBySale` as
        // Scenario A only — stamping it on an accepted offer would
        // flip the indexer's offer row from `accepted` to
        // `consumed_by_sale` and lose the loan-acceptance history.
        LibVaipakam.Offer storage offerRow = s.offers[uint256(offerId)];
        bool isScenarioA = !offerRow.accepted;
        if (isScenarioA) {
            // Codex round-7 P3 — burn the offer's position NFT on
            // Scenario A terminal, mirroring `OfferCancelFacet.cancelOffer`'s
            // posture. Without this, the position NFT keeps reporting
            // `OfferCreated` status + `offerIds[tokenId]` metadata for
            // a sold-through-OpenSea offer whose collateral no longer
            // exists. Scenario B doesn't burn — the loan's borrower-
            // position NFT is the active one and gets unlocked via
            // `LibERC721._unlock` in `_settleLoanFromParallelSale`.
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaipakamNFTFacet.retirePosition.selector,
                    offerRow.positionTokenId
                ),
                NFTBurnFailed.selector
            );
            // Idempotent — the `recordOfferSaleProceeds` Scenario A
            // path already pre-stamps this terminal bit to defeat
            // the P1 reentrancy. This write is the canonical place;
            // the duplicate write here is a no-op SSTORE if the
            // pre-stamp already ran (same call frame, same
            // validateOrder callback).
            s.offerConsumedBySale[uint256(offerId)] = true;
        } // /isScenarioA
        // Codex P2 round-1 — remove the sold offer from the active-
        // offer indexes (activeOfferIdsList / assetPairActiveOfferIds)
        // the same way the accept / cancel terminals do, so
        // getActiveOffersPaginated / getCompatibleOffers / asset-pair
        // views / protocol stats stop advertising an offer that direct
        // accepts now reject with `OfferConsumedBySale`. The
        // `onOfferCancelled` shape is reused here (NOT
        // `onOfferAccepted`) because Scenario A is a fill-without-loan
        // — the indexer's loan-side counter shouldn't tick.
        LibMetricsHooks.onOfferCancelled(uint256(offerId));
        // Codex round-2 P2 #3 — clear the position-NFT reverse map so
        // `MetricsFacet.getUserPositionOffers` (which the docs
        // promise only returns OPEN offers) stops surfacing the
        // consumed offer to the borrower's frontend until some later
        // unrelated cleanup fires. Mirrors
        // `OfferCancelFacet.cancelOffer:411`.
        delete s.offerIdByPositionTokenId[s.offers[uint256(offerId)].positionTokenId];
        // Codex round-3 P2 #2 + round-4 P1 #1 — clear ALL 5 parallel-
        // sale mirror slots (`offerPrepayListingOrderHash`,
        // `offerPrepayListingExecutor`, `Offer.parallelSaleOrderHash`,
        // executor's _offerFeeLegs, vault's listing-hash registration)
        // atomically with the terminal-bit flip. Without this the sold
        // offer keeps a live-looking parallel-sale order hash + vault
        // registration until somebody calls `releaseParallelSaleLock`.
        LibPrepayCleanup.clearOfferListing(offerId);
        // Codex round-7 P2 #1 — `OfferConsumedBySale` event MUST only
        // fire for Scenario A. For Scenario B the indexer treats this
        // event as unconditional terminal-flip and would override the
        // `accepted` row state, losing loan-acceptance history. Use
        // the same `isScenarioA` flag the storage write above gates
        // on.
        if (isScenarioA) {
            emit OfferConsumedBySale(offerId, msg.sender);
        }
    }

    /// @inheritdoc IVaipakamPrepayCallbacks
    function recordOfferSaleProceeds(
        uint96 offerId,
        address principalAsset,
        uint256 amount
    ) external override whenNotPaused nonReentrant {
        _assertOfferExecutor(offerId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[uint256(offerId)];
        // The listing's position is asked again now that the lot has left: the
        // proceeds belong to its holder.
        (address seller,) = _requireFillable(offerId);

        // T-086 Round-8 (#358) Codex round-3 user-directed redesign —
        // post-acceptance branch (the borrower's offer was already
        // accepted; a loan exists). The pre-loan floor formula (now
        // including full-duration interest) guarantees the proceeds
        // cover the lender + treasury cuts, so we split them here +
        // settle the loan atomically. Listing carries through accept
        // without a teardown step in `_acceptOffer`.
        if (offer.accepted) {
            _settleLoanFromParallelSale(offerId, principalAsset, amount);
            return;
        }

        // Scenario A (no loan ever existed) — credit the borrower's
        // vault in full. Diamond received `consideration[0]` from
        // Seaport at fill time (recipient is the diamond, NOT the
        // vault directly, so this callback runs the credit through
        // the standard protocol-tracked-balance accountant).
        //
        // Codex round-7 P1 — stamp the consumed-by-sale terminal bit
        // BEFORE the ERC20 transfer to defeat a reentrancy via a
        // malicious principal asset's `transfer` hook. Without the
        // pre-stamp, a reentrant `acceptOffer` could spin up a loan
        // on this same offer (whose collateral NFT is gone in the
        // Seaport sale) — catastrophic. With the stamp, the
        // round-2 `OfferConsumedBySale` gate in `_acceptOffer`
        // rejects the reentrant accept.
        s.offerConsumedBySale[uint256(offerId)] = true;
        // #3744 — the sold collateral was the offer's escrow, and the escrow's
        // rights follow the offer's token: the proceeds belong to its holder,
        // as free balance in the holder's vault. The fill screened that holder
        // ({requireOfferListingLive}); a vault is never created for a
        // flagged one, so a holder flagged since reverts the fill here.
        LibPositionNFT.completeRoute(offer.positionTokenId, LibOfferListing.ROUTE);
        // The lot has left the creator's vault, which held it for the offer.
        _bookLotOut(
            offer.creator,
            LibVaultLienTypes.OFFER_PRINCIPAL,
            offerId,
            LibLoanCollateral.assetType(offer),
            LibLoanCollateral.asset(offer),
            LibLoanCollateral.tokenId(offer),
            LibLoanCollateral.quantity(offer)
        );
        address vaultAddr = LibFacet.vaultOf(seller);
        // #2440 — the tracked balance and the event record what the vault
        // received.
        // Free balance, as every holder payout is (the policy's holder
        // classes credit the same ledger): it leaves only through the
        // holder's own withdrawal.
        amount = LibVaultArrival.freeMeasured(seller, vaultAddr, principalAsset, amount);
        emit OfferSaleProceedsCredited(offerId, seller, principalAsset, amount);
    }

    /// @dev T-086 Round-8 (#358) — settle an ACCEPTED offer's loan from a
    ///      parallel-sale fill (the keep-listing-live design). The order paid
    ///      its proceeds to the Diamond; the loan is closed and they are
    ///      split by the same {_settleSale} the loan-keyed listing uses
    ///      (#2876).
    function _settleLoanFromParallelSale(
        uint96 offerId,
        address principalAsset,
        uint256 amount
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = s.offerIdToLoanId[uint256(offerId)];
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            revert PrepayLoanNotActive(loanId, loan.status);
        }
        // The proceeds arrived in the asset the executor pinned from the
        // offer at sign time; the split pays in the loan's lending asset.
        // They are the same by construction (the loan was opened from this
        // offer); refuse rather than pay out a token the Diamond did not
        // receive if they ever differ.
        if (principalAsset != loan.principalAsset) {
            revert SaleProceedsAssetMismatch(loanId, principalAsset, loan.principalAsset);
        }

        // The lot sold is the offer's; the settlement closes the loan. They
        // must be the same collateral, whatever step has changed the loan's
        // since it opened.
        {
            LibVaipakam.Offer storage offer = s.offers[uint256(offerId)];
            if (
                LibLoanCollateral.assetType(offer) != LibLoanCollateral.assetType(loan)
                    || LibLoanCollateral.asset(offer) != LibLoanCollateral.asset(loan)
                    || LibLoanCollateral.tokenId(offer) != LibLoanCollateral.tokenId(loan)
                    || LibLoanCollateral.quantity(offer) != LibLoanCollateral.quantity(loan)
            ) revert SaleCollateralMismatch(offerId, loanId);
        }

        // An offset and an offer listing each hold the borrower position's one
        // route, so a live listing never stands beside an open offset. Refused
        // by name all the same: closing the loan here would leave the offset
        // offer's money and links behind.
        if (s.loanToOffsetOfferId[loanId] != 0) {
            revert ParallelSaleBlockedByOpenOffsetOffer(
                offerId, loanId, s.loanToOffsetOfferId[loanId]
            );
        }

        _settleSale(loan, offerId, amount, SaleDoor.Listing);

        // The loan is over: whatever its own listing record holds goes, as at
        // every other end of a loan. A live one cannot stand beside this one
        // ({LibPrepayListingWiring.wire}). The offer's record ends in
        // {markOfferConsumedBySale}, which still reads it.
        LibPrepayCleanup.resetAutoList(loanId);
        LibPrepayCleanup.clearLoanListing(loan, loanId);

        // Codex round-4 P2 #3 — also emit the loan-keyed terminal event
        // the existing indexer (`chainIndexer.ts`) listens for to flip
        // the D1 loan row to `repaid` (#2876: the sale closes the loan as
        // a repayment, and the lender's claim settles it). Without this,
        // accept-then-sold loans would stay `active` in the indexer even
        // after the on-chain close. Reuses the established
        // `PrepayCollateralSaleSettled` event; the indexer's
        // existing handler runs verbatim with no schema work.
        emit PrepayCollateralSaleSettled(loanId, msg.sender);
    }

    /// @dev #2876 — the ONE settlement of a collateral sale, for both listing
    ///      types. The order paid `proceeds` to the Diamond (the executor
    ///      measured them arriving in full); this settles the loan as a
    ///      repayment funded by the sale, at what a repayment at this block
    ///      would owe (`LibCollateralSettlement.salePlan`):
    ///        1. the lender's due, plus the lender yield-fee discount the
    ///           CURRENT lender-position holder qualifies for (resolved by the
    ///           same host repayment uses, {LibLenderYieldFeeHost}), is placed
    ///           in the stored lender's vault behind the receive-side
    ///           exemption and owed to the current holder as a lender claim
    ///           (`SettlementLegFacet.freezeLenderProceedsOrPark`, the swap-to-repay
    ///           close's own lender leg);
    ///        2. the treasury gets its share net of that discount (accrued as
    ///           it arrived, `LibFacet.treasuryShareOrPark`);
    ///        3. everything the sale raised above the floor is held in the
    ///           stored borrower's vault for the borrower position's claim
    ///           ({LibCloseoutFreeze.holdBorrowerShare}), never paid to a
    ///           wallet.
    ///      The discount moves value between legs 1 and 2 only, so the floor
    ///      (legs 1 + 2 before it) is what the sale must cover and leg 3 is
    ///      the same with or without it.
    ///
    ///      NEUTRAL BETWEEN THE SIDES (owner direction 2026-10-27). Nothing
    ///      about one side's holder can stop the other side's payout. A
    ///      lender holder who is flagged, or whose wallet would refuse the
    ///      token, never meets this transaction: the lender's leg lands in
    ///      the stored lender's vault and waits for `claimAsLender`, whose
    ///      own screen decides when it may leave, exactly as after a
    ///      repayment. The remainder waits for the borrower's claim the same
    ///      way. The one refusal is the borrower's own: a sale is
    ///      the borrower's dealing in their collateral, so a borrower-position
    ///      holder flagged by the time of the fill cannot sell (screened here
    ///      fail-closed on the committed marker, #1144, since the sign-time
    ///      screen cannot see a holder that changed or was flagged after the
    ///      listing). That refusal costs the lender nothing: the loan stays
    ///      Active with every repayment and default right intact. The
    ///      grace-period sale (#3334) is not the borrower's dealing: anyone
    ///      starts it and anyone buys, so there a flagged holder stops nothing
    ///      and the rest waits for its claim, which is screened.
    ///
    ///      ORDER. Everything the settlement needs (the plan, both holders,
    ///      the discount) is resolved first; then the loan takes its proper
    ///      close ({_closeSoldLoan}, Active -> Repaid); only then does any
    ///      token move. A hook reached from a payout therefore finds the loan
    ///      already Repaid, so it can neither repay nor sell it a second
    ///      time.
    /// @param  offerId The parallel-sale offer, or 0 for a loan-keyed listing.
    /// @param  door    Which way the buyer came in ({SaleDoor}).
    function _settleSale(LibVaipakam.Loan storage loan, uint96 offerId, uint256 proceeds, SaleDoor door)
        private
    {
        uint256 loanId = loan.id;
        // After grace the only valid terminal is the default, so a stale
        // listing cannot pre-empt one that is already overdue (mirrors
        // RepayFacet's `RepaymentPastGracePeriod`; strict `>` like it).
        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (block.timestamp > graceEnd) {
            revert SaleFillPastGrace(loanId, block.timestamp, graceEnd);
        }
        LibSettlement.ERC20Settlement memory plan =
            LibCollateralSettlement.salePlan(loanId, block.timestamp);
        uint256 floor = plan.lenderDue + plan.treasuryShare;
        if (proceeds < floor) revert SaleProceedsBelowFloor(loanId, proceeds, floor);
        // #1832 — terminal seam of the lifetime interest counter.
        LibMetricsHooks.onInterestPaid(loan, plan.interest + plan.lateFee);

        address lender = LibPositionNFT.ownerOf(loan.lenderTokenId);
        address borrower = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        if (door == SaleDoor.Listing) LibVaipakam.assertRecipientNotBarred(borrower);

        (uint256 lenderExtra, uint256 treasuryNet) = LibLenderYieldFeeHost.resolve(
            loanId, lender, plan.interest + plan.lateFee, plan.treasuryShare
        );

        // A purchase at the Diamond needs no listing: the borrower position
        // may have changed hands since one was posted, or never had one. Its
        // lot leaves the vault through the outflow policy, which books it.
        if (door != SaleDoor.Purchase) {
            // Requires the sold listing's route open and the token unmoved
            // since (#3205), for a loan's listing and an offer's alike.
            LibPositionNFT.completeRoute(
                loan.borrowerTokenId,
                offerId == 0 ? LibPositionNFT.RouteReason.PrepayCollateralListing : LibOfferListing.ROUTE
            );
        }
        if (door != SaleDoor.Purchase) {
            _bookLotOut(
                loan.borrower,
                LibVaultLienTypes.COLLATERAL,
                loan.id,
                LibLoanCollateral.assetType(loan),
                LibLoanCollateral.asset(loan),
                LibLoanCollateral.tokenId(loan),
                LibLoanCollateral.quantity(loan)
            );
        }
        _closeSoldLoan(loan);

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 lenderAmount = plan.lenderDue + lenderExtra;
        // #3396 — through the one host of a refused lender leg: when the token
        // refuses the lender's vault, the proceeds wait in the stored
        // borrower's vault under a lien for the lender side.
        LibFacet.crossFacetCall(
            abi.encodeCall(
                SettlementLegFacet.freezeLenderProceedsOrPark,
                // #3268 — the sale repays the principal outstanding.
                (
                    LibVaipakam.LegTerms(
                        loanId,
                        loan.lenderTokenId,
                        LibVaipakam.LegPurpose.Repayment,
                        loan.principalAsset,
                        lenderAmount,
                        plan.principal
                    )
                )
            ),
            bytes4(0)
        );
        // #3669 — a refused share waits, liened, in the borrower's vault; its
        // floor split (#3649 stage 3) is fixed then and applied at release.
        uint256 treasuryAmount = LibFacet.treasuryShareOrPark(
            2,
            loan.borrower, loanId,
            loan.principalAsset,
            treasuryNet,
            LibFeeFloor.interest(plan.interest + plan.lateFee, loan.treasuryFeeBps)
        );

        // `lenderExtra + treasuryNet == plan.treasuryShare`, so this is
        // `proceeds - floor`, which the check above keeps non-negative.
        // #3629 — held for the borrower position's claim, never paid to a wallet.
        uint256 borrowerAmount = LibCloseoutFreeze.holdBorrowerShare(
            loanId, loan.principalAsset, proceeds - lenderAmount - treasuryNet, false
        );

        emit CollateralSaleProceedsSplit(
            loanId, offerId, loan.principalAsset, proceeds,
            lender, lenderAmount, lenderExtra,
            treasuryAmount,
            borrower, borrowerAmount
        );
    }

    /// @dev A sold lot leaving the vault, booked against the lien it was under
    ///      and the vault's own record: once per fill, for a loan's listing and
    ///      an offer's, with or without a loan. The lot
    ///      leaves through the marketplace conduit, not a vault withdrawal
    ///      route. An ERC-721 left on the fill's just-in-time grant, and
    ///      closing that grant (the executor did it before this settlement)
    ///      booked it. An ERC-1155 left from its listing's locker, which counts
    ///      as part of the vault until the sale, so it is booked here. A
    ///      listing takes no other kind of collateral.
    function _bookLotOut(
        address owner,
        uint8 lienClass,
        uint256 ref,
        LibVaipakam.AssetType assetType,
        address asset,
        uint256 tokenId,
        uint256 quantity
    ) private {
        if (assetType == LibVaipakam.AssetType.ERC1155) {
            LibVaultOutflow.bookListedLot(owner, lienClass, ref, asset, tokenId, quantity);
        }
    }

    /// @dev The proper close every collateral sale takes, inside
    ///      {_settleSale} before any proceeds move. It is a repayment's close
    ///      (the swap-to-repay full close is the template): the validated
    ///      Active -> Repaid edge with both holders' fail-closed claimant
    ///      markers ({EncumbranceMutateFacet.terminalize}), both position NFTs
    ///      to `LoanRepaid`, the loan's lien on the sold lot released with it
    ///      (the lot is no longer in the vault, and another loan may hold more
    ///      of the same token), the borrower-position lock released, and the
    ///      terminal reward close. The lender's claim then moves the loan to
    ///      Settled once the borrower side has nothing left
    ///      ({LibCloseoutFreeze.borrowerSideOpen}). Shared by both listing
    ///      types so their closes cannot drift.
    function _closeSoldLoan(LibVaipakam.Loan storage loan) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalize.selector,
                loan.id,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.Repaid
            ),
            bytes4(0)
        );
        // The sold lot left the vault and took its lien down with it; the lien
        // ends with the loan here, not at the borrower's claim, which a sale
        // without a rest never needs.
        // Left standing, it would lock whatever equal lot the vault holds next.
        // Nothing waits under this lien for the lender side: only an in-kind
        // default can leave that, and the loan was Active a moment ago.
        LibFacet.crossFacetCall(
            abi.encodeCall(CollateralLienFacet.releaseCollateralLien, (loan.id)), bytes4(0)
        );
        _markPositionRepaid(loan.borrowerTokenId, loan.id);
        _markPositionRepaid(loan.lenderTokenId, loan.id);
        // #1067 — DURABLE terminal reward close: a sale is a proper close,
        // so shrink both reward entries' active windows to today and
        // re-anchor each open side to the live NFT holder.
        // `borrowerClean = true`. Bubbling (#2739): a terminal transition
        // closes its reward entry in the same transaction or reverts.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                InteractionRewardsFacet.terminalRewardClose.selector,
                loan.id,
                true
            ),
            RewardHookCallFailed.selector
        );
    }

    /// @dev A position NFT's status after a sale closed its loan: the loan is
    ///      repaid and the position waits for its claim, as after a repayment.
    function _markPositionRepaid(uint256 tokenId, uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                tokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanRepaid
            ),
            NFTStatusUpdateFailed.selector
        );
    }

    /// @notice #2876 — how a collateral sale's proceeds were split, from
    ///         either listing type. Every figure is what its recipient
    ///         received.
    /// @param  loanId          Loan the sale closed.
    /// @param  offerId         The parallel-sale offer, or 0 for a
    ///                         loan-keyed listing.
    /// @param  asset           The lending asset the proceeds were paid in.
    /// @param  proceeds        What the buyer's proceeds leg paid the Diamond.
    /// @param  lender          The lender-position holder the lender's leg
    ///                         is owed to, through `claimAsLender`.
    /// @param  lenderAmount    The lender's due plus `lenderDiscount`, as the
    ///                         stored lender's vault received it for that
    ///                         claim.
    /// @param  lenderDiscount  The part of the treasury's share the holder's
    ///                         interest-fee discount moved to them (0 if none).
    /// @param  treasuryAmount  What the treasury received.
    /// @param  borrower        The borrower-position holder the remainder
    ///                         is owed to.
    /// @param  borrowerAmount  The remainder above the floor, as the stored
    ///                         borrower's vault received it, held for the
    ///                         holder's `claimAsBorrower` (#3629: never paid
    ///                         to a wallet). 0 when there was none.
    /// @custom:event-category state-change/loan-mutation
    event CollateralSaleProceedsSplit(
        uint256 indexed loanId,
        uint96 indexed offerId,
        address asset,
        uint256 proceeds,
        address lender,
        uint256 lenderAmount,
        uint256 lenderDiscount,
        uint256 treasuryAmount,
        address borrower,
        uint256 borrowerAmount
    );

    /// @notice #2876 — a collateral sale's proceeds do not cover what a
    ///         repayment at the fill would owe the lender and the treasury.
    ///         The executor refuses such a fill first; this is the Diamond's
    ///         own check on the figure it splits.
    error SaleProceedsBelowFloor(uint256 loanId, uint256 proceeds, uint256 floor);
    /// @notice #2876 — a collateral sale was filled past the loan's grace
    ///         end, where the only valid terminal is the default. Mirrors
    ///         RepayFacet's `RepaymentPastGracePeriod`.
    error SaleFillPastGrace(uint256 loanId, uint256 nowTimestamp, uint256 graceEnd);
    /// @notice #2876 — a parallel-sale fill paid its proceeds in an asset
    ///         other than the loan's lending asset.
    error SaleProceedsAssetMismatch(uint256 loanId, address paid, address lendingAsset);
    /// @notice An offer listing's fill sold a lot that is not the collateral of
    ///         the loan it would close.
    error SaleCollateralMismatch(uint96 offerId, uint256 loanId);
    /// @notice T-086 Round-8 (#358) Codex round-11 P1 — raised when a
    ///         carried parallel-sale fill is attempted while the
    ///         borrower has an active PrecloseOffsetFacet offset offer linked
    ///         to the loan. Borrower must cancel the offset offer
    ///         first (via `OfferCancelFacet.cancelOffer`, which runs
    ///         the full teardown) before the buyer can fill.
    error ParallelSaleBlockedByOpenOffsetOffer(
        uint96 offerId, uint256 loanId, uint256 offsetOfferId
    );

    /// @inheritdoc IVaipakamPrepayCallbacks
    function requireOfferListingLive(uint96 offerId) external view override returns (address seller) {
        _assertOfferExecutor(offerId);
        uint256 loanId;
        (seller, loanId) = _requireFillable(offerId);
        // Before a loan exists the seller receives the proceeds and this is
        // their only screen. Once the offer has become a loan the settlement
        // screens the same wallet, the borrower position's holder (PLT-064).
        if (loanId == 0) LibVaipakam.assertRecipientNotBarred(seller);
    }

    /// @inheritdoc IVaipakamPrepayCallbacks
    function isOfferListingLive(uint96 offerId) external view override returns (bool) {
        if (!LibOfferListing.isLive(offerId)) return false;
        (, uint256 loanId) = LibOfferListing.positionOf(offerId);
        if (loanId == 0) return true;
        (uint8 code,) = LibHolderStepGuard.blocker(loanId, LibVaipakam.storageSlot().loans[loanId].borrower, address(0));
        return code == LibHolderStepGuard.OPEN;
    }

    /// @dev The fill's one question about an offer's listing: it is live, and
    ///      once a loan is open against the lot the sale is a step its
    ///      borrower side chooses, so the holder-step wait and lock apply
    ///      whatever the kind of the lot. A wait leaves the listing standing.
    function _requireFillable(uint96 offerId) private view returns (address seller, uint256 loanId) {
        (seller, loanId) = LibOfferListing.requireLive(offerId);
        if (loanId == 0) return (seller, 0);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibHolderStepGuard.enforce(loan, loan.borrower, address(0));
    }

    /// @notice T-086 Round-8 (#358) — emitted on every
    ///         `markOfferConsumedBySale` call. Indexer breadcrumb so
    ///         the offer-pending → ConsumedBySale terminal can be
    ///         caught in the same ingest pass as `OfferCanceled` /
    ///         `OfferAccepted`.
    /// @custom:event-category state-change/offer-mutation
    event OfferConsumedBySale(uint96 indexed offerId, address indexed executor);

    /// @notice T-086 Round-8 (#358) — emitted on every successful
    ///         `recordOfferSaleProceeds` credit. The amount is the
    ///         net stamped onto `protocolTrackedVaultBalance[borrower]
    ///         [principalAsset]`; the borrower's
    ///         `vaultWithdrawERC20(principalAsset, amount)` becomes
    ///         callable for this amount immediately.
    /// @custom:event-category state-change/offer-mutation
    event OfferSaleProceedsCredited(
        uint96 indexed offerId,
        address indexed borrower,
        address indexed principalAsset,
        uint256 amount
    );

    // ─── Admin: setCollateralListingExecutor ────────────────────────────

    /// @notice Set the trusted `CollateralListingExecutor` singleton
    ///         address. The previous executor immediately loses
    ///         finalization rights; rotation supports executor
    ///         upgrades / contract redeploys without diamond changes.
    /// @dev    ADMIN_ROLE-gated. On mainnet this address resolves to
    ///         the governance multisig at deploy, rotated to the
    ///         timelock post-handover (per CLAUDE.md Cross-Chain
    ///         Security Policy). The address must be a contract whose
    ///         `vaipakamDiamond()` is this Diamond; zero and anything else
    ///         revert `CollateralListingExecutorInvalid` (deploy step 4).
    ///         That read guards against a wrong address; it authorizes
    ///         nothing, since any contract can return it.
    ///         `ExecutorNotSet` now only describes a Diamond the deploy
    ///         never wired.
    function setCollateralListingExecutor(address executor) external {
        LibAccessControl.checkRole(LibAccessControl.ADMIN_ROLE, msg.sender);
        // Deploy step 4: a sanity check against a wrong address, NOT an
        // authorization (any contract can answer `vaipakamDiamond()`; the
        // authority is ADMIN_ROLE above). Zero is refused too: the listing
        // path is stopped by the global pause, or more narrowly by the
        // executor's owner revoking its conduit (`removeApprovedConduit`),
        // never by unsetting the executor.
        if (executor.code.length == 0) revert CollateralListingExecutorInvalid(executor);
        // A raw staticcall, so a short or missing return is refused by name
        // instead of reverting in the decoder.
        (bool ok, bytes memory ret) =
            executor.staticcall(abi.encodeCall(IListingExecutorBinding.vaipakamDiamond, ()));
        if (!ok || ret.length != 32 || abi.decode(ret, (address)) != address(this)) {
            revert CollateralListingExecutorInvalid(executor);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address previous = s.collateralListingExecutor;
        s.collateralListingExecutor = executor;
        emit CollateralListingExecutorUpdated(previous, executor);
    }

    // ─── View: getCollateralListingExecutor (read-side for frontends) ───

    /// @notice Current trusted executor address. `address(0)` means the
    ///         prepay-listing path is disabled (no executor configured).
    function getCollateralListingExecutor() external view returns (address) {
        return LibVaipakam.storageSlot().collateralListingExecutor;
    }
}
