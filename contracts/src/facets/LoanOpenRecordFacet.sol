// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibLoanFees} from "../libraries/LibLoanFees.sol";
import {LibIntegrator} from "../libraries/LibIntegrator.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibTxOpened} from "../libraries/LibTxOpened.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LoanFacet} from "./LoanFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {BasketLoanFacet} from "./BasketLoanFacet.sol";

/**
 * @title  LoanOpenRecordFacet
 * @notice The record a new loan opens with (#3851): the {LoanFacet.LoanInitiated}
 *         and {LoanFacet.LoanInitiatedDetails} events, the rate warnings the
 *         loan opened with, the integrator's record and the health factor at
 *         opening, as the opening gate computed it.
 * @dev    Split off `LoanFacet` along its "open the loan / state what was
 *         opened" seam, because `LoanFacet` had 17 bytes of EIP-170 room and
 *         same-call loan creation adds to it. The body moved unchanged from
 *         `LoanFacet._emitLoanInitiatedDetails` and the `LoanInitiated` emit
 *         beside it. The two events stay declared on `LoanFacet` and are
 *         emitted here by name, so their topic hashes and `LoanFacetABI` are
 *         unchanged and every log still comes from the Diamond.
 *
 *         Two entries, callable only by the Diamond itself, both self-called
 *         by `LoanFacet.initiateLoan`: {recordOpeningFees} once per loan, as
 *         its terms are written, and {recordLoanOpened} once per loan it
 *         announces (never for a lender-sale vehicle, which announces
 *         nothing).
 *
 *         **Refreshed together with LoanFacet**: a `LoanFacet` refreshed
 *         without this host reverts `FunctionDoesNotExist` on every loan it
 *         opens (a hard revert, never an unannounced loan).
 */
contract LoanOpenRecordFacet is IVaipakamErrors {
    /// @notice #4734 — the loan `loanId` opened from a borrower request that
    ///         named the date it must be repaid by: its term is the whole days
    ///         left to that date when it filled (rounded down), so the loan is
    ///         due on or before `dueBy`. Emitted once, as the loan opens; the
    ///         loan clock itself is unchanged.
    /// @param loanId   The loan that opened.
    /// @param offerId  The borrower request it opened from.
    /// @param dueBy    The date the request named.
    /// @param termDays The loan's term, the whole days left at the fill.
    event LoanTermFromDueBy(uint256 indexed loanId, uint256 indexed offerId, uint64 dueBy, uint256 termDays);

    /// @notice Record the fees in force on the loan `loanId` as it opens: the
    ///         figures every settlement of it reads ({LibLoanFees}), and the
    ///         opening fee's rate where the loan pays one.
    /// @param loanId         The loan `LoanFacet.initiateLoan` is writing; its
    ///                       assets, start and term are already on the record.
    /// @param paysOpeningFee True for a new ERC-20 loan. A lender-sale vehicle
    ///                       (the loan it moves already paid) and a rental
    ///                       (priced on its prepayment and buffer) pay none,
    ///                       and their record then says 0, never a rate that
    ///                       was not applied.
    /// @dev   Writes the loan's fee fields only; no value moves and no guard
    ///        of its own (every caller already holds the Diamond guard). The
    ///        rate is in whole basis points rounded down; the amount charged
    ///        is exact.
    function recordOpeningFees(uint256 loanId, bool paysOpeningFee) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibLoanFees.recordAtOpening(loan);
        if (!paysOpeningFee) return;
        loan.loanInitiationFeeBpsAtInit = uint16(LibInitiationFee.rateBpsDown(loan.durationDays));
        // The term the fee pays for, counted from this start (#3649).
        loan.lifTermOrigin = loan.startTime;
        loan.lifPaidDays = uint32(loan.durationDays);
    }

    /// @notice State the loan `loanId` just opened.
    /// @param loanId The loan `LoanFacet.initiateLoan` just wrote.
    /// @param r The figures loan creation hands over ({LibCarried.OpenRecord}):
    ///        what the accept's initiation-fee charge settled (the loan id its
    ///        settlement events named, zero when no fee was charged, and the
    ///        integrator named on the accept, zero when none) and the health
    ///        factor the opening gate computed. A charge that named another
    ///        loan id is refused ({LoanFacet.AcceptChargeLoanMismatch}).
    /// @dev   Records and emits only: no guard of its own (every caller
    ///        already holds the Diamond guard), no value moves and no loan
    ///        term is written.
    function recordLoanOpened(uint256 loanId, LibCarried.OpenRecord calldata r) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        address borrowerHolder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        // #4786 (VLT-169): the loans this transaction opened, per borrower
        // position holder, for `BorrowingFacet.groupOpenedLoans`.
        LibTxOpened.noteLoan(borrowerHolder, loanId);

        // Phase-2 reward accrual hook (docs/TokenomicsTechSpec.md §4), moved
        // here from `LoanFacet.initiateLoan` unchanged (#4537, EIP-170 room).
        // A lender-sale vehicle never reaches this host, so it registers
        // nothing, as before: it is a bookkeeping loan the early-withdrawal
        // flow forges to move a lender position, and the real loan's entries
        // move through {transferLenderEntry}.
        // #3744 — the entries belong to the wallets that hold the two
        // position tokens as the loan opens (an offer's token holder, or the
        // acceptor's side owner in a match), not to the vaults that fund it:
        // `loan.lender` / `loan.borrower` stay the custody anchors only.
        LibInteractionRewards.registerLoan(
            loanId,
            LibPositionNFT.ownerOf(loan.lenderTokenId),
            LibPositionNFT.ownerOf(loan.borrowerTokenId),
            loan.principalAsset,
            loan.principal,
            loan.interestRateBps,
            loan.durationDays
        );

        bool basket = LibLoanCollateral.isBasket(loan);
        emit LoanFacet.LoanInitiated(
            loanId,
            loan.offerId,
            loan.lender,
            loan.borrower,
            loan.principal,
            // A basket has no single collateral amount: 0 here, and
            // `BasketLegsOpened` below states every leg (#4537).
            basket ? 0 : LibLoanCollateral.amount(loan),
            LibPositionNFT.ownerOf(loan.lenderTokenId),
            borrowerHolder
        );

        // §3.6 — companion event with the full loan row.
        _emitLoanInitiatedDetails(loanId, r, basket);
        if (basket) _emitBasketLegsOpened(loanId);
        // #4734 — a request with a due-by date states the date and the term
        // the fill gave it (offers are never deleted on fill, only on cancel).
        uint64 dueBy = LibVaipakam.storageSlot().offers[loan.offerId].dueBy;
        if (dueBy != 0) emit LoanTermFromDueBy(loanId, loan.offerId, dueBy, loan.durationDays);
    }

    /// @dev Emits the {LoanFacet.LoanInitiatedDetails} companion. The
    ///      22-field payload travels as a single memory-allocated struct,
    ///      populated field-by-field: the `LoanInitDetails({...})`
    ///      constructor form pushes every field onto the stack at once and
    ///      trips viaIR's stack-too-deep at this depth.
    function _emitLoanInitiatedDetails(uint256 loanId, LibCarried.OpenRecord calldata r, bool basket) private {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];

        LoanFacet.LoanInitDetails memory d;
        d.principalAsset = loan.principalAsset;
        d.interestRateBps = loan.interestRateBps;
        d.durationDays = loan.durationDays;
        // At origination there is no pause credit yet, so this is also the
        // effective due date. A later pause moves the effective one only;
        // read it from {getLoanDeadlines} (#668 / #935).
        d.dueTimestamp = uint64(LibLoanClock.originalMaturity(loan));
        d.assetType = loan.assetType;
        d.tokenId = loan.tokenId;
        d.quantity = loan.quantity;
        // A basket's collateral is its legs, stated by `BasketLegsOpened`;
        // the single collateral fields stay zero here (#4537).
        if (!basket) {
            d.collateralAssetType = LibLoanCollateral.assetType(loan);
            d.collateralAsset = LibLoanCollateral.asset(loan);
            d.collateralAmount = LibLoanCollateral.amount(loan);
            d.collateralTokenId = LibLoanCollateral.tokenId(loan);
            d.collateralQuantity = LibLoanCollateral.quantity(loan);
        } else {
            d.collateralAssetType = LibVaipakam.AssetType.ERC20;
        }
        d.prepayAsset = loan.prepayAsset;
        d.prepayAmount = loan.prepayAmount;
        d.bufferAmount = loan.bufferAmount;
        d.riskAndTermsConsentFromBoth = loan.riskAndTermsConsentFromBoth;
        d.allowsPartialRepay = loan.allowsPartialRepay;
        // T-086 step 4 — surface the lender's prepay-listing consent
        // (snapshotted from Offer) on the companion event so cache-merge
        // consumers don't need a follow-up `getLoanDetails` view-call.
        d.allowsPrepayListing = loan.allowsPrepayListing;
        d.periodicInterestCadence = loan.periodicInterestCadence;
        d.matcher = loan.matcher;
        // Position-NFT ids — set by `LoanFacet._finalizeLoanCreation` (which
        // runs before this record): the creator's NFT was flipped to
        // LoanInitiated or freshly minted, the acceptor's NFT freshly
        // minted, both ids written onto the loan struct.
        d.lenderTokenId = loan.lenderTokenId;
        d.borrowerTokenId = loan.borrowerTokenId;
        // #3851 — where the loan came from, as the step that built the fill
        // named it.
        d.sourceKind = r.sourceKind;
        d.sourceRef = r.sourceRef;
        // #957 (#921 item 6) — the frozen fee bps, so log-only consumers get
        // the loan's real economics without a `getLoanDetails` read-back.
        d.treasuryFeeBps = loan.treasuryFeeBps;
        d.loanInitiationFeeBpsAtInit = loan.loanInitiationFeeBpsAtInit;
        d.graceSchedule = loan.graceSchedule;
        // #3682 / #3719 — the integrator named on this accept, handed over by
        // the acceptance charge as an argument (#3851): recorded on the loan
        // (a registered entry's public count rises once).
        {
            // #3722 — the charge's settlement events (the integrator's and
            // the referral's) named the next loan id; it must be this loan,
            // whatever the route.
            if (r.chargeLoanId != 0 && r.chargeLoanId != loanId) {
                revert LoanFacet.AcceptChargeLoanMismatch(r.chargeLoanId, loanId);
            }
            // #3719 / #3713 — the warnings the loan opened with, from the
            // rate-link host, before the integrator record so a warned loan
            // counts on the integrator's public record.
            // The opening's own figure, kept: the band moves later.
            if (loan.assetType == LibVaipakam.AssetType.ERC20) {
                (d.warnings,) = RateLinkFacet(address(this)).rateWarnings(
                    loan.principalAsset, loan.durationDays, loan.interestRateBps
                );
                if (d.warnings != 0) LibVaipakam.storageSlot().loanOpeningRateWarnings[loanId] = d.warnings;
            }
            d.rateFromLink = loan.rateFromLink;
            if (r.integrator != address(0)) {
                LibIntegrator.recordLoan(loanId, r.integrator, d.warnings != 0);
                d.integrator = r.integrator;
            }
        }

        // The health factor the opening gate computed (zero when the gate
        // does not apply: a leg is not liquid). Handed over, never priced
        // again here, so the event states the figure the loan was admitted on.
        d.healthFactorAtInit = r.healthFactorAtInit;

        emit LoanFacet.LoanInitiatedDetails(loanId, loan.lender, loan.borrower, d);
    }

    /// @dev Emits {BasketLoanFacet.BasketLegsOpened} from the loan's leg
    ///      record, as {LibLoanCollateral.openBasket} wrote it (#4537).
    function _emitBasketLegsOpened(uint256 loanId) private {
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(LibVaipakam.storageSlot().loans[loanId]);
        uint256 n = legs.length;
        address[] memory assets = new address[](n);
        uint256[] memory amounts = new uint256[](n);
        uint16[] memory openingCaps = new uint16[](n);
        uint16[] memory lenderCaps = new uint16[](n);
        for (uint256 i; i < n; ++i) {
            assets[i] = legs[i].asset;
            amounts[i] = legs[i].amount;
            openingCaps[i] = legs[i].openingCapBps;
            lenderCaps[i] = legs[i].lenderCapBps;
        }
        emit BasketLoanFacet.BasketLegsOpened(loanId, assets, amounts, openingCaps, lenderCaps);
    }
}
