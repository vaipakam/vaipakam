// src/facets/OfferMatchFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPriceCache} from "../libraries/LibPriceCache.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {LibOfferMatchExecute} from "../libraries/LibOfferMatchExecute.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";

/**
 * @title OfferMatchFacet
 * @author Vaipakam Developer Team
 * @notice Range Orders Phase 1 — bot-driven offer matching surface.
 *         Hosts the write entry the keeper-bot submits; its preview,
 *         `previewMatch`, is on `MatchPreviewFacet` since #4734:
 *           - `previewMatch(L, B, matcher, initiator)` — pure preview that runs the
 *             validity matrix + computes the match terms (largest acceptable amount, midpoint rate)
 *             so bots filter candidate pairs without paying for
 *             reverting txs.
 *           - `matchOffers(L, B)` — permissionless write that
 *             executes the match: pulls vaulted assets, mints the
 *             position NFTs, initiates the loan, refunds excess
 *             collateral, dust-closes the lender offer when its
 *             remaining range capacity drops below the per-match
 *             minimum, and pays the matcher kickback.
 *
 * @dev Carved out of `OfferFacet` to bring `OfferFacet`'s runtime
 *      bytecode under the EIP-170 24576-byte ceiling — the Range
 *      Orders Phase 1 work pushed it ~4KB over. Conceptually this
 *      is the right cut anyway: matching is bot-facing and
 *      semantically distinct from create / accept / cancel.
 *
 *      Cross-facet reuse: `matchOffers` reuses the heavy LIF +
 *      vault + NFT-mint + loan-init plumbing already in
 *      `OfferFacet._acceptOffer` by calling
 *      `OfferFacet.acceptOfferInternal(...)` through the diamond
 *      fallback. The internal entry point gates on
 *      `msg.sender == address(this)` so EOAs can never call it
 *      directly. Reentrancy: the outer `matchOffers` here holds the
 *      shared `nonReentrant` lock on diamond storage, so the
 *      internal entry point on OfferFacet must NOT also try to
 *      acquire it (double-acquire would deadlock); it relies on
 *      the outer lock for safety, which is the standard pattern
 *      across the codebase.
 *
 *      #1219 (S-4) — HOST SPLIT. `matchIntent` (the standing-intent fill the
 *      solver / adapter routes enter) lives in
 *      `OfferMatchIntentFacet` since the capacity gates landed: this facet
 *      sat 293 B under EIP-170, less than one cross-facet call, so the three
 *      fill gates could not inline here. The match-execution core both hosts
 *      share — `LibOfferMatchExecute.executeMatch`, with the events and
 *      errors it owns — is ONE library inlined by both: one source, two
 *      hosts. Same storage, same Diamond, same selectors for every caller;
 *      only the runtime bytecode is split.
 *
 *      #3443 — HOST SPLIT. `matchSignedOffer`, the keeper-matcher that fills
 *      a signed off-chain offer against an on-chain one, lives in
 *      `SignedOfferMatchFacet`: the offer-age rule put this facet over
 *      EIP-170, and the signed-offer fill is its own feature (signature,
 *      nonce and slice checks) on top of the same `executeMatch` core.
 */
contract OfferMatchFacet is DiamondReentrancyGuard, DiamondPausable {

    // #4734 — `previewMatch` moved to `MatchPreviewFacet` (selector
    // unchanged), beside the standing-intent preview that runs the same match
    // core, for EIP-170 room.


    /// @notice Range Orders Phase 1 — match a lender offer against a
    ///         borrower offer. Permissionless; `msg.sender` is recorded
    ///         on the resulting loan as the matcher and receives the
    ///         matcher's slice of the initiation fee charged (see
    ///         `cfgLifMatcherFeeBps`, #4226), at match, through the
    ///         `_acceptOffer` fee charge.
    /// @dev    Gated on the `partialFillEnabled` master flag (default
    ///         off on a fresh deploy). When active, validates via
    ///         `LibOfferMatch.previewMatch`, carries the match terms,
    ///         counterparty and matcher as a fill value (#3851), calls into
    ///         `OfferFacet.acceptOfferInternal` (cross-facet) reusing
    ///         the existing vault + LIF + NFT + LoanFacet plumbing,
    ///         then increments the lender offer's `amountFilled` and
    ///         auto-closes on dust.
    ///         The borrower offer is single-fill in Phase 1 (per
    ///         design §10.1), so `_acceptOffer` flips its `accepted`
    ///         to true; the lender offer is preserved (storage stays)
    ///         when partial-filled, deleted when fully filled or
    ///         dust-closed.
    /// @return loanId  The newly initiated loan.
    function matchOffers(uint256 lenderOfferId, uint256 borrowerOfferId)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 loanId)
    {
        return _matchOffers(lenderOfferId, borrowerOfferId);
    }

    /// @notice What a screen showed for the loan a match would open.
    /// @param principal    The amount lent.
    /// @param rateBps      The yearly rate.
    /// @param collateral   The collateral locked, in the token's own units.
    /// @param durationDays The term, in days.
    struct ShownLoan {
        uint256 principal;
        uint256 rateBps;
        uint256 collateral;
        uint256 durationDays;
    }

    /// @notice The match would open a loan other than the one shown. Nothing
    ///         moved and both offers are as they were.
    /// @param shown  What the caller agreed to.
    /// @param actual What the match would have opened.
    error MatchDiffersFromShown(ShownLoan shown, ShownLoan actual);

    /// @notice {matchOffers}, held to what the caller saw: "take the rest" of
    ///         a partly filled request posts an offer and then runs this with
    ///         that offer's id and the figures on the screen. When another
    ///         match took a part in between, or anything else changed the
    ///         loan, it does not run and the posted offer stays open.
    /// @dev    The comparison reads the loan that was opened, not a preview of
    ///         it, so it cannot say anything the loan's own record does not.
    /// @param lenderOfferId   The lender offer by its id.
    /// @param borrowerOfferId The borrower offer by its id.
    /// @param shown           The loan the caller agreed to, exactly.
    /// @return loanId         The newly initiated loan.
    function matchOffersAsShown(uint256 lenderOfferId, uint256 borrowerOfferId, ShownLoan calldata shown)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 loanId)
    {
        loanId = _matchOffers(lenderOfferId, borrowerOfferId);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        ShownLoan memory actual = ShownLoan({
            principal: loan.principal,
            rateBps: loan.interestRateBps,
            collateral: LibLoanCollateral.amount(loan),
            durationDays: loan.durationDays
        });
        if (
            actual.principal != shown.principal || actual.rateBps != shown.rateBps
                || actual.collateral != shown.collateral || actual.durationDays != shown.durationDays
        ) revert MatchDiffersFromShown(shown, actual);
    }

    /// @dev The one body of both match entries, which hold the guard and the
    ///      pause check.
    function _matchOffers(uint256 lenderOfferId, uint256 borrowerOfferId) private returns (uint256 loanId) {
        // #494 Card A — Tier-1 sanctions gate on the matcher.
        // matchOffers pays the matcher a 1% LIF kickback (per the
        // range-orders design); paying a sanctioned matcher is the
        // exact thing the OFAC screen exists to prevent. The two
        // offer creators were already sanctions-checked at offer-
        // create time, so this single check covers the matcher.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.protocolCfg.partialFillEnabled) {
            // Master kill-switch: matching infra dormant until governance
            // enables it post-bake.
            revert LibOfferMatchExecute.FunctionDisabled(3);
        }

        // #3987 — one price per asset for the whole match.
        LibPriceCache.warmPair(s.offers[lenderOfferId].lendingAsset, LibLoanCollateral.asset(s.offers[lenderOfferId]));
        loanId = LibOfferMatchExecute.executeMatch(lenderOfferId, borrowerOfferId);
        // #1219 — one fill, charged LAST (a refused charge reverts the match whole)
        // to the actor the route names for the matcher (`LibServiceCapacity.routeActor`
        // — the same rule {previewMatch} checks, #2459 r4), so the preview reports it
        // as its last check.
        LibServiceCapacity.chargeSolver();
    }

    /// @notice The match core run for another facet of this Diamond, with the
    ///         matcher named by that facet's entry. One runtime copy of the
    ///         core serves every other match route through this entry: the
    ///         collection offer's `matchCollectionOffer` (#3328), the Auto-lend
    ///         slot's `OfferMatchIntentFacet.matchIntent` and the instant
    ///         market's `InstantFillFacet.fillInstant` (#3635 A, when the rate
    ///         link's effective bounds pushed both of those over EIP-170). The
    ///         calling entry holds the Diamond's reentrancy guard and applies
    ///         its own gates (sanctions, the match switch, the solver charge);
    ///         this entry adds none, so it is callable only by the Diamond
    ///         itself.
    /// @param lenderOfferId     The lender offer (a slot, collection or source slice).
    /// @param borrowerOfferId   The borrower offer it is paired with.
    /// @param matcher           The match-share recipient: the outer entry's
    ///                          caller, or zero for none (the instant market).
    /// @return loanId           The newly initiated loan.
    function matchCoreInternal(
        uint256 lenderOfferId,
        uint256 borrowerOfferId,
        address matcher
    ) external returns (uint256 loanId) {
        if (msg.sender != address(this)) revert MatchCoreOnlyDiamondInternal(msg.sender);
        loanId = LibOfferMatchExecute.executeMatchFor(lenderOfferId, borrowerOfferId, matcher);
    }

    /// @notice The match core for a fill that builds one side in the call
    ///         (#3851): the instant borrow (its request as the borrower side,
    ///         against a slot built as the lender side or a stored lender
    ///         offer) and the keeper's slot match (a slot built as the lender
    ///         side, against a stored borrower offer). A side with a non-zero
    ///         id is loaded from storage at this entry and nothing else the
    ///         caller put in it is read; a side with id zero is the value its
    ///         builder checked and built in this call. Callable only by the
    ///         Diamond itself, like {matchCoreInternal}, and with the same
    ///         gates left to the calling entry.
    /// @param L       The lender side.
    /// @param B       The borrower side.
    /// @param matcher The match-share recipient, or zero for none.
    /// @param kind    The loan's source kind ({LibVaipakam.LoanSource}).
    /// @param ref     The source's reference, as the kind defines it.
    /// @return loanId The newly initiated loan.
    function matchCoreValues(
        LibVaipakam.Offer calldata L,
        LibVaipakam.Offer calldata B,
        address matcher,
        LibVaipakam.LoanSource kind,
        bytes32 ref
    ) external returns (uint256 loanId) {
        if (msg.sender != address(this)) revert MatchCoreOnlyDiamondInternal(msg.sender);
        loanId = LibOfferMatchExecute.executeMatchLoaded(L, B, matcher, kind, ref);
    }

    /// @notice {matchCoreInternal} was called by anyone but the Diamond itself.
    error MatchCoreOnlyDiamondInternal(address caller);
}
