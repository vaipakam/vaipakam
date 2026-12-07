// src/facets/LoanFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibIntegrator} from "../libraries/LibIntegrator.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {RiskAccessFacet} from "./RiskAccessFacet.sol";
import {LibInitRiskGate} from "../libraries/LibInitRiskGate.sol";
import {LibNewLoanRisk} from "../libraries/LibNewLoanRisk.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibTierRecord} from "../libraries/LibTierRecord.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";
import {OfferPreviewFacet} from "./OfferPreviewFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";


/**
 * @title LoanFacet
 * @author Vaipakam Developer Team
 * @notice Loan initiation and read-side queries for the Vaipakam P2P lending
 *         platform.
 * @dev Part of the Diamond Standard (EIP-2535). Reached only as a cross-facet
 *      call from {OfferFacet.acceptOffer} (enforced via
 *      msg.sender == address(this); direct calls revert
 *      UnauthorizedCrossFacetCall).
 *
 *      Responsibilities on initiation:
 *        1. Re-verify liquidity of both lending and collateral assets on-chain
 *           (offer-stored values are not trusted).
 *        2. Require the combined abnormal-market + illiquid-assets
 *           fallback consent from both counterparties (creator-side latched on
 *           the offer, acceptor-side passed in at accept time); when either
 *           leg is illiquid and the combined consent is missing, revert
 *           NonLiquidAsset. Lender-sale vehicle offers bypass this and the
 *           LTV/HF gates below (they carry no real collateral).
 *        3. Enforce LTV ≤ assetRiskParams.loanInitMaxLtvBps and HF ≥ 1.5e18 for
 *           fully-liquid loans; skipped when the combined fallback consent is
 *           latched, since illiquid collateral is valued at $0 per README.
 *        4. For NFT-asset loans, compute prepaid rental amount and
 *           RENTAL_BUFFER_BPS buffer.
 *        5. Flip the offer creator's existing position NFT to LoanInitiated
 *           and mint the counterparty's NFT.
 *      Pausable (whenNotPaused).
 */
contract LoanFacet is DiamondPausable, DiamondAccessControl, IVaipakamErrors {
    /// @notice Emitted when a new loan is initiated.
    /// @param loanId           The unique ID of the loan.
    /// @param offerId          The associated offer ID.
    /// @param lender           The loan record's lender (`loan.lender`): the
    ///                         wallet whose vault the principal leaves.
    /// @param borrower         The loan record's borrower (`loan.borrower`): the
    ///                         wallet whose vault holds the collateral (or an
    ///                         NFT rental's prepayment) under the loan's lien.
    /// @param principal        Principal amount transferred in loan.principalAsset
    ///                         (wei of the ERC-20, or tokenId count for NFT rentals).
    /// @param collateralAmount Collateral locked in loan.collateralAsset. For
    ///                         NFT collateral this is 1 (ERC-721) or the ERC-1155
    ///                         quantity. Zero only for lender-sale vehicles.
    /// @param lenderHolder     The holder of the lender position token as the
    ///                         loan opens: the wallet that takes the lender side
    ///                         (and pays the lender's fee tariff, if any).
    /// @param borrowerHolder   The holder of the borrower position token as the
    ///                         loan opens: the wallet whose vault receives the
    ///                         principal, and that pays the opening fee and the
    ///                         borrower's fee tariff, if any.
    /// @dev   #3744 — an open offer's rights follow its position token, so the
    ///        side's holder and the loan record's party differ when the token
    ///        changed hands before the fill. The record names whose vault funds
    ///        or holds the loan's assets; the holder names who takes the side.
    ///        Both are stated so no reader has to infer one from the other:
    ///        equal on every fill whose offer token never moved.
    /// @dev Indexers needing a full row build off the {LoanInitiatedDetails}
    ///      companion (same tx) — no follow-up `getLoanDetails` read needed.
    ///      The bare event stays narrow: the parties and the two amounts.
    /// @custom:event-category state-change/loan-mutation
    event LoanInitiated(
        uint256 indexed loanId,
        uint256 indexed offerId,
        address indexed lender,
        address borrower,
        uint256 principal,
        uint256 collateralAmount,
        address lenderHolder,
        address borrowerHolder
    );

    /// @notice Companion-event payload struct for {LoanInitiatedDetails}.
    /// @dev    Wrapped as a single tuple to dodge the viaIR
    ///         stack-too-deep that triggers when ~20 inline event args
    ///         expand at the emit site. ABI consumers see this as a
    ///         flat tuple after the three indexed topics.
    struct LoanInitDetails {
        address principalAsset;
        uint256 interestRateBps;
        uint256 durationDays;
        uint64 dueTimestamp;
        LibVaipakam.AssetType assetType;
        LibVaipakam.AssetType collateralAssetType;
        uint256 tokenId;
        uint256 quantity;
        address collateralAsset;
        uint256 collateralAmount;
        uint256 collateralTokenId;
        uint256 collateralQuantity;
        address prepayAsset;
        uint256 prepayAmount;
        uint256 bufferAmount;
        bool riskAndTermsConsentFromBoth;
        bool allowsPartialRepay;
        // T-086 step 4 — companion-event surface for the lender's
        // prepay-listing consent (snapshotted from Offer at loan-init).
        // See `Loan.allowsPrepayListing`.
        bool allowsPrepayListing;
        LibVaipakam.PeriodicInterestCadence periodicInterestCadence;
        address matcher;
        uint256 healthFactorAtInit;
        // Position-NFT ids minted at loan creation — the lender NFT and
        // the borrower NFT. Carried here so cache-merge consumers can
        // build the loanId → (lender NFT, borrower NFT) mapping straight
        // from the event, without a `getLoanDetails` read-back. The
        // current NFT holder is then tracked via ERC-721 Transfer.
        uint256 lenderTokenId;
        uint256 borrowerTokenId;
        // #957 (#921 item 6) — the fee bps this loan was ORIGINATED under,
        // snapshotted at init. Carried on the companion event so event-sourced
        // consumers (frontend IndexedDB, watcher D1, subgraph) reconstruct the
        // FROZEN treasury/LIF economics from logs alone: after a governance fee
        // retune, a newly-originated loan's true rates are NOT recoverable from
        // the live config, so a log-only consumer would otherwise mis-attribute
        // the row to the live/legacy rate. `loanInitiationFeeBpsAtInit` is 0 on
        // a lender-sale-vehicle accept (no LIF charged on that secondary-market
        // path — see `_snapshotFeeBps`).
        uint16 treasuryFeeBpsAtInit;
        uint16 loanInitiationFeeBpsAtInit;
        // #3719 — the integrator the borrower named (address(0) = none), so the
        // platform's alert can name the door the user came through. What its
        // share became is stated by `OfferAcceptFeeFacet.IntegratorShareSettled`.
        address integrator;
        // #3719 / #3713 — the warnings this loan opened with, derived by the
        // contract (never a caller input): bit 1 its rate is far above the
        // term average for its term, bit 2 far below. Bit 0 is reserved for
        // the collateral-concentration warning (#3685), which nothing sets yet.
        uint8 warnings;
        // #3635 A — a maker's market link set the rate this loan opened at.
        bool rateFromLink;
    }

    /// @notice Companion to {LoanInitiated} — full self-sufficient
    ///         payload of the new loan. Cache-merge consumers (frontend
    ///         IndexedDB, watcher D1, subgraph) construct the entire
    ///         loan row from this event without a follow-up
    ///         `getLoanDetails` view-call.
    /// @dev    EventSourcingAudit §3.6 — `startTimestamp` is DROPPED
    ///         per §1.4 (block.timestamp lives in the log envelope).
    ///         Indexed `loanId` / `lender` / `borrower` per the audit's
    ///         per-counterparty filter recommendation.
    /// @param details See {LoanInitDetails} for field-by-field semantics.
    /// @custom:event-category state-change/loan-mutation
    event LoanInitiatedDetails(
        uint256 indexed loanId,
        address indexed lender,
        address indexed borrower,
        LoanInitDetails details
    );

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    /// @dev #3682 / #3722 — the initiation-fee charge's settlement events
    ///      named a different loan id than the loan being opened (an internal
    ///      invariant; never expected).
    error AcceptChargeLoanMismatch(uint256 settledFor, uint256 opened);
    error InvalidOffer();
    /// @notice #3744 — both sides of the loan would belong to one owner (the
    ///         holders of the two offers' tokens, or a holder and the
    ///         acceptor). Same signature as `OfferAcceptFacet`'s.
    error SelfTradeForbidden(address party);
    error MixedCollateralNotAllowed();

    /**
     * @notice Initiates a loan after offer acceptance.
     * @dev Reachable only via the Diamond's own fallback
     *      (msg.sender == address(this)); a direct call from any external
     *      actor reverts UnauthorizedCrossFacetCall. Writes the full Loan
     *      struct, transitions lifecycle state to Active via LibLifecycle,
     *      runs LTV/HF gates when applicable, flips the offer creator's
     *      position NFT to LoanInitiated, mints a second NFT for the
     *      acceptor, and emits LoanInitiated.
     *
     *      Reverts (non-exhaustive):
     *        - InvalidOffer — offer already accepted, missing, or
     *          lender-sale vehicle whose underlying loan is no longer Active.
     *        - NonLiquidAsset — either leg illiquid without the combined
     *          abnormal-market + illiquid-assets fallback consent from
     *          both counterparties.
     *        - LTVExceeded — LTV above assetRiskParams.loanInitMaxLtvBps.
     *        - HealthFactorTooLow — HF < 1.5e18.
     *        - LTVCalculationFailed / HealthFactorCalculationFailed — risk
     *          staticcall reverted.
     *        - NFTStatusUpdateFailed / NFTMintFailed — NFT cross-facet call
     *          failed.
     * @param offerId The accepted offer ID.
     * @param acceptor The acceptor address (borrower or lender depending on offerType).
     * @param acceptorRiskAndTermsConsent Acceptor's mandatory consent to the
     *        combined abnormal-market + illiquid-assets fallback terms
     *        (docs/WebsiteReadme.md §"Offer and acceptance risk warnings",
     *        README.md §"Liquidity & Asset Classification"). Required on
     *        every accept regardless of leg liquidity; AND-combined with
     *        offer.creatorRiskAndTermsConsent and latched into the resulting
     *        loan as {Loan.riskAndTermsConsentFromBoth}, which gates the
     *        illiquid-path and the default fallback behavior.
     * @return loanId The new loan ID.
     */
    function initiateLoan(
        uint256 offerId,
        address acceptor,
        bool acceptorRiskAndTermsConsent
    ) external whenNotPaused returns (uint256 loanId) {
        if (msg.sender != address(this))
            revert UnauthorizedCrossFacetCall(); // Only via Diamond

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        // #951 v2 (Codex #959) — reject a cancelled offer (defense-in-depth; the
        // accept path already screens `offerCancelled`, but initiateLoan is the
        // load-bearing loan-creation chokepoint).
        if (offer.id == 0 || offer.accepted || s.offerCancelled[offerId]) revert InvalidOffer();
        // Protected account mode — a locked or retired account takes no new
        // position on either side, whichever route opens the loan.
        LibProtectedAccount.requireCanOpen(offer.creator);
        LibProtectedAccount.requireCanOpen(acceptor);
        // #3744 — the offer's position token decides who takes the loan
        // position, so its holder at the fill is a party too: the same
        // screens apply to it as to the creator whose escrow funds the loan.
        address offerHolder = LibOfferRefund.holder(offer);
        if (offerHolder != offer.creator) LibProtectedAccount.requireCanOpen(offerHolder);
        // In a match the acceptor's side belongs to the holder of the matched
        // lender offer's token: screened the same way, and never the same
        // owner as the other side.
        address acceptorOwner = LibOfferRefund.acceptorSideOwner(acceptor);
        if (acceptorOwner != acceptor) {
            LibVaipakam.assertMayOpenScreen(acceptorOwner);
            LibProtectedAccount.requireCanOpen(acceptorOwner);
        }
        if (acceptorOwner == offerHolder) revert SelfTradeForbidden(acceptorOwner);

        // Detect if this offer is a lender-sale vehicle (created by
        // createLoanSaleOffer).  The temporary loan it creates is not a real
        // borrower position — it has zero collateral and exists only to
        // transfer the lender relationship.  Skip liquidity, mixed-collateral,
        // and LTV/HF checks for these.
        bool isLenderSaleVehicle = s.saleOfferToLoanId[offerId] != 0;
        // #3683 — whatever route opened it, a new loan never lends a token
        // priced by an exchange rate. A sale vehicle carries an existing
        // loan's principal, which this rule already admitted.
        if (!isLenderSaleVehicle && offer.assetType == LibVaipakam.AssetType.ERC20) {
            LibPriceGuard.requireNotRatePricedLending(offer.lendingAsset);
        }
        // #3734 / #3864 — the opening rule, whichever route opens a new loan:
        // the network is open, and both parties have accepted the Terms in
        // force. A lender-sale vehicle's creator is
        // the exiting lender, who is leaving, so only its buyer is asked.
        if (!isLenderSaleVehicle) {
            LibTerms.requireMayOpen(offer.creator);
            if (offerHolder != offer.creator) LibTerms.requireMayOpen(offerHolder);
        }
        LibTerms.requireMayOpen(acceptor);
        if (acceptorOwner != acceptor) LibTerms.requireMayOpen(acceptorOwner);

        // If this is a lender-sale vehicle, the underlying live loan must still
        // be Active.  Otherwise the principal transfer in acceptOffer would send
        // funds to liam for a loan that is already repaid/defaulted, and
        // completeLoanSale would revert — leaving Noah with no lender rights.
        if (isLenderSaleVehicle) {
            uint256 linkedLoanId = s.saleOfferToLoanId[offerId];
            LibVaipakam.Loan storage linked = s.loans[linkedLoanId];
            // The linked loan must still be Active — else the position doesn't
            // exist and completeLoanSale would revert, stranding the buyer. This
            // is a real invariant, not snapshot drift, so it stays.
            if (linked.status != LibVaipakam.LoanStatus.Active) {
                revert InvalidOffer();
            }
            // #951 v2 (Codex #959 bind-to-live) — the principal / collateral
            // freshness patches that used to live here are GONE. The buyer's
            // `AcceptTerms` now binds principal `==` live and collateral `>=` live
            // directly in `OfferAcceptFacet._bindTermsToOffer` (which runs before
            // this call in the same accept), so a partial-repay or a collateral
            // reduction between view and mine is caught structurally at the bind —
            // no snapshot to store (`saleListingCollateral` removed) or re-check.
            //
            // Resolve the loan's CURRENT borrower once (the position NFT may have
            // changed hands since origination; the stored `linked.borrower` is
            // stale — Codex #959 round-8 P1). Both the self-buy guard and the
            // compliance recheck key on this live holder.
            address currentBorrower = LibPositionNFT.ownerOf(linked.borrowerTokenId);
            // Reject the linked loan's OWN current borrower buying the lender
            // position of their own debt: that would migrate the lender onto the
            // borrower, leaving an Active loan with `lender == borrower` (a party
            // owing itself — breaks claim/repay accounting). They exit via
            // repay/preclose, never by buying their own debt's lender side.
            if (acceptor == currentBorrower) {
                revert InvalidOffer();
            }
            // Recheck the BUYER against the loan's continuing counterparty (the
            // current borrower), mirroring the Option-1 `sellLoanViaBuyOffer`
            // compliance gate. The generic offer KYC/country checks validate only
            // the exiting lender (`offer.creator`) vs the buyer, not the borrower
            // whose live loan the buyer is stepping into. No-op on the retail
            // deploy (KYC/country off); load-bearing on the industrial fork where
            // a borrower's tier/country may have degraded since origination.
            LibCompliance.enforceCountryAndKyc(
                address(this),
                acceptor,
                currentBorrower,
                linked.principalAsset,
                linked.principal,
                linked.collateralAsset,
                linked.collateralAmount
            );
        }

        LibVaipakam.LiquidityStatus lendingAssetLiquidity = OracleFacet(
            address(this)
        ).checkLiquidity(offer.lendingAsset);
        // #2949 — a rental carries no collateral leg, so there is no asset to
        // price: Illiquid, as at create. Its acknowledged-illiquid identity is
        // then `address(0)`, the empty leg itself, so no acceptor has to name
        // an asset the rental never uses.
        LibVaipakam.LiquidityStatus collateralLiquidity =
            offer.assetType == LibVaipakam.AssetType.ERC20
                ? OracleFacet(address(this)).checkLiquidity(offer.collateralAsset)
                : LibVaipakam.LiquidityStatus.Illiquid;

        if (!isLenderSaleVehicle) {
            // Liquidation-fallback terms consent is mandatory on every loan
            // (liquid and illiquid). Required from both parties; OfferFacet
            // also enforces this at create + accept time, re-checked here as
            // a defensive latch before the loan struct is written.
            if (!(offer.creatorRiskAndTermsConsent && acceptorRiskAndTermsConsent)) {
                revert RiskAndTermsConsentRequired();
            }
        }

        unchecked {
            loanId = ++s.nextLoanId;
        }
        s.offerIdToLoanId[offerId] = loanId;

        // Pack call-site parameters into a struct so the downstream helper
        // takes one arg instead of six — keeps stack pressure manageable
        // under `forge coverage --ir-minimum` (optimizer off).
        _finalizeLoanCreation(InitCtx({
            loanId: loanId,
            offerId: offerId,
            acceptor: acceptor,
            acceptorRiskAndTermsConsent: acceptorRiskAndTermsConsent,
            lendingAssetLiquidity: lendingAssetLiquidity,
            collateralLiquidity: collateralLiquidity,
            isLenderSaleVehicle: isLenderSaleVehicle
        }));

        // Phase-2 reward accrual hook (docs/TokenomicsTechSpec.md §4).
        // Skip for lender-sale vehicles — they are bookkeeping loans
        // forged by the early-withdrawal flow to transfer a lender
        // position, not real interest-bearing exposure. The real loan's
        // existing reward entries (registered at its original init) are
        // updated by EarlyWithdrawalFacet via {transferLenderEntry}.
        if (!isLenderSaleVehicle) {
            LibVaipakam.Loan storage loanRef = s.loans[loanId];
            // #3744 — the entries belong to the wallets that hold the two
            // position tokens as the loan opens (an offer's token holder, or
            // the acceptor's side owner in a match), not to the vaults that
            // fund it: `loan.lender` / `loan.borrower` stay the custody
            // anchors only. An entry keyed to a funding creator who never held
            // the position would earn on, or be frozen by, the wrong wallet.
            LibInteractionRewards.registerLoan(
                loanId,
                LibPositionNFT.ownerOf(loanRef.lenderTokenId),
                LibPositionNFT.ownerOf(loanRef.borrowerTokenId),
                loanRef.principalAsset,
                loanRef.principal,
                loanRef.interestRateBps,
                loanRef.durationDays
            );
        }

        // #1503 item 26 — the lender-sale vehicle announces NOTHING here.
        // `LoanInitiated`(+Details) is what indexers build `loans` rows from,
        // and a row for the transitional vehicle is a phantom loan the UX
        // says is never visible — marked repaid moments later with no story
        // a consumer can use to discard it. The sale is fully narrated by
        // the offer-side events plus `LoanSaleOfferLinked` (listing) and
        // `LoanSaleCompleted` (settlement), which carry the REAL loan id.
        if (!isLenderSaleVehicle) {
            emit LoanInitiated(
                loanId,
                offerId,
                s.loans[loanId].lender,
                s.loans[loanId].borrower,
                s.loans[loanId].principal,
                s.loans[loanId].collateralAmount,
                LibPositionNFT.ownerOf(s.loans[loanId].lenderTokenId),
                LibPositionNFT.ownerOf(s.loans[loanId].borrowerTokenId)
            );

            // §3.6 — companion event with the full loan row. Best-effort HF
            // computation via staticcall (mirrors AddCollateralFacet's
            // pattern); reverts cleanly to 0 for illiquid loans without
            // failing the init.
            _emitLoanInitiatedDetails(loanId);
        }

        // #407 (2026-06-12) — Vault encumbrance sub-ledger. Create
        // the collateral lien now that `loan.collateralAsset` /
        // `Amount` / `TokenId` / `Quantity` / `AssetType` are final.
        // The lien is the on-chain proof that "this exact collateral
        // backs this exact loan"; the aggregate
        // (the liened figure of the owner's vault record) it ticks under is
        // what the vault-withdraw guard reads to enforce
        // `freeBalance = balance − Σ liens`. Every loan-lifecycle
        // terminal (`RepayFacet.repayLoan`, `PrecloseFacet.precloseDirect`,
        // `DefaultedFacet.triggerDefault`, `RefinanceFacet._refinanceLoanLogic`,
        // `SwapToRepayFacet`, the internal-match settlement) releases,
        // decrements, or re-keys this lien so the aggregate stays
        // consistent across the loan's life. `ClaimFacet` does NOT touch
        // the lien — by the time a claim is paid the terminal upstream
        // has already released it, so the claim withdraw runs against a
        // freed aggregate (see EncumbranceLifecycleMap.md §4.5).
        // #569 D-1 — only ERC-20 LOANS are liened here; NFT rentals are
        // not (the gate lives in `LibEncumbrance.createCollateralLien`).
        //
        // See `docs/DesignsAndPlans/EncumbranceLifecycleMap.md` +
        // `PerLoanCollateralLien.md` §§2-6.
        //
        // #576 — a CARRY-OVER refinance loan reuses the OLD loan's collateral
        // in place (never deposited fresh — see OfferCreateFacet's carry-over
        // skip); `RefinanceFacet` retags the old lien to this loan via
        // `rekeyCollateralLienOnRefinance`, so a fresh lien here would
        // double-lien the single carried collateral. Skip it for carry-over
        // only — transferred / ranged / untagged refinances pledged fresh
        // collateral and DO need their own lien (legacy path).
        // Reads the PERSISTED create-time decision on the offer — never
        // re-derives from the (mutable) target loan + lien state.
        if (!offer.refinanceCarryOver) {
            LibEncumbrance.createCollateralLien(loanId, s.loans[loanId]);
        }

        // T-092 — auto-opt-in convenience: if the borrower has the
        // per-user flag set, populate this loan's refinance caps from
        // their stored defaults so they don't need to set per-loan
        // caps explicitly on every new loan. See AutoLifecycleFacet
        // for the consent surface + Phase 2 keeper-driven refinance
        // wiring.
        //
        // T-092-B (#531) — GATE on liquid collateral. The auto-opt-in
        // is silently SKIPPED when the loan's collateral is illiquid
        // (`collateralLiquidity != Liquid`) — i.e., NFT collateral
        // (no oracle), illiquid ERC20 (no Chainlink feed / no AMM
        // depth), or temporary outage (sequencer down). Reason: the
        // default-path outcome on those loans is asymmetric. Liquid
        // collateral → DefaultedFacet swaps, borrower keeps surplus.
        // Illiquid / NFT collateral → DefaultedFacet transfers the
        // whole asset to the lender, borrower loses 100%. A novice
        // borrower who toggles `setAutoOptInOnNewLoan(true)` for
        // their everyday liquid loans must NOT be silently enrolled
        // on this 100%-loss tail risk. Sophisticated borrowers can
        // still call `setAutoRefinanceCaps(loanId, ...)` explicitly
        // — that path is unchanged.
        LibVaipakam.Loan storage initiatedLoan = s.loans[loanId];
        if (
            s.autoOptInOnNewLoan[initiatedLoan.borrower] &&
            collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid
        ) {
            LibVaipakam.AutoRefinanceCaps memory defs =
                s.defaultAutoRefinanceCaps[initiatedLoan.borrower];
            // Codex round-2 P3 — skip copying when the default-template
            // expiry is already in the past. Otherwise an old enabled
            // default with a stale expiry would land on every new loan
            // as enabled, and the Phase 2 keeper enforcement could
            // ignore it only after a separate freshness check. Filter
            // at copy time so the per-loan slot stays meaningful.
            if (defs.enabled && defs.maxNewExpiry > block.timestamp) {
                // Stamp setter to the borrower so the per-loan
                // staleness fence works even when these caps land via
                // the convenience-flag copy (rather than a direct
                // setAutoRefinanceCaps call).
                defs.setter = initiatedLoan.borrower;
                s.autoRefinanceCaps[loanId] = defs;
            }
        }
    }

    /// @dev Emits the {LoanInitiatedDetails} companion. Factored out of
    ///      `initiateLoan` to keep the calling frame's stack-depth
    ///      manageable. The 22-field payload travels as a single
    ///      memory-allocated struct, populated field-by-field — the
    ///      `LoanInitDetails({...})` constructor form pushes every
    ///      field onto the stack simultaneously and trips viaIR's
    ///      stack-too-deep at this depth.
    function _emitLoanInitiatedDetails(uint256 loanId) internal {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];

        LoanInitDetails memory d;
        d.principalAsset = loan.principalAsset;
        d.interestRateBps = loan.interestRateBps;
        d.durationDays = loan.durationDays;
        // At origination there is no pause credit yet, so this is also the
        // effective due date. A later pause moves the effective one only;
        // read it from {getLoanDeadlines} (#668 / #935).
        d.dueTimestamp = uint64(LibLoanClock.originalMaturity(loan));
        d.assetType = loan.assetType;
        d.collateralAssetType = loan.collateralAssetType;
        d.tokenId = loan.tokenId;
        d.quantity = loan.quantity;
        d.collateralAsset = loan.collateralAsset;
        d.collateralAmount = loan.collateralAmount;
        d.collateralTokenId = loan.collateralTokenId;
        d.collateralQuantity = loan.collateralQuantity;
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
        // Position-NFT ids — set by `_finalizeLoanCreation` (which runs
        // before this emit): the creator's NFT was flipped to
        // LoanInitiated, the acceptor's NFT freshly minted, both ids
        // written onto the loan struct.
        d.lenderTokenId = loan.lenderTokenId;
        d.borrowerTokenId = loan.borrowerTokenId;
        // #957 (#921 item 6) — the frozen fee bps, so log-only consumers get
        // the loan's real economics without a `getLoanDetails` read-back.
        d.treasuryFeeBpsAtInit = loan.treasuryFeeBpsAtInit;
        d.loanInitiationFeeBpsAtInit = loan.loanInitiationFeeBpsAtInit;
        // #3682 / #3719 — the integrator named on this accept, handed over by
        // the acceptance charge: recorded on the loan (a registered entry's
        // public count rises once) and cleared.
        {
            LibVaipakam.Storage storage st = LibVaipakam.storageSlot();
            // #3722 — the charge's settlement events (the integrator's and
            // the referral's) named the next loan id; it must be this loan,
            // whatever the route.
            uint256 chargedFor = st.acceptChargeLoanId;
            if (chargedFor != 0) {
                if (chargedFor != loanId) revert AcceptChargeLoanMismatch(chargedFor, loanId);
                delete st.acceptChargeLoanId;
            }
            // #3719 / #3713 — the warnings the loan opened with, from the
            // rate-link host, before the integrator record so a warned loan
            // counts on the integrator's public record.
            d.warnings = RateLinkFacet(address(this)).loanRateWarnings(loanId);
            d.rateFromLink = loan.rateFromLink;
            address integrator = st.acceptIntegratorPending;
            if (integrator != address(0)) {
                delete st.acceptIntegratorPending;
                LibIntegrator.recordLoan(loanId, integrator, d.warnings != 0);
                d.integrator = integrator;
            }
        }

        // Best-effort HF, read only for a loan with both legs liquid (the
        // health factor refuses any other, so 0 stays the illiquid answer
        // without asking). A read that ran short of gas reverts by name
        // instead of reporting 0 (#3504).
        if (
            loan.collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid &&
            loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid
        ) {
            (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
                abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId)
            );
            if (ok && ret.length > 0) {
                d.healthFactorAtInit = abi.decode(ret, (uint256));
            }
        }

        emit LoanInitiatedDetails(loanId, loan.lender, loan.borrower, d);
    }

    struct InitCtx {
        uint256 loanId;
        uint256 offerId;
        address acceptor;
        bool acceptorRiskAndTermsConsent;
        LibVaipakam.LiquidityStatus lendingAssetLiquidity;
        LibVaipakam.LiquidityStatus collateralLiquidity;
        bool isLenderSaleVehicle;
    }

    /**
     * @dev Writes the loan struct, runs LTV/HF gates, updates the creator's
     *      position NFT, mints the acceptor's NFT, and stores both token IDs.
     *      Extracted from `initiateLoan` to split local-variable stack usage
     *      across two frames — required for `forge coverage --ir-minimum`.
     */
    function _finalizeLoanCreation(InitCtx memory ctx) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _copyOfferIntoLoan(
            s.loans[ctx.loanId],
            s.offers[ctx.offerId],
            ctx.loanId,
            ctx.offerId,
            ctx.acceptor,
            ctx.acceptorRiskAndTermsConsent,
            ctx.lendingAssetLiquidity,
            ctx.collateralLiquidity
        );

        // #3025 — the loan being opened must be one the cadence rule admits
        // NOW, not only when its offer was posted. The switch, the threshold
        // and either leg's liquidity can all have moved since, so an offer the
        // rule admitted then (a multi-year `None` offer posted while periodic
        // interest was off, a `Monthly` offer whose collateral has since lost
        // its liquidity) is refused here with the rule's own error until its
        // creator re-posts it. Every origination from an offer (accept, every
        // match path, intent fills, refinance and offset acceptances) reaches
        // this point, so this one call covers them all, and the accept and
        // match previews ask the same entry for the same answer. The lender-sale
        // vehicle is exempt, as at create: it carries the live loan's cadence
        // and opens no new position.
        if (!ctx.isLenderSaleVehicle) {
            OfferPreviewFacet(address(this)).requireOriginationCadenceAdmitted(
                ctx.offerId, s.loans[ctx.loanId].principal
            );
        }

        // #3358 — the maker's price-move guard: a guarded offer refuses the
        // fill when its pair moved past the creator's limit or is not calm.
        // In a match the loan is created from the borrower offer, and the
        // lender offer (the other maker) is carried in `matchLenderAuthOfferId`
        // while the match override is active, so both makers are covered.
        // Asked only when one of them carries a guard, so an unguarded fill
        // (the default) pays for no self-call.
        LibOfferPriceGuard.requireClear(
            s, ctx.offerId, s.matchOverride.active ? s.matchLenderAuthOfferId : 0
        );

        // Reverse-index the loan for both counterparties. Indexers and
        // frontends rely on these arrays to enumerate a user's loans
        // without scanning events (Alchemy free-tier caps scans at 10
        // blocks; reverse indexes remove any RPC-side dependency).
        //
        // #1503 item 26 — NOT for the lender-sale vehicle. The transitional
        // loan exists only to carry the lender relationship between accept
        // and completion inside one flow; appending it to either party's
        // lifetime history parks a phantom, terminal-within-the-same-flow
        // loan in append-only arrays that count and pagination views expose
        // forever. Skipped as a pair with the terminal side: the vehicle's
        // close-out in `completeLoanSale` uses the internal-vehicle
        // transition, so nothing later relies on these entries existing.
        LibVaipakam.Loan storage loan = s.loans[ctx.loanId];
        if (!ctx.isLenderSaleVehicle) {
            s.userLoanIds[loan.lender].push(ctx.loanId);
            s.userLoanIds[loan.borrower].push(ctx.loanId);
            // #1503 item 25 — mirror the pushes into the O(1) membership map so a
            // later position migration can dedup its append without scanning the
            // lifetime array.
            s.userLoanIndexed[loan.lender][ctx.loanId] = true;
            s.userLoanIndexed[loan.borrower][ctx.loanId] = true;
            // ...and mark the loan as BORN in the exact-map regime (Codex #1818
            // r3 P2): every party who ever touches it is stamped at touch, so
            // migrations may trust the map. Loans created before the map shipped
            // lack this flag forever; their migrations establish membership by a
            // scan each user pays at most once. The vehicle never migrates — it
            // is burned by `completeLoanSale` in the flow that created it.
            s.loanHolderIndexExact[ctx.loanId] = true;
        }

        _applyRentalPrepayIfNft(ctx.loanId, ctx.offerId);
        _maybeRunInitialRiskGates(ctx);
        _mintCounterpartyPosition(ctx);

        // Register the fully-populated loan in the MetricsFacet O(1)
        // analytics layer — bumps active/total/rate counters, pushes to
        // activeLoanIdsList, marks unique users, and records per-
        // collection NFT-leg counts + position-NFT reverse mapping. Must
        // run after _mintCounterpartyPosition so both lender and
        // borrower position tokenIds are already stamped on the loan.
        //
        // #1503 item 26 — the sale vehicle is NEVER counted: it is not a real
        // borrower position (zero collateral, terminal within the same flow),
        // so counting it inflates `totalLoansEverCreated` / rate sums forever
        // and parks it in the keeper-walked active set mid-flight. Its
        // terminal transition skips the decrement hook symmetrically — a
        // paired lifecycle, never counted and never uncounted, exactly
        // balancing every write.
        //
        // It takes the vehicle entry point rather than skipping the hook: the
        // hook also does work that is about RECORDS and HOLDERS rather than
        // about positions (unique-user marking, the position-token registry
        // handover), which the vehicle still needs. The split lives in the
        // library so the vehicle cannot silently lose whatever the hook grows
        // next — see {LibMetricsHooks.onInternalVehicleInitialized}.
        if (ctx.isLenderSaleVehicle) {
            // The mark carries the REAL loan this vehicle stands for. Read
            // from the live sale link, which is still present here — it is the
            // same read `isLenderSaleVehicle` was derived from, and it is
            // deleted later at completion, which is why the mark has to be
            // taken now rather than reconstructed afterwards.
            LibMetricsHooks.onInternalVehicleInitialized(
                loan,
                s.saleOfferToLoanId[ctx.offerId]
            );
        } else {
            LibMetricsHooks.onLoanInitialized(loan);
        }
    }

    /**
     * @dev NFT-rental prepayment accounting. Split out of
     *      `_finalizeLoanCreation` to keep that frame small enough for
     *      --ir-minimum (optimizer off during `forge coverage`).
     */
    function _applyRentalPrepayIfNft(uint256 loanId, uint256 offerId) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[offerId];
        if (offer.assetType == LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 prepayAmount = offer.amount * offer.durationDays;
        // #1193 (Pass-2 D3) — record the ABSOLUTE buffer from the offer's
        // create-time BPS snapshot so `loan.bufferAmount` equals what the accept
        // pull actually vaulted, and the #1004 late-fee clamp
        // (`calculateRentalLateFee` reads `loan.bufferAmount`) stays funded even
        // after a `cfgRentalBufferBps()` retune.
        uint256 buffer = (prepayAmount * LibVaipakam.effectiveRentalBufferBps(offer)) /
            LibVaipakam.BASIS_POINTS;
        loan.prepayAmount = prepayAmount;
        loan.bufferAmount = buffer;
        loan.lastDeductTime = block.timestamp;
    }

    /**
     * @dev LTV/HF gating skipped for lender-sale vehicles and, by the one
     *      rule {LibInitRiskGate.applies}, for any pair that is not liquid on
     *      both legs (admitted on the illiquid consent every loan carries
     *      instead, #2956). Split out so the caller's stack frame doesn't
     *      carry these locals.
     */
    function _maybeRunInitialRiskGates(InitCtx memory ctx) private view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage offer = s.offers[ctx.offerId];
        // #662 (Codex #724 r1 P1 + r2 P2) — enforce the acceptor's signed
        // acknowledged-illiquid identities for EVERY acceptor-path loan, against
        // the SAME liquidity reads (`ctx.*Liquidity`) the gate uses. Placed
        // ABOVE the sale-vehicle early-return so a lender-sale-vehicle accept of
        // an illiquid leg can't skip the ack (r2 P2); checking the gate's own
        // reads (not an entry-time read) closes the TOCTOU where a hostile
        // ERC-20 transfer hook flips a leg's liquidity mid-accept (r1 P1). A
        // liquid leg's ack is `address(0)` and never trips. The entry injected
        // the signed acks into `s.acceptAck*`; the keeper match path leaves
        // `acceptAckActive` false (self-authored offers, exempt — design §5).
        if (s.acceptAckActive) {
            if (
                ctx.lendingAssetLiquidity == LibVaipakam.LiquidityStatus.Illiquid &&
                s.acceptAckIlliquidLend != offer.lendingAsset
            ) {
                revert IlliquidAssetNotAcknowledged(offer.lendingAsset);
            }
            if (
                ctx.collateralLiquidity == LibVaipakam.LiquidityStatus.Illiquid &&
                s.acceptAckIlliquidColl != offer.collateralAsset
            ) {
                revert IlliquidAssetNotAcknowledged(offer.collateralAsset);
            }
        }
        if (ctx.isLenderSaleVehicle) {
            // #671 phase 2 (Codex #729 r3) — gate the loan-sale BUYER. The
            // seller (exiting lender) stays exempt, but the buyer newly acquires
            // the live lender position and its risk exposure, so the buyer must
            // satisfy the gate against the LINKED loan's asset pair. The buyer is
            // the incoming lender on this sale-vehicle loan (sale offers mimic a
            // borrower offer, so the acceptor becomes the lender). Standing
            // consent only: the sale AcceptTerms ack names the sale vehicle's
            // assets, not the linked loan's, so it cannot substitute here.
            if (s.acceptAckActive && LibVaipakam.cfgRiskAccessGateEnabled()) {
                LibVaipakam.Loan storage soldLoan =
                    s.loans[s.saleOfferToLoanId[ctx.offerId]];
                RiskAccessFacet(address(this)).requireActorMayTransact(
                    s.loans[ctx.loanId].lender,
                    LibRiskAccess.PairId({
                        lendAsset: soldLoan.principalAsset,
                        lendType: soldLoan.assetType,
                        lendTokenId: soldLoan.tokenId,
                        collAsset: soldLoan.collateralAsset,
                        collType: soldLoan.collateralAssetType,
                        collTokenId: soldLoan.collateralTokenId,
                        prepayAsset: soldLoan.prepayAsset
                    })
                );
            }
            return;
        }
        // #671 phase 2 (#728) — ACCEPTOR-side progressive-risk gate. The create
        // chokepoint (OfferCreateFacet) already gated the offer CREATOR; here we
        // gate the party NEWLY entering the pair — the loan participant that is
        // NOT the creator (the offer's counterparty). We derive it from the loan
        // rather than `ctx.acceptor`, whose value is the funds-mover and for a
        // lender offer coincides with the creator (which would wrongly re-gate the
        // already-gated creator). Behind the off-by-default
        // `riskAccessGateEnabled` kill-switch, scoped to the direct-accept path
        // (`acceptAckActive`). For an illiquid pair the per-pair consent is a
        // standing consent only, armed after the unlock cooldown (#3231: the
        // #662 accept acknowledgement no longer substitutes for it). The
        // keeper-match path (`acceptAckActive == false`) re-asserts each offer's
        // own creator at the matcher (#728 PR-2b).
        if (s.acceptAckActive && LibVaipakam.cfgRiskAccessGateEnabled()) {
            LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
                lendAsset: offer.lendingAsset,
                lendType: offer.assetType,
                lendTokenId: offer.tokenId,
                collAsset: offer.collateralAsset,
                collType: offer.collateralAssetType,
                collTokenId: offer.collateralTokenId,
                prepayAsset: offer.prepayAsset
            });
            // (Codex #729 r3) Re-gate the offer CREATOR against the LIVE
            // tier/consent state. The create-time chokepoint gated the creator
            // when the offer was authored, but that snapshot goes stale: the gate
            // may have flipped on after create, or the creator may since have
            // down-tiered, revoked the pair consent, or gone stale after a terms
            // bump. Re-asserting here closes that window before the loan is
            // admitted. Standing consent only — the creator signs no #662 accept
            // ack, so there is nothing to substitute.
            // #3744 — the owner of the creator's side is the holder of the
            // offer's token.
            RiskAccessFacet(address(this)).requireActorMayTransact(LibOfferRefund.holder(offer), pair);
            LibVaipakam.Loan storage gateLoan = s.loans[ctx.loanId];
            address acceptingParty = offer.creator == gateLoan.lender
                ? gateLoan.borrower
                : gateLoan.lender;
            // The acceptor faces the SAME rule as the creator (#3231): an
            // illiquid pair needs a standing per-pair consent armed before the
            // deal. Nothing signed at accept time substitutes for it — a
            // consent recorded in the accept transaction would otherwise skip
            // the cooldown that lets the owner notice and revoke it.
            RiskAccessFacet(address(this)).requireActorMayTransact(acceptingParty, pair);
        }
        // #2956 — the one rule every admitting path and preview reads. The
        // illiquid consent is not a term of it: `initiateLoan` has already
        // refused a loan without both parties' consent.
        if (!LibInitRiskGate.applies(ctx.lendingAssetLiquidity, ctx.collateralLiquidity)) return;
        address collateralAsset = LibVaipakam
            .storageSlot()
            .loans[ctx.loanId]
            .collateralAsset;
        LibNewLoanRisk.requireAdmissible(ctx.loanId, collateralAsset);
    }

    /**
     * @dev Records both position tokens on the loan.
     *      - Direct accept: the offer's own token becomes the creator's loan
     *        position (flipped to `LoanInitiated`); the offer is consumed by
     *        this one loan.
     *      - Match slice (`matchOverride.active`): the offer may stay open for
     *        further slices, so its own token stays the offer's and this
     *        loan's creator side gets its OWN token, minted to whoever holds
     *        the offer's token now (claim rights follow the offer NFT, as the
     *        carried-over token did). The matcher retires the offer's token
     *        when the offer ends (`retireTerminalOfferTokens`).
     *      #3205 — one position token per loan side, never shared across
     *      loans: before this, every slice of a ranged borrower request took
     *      the request's token, so the slices' borrower sides shared one NFT.
     *      The acceptor's token is always freshly minted.
     */
    function _mintCounterpartyPosition(InitCtx memory ctx) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 offerTokenId = s.offers[ctx.offerId].positionTokenId;
        bool creatorIsLender = s.offers[ctx.offerId].offerType ==
            LibVaipakam.OfferType.Lender;

        uint256 creatorTokenId;
        if (s.matchOverride.active) {
            unchecked {
                creatorTokenId = ++s.nextTokenId;
            }
            _mintPosition(
                LibPositionNFT.ownerOf(offerTokenId), creatorTokenId, ctx, creatorIsLender
            );
        } else {
            creatorTokenId = offerTokenId;
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaipakamNFTFacet.updateNFTStatus.selector,
                    creatorTokenId,
                    ctx.loanId,
                    LibVaipakam.LoanPositionStatus.LoanInitiated
                ),
                NFTStatusUpdateFailed.selector
            );
        }

        uint256 acceptorTokenId;
        unchecked {
            acceptorTokenId = ++s.nextTokenId;
        }
        // #3744 — in a match, the acceptor's side goes to the holder of the
        // matched lender offer's token (the creator still funds it).
        _mintPosition(LibOfferRefund.acceptorSideOwner(ctx.acceptor), acceptorTokenId, ctx, !creatorIsLender);

        LibVaipakam.Loan storage loan = s.loans[ctx.loanId];
        if (creatorIsLender) {
            loan.lenderTokenId = creatorTokenId;
            loan.borrowerTokenId = acceptorTokenId;
        } else {
            loan.lenderTokenId = acceptorTokenId;
            loan.borrowerTokenId = creatorTokenId;
        }
    }

    /// @dev Mint one loan-position token at `LoanInitiated` through the NFT facet.
    function _mintPosition(address to, uint256 tokenId, InitCtx memory ctx, bool isLender) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.mintNFT.selector,
                to,
                tokenId,
                ctx.offerId,
                ctx.loanId,
                isLender,
                LibVaipakam.LoanPositionStatus.LoanInitiated
            ),
            NFTMintFailed.selector
        );
    }


    /**
     * @dev Copies the full set of offer fields into a new loan. Extracted
     *      from `initiateLoan` to contain local-variable stack pressure —
     *      `forge coverage --ir-minimum` runs without the optimizer, and the
     *      in-place copy overflowed available stack slots otherwise. Logic
     *      is identical to the prior inline sequence.
     */
    function _copyOfferIntoLoan(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer,
        uint256 loanId,
        uint256 offerId,
        address acceptor,
        bool acceptorRiskAndTermsConsent,
        LibVaipakam.LiquidityStatus lendingAssetLiquidity,
        LibVaipakam.LiquidityStatus collateralLiquidity
    ) private {
        // Split across three frames so `--ir-minimum` (no optimizer) doesn't
        // pile every offer SLOAD onto a single stack frame.
        _copyFinancialFields(loan, offer, loanId, offerId);
        _copyAssetFields(
            loan,
            offer,
            acceptorRiskAndTermsConsent,
            lendingAssetLiquidity,
            collateralLiquidity
        );
        _copyPartyFields(loan, offer, acceptor);
        _snapshotLenderDiscount(loan);
        _snapshotBorrowerDiscount(loan);
        // #1808 — open the interest ledger at the start time, principal and
        // rate just written. Origination is the one place those two fields are
        // written outside `LibInterestLedger`.
        LibInterestLedger.open(LibVaipakam.storageSlot(), loan);
        // A lender-sale-vehicle accept (offer mapped to an underlying loan)
        // skips the LIF charge, so the receipt must NOT record one.
        bool isSaleVehicle = LibVaipakam.storageSlot().saleOfferToLoanId[offerId] != 0;
        _snapshotFeeBps(loan, isSaleVehicle);
        // #3722 — the borrower has now opened a loan, so it can no longer
        // bind an inviter. A sale vehicle's "borrower" opens nothing. #3744 —
        // the borrower is whoever holds the borrower side as the loan opens
        // (the borrower offer's token holder, or the acceptor's side owner),
        // not the vault that funds the collateral.
        if (!isSaleVehicle) {
            address borrowerSide = offer.offerType == LibVaipakam.OfferType.Borrower
                ? LibOfferRefund.holder(offer)
                : LibOfferRefund.acceptorSideOwner(acceptor);
            LibVaipakam.storageSlot().hasBorrowed[borrowerSide] = true;
        }
        // #3744 — the offer's keepers were chosen by its token's holder, from
        // that holder's own approved list.
        _latchOfferKeepersToLoan(loan.id, offerId, LibOfferRefund.holder(offer));
    }

    /// @dev #957 (#921 item 6) — freeze the treasury-fee + LIF BPS the loan is
    ///      originated under from the live governance knobs. Every settlement
    ///      treasury split for this loan reads `treasuryFeeBpsAtInit` (via
    ///      `LibVaipakam.effectiveTreasuryFeeBps`) instead of the live knob, so
    ///      a mid-loan retune can't change the loan's economics vs. the signed
    ///      receipt. The RESOLVED knob value is stored (`cfg*` map a 0 config
    ///      to the default), so the stored BPS is always non-zero and the `0`
    ///      sentinel unambiguously means a pre-#957 loan. Same immutable-at-init
    ///      discipline as `minHealthFactorAtInit` / `initLtvCapBpsAtInit`.
    function _snapshotFeeBps(
        LibVaipakam.Loan storage loan,
        bool isSaleVehicle
    ) private {
        loan.treasuryFeeBpsAtInit = uint16(LibVaipakam.cfgTreasuryFeeBps());
        // #3534 — the close-out settings that move money on a forced sale.
        loan.liquidationHandlingFeeBpsAtInit = uint16(LibVaipakam.cfgLiquidationHandlingFeeBps());
        loan.maxLiquidatorIncentiveBpsAtInit = uint16(LibVaipakam.cfgMaxLiquidatorIncentiveBps());
        // The 0.1% LIF is charged by `OfferAcceptFacet` ONLY on a fresh ERC-20
        // origination (inside its `assetType == ERC20` branch). Two accept
        // paths never pay it: a lender-sale-vehicle accept (Codex #989 P3 — a
        // secondary-market position transfer; the underlying loan already paid
        // its LIF), and an NFT/ERC1155 rental (Codex #989 r2 — rentals price on
        // the prepay + buffer model, not the ERC-20 LIF). Stamp the LIF receipt
        // ONLY when the fee is actually charged, so `getLoanDetails` honestly
        // reports 0 on the paths that skip it rather than a rate never applied.
        if (!isSaleVehicle && loan.assetType == LibVaipakam.AssetType.ERC20) {
            // #3649 — the rate for the loan's agreed term, in whole bps
            // rounded down; the charged amount itself is exact.
            loan.loanInitiationFeeBpsAtInit = uint16(
                LibInitiationFee.rateBpsDown(loan.durationDays)
            );
            // The term the fee pays for, counted from this start (#3649).
            loan.lifTermOrigin = loan.startTime;
            loan.lifPaidDays = uint32(loan.durationDays);
        }
    }

    /// @dev Copy the offer's per-keeper enable flags onto the new loan
    ///      (Phase 6). Iterates the offer creator's bounded approved-keepers
    ///      list (cap `MAX_APPROVED_KEEPERS` = 5) and latches any keeper
    ///      that was marked enabled on the offer into the loan's
    ///      `loanKeeperEnabled` mapping. Post-acceptance, each NFT holder
    ///      can edit their own loan-level enables via
    ///      `ProfileFacet.setLoanKeeperEnabled`. No-op for offers with no
    ///      keepers enabled — the whole function early-exits on an empty
    ///      creator whitelist.
    function _latchOfferKeepersToLoan(
        uint256 loanId,
        uint256 offerId,
        address offerHolder
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address[] storage keepers = s.approvedKeepersList[offerHolder];
        uint256 len = keepers.length;
        for (uint256 i; i < len; ) {
            address k = keepers[i];
            // #4325 — a stopped keeper is not latched onto a new loan.
            if (s.offerKeeperEnabled[offerId][k] && !s.keeperStopped[k]) {
                s.loanKeeperEnabled[loanId][k] = true;
            }
            unchecked { ++i; }
        }
    }

    /// @dev Refresh the lender's VPFI fee-discount tier record at loan
    ///      start, with no balance change: time alone can change a tier (the
    ///      minimum-stake gate passing, a day leaving the look-back), and the
    ///      record must be current when the loan begins. It writes no
    ///      per-loan anchor; each fee reads the party's effective tier at the
    ///      fee moment ({LibVPFIDiscount.lenderHoldTierDiscountBps}). Same
    ///      seam as every vault movement ({LibTierRecord}, #1820).
    function _snapshotLenderDiscount(LibVaipakam.Loan storage loan) private {
        LibTierRecord.refresh(loan.lender);
    }

    /// @dev Borrower mirror of {_snapshotLenderDiscount}.
    function _snapshotBorrowerDiscount(LibVaipakam.Loan storage loan) private {
        LibTierRecord.refresh(loan.borrower);
    }

    function _copyFinancialFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer,
        uint256 loanId,
        uint256 offerId
    ) private {
        loan.id = loanId;
        loan.offerId = offerId;
        // T-034 — startTime downsized from uint256 to uint64; explicit cast.
        // Safe through year 2554; every reader implicitly widens.
        loan.startTime = uint64(block.timestamp);
        loan.durationDays = offer.durationDays;
        // #641 / #3779 — start the interest accrual at origination, through
        // the one restart writer (nothing has accrued, so nothing is due).
        // A later partial liquidation / repay restarts THIS clock (not
        // startTime/durationDays), keeping maturity + grace intact; the
        // full-term minimum is derived from the term (#3169).
        LibInterestLedger.restartAccrual(loan, 0);
        // Range Orders Phase 1 — when matchOffers (PR3-B) is in flight,
        // the per-tx `matchOverride` slot carries the midpoint match
        // terms (amount / rate / collateral) and the matcher address.
        // Read from override; fall back to offer fields on the legacy
        // single-value path that doesn't set the override. matcher
        // also stamped here when active, recording the bot/relayer that
        // submitted the match.
        LibVaipakam.MatchOverride storage mo =
            LibVaipakam.storageSlot().matchOverride;
        // The rate agreed before the link is applied; written once, below.
        uint256 agreedRateBps;
        if (mo.active) {
            loan.principal = mo.amount;
            agreedRateBps = mo.rateBps;
            loan.collateralAmount = mo.collateralAmount;
            loan.matcher = mo.matcher;
        } else {
            // #183 (Canonical Limit-Order Phase 2) — role-aware reads
            // for direct-accept on ERC-20 lending offers. Lender offers
            // post their headline in `amountMax` (max provide) and
            // `interestRateBps` (their floor / DEX limit); borrower
            // offers post in `amount` (min need) and
            // `interestRateBpsMax` (their ceiling / DEX limit).
            // Direct-accept locks the loan at those values.
            //
            // **NFT rental exception** (PR #187 Codex P1) — NFT lender
            // offers (`assetType == ERC721/ERC1155`) carry `amount` as
            // the DAILY RENTAL FEE, not a principal headline. The
            // `_pullRentalPrepay` helper and `_applyRentalPrepayIfNft`
            // both compute `amount × durationDays` from `offer.amount`,
            // and rental accrual / deduction in RepayFacet runs off
            // `loan.principal`. Using `offer.amountMax` here would
            // corrupt rental accounting if a future create-offer path
            // ever set `amountMax != amount` for an NFT offer. NFT
            // rentals stay structurally single-value, so reading
            // `amount` for both fields keeps the role-aware mapping
            // safe for the ERC-20 case while preserving NFT semantics.
            // See docs/DesignsAndPlans/CanonicalLimitOrderPhase2Design.md
            // §3 for the ERC-20 convention.
            bool isERC20 = offer.assetType == LibVaipakam.AssetType.ERC20;
            bool isLender = offer.offerType == LibVaipakam.OfferType.Lender;
            // #951 v2 (Codex #959) — for a lender-sale vehicle, snapshot the LIVE
            // linked loan's principal into the temp loan (and thus the permanent
            // LoanInitiated / LoanInitiatedDetails events, which read it back),
            // NOT the stale `offer.amount`. The accept funds `effectivePrincipal`
            // from the same live loan, so the temp loan + events agree with the
            // funded amount even if the principal drifted since listing. The temp
            // loan is discarded at completeLoanSale, but its events are permanent.
            uint256 saleLoanId = LibVaipakam.storageSlot().saleOfferToLoanId[offerId];
            loan.principal = saleLoanId != 0
                ? LibVaipakam.storageSlot().loans[saleLoanId].principal
                : (isERC20
                    ? (isLender ? offer.amountMax : offer.amount)
                    : offer.amount);
            agreedRateBps = isERC20
                ? (isLender ? offer.interestRateBps : offer.interestRateBpsMax)
                : offer.interestRateBps;
            loan.collateralAmount = offer.collateralAmount;
            // matcher stamped by the legacy `_acceptOffer` post-init
            // hook (already in PR3-A).
        }
        // #3635 A / #3713 — the rate through its one host: a direct accept of
        // a rate-linked offer opens at the offer's effective endpoint, a match
        // keeps its rate, and a taker step is band-checked on the actual rate
        // with its acknowledgement.
        (loan.interestRateBps, loan.rateFromLink) =
            RateLinkFacet(address(this)).originationRate(offerId, agreedRateBps);
    }

    function _copyAssetFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer,
        bool acceptorRiskAndTermsConsent,
        LibVaipakam.LiquidityStatus lendingAssetLiquidity,
        LibVaipakam.LiquidityStatus collateralLiquidity
    ) private {
        // Split further: each half stays below --ir-minimum's stack budget.
        _copyPrincipalAssetFields(
            loan,
            offer,
            lendingAssetLiquidity,
            collateralLiquidity
        );
        _copyCollateralAssetFields(loan, offer, acceptorRiskAndTermsConsent);
    }

    function _copyPrincipalAssetFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer,
        LibVaipakam.LiquidityStatus lendingAssetLiquidity,
        LibVaipakam.LiquidityStatus collateralLiquidity
    ) private {
        loan.principalAsset = offer.lendingAsset;
        loan.collateralAsset = offer.collateralAsset;
        loan.tokenId = offer.tokenId;
        loan.quantity = offer.quantity;
        loan.assetType = offer.assetType;
        LibLifecycle.initialize(loan);
        loan.principalLiquidity = lendingAssetLiquidity;
        loan.collateralLiquidity = collateralLiquidity;
        loan.useFullTermInterest = offer.useFullTermInterest;
        loan.prepayAsset = offer.prepayAsset;
        // Snapshot the lender-opt-in flag for borrower-initiated partial
        // repayment. Carried verbatim from the offer; immutable for the
        // loan's lifetime regardless of any later offer-level change
        // (offers can't be edited post-create, but this matches the
        // snapshot-and-lock pattern used for fallback consent / split
        // bps elsewhere on this struct). Read by
        // {RepayFacet.repayPartial} as the sole gate on partial repay
        // authorisation; default false reverts the call with
        // {PartialRepayNotAllowed}.
        loan.allowsPartialRepay = offer.allowsPartialRepay;
        // T-086 step 4 — snapshot the lender's prepay-listing consent
        // onto the loan. Borrower's step-6 `postPrepayListing` reads
        // THIS field; offer-level changes can't affect a loan once
        // initialized. Default `false` = (step-6) facet hard-reverts
        // on `postPrepayListing` for the loan.
        loan.allowsPrepayListing = offer.allowsPrepayListing;
        // T-034 — snapshot the lender's chosen Periodic Interest Payment
        // cadence onto the loan, verbatim, so the loan's terms are immutable
        // for its lifetime. The cadence rule admitted it when the offer was
        // posted, and `_finalizeLoanCreation` re-admits it on the loan's own
        // terms before the loan is indexed (#3025).
        // `lastPeriodicInterestSettledAt` initialised to the loan's
        // start time so the first checkpoint lands exactly
        // `intervalDays(cadence)` later.
        loan.periodicInterestCadence = offer.periodicInterestCadence;
        loan.lastPeriodicInterestSettledAt = uint64(block.timestamp);
        // Snapshot the effective fallback-path split right now so any future
        // governance change via `ConfigFacet.setFallbackSplit` applies
        // prospectively — dual-consent at offer creation guarantees both
        // parties agreed to these specific splits.
        loan.fallbackLenderBonusBpsAtInit = uint16(LibVaipakam.cfgFallbackLenderBonusBps());
        loan.fallbackTreasuryBpsAtInit = uint16(LibVaipakam.cfgFallbackTreasuryBps());
        // #394 Lever A (Codex #647 P1 + round-2 P2) — snapshot the admission
        // HF floor THIS loan is actually gated at, so every post-admission HF
        // check keeps that floor and a later `setMinHealthFactor` retune is
        // prospective only. BRANCH-AWARE: it must mirror `LibNewLoanRisk.requireAdmissible`
        // exactly — the depth-tiered regime admits at `HF_LIQUIDATION_THRESHOLD`
        // (1e18), only the non-tiered regime uses the tunable `minHealthFactor()`
        // knob. Snapshotting the non-tiered knob for a tiered loan would saddle
        // it with a stricter post-admission floor than it was born under. Fits
        // uint64 (ceiling 2e18).
        loan.minHealthFactorAtInit = uint64(
            LibVaipakam.admissionHealthFactorFloor()
        );
        // Snapshot the effective per-tier LIQUIDATION threshold (PR2 of
        // internal-match work, 2026-05-14). Replaces the retired
        // per-asset `RiskParams.liqThresholdBps`. Read by
        // `RiskFacet.calculateHealthFactor` /
        // `isCollateralValueCollapsed` / `PartialWithdrawalFacet` for
        // the loan's entire lifetime. Snapshot semantics mirror the
        // fallback split above — any subsequent admin tune via
        // `ConfigFacet.setTierLiquidationLtvBps` applies prospectively
        // only. Illiquid collateral leaves the field at 0 (the HF
        // consumers revert `IlliquidLoanNoRiskMath` upstream so the
        // zero never reaches math). When the asset IS liquid but the
        // depth-tier classifier returns 0 (e.g. test envs where pool
        // depth isn't simulated), `cfgTierLiquidationLtvBps(0)`
        // already returns the conservative Tier-3 default — no
        // further fallback needed here.
        if (collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid) {
            // Low-level staticcall + fallback so the snapshot stays
            // operational on test diamonds that don't cut
            // `getEffectiveLiquidityTier` into their oracle surface.
            // Failure ⇒ treat as tier 0 (unclassified); the
            // `cfgTierLiquidationLtvBps(0)` helper returns the
            // conservative Tier-3 default anyway. A read that ran short of
            // gas reverts by name instead, so the caller's gas limit cannot
            // pick the tier stamped on the loan (#3504).
            (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
                abi.encodeWithSelector(
                    OracleFacet.getEffectiveLiquidityTier.selector,
                    loan.collateralAsset
                )
            );
            uint8 effTier = ok ? abi.decode(ret, (uint8)) : 0;
            loan.liquidationLtvBpsAtInit = uint16(LibVaipakam.cfgTierLiquidationLtvBps(effTier));
            // #394 Lever A (Codex #647 round-3 P1) — snapshot the EFFECTIVE
            // init-LTV cap this loan is admitted under, identical to the
            // `LibNewLoanRisk.requireAdmissible` gate: depth-tiered ⇒ min(per-asset cap,
            // tier cap); non-tiered ⇒ the per-asset cap. Post-admission
            // withdrawal / cure enforce this snapshot so the tier buffer can't
            // be shed later (the branch-aware HF snapshot alone doesn't bound LTV).
            // #3685 — the same host the admission gate read, so the stamp and
            // the gate cannot differ; it also records the collateral's
            // concentration level at opening (a loan opened at Caution or
            // above is not eligible for the shortfall reserve).
            (uint256 assetCap,, uint8 level,) =
                CollateralConcentrationFacet(address(this)).newLoanInitLtvCapBps(loan.collateralAsset);
            loan.initLtvCapBpsAtInit = uint16(assetCap);
            if (level != 0) LibVaipakam.storageSlot().loanConcentrationAtInit[loan.id] = level;
            _snapshotLiqDiscount(loan);
        }
    }

    /// @dev #910 / #3351 — stamp the discounted liquidation's tier and
    ///      discount for this loan's whole life. The tier is the lower of
    ///      the collateral's CLOSE-OUT depth tier and its keeper tier. The
    ///      close-out read credits each pool's window-mean depth at the feed
    ///      price and runs no check against the pool's current price, so a
    ///      price pushed or depth pulled in the accept's own block cannot
    ///      lower it (the admission read above can drop a pool whose price
    ///      was pushed, and a lower tier is a WIDER discount). A tier of 0
    ///      (no probe passes at close-out) stamps nothing, and the
    ///      discounted route refuses such a loan: it closes that one route
    ///      and never widens a discount.
    ///
    ///      The read is a plain call, so a revert inside it reverts the
    ///      accept. It is deliberately NOT a swallowed staticcall: the read
    ///      searches every pool, and a swallowed out-of-gas would let a
    ///      caller's gas limit decide the stamp (a tight limit stamping 0
    ///      would close the route for the loan's whole life), and would
    ///      leave the accept only 1/64 of its gas for everything after the
    ///      failed call, which makes gas estimation unreliable.
    function _snapshotLiqDiscount(LibVaipakam.Loan storage loan) private {
        uint8 tier = OracleFacet(address(this)).getCloseOutLiquidityTier(loan.collateralAsset);
        if (tier == 0) return;
        uint8 keeperTier = LibVaipakam.effectiveKeeperTier(loan.collateralAsset);
        if (keeperTier < tier) tier = keeperTier;
        loan.liqDiscountTierAtInit = tier;
        loan.liqDiscountBpsAtInit = LibVaipakam.effectiveTierLiqDiscountBps(tier);
    }

    function _copyCollateralAssetFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer,
        bool acceptorRiskAndTermsConsent
    ) private {
        loan.riskAndTermsConsentFromBoth =
            acceptorRiskAndTermsConsent && offer.creatorRiskAndTermsConsent;
        loan.collateralAssetType = offer.collateralAssetType;
        loan.collateralTokenId = offer.collateralTokenId;
        loan.collateralQuantity = offer.collateralQuantity;
        // Phase 6: no per-side keeper bool to mirror anymore. Offer-level
        // keeper enables latch into loan-level via _latchOfferKeepersToLoan
        // inside the full _copyOfferIntoLoan pipeline below.
    }

    function _copyPartyFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer storage offer,
        address acceptor
    ) private {
        if (offer.offerType == LibVaipakam.OfferType.Lender) {
            loan.lender = offer.creator;
            loan.borrower = acceptor;
        } else {
            loan.lender = acceptor;
            loan.borrower = offer.creator;
        }
    }

    /**
     * @notice Gets details of a loan.
     * @dev View function for off-chain queries.
     * @param loanId The loan ID.
     * @return loan The Loan struct.
     */
    function getLoanDetails(
        uint256 loanId
    ) external view returns (LibVaipakam.Loan memory loan) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return s.loans[loanId];
    }

    /**
     * @notice Returns whether both counterparties latched the combined
     *         abnormal-market + illiquid-assets fallback consent for
     *         this loan. The docs mandate this consent on every offer
     *         create/accept, so for any successfully-initiated loan this
     *         flag is effectively always true and is informational — it
     *         records what both parties acknowledged, not the default
     *         settlement route. Liquid-collateral loans still DEX-
     *         liquidate when live liquidity is healthy; the full-
     *         collateral-transfer fallback only fires from swap revert or
     *         from the illiquid-asset branch. What this flag does
     *         gate at initiation is acceptance of illiquid legs (and the
     *         paired LTV/HF skip for those legs).
     * @dev Latched at initiation time from
     *      `offer.creatorRiskAndTermsConsent && acceptorRiskAndTermsConsent`; see
     *      docs/WebsiteReadme.md §"Offer and acceptance risk warnings"
     *      and README.md §"Liquidity & Asset Classification".
     * @param loanId The loan ID.
     * @return bothPartyConsent True iff the combined fallback consent was
     *         latched from both counterparties.
     */
    function getLoanConsents(
        uint256 loanId
    ) external view returns (bool bothPartyConsent) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return s.loans[loanId].riskAndTermsConsentFromBoth;
    }
}
