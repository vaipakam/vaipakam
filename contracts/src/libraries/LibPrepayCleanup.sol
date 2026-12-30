// src/libraries/LibPrepayCleanup.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibListingEscrow} from "./LibListingEscrow.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {IListingExecutorRecorder} from "../seaport/IListingExecutorRecorder.sol";
import {VaipakamVaultImplementation} from "../VaipakamVaultImplementation.sol";

/**
 * @title LibPrepayCleanup
 * @author Vaipakam Developer Team
 * @notice T-086 step 10: shared cleanup helper for terminal paths
 *         that close a loan while a prepay-collateral-listing is
 *         live. Called from every loan-terminal path:
 *           • `DefaultedFacet.triggerDefault`
 *           • `RiskFacet.triggerLiquidation*` (three HF-liquidation entry points)
 *           • `RepayFacet.repayLoan` (T-086 follow-up to step 14)
 *           • `PrecloseFacet.precloseDirect` (ERC20 path, follow-up to step 14)
 *           • `PrecloseOffsetFacet.completeOffset` (defensive, follow-up to step 14)
 *           • the `RefinanceFacet` payoff (follow-up to step 14)
 *
 *         The design-doc §5.4 directive is "default-flow lock-
 *         bypass": markDefaulted / triggerLiquidation must NOT
 *         deadlock if a borrower has an active prepay listing —
 *         they must atomically release the borrower-position NFT
 *         lock + clear the diamond / vault / executor bookkeeping
 *         as their first state mutation, BEFORE the loan's
 *         lifecycle flips to Defaulted / Liquidated. Otherwise
 *         the strict `LibERC721._lock` overwrite-protection
 *         (step 6 round 2) would block any subsequent flow that
 *         needs to re-lock the same token.
 *
 *         Idempotent: safe to call when no active listing exists
 *         (early-return when the orderHash mapping is zero); the
 *         entry-point facet doesn't need to know whether a
 *         listing is live before calling.
 */
library LibPrepayCleanup {
    /// @notice Clear any active prepay-listing for `loanId`.
    ///         Safe to call unconditionally — early-returns if
    ///         no listing is live.
    /// @dev    Five mutations when a listing IS live:
    ///           1. Read the pinned (orderHash, executor) from
    ///              diamond storage.
    ///           2. Tell the executor to clear its `orderContext`
    ///              (idempotent on the executor side).
    ///           3. Tell the borrower's vault to revoke the
    ///              conduit's per-token approval + the orderHash
    ///              → executor binding (the vault's ERC-1271
    ///              delegate will then reject sign-time
    ///              verification for that hash).
    ///           4. Clear the diamond's per-loan bookkeeping.
    ///           5. Release the borrower-position NFT lock.
    ///
    ///         Steps 2 + 3 are external calls (executor + vault);
    ///         steps 1 + 4 + 5 are storage writes. Per the
    ///         effects-before-interactions guideline, we do the
    ///         storage clears FIRST so a re-entrant executor /
    ///         vault couldn't observe an inconsistent intermediate
    ///         state. The executor + vault are governance-
    ///         configured singletons that don't re-enter today;
    ///         this is defense-in-depth.
    function clearActiveListing(LibVaipakam.Loan storage loan, uint256 loanId) internal {
        resetAutoList(loanId);

        // T-086 Round-8 (#358) Codex round-4 P2 #4 + Raja round-5 P2 —
        // tear down any carried-through PARALLEL-SALE binding on the
        // loan's parent offer BEFORE the loan-keyed early-return below.
        // Pre-fix, this call sat AFTER `if (orderHash == bytes32(0)) return`
        // — so for the common keep-listing-live path (where there's no
        // LOAN-keyed prepay listing, only an OFFER-keyed parallel-sale
        // listing carried through acceptance), the offer-keyed cleanup
        // was unreachable. The result was that loan terminals left the
        // parallel-sale binding visibly "live" on OpenSea, ERC-1271
        // kept signing it, and every later fill reverted at
        // `recordOfferSaleProceeds`'s `PrepayLoanNotActive` check.
        // Moving the call ABOVE the early-return makes it run on every
        // loan terminal regardless of whether a loan-keyed listing
        // also exists. Idempotent (early-returns inside if no offer-
        // keyed binding).
        clearOfferListing(uint96(loan.offerId));

        clearLoanListing(loan, loanId);
    }

    /**
     * @notice Tear down the loan-keyed collateral listing, if one is
     *         recorded: its order hash and pinned executor, its route, the
     *         executor's record and the vault's binding. Leaves the
     *         per-loan auto-list state alone (unlike {clearActiveListing},
     *         the terminal cleanup). Returns the cleared order hash, or 0.
     * @dev    #3205 — also the auto-list's teardown of a listing whose
     *         position moved since it was posted: that listing belongs to a
     *         former holder and is cancelled whole, keeping none of its
     *         terms (#3318 Codex r3).
     */
    function clearLoanListing(LibVaipakam.Loan storage loan, uint256 loanId) internal returns (bytes32 orderHash) {
        return _clearLoanListing(loan, loanId, true);
    }

    /// @notice The same for the listing whose own fill just closed the loan,
    ///         with the loan's auto-list state.
    /// @dev    The executor isn't told: it is the caller, still reads its
    ///         record of this order, and clears it after the settlement. Told
    ///         here, it would ask Seaport to cancel the order being filled.
    function clearFilledLoanListing(LibVaipakam.Loan storage loan, uint256 loanId) internal {
        resetAutoList(loanId);
        _clearLoanListing(loan, loanId, false);
    }

    /// @notice Return a loan's auto-list state to its baseline: the opt-out a
    ///         cancel may have set and the nonce. Every end of a loan does it,
    ///         with a live listing or without.
    function resetAutoList(uint256 loanId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        delete s.prepayListingAutoListOptedOut[loanId];
        delete s.prepayListingAutoListNonce[loanId];
    }

    function _clearLoanListing(LibVaipakam.Loan storage loan, uint256 loanId, bool tellExecutor)
        private
        returns (bytes32 orderHash)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        orderHash = s.prepayListingOrderHash[loanId];
        if (orderHash == bytes32(0)) return orderHash; // no live listing — no-op.

        address pinnedExecutor = s.prepayListingExecutor[loanId];

        // 1. Effects.
        delete s.prepayListingOrderHash[loanId];
        delete s.prepayListingExecutor[loanId];
        LibPositionNFT.closeRouteIfHeldBy(loan.borrowerTokenId, LibPositionNFT.RouteReason.PrepayCollateralListing);

        // 2. Interactions.
        // Executor clear — guarded for the unusual case where the
        // pinned executor is zero (should be impossible by the
        // post/update invariant, but defensive).
        if (tellExecutor && pinnedExecutor != address(0)) {
            IListingExecutorRecorder(pinnedExecutor).clearOrder(orderHash);
        }

        // Vault clear — same defensive guard for a borrower whose
        // vault hasn't been deployed (should be impossible if a
        // listing was posted, but defensive).
        address vaultAddr = s.userVaipakamVaults[loan.borrower];
        if (vaultAddr != address(0)) {
            VaipakamVaultImplementation vault = VaipakamVaultImplementation(vaultAddr);
            // #3205 part 2 — an ERC-721 listing holds no approval between
            // transactions (the fill's hooks grant and close it), so there
            // is none to revoke; an ERC-1155 lot comes back from its escrow
            // (nothing, after a fill). The vault stops answering for the order
            // here; an order validated on Seaport before needs no answer, and
            // the executor's cleared record is what refuses it.
            // The record goes first: the lot's return calls its token.
            vault.revokeListingOrderHash(orderHash);
            if (LibLoanCollateral.assetType(loan) == LibVaipakam.AssetType.ERC1155) {
                LibListingEscrow.close(vaultAddr, LibListingEscrow.key(false, loanId));
            }
        }

    }

    /// @notice T-086 Round-8 (#358) §19.7c — clear any active
    ///         parallel-sale (pre-loan) listing for `offerId`. Safe
    ///         to call unconditionally — early-returns if no listing
    ///         is live. Mirror of {clearActiveListing} for the
    ///         offer-keyed surface; called from five sites per
    ///         round-3.9 §19.7c inventory:
    ///           - the no-loan-branch sale-fill terminal (after
    ///             `markOfferConsumedBySale` + `recordOfferSaleProceeds`)
    ///           - the §19.3 offer-accept teardown (Scenario B)
    ///           - `OfferCancelFacet.cancelOffer` (borrower-driven
    ///             destructive teardown)
    ///           - `cancelExpiredOffer` (permissionless cleanup)
    ///           - `releaseParallelSaleLock(offerId)` non-destructive
    ///             unlock (§19.7f)
    /// @dev    Full 5-slot clear per round-3.8 against Codex round-8
    ///         P2 line 5074 (+ round-3.9 against P2 line 5085):
    ///           1. `s.offerPrepayListingOrderHash[offerId]`
    ///           2. `s.offerPrepayListingExecutor[offerId]` (without
    ///              this, the §19.7d executor-gate on the 3 new
    ///              diamond callbacks would still authorize the OLD
    ///              executor against a released offer)
    ///           3. `s.offers[offerId].parallelSaleOrderHash` (the
    ///              Offer struct mirror — indexers / lenders reading
    ///              the offer's terms would otherwise see a stale
    ///              orderHash)
    ///           4. `IListingExecutorRecorder.clearOfferOrder(hash)`
    ///              on the executor (also wipes `_offerFeeLegs[hash]`
    ///              per §19.7e; MUST forward `Seaport.cancel` per
    ///              round-3.9 P3 line 4724 for the §19.4 Scenario C
    ///              two-layer rejection claim)
    ///           5. `vault.revokeListingOrderHash(hash)` (ERC-1271
    ///              returns INVALID)
    ///
    ///         Effects-before-interactions: storage clears first, then
    ///         executor + vault external calls. Same defense-in-depth
    ///         shape as {clearActiveListing} above. Idempotent.
    ///
    ///         Distinct from {clearActiveListing} because:
    ///           - There is no loan (no `loan.borrowerTokenId` to
    ///             unlock — the NFT lock is offer-create-time only
    ///             on the borrower's wallet, not the borrower-position
    ///             NFT inside the diamond).
    ///           - There are no per-loan auto-list slots to reset.
    ///
    ///         What stops a later fill is step 4: the executor is the order's
    ///         zone and refuses an order it has no record of. Step 5 ends the
    ///         vault's signature too, but Seaport never asks for it again once
    ///         somebody validated the order there.
    function clearOfferListing(uint96 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        bytes32 orderHash = s.offerPrepayListingOrderHash[offerId];
        if (orderHash == bytes32(0)) return; // no live listing — no-op.

        address pinnedExecutor = s.offerPrepayListingExecutor[offerId];
        // Read the borrower address from the offer row so we can
        // resolve the user's vault. The offer struct is still in
        // storage at this point (clearOfferListing is called BEFORE
        // any `s.offers[offerId]` delete in the destructive paths).
        address borrower = s.offers[uint256(offerId)].creator;
        // The listing's route stands on the loan's borrower token once a loan
        // has opened from the offer, on the offer's token before.
        uint256 listedLoan = s.offerIdToLoanId[offerId];
        LibPositionNFT.closeRouteIfHeldBy(
            listedLoan == 0 ? s.offers[offerId].positionTokenId : s.loans[listedLoan].borrowerTokenId,
            LibPositionNFT.RouteReason.OfferSaleListing
        );

        // 1. Effects — clear all three diamond-side mirror slots.
        //    Round-3.8 against Codex round-8 P2 line 5074 + round-3.9
        //    P2 line 5085 — push the full slot clear into the shared
        //    primitive so every call site gets identical teardown.
        delete s.offerPrepayListingOrderHash[offerId];
        delete s.offerPrepayListingExecutor[offerId];
        delete s.offers[uint256(offerId)].parallelSaleOrderHash;

        // 2. Interactions — executor clear (also wipes _offerFeeLegs +
        //    forwards best-effort Seaport.cancel via
        //    _tryCancelOnSeaportOffer per round-3.9 P3 #4724).
        if (pinnedExecutor != address(0)) {
            IListingExecutorRecorder(pinnedExecutor).clearOfferOrder(orderHash);
        }

        // 3. Vault clear — the vault stops answering for the order, and an
        //    ERC-1155 lot comes back from its locker. Guarded for a borrower
        //    whose vault never existed (impossible for a posted listing).
        if (borrower != address(0)) {
            address vaultAddr = s.userVaipakamVaults[borrower];
            if (vaultAddr != address(0)) {
                VaipakamVaultImplementation vault = VaipakamVaultImplementation(vaultAddr);
                // #3205 part 2 — no ERC-721 approval outlives a fill (its
                // hooks grant and close it), so none is revoked; an ERC-1155
                // lot comes back from its escrow (nothing, after a fill).
                LibVaipakam.Offer storage offer = s.offers[uint256(offerId)];
                vault.revokeListingOrderHash(orderHash);
                if (LibLoanCollateral.assetType(offer) == LibVaipakam.AssetType.ERC1155) {
                    LibListingEscrow.close(vaultAddr, LibListingEscrow.key(true, offerId));
                }
            }
        }
    }
}
