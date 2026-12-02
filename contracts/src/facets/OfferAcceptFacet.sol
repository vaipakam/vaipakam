// src/facets/OfferAcceptFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPriceCache} from "../libraries/LibPriceCache.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAcceptTerms} from "../libraries/LibAcceptTerms.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibAcceptContext} from "../libraries/LibAcceptContext.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {RefinanceFacet} from "./RefinanceFacet.sol";
import {LibAutoRefinanceCheck} from "../libraries/LibAutoRefinanceCheck.sol";
import {LibSaleSolvency} from "../libraries/LibSaleSolvency.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibPermit2, ISignatureTransfer} from "../libraries/LibPermit2.sol";
import {LibOfferMatch} from "../libraries/LibOfferMatch.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {LoanFacet} from "./LoanFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";
import {EarlyWithdrawalSettleFacet} from "./EarlyWithdrawalSettleFacet.sol";
import {PrecloseOffsetFacet} from "./PrecloseOffsetFacet.sol";
import {FeeEntitlementFacet} from "./FeeEntitlementFacet.sol";
import {LibFeeEntitlement} from "../libraries/LibFeeEntitlement.sol";
import {LibUserVault} from "../libraries/LibUserVault.sol";
import {OfferAcceptFeeFacet} from "./OfferAcceptFeeFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibRefinanceNetting} from "../libraries/LibRefinanceNetting.sol";

/**
 * @title OfferAcceptFacet
 * @author Vaipakam Developer Team
 * @notice Acceptance of lending and borrowing offers for the Vaipakam P2P
 *         lending platform — initiates the loan on accept. The creation
 *         half lives in `OfferCreateFacet` — `OfferFacet` was split in
 *         two (Issue #67) for EIP-170 contract-size headroom.
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable.
 *
 *      Supports three asset forms on each leg (principal and collateral):
 *      ERC-20, ERC-721 (rental), ERC-1155 (rental, fractional quantity).
 *      NFT rentals carry a borrower prepay of `amount * durationDays` plus a
 *      `RENTAL_BUFFER_BPS` (5%) buffer; daily pro-rata deduction happens in
 *      RepayFacet, buffer is swept at resolution time.
 *
 *      Compliance surface:
 *        - Country-pair check via {LibVaipakam.canTradeBetween} using
 *          ProfileFacet-stored user countries. **Phase 1**: `canTradeBetween`
 *          always returns true — country-pair sanctions are disabled at the
 *          protocol level; the call site is retained for zero-migration
 *          re-activation in Phase 2.
 *        - Tiered KYC (README §16) — transaction value in USD is computed
 *          from the liquid leg(s) and checked against
 *          {ProfileFacet.meetsKYCRequirement} for both counterparties.
 *        - Mandatory mutual consent on every create + accept —
 *          `creatorRiskAndTermsConsent` on the offer and
 *          `acceptorRiskAndTermsConsent` at accept time. The consent covers the
 *          combined abnormal-market + illiquid-assets fallback terms
 *          (docs/WebsiteReadme.md §"Offer and acceptance risk warnings",
 *          README.md §"Liquidity & Asset Classification"). Required on
 *          every offer regardless of leg liquidity — illiquid legs would
 *          additionally fail the LTV/HF gates without it, but consent is
 *          always gathered.
 *
 *      On accept, initiates the loan via cross-facet call to
 *      {LoanFacet.initiateLoan} and auto-completes any linked lender-sale
 *      vehicle ({EarlyWithdrawalSettleFacet.completeLoanSaleInternal}) or borrower-offset
 *      offer ({PrecloseOffsetFacet.completeOffset}) atomically.
 */
contract OfferAcceptFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors
{
    using SafeERC20 for IERC20;
    using Strings for uint256;

    /// @dev `OfferCreated`, the `OfferCreatedFields` struct, and
    ///      `OfferCreatedDetails` moved to `OfferCreateFacet` post-split
    ///      (Issue #67). Indexers filter by signature, so the topic0
    ///      hashes are unchanged.

    /// @notice Emitted when an offer is accepted.
    /// @param offerId            The ID of the accepted offer.
    /// @param acceptor           The address of the user accepting the offer.
    /// @param loanId             The ID of the initiated loan.
    /// @param matchAmount        The per-fill amount consumed by this
    ///        acceptance. Phase 1 single-fill acceptances always consume
    ///        the full `offer.amount`; Phase 2 partial fills will report
    ///        per-acceptance slices.
    /// @param newAmountFilled    Post-accept `s.offers[offerId].amountFilled`.
    /// @param newAccepted        Post-accept `s.offers[offerId].accepted`
    ///        (true once the offer is fully consumed).
    ///        EventSourcingAudit §3.2 — saves the watcher / cache a
    ///        follow-up `getOffer` round-trip.
    /// @custom:event-category state-change/offer-mutation
    event OfferAccepted(
        uint256 indexed offerId,
        address indexed acceptor,
        uint256 loanId,
        uint256 matchAmount,
        uint256 newAmountFilled,
        bool newAccepted
    );

    /// @dev `OfferCanceled` and `OfferCanceledDetails` moved to
    ///      `OfferCancelFacet` along with `cancelOffer` (Range Orders
    ///      Phase 1 OfferFacet split for EIP-170). Topic0 hashes are
    ///      identical so indexers see the same event regardless of
    ///      which facet emits.

    /// @dev Emitted by `OfferFacet.matchOffers` (and the
    ///      `acceptOffer` / `PrecloseFacet.transferObligationViaOffer`
    ///      wrappers around the shared
    ///      matching core, once Range Orders Phase 1 PR3 lands). Single
    ///      source-of-truth event for the matched terms — both midpoints
    ///      are emitted so downstream alt-rule analytics can reconstruct
    ///      the chosen point in the overlap range. Range Orders only —
    ///      not emitted on the legacy single-value `acceptOffer` path
    ///      until that path is refactored to call the matching core.
    /// @param lenderOfferId       Lender-side offer.
    /// @param borrowerOfferId     Borrower-side offer (or 0 when the
    ///                            acceptor synthesised a single-point
    ///                            counterparty via legacy `acceptOffer`).
    /// @param loanId              Loan minted by this match.
    /// @param matcher             `msg.sender` of the matching call.
    ///                            Recorded on `Loan.matcher` for the
    ///                            1% LIF kickback at terminal.
    /// @param matchAmount         Concrete principal chosen from the
    ///                            overlap (midpoint per design §4.2).
    /// @param matchRateBps        Concrete rate chosen from the overlap.
    /// @param lenderRemainingPostMatch  Lender's `amountMax - amountFilled`
    ///                            after this match. Indexers use this to
    ///                            render the offer's fill-progress bar
    ///                            without re-reading storage.
    /// @param lifMatcherFee       Amount of LIF (in lending-asset units
    ///                            on the standard path; in VPFI on the
    ///                            Phase 5 discount path) that flowed to
    ///                            `matcher` at this match. Zero on
    ///                            VPFI-discount loans where the fee
    ///                            settles at terminal instead.
    /// @dev `OfferMatched` event moved to `OfferMatchFacet` along with
    ///      the matchOffers entry point (Range Orders Phase 1
    ///      OfferFacet split for EIP-170). Indexers filter by
    ///      signature, so the topic0 hash is identical and downstream
    ///      consumers don't notice the move.

    /// @dev `OfferCloseReason` enum + `OfferClosed` event moved to
    ///      `OfferMatchFacet` and `OfferCancelFacet` (re-declared on
    ///      both with identical signature, so topic0 lands the same).
    ///      OfferFacet itself no longer emits `OfferClosed` — every
    ///      lifecycle terminal lives on the carved-out facets now.

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    error InvalidOffer();
    error InvalidAssetType();
    error OfferAlreadyAccepted();
    /// @notice T-086 Round-8 (#358) §19.7b — raised when accept is
    ///         attempted against an offer whose parallel-sale already
    ///         filled (Scenario A — buyer-side won the race). Parallel-
    ///         mapping terminal pattern (same shape as `offerCancelled`).
    error OfferConsumedBySale(uint96 offerId);
    /// @notice #951 v2 (Codex #959) — the offer was cancelled (its
    ///         `offerCancelled` marker is set, e.g. by a creator cancel or by
    ///         `teardownStaleSaleListing` clearing a stale sale listing). The
    ///         accept path now honors this canonical "dead offer" marker so a
    ///         torn-down sale offer can't originate a loan as a normal offer.
    error OfferCancelled(uint96 offerId);
    /// @notice Reverts when a single address would land on both sides of
    ///         the loan — same-wallet direct-accept of one's own offer
    ///         OR a matchOffers between two offers from the same creator.
    ///         See #194 + the ADR in
    ///         `docs/DesignsAndPlans/SelfTradePreventionADR.md`.
    /// @param party The collapsed address (lender == borrower).
    error SelfTradeForbidden(address party);
    // #195 — GTT / offer-expiry. Raised when `block.timestamp >=
    // offer.expiresAt && offer.expiresAt != 0` (lazy-enforcement gate
    // at every accept / match consumer). Surfaces `(offerId, expiresAt)`
    // so the frontend can render "this offer expired N minutes ago" —
    // and the indexer can mark the offer terminal off-chain even if the
    // storage row is still in place. The matching `MatchError.OfferExpired`
    // classifier in `LibOfferMatch.previewMatch` lets bots short-circuit.
    error OfferExpired(uint256 offerId, uint64 expiresAt);
    // #1503 PR-A (Codex #1505 r1) — a lender-sale vehicle's acceptance was
    // attempted at or past the linked loan's LIVE maturity
    // (`startTime + durationDays`, read at accept time). Post-upgrade
    // vehicles are normally caught by `OfferExpired` first (their expiry is
    // clamped at the maturity), so this primarily guards pre-upgrade GTC
    // vehicles (`expiresAt == 0`) and any term rewritten after listing. An
    // `Active` loan status alone is not proof of a pre-maturity loan — it
    // persists through the grace window, and a position must not change
    // lender hands while overdue.
    error SaleLoanPastMaturity();
    // #125 — AON ("All-or-Nothing") fill-mode terminal. Fired from
    // `OfferMatchFacet.matchOffers` when the matcher's would-be
    // matchAmount doesn't fully consume an AON offer, OR when the AON
    // offer already carries `amountFilled > 0` (defensive — AON
    // offers should never admit a prior fill). Surfaces the AON
    // offer's id, the required fill size (`offer.amount`, which equals
    // `amountMax` per the create-time single-value invariant), and the
    // would-be partial size the matcher computed, so a bot's revert
    // decoder can render "offer X is AON; your match would have only
    // filled <provided> of <required>." Declared here (rather than on
    // `OfferMatchFacet`) for ABI continuity with the other match-
    // routed errors that re-raise from this facet's revert vocabulary.
    error AonRequiresFullFill(uint256 offerId, uint256 required, uint256 provided);
    /// @notice T-407-C (#566) Codex P1 — a direct accept was attempted on
    ///         an offer that `matchOffers` has already partially filled.
    ///         Such an offer must be advanced only through the matcher,
    ///         which consumes its remaining capacity and owns the lien
    ///         decrement (see {OfferMatchFacet.matchOffers}).
    error OfferPartiallyFilled(uint256 offerId, uint256 amountFilled);
    // ── #662 — offer-accept term binding (anti-phishing) ───────────────
    /// @notice A field of the signed `AcceptTerms` did not equal the stored
    ///         offer's value (or its role-correct endpoint). `field` is a 1-based
    ///         index identifying the first diverging field, so the frontend can
    ///         point the acceptor at exactly what drifted between what they
    ///         signed and what the chain holds. A `uint8` (not a `bytes32` tag)
    ///         to keep the facet under the EIP-170 size limit. Legend:
    ///         1 offerKey · 2 offerCreator · 3 offerType · 4 lendingAsset ·
    ///         5 collateralAsset · 6 amount · 7 collateralAmount ·
    ///         8 interestRateBps · 9 durationDays · 10 tokenId ·
    ///         11 collateralTokenId · 12 quantity · 13 collateralQuantity ·
    ///         14 assetType · 15 collateralAssetType · 16 prepayAsset ·
    ///         17 useFullTermInterest · 18 allowsPartialRepay ·
    ///         19 allowsPrepayListing · 20 allowsParallelSale ·
    ///         21 refinanceTargetLoanId · 22 parallelSaleOrderHash ·
    ///         23 periodicInterestCadence · 24 linkedLoanId.
    error OfferTermsMismatch(uint8 field);
    // `IlliquidAssetNotAcknowledged(address)` is inherited from IVaipakamErrors
    // (shared with LoanFacet, which enforces it at the bypass site — Codex
    // #724 P1; see _verifyAndBindAccept's note).
    /// @notice The EIP-712 `AcceptTerms` signature did not verify for
    ///         `terms.acceptor` (ECDSA or ERC-1271).
    error AcceptSignatureInvalid();
    /// @notice `terms.acceptor` was not the account whose funds move on this
    ///         accept (the direct caller, or the resolved signed-offer
    ///         acceptor) — the digest is bound to one account by design.
    ///         Parameterless to keep the facet under EIP-170 (the caller holds
    ///         both addresses); same rationale for the two below.
    error AcceptorMismatch();
    /// @notice `terms.nonce` was already consumed by `terms.acceptor` — a
    ///         captured acceptance signature cannot be replayed.
    error AcceptNonceUsed();
    // NotOfferCreator inherited from IVaipakamErrors
    // Create-side errors (InvalidOfferType, OfferDurationExceedsCap, the
    // Range Orders Phase 1 errors, GetUserVaultFailed) live on
    // `OfferCreateFacet` / `LibUserVault` post-split (Issue #67).

    // `CancelCooldownActive` moved to `OfferCancelFacet` along with
    // `cancelOffer` (Range Orders Phase 1 OfferFacet split for
    // EIP-170).

    /**
     * @notice Accepts an existing offer and initiates the loan.
     * @dev Compliance gates (in order): country pair via
     *      {LibVaipakam.canTradeBetween}; liquidity re-check with mutual
     *      illiquid consent; tiered KYC via
     *      {ProfileFacet.meetsKYCRequirement} on the transaction
     *      numeraire-quoted value.
     *
     *      Asset flow:
     *        - ERC-20 loan: lender vault → borrower principal transfer;
     *          borrower-side collateral (ERC-20/721/1155) locked into borrower
     *          vault.
     *        - NFT rental (Lender-offer): borrower prepay (principal fee ×
     *          days + `RENTAL_BUFFER_BPS` buffer) pulled into borrower vault;
     *          rental user set on lender vault.
     *        - NFT rental (Borrower-offer): lender's NFT vaulted, rental
     *          user set.
     *      Delegates loan creation to {LoanFacet.initiateLoan} (LTV/HF gates
     *      apply there). Atomically auto-completes any linked
     *      saleOfferToLoanId / offsetOfferToLoanId flow.
     *
     *      Reverts: InvalidOffer, OfferAlreadyAccepted, CountriesNotCompatible,
     *      RiskAndTermsConsentRequired, KYCRequired,
     *      VaultWithdrawFailed, NFTRenterUpdateFailed, LoanInitiationFailed,
     *      OfferAcceptFailed. Emits OfferAccepted.
     * @param offerId The offer ID to accept.
     * @param terms The acceptor's EIP-712-signed `AcceptTerms` (#662). Carries
     *        the single mandatory risk-and-terms consent (`riskAndTermsConsent`
     *        — combined abnormal-market + illiquid-assets fallback terms, latched
     *        into the loan via {Loan.riskAndTermsConsentFromBoth}) AND every
     *        loan-affecting offer field, each bound by equality against the
     *        stored offer before any value moves. A phishing clone cannot
     *        hardcode an opaque `true` because the wallet renders these typed
     *        terms and the contract enforces the match.
     * @param signature ECDSA / ERC-1271 signature over `terms`'s EIP-712 digest;
     *        must recover to `terms.acceptor == msg.sender`.
     * @return loanId The ID of the initiated loan.
     */
    function acceptOffer(
        uint256 offerId,
        LibAcceptTerms.AcceptTerms calldata terms,
        bytes calldata signature
    ) external nonReentrant whenNotPaused returns (uint256 loanId) {
        // #662 — anti-phishing term binding. Verify the acceptor's EIP-712
        // signature, consume its nonce, and bind EVERY loan-affecting field
        // (plus the acknowledged-illiquid asset identities) against the stored
        // offer BEFORE any value moves. The acceptor here is the direct caller.
        _verifyAndBindAccept(offerId, _directOfferKey(offerId), terms, signature, msg.sender);
        // #3987 — one price per asset for the whole accept.
        LibPriceCache.warmPair(
            LibVaipakam.storageSlot().offers[offerId].lendingAsset,
            LibVaipakam.storageSlot().offers[offerId].collateralAsset
        );
        return
            _acceptOffer(
                offerId,
                terms.riskAndTermsConsent,
                /*usePermit=*/ false,
                _emptyPermit(),
                ""
            );
    }

    /// @notice Cross-facet entry point used exclusively by
    ///         `OfferMatchFacet.matchOffers` to invoke the same
    ///         `_acceptOffer` plumbing without re-acquiring the
    ///         shared `nonReentrant` lock that the outer
    ///         `matchOffers` already holds.
    /// @dev    Gated on `msg.sender == address(this)` so EOAs cannot
    ///         call this directly through the diamond fallback —
    ///         only same-tx cross-facet calls from another diamond
    ///         facet pass. Reentrancy is the caller's
    ///         responsibility (matchOffers' outer lock covers
    ///         this whole tx). The `whenNotPaused` gate also lives
    ///         on the outer entry, not here, to avoid double-checks
    ///         on an internal hop.
    ///
    ///         Permit2 is intentionally not exposed here — the
    ///         matching path doesn't pull acceptor-side ERC-20 (the
    ///         borrower's collateral is already vaulted at offer-
    ///         create time, and the lender principal flows vault-
    ///         internal). matchOffers always passes `usePermit=false`.
    /// @param offerId                 The borrower offer the matching
    ///                                core processes (see the docstring
    ///                                on `OfferMatchFacet.matchOffers`
    ///                                for why borrower-side, not lender).
    /// @param acceptorRiskAndTermsConsent Always passed as `true` from
    ///                                matchOffers — the lender (the
    ///                                injected counterparty) consented
    ///                                at lender-offer create time.
    /// @return loanId                 Newly initiated loan id.
    function acceptOfferInternal(
        uint256 offerId,
        bool acceptorRiskAndTermsConsent
    ) external returns (uint256 loanId) {
        if (msg.sender != address(this)) {
            revert UnauthorizedCrossFacetCall();
        }
        return
            _acceptOffer(
                offerId,
                acceptorRiskAndTermsConsent,
                /*usePermit=*/ false,
                _emptyPermit(),
                ""
            );
    }

    /**
     * @notice Permit2 variant of {acceptOffer} (Phase 8b.1).
     *
     * @dev Pulls the acceptor's ERC-20 asset (collateral for an ERC-20
     *      lender offer, prepay for an NFT-rental lender offer) via
     *      Uniswap's Permit2 using an off-chain signature. Saves the
     *      separate `approve` tx the classic path would need.
     *
     *      Only applies when the acceptor side actually pulls ERC-20.
     *      Borrower-offer accepts (lender as acceptor with ERC-20
     *      principal) go through the lender's vault-internal flow and
     *      don't need Permit2 on the acceptor side — call the classic
     *      {acceptOffer} in that case. Reverts {InvalidAssetType} when
     *      no acceptor ERC-20 pull applies.
     *
     * @param offerId                 The offer to accept.
     * @param terms                   The acceptor's EIP-712-signed `AcceptTerms`
     *                                (#662) — carries the single risk-and-terms
     *                                consent + every loan-affecting field bound
     *                                against the stored offer.
     * @param acceptSignature         ECDSA / ERC-1271 signature over `terms`.
     * @param permit                  Signed Permit2 `PermitTransferFrom`.
     * @param permitSignature         65-byte Permit2 ECDSA signature.
     * @return loanId                 The initiated loan's id.
     */
    function acceptOfferWithPermit(
        uint256 offerId,
        LibAcceptTerms.AcceptTerms calldata terms,
        bytes calldata acceptSignature,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes calldata permitSignature
    ) external nonReentrant whenNotPaused returns (uint256 loanId) {
        // Permit2 only covers ERC-20 acceptor pulls. Pre-validate the
        // offer shape so the caller can't sign a payload that never
        // gets honoured.
        LibVaipakam.Offer storage offer = LibVaipakam.storageSlot().offers[offerId];
        if (offer.creator == address(0)) revert InvalidOffer();
        if (offer.offerType != LibVaipakam.OfferType.Lender) {
            // Borrower-offer accept: acceptor is the lender; their
            // principal flow goes vault-internal. No acceptor pull to
            // Permit2-ify here.
            revert InvalidAssetType();
        }
        if (offer.assetType == LibVaipakam.AssetType.ERC20) {
            if (offer.collateralAssetType != LibVaipakam.AssetType.ERC20) {
                revert InvalidAssetType();
            }
        }
        // else: NFT rental — prepayAsset is ERC-20 by design, valid target.
        // #662 — bind the signed terms before the Permit2 pull / loan init.
        _verifyAndBindAccept(offerId, _directOfferKey(offerId), terms, acceptSignature, msg.sender);
        return
            _acceptOffer(
                offerId,
                terms.riskAndTermsConsent,
                /*usePermit=*/ true,
                permit,
                permitSignature
            );
    }

    /// @notice Diamond-internal: verify + bind an EIP-712 `AcceptTerms` for the
    ///         signed-offer fill path (`SignedOfferFacet.acceptSignedOffer*`),
    ///         where the offer is materialized in the same tx and the acceptor
    ///         is the injected `signedOfferAcceptor`, not `msg.sender`.
    /// @dev    Gated `msg.sender == address(this)` so only a same-tx cross-facet
    ///         call reaches it. Keeps the field-binding logic in ONE place
    ///         (this facet) rather than duplicating it into SignedOfferFacet.
    /// @param offerId   The materialized offer id.
    /// @param offerKey  The signed-offer EIP-712 digest (NOT keccak(offerId) —
    ///                  no offerId existed at sign time on this path).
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

    /// @dev The `AcceptTerms.offerKey` an acceptor signs on the DIRECT accept
    ///      paths — `keccak256(abi.encode(offerId))`. This is a pure client-side
    ///      computation (the frontend / test signer derive it locally — there's
    ///      no on-chain view, to keep the facet under EIP-170). The signed-offer
    ///      fill path instead binds the signed-offer order hash, passed
    ///      explicitly to {verifyAndBindAccept}.
    function _directOfferKey(uint256 offerId) private pure returns (bytes32) {
        return keccak256(abi.encode(offerId));
    }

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

    /// @dev Zero-valued `PermitTransferFrom` for the classic accept
    ///      path that doesn't use Permit2. Ignored downstream because
    ///      `_acceptOffer` branches on `usePermit` before touching it.
    function _emptyPermit()
        private
        pure
        returns (ISignatureTransfer.PermitTransferFrom memory)
    {
        return
            ISignatureTransfer.PermitTransferFrom({
                permitted: ISignatureTransfer.TokenPermissions({
                    token: address(0),
                    amount: 0
                }),
                nonce: 0,
                deadline: 0
            });
    }

    /// @dev #183 (PR #184 Codex round-1 P1.2) — direct-accept residual-
    ///      collateral refund for borrower offers.
    ///
    ///      When a lender direct-accepts a borrower offer where
    ///      `collateralAmountMax > collateralAmount`, the borrower's
    ///      pre-vaulted excess (`collateralAmountMax - collateralAmount`)
    ///      would otherwise be stranded — the offer terminates with
    ///      `accepted = true` here but matchOffers' dust-close refund
    ///      branch doesn't fire on the direct-accept path. Symmetric
    ///      with the legacy single-fill fallback that lives in
    ///      `OfferMatchFacet.matchOffers` lines 252-277 for the
    ///      `partialFillEnabled = OFF` case.
    ///
    ///      Extracted into a private helper because adding the inline
    ///      block to `_acceptOffer` pushed compilation over viaIR's
    ///      stack-too-deep budget by 3 slots. Storage references are
    ///      essentially pointers (1 slot each), so the helper's calling
    ///      frame stays lean.
    ///
    ///      ERC-20 collateral only — NFT collateral is whole-or-nothing
    ///      (`collateralAmount == collateralAmountMax` always for
    ///      ERC721/ERC1155 by OfferCreateFacet's
    ///      `LenderCollateralRangeNotAllowed` style invariants).
    ///
    ///      No-op on the matchOffers path (`matchOverride.active`) —
    ///      that path runs its own refund + dust-close accounting in
    ///      `OfferMatchFacet.matchOffers`.
    function _refundBorrowerCollateralResidualIfNeeded(
        LibVaipakam.Offer storage offer,
        LibVaipakam.Storage storage s
    ) private {
        if (s.matchOverride.active) return;
        if (offer.offerType != LibVaipakam.OfferType.Borrower) return;
        // PR #187 Codex P2 — also gate on ERC-20 LENDING leg. Borrower
        // NFT rental offers (lendingAsset = NFT) vault prepay-only at
        // create time, not collateral. Even if such an offer is created
        // with `collateralAssetType = ERC20` and
        // `collateralAmountMax > collateralAmount`, the borrower never
        // deposited the excess — the refund call would either underflow
        // the vault's protocolTrackedVaultBalance counter or
        // succeed at withdrawing assets the borrower didn't pre-fund
        // (corrupting another user's vault). Restrict to ERC-20
        // lending offers where the create-time collateral deposit
        // path actually fires.
        if (offer.assetType != LibVaipakam.AssetType.ERC20) return;
        if (offer.collateralAssetType != LibVaipakam.AssetType.ERC20) return;
        if (offer.collateralAmountMax <= offer.collateralAmount) return;
        uint256 collRefund = offer.collateralAmountMax - offer.collateralAmount;
        // #3744 — to the vault of the holder of the offer's position token,
        // as free balance; the acceptor triggered it, so a holder who cannot
        // be paid never blocks the accept (held for the token instead).
        LibOfferRefund.refund(offer.id, LibVaultOutflow.ERC20, offer.collateralAsset, 0, collRefund, false);
    }

    /// @dev #573 — release the borrower offer-collateral lock on a DIRECT
    ///      accept, before `initiateLoan` creates the loan-collateral lien
    ///      on the same `(borrower, collateralAsset, 0)` key (so the two
    ///      don't double-count the aggregate and block the residual
    ///      refund). The match path (`matchOverride.active`) is excluded —
    ///      OfferMatchFacet decrements the lock per fill and releases the
    ///      remainder at dust-close. Gated to the ERC20-borrow +
    ///      ERC20-collateral shape (the only one that pre-vaults a
    ///      fungible collateral lock at create). Extracted so its locals
    ///      stay out of `_acceptOffer`'s stack frame.
    function _releaseBorrowerOfferCollateralLockOnDirectAccept(
        uint256 offerId,
        LibVaipakam.Offer storage offer,
        LibVaipakam.Storage storage s
    ) private {
        if (
            s.matchOverride.active ||
            offer.offerType != LibVaipakam.OfferType.Borrower ||
            offer.assetType != LibVaipakam.AssetType.ERC20 ||
            offer.collateralAssetType != LibVaipakam.AssetType.ERC20
        ) return;
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.releaseOfferPrincipalLien.selector,
                offerId
            ),
            bytes4(0)
        );
    }

    /// @dev #902 — record the borrower position's holder as the renter of an
    ///      NFT rental for its term. The renter is the holder of the loan's
    ///      borrower token, never `loan.borrower`: under #3744 a borrower
    ///      offer's token may change hands before it fills, and the holder
    ///      takes the borrower position and its prepay while `loan.borrower`
    ///      stays the creator whose vault funded it. Every later renter
    ///      write reads the same holder. Runs right after `initiateLoan`, because the vault
    ///      keeps one row per rental keyed by the loan id and this is the
    ///      first point the id exists. `initiateLoan` is reached only from
    ///      this facet, so every origination passes here; the rented NFT is
    ///      already in the lender's vault (vaulted at offer creation, or
    ///      pulled by the accept above). An ERC-20 loan has no renter.
    function _recordRenter(uint256 loanId) private {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.assetType == LibVaipakam.AssetType.ERC20) return;
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaultFactoryFacet.vaultSetRentalUser.selector,
                loanId,
                LibPositionNFT.ownerOf(loan.borrowerTokenId),
                uint64(block.timestamp + loan.durationDays * 1 days)
            ),
            NFTRenterUpdateFailed.selector
        );
    }

    /// @dev NFT-rental prepay pull. Extracted from `_acceptOffer` to
    ///      keep that function's local count under viaIR's
    ///      stack-too-deep budget after the OfferFacet split.
    ///      Called only when the lender offer's `assetType` is
    ///      ERC721 / ERC1155 (NFT rental) — borrower prepays the
    ///      full term's rental fee + buffer in `prepayAsset` (a
    ///      stablecoin) into their own vault.
    function _pullRentalPrepay(
        LibVaipakam.Offer storage offer,
        address borrower,
        address borrowerVault,
        bool usePermit,
        ISignatureTransfer.PermitTransferFrom memory permit,
        bytes memory signature
    ) private {
        uint256 prepayAmount = offer.amount * offer.durationDays;
        // #1193 (Pass-2 D3) — pull the buffer the offer FUNDED (its create-time
        // snapshot), not live config, so the accept pull matches what
        // loan-init records as `loan.bufferAmount` even across a governance retune.
        uint256 buffer = (prepayAmount * LibVaipakam.effectiveRentalBufferBps(offer))
            / LibVaipakam.BASIS_POINTS;
        uint256 totalPrepay = prepayAmount + buffer;
        if (usePermit) {
            LibPermit2.pull(
                borrower,
                borrowerVault,
                offer.prepayAsset,
                totalPrepay,
                permit,
                signature
            );
            // Permit2 handled the funds movement directly; counter-only
            // sibling records the deposit so the protocolTracked-
            // VaultBalance counter stays in sync.
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaultFactoryFacet.recordVaultDepositERC20.selector,
                    borrower,
                    offer.prepayAsset,
                    totalPrepay
                ),
                VaultDepositFailed.selector
            );
        } else {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaultFactoryFacet.vaultDepositERC20.selector,
                    borrower,
                    offer.prepayAsset,
                    totalPrepay
                ),
                VaultDepositFailed.selector
            );
        }
    }

    function _acceptOffer(
        uint256 offerId,
        bool acceptorRiskAndTermsConsent,
        bool usePermit,
        ISignatureTransfer.PermitTransferFrom memory permit,
        bytes memory signature
    ) internal returns (uint256 loanId) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (offer.creator == address(0)) revert InvalidOffer();
        if (offer.accepted) revert OfferAlreadyAccepted();
        // #951 v2 (Codex #959) — honor the canonical `offerCancelled` marker.
        // `teardownStaleSaleListing` sets it (and clears `saleOfferToLoanId`) when
        // a listed loan goes terminal; without this the torn-down sale offer,
        // whose `accepted`/`amountFilled`/`consumedBySale` flags are all unset and
        // which hasn't expired, would bind as a NORMAL offer here and could
        // originate a loan. Covers every cancellation path, not just sale
        // teardown.
        if (s.offerCancelled[offerId]) revert OfferCancelled(uint96(offerId));
        // #3328 — a collection offer fills only through its own entry.
        if (s.collectionOffer[offerId].set.kind != LibVaipakam.CollateralSetKind.None) {
            revert CollectionParentNotFillable(offerId);
        }
        // #3844 — an offer posted to take over a loan's obligation is consumed
        // only by that loan's handover, never opened into a new loan.
        if (s.takeoverOfferLoan[offerId] != 0) revert TakeoverOfferNotFillable(offerId);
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
        // amountFilled > 0. The match path sets `matchOverride.active`, so
        // this never fires on a match-routed accept.)
        if (!s.matchOverride.active && offer.amountFilled > 0) {
            revert OfferPartiallyFilled(offerId, offer.amountFilled);
        }
        // T-086 Round-8 (#358) §19.7b — terminal-state gate. If the
        // offer was already consumed by a parallel sale (Scenario A),
        // refuse the accept — the collateral NFT is gone, no loan can
        // be created. Same parallel-mapping pattern as `offerCancelled`
        // (the Offer struct has no `status` field per LibVaipakam:1173).
        if (s.offerConsumedBySale[offerId]) {
            revert OfferConsumedBySale(uint96(offerId));
        }
        // #195 — GTT / offer-expiry. Lazy-enforcement gate: the storage
        // row may still be in place after `expiresAt` (no keeper sweep)
        // but every fill / match path must refuse to bind it to a loan.
        // Routes through `LibVaipakam.isOfferExpired` so the GTC short-
        // circuit lives in one place. Surfaces `(offerId, expiresAt)` so
        // the frontend can render "this offer expired N minutes ago".
        if (LibVaipakam.isOfferExpired(offer)) {
            revert OfferExpired(offerId, offer.expiresAt);
        }
        // #3443 — the offer's terms must have stood the minimum age, so an
        // offer cannot be created or re-priced and taken in the same block.
        LibTiming.requireOfferAged(offerId, offer);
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
        {
            uint256 saleLoanId = s.saleOfferToLoanId[offerId];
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
        // the create-time gate. Rentals aren't liened (D-1), so a VPFI
        // prepay pool would be drainable via `withdrawVPFIFromVault`.
        // Refuse to bind such an offer into a loan.
        if (
            offer.assetType != LibVaipakam.AssetType.ERC20 &&
            s.vpfiToken != address(0) &&
            offer.prepayAsset == s.vpfiToken
        ) {
            revert VpfiNotAllowedAsRentalPrepay();
        }

        // T-086 Round-8 (#358) §19.7b Scenario B — Codex round-3
        // user-directed redesign: KEEP THE PARALLEL-SALE LISTING LIVE
        // across acceptance.
        //
        // Pre-round-3, this site called `LibPrepayCleanup.clearOfferListing`
        // to tear the listing down on accept. That preserved safety
        // (no double-fill) but dropped the borrower's "borrow-OR-sell"
        // intent — they'd have to manually re-list to keep selling.
        //
        // The new design lets the listing persist:
        //   1. The pre-loan floor now hedges the FULL DURATION's
        //      interest (capped at 1 year) instead of just 1 day, so
        //      the ask price always covers the lender + treasury cut
        //      at the worst-case fill-time accrual.
        //   2. At sale-fill time, `recordOfferSaleProceeds` checks
        //      `offer.accepted`; if true, it splits the proceeds
        //      (lenderLeg + treasuryLeg + remainder to borrower) and
        //      settles the loan atomically (Active → Settled, unlock
        //      borrower NFT, Phase 5 LIF settle).
        //
        // No teardown call here; the listing carries through.

        // ── Range Orders Phase 1 — address-resolution override ────────
        // When matchOffers is in flight (matchOverride.active), msg.sender
        // is the matcher (= bot, third party). The actual COUNTERPARTY
        // to the offer being processed is matchOverride.counterparty (= the
        // borrower-offer's creator when the lender offer is being
        // processed via matchOffers). Sanctions/country/KYC checks +
        // role resolution must use the real party, not the bot. The
        // matcher (= LIF kickback recipient) is matchOverride.matcher.
        // On the legacy acceptOffer path, override.active = false; both
        // `acceptor` and `matcher` resolve to msg.sender (preserving
        // pre-Phase-1 behaviour byte-identically).
        // `acceptor` resolved here is consumed throughout the function;
        // the matcher (LIF kickback recipient) is read inline at the
        // two use sites (lender-asset LIF split + `loan.matcher`
        // recording) so we don't pay a stack slot for it. viaIR's
        // stack-too-deep budget is tight in this function.
        // #396 v0.5 — a signed-offer fill routes through `SignedOfferFacet`,
        // which cross-facet-calls `acceptOfferInternal` (so `msg.sender` is the
        // diamond here). It injects the REAL counterparty into
        // `s.signedOfferAcceptor` for exactly this resolution (set immediately
        // before the call, cleared immediately after). Same shape as the
        // `matchOverride` injection. Precedence: an explicit match override
        // wins, then a signed-offer injection, else the direct caller.
        address acceptor = s.matchOverride.active
            ? s.matchOverride.counterparty
            : (s.signedOfferAcceptor != address(0)
                ? s.signedOfferAcceptor
                : msg.sender);
        // #3205 part 2 — the vault outflow policy derives the new loan's
        // borrower from this record when it delivers the principal.
        LibAcceptContext.setAcceptor(offerId, acceptor);

        // Phase 4.3 — address-level sanctions screening on both sides
        // of the match. The acceptor's check is obvious; the creator's
        // catches the edge case where a user was clean when they
        // posted the offer but was sanctioned before anyone matched.
        // No-op on chains where governance has not configured the
        // oracle address.
        if (LibVaipakam.isSanctionedAddress(acceptor)) {
            revert ProfileFacet.SanctionedAddress(acceptor);
        }
        if (LibVaipakam.isSanctionedAddress(offer.creator)) {
            revert ProfileFacet.SanctionedAddress(offer.creator);
        }
        // #3744 — the creator side of the new loan is whoever holds the
        // offer's position token now: the borrower party of a borrower offer
        // (it takes the net principal, the fee discount and the screens) and
        // the holder of the creator-side position. A flagged holder makes the
        // offer unfillable.
        address creatorParty = LibOfferRefund.holder(offer);
        if (creatorParty != offer.creator && LibVaipakam.isSanctionedAddress(creatorParty)) {
            revert ProfileFacet.SanctionedAddress(creatorParty);
        }

        // T-092 Phase 2b (#506) — re-check the borrower's per-loan
        // refinance caps at accept time. Caps may have been
        // tightened (or disabled) by the borrower between create +
        // accept, or the borrower-NFT may have changed hands —
        // either invalidates the create-time approval. Both at-
        // create and at-accept callers route through the same
        // `LibAutoRefinanceCheck.validate` helper.
        if (offer.refinanceTargetLoanId != 0) {
            uint256 maxRateEffective = offer.interestRateBpsMax == 0
                ? offer.interestRateBps
                : offer.interestRateBpsMax;
            uint256 maxAmountEffective = offer.amountMax == 0
                ? offer.amount
                : offer.amountMax;
            LibAutoRefinanceCheck.validate(
                s,
                offer.refinanceTargetLoanId,
                offer.creator,
                maxRateEffective,
                offer.durationDays,
                offer.lendingAsset,
                offer.collateralAsset,
                offer.assetType,
                offer.collateralAssetType,
                offer.prepayAsset,
                offer.amount,
                maxAmountEffective
            );
        }

        // Per-asset pause: block accepts if either leg has been paused
        // since the offer was created. The offer creator can still cancel
        // and reclaim vaulted assets — cancelOffer is an exit path.
        LibFacet.requireAssetNotPaused(offer.lendingAsset);
        LibFacet.requireAssetNotPaused(offer.collateralAsset);

        // Check countries compatible
        string memory creatorCountry = ProfileFacet(address(this))
            .getUserCountry(offer.creator);
        string memory acceptorCountry = ProfileFacet(address(this))
            .getUserCountry(acceptor);
        if (
            keccak256(abi.encodePacked(creatorCountry)) !=
            keccak256(abi.encodePacked(acceptorCountry))
        ) {
            if (!LibVaipakam.canTradeBetween(creatorCountry, acceptorCountry)) {
                revert CountriesNotCompatible();
            }
        }

        // #1352 — the borrower's HoldOnly LIF discount applies only on a LIQUID
        // lending asset (illiquid loans pay the full LIF, matching the legacy
        // §6b posture; a reward-eligible origination requires a priceable asset
        // anyway per the redesign). Resolve liquidity here at the accept path's
        // canonical valuation point and gate the discount on it below.
        LibVaipakam.LiquidityStatus lendingAssetLiquidity = OracleFacet(
            address(this)
        ).checkLiquidity(offer.lendingAsset);
        // Liquidation-fallback terms consent is required from both sides on
        // every offer (liquid and illiquid). Creator consent is guaranteed
        // true by createOffer; we still check both defensively so a future
        // code path that bypasses createOffer enforcement can't land a loan
        // without mutual agreement on record.
        if (!(offer.creatorRiskAndTermsConsent && acceptorRiskAndTermsConsent)) {
            revert RiskAndTermsConsentRequired();
        }

        // #183 (Canonical Limit-Order Phase 2) — effective principal
        // for the loan being initiated. Precedence:
        //   1. matchOffers in flight → matcher-computed midpoint
        //      stamped in `s.matchOverride.amount`.
        //   2. ERC-20 direct-accept on a Lender offer → lender's
        //      headline max (`offer.amountMax` — what they're providing).
        //   3. ERC-20 direct-accept on a Borrower offer → borrower's
        //      headline floor (`offer.amount` — their min need).
        //   4. NFT rental (assetType ≠ ERC20) → `offer.amount` (daily
        //      rental fee, not a principal headline). PR #187 Codex
        //      P1 — NFT rentals are structurally single-value;
        //      reading `amountMax` here would corrupt the prepay
        //      math in `_pullRentalPrepay` (which computes
        //      `amount × durationDays`). The role-aware mapping
        //      applies only to ERC-20 lending offers.
        // Used by KYC (must gate on real value at risk), the LIF math,
        // the principal transfer, and the OfferAccepted event payload.
        bool _isErc20 = offer.assetType == LibVaipakam.AssetType.ERC20;
        // #951 v2 (Codex #959) — for a lender-sale vehicle the buyer's bind
        // already enforces `t.amount == live saleLoan.principal`
        // (`_bindTermsToOffer`), but the value actually FUNDED must match: source
        // it from the LIVE loan, not the stale offer snapshot. Without this the
        // bind passes on the signed live amount while the charge uses the old
        // offer amount whenever the principal drifted since listing (over/
        // underpay). The bind guarantees the two now agree.
        uint256 _saleLoanId = s.saleOfferToLoanId[offerId];
        uint256 effectivePrincipal = s.matchOverride.active
            ? s.matchOverride.amount
            : (_saleLoanId != 0
                ? s.loans[_saleLoanId].principal
                : (_isErc20
                    ? (offer.offerType == LibVaipakam.OfferType.Lender
                        ? offer.amountMax
                        : offer.amount)
                    : offer.amount));

        // Tiered KYC check based on transaction value (per README Section 16)
        uint256 valueNumeraire = _calculateTransactionValueNumeraire(offer, effectivePrincipal);
        if (
            // #3744 — the one origination rule (creator, the offer token's
            // holder, the acceptor), plus in a match the holder of the lender
            // offer's token, which owns the acceptor's side.
            !LibCompliance.offerPartiesMeetKYC(offer.creator, LibOfferRefund.holder(offer), acceptor, valueNumeraire) ||
            !ProfileFacet(address(this)).meetsKYCRequirement(LibOfferRefund.acceptorSideOwner(acceptor), valueNumeraire)
        ) {
            revert KYCRequired();
        }

        address lenderVault;
        address borrowerVault;
        address lender;
        address borrower;

        // Role resolution ONLY — vault creation is deliberately NOT here
        // (#1835, Codex #1891 F19). `LibUserVault.getOrCreate` deploys an
        // `ERC1967Proxy` for a first-time party, and it used to run in both
        // branches BEFORE the two refusals below. A revert rolls the deployment
        // back but cannot refund the gas already burned executing it, so a
        // first-time buyer met a stale legacy listing — the exact case this
        // guard exists to reject cheaply — only after paying for a proxy
        // deployment. Self-trade had the same shape.
        //
        // The vaults are not read until the settlement block far below, so
        // deferring them costs nothing and removes the duplicated pair. The
        // sanctions screen inside `getOrCreateUserVault` is not what protects
        // this path — `_acceptOffer` screens both parties explicitly further
        // up — so nothing is skipped by creating the vaults later.
        if (offer.offerType == LibVaipakam.OfferType.Lender) {
            lender = offer.creator;
            borrower = acceptor;
        } else {
            lender = acceptor;
            borrower = offer.creator;
        }

        // #194 — self-trade prevention. A user filling their own
        // counter-side offer (whether by direct-accept, or by a bot
        // matching their lender + borrower offers via matchOffers)
        // would: (a) collect the 1% LIF matcher kickback on their own
        // 0.1% fee — net cost is the 99% treasury share but it's free
        // yield on a low-gas chain, (b) pump their share of the daily
        // cross-chain reward denominator with a fake interaction,
        // (c) pollute the indexer's active-loan list with a position
        // they already owned. The check sits AFTER role resolution
        // (so `lender` / `borrower` are concrete) and BEFORE any
        // state mutation, with the address arg surfacing which side
        // collapsed for the revert decoder. Mirrors the
        // `MatchError.SelfTrade` early classifier in
        // `LibOfferMatch.previewMatch` so bots see the error before
        // submitting; the load-bearing revert is here (every match
        // routes through `_acceptOffer` via `acceptOfferInternal`).
        if (lender == borrower) revert SelfTradeForbidden(lender);
        // #3744 — the borrower PARTY of a borrower offer is the offer token's
        // holder (the creator's vault still holds the collateral). The fee,
        // its discount and the net principal key on it.
        address borrowerParty = offer.offerType == LibVaipakam.OfferType.Borrower ? creatorParty : borrower;
        if (lender == borrowerParty) revert SelfTradeForbidden(lender);

        // #1835 (Codex #1891 F3/F4/F5/F10/F11) — the sale VEHICLE must MIRROR
        // the position it sells. A listing created before #1779 taught
        // `_buildSaleParams` to copy these four behavioural terms holds the
        // struct defaults while its loan holds the real values, and that gap is
        // invisible to the accept-time checks at 17/18/19/23: those compare the
        // buyer's SIGNATURE against the VEHICLE, and on a stale listing the two
        // agree perfectly. The buyer signs honestly, every client reads the same
        // wrong vehicle, and the position they receive permits what they were
        // told it forbids. Vehicle-vs-LOAN is the one pairing no signature check
        // can stand in for.
        //
        // ORDERED LAST AMONG EVERY REFUSAL THAT MOVES NO VALUE — after the sale
        // branch's expiry / status / maturity / solvency gates, after sanctions,
        // asset-pause, country, risk-consent and KYC, and after the self-trade
        // check directly above; the next statement begins moving funds.
        //
        // The RULE, which is what to preserve: **staleness is the lowest-priority
        // refusal there is, so it speaks only when nothing else has.** This error
        // tells the seller to relist, and every gate above refuses that remedy —
        // `_boundListingExpiry` will not relist a matured loan, `createLoanSaleOffer`
        // re-runs the same solvency guard, `OfferCreateFacet` refuses a sanctioned
        // creator or a paused asset, and a terminal loan cannot be relisted at
        // all. Answering "relist" in any of those states is advice that cannot be
        // taken, and it hides the reason that could be acted on.
        //
        // State the rule rather than the position, because the POSITION is what
        // kept being wrong: this arrived as FIVE review findings (F3 status, F4
        // expiry, F5 maturity, F10 solvency, F11 sanctions/pause), each fixed by
        // moving the check behind the one gate that finding named while the next
        // stayed ahead of it. A new refusal belongs ABOVE this one unless it is
        // genuinely less actionable than "your listing is out of date".
        //
        // Reads `_saleLoanId`, already resolved above for the principal, so this
        // adds no local to an at-budget viaIR frame.
        if (_saleLoanId != 0) {
            LibVaipakam.Loan storage _staleChk = s.loans[_saleLoanId];
            if (
                offer.allowsPartialRepay != _staleChk.allowsPartialRepay ||
                offer.allowsPrepayListing != _staleChk.allowsPrepayListing ||
                offer.useFullTermInterest != _staleChk.useFullTermInterest ||
                offer.periodicInterestCadence != _staleChk.periodicInterestCadence
            ) revert SaleListingTermsStale();
        }

        // Vaults, now that the listing and the parties are both known to be
        // admissible (#1891 F19). Every refusal above this line costs the
        // caller no proxy deployment; the first read of either vault is in the
        // settlement block below.
        lenderVault = LibUserVault.getOrCreate(lender);
        borrowerVault = LibUserVault.getOrCreate(borrower);

        // `effectivePrincipal` was computed earlier (before KYC) so the
        // value is available for KYC, LIF math, principal transfer, and
        // the OfferAccepted event payload below. See #183.
        if (offer.assetType == LibVaipakam.AssetType.ERC20) {
            // Borrower-offer ERC-20 path: lender is the acceptor and has
            // NOT pre-funded principal at any earlier step (only Lender
            // offers do that, at `createOffer` time via
            // `_pullCreatorAssetsClassic`). Pull `offer.amount` from the
            // lender's wallet into the lender's vault now, through the
            // standard `vaultDepositERC20` chokepoint so the
            // `protocolTrackedVaultBalance` counter ticks. Without this,
            // the subsequent `vaultWithdrawERC20(lender, …)` calls
            // below underflow the counter (Solidity 0.8 `-=` panic).
            //
            // Skip the pull on the matching path
            // (`matchOverride.active`): there the lender funded their
            // SIDE via a Lender offer's `amountMax` pre-vault at
            // create time, and the matched principal is debited from
            // that pool (with `amountFilled` accounting in
            // `LibOfferMatch.executeMatch`). Pulling again from the
            // lender's wallet would be a double-deposit they never
            // approved.
            //
            // Why no public self-deposit chokepoint instead: a
            // standalone `vaultDepositERC20Self(token, amount)` would
            // let any address park funds in vault with the counter
            // ticking but with no protocol-flow context, opening a
            // VPFI-staking-tier-snapshot griefing surface. Keeping the
            // pull bound to `acceptOffer` ensures every counter
            // increment maps 1:1 to a specific protocol action.
            //
            // Lender-offer path is unchanged: the creator pre-funded
            // at create time and the counter is already correct here.
            if (
                offer.offerType == LibVaipakam.OfferType.Borrower
                && !s.matchOverride.active
            ) {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        VaultFactoryFacet.vaultDepositERC20.selector,
                        lender,
                        offer.lendingAsset,
                        // #951 v2 (Codex #959) — pull `effectivePrincipal`, not the
                        // stale `offer.amount`. For a normal Borrower offer these
                        // are identical; for a sale vehicle `effectivePrincipal` is
                        // the LIVE loan principal, so the pull matches the withdraw
                        // below (else the tracked-balance counter underflows).
                        effectivePrincipal
                    ),
                    VaultDepositFailed.selector
                );
            }

            // T-407-C (#566) — release the offer-principal lock before
            // the lender's principal leaves their vault below. A DIRECT
            // single-fill accept consumes the lender offer in full
            // (`effectivePrincipal == offer.amountMax`, the entire
            // pre-vaulted principal), so the whole lien is released
            // here. The matching path (`matchOverride.active`) is
            // EXCLUDED: there the per-fill lien decrement / dust-close
            // release is owned by `OfferMatchFacet.matchOffers`, and a
            // full release here would wrongly free a partially-filled
            // lender's still-locked remaining principal. Mirrors the
            // `!s.matchOverride.active` gate on the borrower-path deposit
            // just above. Must precede the treasury / matcher /
            // net-to-borrower withdraws or the vault-withdraw chokepoint
            // would treat the principal as still encumbered and block
            // the lender's own disbursement.
            if (
                offer.offerType == LibVaipakam.OfferType.Lender &&
                !s.matchOverride.active
            ) {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.releaseOfferPrincipalLien.selector,
                        offerId
                    ),
                    bytes4(0)
                );
            }

            // Default path: deduct the 0.1% Loan Initiation Fee from the
            // lender's vault BEFORE the net is delivered to the borrower
            // (README §6 lines 280, 332). Borrower still owes the full
            // `offer.amount` back — the fee is paid out of the lender's
            // funded principal, not added on top of the debt.
            //
            // HoldOnly hybrid LIF (#1352, redesign §F3): a consenting,
            // tier-holding borrower gets their hold-tier discount applied
            // DIRECTLY to the lending-asset LIF at accept — `lifAsset =
            // base × (BPS − d_borrower) / BPS`, `d_borrower` resolved at
            // origination (pinned, so no settle-time top-up gaming). No VPFI
            // is moved for the LIF itself (the peg-custody VPFI path was
            // removed in #1980). The per-party VPFI Full tariff is a
            // separate card (#1347 PR-5).
            // #951 (Codex #959 round-4) — a lender-sale-vehicle accept is a
            // SECONDARY-MARKET position transfer, not a fresh origination: the
            // underlying loan already paid its 0.1% LIF when it was first
            // initiated. Charging LIF again here would haircut the seller's sale
            // proceeds (or over-charge the buyer) for a fee the position already
            // bore. Skip the whole LIF machinery — no VPFI custody, no fee split
            // — and deliver the full sale principal to the seller. The buyer's
            // real economics settle in `completeLoanSale`. See
            // LenderSaleVehicleRedesign.md.
            bool isSaleVehicleAccept = s.saleOfferToLoanId[offerId] != 0;

            if (isSaleVehicleAccept) {
                // Secondary-market position transfer — no LIF is charged (the
                // underlying loan already paid its own at origination; #951).
                //
                // #1659 — the sale principal is ESCROWED in Diamond custody here
                // rather than paid straight to the seller, so completion can NET
                // the seller's forfeited accrued interest and any rate shortfall
                // out of the incoming proceeds. The canonical spec requires that
                // ordering ("Smart Contract Actions"): *"the sale flow should
                // prefer net settlement so protocol-defined forfeitures or
                // shortfalls can be deducted directly from the incoming proceeds
                // instead of requiring Liam to source separate wallet liquidity in
                // the same asset"*.
                //
                // Paying the seller in full here forced completion to claw the
                // forfeit back with a `transferFrom` against the seller's WALLET,
                // which cannot work on this route: the BUYER is the caller, so the
                // seller cannot approve inside someone else's transaction, and a
                // real seller holds no standing allowance. The DIRECT sale
                // (`sellLoanViaBuyOffer`) has always escrowed-then-fanned-out for
                // exactly this reason — this makes the two routes agree instead of
                // diverging on who funds the forfeit.
                //
                // The escrow and the split are inseparable: the auto-complete
                // block below fires on the SAME `saleOfferToLoanId[offerId] != 0`
                // predicate as this branch and reverts the whole transaction if
                // completion fails, so escrowed proceeds cannot be left stranded.
                // The seller still receives the full sale price net of what they
                // already owed.
                // #2440 — a voluntary accept: refused unless the whole price
                // reached the Diamond, so the escrow never names more than it
                // holds.
                LibVaultOutflow.toDiamondExact(lender, offer.lendingAsset, effectivePrincipal, offerId, OutflowReason.SALE);
                // Inlined rather than held in a local: this viaIR frame is already
                // at its stack budget (see {OfferAcceptFeeFacet}).
                s.saleProceedsEscrow[
                    s.saleOfferToLoanId[offerId]
                ] = effectivePrincipal;
            } else {
                // HoldOnly hybrid borrower LIF (#1352, redesign §F3): charge the
                // consent-gated, hold-tier-discounted lending-asset LIF and
                // deliver the net principal to the borrower. No VPFI is moved
                // for the LIF itself (the peg-custody path was removed in
                // #1980). The per-party VPFI Full tariff is a separate card
                // (#1347 PR-5). Incidence
                // unchanged: the fee is a borrower cash haircut sourced from the
                // lender's funded principal; borrower debt stays the full
                // `effectivePrincipal`. The whole charge + net delivery runs
                // through a cross-facet call to
                // {OfferAcceptFeeFacet.chargeBorrowerLifAndDeliver} (an
                // `address(this).call` boundary) so NONE of its locals (the
                // fee, matcherCut/treasuryCut, discount staticcall, net) land in
                // this already-at-budget viaIR frame.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        OfferAcceptFeeFacet
                            .chargeBorrowerLifAndDeliver
                            .selector,
                        offerId,
                        offer.lendingAsset,
                        lender,
                        borrowerParty,
                        effectivePrincipal,
                        lendingAssetLiquidity ==
                            LibVaipakam.LiquidityStatus.Liquid,
                        msg.sender
                    ),
                    VaultWithdrawFailed.selector
                );
            }
        } else {
            if (offer.offerType == LibVaipakam.OfferType.Lender) {
                // NFT renting: borrower prepays (rate × days + buffer).
                // Extracted to a helper to keep `_acceptOffer`'s local
                // count under viaIR's stack-too-deep budget after the
                // OfferFacet split.
                _pullRentalPrepay(
                    offer,
                    borrower,
                    borrowerVault,
                    usePermit,
                    permit,
                    signature
                );
            } else {
                // Borrower-type NFT offer accepted by lender: vault the lender's NFT.
                // The lender (msg.sender/acceptor) must custody the NFT in their vault
                // for the rental duration, matching the Lender-offer model.
                if (offer.assetType != LibVaipakam.AssetType.ERC20) {
                    LibFacet.depositNftToVault(
                        offer.assetType, offer.lendingAsset, lender, offer.tokenId, offer.quantity
                    );
                }
            }
            // The borrower is recorded as the renter once the loan exists
            // ({_recordRenter}, below `initiateLoan`): the vault keeps one row
            // per rental keyed by the loan id (#902), which does not exist yet
            // here.
        }

        // Lock collateral from borrower (already in vault for Borrower offers)
        if (offer.offerType == LibVaipakam.OfferType.Lender) {
            if (offer.assetType == LibVaipakam.AssetType.ERC20) {
                // ERC-20 lending: lock collateral based on collateral asset type
                if (offer.collateralAssetType == LibVaipakam.AssetType.ERC20) {
                    if (usePermit) {
                        LibPermit2.pull(
                            borrower,
                            borrowerVault,
                            offer.collateralAsset,
                            offer.collateralAmount,
                            permit,
                            signature
                        );
                        // Permit2 already moved funds; counter-only
                        // record so the protocolTrackedVaultBalance
                        // tally stays in sync.
                        LibFacet.crossFacetCall(
                            abi.encodeWithSelector(
                                VaultFactoryFacet.recordVaultDepositERC20.selector,
                                borrower,
                                offer.collateralAsset,
                                offer.collateralAmount
                            ),
                            VaultDepositFailed.selector
                        );
                    } else {
                        LibFacet.crossFacetCall(
                            abi.encodeWithSelector(
                                VaultFactoryFacet.vaultDepositERC20.selector,
                                borrower,
                                offer.collateralAsset,
                                offer.collateralAmount
                            ),
                            VaultDepositFailed.selector
                        );
                    }
                } else {
                    LibFacet.depositNftToVault(
                        offer.collateralAssetType,
                        offer.collateralAsset,
                        borrower,
                        offer.collateralTokenId,
                        offer.collateralQuantity
                    );
                }
            }
            // ERC721/ERC1155 lender offers: borrower prepay already transferred above
        }

        // #573 — borrower offer-collateral hand-off (extracted to a helper
        // to keep this function's local count under viaIR's stack-too-deep
        // budget, same as `_refundBorrowerCollateralResidualIfNeeded`).
        // On a DIRECT accept it releases the offer-collateral lock in full
        // BEFORE `initiateLoan` creates the loan-collateral lien on the
        // SAME (borrower, collateralAsset, 0) key — otherwise the two
        // double-count the aggregate and the residual-collateral refund
        // below is blocked. The loan lien re-encumbers the backing
        // portion; the unused tail is refunded.
        _releaseBorrowerOfferCollateralLockOnDirectAccept(offerId, offer, s);

        // Initiate loan. Pass the override-aware `acceptor` (resolved
        // at the top of this function) — under matchOffers msg.sender
        // is the bot/relayer, not the actual counterparty. Without
        // this, `LoanFacet._copyPartyFields` would record the bot as
        // `loan.lender` (when the offer being processed is borrower-
        // type), which is exactly the bug PR3-B's address-resolution
        // refactor was meant to close. Legacy acceptOffer path:
        // `acceptor == msg.sender`, byte-identical to pre-refactor.
        bytes memory result = LibFacet.crossFacetCallReturn(
            abi.encodeWithSelector(
                LoanFacet.initiateLoan.selector,
                offerId,
                acceptor,
                acceptorRiskAndTermsConsent
            ),
            LoanInitiationFailed.selector
        );
        loanId = abi.decode(result, (uint256));
        _recordRenter(loanId);

        // Range Orders Phase 1 — record the matcher on the loan. On the legacy
        // `acceptOffer` path, `matcher` resolves to `msg.sender` (the
        // acceptor — same person who triggered the match). Under
        // `matchOffers`, `matcher` resolves via the matchOverride slot
        // to the bot/relayer that submitted the match (NOT the
        // borrower-offer's creator, which would otherwise be
        // `msg.sender` of the inner _acceptOffer call frame). The matcher
        // share itself was paid synchronously above, in the lending asset;
        // the address is recorded on every loan for attribution
        // (`getLoanDetails` reports it).
        s.loans[loanId].matcher = s.matchOverride.active
            ? s.matchOverride.matcher
            : (s.signedOfferAcceptor != address(0)
                ? s.signedOfferAcceptor
                : msg.sender);

        // #1347 (M2 PR-5a/5b) — per-party Full VPFI fee-entitlement tariff at
        // origination. ERC-20 originations ONLY: a rental pays no LIF, and a
        // sale-vehicle accept is a secondary-market transfer whose underlying
        // loan already paid its LIF (no fresh tariff — mirrors the LIF skip at
        // the charge site above). The whole resolution + `C*` pulls run in
        // `FeeEntitlementFacet`'s FRESH frame (an `address(this).call` boundary),
        // so none of its locals land in this at-viaIR-budget path — same trust
        // model as `chargeBorrowerLifAndDeliver`. The facet self-reads every Full
        // authorization from the offer (creator) + the transient accept binding
        // (acceptor).
        //
        // Invoke the fee-entitlement facet, which stamps the loan-side reward
        // cap and charges any Full tariff — for every ERC-20 origination that
        // is not a sale-vehicle accept, on every chain (#3360; see
        // {_fullTariffShouldRun}). The predicate is in a helper so its storage
        // reads stay OFF this at-viaIR-budget frame.
        if (_fullTariffShouldRun(offerId)) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    FeeEntitlementFacet.chargeFullTariff.selector,
                    offerId,
                    loanId,
                    borrower,
                    lender,
                    effectivePrincipal
                ),
                FeeEntitlementChargeFailed.selector
            );
        }

        // Update offer.
        //
        // Issue #102 — defer the `offer.accepted = true` flip when this
        // is a matchOffers-driven accept against a BORROWER offer and
        // `partialFillEnabled` is on. In that mode, `OfferMatchFacet.matchOffers`
        // computes the borrower's remaining capacity post-match and flips
        // `accepted = true` only on dust-close — symmetric with how the
        // lender side already behaves on `matchOffers`. The legacy
        // single-match `acceptOffer` path (matchOverride NOT active) still
        // flips unconditionally; same for lender offers under any flag
        // state; same for borrower offers when partial-fill is off
        // (Phase 1 single-fill rule preserved as a fallback).
        bool deferAcceptFlip =
            s.matchOverride.active
            && offer.offerType == LibVaipakam.OfferType.Borrower
            && s.protocolCfg.partialFillEnabled;
        if (!deferAcceptFlip) {
            // #183 (PR #184 Codex round-1 P1.2) — direct-accept
            // residual-collateral refund for borrower offers. Extracted
            // to `_refundBorrowerCollateralResidualIfNeeded` to keep
            // `_acceptOffer`'s local count under viaIR's stack-too-deep
            // budget — adding the inline block here pushed compilation
            // over by 3 slots.
            _refundBorrowerCollateralResidualIfNeeded(offer, s);
            offer.accepted = true;
            // Codex round-1 P1 — `LibMetricsHooks.onOfferAccepted`
            // mutates `activeOfferIdsList` + `assetPairActiveOfferIds`
            // to REMOVE the offer from the active-discovery indexes.
            // Under partial-fill the borrower offer is STILL active
            // until dust-close, so the hook fire must be deferred to
            // `OfferMatchFacet.matchOffers`' dust-close branch (where
            // it lands alongside the actual `accepted = true` flip).
            // The metrics hook stays tightly coupled to the accept-flip
            // so the two state changes can't drift.
            LibMetricsHooks.onOfferAccepted(offerId);

            // T-092-H (#549) — atomic accept-and-refinance, DIRECT
            // path. When the accepted offer is a refinance-tagged
            // Borrower offer (`refinanceTargetLoanId != 0`,
            // persisted by `OfferCreateFacet._writeOfferFields`),
            // chain into `RefinanceFacet.refinanceLoanFromAccept`
            // in the SAME tx via the dedicated diamond-internal
            // entry. The chain inherits the outer `acceptOffer`'s
            // `nonReentrant` lock; the inner entry has no
            // `nonReentrant` of its own (Codex round-1 P1 on the
            // closed PR #542 was that nested guards revert).
            //
            // Error bubble: empty fallback selector lets the inner
            // revert payload pass through verbatim — the dapp's
            // `autoLifecycleErrors.ts` decoder already handles the
            // typed errors (`RefinanceCapsRequired`,
            // `SanctionedAddress`, etc.). Wrapping with a synthetic
            // `AtomicRefinanceFailed` was abandoned (Codex round-1
            // P3 — `LibRevert.bubbleOnFailureTyped` only synthesizes
            // on empty revert).
            //
            // Matched-path companion lives in OfferMatchFacet's
            // dust-close branch (see design doc §3.3.2) — runs
            // there because `partialFillEnabled == true` defers the
            // `accepted = true` flip out of this if-block.
            //
            // #2349 — the ROUTE is stated, not inferred: with
            // partial-fill OFF a `matchOffers` fill also reaches this
            // block (the flip is not deferred), so an accept running
            // under `matchOverride` is a matcher fill and chains into
            // `refinanceLoanFromMatch` (kill-switch gated); a plain
            // lender accept chains into `refinanceLoanFromAccept`
            // (never gated by it).
            // #3042 — the same predicate the net-principal delivery parked
            // on, so a parked net principal is always consumed here.
            if (LibRefinanceNetting.isRefinanceAccept(offer)) {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        s.matchOverride.active
                            ? RefinanceFacet.refinanceLoanFromMatch.selector
                            : RefinanceFacet.refinanceLoanFromAccept.selector,
                        offer.refinanceTargetLoanId,
                        offerId
                    ),
                    bytes4(0)
                );
            }
        }

        // Auto-complete linked flows atomically so there is no gap where the
        // live loan could be repaid/defaulted between acceptance and completion.
        {
            LibVaipakam.Storage storage sCheck = LibVaipakam.storageSlot();
            // Lender-sale vehicle (created by createLoanSaleOffer)
            uint256 saleLoanId = sCheck.saleOfferToLoanId[offerId];
            if (saleLoanId != 0) {
                // Use `completeLoanSaleInternal` not `completeLoanSale`: this
                // facet's `acceptOffer` already holds the diamond's `nonReentrant`
                // lock, so a cross-facet call into `completeLoanSale` (also
                // `nonReentrant`) would revert `ReentrancyGuardReentrantCall` and
                // break the atomic accept-then-complete (#951 Codex #959). Same
                // shape as the offset path below. Internal entry is gated on
                // `msg.sender == address(this)`.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EarlyWithdrawalSettleFacet.completeLoanSaleInternal.selector,
                        saleLoanId
                    ),
                    OfferAcceptFailed.selector
                );
            }
            // Borrower offset offer (created by offsetWithNewOffer).
            // Use `completeOffsetInternal` not `completeOffset`: this
            // facet's `acceptOffer` already holds the diamond's
            // `nonReentrant` lock, so a cross-facet call into
            // `completeOffset` (also `nonReentrant`) would revert
            // ReentrancyGuardReentrantCall and break Option-3
            // settlement entirely. Internal entry is gated on
            // `msg.sender == address(this)`.
            uint256 offsetLoanId = sCheck.offsetOfferToLoanId[offerId];
            if (offsetLoanId != 0) {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        PrecloseOffsetFacet.completeOffsetInternal.selector,
                        offsetLoanId
                    ),
                    OfferAcceptFailed.selector
                );
            }
        }

        // Phase 1 acceptOffer is single-fill: the storage `amountFilled`
        // counter is reserved for the partial-fill range-orders code path
        // (gated behind `partialFillEnabled`); it stays 0 in legacy single
        // accepts. The event reports the EFFECTIVE post-accept fill amount,
        // which equals the loan principal once accepted (post-#183 the
        // loan principal IS the role-aware effective principal computed
        // at the top of this function — `amountMax` for lender direct-
        // accept, `amount` for borrower direct-accept, `matchOverride.amount`
        // for the matched path).
        uint256 effFilled = offer.accepted ? effectivePrincipal : offer.amountFilled;
        emit OfferAccepted(
            offerId,
            // #396 v0.5 — inject the real filler ONLY on the signed-offer path
            // (where `msg.sender` is the diamond via cross-facet
            // `acceptOfferInternal`). The matchOffers path keeps emitting
            // `msg.sender` (the matcher/bot) and legacy direct keeps emitting
            // the caller — both unchanged, so indexer semantics don't shift.
            s.signedOfferAcceptor != address(0)
                ? s.signedOfferAcceptor
                : msg.sender,
            // #1503 item 26 (Codex #1825 r1) — on a lender-sale accept this
            // names the REAL loan whose position changed hands, not the
            // transitional vehicle the accept forged. The vehicle's id is
            // deliberately absent from every loan list and status feed, so
            // publishing it here would hand consumers a reference that
            // resolves to a record they are told does not exist — and the
            // indexer stores this field as an activity row's `loan_id`. The
            // sale IS a real event on a real loan; that is what it reports.
            // The vehicle id is still what the function RETURNS, since the
            // completion hop needs it.
            s.internalVehicleRealLoanId[loanId] != 0
                ? s.internalVehicleRealLoanId[loanId]
                : loanId,
            effectivePrincipal,
            effFilled,
            offer.accepted
        );
        // #662 — clear the acked-illiquid injection set in _verifyAndBindAccept.
        // It was already read + enforced at LoanFacet's bypass during
        // initiateLoan above. Clearing the `active` flag is the load-bearing
        // reset: the gate reads `acceptAckActive` FIRST and never touches the
        // address slots when it's false, so a stale address at rest is inert.
        // Clearing the two address slots too would be tidier (Codex #724 r2 P3)
        // but costs ~85 B (high struct-offset SSTOREs) the facet doesn't have
        // under EIP-170 — the flag-only reset is correct and sufficient. A
        // revert anywhere above auto-rolls-back the set; the match path never
        // set it.
        s.acceptAckActive = false;
    }


    // Internal helpers

    // The borrower LIF charge and net delivery live in
    // {OfferAcceptFeeFacet}. They were ALREADY behind an `address(this)`
    // boundary — `_acceptOffer` invokes the charge through
    // `LibFacet.crossFacetCall` so it runs in a fresh stack frame — so the
    // split moved an implementation across a boundary that already
    // existed. The 4-byte selector is unchanged, being derived from the
    // signature and not from the host contract, so the Diamond routes the
    // same selector to a different address and every caller is untouched.

    /// @dev Whether the post-mint fee-entitlement cross-facet call should run
    ///      for `offerId`. That call is the ONE writer of the loan's
    ///      fee-entitlement record, which carries both the Full tariff outcome
    ///      AND the loan-side reward cap (`cStarOpen`, `openDays`,
    ///      `loanSideRewardCapOpen`). Only ERC-20 originations bear either (a
    ///      rental pays no LIF and its unpriced principal earns no reward; a
    ///      sale-vehicle accept already paid its LIF and stamped its cap at
    ///      origination).
    ///
    ///      #3360 — it runs for EVERY such origination, on every chain,
    ///      whatever the tariff switch says and whether or not anyone opted
    ///      into Full. A non-Full party resolves to HoldOnly / None and is
    ///      charged nothing, but the loan is stamped, so the loan-side reward
    ///      cap binds on armed days. An unstamped loan is UNCAPPED on armed
    ///      days (`_loanSideCapCompute`), bounded only by the per-address daily
    ///      share cap that a second wallet walks around: self-loan reward
    ///      farming. Part A (PR #3514) did this off a reward mirror; part B
    ///      extends it to mirrors (owner decision 2026-11-11). A mirror claim
    ///      draws from its day's transport batch only what it pays, so the
    ///      VPFI the cap trims stays in the batch and goes back to the Base
    ///      that sent it once the day is proven closed
    ///      (`RepatriationFacet.returnClosedDayRemainder`). A Full opt-in on a
    ///      mirror still fails closed or downgrades per the party's signed
    ///      terms, because the call now always runs (the kill-switch-first
    ///      rule, rev-15 §4; #1369's matched-lender authorization is read
    ///      inside `chargeFullTariff`). Kept in its own frame so its reads
    ///      stay off the at-viaIR-budget `_acceptOffer` path.
    function _fullTariffShouldRun(uint256 offerId)
        private
        view
        returns (bool)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (s.offers[offerId].assetType != LibVaipakam.AssetType.ERC20) return false;
        return s.saleOfferToLoanId[offerId] == 0;
    }

    /// @dev 1e18-scaled numeraire value of `amount` units of `asset`, or 0 when
    ///      the asset is illiquid (unpriced). Shared by both legs of
    ///      {_calculateTransactionValueNumeraire}. #2419 — the value comes from
    ///      the one shared rule ({NumeraireValueFacet.getLiquidNumeraireValue},
    ///      rounded down), reached by self-call so the full-precision
    ///      arithmetic is not inlined into this near-limit facet. An illiquid
    ///      NFT-rental leg is worth 0 here, matching the prior explicit `+= 0`.
    function _liquidNumeraireValue(address asset, uint256 amount)
        private
        view
        returns (uint256)
    {
        return NumeraireValueFacet(address(this)).getLiquidNumeraireValue(asset, amount);
    }

    // Internal: Calculate transaction value in the active numeraire for KYC (liquid parts only)
    /// @dev Value = (lent amount if liquid * price) + (collateral amount if liquid * price). For NFTs, rental value = amount * durationDays if liquid (but NFTs illiquid, ≡ 0).
    ///      Scaled to 1e18 for threshold comparison. Prices come from
    ///      `OracleFacet.getAssetPrice` which returns numeraire-quoted truth
    ///      (USD by post-deploy default; whatever governance has rotated to
    ///      otherwise) — see Numeraire generalization (b1) release notes.
    ///
    /// @dev #183 (Canonical Limit-Order Phase 2) — `lendingAmount` is
    ///      the actual loan principal (role-aware for direct-accept,
    ///      matcher-midpoint under matchOffers), NOT the raw
    ///      `offer.amount` (which under Phase 2 is the lender's
    ///      `minPartialFillAmount` for lender offers, NOT the lent
    ///      amount). KYC must gate on real value at risk.
    function _calculateTransactionValueNumeraire(
        LibVaipakam.Offer storage offer,
        uint256 lendingAmount
    ) internal view returns (uint256 valueNumeraire) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        // Lent asset value if liquid (illiquid / NFT-rental leg ≡ 0).
        valueNumeraire = _liquidNumeraireValue(offer.lendingAsset, lendingAmount);

        // Collateral value if liquid. For lender-sale vehicle offers
        // (collateralAmount == 0) use the live loan's actual collateral amount so
        // KYC is not undercounted.
        uint256 effectiveCollateral = offer.collateralAmount;
        uint256 linkedLoanId = s.saleOfferToLoanId[offer.id];
        if (linkedLoanId != 0 && effectiveCollateral == 0) {
            effectiveCollateral = s.loans[linkedLoanId].collateralAmount;
        }
        valueNumeraire += _liquidNumeraireValue(offer.collateralAsset, effectiveCollateral);
    }

    /// @notice #627 — public view exposing the canonical KYC transaction value
    ///         (`_calculateTransactionValueNumeraire`) so an off-loan caller can
    ///         apply the SAME numeraire valuation the accept path uses.
    /// @dev    Lets the ERC-4626 aggregator adapter screen its real principal's
    ///         KYC at the EXACT value the Diamond would otherwise apply to the
    ///         adapter (the resolved acceptor) — closing the clean-adapter KYC
    ///         bypass without re-deriving (and risking drift from) the oracle
    ///         valuation. Pure read; no state change.
    /// @param  offerId The counterparty (borrower) offer being filled.
    /// @param  lendingAmount The loan principal for this fill (numeraire value
    ///         folds in the offer's liquid collateral, mirroring the accept path).
    /// @return valueNumeraire The transaction value, scaled to 1e18.
    function calculateTransactionValueNumeraire(
        uint256 offerId,
        uint256 lendingAmount
    ) external view returns (uint256 valueNumeraire) {
        return
            _calculateTransactionValueNumeraire(
                LibVaipakam.storageSlot().offers[offerId],
                lendingAmount
            );
    }

    // ═════════════════════════════════════════════════════════════════
    // previewAccept — direct-accept dry-run for the frontend (#196)
    // ═════════════════════════════════════════════════════════════════

    /// @notice Typed revert classifier for `previewAccept`. Mirrors the
    ///         precondition chain in `_acceptOffer` so the frontend can
    ///         distinguish recoverable failures (KYC tier-up unlocks the
    ///         offer; pause lift unblocks; counterparty country shift,
    ///         etc.) from terminal ones (offer already filled, sanctioned
    ///         counterparty, offer expired).
    /// @dev    `OfferExpired` was reserved as a comment-only slot pre-#195
    ///         and is filled by #195 (GTT support). Append-only ordering —
    ///         existing classifiers keep their integer codes so off-chain
    ///         consumers don't shift.
    enum AcceptError {
        None,
        OfferAlreadyAccepted,
        SanctionedAcceptor,
        SanctionedCreator,
        AssetPaused,
        CountriesNotCompatible,
        RiskAndTermsConsentRequired,
        KYCRequired,
        // #195 — `block.timestamp >= offer.expiresAt && offer.expiresAt
        // != 0`. Terminal — the offer cannot be revived. The companion
        // typed revert is `OfferExpired(offerId, expiresAt)` on the
        // accept path; this classifier lets `previewAccept` surface the
        // same condition without reverting so the UI can disable the
        // "Accept" button + render an "expired" badge.
        OfferExpired,
        // T-407-C (#566) Codex P2 — direct accept of a partially-filled
        // offer (`amountFilled > 0`, not yet dust-closed) reverts
        // `OfferPartiallyFilled`; only `matchOffers` may advance it.
        // APPENDED (never inserted) so every existing classifier's uint8
        // value stays stable for off-chain decoders.
        OfferPartiallyFilled,
        // #951 v2 (Codex #959 bind-to-live) — sale-vehicle blockers surfaced by
        // `OfferPreviewFacet.previewAccept` so the UI can disable "Accept"
        // without a revert. `SaleLoanNotActive`: the linked loan repaid /
        // defaulted (or was torn down) since listing, so the position no longer
        // exists. `SaleSelfBuy`: the buyer is the linked loan's CURRENT borrower
        // (resolved via `ownerOf(borrowerTokenId)`), who may not buy their own
        // debt's lender side. Both mirror `LoanFacet.initiateLoan`'s sale-vehicle
        // reverts. APPENDED — existing values stay stable.
        SaleLoanNotActive,
        SaleSelfBuy,
        // #951 v2 (Codex #959) — the offer is cancelled (`offerCancelled` set,
        // e.g. by a stale-sale-listing teardown). Surfaced so the UI disables
        // "Accept" without a revert. APPENDED — prior values stay stable.
        OfferIsCancelled,
        // #1503 PR-A (Codex #1505 r2) — a sale vehicle's linked loan is at or
        // past its LIVE maturity, so the acceptance would revert
        // `SaleLoanPastMaturity`. Reachable in preview primarily for a
        // pre-upgrade GTC vehicle (`expiresAt == 0` sails past the
        // `OfferExpired` classifier); post-upgrade vehicles normally classify
        // as `OfferExpired` first (expiry clamped at maturity). APPENDED —
        // prior values stay stable.
        SaleLoanPastMaturity,
        // #1503 PR-E (design item 11) — the sale vehicle's linked loan is
        // below the solvency floor its own admission required, so acceptance
        // would revert `SalePositionBelowSolvencyFloor`. This code means a
        // MEASURED shortfall and nothing else: it is set only for classifier
        // code 1, where a health factor was actually read and compared.
        // Surfaced so the UI can show the live HF against the floor instead of
        // letting the buyer discover it by burning gas.
        //
        // It deliberately does NOT cover a position the oracle could not price
        // — that used to degrade here and made the surface assert a shortfall
        // it had never measured, with 0/0 as the figures (Codex #1635 r5). Any
        // surface built from this vocabulary must show a health figure ONLY for
        // this code. APPENDED — prior values stay stable.
        SalePositionBelowSolvencyFloor,
        // #1503 PR-E (Codex #1635 r4/r5/r8) — the sale is refused for an
        // admission reason OTHER than a measured health shortfall. The neutral
        // code, carrying every non-floor refusal:
        //   * inherited risk terms weaker than current parameters (codes 2-4);
        //   * a live LTV above the cap a fresh admission would allow (code 5);
        //   * a leg that is not priceable right now (code 6) — refused
        //     unconditionally, since the risk-access consent ladder grades
        //     assets by identity, not by live priceability (r8);
        //   * the classifier being unreachable or reverting at all
        //     (`LibSaleSolvency.SALE_ADMISSION_UNAVAILABLE`) — refused, reason
        //     not measurable (r5).
        // Distinct from the floor code so a surface never tells a buyer their
        // health factor is short when it is not, and never quotes a figure for
        // a position that has none. APPENDED — prior values stay stable.
        SaleAdmissionBlocked,
        // #1835 (Codex #1891 F1) — the sale vehicle's behavioural terms
        // disagree with the live loan it sells, so acceptance reverts
        // `SaleListingTermsStale`. Classified rather than left to the revert
        // because this surface exists to keep the preview and the accept
        // agreeing on FIRST FAILURE: without it a pre-#1779 listing previews as
        // fillable, the buyer signs, and the transaction reverts — the
        // preview/accept divergence #1503 exists to remove.
        //
        // A surface built on this code must say the LISTING is out of date and
        // the seller should relist. It must never tell the buyer their terms
        // are wrong: they signed the listing faithfully, and re-signing
        // reproduces the same wrong vehicle. APPENDED — prior values stay
        // stable.
        SaleListingTermsStale,
        // #1835 (Codex #1891 F15) — the PROTOCOL-WIDE pause is active, so every
        // accept entry point reverts `EnforcedPause` in its `whenNotPaused`
        // modifier before `_acceptOffer` runs at all.
        //
        // Distinct from `AssetPaused`, which is per-asset and checked INSIDE
        // the chain. This one outranks every other classifier — the modifier
        // sits in front of the whole function — so `previewAccept` tests it
        // FIRST, not merely ahead of whichever check a finding happened to
        // name. Nothing below it can be the true first failure while it holds.
        //
        // A surface built on this code must say the protocol is paused and no
        // action is available right now — never a listing-, offer- or
        // buyer-specific reason, all of which are unactionable while paused
        // (relisting is `whenNotPaused` too). APPENDED — prior values stay
        // stable.
        ProtocolPaused,
        // #1835 (Codex #1891 F20 → F22) once classified a party holding a
        // vault below the mandatory vault version.
        //
        // #3204 — retired with the mandatory vault-version floor (every vault
        // resolves its code through the VaultBeacon). Never produced; kept so
        // the later codes keep their values.
        RetiredVaultUpgradeRequired,
        // #1835 (Codex #1891 F25) — the acceptor IS the offer's creator, so
        // `_acceptOffer` resolves `lender == borrower` and reverts
        // `SelfTradeForbidden`. This surface had NO generic self-trade
        // classifier at all: `SaleSelfBuy` covers the DIFFERENT case of the
        // linked loan's current borrower buying the vehicle. So the exiting
        // seller previewing their own stale listing was told to relist, when a
        // relisted offer still cannot be self-filled.
        //
        // Ordered where `_acceptOffer` orders it — after KYC, before the vault
        // floor and the stale comparison. APPENDED; prior values stay stable.
        SelfTrade,
        // #2407 — a refinance-tagged offer that cannot be taken now: it is not
        // its target loan's recorded refinance request, or an offset is open
        // on that loan. The acceptance would create the replacement and then
        // revert in the refinance hook. APPENDED; prior values stay stable.
        RefinanceRequestUntakeable,
        // #3025 — loan creation would refuse the offer's periodic-interest
        // cadence on the loan this accept opens: the switch, the threshold or
        // a leg's liquidity has moved since the offer was posted. The exact
        // refusal is `OfferPreviewFacet.requireOriginationCadenceAdmitted`'s
        // revert for the same offer and principal. The creator must cancel and
        // re-post. APPENDED; prior values stay stable.
        CadenceNotAdmitted,
        // #3358 — the offer's price-move guard would refuse the fill: the pair
        // moved past the creator's limit since the guard was recorded, or it
        // is not calm against the last two hourly checkpoints, or a price or a
        // checkpoint is missing. The exact refusal is
        // `OfferPriceGuardFacet.requireOfferPriceGuardsClear`'s revert, and
        // `getOfferPriceGuard` says which. APPENDED; prior values stay stable.
        PriceGuardRefused,
        // #3443 — the offer's terms were set (created or last edited) less
        // than the minimum age ago, so `_acceptOffer` reverts
        // `LibTiming.OfferTermsTooFresh`. Ordered where `_acceptOffer` orders
        // it, right after the expiry gate. Transient: the offer becomes
        // takeable on its own a few seconds later. APPENDED; prior values stay
        // stable.
        TermsTooFresh,
        // #3552 — the signed-order blockers `OfferPreviewFacet.
        // previewSignedOfferAccept` reports, in the order the vault-backed
        // fill (`SignedOfferFacet.acceptSignedOffer`) checks them, after the
        // protocol pause and before every check above. An order past its own
        // expiry reports `OfferExpired`. APPENDED; prior values stay stable.
        // A Full opt-in with no ceiling (`SignedOfferFullNeedsMaxCStar`).
        SignedOfferMalformed,
        // The signature's own deadline has passed (`LibTiming.DeadlinePassed`).
        SignedOfferDeadlinePassed,
        // The signer batch-cancelled the order's nonce.
        SignedOfferNonceUsed,
        // The order hash is already filled or cancelled.
        SignedOfferConsumed,
        // The signature does not recover to (or 1271-validate for) the signer.
        SignedOfferBadSignature,
        // A shape a signed order may not take: a leg that is not an ERC-20,
        // or a refinance target (`SignedOfferUnsupportedShape`).
        SignedOfferUnsupportedShape,
        // The signer's vault holds less free balance of the stake than the
        // fill draws (`SignedOfferInsufficientFreeBalance`).
        SignedOfferMakerShort,
        // The principal is worth less than the offer-book value floor
        // (`LibOfferAdmission.OfferBelowMinimumValue`).
        SignedOfferBelowMinimumValue,
        // #3327 — the order's own refusals added with the fee caps, the taker
        // binding, the cancel floor and the co-signer, reported where the fill
        // checks them (after the nonce, before the consumed hash). APPENDED;
        // prior values stay stable.
        // The order's nonce is below the signer's cancel floor.
        SignedOfferBelowCancelFloor,
        // A protocol fee (treasury or loan initiation) is above the cap the
        // maker signed.
        SignedOfferFeeAboveCap,
        // The order names a taker other than this acceptor.
        SignedOfferTakerNotAllowed,
        // The order names a co-signer, and the fill carries no live
        // co-signature from it.
        SignedOfferCoSignatureInvalid,
        // #3328 — the offer is a collection offer, which fills only through
        // `CollectionOfferFacet` (`CollectionParentNotFillable`). APPENDED.
        CollectionParent,
        // #3734 — a party of the loan has not accepted the Terms in force
        // (`LibTerms.TermsNotAccepted`); `LegalFacet.openingBlocker` names it.
        // APPENDED.
        TermsNotAccepted,
        // #3635 A — the offer's rate is linked to the market reference and
        // the link cannot be used now (`RateLinkFacet.RateLinkUnavailable`):
        // the reference is unavailable for the fill's term, or, for a term
        // over 30 days, the market is unusual or not known. APPENDED.
        RateReferenceUnavailable,
        RateReferenceUnusual,
        // #3635 A — the linked bound crosses the offer's unlinked opposite
        // bound, so no rate is acceptable now (`RateLinkFacet.RateRangeEmpty`).
        // APPENDED.
        RateRangeEmpty,
        // #3864 — the network is closing (`LibTerms.NetworkClosing`): no new
        // loan opens here, whatever the parties' Terms. Reported before
        // `TermsNotAccepted`. APPENDED.
        NetworkClosing,
        // #3744 — the holder of the offer's position token (the creator side
        // of the loan, once the token moved) is flagged by the sanctions
        // oracle. APPENDED.
        SanctionedOfferHolder,
        // #3844 — the offer was posted to take over a loan's obligation
        // (`OfferCreateFacet.createTakeoverOffer`); only that loan's handover
        // consumes it, so `_acceptOffer` reverts `TakeoverOfferNotFillable`.
        // Ordered where `_acceptOffer` orders it, beside the collection-parent
        // refusal. APPENDED.
        TakeoverOffer
    }

    /// @notice Projection of the loan that would land if the supplied
    ///         acceptor called `acceptOffer(offerId, true)` right now.
    ///         Happy-path fields are populated for recoverable error
    ///         cases too (e.g. `errorCode == KYCRequired`) so the
    ///         frontend can render "tier-up to unlock X principal at
    ///         Y bps" alongside the error.
    ///
    /// @param effectivePrincipal       The role-aware principal the loan
    ///                                  would lock — see `LoanFacet`
    ///                                  loan-init for the lender/borrower
    ///                                  / ERC-20 / NFT-rental mapping.
    /// @param interestRateBps          The role-aware rate the loan would
    ///                                  lock. ERC-20 lender offer → the
    ///                                  lender's floor (`offer.interestRateBps`);
    ///                                  ERC-20 borrower offer → the
    ///                                  borrower's ceiling (`offer.interestRateBpsMax`);
    ///                                  NFT rental → single-value (`offer.interestRateBps`).
    /// @param collateralAmount         Collateral the loan would lock
    ///                                  (`offer.collateralAmount` for
    ///                                  every direct-accept path).
    /// @param lifEstimate              The Loan Initiation Fee the accept
    ///                                  would take out of principal, in
    ///                                  lending-asset wei: the fee for the
    ///                                  offer's term (#3649) after the
    ///                                  borrower's hold-tier discount and
    ///                                  its referral cut. NFT rentals and
    ///                                  loan-sale accepts charge none.
    /// @param collateralResidualRefund For borrower offers with
    ///                                  `collateralAmountMax > collateralAmount`,
    ///                                  the excess pre-vaulted collateral
    ///                                  the borrower gets back at accept.
    ///                                  Zero on lender offers and on
    ///                                  borrower offers without a range.
    /// @param errorCode                `None` on the happy path; the first
    ///                                  failing precondition's classifier
    ///                                  otherwise.
    /// @param referralCut              #3722 — the part of the fee not
    ///                                  charged because the borrower bound an
    ///                                  inviter and is inside its period
    ///                                  (already taken off `lifEstimate`;
    ///                                  0 otherwise).
    struct AcceptPreview {
        uint256 effectivePrincipal;
        uint256 interestRateBps;
        uint256 collateralAmount;
        uint256 lifEstimate;
        uint256 collateralResidualRefund;
        AcceptError errorCode;
        uint256 referralCut;
    }
}
