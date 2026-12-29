// src/libraries/LibLoan.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanFees} from "./LibLoanFees.sol";
import {LibTerms} from "./LibTerms.sol";
import {LibAdvance} from "./LibAdvance.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibUserLoans} from "./LibUserLoans.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionTokenId} from "./LibPositionTokenId.sol";
import {LibRevert} from "./LibRevert.sol";
import {LibInterestLedger} from "./LibInterestLedger.sol";
import {LibLenderSide} from "./LibLenderSide.sol";
import {LibLoanLien} from "./LibLoanLien.sol";
import {LibMetricsHooks} from "./LibMetricsHooks.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaipakamNFTFacet} from "../facets/VaipakamNFTFacet.sol";

/// @title LibLoan
/// @notice Shared helpers for mid-life loan mutations. Consolidates the
///         burn-old / mint-new NFT migration pattern used when a loan's
///         lender or borrower is replaced (loan-sale, obligation-transfer).
///         Keeps token-id allocation (`LibPositionTokenId.next`), status labels, and token-id
///         assignments in lockstep with the NFT facet so no facet can
///         drift out of sync as metadata evolves in Phase 2.
library LibLoan {
    /// @dev Replaces the lender on an existing loan by SALE: burns the current
    ///      lender NFT, mints a fresh LoanInitiated NFT to `newLender`,
    ///      and updates both `loan.lender` and `loan.lenderTokenId`.
    ///      Callers must already have validated authorization, compliance,
    ///      and lender-favorability constraints.
    ///      #1209 — the one place a lender position changes hands by sale, so
    ///      it is where the seller's earned and unpaid interest becomes a
    ///      seller claim ({LibInterestLedger.recordSale}) and the buyer starts
    ///      at zero. `seller` is the party the sale paid: the exiting holder.
    function migrateLenderPosition(
        uint256 loanId,
        address newLender,
        address seller
    ) internal returns (uint256 newTokenId) {
        // A locked or replaced protected account opens no new position, and
        // taking over a lender position is one: refused here, the one place
        // a lender position changes hands, so every sale route holds it.
        LibProtectedAccount.requireCanOpen(newLender);
        // #3734 / #3864 — the opening rule: the network is open, and the
        // incoming lender has accepted the Terms in force; the exiting seller
        // is not asked. So a closing network refuses every sale and takeover.
        LibTerms.requireMayOpen(newLender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #3760 — the stored lender is the advance's custody for its whole
        // life: no migration while the position is locked. Every route
        // already refuses at its own entry; this holds it at the one place
        // the stored lender changes hands.
        LibAdvance.requireUnlocked(s, loanId);
        // A payment still waiting in a payer's vault belongs to the lender
        // side as it stands: it is released to the seller before the position
        // changes hands. The exit verdict states it for every route; held
        // here too, because a listing may complete after a payment waited.
        LibLenderSide.requireNothingWaiting(s, loanId);
        // An aggregator adapter holds only the lender positions its own slot
        // opens: no sale or takeover hands it one (its share price counts its
        // whole vault holding, which is right only for its own positions).
        if (s.isAggregatorAdapter[newLender]) revert IVaipakamErrors.PositionToAggregatorAdapter(newLender);
        LibVaipakam.Loan storage loan = s.loans[loanId];
        _requirePositionMayLeave(loan.lenderTokenId);
        // The exiting holder's sale instruction ends with the position.
        delete s.saleInstruction[loanId];
        // Both sale routes have moved the held balance into the buyer's vault
        // by now, so a parked share the seller is paid comes from there.
        LibInterestLedger.recordSale(s, loan, seller, newLender);
        // PLT-133: from here the loan carries the lower of its own fees and
        // today's, for everything not yet paid. Interest already paid was
        // settled above at the figures it was charged.
        LibLoanFees.lowerAtSale(loan);
        // What is held for the position now sits in the incoming lender's
        // vault, a sale's own credit included: all of it under the held
        // reservation there, whichever route moved it.
        LibLenderSide.reserveHeld(s, loanId, newLender);
        // What was held before the sale was already moved, with its
        // reservation, by the sale routes' one step
        // ({LibLenderSide.moveHeldAtSale}) while `loan.lender` still named
        // the outgoing lender; a consolidation moves it in its own step.
        address diamond = address(this);

        (bool success, bytes memory data) = diamond.call(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector,
                loan.lenderTokenId
            )
        );
        LibRevert.bubbleOnFailureTyped(success, data, IVaipakamErrors.NFTBurnFailed.selector);

        newTokenId = LibPositionTokenId.next(s);

        (success, data) = diamond.call(
            abi.encodeWithSelector(
                VaipakamNFTFacet.mintNFT.selector,
                newLender,
                newTokenId,
                loan.offerId,
                loanId,
                true, // isLender
                LibVaipakam.LoanPositionStatus.LoanInitiated
            )
        );
        LibRevert.bubbleOnFailureTyped(success, data, IVaipakamErrors.NFTMintFailed.selector);

        // #1503 design item 25 — carry the reverse index with the position.
        // `loanIdByPositionTokenId` is written in exactly one other place,
        // `LibMetricsHooks` at loan creation, and nothing refreshed it when a
        // position migrated. So after any lender sale the BUYER's new token id
        // resolved to 0 through `MetricsFacet.getLoanIdByPositionTokenId` and the
        // paginated position views built on it, while the SELLER's superseded
        // token id still resolved to this loan — the buyer could not find the
        // position they had just paid for, and the index answered with the party
        // who no longer held it.
        //
        // Done here rather than at each sale path deliberately: this helper is
        // the single point every lender migration passes through, and the same
        // omission would otherwise have to be remembered separately by the
        // listed route, the direct route, and anything added later. That is the
        // shape of the guard-remembered-twice defect recorded on #1503.
        _rekeyPositionIndex(s, loan.lenderTokenId, newTokenId, loanId);
        // #1503 item 25, second half (Codex #1818 r1 P2) — the token mapping
        // above serves NFT-keyed discovery; the dashboard and history views
        // walk `userLoanIds`, so the buyer must also receive the REAL loan id
        // there or the acquired position is absent from every list view.
        _indexLoanForHolder(s, newLender, loanId);
        // Item 25's notification-policy half, decided as "each holder pays
        // separately": the flag is reset so the incoming lender cannot consume
        // notification service funded by the seller's VPFI tariff, and is
        // billed on their own first use instead. Only when the holder actually
        // CHANGES (Codex #1818 r2 P2) — the supported self-purchase keeps the
        // same economic holder, and clearing their own paid flag would bill
        // them twice for service they already funded.
        if (newLender != loan.lender) loan.lenderNotifBilled = false;

        loan.lender = newLender;
        loan.lenderTokenId = newTokenId;
        // The borrower's vault records which position token its collateral is
        // pledged to: it follows the position here, for every sale route.
        LibLoanLien.follow(loanId);
    }

    /// @dev Moves `loanIdByPositionTokenId` from a superseded position token to
    ///      the token that replaces it. Both halves matter: the stale entry has
    ///      to go, or a burned token keeps resolving to a live loan, and the new
    ///      entry has to exist, or the current holder's token resolves to
    ///      nothing.
    function _rekeyPositionIndex(
        LibVaipakam.Storage storage s,
        uint256 oldTokenId,
        uint256 newTokenId,
        uint256 loanId
    ) private {
        if (oldTokenId != 0) delete s.loanIdByPositionTokenId[oldTokenId];
        if (newTokenId != 0) s.loanIdByPositionTokenId[newTokenId] = loanId;
    }

    /// @dev Lists the loan for the INCOMING holder, and marks a first-time
    ///      buyer as a seen protocol user, as creation does for the original
    ///      parties.
    function _indexLoanForHolder(LibVaipakam.Storage storage s, address incoming, uint256 loanId) private {
        LibMetricsHooks.markUserSeen(s, incoming);
        LibUserLoans.add(s, incoming, loanId);
    }

    /// @dev #3205 (#3318 Codex r6) — the ONE check that a position may change
    ///      hands, made by both handover primitives on the EXITING token: its
    ///      current holder's positions must not be held against leaving
    ///      (`LibProtectedAccount.positionExit` == Held: a retired account, a
    ///      locked protected vault, or a holder lock without protected mode),
    ///      the same rule and error the sale verdict applies at listing. A
    ///      protected holder under the holder lock may leave (#3339): what
    ///      comes back lands in its vault under the payout delay, and a lender
    ///      sale applies `LibProtectedAccount.requireLockedSaleFloor` first. A sale or handover moves a position by
    ///      retiring the token and minting a new one, which the core's
    ///      transfer guard never sees, so the lock is checked here, for every
    ///      route (listed sale and its auto-linked accept, direct sale,
    ///      obligation handover), at the moment of the move. No forced or
    ///      protocol path reaches these primitives: liquidation, default,
    ///      grace sales, internal matching, refinance and the offset CLOSE
    ///      positions rather than hand them over, so none needs an exemption.
    function _requirePositionMayLeave(uint256 tokenId) private view {
        LibProtectedAccount.requirePositionNotHeld(LibPositionNFT.ownerOf(tokenId));
    }

    /// @dev Replaces the borrower on an existing loan. Symmetric to
    ///      {migrateLenderPosition}: burns the current borrower NFT,
    ///      mints a fresh LoanInitiated NFT to `newBorrower`, and updates
    ///      both `loan.borrower` and `loan.borrowerTokenId`.
    function migrateBorrowerPosition(
        uint256 loanId,
        address newBorrower,
        address previousBorrower
    ) internal returns (uint256 newTokenId) {
        // Same rule as {migrateLenderPosition}: a locked or replaced
        // protected account takes over no obligation.
        LibProtectedAccount.requireCanOpen(newBorrower);
        // #3734 / #3864 — the opening rule: the network is open, and the
        // incoming borrower has accepted the Terms in force.
        LibTerms.requireMayOpen(newBorrower);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        _requirePositionMayLeave(loan.borrowerTokenId);
        address diamond = address(this);

        (bool success, bytes memory data) = diamond.call(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector,
                loan.borrowerTokenId
            )
        );
        LibRevert.bubbleOnFailureTyped(success, data, IVaipakamErrors.NFTBurnFailed.selector);

        newTokenId = LibPositionTokenId.next(s);

        (success, data) = diamond.call(
            abi.encodeWithSelector(
                VaipakamNFTFacet.mintNFT.selector,
                newBorrower,
                newTokenId,
                loan.offerId,
                loanId,
                false, // isLender = false (borrower)
                LibVaipakam.LoanPositionStatus.LoanInitiated
            )
        );
        LibRevert.bubbleOnFailureTyped(success, data, IVaipakamErrors.NFTMintFailed.selector);

        // #1503 design item 25, borrower side. The item is written about lender
        // migration, because that is where the sale routes surfaced it — but the
        // index is keyed by POSITION TOKEN, not by side, and this function
        // supersedes a borrower token exactly the same way. An obligation
        // transfer left the incoming borrower's token resolving to nothing and
        // the departed borrower's still resolving to the loan.
        //
        // Fixed here rather than filed as a second item: it is the same defect
        // in the symmetric half of the same helper, and splitting it would leave
        // a known gap open for the sake of matching the audit's wording.
        _rekeyPositionIndex(s, loan.borrowerTokenId, newTokenId, loanId);
        // #1503 item 25, borrower side — same list-view discovery as the
        // lender half, same dedup, same notification policy. The departing
        // holder arrives as an explicit PARAMETER (Codex #1818 r4 P2):
        // `transferObligationViaOffer` rewrites `loan.borrower` well before
        // it reaches this helper, so a comparison against the field here was
        // always false and the paid-notification flag silently travelled to
        // every incoming borrower — the exact free-ride the each-holder-pays
        // policy exists to refuse.
        _indexLoanForHolder(s, newBorrower, loanId);
        if (newBorrower != previousBorrower) loan.borrowerNotifBilled = false;
        // #3722 — taking over an obligation counts as the incoming wallet's
        // first loan as borrower: it can no longer bind an inviter.
        s.hasBorrowed[newBorrower] = true;

        loan.borrower = newBorrower;
        loan.borrowerTokenId = newTokenId;
    }
}
