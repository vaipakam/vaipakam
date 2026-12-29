// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibRevert} from "./LibRevert.sol";

/// @dev The refund host's entry, for the self-call encoding.
interface IOfferRefundHost {
    function refundOfferEscrow(
        uint256 offerId,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        bool byHolder
    ) external;
}

/**
 * @title  LibOfferRefund
 * @author Vaipakam Developer Team
 * @notice #3744 — an open offer's escrow follows the holder of the offer's
 *         position token: what it returns goes to that holder's vault as
 *         free balance, and the rights to cancel and edit it are that
 *         holder's account manager's. One host carries the refund
 *         (`OfferCancelFacet.refundOfferEscrow`); every step that returns an
 *         offer's escrow reaches it through {refund}, so the rule is written
 *         once and no step names a payee.
 */
library LibOfferRefund {
    /// @notice Return `amount` of offer `offerId`'s escrow (`kind`, `asset`,
    ///         `tokenId`) to the holder of its position token. The caller has
    ///         already dropped the escrow's lien by the amount.
    /// @param byHolder True when the holder's own manager is acting (a cancel
    ///        or edit it signed): the payout must succeed. False for a step
    ///        someone else triggered (a match, a fill, an expired cleanup):
    ///        a holder who cannot be paid then never blocks it, and the
    ///        amount stays in the creator's vault, held for the token.
    function refund(uint256 offerId, uint8 kind, address asset, uint256 tokenId, uint256 amount, bool byHolder)
        internal
    {
        if (amount == 0) return;
        (bool ok, bytes memory ret) = address(this).call(
            abi.encodeCall(IOfferRefundHost.refundOfferEscrow, (offerId, kind, asset, tokenId, amount, byHolder))
        );
        LibRevert.bubbleOnFailure(ok, ret, "offer refund");
    }

    /// @notice The holder of offer `offer`'s position token now, or its
    ///         creator for an offer that carries none, and always the creator
    ///         for a refinance request: a request stands only while its creator
    ///         holds its token unmoved (`LibRefinanceRequest.offerTokenUnmoved`),
    ///         so its token, once moved, carries nothing; the creator cancels
    ///         it, and its fresh pledge returns to the creator's own vault.
    function holder(LibVaipakam.Offer storage offer) internal view returns (address h) {
        return holderOf(offer.refinanceTargetLoanId, offer.positionTokenId, offer.creator);
    }

    /// @notice {holder} for an offer carried as a value (#3851): the same
    ///         rule, from the three figures it reads.
    function holderOfValue(LibVaipakam.Offer calldata offer) internal view returns (address) {
        return holderOf(offer.refinanceTargetLoanId, offer.positionTokenId, offer.creator);
    }

    /// @notice {holder} for an offer held in memory (the accept's value, #3851).
    function holderOfMemory(LibVaipakam.Offer memory offer) internal view returns (address) {
        return holderOf(offer.refinanceTargetLoanId, offer.positionTokenId, offer.creator);
    }

    /// @notice The one holder rule, from its figures: a refinance request
    ///         stays its creator's; otherwise the holder of the offer's
    ///         position token, or the creator when there is none.
    function holderOf(uint256 refinanceTargetLoanId, uint256 positionTokenId, address creator)
        internal
        view
        returns (address h)
    {
        if (refinanceTargetLoanId != 0) return creator;
        if (positionTokenId != 0) h = LibPositionNFT.core().holderOf(positionTokenId);
        if (h == address(0)) h = creator;
    }

    /// @notice The wallet found on both sides of a loan about to start, or
    ///         zero when there is none. Each side is the wallet that agreed to
    ///         it and whoever holds its offer's position token at this moment
    ///         (the same wallet when it has no token), and any of one side's
    ///         two equal to any of the other's is a wallet dealing with
    ///         itself. The one rule every opening route and preview asks.
    function sharedParty(address agreedA, address heldA, address agreedB, address heldB)
        internal
        pure
        returns (address)
    {
        if (agreedA == agreedB || agreedA == heldB) return agreedA;
        if (heldA == agreedB || heldA == heldB) return heldA;
        return address(0);
    }

    /// @notice {sharedParty} for two offers held in memory.
    function sharedPartyOf(LibVaipakam.Offer memory a, LibVaipakam.Offer memory b) internal view returns (address) {
        return sharedParty(a.creator, tokenHolderOf(a.positionTokenId, a.creator), b.creator, tokenHolderOf(b.positionTokenId, b.creator));
    }

    /// @notice Who holds an offer's position token now, or its creator when it
    ///         carries none. Unlike {holderOf} it answers for a refinance
    ///         request too, whose token gives no claim to the request.
    function tokenHolderOf(uint256 positionTokenId, address creator) internal view returns (address) {
        return holderOf(0, positionTokenId, creator);
    }

    /// @notice #3744 — the owner of the loan side an ACCEPTOR takes: in a
    ///         match, the holder of the matched lender offer's position token
    ///         (the creator's vault still funds it, and `loan.lender` stays
    ///         the creator as the funding-vault record); otherwise the
    ///         acceptor itself. A lender offer that carries no position token
    ///         of its own keeps its creator.
    /// @param  acceptor           The accept's resolved acceptor.
    /// @param  matchLenderOfferId The matched lender offer when the fill is a
    ///                            match (carried, #3851), else zero.
    function acceptorSideOwner(address acceptor, uint256 matchLenderOfferId)
        internal
        view
        returns (address)
    {
        if (matchLenderOfferId == 0) return acceptor;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 lenderOfferId = matchLenderOfferId;
        LibVaipakam.Offer storage lo = s.offers[lenderOfferId];
        if (lo.creator != acceptor) return acceptor;
        return holder(lo);
    }

    bytes32 private constant SLICE_TOKEN_TO = keccak256("vaipakam.offer.sliceTokenTo");

    /// @notice #3744 — a collection offer's one-loan slice is minted with its
    ///         position token in the hands of the holder of the PARENT
    ///         offer's token, so the loan side it creates follows the parent.
    ///         Set by the slice's drawer for the next offer token minted in
    ///         this transaction; {takeSliceTokenTo} consumes it.
    function bindSliceTokenTo(address to) internal {
        bytes32 key = SLICE_TOKEN_TO;
        assembly ("memory-safe") {
            tstore(key, to)
        }
    }

    /// @notice Who WILL receive the offer token about to be minted for
    ///         `creator` (the bound slice recipient, else the creator),
    ///         without consuming the binding.
    function sliceTokenTo(address creator) internal view returns (address to) {
        bytes32 key = SLICE_TOKEN_TO;
        assembly ("memory-safe") {
            to := tload(key)
        }
        if (to == address(0)) to = creator;
    }

    /// @notice Who receives the offer token being minted for `creator`: the
    ///         bound slice recipient once (then cleared), else the creator.
    function takeSliceTokenTo(address creator) internal returns (address to) {
        bytes32 key = SLICE_TOKEN_TO;
        assembly ("memory-safe") {
            to := tload(key)
        }
        if (to == address(0)) return creator;
        assembly ("memory-safe") {
            tstore(key, 0)
        }
    }
}
