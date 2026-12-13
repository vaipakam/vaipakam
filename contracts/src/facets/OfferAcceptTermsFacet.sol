// src/facets/OfferAcceptTermsFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibAcceptTerms} from "../libraries/LibAcceptTerms.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title OfferAcceptTermsFacet
 * @author Vaipakam Developer Team
 * @notice The accept-terms check (#662): verifies an acceptor's EIP-712
 *         `AcceptTerms` signature, consumes its nonce, binds every
 *         loan-affecting field against the stored offer and injects the
 *         acceptor's acknowledgements for the accept that follows.
 * @dev    Split off `OfferAcceptFacet` (#3851, EIP-170 room) as a pure move:
 *         the rule, its order and its errors are unchanged. Every accept that
 *         binds signed terms reaches it through one Diamond-only self-call,
 *         {verifyAndBindAccept}: the direct accepts (`acceptOffer`,
 *         `acceptOfferWithPermit`, with the offer key
 *         `keccak256(abi.encode(offerId))` and the caller as acceptor), the
 *         signed-offer fills (`SignedOfferFacet`) and the collection fills
 *         (`CollectionOfferFacet`). Its errors are declared in
 *         `IVaipakamErrors`, so every facet's ABI decodes them.
 *         **Refreshed together with OfferAcceptFacet, SignedOfferFacet and
 *         CollectionOfferFacet**: a caller refreshed without this host
 *         reverts `FunctionDoesNotExist` on every accept that binds terms.
 */
contract OfferAcceptTermsFacet is IVaipakamErrors {
    /// @notice Diamond-internal: verify + bind an EIP-712 `AcceptTerms` for an
    ///         accept: the direct accepts, the collection fills, and the
    ///         signed-offer fill path (`SignedOfferFacet.acceptSignedOffer*`),
    ///         where the offer is materialized in the same tx and the acceptor
    ///         is the signed taker (the fill's `taker`), not `msg.sender`.
    /// @dev    Gated `msg.sender == address(this)` so only a same-tx cross-facet
    ///         call reaches it. Keeps the field-binding logic in ONE place
    ///         (this facet) rather than duplicating it into each accept host.
    ///         The direct accepts call it too, with
    ///         `keccak256(abi.encode(offerId))` as the key and their caller
    ///         as the acceptor.
    /// @param offerId   The materialized offer id.
    /// @param offerKey  `keccak256(abi.encode(offerId))` on a direct accept;
    ///                  the signed-offer EIP-712 digest on the signed-offer
    ///                  path (no offerId existed at sign time there).
    /// @param terms     The acceptor's signed `AcceptTerms`.
    /// @param signature ECDSA / ERC-1271 signature over `terms`.
    /// @param acceptor  The resolved signed-offer acceptor (the funds-mover).
    function verifyAndBindAccept(
        uint256 offerId,
        bytes32 offerKey,
        LibAcceptTerms.AcceptTerms calldata terms,
        bytes calldata signature,
        address acceptor
    ) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _verifyAndBindAccept(offerId, offerKey, terms, signature, acceptor);
    }

    // NOTE: there is intentionally NO on-chain `hashAcceptTerms` digest view.
    // EIP-712 digests are a pure client-side computation — the frontend signs via
    // `signTypedData` (it never needed a view), and tests recover the digest with
    // `LibAcceptTerms.digestFor(terms, diamond)`. Hosting the view here cost this
    // facet bytecode it has no EIP-170 room for once #730 added
    // `AcceptTerms.riskTermsVersion`, so it was removed in favour of the off-chain
    // helper. The signed-offer fill path likewise binds its order hash off-chain.

    /// @dev #662 — the single anti-phishing chokepoint. Verifies the acceptor's
    ///      EIP-712 `AcceptTerms` signature, consumes its replay nonce, then
    ///      binds every loan-affecting field by EQUALITY against the stored
    ///      offer (role-correct endpoints for ERC-20 lender/borrower; `amount`
    ///      for NFT) and validates the acknowledged-illiquid asset identities
    ///      against the on-chain liquidity classification. Reverts before any
    ///      value moves. Pure function of (stored offer, signed terms) — see
    ///      `docs/DesignsAndPlans/OfferAcceptTermBindingDesign.md` §8b.
    function _verifyAndBindAccept(
        uint256 offerId,
        bytes32 offerKey,
        LibAcceptTerms.AcceptTerms calldata terms,
        bytes calldata signature,
        address acceptor
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // 1 — signing window: the acceptance's own deadline (#3412, the one
        // timing rule; required).
        LibTiming.requireDeadline(terms.deadline);
        // 2 — bind the digest to the funds-mover (no cross-ERC-1271 replay).
        if (terms.acceptor != acceptor) {
            revert AcceptorMismatch();
        }
        // 3 — single-use nonce (replay protection).
        if (s.acceptNonceUsed[terms.acceptor][terms.nonce]) {
            revert AcceptNonceUsed();
        }
        s.acceptNonceUsed[terms.acceptor][terms.nonce] = true;
        // 4 — EIP-712 signature (ECDSA or ERC-1271 via OZ SignatureChecker).
        if (!LibAcceptTerms.verify(terms, signature)) {
            revert AcceptSignatureInvalid();
        }
        // 5 — field-by-field equality against the stored offer (pure; no
        //     liquidity read, so no TOCTOU).
        _bindTermsToOffer(offerId, offerKey, terms, s);
        // 6 — forward the signed acknowledged-illiquid identities to the LTV/HF
        //     bypass site, which ENFORCES them against the same liquidity reads
        //     that authorise the bypass (Codex #724 P1 — a hostile ERC-20 could
        //     otherwise flip a leg's liquidity between an entry-time check and
        //     the gate). `_acceptOffer` clears this injection. The match path
        //     never sets it (exempt).
        s.acceptAckIlliquidLend = terms.acknowledgedIlliquidLendingAsset;
        s.acceptAckIlliquidColl = terms.acknowledgedIlliquidCollateralAsset;
        s.acceptAckActive = true;
        // #1347 — inject the acceptor's signed Full VPFI tariff opt-in for the
        // post-mint `chargeFullTariff` (and the pre-mint borrower-LIF +10% fold)
        // to read. Party-scoped: the acceptor authorizes draining `C*` from
        // their OWN vault. Like the ack fields above, read only while
        // `acceptAckActive`, so the keeper-match path (which never sets these)
        // keeps the acceptor's side non-Full. `maxCStar` is MANDATORY whenever
        // `acceptorFull` (rev-15 §3) — fail fast here, symmetric with the creator
        // setter's `FullTariffMaxCStarRequired`, so a malformed signature can't
        // fill as non-Full (any positive `C*` over-max) or, if `C*` rounds to 0,
        // stamp Full with no bound (Codex #1366 r4 P3).
        if (terms.acceptorFull && terms.acceptorMaxCStar == 0) {
            revert FullTariffMaxCStarRequired();
        }
        s.acceptAckAcceptorFull = terms.acceptorFull;
        s.acceptAckAcceptorAllowFullDowngrade = terms.acceptorAllowFullDowngrade;
        s.acceptAckAcceptorMaxCStar = terms.acceptorMaxCStar;
        // #3682 — the integrator the acceptor named; the charge reads it only
        // when the acceptor is the borrower (a lender's offer).
        s.acceptAckIntegrator = terms.integrator;
        // #3635 A / #3713 — the signed rate limit (read only for a linked
        // offer) and the band acknowledgement, for the origination check in
        // `RateLinkFacet.originationRate`. Read only while `acceptAckActive`,
        // so neither needs clearing.
        s.acceptAckRateLimitBps = terms.interestRateBps;
        s.acceptAckRateFarAck = terms.rateFarFromAverageAcknowledged;
    }

    /// @dev Equality-bind every loan-affecting `AcceptTerms` field against the
    ///      stored offer. `amount` / `interestRateBps` bind against the
    ///      ROLE-CORRECT endpoint (ERC-20 lender ⇒ `amountMax` /
    ///      `interestRateBps`; ERC-20 borrower ⇒ `amount` / `interestRateBpsMax`;
    ///      NFT ⇒ `amount` / `interestRateBps` for both — mirrors
    ///      `LoanFacet._bookLoanTerms`). A diverging field reverts
    ///      `OfferTermsMismatch(<tag>)` so the frontend can pinpoint the drift.
    function _bindTermsToOffer(
        uint256 offerId,
        bytes32 offerKey,
        LibAcceptTerms.AcceptTerms calldata t,
        LibVaipakam.Storage storage s
    ) private view {
        LibVaipakam.Offer storage o = s.offers[offerId];
        bool isERC20 = o.assetType == LibVaipakam.AssetType.ERC20;
        bool isLender = o.offerType == LibVaipakam.OfferType.Lender;
        uint256 roleAmount = isERC20 ? (isLender ? o.amountMax : o.amount) : o.amount;
        uint256 roleRate = isERC20
            ? (isLender ? o.interestRateBps : o.interestRateBpsMax)
            : o.interestRateBps;

        // #951 v2 (Codex #959 bind-to-live) — for a lender-sale vehicle, bind
        // principal / duration / collateral against the LIVE loan instead of the
        // immutable offer snapshot. The snapshot drifts (partial-repay shrinks
        // principal, withdraw/auto-liq shrinks collateral, the term shrinks every
        // block) so no equality-vs-snapshot check converges — the buyer signs the
        // live position and #662's anti-phishing guarantee now protects against
        // loan drift. Bound to IMMUTABLE/DISCRETE facts only, never remaining
        // term: principal `==` live (a repay between view and mine forces a
        // correct re-sign), duration `==` the loan's ORIGINAL immutable
        // `durationDays` (fixed maturity = startTime + durationDays; remaining is
        // derived + shown live, never bound), collateral `>=`-style (a reduction
        // fails the buyer's floor; a harmless top-up only improves the position).
        // Rate stays bound to the seller's offer ask (genuinely immutable there).
        uint256 saleLoanId = s.saleOfferToLoanId[offerId];

        // Field indices match the legend on {OfferTermsMismatch}.
        if (t.offerKey != offerKey) revert OfferTermsMismatch(1);
        if (t.offerCreator != o.creator) revert OfferTermsMismatch(2);
        if (t.offerType != uint8(o.offerType)) revert OfferTermsMismatch(3);
        if (t.lendingAsset != o.lendingAsset) revert OfferTermsMismatch(4);
        if (t.collateralAsset != o.collateralAsset) revert OfferTermsMismatch(5);
        if (saleLoanId != 0) {
            LibVaipakam.Loan storage saleLoan = s.loans[saleLoanId];
            if (t.amount != saleLoan.principal) revert OfferTermsMismatch(6);
            if (saleLoan.collateralAmount < t.collateralAmount) revert OfferTermsMismatch(7);
            if (t.durationDays != saleLoan.durationDays) revert OfferTermsMismatch(9);
        } else {
            if (t.amount != roleAmount) revert OfferTermsMismatch(6);
            if (t.collateralAmount != o.collateralAmount) revert OfferTermsMismatch(7);
            if (t.durationDays != o.durationDays) revert OfferTermsMismatch(9);
        }
        // #3635 A — on a rate-linked offer the signed rate is the acceptor's
        // limit, not an equality: the endpoint follows the reference, and
        // `RateLinkFacet.originationRate` refuses the accept when it is worse
        // for the acceptor than this limit.
        if (o.linkKind == 0 && t.interestRateBps != roleRate) revert OfferTermsMismatch(8);
        if (t.tokenId != o.tokenId) revert OfferTermsMismatch(10);
        if (t.collateralTokenId != o.collateralTokenId) revert OfferTermsMismatch(11);
        if (t.quantity != o.quantity) revert OfferTermsMismatch(12);
        if (t.collateralQuantity != o.collateralQuantity) revert OfferTermsMismatch(13);
        if (t.assetType != uint8(o.assetType)) revert OfferTermsMismatch(14);
        if (t.collateralAssetType != uint8(o.collateralAssetType)) revert OfferTermsMismatch(15);
        if (t.prepayAsset != o.prepayAsset) revert OfferTermsMismatch(16);
        if (t.useFullTermInterest != o.useFullTermInterest) revert OfferTermsMismatch(17);
        if (t.allowsPartialRepay != o.allowsPartialRepay) revert OfferTermsMismatch(18);
        if (t.allowsPrepayListing != o.allowsPrepayListing) revert OfferTermsMismatch(19);
        if (t.allowsParallelSale != o.allowsParallelSale) revert OfferTermsMismatch(20);
        if (t.refinanceTargetLoanId != o.refinanceTargetLoanId) revert OfferTermsMismatch(21);
        if (t.parallelSaleOrderHash != o.parallelSaleOrderHash) revert OfferTermsMismatch(22);
        if (t.periodicInterestCadence != uint8(o.periodicInterestCadence)) revert OfferTermsMismatch(23);
        // linkedLoanId — the auto-linked sale/offset target (0 for a normal
        // offer). saleOfferToLoanId takes precedence; both 0 ⇒ must bind 0.
        uint256 linked = saleLoanId;
        if (linked == 0) linked = s.offsetOfferToLoanId[offerId];
        if (t.linkedLoanId != linked) revert OfferTermsMismatch(24);
    }

}
