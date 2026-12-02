// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibCarried
 * @notice Every value that crosses a self-call while a loan is being agreed
 *         (#3851, same-call loan creation). One file on purpose: the
 *         pre-deploy check that every entry taking one of these types is
 *         callable only by the Diamond itself keys on this file, so a carried
 *         type declared anywhere else would escape it.
 * @dev    The rules the design review set (#3851, ruling on stage 1):
 *         - the whole offer value ({LibVaipakam.Offer}) crosses only where
 *           the callee runs a rule on the whole offer (a builder to the
 *           match core or the accept, the accept to loan creation); a stored
 *           offer is loaded once, at the entry;
 *         - every other callee takes only a named struct of the figures it
 *           reads, declared here;
 *         - the fill's agreed figures are one struct ({Fill}), and whether
 *           the fill is a match is a field of it, never stored state;
 *         - no party, amount, rate or term crosses as a loose argument on an
 *           entry open to any caller.
 */
library LibCarried {
    /// @notice What the accept's initiation-fee charge settled, handed to the
    ///         loan's creation in the same call (#3851: an argument, never
    ///         stored). Zero when no fee was charged (a rental, a sale vehicle,
    ///         a zero fee).
    /// @dev    Built only by `OfferAcceptFeeFacet.chargeBorrowerLifAndDeliver`
    ///         and carried to loan creation in the fill's `chargeLoanId` and
    ///         `integrator`.
    ///         Replaces the stored charge loan id and the stored pending
    ///         integrator.
    struct Charge {
        /// The loan id the charge's settlement events named (the next loan
        /// id when the fee was charged). Loan creation refuses any other id.
        uint256 loanId;
        /// The integrator named on the accept being charged, or zero.
        address integrator;
    }

    /// @notice The agreed figures of one fill, from the step that agreed it
    ///         to the steps that open the loan. Replaces the stored match
    ///         figures and the stored lender-offer id a match used to write
    ///         and delete inside its own call.
    /// @dev    A direct accept carries `isMatch == false` and the match
    ///         fields zero: the accepted offer's own terms apply. A match
    ///         carries the match core's verdict. Built only by the match
    ///         execution (`LibOfferMatchExecute`), by an accept reached
    ///         through a self-call ({taken}), or as the empty direct value,
    ///         never from a caller's input. Replaces the stored match figures,
    ///         the stored lender-offer id and the stored signed-offer acceptor.
    struct Fill {
        /// True for a match of two offers (a keeper match, an Auto-lend
        /// slot fill, an instant-market fill, a signed or collection match).
        bool isMatch;
        /// The principal the match agreed.
        uint256 amount;
        /// The interest rate the match agreed, before any link is applied.
        uint256 rateBps;
        /// Whether `rateBps` was taken from a maker's rate link (#3635 A).
        bool rateFromLink;
        /// The collateral the match locks for this loan.
        uint256 collateralAmount;
        /// The lender offer's creator: the party on the accepted borrower
        /// offer's other side.
        address counterparty;
        /// The match-share recipient, or zero when none is paid.
        address matcher;
        /// The matched lender offer: its creator's tariff authority and its
        /// position token's holder belong to the loan's lender side.
        uint256 lenderOfferId;
        /// The real taker of a direct accept reached through a self-call (a
        /// signed-offer or collection-offer accept), whose `msg.sender` is
        /// the Diamond; zero when the accept's own caller is the taker, and
        /// on a match.
        address taker;
        /// The loan id the accept's initiation-fee charge named ({Charge}),
        /// zero when no fee was charged. Written only by the accept, after
        /// its charge; the accept clears it (and `integrator`) on entry, so
        /// no builder can supply either.
        uint256 chargeLoanId;
        /// The integrator the accept's charge settled for ({Charge}), or zero.
        address integrator;
    }

    /// @notice The two figures of a fill the origination rate reads
    ///         (`RateLinkFacet.originationRate`): whether the rate was
    ///         agreed by a match, and whether that match took it from a link.
    struct MatchRate {
        bool isMatch;
        bool rateFromLink;
    }

    /// @notice The empty fill a direct accept carries.
    function direct() internal pure returns (Fill memory f) {}

    /// @notice The fill of a direct accept made on behalf of `taker` through
    ///         a self-call: `taker` is the accept's real caller.
    function taken(address taker) internal pure returns (Fill memory f) {
        f.taker = taker;
    }
}
