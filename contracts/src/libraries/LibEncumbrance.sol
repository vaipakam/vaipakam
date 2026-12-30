// src/libraries/LibEncumbrance.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedger} from "./LibVaultLedger.sol";
import {LibPledgeRecord} from "./LibPledgeRecord.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibRevert} from "./LibRevert.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibRefinanceNetting} from "./LibRefinanceNetting.sol";
import {LibLendingBalance} from "./LibLendingBalance.sol";
import {LibLoanLien} from "./LibLoanLien.sol";
import {LibEntitlement} from "./LibEntitlement.sol";

/**
 * @title  LibEncumbrance
 * @notice #407 (2026-06-12) — vault encumbrance sub-ledger. Unified
 *         lien tracking for BOTH categories described in
 *         `docs/DesignsAndPlans/PerLoanCollateralLien.md`:
 *
 *           1. **Per-loan collateral lien** (§§2-6): created at
 *              `LoanFacet.initiateLoan` for ERC-20 LOANS only (#569
 *              D-1; an NFT rental has the rent lien, {setRentLien}); released / decremented
 *              / re-keyed on every loan-lifecycle terminal or slice
 *              flow that frees collateral (`RepayFacet.repayLoan`,
 *              `PrecloseFacet.precloseDirect` / `transferObligationViaOffer`,
 *              `DefaultedFacet.triggerDefault`, `RefinanceFacet`,
 *              `SwapToRepayFacet` / `SwapToRepayIntentFacet`,
 *              `PartialWithdrawalFacet`, the internal-match settlement).
 *              `ClaimFacet` does NOT touch the lien — release happens
 *              strictly upstream (see EncumbranceLifecycleMap.md §4.5).
 *
 *           2. **Offer-principal lock** (§7): created at
 *              `OfferCreateFacet._pullCreatorAssetsClassic` for ERC20
 *              Lender offers; released partial on each
 *              `OfferMatchFacet.matchOffers` consumption, final on
 *              cancel / single-fill accept / dust-close / lazy-expiry.
 *
 *         Both categories share one storage shape (`LibVaipakam.
 *         Encumbrance`) and one aggregate
 *         (the liened figure of the owner's vault record, #3379 B3). The withdraw guard
 *         in `VaultFactoryFacet.vaultWithdrawERC20` reads the aggregate
 *         and never has to distinguish kinds — it just asks "is this
 *         amount free?".
 *
 * @dev    Helpers are internal-only and operate directly on storage.
 *         No event emissions here — the calling facets emit their own
 *         lifecycle events; lien state-change events are a
 *         deliberately out-of-scope simplification (the aggregate map
 *         is queryable on-chain at any time).
 */
library LibEncumbrance {
    /// @notice Raised when a release attempt would underflow the
    ///         aggregate — a sign that the bookkeeping has drifted.
    ///         Surfaces loudly rather than silently saturating so
    ///         off-chain reconciliation can spot the cause.
    error EncumbranceUnderflow(
        address user,
        address asset,
        uint256 tokenId,
        uint256 requested,
        uint256 available
    );

    /// @notice Raised when create is called for a lien that already
    ///         has a non-released row at the same key — a sign of a
    ///         double-create bug. Defensive guard; the loan and offer
    ///         lifecycles each create at most once per key in practice.
    error EncumbranceAlreadyExists(uint256 key);

    /// @notice #3811 — a fill, a takeover or a withdrawal asked for more than
    ///         `owner`'s lending balance in `lendingAsset`. Nothing can draw
    ///         more than was set aside.
    error LendingBalanceInsufficient(address owner, address lendingAsset, uint256 requested, uint256 available);

    /// @notice #2814 / #3681 — raised when a withdrawal or a draw exceeds what
    ///         `holder` has in its reserve of `kind` for borrowing
    ///         `borrowingId` (0 payment, 1 collateral).
    error LoanReserveInsufficient(
        uint256 borrowingId,
        address holder,
        uint8 kind,
        uint256 requested,
        uint256 available
    );

    /// @notice #3681 — a reserve kind other than payment (0) or
    ///         collateral (1).
    error LoanReserveKindUnknown(uint8 kind);

    /// @notice #2342 — selector of `EncumbranceMutateFacet.syncTierExclusion`,
    ///         the host that re-derives a loan's VPFI fee-tier exclusion from
    ///         this ledger. Spelled from the signature rather than referenced
    ///         through the facet type because the host imports this library;
    ///         `TierExclusionTest` pins it to the compiled selector.
    bytes4 internal constant TIER_EXCLUSION_SYNC_SELECTOR =
        bytes4(keccak256("syncTierExclusion(uint256)"));

    /// @notice #3379 B3 part 2c-3c — selector of
    ///         `CollateralLienFacet.stateCollateralTerms`, the one host that
    ///         states a loan's terms to the borrower's vault (see
    ///         {stateTerms}). Spelled from the signature for the same reason
    ///         as the selector above; `VaultLienRowsTest` pins it.
    bytes4 internal constant STATE_COLLATERAL_TERMS_SELECTOR =
        bytes4(keccak256("stateCollateralTerms(uint256)"));

    // ─── Collateral lien — per-loan ─────────────────────────────────────

    /// @notice Create a collateral lien from a freshly-initiated loan.
    ///         Called from `LoanFacet.initiateLoan` AFTER the loan row
    ///         has been written (`loan.collateralAsset` / `Amount` /
    ///         `TokenId` / `Quantity` / `AssetType` already final).
    /// @dev    #569 lifecycle map decision D-1 (2026-06-13) — liened for
    ///         **ERC-20 LOANS only** (`loan.assetType == ERC20`),
    ///         covering ERC-20 + NFT collateral. NFT-RENTAL loans
    ///         (`assetType` ERC721/1155) pledge no collateral: their prepaid
    ///         rent and buffer sit under the rent lien ({setRentLien}), which
    ///         falls with each day's deduction. See
    ///         `docs/DesignsAndPlans/EncumbranceLifecycleMap.md` §2.
    function createCollateralLien(
        uint256 loanId,
        LibVaipakam.Loan storage loan
    ) internal {
        // D-1: only ERC-20 loans carry a collateral lien; a rental's prepaid
        // rent has its own ({setRentLien}).
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        // Tombstone re-use: a previously-released lien at the same
        // loanId is fine (loans aren't re-used, but defensive); a
        // currently-active lien is the double-create bug.
        if (lien.user != address(0) && !lien.released) {
            revert EncumbranceAlreadyExists(loanId);
        }

        (address asset, uint256 tokenId, uint256 amount) =
            _encodeCollateralFields(loan);

        LibVaipakam.AssetType cType = LibLoanCollateral.assetType(loan);

        s.loanCollateralLien[loanId] = LibVaipakam.Encumbrance({
            user: loan.borrower,
            asset: asset,
            tokenId: tokenId,
            amount: amount,
            assetType: cType,
            released: false
        });
        _row(loan.borrower, LibVaultLienTypes.COLLATERAL, loanId, asset, tokenId, amount, true);
        _stateTerms(loanId);
        _pledge(loanId, asset, cType, amount);
    }

    /// @notice Release a collateral lien in full. Idempotent — already-
    ///         released or empty rows are no-ops (so terminal paths
    ///         don't have to track whether the lien was already
    ///         released by a sibling facet).
    function releaseCollateralLien(uint256 loanId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        if (lien.released || lien.user == address(0)) return;
        // #3669 — a lien that backs a parked lender leg (an in-kind default
        // the token refused) is the lender side's: only the lender side's
        // release lifts it, and that release deletes the parked row first.
        // Every other release, the borrower claim's included, leaves it.
        if (s.parkedLenderLeg[loanId].collateralLien) return;
        // The end of the loan's row in the vault, stated by name with what is
        // left under it: a full draw alone leaves the row standing.
        uint256[] memory left = new uint256[](1);
        left[0] = lien.amount;
        LibVaultLedger.lienEnd(lien.user, loanId, left);
        _unpledge(loanId, lien.asset, lien.assetType, lien.amount);
        lien.released = true;
        // #569 round-7 P1 — zero the per-loan amount on release so a
        // released tombstone can never be mis-read as a live lien. The
        // `released` flag is the source of truth, but leaving a stale
        // non-zero `amount` is a footgun (it let `claimAsLenderWithRetry`
        // fold a bogus full-collateral claim off a released row). Callers
        // that read `.amount` now always see 0 once released.
        lien.amount = 0;
        notifyTierExclusion(loanId, false);
    }

    /// @notice Decrement an active collateral lien by `consumed`. Used
    ///         by any flow that legitimately moves SOME collateral out
    ///         of the borrower's vault while leaving the loan ACTIVE:
    ///           - a liquidation's part sale (slice swap),
    ///           - {RepayFacet._autoLiquidatePeriodShortfall} (periodic
    ///             interest shortfall slice),
    ///           - {RepayFacet} NFT-rental daily/partial deduction
    ///             (rental fee flowing to lender),
    ///           - internal-match partial consumption.
    ///         The lien struct stays alive; only `amount` (and the
    ///         aggregate) drops. Idempotent on already-released rows
    ///         (no-op).
    /// @dev    #407 PR 4 round-1 Codex P1 (2026-06-12) — Codex caught
    ///         that the original "release-on-terminal-only" model
    ///         blocked legitimate active-loan slice withdrawals.
    function decrementCollateralLien(uint256 loanId, uint256 consumed) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        if (lien.released || lien.user == address(0) || consumed == 0) return;
        if (consumed > lien.amount) {
            revert EncumbranceUnderflow(
                lien.user,
                lien.asset,
                lien.tokenId,
                consumed,
                lien.amount
            );
        }
        _row(lien.user, LibVaultLienTypes.COLLATERAL, loanId, lien.asset, lien.tokenId, consumed, false);
        _unpledge(loanId, lien.asset, lien.assetType, consumed);
        unchecked {
            lien.amount -= consumed;
        }
        notifyTierExclusion(loanId, false);
    }

    /// @notice Increment an active collateral lien by `added`. Used by
    ///         {AddCollateralFacet.addCollateral} when a borrower tops
    ///         up the existing pledge.
    /// @dev    #407 PR 4 round-1 Codex P2 (2026-06-12) — Codex caught
    ///         that `addCollateral` previously grew `loan.collateralAmount`
    ///         without growing the lien, leaving the top-up portion
    ///         withdrawable through other ERC20 surfaces (e.g. the VPFI
    ///         withdraw path).
    function incrementCollateralLien(uint256 loanId, uint256 added) internal {
        if (added == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];

        // #569 Codex #572 round-4 P1 — create-if-absent: a released / empty
        // lien is CREATED here, sized to `added` and keyed to the loan's
        // collateral identity, never to `collateralAmount`. A FallbackPending
        // loan keeps its lien from its opening through the fallback entry, so
        // a top-up (`AddCollateralFacet.addCollateral`) and a failed retry's
        // restore land on the live lien and add to it: a top-up is protected
        // immediately, even if it doesn't cure the loan in the same call.
        // No-op on NFT rentals (D-1).
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (lien.released || lien.user == address(0)) {
            if (loan.assetType != LibVaipakam.AssetType.ERC20) return;
            (address asset, uint256 tokenId, ) = _encodeCollateralFields(loan);
            LibVaipakam.AssetType cType = LibLoanCollateral.assetType(loan);
            s.loanCollateralLien[loanId] = LibVaipakam.Encumbrance({
                user: loan.borrower,
                asset: asset,
                tokenId: tokenId,
                amount: added,
                assetType: cType,
                released: false
            });
            _row(loan.borrower, LibVaultLienTypes.COLLATERAL, loanId, asset, tokenId, added, true);
            _stateTerms(loanId);
            _pledge(loanId, asset, cType, added);
        } else {
            _row(lien.user, LibVaultLienTypes.COLLATERAL, loanId, lien.asset, lien.tokenId, added, true);
            lien.amount += added;
            _pledge(loanId, lien.asset, lien.assetType, added);
        }
        notifyTierExclusion(loanId, false);
    }

    // ─── The final lender claim's reservation ───────────────────────────

    /// @notice Set the reservation on `loanId`'s final lender claim to exactly
    ///         `amount` of `asset` in `lender`'s vault. The claim's money sits
    ///         in the stored lender's vault but belongs to the lender
    ///         position's holder, so it is under a lien, in every ERC-20,
    ///         until that holder's claim takes it.
    /// @dev    A set, not an add: a final claim is written once and may be
    ///         rewritten (a parked leg released, a retry's result), and the
    ///         reservation always equals the row's amount. The asset is
    ///         recorded per loan and an earlier reservation is released under
    ///         the asset it was recorded in, so it always unwinds the figure
    ///         it raised (an in-kind claim names the collateral, a cash one
    ///         the principal). The one caller is `LibLenderSide`'s host.
    function setLenderProceeds(uint256 loanId, address lender, address asset, uint256 amount) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 had = s.lenderProceedsEncumbered[loanId];
        address hadAsset = s.lenderProceedsEncumberedAsset[loanId];
        if (had == amount && (amount == 0 || hadAsset == asset)) return;
        if (had != 0) _decrementAggregate(lender, hadAsset, 0, had);
        if (amount != 0) _lien(lender, asset, 0, amount);
        s.lenderProceedsEncumbered[loanId] = amount;
        s.lenderProceedsEncumberedAsset[loanId] = amount == 0 ? address(0) : asset;
        notifyTierExclusion(loanId, true);
    }

    /// @notice Release the reservation on `loanId`'s final lender claim in
    ///         full. Run by `LibLenderSide.markFinalClaimed`, the one step
    ///         every consumer of the claim passes, so no exit leaves it
    ///         standing. No-op when nothing is reserved.
    function releaseLenderProceeds(uint256 loanId, address lender) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.lenderProceedsEncumbered[loanId];
        if (reserved == 0) return;
        _decrementAggregate(lender, s.lenderProceedsEncumberedAsset[loanId], 0, reserved);
        s.lenderProceedsEncumbered[loanId] = 0;
        s.lenderProceedsEncumberedAsset[loanId] = address(0);
        notifyTierExclusion(loanId, true);
    }

    /// @notice #1209 — shrink a loan's lender-proceeds reservation by the part
    ///         of its terminal lender claim paid out to seller claims
    ///         (`SellerClaimFacet`), so the vault-withdraw guard lets that part
    ///         leave the stored lender's vault while the rest stays reserved for
    ///         the holder's claim. Only a reservation recorded under `asset`
    ///         shrinks, by at most what it holds. No-op otherwise.
    function reduceLenderProceeds(
        uint256 loanId,
        address lender,
        address asset,
        uint256 amount
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.lenderProceedsEncumbered[loanId];
        if (amount == 0 || reserved == 0 || s.lenderProceedsEncumberedAsset[loanId] != asset) return;
        uint256 take = amount < reserved ? amount : reserved;
        _decrementAggregate(lender, asset, 0, take);
        s.lenderProceedsEncumbered[loanId] = reserved - take;
        if (take == reserved) s.lenderProceedsEncumberedAsset[loanId] = address(0);
        notifyTierExclusion(loanId, true);
    }

    // ─── #1209 — seller-claim interest waiting in the seller's own vault ──

    /// @notice Reserve seller-claim interest just paid into `seller`'s own
    ///         vault until `SellerClaimFacet.claimAsSeller` withdraws it, so it
    ///         is neither spent as offer capital nor counted free. The tokens
    ///         are the seller's own, so this is no fee-tier exclusion.
    function encumberSellerInterest(
        uint256 loanId,
        address seller,
        address asset,
        uint256 amount
    ) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.sellerInterestHeld[loanId][seller][asset] += amount;
        _lien(seller, asset, 0, amount);
    }

    /// @notice Release the whole of `seller`'s waiting seller-claim interest on
    ///         `loanId` in `asset`, returning it for the withdraw.
    function releaseSellerInterest(
        uint256 loanId,
        address seller,
        address asset
    ) internal returns (uint256 amount) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        amount = s.sellerInterestHeld[loanId][seller][asset];
        if (amount == 0) return 0;
        s.sellerInterestHeld[loanId][seller][asset] = 0;
        _decrementAggregate(seller, asset, 0, amount);
    }

    // ─── #3744 — an offer's escrow held for its position token ─────────────

    /// @notice Keep `amount` of `asset` / `tokenId` in `creator`'s vault,
    ///         reserved for whoever holds offer position token
    ///         `positionToken`, because a step someone else triggered could
    ///         not pay that holder. Neither the creator's withdrawal nor any
    ///         other spend reaches it; the holder collects it.
    function holdForOfferToken(
        address creator,
        uint256 positionToken,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount
    ) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.offerTokenHeld[positionToken][asset][tokenId] == 0) {
            s.offerTokenHeldAssets[positionToken].push(
                LibVaipakam.OfferHeldAsset({asset: asset, kind: kind, tokenId: tokenId})
            );
        }
        s.offerTokenHeld[positionToken][asset][tokenId] += amount;
        s.offerTokenHeldFrom[positionToken] = creator;
        _row(creator, LibVaultLienTypes.OFFER_HOLD, LibVaultLienTypes.holdRef(positionToken, asset, tokenId), asset, tokenId, amount, true);
    }

    /// @notice Release the whole of what is held for `positionToken` in
    ///         `asset` / `tokenId`, for its collection. Returns the creator
    ///         whose vault holds it and the amount (zero when nothing is held).
    function releaseOfferTokenHold(uint256 positionToken, address asset, uint256 tokenId)
        internal
        returns (address creator, uint256 amount)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        amount = s.offerTokenHeld[positionToken][asset][tokenId];
        creator = s.offerTokenHeldFrom[positionToken];
        if (amount == 0) return (creator, 0);
        s.offerTokenHeld[positionToken][asset][tokenId] = 0;
        LibVaipakam.OfferHeldAsset[] storage rows = s.offerTokenHeldAssets[positionToken];
        for (uint256 i; i < rows.length; ++i) {
            if (rows[i].asset != asset || rows[i].tokenId != tokenId) continue;
            rows[i] = rows[rows.length - 1];
            rows.pop();
            break;
        }
        _row(creator, LibVaultLienTypes.OFFER_HOLD, LibVaultLienTypes.holdRef(positionToken, asset, tokenId), asset, tokenId, amount, false);
    }

    // ─── #2814 / #3681 / Borrowing A — the borrowing reserve ───────────

    /// @notice Reserve `amount` of `asset` that `holder` just placed in their
    ///         own vault for borrowing `borrowingId`: kind 0 the PAYMENT
    ///         reserve (the lending asset, drawn by an automatic extension's
    ///         charge and by the interest and due-date standing instructions
    ///         of any loan that counts in the borrowing), kind 1 the
    ///         COLLATERAL reserve (the collateral asset, moved into a loan's
    ///         collateral lien by the top-up instruction). Not free balance:
    ///         no other withdrawal reaches it, and it leaves only through those
    ///         draws or {unlienBorrowingReserve} for the depositor's own
    ///         withdrawal. The tokens are the depositor's own, so this is no
    ///         fee-tier exclusion, and the collateral reserve is NOT pledged:
    ///         it counts in no lien and no pledged total until a top-up moves
    ///         it. One reserve per borrowing (BorrowingDesign §5).
    /// @return reserved What the holder has in that reserve after it.
    function lienBorrowingReserve(uint256 borrowingId, address holder, uint8 kind, uint256 amount)
        internal
        returns (uint256 reserved)
    {
        mapping(address => uint256) storage row = _reserveRow(borrowingId, kind);
        reserved = row[holder] + amount;
        if (amount == 0) return reserved;
        row[holder] = reserved;
        // #3379 B3 part 2c-3a — the vault row is not written here: the
        // holder's `Reserve` commitment widened it in the vault, in the same
        // call, before this booking (`VaultCommitments.openCommitted`).
    }

    /// @notice Release `amount` of `holder`'s reserve of `kind` for
    ///         `borrowingId` back to free balance, for a draw or the
    ///         depositor's withdrawal, which run straight after (a collateral
    ///         top-up re-encumbers it at once as collateral). Reverts
    ///         {LoanReserveInsufficient} past what is reserved.
    /// @return left What is left in that reserve.
    function unlienBorrowingReserve(
        uint256 borrowingId,
        address holder,
        uint8 kind,
        address asset,
        uint256 amount
    ) internal returns (uint256 left) {
        mapping(address => uint256) storage row = _reserveRow(borrowingId, kind);
        uint256 reserved = row[holder];
        if (amount > reserved) {
            revert LoanReserveInsufficient(borrowingId, holder, kind, amount, reserved);
        }
        if (amount == 0) return reserved;
        unchecked {
            left = reserved - amount;
        }
        row[holder] = left;
        _row(holder, LibVaultLienTypes.RESERVE, LibVaultLienTypes.reserveRef(borrowingId, kind), asset, 0, amount, false);
    }

    function _reserveRow(uint256 borrowingId, uint8 kind)
        private
        view
        returns (mapping(address => uint256) storage)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (kind == 0) return s.borrowingPaymentReserve[borrowingId];
        if (kind == 1) return s.borrowingCollateralReserve[borrowingId];
        revert LoanReserveKindUnknown(kind);
    }

    // ─── #3760 — an advance's set-aside, in the lender side's vault ───────

    /// @notice Reserve `amount` of `asset` in `owner`'s vault for loan
    ///         `loanId`'s advance (LenderCashOutDesign §6.4): money that
    ///         arrived for the lender position and was booked to the advance,
    ///         waiting to move to the slot owner. Not the holder's: no claim,
    ///         roll or re-commit reaches it, and the vault's free balance
    ///         excludes it. The per-loan figure lives on the advance record;
    ///         this ticks only the shared aggregate. No fee-tier exclusion:
    ///         the advance is a principal-asset debt of the position, not a
    ///         party's VPFI.
    function lienAdvanceSetAside(address owner, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _lien(owner, asset, 0, amount);
    }

    /// @notice Release `amount` of an advance's set-aside reservation from
    ///         `owner`'s aggregate, for its payout to the slot owner or its
    ///         move with the position (consolidation re-liens it under the new
    ///         owner).
    function unlienAdvanceSetAside(address owner, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _decrementAggregate(owner, asset, 0, amount);
    }

    // ─── An NFT rental's prepaid rent ────────────────────────────────────

    /// @notice A rental's prepaid rent and buffer were to be put under the
    ///         loan's lien, but `user`'s vault has less of `asset` free.
    error RentPrepayNotCovered(uint256 loanId, address user, address asset, uint256 requested, uint256 available);

    /// @notice Set the lien on rental `loanId`'s prepaid rent and buffer to
    ///         exactly `amount`, in the vault of the borrower the loan
    ///         records. The money stays in the renter's own vault for the
    ///         whole rental but is no longer theirs to spend: it pays the
    ///         rent, and what is left goes to the borrower position's holder.
    /// @dev    A set, not an add: every step that spends the prepayment lowers
    ///         the lien to what remains BEFORE the money leaves, so it always
    ///         equals `prepayAmount + bufferAmount` while the rental is open,
    ///         and the refund the borrower's claim names once it has ended.
    ///         Raising it is refused unless the vault has the rise free, so a
    ///         rental never opens, and never passes to a new renter, on rent
    ///         that is not there. An earlier lien is released from the vault
    ///         it was recorded in. Not pledged collateral: it is not in the
    ///         asset's pledged total and states no collateral terms.
    function setRentLien(uint256 loanId, address user, address asset, uint256 amount) internal {
        LibVaipakam.RentLien storage r = LibVaipakam.storageSlot().rentLien[loanId];
        uint256 had = r.amount;
        if (had != 0 && (r.user != user || r.asset != asset)) {
            _decrementAggregate(r.user, r.asset, 0, had);
            had = 0;
        }
        if (amount > had) {
            uint256 rise = amount - had;
            uint256 free = vaultFree(user, true, asset, 0);
            if (free < rise) revert RentPrepayNotCovered(loanId, user, asset, rise, free);
            _lien(user, asset, 0, rise);
        } else if (amount < had) {
            _decrementAggregate(user, asset, 0, had - amount);
        }
        (r.user, r.asset, r.amount) = amount == 0 ? (address(0), address(0), 0) : (user, asset, amount);
    }

    // ─── #998 S10 (#1006) Class B — ACTIVE-loan held reservation ─────────────
    //
    // A DEDICATED per-loan reservation for a mid-loan Class B lender-share park
    // (`LibCloseoutFreeze._parkActiveLenderShare`), kept SEPARATE from the
    // single-terminal `lenderProceedsEncumbered` ledger so an active park's
    // reservation (payment asset) and a later in-kind terminal reservation
    // (collateral asset) coexist on ONE loan without tripping the single-asset
    // assert (Codex #1122-rework fresh-round P1). The aggregate is asset-keyed, so
    // both land in different slots; only the per-loan ledger was single-asset.

    /// @notice Reserve `amount` of `asset` held for the lender, under a per-loan
    ///         (amount, asset) record distinct from {setLenderProceeds}. `+=`
    ///         accumulates — an active loan may freeze several inline shares (all
    ///         in the same payment asset, so the per-loan asset stays consistent).
    function encumberActiveHeld(
        uint256 loanId,
        address lender,
        address asset,
        uint256 amount
    ) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.heldForLenderEncumbered[loanId] == 0) {
            s.heldForLenderEncumberedAsset[loanId] = asset;
        } else {
            assert(s.heldForLenderEncumberedAsset[loanId] == asset);
        }
        _lien(lender, asset, 0, amount);
        s.heldForLenderEncumbered[loanId] += amount;
        notifyTierExclusion(loanId, true);
    }

    /// @notice Release the active-held reservation in full, under the RECORDED
    ///         asset (loan-keyed) so it unwinds the exact aggregate the reserve
    ///         ticked even after a migration re-pointed `loan.lender`. Idempotent
    ///         no-op when nothing was parked. Called where the held store is taken
    ///         ({LibLenderSide.takeHeld}), before the money leaves.
    function releaseActiveHeld(uint256 loanId, address lender) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.heldForLenderEncumbered[loanId];
        if (reserved == 0) return;
        address asset = s.heldForLenderEncumberedAsset[loanId];
        _decrementAggregate(lender, asset, 0, reserved);
        s.heldForLenderEncumbered[loanId] = 0;
        s.heldForLenderEncumberedAsset[loanId] = address(0);
        notifyTierExclusion(loanId, true);
    }

    /// @notice #1209 — release `amount` of the active-held reservation, held
    ///         under `lender`'s aggregate, when that much of the held balance
    ///         leaves for a seller at a sale. Never more than is reserved.
    function releaseActiveHeldPart(uint256 loanId, address lender, uint256 amount) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.heldForLenderEncumbered[loanId];
        if (amount > reserved) amount = reserved;
        if (amount == 0) return;
        _decrementAggregate(lender, s.heldForLenderEncumberedAsset[loanId], 0, amount);
        s.heldForLenderEncumbered[loanId] = reserved - amount;
        if (reserved == amount) s.heldForLenderEncumberedAsset[loanId] = address(0);
        notifyTierExclusion(loanId, true);
    }

    /// @notice #2440 — keep an open loan's held reservation within what is now
    ///         held for the lender. A move of `heldForLender` whose token
    ///         delivered less than it sent (consolidation into the position
    ///         holder's vault) leaves the held figure below the reservation
    ///         re-keyed beside it, which would lock that much of the holder's
    ///         unrelated balance. Releases the excess from `holder`'s vault,
    ///         where the re-key already put it. No-op when it fits.
    function capActiveHeld(uint256 loanId, address holder, uint256 held) internal {
        uint256 reserved = LibVaipakam.storageSlot().heldForLenderEncumbered[loanId];
        if (reserved > held) releaseActiveHeldPart(loanId, holder, reserved - held);
    }

    /// @notice Migrate the active-held reservation `oldLender → newUser` when the
    ///         lender position moves (consolidation / sale) and the held follows.
    ///         Moves ONLY the aggregate; the per-loan record is loan-keyed and
    ///         untouched, so a later `releaseActiveHeld(loanId, loan.lender)` (now
    ///         `newUser`) unwinds the right bucket. Mirrors {rekeyLienToHolder}'s
    ///         lender branch. Reads `oldLender` from the live loan, so callers
    ///         invoke it BEFORE re-anchoring `loan.lender`. No-op when nothing is
    ///         reserved or the holder is unchanged.
    function migrateActiveHeld(uint256 loanId, address newUser) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.heldForLenderEncumbered[loanId];
        if (reserved == 0) return;
        address oldLender = s.loans[loanId].lender;
        if (newUser == oldLender) return;
        address asset = s.heldForLenderEncumberedAsset[loanId];
        _decrementAggregate(oldLender, asset, 0, reserved);
        _lien(newUser, asset, 0, reserved);
        notifyTierExclusion(loanId, true);
    }

    // ─── #661 — borrower default-surplus reservation (mirror of #592) ───────

    /// @notice #661 — reserve a VPFI borrower-surplus against the unstake path,
    ///         the borrower-side analog of {setLenderProceeds}. A liquid
    ///         default / liquidation returns the surplus to the borrower's vault
    ///         as a `borrowerClaims` row; without this reservation a borrower who
    ///         transferred their position could `withdrawVPFIFromVault` it before
    ///         the current holder claims. Records the asset once per loan
    ///         (always the principal asset here) and adds to the per-loan amount
    ///         + the shared `encumbered` aggregate.
    ///
    ///         #954 (§2.1) — now called for EVERY ERC20 borrower-surplus
    ///         freeze on the sanctioned swap-to-repay close-out, not just
    ///         VPFI. Any tracked ERC20 minus `s.encumbered` is spendable via
    ///         the signed-offer materialisation path, so a transferred-away
    ///         stored borrower could consume a non-VPFI frozen surplus before
    ///         the current holder claims. The asset-keyed aggregate handles
    ///         any principal asset; the VPFI-only note was a call-site
    ///         convention, never a body constraint.
    function encumberBorrowerProceeds(
        uint256 loanId,
        address borrower,
        address asset,
        uint256 amount
    ) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.borrowerProceedsEncumbered[loanId] == 0) {
            s.borrowerProceedsEncumberedAsset[loanId] = asset;
        } else {
            assert(s.borrowerProceedsEncumberedAsset[loanId] == asset);
        }
        _lien(borrower, asset, 0, amount);
        s.borrowerProceedsEncumbered[loanId] += amount;
        notifyTierExclusion(loanId, false);
    }

    /// @notice #2795 — move the borrower-surplus reservation `oldBorrower →
    ///         newUser` when the borrower position moves on an OPEN loan and
    ///         the held extra moves with it ({LibConsolidation}). Moves only the
    ///         aggregate; the per-loan record is loan-keyed, so a later
    ///         {releaseBorrowerProceeds}(loanId, loan.borrower) — now `newUser`
    ///         — unwinds the right bucket. The borrower-side mirror of
    ///         {migrateActiveHeld}. Reads `oldBorrower` from the live loan, so
    ///         callers invoke it BEFORE re-anchoring `loan.borrower`. No-op
    ///         when nothing is reserved or the holder is unchanged.
    function migrateBorrowerHeld(uint256 loanId, address newUser) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.borrowerProceedsEncumbered[loanId];
        if (reserved == 0) return;
        address oldBorrower = s.loans[loanId].borrower;
        if (newUser == oldBorrower) return;
        address asset = s.borrowerProceedsEncumberedAsset[loanId];
        _decrementAggregate(oldBorrower, asset, 0, reserved);
        _lien(newUser, asset, 0, reserved);
        notifyTierExclusion(loanId, false);
    }

    /// @notice #2795 — keep the borrower-surplus reservation within what is
    ///         now held, after a move of the held extra whose token delivered
    ///         less than it sent. Releases the excess from `holder`'s aggregate
    ///         (where {migrateBorrowerHeld} already put it). The borrower-side
    ///         mirror of {capActiveHeld}.
    function capBorrowerHeldReservation(uint256 loanId, address holder, uint256 held) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.borrowerProceedsEncumbered[loanId];
        if (reserved <= held) return;
        address asset = s.borrowerProceedsEncumberedAsset[loanId];
        _decrementAggregate(holder, asset, 0, reserved - held);
        s.borrowerProceedsEncumbered[loanId] = held;
        if (held == 0) s.borrowerProceedsEncumberedAsset[loanId] = address(0);
        notifyTierExclusion(loanId, false);
    }

    /// @notice #661 — release a loan's VPFI borrower-surplus reservation (see
    ///         {encumberBorrowerProceeds}). Called from `ClaimFacet.claimAsBorrower`
    ///         immediately BEFORE the surplus withdraw, so the withdraw guard
    ///         sees it as free. Idempotent + keyed off the per-loan record → a
    ///         no-op for every loan that never reserved. Releases under the asset
    ///         RECORDED at reserve time, so the decrement always matches.
    function releaseBorrowerProceeds(
        uint256 loanId,
        address borrower
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 reserved = s.borrowerProceedsEncumbered[loanId];
        if (reserved == 0) return;
        address asset = s.borrowerProceedsEncumberedAsset[loanId];
        _decrementAggregate(borrower, asset, 0, reserved);
        s.borrowerProceedsEncumbered[loanId] = 0;
        s.borrowerProceedsEncumberedAsset[loanId] = address(0);
        notifyTierExclusion(loanId, false);
    }

    // ─── Parked settlement leg — #3669 ──────────────────────────────────

    /// @notice Lien `amount` of `asset` (ERC-20) in `payer`'s vault for a
    ///         settlement leg a token refused to deliver to its payee
    ///         (`SettlementLegFacet`). The caller has already moved the amount
    ///         into `payer`'s vault. The per-loan record is the parked row in
    ///         `LibVaipakam.Storage.parkedLenderLeg`, which names the payer
    ///         and the amount, so {releaseParkedLeg} always unwinds the bucket
    ///         this filled.
    function encumberParkedLeg(address payer, address asset, uint256 amount) internal {
        if (amount == 0) return;
        // #3396 PK-1 — the backstop at the one writer of a parked leg's lien:
        // a park never takes the vault's liened figure above what it holds
        // (the lesser of its record and its token balance), whatever the
        // site. Every park site checks the free balance first, so this only
        // fails closed on a sizing slip.
        (uint256 holding, uint256 liened,) = LibVaultLedger.figures(payer, asset, 0);
        uint256 raw = IERC20(asset).balanceOf(LibVaipakam.storageSlot().userVaipakamVaults[payer]);
        if (raw < holding) holding = raw;
        if (liened + amount > holding) {
            revert IVaipakamErrors.ParkedLegOverLiened(payer, asset, amount, liened, holding);
        }
        _lien(payer, asset, 0, amount);
    }

    /// @notice Release a parked leg's lien (see {encumberParkedLeg}) just
    ///         before the release moves it out of `payer`'s vault.
    function releaseParkedLeg(address payer, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _decrementAggregate(payer, asset, 0, amount);
    }

    // ─── Rate auction liens — #4132 ──────────────────────────────────────

    /// @notice An auction or bid lien was asked to release more than it holds.
    error AuctionHoldInsufficient(uint256 id, uint256 requested, uint256 held);

    /// @notice Hold `amount` more of an auction's collateral, already in the
    ///         borrower's vault as free balance, under the auction's lien.
    ///         The one writer, with {unlienAuctionCollateral}, of
    ///         `RateAuction.collateralHeld`; both also move the owner's
    ///         `auctionHeld` total and the auction's own lien row in that
    ///         vault, with its liened figure (tokenId 0), so the held amount
    ///         is never free balance, the vault itself refuses a release past
    ///         what this auction holds, and the figures cannot drift apart
    ///         (AUC-074). The collateral is
    ///         NOT counted as pledged: an auction pays no fee and must not
    ///         move the concentration cap for every borrower of the asset
    ///         (design section 13, item 5).
    function lienAuctionCollateral(uint256 auctionId, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        a.collateralHeld += amount;
        s.auctionHeld[a.borrower][a.collateralAsset] += amount;
        _row(a.borrower, LibVaultLienTypes.AUCTION_COLLATERAL, auctionId, a.collateralAsset, 0, amount, true);
    }

    /// @notice Release `amount` of an auction's collateral lien: to free
    ///         balance (a release) or to a loan's own collateral lien (a
    ///         settle). Reverts past what the auction holds, so nothing can
    ///         release collateral already moved to a loan.
    function unlienAuctionCollateral(uint256 auctionId, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        uint256 held = a.collateralHeld;
        if (amount > held) revert AuctionHoldInsufficient(auctionId, amount, held);
        unchecked {
            a.collateralHeld = held - amount;
            s.auctionHeld[a.borrower][a.collateralAsset] -= amount;
        }
        _row(a.borrower, LibVaultLienTypes.AUCTION_COLLATERAL, auctionId, a.collateralAsset, 0, amount, false);
    }

    /// @notice Hold `amount` more of a bidder's money, already in the
    ///         bidder's vault as free balance, under the bid's own lien row
    ///         there. The one writer, with {unlienAuctionBid}, of
    ///         `AuctionBid.held`.
    function lienAuctionBid(uint256 bidId, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        address asset = s.rateAuctions[b.auctionId].lendingAsset;
        b.held += amount;
        s.auctionHeld[b.bidder][asset] += amount;
        _row(b.bidder, LibVaultLienTypes.AUCTION_BID, bidId, asset, 0, amount, true);
    }

    /// @notice Release `amount` of a bid's lien: to free balance (a release)
    ///         or to the loan's principal (a settle). Reverts past what the
    ///         bid holds, so nothing can release money already lent.
    function unlienAuctionBid(uint256 bidId, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        address asset = s.rateAuctions[b.auctionId].lendingAsset;
        uint256 held = b.held;
        if (amount > held) revert AuctionHoldInsufficient(bidId, amount, held);
        unchecked {
            b.held = held - amount;
            s.auctionHeld[b.bidder][asset] -= amount;
        }
        _row(b.bidder, LibVaultLienTypes.AUCTION_BID, bidId, asset, 0, amount, false);
    }

    // ─── Fill collateral lien — #3851 ───────────────────────────────────

    /// @notice Lien `amount` of `borrower`'s ERC-20 `asset`, just funded into
    ///         its vault as the collateral of a borrower side built in the call
    ///         (#3851: the instant borrower's request, which no longer rests
    ///         as an offer whose lien would hold it). Placed by the builder in
    ///         the step that funds it, before any fee is drawn, and released by
    ///         the match core ({releaseFillCollateral}) only after the loan's
    ///         own collateral lien exists, so a fee drawn in the same asset can
    ///         never spend it. Held in the shared `encumbered` aggregate
    ///         (tokenId 0), so it is not free balance; it lives only inside the
    ///         one call that funds and fills it.
    function lienFillCollateral(address borrower, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _lien(borrower, asset, 0, amount);
    }

    /// @notice Release a fill collateral lien ({lienFillCollateral}) once the
    ///         loan's collateral lien covers what the loan took; the rest is
    ///         free balance again.
    function releaseFillCollateral(address borrower, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _decrementAggregate(borrower, asset, 0, amount);
    }

    /// @notice Lien `amount` of `lender`'s ERC-20 `asset` as the principal
    ///         of a lender side built in the call (#4132: a rate auction's
    ///         filled bid, moved here from the bid's lien in the same step).
    ///         Released by the match core ({releaseFillPrincipal}) in the step
    ///         that delivers it, so the money is never free in between. Held
    ///         in the shared `encumbered` aggregate (tokenId 0); it lives only
    ///         inside the one call that places and draws it.
    function lienFillPrincipal(address lender, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _lien(lender, asset, 0, amount);
    }

    /// @notice Release a fill principal lien ({lienFillPrincipal}) as the
    ///         match core delivers the principal.
    function releaseFillPrincipal(address lender, address asset, uint256 amount) internal {
        if (amount == 0) return;
        _decrementAggregate(lender, asset, 0, amount);
    }

    // ─── Lending balance lien — #3811 ─────────────────────────────────────

    /// @notice Lien `amount` of `owner`'s just-deposited (or already free)
    ///         `lendingAsset` as the owner's lending balance: the one amount,
    ///         per owner and lending asset, that only the owner's Auto-lend
    ///         slots on that asset may lend. Held both in the balance and in
    ///         the shared `encumbered` aggregate (tokenId 0), so it is not free
    ///         balance and only a fill or {unlienLendingBalance} releases it.
    ///         Also moves the asset's Set aside total and keeps the keeper
    ///         feed of funded balances, and moves the balance's
    ///         waiting-since time (#4163). One of the two writers of the
    ///         balance; nothing else writes it. The caller MUST already
    ///         hold `amount` free in `owner`'s vault, and then reconciles the
    ///         ledger (`MarketLedgerFacet.syncBalance`).
    ///         `renewLoan` non-zero = a roll or recommit of what that loan
    ///         returned: the vault widens the row itself, only as a renewal of
    ///         a loan the row funded and within the renewal terms its owner
    ///         signed (`VaultLedger.lienRenew`); `closes` = the loan's last
    ///         return. Zero = the owner's own `LendingBalance` commitment,
    ///         which already widened the row in the vault in the same call.
    ///         Returns what the balance grew by: `amount`, or on a renewal
    ///         only its principal where the owner's terms do not renew
    ///         interest (the interest then stays free in the vault).
    function lienLendingBalance(
        address owner,
        address lendingAsset,
        uint256 amount,
        uint256 renewLoan,
        bool closes
    ) internal returns (uint256) {
        if (amount == 0) return 0;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (renewLoan != 0) {
            // The vault counts as returned principal only what it recorded as
            // arrived while the loan was open, and on the last return the
            // principal the final repayment paid: a roll runs only on a loan
            // repaid in full, whose record keeps that figure. What it set
            // aside is what the balance grows by.
            amount = LibVaultLedger.lienRenew(
                owner, lendingAsset, renewLoan, amount, closes ? s.loans[renewLoan].principal : 0, closes
            );
        }
        uint256 before = s.lendingBalance[owner][lendingAsset];
        s.lendingBalance[owner][lendingAsset] = before + amount;
        // #4163 — the balance's waiting-since time moves with the arrival.
        LibLendingBalance.noteArrival(owner, lendingAsset, before, amount);
        s.setAsideByAsset[lendingAsset] += amount;
        LibLendingBalance.syncFeed(owner, lendingAsset);
        return amount;
    }

    /// @notice Release `amount` of `owner`'s lending balance to free balance:
    ///         a fill drawing its principal (the slice offer then liens it as
    ///         its own principal), a takeover paying the outgoing holder, or
    ///         the owner's withdrawal. Reverts {LendingBalanceInsufficient}
    ///         past the balance, so nothing can draw more than was set aside.
    function unlienLendingBalance(address owner, address lendingAsset, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 balance = s.lendingBalance[owner][lendingAsset];
        if (amount > balance) revert LendingBalanceInsufficient(owner, lendingAsset, amount, balance);
        unchecked {
            s.lendingBalance[owner][lendingAsset] = balance - amount;
        }
        uint256 setAside = s.setAsideByAsset[lendingAsset];
        s.setAsideByAsset[lendingAsset] = setAside > amount ? setAside - amount : 0;
        _row(owner, LibVaultLienTypes.LENDING_MANDATE, uint256(uint160(lendingAsset)), lendingAsset, 0, amount, false);
        LibLendingBalance.syncFeed(owner, lendingAsset);
    }

    /// @notice Re-create a collateral lien from the loan row's
    ///         current `(borrower, collateralAsset, …, collateralAmount)`
    ///         encoding. Used by the obligation transfer
    ///         ({PrecloseFacet.transferObligationViaOffer}), which re-locks
    ///         the continuing loan's collateral under the new borrower.
    ///         The FallbackPending -> Active cure does NOT use it: since
    ///         #1566 slice 2 the fallback custody is already in the
    ///         borrower's vault under the loan's lien (re-created at
    ///         fallback entry by {incrementCollateralLien}), so a cure
    ///         re-creates nothing.
    /// @dev    Tombstone-safe — if a `released:true` lien is already at
    ///         the slot it's overwritten with a fresh `released:false`
    ///         row. The aggregate is bumped only by the new amount
    ///         (any old residual was already drained at release).
    ///         #407 PR 4 round-1 Codex P1 #2 (2026-06-12).
    ///         #3379 B3 part 2c-3c — it states no loan terms to the vault:
    ///         the caller does, through `CollateralLienFacet.stateCollateralTerms`,
    ///         once the row's position tokens are final (after the borrower
    ///         position moves on a handover).
    function recreateCollateralLien(
        uint256 loanId,
        LibVaipakam.Loan storage loan
    ) internal {
        // #569 D-1 — NFT-rental loans are never liened; recreate is a
        // no-op for them (consistent with `createCollateralLien`).
        if (loan.assetType != LibVaipakam.AssetType.ERC20) return;

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (address asset, uint256 tokenId, uint256 amount) =
            _encodeCollateralFields(loan);
        LibVaipakam.AssetType cType = LibLoanCollateral.assetType(loan);
        s.loanCollateralLien[loanId] = LibVaipakam.Encumbrance({
            user: loan.borrower,
            asset: asset,
            tokenId: tokenId,
            amount: amount,
            assetType: cType,
            released: false
        });
        _row(loan.borrower, LibVaultLienTypes.COLLATERAL, loanId, asset, tokenId, amount, true);
        _pledge(loanId, asset, cType, amount);
        notifyTierExclusion(loanId, false);
    }

    /// @notice Re-key a collateral lien from one loan id to another
    ///         when the old loan closes + the new loan inherits the
    ///         same collateral identity. On the `sameKey` path the lien
    ///         stays on the same `(user, asset, tokenId)` tuple → the
    ///         aggregate does NOT change and the collateral never leaves
    ///         the vault.
    /// @dev    #576 — LIVE. `RefinanceFacet._refinanceLoanLogic` calls this
    ///         in place of the legacy return-old + pledge-fresh model: the
    ///         collateral stays in `oldLoan.borrower`'s vault and the lien
    ///         retags old→new via the `sameKey` branch (no aggregate change,
    ///         no second collateral lock). RefinanceFacet pins the new loan's
    ///         `borrower` + collateral identity to the old loan's BEFORE
    ///         calling, so `sameKey` always holds for a refinance carry-over
    ///         (the offer pledges no fresh collateral and `initiateLoan`
    ///         skips the fresh lien — see the refinance-origin skips there).
    ///         #576 Codex round-7 P1 — this is now STRICT: it performs the
    ///         retag ONLY when the old lien's key matches the new loan
    ///         EXACTLY (`sameKey`), and returns `false` otherwise WITHOUT
    ///         mutating any lien. The previous `!sameKey` release+create
    ///         fallback was unsafe on the carry-over path: a carry-over offer
    ///         pledges NO fresh collateral, so creating a fresh lien for the
    ///         new borrower would back the replacement loan with an
    ///         accounting-only lien against an empty vault. The borrower-
    ///         migration race reaches `!sameKey` (old lien keyed to the
    ///         migrated-in borrower B, new loan borrower A after the NFT
    ///         returns to A); the caller (RefinanceFacet) reverts the whole
    ///         accept-and-refinance when this returns `false`.
    /// @return retagged True iff a same-key retag was performed; false means
    ///         the caller must reject the carry-over (no state was changed).
    function rekeyCollateralLienOnRefinance(
        uint256 oldLoanId,
        uint256 newLoanId,
        LibVaipakam.Loan storage newLoan
    ) internal returns (bool retagged) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage oldLien = s.loanCollateralLien[oldLoanId];
        if (oldLien.released || oldLien.user == address(0)) return false;

        // Compare the new loan's collateral encoding against the old
        // lien. If they match (no collateral change), just retag —
        // aggregate stays as-is. If they differ, release + create so
        // the aggregate ticks correctly under each (user, asset,
        // tokenId) tuple.
        (address newAsset, uint256 newTokenId, uint256 newAmount) =
            _encodeCollateralFields(newLoan);
        bool sameKey =
            oldLien.user == newLoan.borrower &&
            oldLien.asset == newAsset &&
            oldLien.tokenId == newTokenId &&
            oldLien.amount == newAmount &&
            oldLien.assetType == LibLoanCollateral.assetType(newLoan);

        if (sameKey) {
            // #3379 B3 part 3 — the old loan's row ends and the same amount
            // stands under a new row, same vault; the new loan's terms are
            // stated below, once its lien record exists.
            LibVaultLedger.lienReplace(oldLien.user, oldLoanId, newLoanId);
            // Same (user, asset, tokenId, amount, kind) → just move
            // the record key.
            s.loanCollateralLien[newLoanId] = LibVaipakam.Encumbrance({
                user: oldLien.user,
                asset: oldLien.asset,
                tokenId: oldLien.tokenId,
                amount: oldLien.amount,
                assetType: oldLien.assetType,
                released: false
            });
            // #4399 — the total is unchanged; a running count is told the
            // lien moved loan ids, in case the move crosses its cursor.
            // PRC-630: each loan's own standing decides whether its lien
            // counts, so a re-key between a priced and an unpriced loan
            // adds or takes off the amount instead of moving it.
            bool oldCounts = _counts(oldLoanId, oldLien.assetType);
            bool newCounts = _counts(newLoanId, oldLien.assetType);
            if (oldCounts && newCounts) {
                LibPledgeRecord.move(oldLoanId, newLoanId, oldLien.asset, oldLien.amount);
            } else if (oldCounts) {
                LibPledgeRecord.sub(oldLoanId, oldLien.asset, oldLien.amount);
            } else if (newCounts) {
                LibPledgeRecord.add(newLoanId, oldLien.asset, oldLien.amount);
            }
            oldLien.released = true;
            // #576 Codex P3 — zero the old per-loan amount on retag, matching
            // `releaseCollateralLien`'s tombstone discipline. The aggregate is
            // deliberately NOT decremented here (the collateral physically
            // stays put and is now counted under `newLoanId`'s live lien), but
            // a released row with a stale non-zero `amount` would let an
            // old-loan reader (e.g. `MetricsFacet.getLoanCollateralLien`)
            // mis-report the full collateral as still liened against the
            // refinanced-away loan. The `released` flag is the source of truth;
            // zeroing `amount` removes the footgun.
            oldLien.amount = 0;
            _stateTerms(newLoanId);
            notifyTierExclusion(oldLoanId, false);
            return true;
        }
        // !sameKey — the old lien's key no longer matches the new loan (e.g.
        // the target obligation migrated to a different borrower since the
        // carry-over offer was created). Do NOT fall back to release+create:
        // the carry-over offer deposited no fresh collateral, so that would
        // leave the replacement loan backed by an accounting-only lien against
        // an empty vault. Signal the mismatch; the caller rejects the refinance.
        return false;
    }

    // ─── Offer lien — per offer ─────────────────────────────────────────

    /// @notice Create the lien on what an offer's creator set aside for it
    ///         (`LibOfferCreate.creatorStake`, the one rule): an ERC-20 lender
    ///         offer's principal, a borrower offer's collateral (ERC-20 or
    ///         NFT) or a rental's prepayment.
    ///         With `rowOpened` the creator's vault already opened the lien's
    ///         row under the creator's commitment (#3379 B3 part 2c), so only
    ///         the Diamond's own record is written here.
    function createOfferPrincipalLien(
        uint256 offerId,
        address creator,
        LibVaipakam.AssetType kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool rowOpened
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.offerPrincipalLien[offerId];
        if (lien.user != address(0) && !lien.released) {
            revert EncumbranceAlreadyExists(offerId);
        }

        s.offerPrincipalLien[offerId] = LibVaipakam.Encumbrance({
            user: creator,
            asset: asset,
            tokenId: tokenId,
            amount: amount,
            assetType: kind,
            released: false
        });
        if (!rowOpened) _row(creator, LibVaultLienTypes.OFFER_PRINCIPAL, offerId, asset, tokenId, amount, true);
    }

    /// @notice Decrement the offer-principal lock by `consumed` — used
    ///         on each `OfferMatchFacet.matchOffers` partial-fill
    ///         where the matched lender amount flows out of the
    ///         creator's vault.
    function decrementOfferPrincipalLien(
        uint256 offerId,
        uint256 consumed
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.offerPrincipalLien[offerId];
        if (lien.released || lien.user == address(0)) return;
        if (consumed > lien.amount) {
            // Defensive — the matcher's accounting shouldn't ever
            // overshoot, but if it does, fail loud so we can spot
            // the drift in tests rather than silently saturate.
            revert EncumbranceUnderflow(
                lien.user,
                lien.asset,
                lien.tokenId,
                consumed,
                lien.amount
            );
        }
        _row(lien.user, LibVaultLienTypes.OFFER_PRINCIPAL, offerId, lien.asset, lien.tokenId, consumed, false);
        unchecked {
            lien.amount -= consumed;
        }
    }

    /// @notice Grow the offer-principal lock by `added` — used when a
    ///         lender raises an unaccepted offer's `amountMax` via
    ///         `OfferMutateFacet.setOfferAmount` / `modifyOffer`, which
    ///         pulls the extra principal into the creator's vault. The
    ///         lock must grow in lock-step so the new principal is
    ///         protected by the withdraw chokepoint. No-op on an
    ///         absent / already-released row (defensive — the mutate
    ///         path only reaches here for a live ERC20 lender offer that
    ///         already carries a lock from offer-create).
    function incrementOfferPrincipalLien(
        uint256 offerId,
        uint256 added
    ) internal {
        if (added == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.offerPrincipalLien[offerId];
        if (lien.released || lien.user == address(0)) return;
        _row(lien.user, LibVaultLienTypes.OFFER_PRINCIPAL, offerId, lien.asset, lien.tokenId, added, true);
        lien.amount += added;
    }

    /// @notice Release the offer-principal lock in full. Used on
    ///         cancel / single-fill accept / dust-close / lazy-expiry.
    ///         Idempotent (already-released rows are no-ops).
    function releaseOfferPrincipalLien(uint256 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.offerPrincipalLien[offerId];
        if (lien.released || lien.user == address(0)) return;
        if (lien.amount > 0) {
            _row(lien.user, LibVaultLienTypes.OFFER_PRINCIPAL, offerId, lien.asset, lien.tokenId, lien.amount, false);
        }
        lien.released = true;
    }

    // ─── Read helpers ───────────────────────────────────────────────────

    /// @notice Free balance per the aggregate: caller-supplied raw
    ///         balance minus the active liens on `(user, asset,
    ///         tokenId)`, and minus any ERC-20 amount parked for a refinance
    ///         payoff in this transaction ({LibRefinanceNetting.parkedOf},
    ///         #3042: promised to an old lender, so not free), and minus
    ///         what protected account mode holds back for the owner's queued
    ///         payouts (the vault ledger's held figure, same key). Used by every vault
    ///         withdraw guard on `VaultFactoryFacet` and by every free-balance
    ///         read, so an earmarked amount can be neither paid twice, lent,
    ///         nor pledged.
    function freeBalance(
        address user,
        address asset,
        uint256 tokenId,
        uint256 rawBalance
    ) internal view returns (uint256) {
        // Liens and the queued-payout hold, both read from the vault's own
        // record (#3379 B3).
        uint256 enc = LibVaultLedger.bound(user, asset, tokenId);
        if (tokenId == 0) enc += LibRefinanceNetting.parkedOf(user, asset);
        return rawBalance > enc ? rawBalance - enc : 0;
    }

    /// @notice THE free balance of a vault holding (#3205 part 2): what of
    ///         `asset` / `tokenId` in `user`'s vault no lien, earmark or
    ///         parked payoff holds. The one rule the vault outflow policy and
    ///         the depository (its free holding, withdrawable amount and
    ///         withdrawal gate) both read, so they cannot disagree. The holding
    ///         is the tracked ledger; for an ERC-20 it is capped at what the
    ///         vault actually holds, which guards balance drift (a rebase, a
    ///         fee). An NFT does not drift, and an ERC-1155 lot moved into
    ///         this vault's own listing escrow is still this vault's and still
    ///         under its lien, so capping an NFT at the vault's raw balance
    ///         would subtract that lot twice. Liens are subtracted once.
    function vaultFree(address user, bool erc20, address asset, uint256 tokenId) internal view returns (uint256) {
        address proxy = LibVaipakam.storageSlot().userVaipakamVaults[user];
        if (proxy == address(0)) return 0;
        // One read of the vault's record gives all three figures (#3379 B3).
        (uint256 holding, uint256 liened, uint256 heldBack) = LibVaultLedger.figures(user, asset, tokenId);
        if (erc20) {
            uint256 raw = IERC20(asset).balanceOf(proxy);
            if (raw < holding) holding = raw;
        }
        uint256 enc = liened + heldBack;
        if (tokenId == 0) enc += LibRefinanceNetting.parkedOf(user, asset);
        return holding > enc ? holding - enc : 0;
    }

    // ─── Internal ──────────────────────────────────────────────────────

    /// @dev #3379 B3 — raise the liened figure of `user`'s vault record. One
    ///      call site for every lien this library books, so the vault call is
    ///      compiled once per facet, not once per lien family.
    function _lien(address user, address asset, uint256 tokenId, uint256 amount) private {
        LibVaultLedger.adjust(user, LibVaultLedger.LIENED, asset, tokenId, amount, true);
    }

    /// @dev #3379 B3 part 2 — raise or lower one lien row of `user`'s vault
    ///      (class and `ref`, `LibVaultLienTypes`), and its liened figure with
    ///      it. One call site per facet for every row-keyed lien family.
    function _row(
        address user,
        uint8 class_,
        uint256 ref,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool up
    ) private {
        LibVaultLedger.lienAdjust(user, class_, ref, asset, tokenId, amount, up);
    }

    /// @dev #3379 B3 part 2c-3c — have the one host state the loan behind
    ///      the new collateral row of `loanId` (see {stateTerms}). A self-call,
    ///      so the facets that open a lien carry one call site, not the body.
    function _stateTerms(uint256 loanId) private {
        (bool ok, bytes memory ret) =
            address(this).call(abi.encodeWithSelector(STATE_COLLATERAL_TERMS_SELECTOR, loanId));
        LibRevert.bubbleOnFailureTyped(ok, ret, bytes4(0));
    }

    /// @notice #3379 B3 part 2c-3c — state the loan behind the new collateral
    ///         row of `loanId` to the borrower's vault, once, at its opening:
    ///         what {_loanTerms} gives. A row the borrower's accepted commitment opened
    ///         refuses a statement that is not the loan it signed. Run only by
    ///         `CollateralLienFacet.stateCollateralTerms`. States nothing where
    ///         no collateral row stands: an NFT rental, or a loan with no
    ///         collateral (a lender sale's vehicle).
    function stateTerms(uint256 loanId, LibVaipakam.Loan storage loan) internal {
        address user = lienUser(loanId, loan);
        if (user == address(0)) return;
        if (!LibLoanCollateral.isBasket(loan) && LibVaipakam.storageSlot().loanCollateralLien[loanId].amount == 0) {
            return;
        }
        LibVaultLedger.setCollateralTerms(user, loanId, _loanTerms(loan));
    }

    /// @dev The loan as its collateral lien records it: the principal, the
    ///      interest already accrued on it and not paid (zero at an opening;
    ///      a mid-loan step that opens a new row, a collateral swap, carries
    ///      it), the rate, the term and its full-term choice, the late-fee cap
    ///      on that principal, the loan's maturity as the earliest take for a
    ///      missed due date, the loan-to-value limit recorded at its opening
    ///      (a basket's sit on its legs; zero where none was recorded: a
    ///      collateral not liquid at opening), both position tokens and no
    ///      fees.
    function _loanTerms(LibVaipakam.Loan storage loan)
        private
        view
        returns (LibVaultLienTypes.Lien memory t)
    {
        uint256 principal = loan.principal;
        uint256 termSecs = loan.durationDays * 1 days;
        t.ownToken = loan.borrowerTokenId;
        t.otherToken = loan.lenderTokenId;
        t.principalOwed = principal;
        t.interestBound =
            LibEntitlement.creditSettledInterest(loan, LibEntitlement.accruedInterestToTime(loan, block.timestamp));
        t.highestRateBps = uint32(loan.interestRateBps);
        t.termSecs = uint32(termSecs);
        t.fullTermMin = loan.useFullTermInterest;
        t.lateFeeCap = (principal * LibVaipakam.LATE_FEE_CAP_BPS + LibVaipakam.BASIS_POINTS - 1)
            / LibVaipakam.BASIS_POINTS;
        t.earliestTake = uint64(loan.startTime + termSecs);
        if (!LibLoanCollateral.isBasket(loan)) t.ltvBps = loan.initLtvCapBpsAtInit;
    }

    /// @dev #3379 B3 — lower the liened figure (see {_lien}).
    function _unlien(address user, address asset, uint256 tokenId, uint256 amount) private {
        LibVaultLedger.adjust(user, LibVaultLedger.LIENED, asset, tokenId, amount, false);
    }

    /// @dev Encodes the lien's `(asset, tokenId, amount)` from an
    ///      ERC-20 LOAN's collateral. NFT-rental loans never reach here
    ///      (D-1 gates them out in `createCollateralLien`), so there is
    ///      no prepay-pool branch — the lien is always the actual
    ///      pledged collateral.
    function _encodeCollateralFields(
        LibVaipakam.Loan storage loan
    )
        private
        view
        returns (address asset, uint256 tokenId, uint256 amount)
    {
        asset = LibLoanCollateral.asset(loan);
        LibVaipakam.AssetType cType = LibLoanCollateral.assetType(loan);
        if (cType == LibVaipakam.AssetType.ERC20) {
            tokenId = 0;
            amount = LibLoanCollateral.amount(loan);
        } else if (cType == LibVaipakam.AssetType.ERC721) {
            tokenId = LibLoanCollateral.tokenId(loan);
            amount = 1;
        } else {
            // ERC1155
            tokenId = LibLoanCollateral.tokenId(loan);
            amount = LibLoanCollateral.quantity(loan);
        }
    }

    /// @dev #3685 — add `amount` to the platform-wide total of ERC-20
    ///      `asset` pledged under PRICED loans' collateral liens (PRC-630,
    ///      PRC-533: both assets recorded liquid at opening)
    ///      (`Storage.collateralPledged`). Every collateral lien change in this
    ///      library moves the total by the same amount, so it always equals the
    ///      sum of the live ERC-20 collateral liens of that asset: open loans,
    ///      and fallback custody, which sits under a live lien until it is
    ///      claimed or sold. A re-key that keeps the collateral in place (a
    ///      refinance carry-over, a consolidation) moves nothing. NFT
    ///      collateral is not counted: it has no liquidity tier, so no
    ///      concentration ratio. #4399 — the move goes through
    ///      {LibPledgeRecord}, the one writer, named with the loan so a
    ///      running count folds it in.
    function _pledge(uint256 loanId, address asset, LibVaipakam.AssetType assetType, uint256 amount) private {
        if (!_counts(loanId, assetType) || amount == 0) return;
        LibPledgeRecord.add(loanId, asset, amount);
    }

    /// @dev #3685 — take `amount` off `asset`'s pledged total; the mirror of
    ///      {_pledge}. #4399 — never refuses the release (PRC-635): a total
    ///      that would go below zero stops at zero, marks the asset short
    ///      and stops new exposure in it until a correction (PRC-636).
    function _unpledge(uint256 loanId, address asset, LibVaipakam.AssetType assetType, uint256 amount) private {
        if (!_counts(loanId, assetType) || amount == 0) return;
        LibPledgeRecord.sub(loanId, asset, amount);
    }

    /// @dev Whether loan `loanId`'s collateral lien counts in the pledged
    ///      total (PRC-630): an ERC-20 lien of a priced loan
    ///      ({LibVaipakam.loanPriced}, PRC-533). The loan's standing is
    ///      recorded at opening and never changes, so the lien is counted
    ///      alike when made and when released.
    function _counts(uint256 loanId, LibVaipakam.AssetType assetType) private view returns (bool) {
        return assetType == LibVaipakam.AssetType.ERC20
            && LibVaipakam.loanPriced(LibVaipakam.storageSlot().loans[loanId]);
    }

    /// @notice Whether loan `loanId`'s collateral lien counts in the pledged
    ///         total (PRC-630); the recount reads the same rule.
    function lienCounts(uint256 loanId) internal view returns (bool) {
        LibVaipakam.Encumbrance storage l = LibVaipakam.storageSlot().loanCollateralLien[loanId];
        return !l.released && _counts(loanId, l.assetType);
    }

    function _decrementAggregate(
        address user,
        address asset,
        uint256 tokenId,
        uint256 amount
    ) private {
        // #3379 B3 — the aggregate lives in the vault's own balance record,
        // which refuses a decrement past the figure (`LedgerUnderflow`).
        _unlien(user, asset, tokenId, amount);
    }

    // ─── #594 — consolidation lien re-key (cross-user) ──────────────────

    /// @notice #594 — re-key a loan's SIDE-SPECIFIC encumbrance from the stored
    ///         owner to the current position-NFT holder (`newUser`), used when a
    ///         transferred position is consolidated into the holder's vault.
    /// @dev    The lien differs by side (design D-3 / §2 step 5):
    ///         - BORROWER: the per-loan collateral lien `loanCollateralLien`
    ///           (keyed under `loan.borrower`). Decrement the old user's
    ///           `encumbered` bucket, increment the new user's by the same
    ///           amount, rewrite `lien.user`.
    ///         - LENDER: the held-for-lender proceeds reservation
    ///           (`lenderProceedsEncumbered`, keyed under `loan.lender`), and
    ///           ONLY when one exists. It is usually ABSENT on an active lender
    ///           transfer (principal already disbursed, no terminal proceeds
    ///           reserved yet), so this MUST NOT assert a lien exists on the
    ///           lender side. It also MUST NOT touch `loanCollateralLien` for a
    ///           lender consolidation — re-keying the borrower's collateral lien
    ///           to the lender would underflow the lender's empty bucket.
    ///         The `encumbered` aggregate is conserved. Called by
    ///         {LibConsolidation} BEFORE the asset move so no ERC-721/1155
    ///         `onReceived` callback can observe an unlien'd destination vault.
    function rekeyLienToHolder(
        uint256 loanId,
        address newUser,
        bool isLenderSide
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (isLenderSide) {
            // #998 S10 Class B — migrate the DEDICATED active-held reservation too
            // (independent of the terminal `lenderProceedsEncumbered` ledger; both
            // can be live on one active loan — e.g. a preclose top-up plus a Class B
            // park). Reads the old lender internally, so it must run BEFORE the
            // caller re-anchors `loan.lender`; consolidation calls this at step 5,
            // before that reassignment.
            migrateActiveHeld(loanId, newUser);
            uint256 reserved = s.lenderProceedsEncumbered[loanId];
            if (reserved == 0) return; // no terminal reservation — active-held done above
            address oldLender = s.loans[loanId].lender;
            if (newUser == oldLender) return;
            address asset = s.lenderProceedsEncumberedAsset[loanId];
            // Move the aggregate from old lender → new lender; the per-loan
            // amount/asset record is loan-keyed and unchanged, so a later
            // `releaseLenderProceeds(loanId, loan.lender)` (now the holder)
            // decrements the right bucket.
            _decrementAggregate(oldLender, asset, 0, reserved);
            _lien(newUser, asset, 0, reserved);
            notifyTierExclusion(loanId, true);
            return;
        }
        // #2795 — migrate the reservation on a borrower extra held on this OPEN
        // loan (a periodic forced sale's extra), which follows the borrower
        // position with the funds. Reads the old borrower from the live loan,
        // so it runs here, before the caller re-anchors `loan.borrower`.
        migrateBorrowerHeld(loanId, newUser);
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        if (lien.released || lien.user == address(0)) return; // nothing to move
        address from = lien.user;
        if (from == newUser) return;
        LibLoanLien.moveTo(loanId, newUser);
        notifyTierExclusion(loanId, false);
    }

    /// @notice Move loan `loanId`'s single-collateral lien, whole, from the
    ///         vault that holds it to `newUser`'s: the loan's own row, with
    ///         its terms, the owner's commitment and the interest bound. The
    ///         one move `CollateralLienFacet.moveCollateralLien` runs; the
    ///         tokens follow it, and a short arrival then changes the amount
    ///         only. A lien already there, released or absent moves nothing.
    function moveCollateralLien(uint256 loanId, address newUser) internal {
        LibVaipakam.Encumbrance storage lien = LibVaipakam.storageSlot().loanCollateralLien[loanId];
        address from = lien.user;
        if (lien.released || from == address(0) || from == newUser) return;
        LibVaultLedger.lienMove(from, newUser, loanId, lien.amount);
        lien.user = newUser;
    }

    /// @notice The vault owner whose vault holds loan `loanId`'s collateral
    ///         lien, single or basket; zero when none stands.
    function lienUser(uint256 loanId, LibVaipakam.Loan storage loan) internal view returns (address) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (LibLoanCollateral.isBasket(loan)) {
            LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
            return b.released ? address(0) : b.user;
        }
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        return lien.released ? address(0) : lien.user;
    }

    /// @notice Keep the vault's row of `loanId` on its loan after the
    ///         principal or the lender side's position token changed. Moves
    ///         nothing; a loan with no standing lien is left as it is, so it
    ///         never stops the step that calls it. Run only by
    ///         `CollateralLienFacet.followLoan`.
    function followLoan(uint256 loanId) internal {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        address user = lienUser(loanId, loan);
        if (user == address(0)) return;
        LibVaultLedger.lienFollow(user, loanId, loan.principal, loan.lenderTokenId);
    }

    /// @notice State the new terms of the open loan `loanId` to the vault that
    ///         holds its collateral lien, on the standing row. Run only by
    ///         `CollateralLienFacet.restateCollateralTerms`, after the loan's
    ///         rate, start and term are written.
    function restateTerms(uint256 loanId) internal {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        address user = lienUser(loanId, loan);
        if (user == address(0)) return;
        LibVaultLedger.restateCollateralTerms(user, loanId, _loanTerms(loan));
    }

    // ─── #2342 — VPFI fee-tier exclusion, anchored to this ledger ───────

    /// @notice The VPFI this loan's per-loan records hold reserved on one side
    ///         — what that side's position holder is owed out of the stored
    ///         party's vault. Borrower side: a live ERC-20 VPFI collateral lien
    ///         plus the reserved borrower surplus. Lender side: the reserved
    ///         lender proceeds plus the active-held reservation. Each record
    ///         counts only when the asset it was reserved under is VPFI.
    /// @dev    These records are the reason owed VPFI cannot be withdrawn by
    ///         the stored party (VPFI has a user-facing vault exit, so every
    ///         owed-VPFI deposit into a stored vault is reserved here), which is
    ///         what makes them a complete account of the owed amount rather
    ///         than one more copy of it. `LibTierExclusion` reads ONLY this.
    function vpfiReservedOnSide(uint256 loanId, bool lenderSide)
        internal
        view
        returns (uint256 total)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address vpfi = s.vpfiToken;
        if (vpfi == address(0)) return 0;
        if (lenderSide) {
            if (s.lenderProceedsEncumberedAsset[loanId] == vpfi) {
                total += s.lenderProceedsEncumbered[loanId];
            }
            if (s.heldForLenderEncumberedAsset[loanId] == vpfi) {
                total += s.heldForLenderEncumbered[loanId];
            }
        } else {
            LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
            if (
                !lien.released &&
                lien.asset == vpfi &&
                lien.assetType == LibVaipakam.AssetType.ERC20
            ) {
                total += lien.amount;
            }
            if (s.borrowerProceedsEncumberedAsset[loanId] == vpfi) {
                total += s.borrowerProceedsEncumbered[loanId];
            }
        }
    }

    /// @notice The VPFI under basket loan `loanId`'s split lien that is owed
    ///         to someone other than `stored`, the borrower whose vault holds
    ///         it: the lender slice when `lenderHolder` is someone else, and
    ///         the held borrower rest when `borrowerHolder` is. A zero holder
    ///         (a retired position) is owed nothing. Zero for a loan with no
    ///         split lien, and for a basket with no VPFI leg.
    /// @dev    #4537 — read by `LibTierExclusion` beside
    ///         {vpfiReservedOnSide}. A basket names each asset once, so at
    ///         most one leg is VPFI.
    function basketVpfiOwed(uint256 loanId, address stored, address lenderHolder, address borrowerHolder)
        internal
        view
        returns (uint256 owed)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        if (!b.split || b.released) return 0;
        (bool found, uint256 i) = _vpfiLeg(loanId);
        if (!found) return 0;
        uint256 rest = s.basketRestHeld[loanId][i];
        if (lenderHolder != address(0) && lenderHolder != stored) owed = b.amounts[i] - rest;
        if (borrowerHolder != address(0) && borrowerHolder != stored) owed += rest;
    }

    /// @dev Which leg of basket loan `loanId` is VPFI, if one is.
    function _vpfiLeg(uint256 loanId) private view returns (bool found, uint256 index) {
        address vpfi = LibVaipakam.storageSlot().vpfiToken;
        if (vpfi == address(0)) return (false, 0);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].asset == vpfi) return (true, i);
        }
    }

    /// @dev Re-derive the loan's fee-tier exclusion after a per-loan record
    ///      changed, but only when the side already carries one. A side
    ///      carries an exclusion record in two cases, both set by
    ///      `LibTierExclusion.sync` at a status edge or a position transfer:
    ///      its loan is terminal and its position is held by someone other
    ///      than the stored party; or, borrower side only, its
    ///      VPFI-collateral loan is FallbackPending and the record charges the
    ///      fallback custody row to the stored borrower (#1566 slice 2). So on
    ///      every live loan — the hot path — this is one storage read. When it
    ///      does fire it cross-calls the host so the recompute and the tier
    ///      restamp exist once, not in every facet that mutates this ledger.
    ///
    ///      Every per-loan mutator here calls it after writing, except
    ///      {createCollateralLien}: a loan being created has no exclusion.
    ///      So does every `LibFallbackCustody` row mutator, which is why this
    ///      is `internal` rather than private (#1566 slice 2): the custody row
    ///      is an input to the same exclusion, and ONE notify rule for every
    ///      input is what keeps a call site from forgetting one.
    ///      The records are thereby exact at every step — including the
    ///      claim-time releases, which must drop the exclusion BEFORE the
    ///      VPFI leaves the vault so the post-withdraw restamp never sees the
    ///      balance fall while the exclusion still stands (a transient dip
    ///      that the tier's minimum-over-history clamp would keep for up to
    ///      30 days).
    function notifyTierExclusion(uint256 loanId, bool lenderSide) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address charged = lenderSide
            ? s.tierExclusionLenderVault[loanId]
            : s.tierExclusionBorrowerVault[loanId];
        if (charged == address(0)) return;
        _syncTierExclusion(loanId);
    }

    /// @dev Re-derive the loan's fee-tier exclusion at its one host.
    function _syncTierExclusion(uint256 loanId) private {
        (bool ok, bytes memory ret) = address(this).call(
            abi.encodeWithSelector(TIER_EXCLUSION_SYNC_SELECTOR, loanId)
        );
        LibRevert.bubbleOnFailureTyped(ok, ret, bytes4(0));
    }

    // ─── #4537 part B: a basket's liens ──────────────────────────────────
    //
    // A basket's lien is ONE lien naming each leg's asset with its amount
    // (and, on a loan, its loan-to-value limit): one row in the owner's vault
    // (`VaultLedger.lienOpenBasket`), the same lien here as a `BasketLien`
    // beside the basket's leg record, whose assets it reads. A borrower
    // offer's sits under `OFFER_PRINCIPAL` (the class a single borrower
    // offer's collateral uses), a loan's under `COLLATERAL`. Each loan leg is
    // counted in its own asset's pledged total. LibEncumbrance stays the one
    // writer.

    /// @notice A change to leg `legIndex` of a basket loan's lien that the
    ///         lien does not allow: a lowering larger than it holds
    ///         (`held`), or a leg the basket does not have.
    error BasketLienUnderflow(uint256 loanId, uint256 legIndex, uint256 requested, uint256 held);
    /// @notice #4537 — a raise of leg `legIndex` of basket loan `loanId`'s
    ///         lien where there is none to raise: no basket lien, a released
    ///         one, or a leg the basket does not have.
    error BasketLegNotLiened(uint256 loanId, uint256 legIndex);
    /// @notice #4537 — a raise of leg `legIndex` by `amount` beyond what the
    ///         lien holder's vault holds free of that asset (`free`).
    error BasketLegNotFree(uint256 loanId, uint256 legIndex, uint256 free, uint256 amount);
    /// @notice #4537 — a step other than a claim's hand-over on basket loan
    ///         `loanId`'s lien after the close-out split it: its legs hold
    ///         only what the split recorded, each item waiting for its own
    ///         side's claim.
    error BasketLienSplit(uint256 loanId);
    /// @notice #4537 — a split marked on basket loan `loanId`'s lien that
    ///         has ended or never opened.
    error BasketLienEnded(uint256 loanId);

    /// @notice Lock a borrower's basket offer's legs in `creator`'s vault, one
    ///         lien naming each leg with its amount, until the offer fills or
    ///         ends.
    /// @param offerId The basket offer.
    /// @param creator The offer's creator, whose vault holds the legs.
    /// @param legs The offer's legs, as recorded.
    function lienOfferBasket(uint256 offerId, address creator, LibVaipakam.BasketLeg[] memory legs) internal {
        LibVaipakam.BasketLien storage b = LibVaipakam.storageSlot().offerBasketLien[offerId];
        if (b.user != address(0) && !b.released) revert EncumbranceAlreadyExists(offerId);
        _recordBasket(b, creator, legs);
        LibVaultLedger.lienOpenBasket(creator, LibVaultLienTypes.OFFER_PRINCIPAL, offerId, _vaultLegs(legs, false));
    }

    /// @notice Release a basket offer's lien in full (cancel, fill, expiry).
    ///         Idempotent: a released or absent lien is a no-op.
    /// @param offerId The basket offer.
    function releaseOfferBasket(uint256 offerId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.offerBasketLien[offerId];
        if (b.released || b.user == address(0)) return;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.offerBasketLegs(offerId);
        for (uint256 i; i < legs.length; ++i) {
            uint256 held = b.amounts[i];
            if (held == 0) continue;
            b.amounts[i] = 0;
            _row(b.user, LibVaultLienTypes.OFFER_PRINCIPAL, offerId, legs[i].asset, 0, held, false);
        }
        b.released = true;
    }

    /// @notice Create the collateral lien of a newly opened basket loan: one
    ///         lien naming every leg with its amount and opening cap, each leg
    ///         counted in its own asset's pledged total. Reads the loan's leg
    ///         record, which the opening writes first, in the same step. The
    ///         loan's terms are stated later, by {stateBasketTerms}, once the
    ///         loan's position tokens exist.
    /// @param loanId The basket loan.
    function createBasketCollateralLien(uint256 loanId) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        if (b.user != address(0) && !b.released) revert EncumbranceAlreadyExists(loanId);
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        address borrower = s.loans[loanId].borrower;
        _recordBasket(b, borrower, legs);
        LibVaultLedger.lienOpenBasket(borrower, LibVaultLienTypes.COLLATERAL, loanId, _vaultLegs(legs, true));
        for (uint256 i; i < legs.length; ++i) {
            _pledge(loanId, legs[i].asset, LibVaipakam.AssetType.ERC20, legs[i].amount);
        }
    }

    /// @notice State basket loan `loanId`'s terms to the borrower's vault,
    ///         once, after its position tokens are minted (the vault refuses
    ///         a statement naming no token). The basket's lien opened earlier
    ///         in the same step ({createBasketCollateralLien}).
    function stateBasketTerms(uint256 loanId) internal {
        _stateTerms(loanId);
    }

    /// @notice Lower the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, and that asset's pledged total with it, ahead of that
    ///         much of the leg leaving the lien holder's vault. Refuses a
    ///         lowering larger than the leg's lien holds, a leg the basket
    ///         does not have, and a lien that has ended.
    function decrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        uint256 held = (b.released || b.user == address(0) || legIndex >= legs.length) ? 0 : b.amounts[legIndex];
        if (amount > held) revert BasketLienUnderflow(loanId, legIndex, amount, held);
        unchecked {
            b.amounts[legIndex] = held - amount;
        }
        address asset = legs[legIndex].asset;
        _row(b.user, LibVaultLienTypes.COLLATERAL, loanId, asset, 0, amount, false);
        _unpledge(loanId, asset, LibVaipakam.AssetType.ERC20, amount);
        notifyTierExclusion(loanId, false);
    }

    /// @notice Raise the lien on leg `legIndex` of basket loan `loanId` by
    ///         `amount`, and that asset's pledged total with it: a
    ///         top-up's amount, already in the lien holder's vault, goes under
    ///         the leg's lien.
    ///         Refuses a raise beyond what that vault holds free of the
    ///         asset, a leg the basket does not have, and a lien that has
    ///         ended. Moves no token.
    function incrementBasketLegLien(uint256 loanId, uint256 legIndex, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        if (b.released || b.user == address(0) || legIndex >= legs.length) {
            revert BasketLegNotLiened(loanId, legIndex);
        }
        if (b.split) revert BasketLienSplit(loanId);
        address asset = legs[legIndex].asset;
        (uint256 tracked, uint256 liened, uint256 held) = LibVaultLedger.figures(b.user, asset, 0);
        uint256 taken = liened + held;
        uint256 free = tracked > taken ? tracked - taken : 0;
        if (free < amount) revert BasketLegNotFree(loanId, legIndex, free, amount);
        b.amounts[legIndex] += amount;
        _row(b.user, LibVaultLienTypes.COLLATERAL, loanId, asset, 0, amount, true);
        _pledge(loanId, asset, LibVaipakam.AssetType.ERC20, amount);
    }

    /// @notice Mark basket loan `loanId`'s lien split: the close-out's split
    ///         has left its legs holding only what the split recorded, which
    ///         waits in the borrower's vault, under the lien, for a claim:
    ///         the lender holder's slices, and a flagged borrower's held rest
    ///         (released only at the borrower holder's own claim, which
    ///         screens that holder then and is refused while the flag
    ///         stands). From then on only a claim's hand-over of a recorded
    ///         item, to its own side's holder and never past the record
    ///         ({decrementBasketLegLien}), touches the lien, and
    ///         {releaseBasketCollateralLien} ends it once the last item has
    ///         left; every other step (add, cure, repay, release, a custody
    ///         move) refuses `BasketLienSplit`. Refuses a lien that has ended
    ///         and a second mark.
    function markBasketLienSplit(uint256 loanId) internal {
        LibVaipakam.BasketLien storage b = LibVaipakam.storageSlot().loanBasketLien[loanId];
        if (b.released || b.user == address(0)) revert BasketLienEnded(loanId);
        if (b.split) revert BasketLienSplit(loanId);
        b.split = true;
        // The split is what makes VPFI in this vault owed to a holder, so it
        // starts the exclusion record rather than following one.
        (bool found,) = _vpfiLeg(loanId);
        if (found) _syncTierExclusion(loanId);
    }

    /// @notice Release what is left of basket loan `loanId`'s lien, every leg
    ///         and its pledged total. Idempotent: a released or absent lien is
    ///         a no-op.
    /// @return user The vault owner the lien locked (zero when it had ended).
    function releaseBasketCollateralLien(uint256 loanId) internal returns (address user) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        if (b.released || b.user == address(0)) return address(0);
        // A split lien ends only once the last recorded item has left.
        if (b.split && (b.amounts[0] | b.amounts[1] | b.amounts[2]) != 0) revert BasketLienSplit(loanId);
        user = b.user;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        uint256[] memory left = new uint256[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            left[i] = b.amounts[i];
            b.amounts[i] = 0;
            _unpledge(loanId, legs[i].asset, LibVaipakam.AssetType.ERC20, left[i]);
        }
        // The end of the loan's row, by name, with what is left of each leg.
        LibVaultLedger.lienEnd(user, loanId, left);
        b.released = true;
    }

    /// @notice Move basket loan `loanId`'s lien, whole, from the vault that
    ///         holds it to `newUser`'s, ahead of the legs following it there
    ///         (consolidation to the borrower position's holder). The pledged
    ///         totals do not move: the same loan pledges the same legs. A lien
    ///         already on `newUser`, released or absent moves nothing.
    /// @return from The vault owner the lien left (zero when nothing moved).
    function moveBasketCollateralLien(uint256 loanId, address newUser) internal returns (address from) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        if (b.released || b.user == address(0) || b.user == newUser) return address(0);
        if (b.split) revert BasketLienSplit(loanId);
        from = b.user;
        LibVaultLedger.lienMove(from, newUser, loanId, b.amounts[0] + b.amounts[1] + b.amounts[2]);
        b.user = newUser;
    }

    /// @notice What basket loan `loanId`'s live lien holds of `asset` (0 for
    ///         an asset it does not name, or once it has ended).
    function basketLienOf(uint256 loanId, address asset) internal view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BasketLien storage b = s.loanBasketLien[loanId];
        if (b.released || b.user == address(0)) return 0;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.basketLegs(loanId);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].asset == asset) return b.amounts[i];
        }
        return 0;
    }

    /// @dev Write a fresh basket lien record for `user` holding each leg's
    ///      amount. The leg count is the basket's shape rule's (at most three).
    function _recordBasket(LibVaipakam.BasketLien storage b, address user, LibVaipakam.BasketLeg[] memory legs)
        private
    {
        b.user = user;
        b.released = false;
        for (uint256 i; i < 3; ++i) {
            b.amounts[i] = i < legs.length ? legs[i].amount : 0;
        }
    }

    /// @dev The vault's form of `legs`: asset and amount, and on a loan each
    ///      leg's opening cap as its loan-to-value limit (0 on an offer).
    function _vaultLegs(LibVaipakam.BasketLeg[] memory legs, bool withCaps)
        private
        pure
        returns (LibVaultLienTypes.Leg[] memory v)
    {
        v = new LibVaultLienTypes.Leg[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            v[i] = LibVaultLienTypes.Leg({
                asset: legs[i].asset,
                amount: legs[i].amount,
                ltvBps: withCaps ? legs[i].openingCapBps : 0
            });
        }
    }
}
