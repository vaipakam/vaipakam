// src/facets/OfferAcceptTermsFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibDueBy} from "../libraries/LibDueBy.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibBasketAcceptTerms} from "../libraries/LibBasketAcceptTerms.sol";
import {LibBasketStage} from "../libraries/LibBasketStage.sol";
import {LibAcceptTerms} from "../libraries/LibAcceptTerms.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IVaultCommitmentsOpen} from "../libraries/LibOfferCommitment.sol";
import {LibVaultCommitmentTypes} from "../vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibSaleSolvency} from "../libraries/LibSaleSolvency.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibOfferMatchExecute} from "../libraries/LibOfferMatchExecute.sol";
import {LibTransactionValue} from "../libraries/LibTransactionValue.sol";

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
    /// @notice An offer that is not (or no longer) a live offer.
    error InvalidOffer();
    /// @notice The offer was already consumed by a parallel sale.
    error OfferConsumedBySale(uint96 offerId);
    /// @notice The offer was cancelled.
    error OfferCancelled(uint96 offerId);
    /// @notice The offer expired at `expiresAt`.
    error OfferExpired(uint256 offerId, uint64 expiresAt);
    /// @notice The sale vehicle's linked loan is past its maturity.
    error SaleLoanPastMaturity();
    /// @notice A partly filled offer fills only through the matcher.
    error OfferPartiallyFilled(uint256 offerId, uint256 amountFilled);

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

    /// @dev #662 — the single anti-phishing chokepoint. Consumes the
    ///      acceptor's replay nonce, binds every loan-affecting field by
    ///      EQUALITY against the stored offer, then has the acceptor's vault
    ///      check the acceptor's commitment to those terms (#3379 B3 part 2c-2) (role-correct endpoints for ERC-20 lender/borrower; `amount`
    ///      for NFT), and validates the acknowledged-illiquid asset identities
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
        // A basket offer is accepted only through its own typed acceptance
        // ({verifyAndBindBasketAccept}, #4537), refused here by name.
        if (LibLoanCollateral.isBasket(LibVaipakam.storageSlot().offers[offerId])) {
            revert BasketOfferNeedsBasketAccept(offerId);
        }
        // 1-3 — the signing window, the funds-mover and the nonce.
        _openAccept(terms, acceptor);
        // 4 — field-by-field equality against the stored offer (pure; no
        //     liquidity read, so no TOCTOU).
        _bindTermsToOffer(offerId, offerKey, terms, LibVaipakam.storageSlot(), false);
        // 5 — #3379 B3 part 2c-2: the acceptor's VAULT checks the acceptor's
        //     `Accept` commitment to exactly these terms, uses it once, and
        //     holds the collateral it pledges for the loan's collateral lien,
        //     which opens under it later in this transaction. A signature is
        //     checked in the vault's own domain (ECDSA or ERC-1271); with no
        //     signature, the owner must have authorized the commitment in its
        //     vault earlier in this transaction (a smart account's batch), or
        //     be a contract wallet whose ERC-1271 answer approves the digest
        //     with an empty signature.
        IVaultCommitmentsOpen(LibFacet.vaultOf(acceptor)).openCommitted(
            LibVaultCommitmentTypes.KIND_ACCEPT,
            LibAcceptTerms.commitmentTerms(terms),
            LibVaultLienTypes.NONE,
            0,
            signature.length == 0 ? LibVaultCommitmentTypes.PROOF_CALL : LibVaultCommitmentTypes.PROOF_SIG,
            signature
        );
        _inject(terms);
    }

    /// @notice Diamond-internal: {verifyAndBindAccept} for a basket offer
    ///         (#4537). Spends the acceptance's nonce from the same nonce
    ///         space, binds every term the single acceptance binds against
    ///         the stored offer, with every single-collateral field zero, has
    ///         the acceptor's vault check its `BasketAccept` commitment (the
    ///         single acceptance's terms plus the legs,
    ///         {LibBasketAcceptTerms}) and injects the same acknowledgements. The legs themselves are
    ///         checked against the offer's leg record when the loan opens
    ///         ({BasketLoanFacet}); the basket entry stages exactly the legs
    ///         signed here.
    /// @param offerId   The stored basket offer.
    /// @param offerKey  keccak256(abi.encode(offerId)) for a posted offer; the
    ///                  basket order hash for a signed basket order.
    /// @param basket    The acceptor's signed basket acceptance.
    /// @param signature The acceptor's signature of the commitment in its
    ///                  vault's domain (ECDSA or ERC-1271); empty when it
    ///                  authorized the commitment in its vault this
    ///                  transaction.
    /// @param acceptor  The caller of the basket entry (the funds-mover).
    function verifyAndBindBasketAccept(
        uint256 offerId,
        bytes32 offerKey,
        LibBasketAcceptTerms.BasketAcceptTerms calldata basket,
        bytes calldata signature,
        address acceptor
    ) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (!LibLoanCollateral.isBasket(LibVaipakam.storageSlot().offers[offerId])) {
            revert LibLoanCollateral.BasketLegsInvalid();
        }
        LibAcceptTerms.AcceptTerms calldata t = basket.terms;
        // A basket's collateral is its legs: every single-collateral field of
        // the signed terms names none (field 5 of {OfferTermsMismatch}), the
        // single bound included (#4475: a basket's bound is per leg, and no
        // discounted route takes a basket).
        if (
            t.collateralAsset != address(0) || t.collateralAmount != 0 || t.collateralTokenId != 0
                || t.collateralQuantity != 0 || t.collateralAssetType != 0
                || t.acknowledgedIlliquidCollateralAsset != address(0)
                || (uint256(t.minLiquidationLtvBps) | t.maxLiqDiscountBps) != 0
        ) revert OfferTermsMismatch(5);
        LibBasketAcceptTerms.requireShape(basket.legs, t.lendingAsset);
        _openAccept(t, acceptor);
        _bindTermsToOffer(offerId, offerKey, t, LibVaipakam.storageSlot(), true);
        // The acceptor's VAULT checks the acceptor's `BasketAccept`
        // commitment to exactly these terms and legs, uses it once, and (a
        // borrower acceptor's) holds the legs for the loan's basket
        // collateral lien, which opens under it later in this transaction,
        // as for a single acceptance (#4537 part B).
        IVaultCommitmentsOpen(LibFacet.vaultOf(acceptor)).openCommitted(
            LibVaultCommitmentTypes.KIND_BASKET_ACCEPT,
            LibBasketAcceptTerms.commitmentTerms(basket),
            LibVaultLienTypes.NONE,
            0,
            signature.length == 0 ? LibVaultCommitmentTypes.PROOF_CALL : LibVaultCommitmentTypes.PROOF_SIG,
            signature
        );
        _inject(t);
    }

    /// @dev The first steps of every acceptance, single or basket: the signing
    ///      window, the digest bound to the funds-mover, and the single-use
    ///      nonce from the one nonce space ({LibAcceptTerms.consumeNonce}).
    function _openAccept(LibAcceptTerms.AcceptTerms calldata terms, address acceptor) private {
        // 1 — signing window: the acceptance's own deadline (#3412, the one
        // timing rule; required).
        LibTiming.requireDeadline(terms.deadline);
        // 2 — bind the digest to the funds-mover (no cross-ERC-1271 replay).
        if (terms.acceptor != acceptor) {
            revert AcceptorMismatch();
        }
        // 3 — single-use nonce (replay protection).
        LibAcceptTerms.consumeNonce(terms.acceptor, terms.nonce);
        // 4 — VLT-752: the acceptor's vault is paid the loan or pledges for
        // it, so the acceptor signs the version of its settings it was
        // shown, whoever sends the acceptance. The caller's next step has the
        // vault check the signature.
        LibSettingsVersion.requireSigned(acceptor, terms.settingsVersion);
    }

    /// @dev The last step of every acceptance, single or basket: inject the
    ///      acknowledgements the accept reads.
    function _inject(LibAcceptTerms.AcceptTerms calldata terms) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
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
        LibVaipakam.Storage storage s,
        bool basket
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
        // correct re-sign), duration `==` the loan's `durationDays` and due
        // date `==` the loan's by its clock, signed in `dueBy` (the days alone
        // don't fix the end: an extension or a handover restarts the term;
        // what remains is derived + shown live, never bound), collateral `>=`-style (a reduction
        // fails the buyer's floor; a harmless top-up only improves the position).
        // Rate stays bound to the seller's offer ask (genuinely immutable there).
        uint256 saleLoanId = s.saleOfferToLoanId[offerId];

        // Field indices match the legend on {OfferTermsMismatch}.
        if (t.offerKey != offerKey) revert OfferTermsMismatch(1);
        if (t.offerCreator != o.creator) revert OfferTermsMismatch(2);
        if (t.offerType != uint8(o.offerType)) revert OfferTermsMismatch(3);
        if (t.lendingAsset != o.lendingAsset) revert OfferTermsMismatch(4);
        if (!basket && t.collateralAsset != LibLoanCollateral.asset(o)) revert OfferTermsMismatch(5);
        if (saleLoanId != 0) {
            LibVaipakam.Loan storage saleLoan = s.loans[saleLoanId];
            if (t.amount != saleLoan.principal) revert OfferTermsMismatch(6);
            // A basket's floor is per leg, checked where its legs are read
            // ({BasketLoanFacet.takeBasketCollateralIn}).
            if (!basket && LibLoanCollateral.amount(saleLoan) < t.collateralAmount) revert OfferTermsMismatch(7);
            {
                uint256 dueAt = LibLoanClock.maturity(saleLoan);
                if (t.dueBy != dueAt) revert SaleLoanDueDateDiffers(saleLoanId, t.dueBy, dueAt);
            }
            if (t.durationDays != saleLoan.durationDays) revert OfferTermsMismatch(9);
        } else {
            if (t.amount != roleAmount) revert OfferTermsMismatch(6);
            if (!basket && t.collateralAmount != LibLoanCollateral.amount(o)) revert OfferTermsMismatch(7);
            // #4734 — a due-by request binds the term a fill takes now: the
            // whole days left to its date ({LibDueBy.term}). An acceptor who
            // signed on one day and lands on the next re-signs.
            if (t.durationDays != LibDueBy.term(o.durationDays, o.dueBy)) revert OfferTermsMismatch(9);
        }
        // #3635 A — on a rate-linked offer the signed rate is the acceptor's
        // limit, not an equality: the endpoint follows the reference, and
        // `RateLinkFacet.originationRate` refuses the accept when it is worse
        // for the acceptor than this limit.
        if (o.linkKind == 0 && t.interestRateBps != roleRate) revert OfferTermsMismatch(8);
        if (t.tokenId != o.tokenId) revert OfferTermsMismatch(10);
        if (t.quantity != o.quantity) revert OfferTermsMismatch(12);
        if (t.assetType != uint8(o.assetType)) revert OfferTermsMismatch(14);
        // A basket's collateral fields were bound to zero by its entry.
        if (!basket) {
            if (t.collateralTokenId != LibLoanCollateral.tokenId(o)) revert OfferTermsMismatch(11);
            if (t.collateralQuantity != LibLoanCollateral.quantity(o)) revert OfferTermsMismatch(13);
            if (t.collateralAssetType != uint8(LibLoanCollateral.assetType(o))) revert OfferTermsMismatch(15);
        }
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
        // #4734 — the acceptor signs the request's due-by date (0 = none). A
        // loan sale's date is the loan's, bound above.
        if (saleLoanId == 0 && t.dueBy != o.dueBy) revert OfferTermsMismatch(25);
    }

    /// @notice Diamond-internal: refuses an offer whose stored state does not
    ///         let it open a loan now, and returns the loan it is a
    ///         lender-sale vehicle for (0 = none). Asked by every accept
    ///         (`OfferAcceptFacet._acceptOfferValue`) before any value moves.
    /// @dev    Moved here whole from the accept for EIP-170 room (#3851 stage
    ///         2): the checks, their order and their errors are unchanged, and
    ///         the errors are declared here too with the same signatures, so
    ///         both facets' ABIs decode them. Reads only; an offer built in the
    ///         call (`offerId == 0`) keys no stored row and has no sale link.
    /// @param offerId      The stored offer's id, or 0 for a value built in the call.
    /// @param amountFilled The offer's filled amount, from the accepted value.
    /// @param expiresAt    The offer's expiry (0 = good till cancelled).
    /// @param termsSetAt   When the offer's terms were last set.
    /// @param refinanceTargetLoanId The open loan the offer asks to refinance (0 = none).
    /// @param assetType    The offer's lending asset type.
    /// @param prepayAsset  The rental prepay asset (rentals only).
    /// @param isMatch      True when the accept is a match leg.
    /// @return _saleLoanId The loan this offer opens a lender-sale vehicle for, or 0.
    function requireOfferAcceptable(
        uint256 offerId,
        uint256 amountFilled,
        uint64 expiresAt,
        uint64 termsSetAt,
        uint256 refinanceTargetLoanId,
        LibVaipakam.AssetType assetType,
        address prepayAsset,
        bool isMatch
    ) external view returns (uint256 _saleLoanId) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #951 v2 (Codex #959) — honor the canonical `offerCancelled` marker.
        // `teardownStaleSaleListing` sets it (and clears `saleOfferToLoanId`) when
        // a listed loan goes terminal; without this the torn-down sale offer,
        // whose `accepted`/`amountFilled`/`consumedBySale` flags are all unset and
        // which hasn't expired, would bind as a NORMAL offer here and could
        // originate a loan. Covers every cancellation path, not just sale
        // teardown.
        if (offerId != 0 && s.offerCancelled[offerId]) revert OfferCancelled(uint96(offerId));
        // #3328 — a collection offer fills only through its own entry.
        if (offerId != 0 && s.collectionOffer[offerId].set.kind != LibVaipakam.CollateralSetKind.None) {
            revert CollectionParentNotFillable(offerId);
        }
        // #4537 — a basket offer opens only from a basket entry, which staged
        // the acceptor's signed legs first; every other route that reaches
        // the accept (the direct and permit accepts, the match core, a signed
        // or collection slice, a slot or instant fill) is refused by name.
        // The branch is read from the stored offer, never a flag.
        if (offerId != 0 && LibLoanCollateral.isBasket(s.offers[offerId]) && !LibBasketStage.isStaged(offerId)) {
            revert BasketOfferNeedsBasketAccept(offerId);
        }
        // #3844 — an offer posted to take over a loan's obligation is consumed
        // only by that loan's handover, never opened into a new loan.
        if (offerId != 0 && s.takeoverOfferLoan[offerId] != 0) revert TakeoverOfferNotFillable(offerId);
        // T-407-C (#566) Codex P1 — a partially-filled offer (amountFilled
        // > 0 but not yet dust-closed, so accepted == false) is a
        // matchOffers-managed entity: the matcher consumes its remaining
        // capacity and owns the lien decrement. A DIRECT accept here would
        // size the loan off the offer's FULL ceiling (not the residual)
        // and, after releasing the residual offer-principal lock below,
        // fund a loan larger than the remaining capacity — pulling the
        // creator's unrelated free balance. Reject it; the matcher is the
        // only valid path for a partially-filled offer. (Partial fills
        // exist only under `partialFillEnabled`; single-fill offers go
        // 0 → fully-consumed in one shot and never reach here with
        // amountFilled > 0. The match path sets `isMatch`, so
        // this never fires on a match-routed accept.)
        if (!isMatch && amountFilled > 0) {
            revert OfferPartiallyFilled(offerId, amountFilled);
        }
        // T-086 Round-8 (#358) §19.7b — terminal-state gate. If the
        // offer was already consumed by a parallel sale (Scenario A),
        // refuse the accept — the collateral NFT is gone, no loan can
        // be created. Same parallel-mapping pattern as `offerCancelled`
        // (the Offer struct has no `status` field per LibVaipakam:1173).
        if (offerId != 0 && s.offerConsumedBySale[offerId]) {
            revert OfferConsumedBySale(uint96(offerId));
        }
        // #195 — GTT / offer-expiry. Lazy-enforcement gate: the storage
        // row may still be in place after `expiresAt` (no keeper sweep)
        // but every fill / match path must refuse to bind it to a loan.
        // Routes through `LibVaipakam.isOfferExpired` so the GTC short-
        // circuit lives in one place. Surfaces `(offerId, expiresAt)` so
        // the frontend can render "this offer expired N minutes ago".
        if (LibVaipakam.offerExpiryPassed(expiresAt)) {
            revert OfferExpired(offerId, expiresAt);
        }
        // #3443 — the offer's terms must have stood the minimum age, so an
        // offer cannot be created or re-priced and taken in the same block.
        LibTiming.requireOfferAged(offerId, termsSetAt, refinanceTargetLoanId);
        // #1503 PR-A (Codex #1505 r1 P1) — a sale VEHICLE's fill must also
        // respect the linked loan's LIVE maturity, enforced HERE, before any
        // value moves. Post-upgrade vehicles are covered by the expiry gate
        // above (their `expiresAt` is clamped at the loan's maturity at
        // listing), but a PRE-UPGRADE vehicle carries the GTC sentinel
        // (`expiresAt == 0`) and sails past it — without this gate a buyer
        // could purchase an overdue position inside the grace window.
        // Deliberately NOT re-checked in `completeLoanSale`: the completion
        // hop finishes what acceptance already committed (buyer principal
        // moved, temp vehicle loan live), so refusing there would strand a
        // committed buyer on the documented manual-recovery path — maturity
        // must gate the entry, not the settlement of an entered position.
        // The sale link this offer opens a lender-sale vehicle for (0 = none;
        // always none for a value built in the call).
        _saleLoanId = offerId == 0 ? 0 : s.saleOfferToLoanId[offerId];
        {
            uint256 saleLoanId = _saleLoanId;
            if (saleLoanId != 0) {
                LibVaipakam.Loan storage saleLoan = s.loans[saleLoanId];
                // The linked position must still EXIST before anything is
                // measured about it (Codex #1635 r10). `LoanFacet.initiateLoan`
                // enforces this too, but it runs after the guards below, so a
                // listing whose loan was HF-liquidated or defaulted before its
                // stale listing was torn down used to be judged on solvency
                // first — reporting a health shortfall for a position that no
                // longer exists. Ordered here so the reason names the real
                // problem. Same `InvalidOffer` as `LoanFacet` uses for this, so
                // the two paths speak with one voice.
                if (saleLoan.status != LibVaipakam.LoanStatus.Active) {
                    revert InvalidOffer();
                }
                if (
                    block.timestamp >= LibLoanClock.maturity(saleLoan)
                ) revert SaleLoanPastMaturity();
                // #1503 PR-E (design item 11) — the BINDING solvency
                // admission floor. `createLoanSaleOffer` checks it too, but
                // a listing rests while the position keeps moving: only the
                // read at the moment the buyer's value commits governs what
                // they actually inherit. Enforced HERE, alongside maturity
                // and for the same reason — before any buyer value moves,
                // never at `completeLoanSale`, where a revert would strand a
                // buyer whose principal has already settled.
                LibSaleSolvency.assertSaleSolvent(saleLoanId);
            }
        }

        // #569 decision D-2 (Codex #572 P1 #4, 2026-06-13) — accept-time
        // guard mirroring the offer-create gate. A rental offer created
        // BEFORE `vpfiToken` was configured (or while it was a different
        // address) could carry VPFI as its prepay asset and slip past
        // the create-time gate.
        // Refuse to bind such an offer into a loan.
        if (
            assetType != LibVaipakam.AssetType.ERC20 &&
            s.vpfiToken != address(0) &&
            prepayAsset == s.vpfiToken
        ) {
            revert VpfiNotAllowedAsRentalPrepay();
        }
    }

    /// @notice The match core's refusals of a stored offer named by id
    ///         (#3851 stage 2): a refinance-tagged lender offer, an offset
    ///         vehicle, a collection parent, a lender-sale vehicle, a takeover
    ///         offer, a refinance request that fails admission. The rule is
    ///         `LibOfferMatchExecute.requireStoredMatchable`, run here so the
    ///         match facet carries only the call. Id zero (a side built in the
    ///         call) is skipped. Callable only by the Diamond itself.
    /// @param lenderOfferId   The stored lender offer, or 0 for a built side.
    /// @param borrowerOfferId The stored borrower offer, or 0 for a built side.
    function requireStoredMatchable(uint256 lenderOfferId, uint256 borrowerOfferId) external view {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibOfferMatchExecute.requireStoredMatchable(LibVaipakam.storageSlot(), lenderOfferId, borrowerOfferId);
    }

    /// @notice #627 — the KYC transaction value the accept applies to a loan
    ///         opening from stored offer `offerId` at `lendingAmount`
    ///         ({LibTransactionValue.ofOffer}), so an off-loan caller applies the
    ///         SAME numeraire valuation the accept path uses.
    /// @dev    Lets the ERC-4626 aggregator adapter screen its real
    ///         principal's KYC at the exact value the Diamond would otherwise
    ///         apply to the adapter, and the accept and intent previews ask
    ///         it. Moved off `OfferAcceptFacet` (#4734, EIP-170 room),
    ///         selector unchanged. Pure read; no state change.
    /// @param  offerId       The counterparty (borrower) offer being filled.
    /// @param  lendingAmount The loan principal for this fill.
    /// @return valueNumeraire The transaction value, scaled to 1e18.
    function calculateTransactionValueNumeraire(uint256 offerId, uint256 lendingAmount)
        external
        view
        returns (uint256 valueNumeraire)
    {
        return LibTransactionValue.ofOffer(LibVaipakam.storageSlot().offers[offerId], lendingAmount);
    }
}
