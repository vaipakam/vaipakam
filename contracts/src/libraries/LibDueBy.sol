// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibDueBy
 * @notice #4734 — a borrower request's due-by date, and the ONE rule that
 *         turns it into a loan term.
 * @dev    A borrower ERC-20 request may name a date its loans must be due by
 *         instead of a term. Each fill then takes, as the loan's term, the
 *         whole days left from the fill to that date, rounded down. Nothing
 *         else changes: the loan clock still counts whole days from the
 *         loan's start, so a loan filled at 15:00 with 10 whole days left is
 *         due at 15:00 ten days later, at or before the due-by date, never
 *         after it. Parts of one request filled on different days are each
 *         due by the date; they are not due at one shared second (owner
 *         decision 2026-12-20: whole days stay, no shared timestamp).
 *
 *         Where the rule is applied: a stored offer is loaded once, at the
 *         entry of a fill or a preview (#3851), and its value carries the
 *         term from there on. Every such loader passes the loaded value
 *         through {resolve} (or reads a stored row through {term}), so the
 *         match term check, the Auto-lend slot's longest term and lend-until,
 *         the cadence admission, the initiation fee, the accept-terms check
 *         and the loan's own term all read the same figure. An edit of a
 *         posted offer is admitted on that figure too ({term}).
 *
 *         `Offer.durationDays` on a due-by request holds the term as of its
 *         creation (what the book shows until a fill), never a term of its
 *         own; {term} ignores it whenever `dueBy` is set.
 */
library LibDueBy {
    /// @notice The shortest term a fill may take: one whole day. A request
    ///         with less than one whole day left to its due-by date fills no
    ///         more (this is also the platform's shortest loan term).
    uint256 internal constant MIN_TERM_DAYS = 1;

    /// @notice A request with a due-by date also named a term. The term is
    ///         the due-by date's, so the request's own term must be zero.
    /// @param durationDays The term the request named.
    error DueByWithTerm(uint256 durationDays);

    /// @notice A due-by date was named on an offer that cannot carry one: a
    ///         lender's offer or an NFT rental. Only a borrower's ERC-20
    ///         request takes its term from a date.
    error DueByNotBorrowerErc20Request();

    /// @notice A due-by date was named on a refinance request (v1 refuses it:
    ///         a refinance's term is checked against the borrower's caps at
    ///         the request's creation).
    /// @param targetLoanId The loan the request refinances.
    error DueByOnRefinanceRequest(uint256 targetLoanId);

    /// @notice A due-by date was named on an offer to take over a loan's
    ///         obligation (v1 refuses it: the handover keeps the loan's own
    ///         term). Refused when the takeover offer is posted, so the
    ///         handover, which consumes only such offers, never meets one.
    /// @param loanId The loan the takeover offer names.
    error DueByOnHandover(uint256 loanId);

    /// @notice Less than one whole day is left to the due-by date, so no
    ///         loan can be opened from the request now.
    /// @param dueBy The due-by date.
    /// @param at    The moment asked about.
    error DueByTooClose(uint64 dueBy, uint256 at);

    /// @notice A due-by request must stop accepting fills at least one day
    ///         before its due-by date, so every fill it can take has at least
    ///         one whole day left. The request named no end, or a later one.
    /// @param expiresAt   The end the request named (0 = none).
    /// @param lastFillAt  The latest end allowed: the due-by date less one day.
    error DueByEndTooLate(uint64 expiresAt, uint256 lastFillAt);

    /// @notice The whole days left from `at` to `dueBy`, rounded down; zero
    ///         when `dueBy` is not after `at`.
    function daysLeft(uint64 dueBy, uint256 at) internal pure returns (uint256) {
        return uint256(dueBy) > at ? (uint256(dueBy) - at) / LibVaipakam.ONE_DAY : 0;
    }

    /// @notice THE term a fill takes from an offer, now. An offer without a
    ///         due-by date keeps its own term; a due-by request takes the
    ///         whole days left to its date, refused below {MIN_TERM_DAYS}.
    /// @param storedDays The offer's `durationDays`.
    /// @param dueBy      The offer's `dueBy` (0 = none).
    function term(uint256 storedDays, uint64 dueBy) internal view returns (uint256) {
        if (dueBy == 0) return storedDays;
        uint256 d = daysLeft(dueBy, block.timestamp);
        if (d < MIN_TERM_DAYS) revert DueByTooClose(dueBy, block.timestamp);
        return d;
    }

    /// @notice {term} for a preview: the term, or `ok == false` where the
    ///         fill would refuse with {DueByTooClose}.
    function tryTerm(uint256 storedDays, uint64 dueBy) internal view returns (uint256 days_, bool ok) {
        if (dueBy == 0) return (storedDays, true);
        days_ = daysLeft(dueBy, block.timestamp);
        ok = days_ >= MIN_TERM_DAYS;
    }

    /// @notice Set a loaded offer value's term to the term a fill takes now
    ///         ({term}). A no-op for an offer without a due-by date. Applied
    ///         by every entry that loads a stored offer for a fill.
    function resolve(LibVaipakam.Offer memory o) internal view {
        if (o.dueBy != 0) o.durationDays = term(o.durationDays, o.dueBy);
    }

    /// @notice {resolve} for a preview: leaves the value unchanged and
    ///         returns false where the fill would refuse with {DueByTooClose}.
    function tryResolve(LibVaipakam.Offer memory o) internal view returns (bool ok) {
        if (o.dueBy == 0) return true;
        uint256 d;
        (d, ok) = tryTerm(o.durationDays, o.dueBy);
        if (ok) o.durationDays = d;
    }

    /// @notice Whether an offer of this kind may name a due-by date: only a
    ///         borrower's ERC-20 request.
    function mayCarryDate(LibVaipakam.OfferType offerType, LibVaipakam.AssetType assetType)
        internal
        pure
        returns (bool)
    {
        return offerType == LibVaipakam.OfferType.Borrower && assetType == LibVaipakam.AssetType.ERC20;
    }

    /// @notice Whether an offer's end leaves every fill it can take one whole
    ///         day before the date: it names an end, at least {MIN_TERM_DAYS}
    ///         before `dueBy`.
    function endsInTime(uint64 expiresAt, uint64 dueBy) internal pure returns (bool) {
        unchecked {
            // Two uint64 times and one day cannot overflow a uint256.
            return expiresAt != 0 && uint256(expiresAt) + MIN_TERM_DAYS * LibVaipakam.ONE_DAY <= uint256(dueBy);
        }
    }

    /// @notice Whether creation would accept the term `p` names, for a view
    ///         that answers before the offer exists (a signed offer's
    ///         preview): its own term, or a date and no term on a request
    ///         that may carry one and ends in time; and no longer than the
    ///         longest term offered. The same rules as {createTerm} and
    ///         {admitOnBook}, read as one answer.
    /// @dev    A date less than one whole day away needs no answer of its
    ///         own: a request that ends in time has then already expired. A
    ///         refinance request is not asked: its one caller refuses that
    ///         shape with or without a date.
    function wouldCreate(LibVaipakam.CreateOfferParams memory p) internal view returns (bool) {
        uint256 days_ = p.durationDays;
        uint64 dueBy = p.dueBy;
        if (dueBy != 0) {
            if (days_ != 0 || !mayCarryDate(p.offerType, p.assetType) || !endsInTime(p.expiresAt, dueBy)) return false;
            days_ = daysLeft(dueBy, block.timestamp);
        }
        return days_ != 0 && days_ <= LibVaipakam.cfgMaxOfferDurationDays();
    }

    /// @notice The term an offer is created with: its own term when it names
    ///         no due-by date, the whole days left to the date otherwise
    ///         (zero when none is left; the book refuses that by name).
    /// @dev    Inlined in the creation paths, which sit near EIP-170, so it
    ///         carries only the one refusal they need before the term is
    ///         used: a term named beside the date. The rest of the creation
    ///         rule is {admitOnBook}, run when the offer enters the book.
    function createTerm(uint256 durationDays, uint64 dueBy) internal view returns (uint256) {
        if (dueBy == 0) return durationDays;
        if (durationDays != 0) revert DueByWithTerm(durationDays);
        return daysLeft(dueBy, block.timestamp);
    }

    /// @notice The creation rule for a due-by date, applied once the offer is
    ///         written, as it enters the book (`OfferBookFacet.openOfferOnBook`,
    ///         beside the term-or-shorter rule, so one host admits both ways
    ///         an offer's term can differ from a fixed figure). A no-op for an
    ///         offer without a date.
    /// @dev    Refuses the date on anything but a borrower's ERC-20 request,
    ///         on a refinance request, on an offer to take over a loan's
    ///         obligation, with less than one whole day left, and on an offer
    ///         whose end is unset or later than one day before the date.
    /// @param s       Diamond storage.
    /// @param offerId The offer, as written.
    function admitOnBook(LibVaipakam.Storage storage s, uint256 offerId) internal view {
        LibVaipakam.Offer storage o = s.offers[offerId];
        uint64 dueBy = o.dueBy;
        if (dueBy == 0) return;
        if (!mayCarryDate(o.offerType, o.assetType)) revert DueByNotBorrowerErc20Request();
        if (o.refinanceTargetLoanId != 0) revert DueByOnRefinanceRequest(o.refinanceTargetLoanId);
        uint256 loanId = s.takeoverOfferLoan[offerId];
        if (loanId != 0) revert DueByOnHandover(loanId);
        term(0, dueBy);
        if (!endsInTime(o.expiresAt, dueBy)) {
            revert DueByEndTooLate(o.expiresAt, uint256(dueBy) - MIN_TERM_DAYS * LibVaipakam.ONE_DAY);
        }
    }
}
