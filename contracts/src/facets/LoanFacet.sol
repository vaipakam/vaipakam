// src/facets/LoanFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPositionTokenId} from "../libraries/LibPositionTokenId.sol";
import {LibCarried} from "../libraries/LibCarried.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibOfferRefund} from "../libraries/LibOfferRefund.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {RiskAccessFacet} from "./RiskAccessFacet.sol";
import {LibInitRiskGate} from "../libraries/LibInitRiskGate.sol";
import {LibNewLoanRisk} from "../libraries/LibNewLoanRisk.sol";
import {LibCollateralStamp} from "../libraries/LibCollateralStamp.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibRentLien} from "../libraries/LibRentLien.sol";
import {LibTierRecord} from "../libraries/LibTierRecord.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {CollateralConcentrationFacet} from "./CollateralConcentrationFacet.sol";
import {CadenceAdmissionFacet} from "./CadenceAdmissionFacet.sol";
import {RateLinkFacet} from "./RateLinkFacet.sol";
import {LoanOpenRecordFacet} from "./LoanOpenRecordFacet.sol";
import {BasketLoanFacet} from "./BasketLoanFacet.sol";
import {LibOfferPriceGuard} from "../libraries/LibOfferPriceGuard.sol";


/**
 * @title LoanFacet
 * @author Vaipakam Developer Team
 * @notice Loan initiation and read-side queries for
 *         Vaipakam: fixed-rate, fixed-term lending and borrowing between users' own vaults.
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
        // #3851 — where the loan came from and its reference
        // ({LibVaipakam.LoanSource}): a loan opened from an offer that was
        // never stored carries offer id 0, so this names its origin.
        LibVaipakam.LoanSource sourceKind;
        bytes32 sourceRef;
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
     * @param offer The accepted offer as a value (#3851): the stored record
     *        the accept read once, carried whole to loan creation.
     * @param acceptor The acceptor address (borrower or lender depending on offerType).
     * @param acceptorRiskAndTermsConsent Acceptor's mandatory consent to the
     *        combined abnormal-market + illiquid-assets fallback terms
     *        (docs/WebsiteReadme.md §"Offer and acceptance risk warnings",
     *        README.md §"Liquidity & Asset Classification"). Required on
     *        every accept regardless of leg liquidity; AND-combined with
     *        offer.creatorRiskAndTermsConsent and latched into the resulting
     *        loan as {Loan.riskAndTermsConsentFromBoth}, which gates the
     *        illiquid-path and the default fallback behavior.
     * @param fill The fill's agreed figures, carried by the accept (#3851):
     *        a match's amount, rate, collateral, matcher and lender offer,
     *        or the empty direct value. Its `chargeLoanId` and `integrator`
     *        are what the accept's initiation-fee charge settled: the loan id
     *        its events named,
     *        which must be this loan, and the integrator recorded on it; zero
     *        when no fee was charged.
     * @return loanId The new loan ID.
     */
    function initiateLoan(
        LibVaipakam.Offer calldata offer,
        address acceptor,
        bool acceptorRiskAndTermsConsent,
        LibCarried.Fill calldata fill
    ) external whenNotPaused returns (uint256 loanId) {
        if (msg.sender != address(this))
            revert UnauthorizedCrossFacetCall(); // Only via Diamond

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // #3851 — the offer arrives as a value from the accept that read it.
        uint256 offerId = offer.id;
        // #951 v2 (Codex #959) — reject a cancelled offer (defense-in-depth; the
        // accept path already screens `offerCancelled`, but initiateLoan is the
        // load-bearing loan-creation chokepoint).
        // #3851 — id 0 is a side built in the call (the accept refuses it
        // outside a match): it has no record, so no row keyed by its id is
        // read for it here or below. A value with no creator is no offer at
        // all (an id that was never written reads back empty), so it is
        // refused as one before anything else reads it.
        if (
            offer.creator == address(0) || offer.accepted
                || (offerId != 0 && s.offerCancelled[offerId])
        ) revert InvalidOffer();
        // Protected account mode — a locked or retired account takes no new
        // position on either side, whichever route opens the loan.
        LibProtectedAccount.requireCanOpen(offer.creator);
        LibProtectedAccount.requireCanOpen(acceptor);
        // #3744 — the offer's position token decides who takes the loan
        // position, so its holder at the fill is a party too: the same
        // screens apply to it as to the creator whose escrow funds the loan.
        address offerHolder = LibOfferRefund.holderOfValue(offer);
        if (offerHolder != offer.creator) LibProtectedAccount.requireCanOpen(offerHolder);
        // In a match the acceptor's side belongs to the holder of the matched
        // lender offer's token: screened the same way, and never the same
        // owner as the other side.
        address acceptorOwner = LibOfferRefund.acceptorSideOwner(acceptor, fill.lenderOfferId);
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
        bool isLenderSaleVehicle = offerId != 0 && s.saleOfferToLoanId[offerId] != 0;
        // #3683 — whatever route opened it, a new loan never lends a token
        // priced by an exchange rate. A sale vehicle carries an existing
        // loan's principal, which this rule already admitted.
        if (!isLenderSaleVehicle && offer.assetType == LibVaipakam.AssetType.ERC20) {
            LibPriceGuard.requireNotRatePricedLending(offer.lendingAsset);
        }
        // PLT-110 — and both sides of a new loan are the kinds they are
        // stated to be. Every route opens here, one that never posted an offer (an
        // Auto-lend slot's fill, an instant borrow, a rate auction) included.
        // A sale vehicle opens no loan, so a lender's exit is never refused
        // for it. A basket's own legs are asked where they are admitted.
        if (!isLenderSaleVehicle) {
            LibLoanCollateral.Single memory coll = LibLoanCollateral.openingFieldsCd(offer);
            LibAssetKind.requireSides(
                offer.assetType, offer.lendingAsset, coll.assetType, coll.asset, offer.prepayAsset
            );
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
            LibCompliance.enforceCountryAndKyc(address(this), acceptor, currentBorrower, linked);
        }

        LibVaipakam.LiquidityStatus lendingAssetLiquidity = OracleFacet(
            address(this)
        ).checkLiquidity(offer.lendingAsset);
        // #2949 — a rental carries no collateral leg, so there is no asset to
        // price: Illiquid, as at create. Its acknowledged-illiquid identity is
        // then `address(0)`, the empty leg itself, so no acceptor has to name
        // an asset the rental never uses.
        // #4537 — whether the accepted offer holds a basket, read from the
        // offer's own leg record, never from the caller. Each leg's liquidity
        // is read by the basket host instead.
        bool basket = LibLoanCollateral.isBasketCd(offer);
        LibVaipakam.LiquidityStatus collateralLiquidity =
            offer.assetType == LibVaipakam.AssetType.ERC20 && !basket
                ? OracleFacet(address(this)).checkLiquidity(LibLoanCollateral.assetCd(offer))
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
        // #3851 — a never-stored offer has id 0: no id-keyed row is written
        // for it (the 0 row stays empty for every reader).
        if (offerId != 0) s.offerIdToLoanId[offerId] = loanId;

        // Pack call-site parameters into a struct so the downstream helper
        // takes one arg instead of six — keeps stack pressure manageable
        // under `forge coverage --ir-minimum` (optimizer off).
        uint256 healthFactorAtInit = _finalizeLoanCreation(InitCtx({
            loanId: loanId,
            offerId: offerId,
            acceptor: acceptor,
            acceptorRiskAndTermsConsent: acceptorRiskAndTermsConsent,
            lendingAssetLiquidity: lendingAssetLiquidity,
            collateralLiquidity: collateralLiquidity,
            isLenderSaleVehicle: isLenderSaleVehicle,
            fill: fill,
            offerHolder: offerHolder,
            basket: basket
        }), offer);

        // Phase-2 reward accrual hook (docs/TokenomicsTechSpec.md §4): the
        // loan's reward entries are registered by the opening record's host
        // (LoanOpenRecordFacet.recordLoanOpened, #4537 moved it there for
        // EIP-170 room), which a lender-sale vehicle never reaches.

        // #1503 item 26 — the lender-sale vehicle announces NOTHING here.
        // `LoanInitiated`(+Details) is what indexers build `loans` rows from,
        // and a row for the transitional vehicle is a phantom loan the UX
        // says is never visible — marked repaid moments later with no story
        // a consumer can use to discard it. The sale is fully narrated by
        // the offer-side events plus `LoanSaleOfferLinked` (listing) and
        // `LoanSaleCompleted` (settlement), which carry the REAL loan id.
        if (!isLenderSaleVehicle) {
            // The opening record (the `LoanInitiated` event and its
            // `LoanInitiatedDetails` companion, the rate warnings, the
            // integrator's record) is stated by its own host (#3851), from
            // the fill's charge and the health factor the opening gate
            // computed.
            LibFacet.crossFacetCall(
                abi.encodeCall(
                    LoanOpenRecordFacet.recordLoanOpened,
                    (
                        loanId,
                        LibCarried.OpenRecord({
                            chargeLoanId: fill.chargeLoanId,
                            integrator: fill.integrator,
                            healthFactorAtInit: healthFactorAtInit,
                            sourceKind: fill.sourceKind,
                            // A direct accept names the offer it accepted.
                            sourceRef: fill.sourceKind == LibVaipakam.LoanSource.Accept
                                ? bytes32(offerId)
                                : fill.sourceRef
                        })
                    )
                ),
                OpenedLoanRecordFailed.selector
            );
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
        // Only ERC-20 loans take a collateral lien; a rental's prepaid rent
        // and buffer take the loan's rent lien ({LibRentLien}).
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
        // #4537 — a basket's one lien over every leg was taken by the basket
        // host ({BasketLoanFacet.openBasketCollateral}), before its gate and
        // before the position tokens; part B states its loan to the vault
        // now, once both tokens exist, as a single lien's opening does.
        if (basket) {
            LibEncumbrance.stateBasketTerms(loanId);
        } else if (!offer.refinanceCarryOver) {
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
        // A basket loan takes no auto-refinance default (refinance is not a
        // basket route, #4537): its `collateralLiquidity` here is Illiquid.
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

    struct InitCtx {
        uint256 loanId;
        uint256 offerId;
        address acceptor;
        bool acceptorRiskAndTermsConsent;
        LibVaipakam.LiquidityStatus lendingAssetLiquidity;
        LibVaipakam.LiquidityStatus collateralLiquidity;
        bool isLenderSaleVehicle;
        LibCarried.Fill fill;
        /// The holder of the offer's position token as the loan opens
        /// ({LibOfferRefund.holderOf}), read once.
        address offerHolder;
        /// #4537 — the accepted offer holds a basket (its own leg record).
        bool basket;
    }

    /**
     * @dev Writes the loan struct, runs LTV/HF gates, updates the creator's
     *      position NFT, mints the acceptor's NFT, and stores both token IDs.
     *      Extracted from `initiateLoan` to split local-variable stack usage
     *      across two frames — required for `forge coverage --ir-minimum`.
     */
    function _finalizeLoanCreation(InitCtx memory ctx, LibVaipakam.Offer calldata offer)
        private
        returns (uint256 healthFactorAtInit)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _copyOfferIntoLoan(s.loans[ctx.loanId], offer, ctx);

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
        // #4537 — a basket's cadence is admitted per leg by the basket host.
        if (!ctx.isLenderSaleVehicle && !ctx.basket) {
            CadenceAdmissionFacet(address(this)).requireOriginationCadenceAdmitted(
                LibCarried.CadenceTerms({
                    lendingAsset: offer.lendingAsset,
                    assetType: offer.assetType,
                    collateralAsset: LibLoanCollateral.assetCd(offer),
                    collateralAssetType: LibLoanCollateral.assetTypeCd(offer),
                    durationDays: offer.durationDays,
                    cadence: offer.periodicInterestCadence,
                    principal: s.loans[ctx.loanId].principal
                })
            );
        }

        // #3358 — the maker's price-move guard: a guarded offer refuses the
        // fill when its pair moved past the creator's limit or is not calm.
        // In a match the loan is created from the borrower offer, and the
        // lender offer (the other maker) is carried in the fill (`lenderOfferId`)
        // on a match, so both makers are covered.
        // Asked only when one of them carries a guard, so an unguarded fill
        // (the default) pays for no self-call.
        LibOfferPriceGuard.requireClear(
            s, ctx.offerId, ctx.fill.lenderOfferId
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

        _applyRentalPrepayIfNft(ctx.loanId, offer);
        // The participants' gates run for every loan, single or basket, before
        // its collateral opens (#4537 Codex #4563): the acceptor's
        // acknowledged-illiquid identities and both parties' risk access, the
        // latter once per collateral asset the loan opens with.
        _requireParticipantGates(ctx, offer);
        // #4537 — a basket opens through its own host: the leg record, the one
        // lien over every leg, the basket's opening limit and health factor,
        // the exposure room and the cadence per leg. Nothing is skipped.
        healthFactorAtInit = ctx.basket
            ? abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(BasketLoanFacet.openBasketCollateral, (ctx.loanId, ctx.offerId)),
                    BasketOpenFailed.selector
                ),
                (uint256)
            )
            : _maybeRunInitialRiskGates(ctx);
        _mintCounterpartyPosition(ctx, offer.positionTokenId, offer.offerType == LibVaipakam.OfferType.Lender);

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
    function _applyRentalPrepayIfNft(uint256 loanId, LibVaipakam.Offer calldata offer) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (offer.assetType == LibVaipakam.AssetType.ERC20) return;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 prepayAmount = offer.amount * offer.durationDays;
        // #1193 (Pass-2 D3) — record the ABSOLUTE buffer from the offer's
        // create-time BPS snapshot so `loan.bufferAmount` equals what the accept
        // pull actually vaulted, and the #1004 late-fee clamp
        // (`calculateRentalLateFee` reads `loan.bufferAmount`) stays funded even
        // after a `cfgRentalBufferBps()` retune.
        uint256 buffer = (prepayAmount * LibVaipakam.rentalBufferBpsFrom(offer.rentalBufferBpsAtCreate)) /
            LibVaipakam.BASIS_POINTS;
        loan.prepayAmount = prepayAmount;
        loan.bufferAmount = buffer;
        loan.lastDeductTime = block.timestamp;
        // The prepaid rent sits in the renter's own vault from here on under
        // the loan's lien. A lender-sale vehicle set nothing aside.
        if (s.saleOfferToLoanId[offer.id] == 0) LibRentLien.set(loanId, prepayAmount + buffer);
    }

    /**
     * @dev The participants' gates, for every loan (single or basket) before
     *      its collateral opens: the acceptor's acknowledged-illiquid
     *      identities, then (gate on, direct accept) both parties' risk access
     *      for every pair the loan opens, one per collateral asset. A lender
     *      sale vehicle gates only its buyer, against the linked loan's pair.
     *      The keeper match asks each creator at the matcher instead.
     */
    function _requireParticipantGates(InitCtx memory ctx, LibVaipakam.Offer calldata offer) private view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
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
            // A basket has no single collateral identity to acknowledge: each
            // leg is admitted only when guard-priced (BasketFacet), so no
            // illiquid leg can open.
            if (
                !ctx.basket &&
                ctx.collateralLiquidity == LibVaipakam.LiquidityStatus.Illiquid &&
                s.acceptAckIlliquidColl != LibLoanCollateral.assetCd(offer)
            ) {
                revert IlliquidAssetNotAcknowledged(LibLoanCollateral.assetCd(offer));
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
                        collAsset: LibLoanCollateral.asset(soldLoan),
                        collType: LibLoanCollateral.assetType(soldLoan),
                        collTokenId: LibLoanCollateral.tokenId(soldLoan),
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
            // The pair as loan creation just copied it from the offer; a
            // basket's pairs are the lending asset with each leg it opens
            // (#4537): the same rule asked once per collateral asset, so a
            // basket can never open on a pair a party may not enter.
            LibVaipakam.Loan storage pl = s.loans[ctx.loanId];
            address acceptingParty = offer.creator == pl.lender ? pl.borrower : pl.lender;
            LibRiskAccess.PairId memory pair = LibRiskAccess.PairId({
                lendAsset: pl.principalAsset,
                lendType: pl.assetType,
                lendTokenId: pl.tokenId,
                collAsset: address(0),
                collType: LibVaipakam.AssetType.ERC20,
                collTokenId: 0,
                prepayAsset: pl.prepayAsset
            });
            address[] memory collAssets;
            if (ctx.basket) {
                collAssets = BasketLoanFacet(address(this)).basketLegAssets(ctx.offerId);
            } else {
                collAssets = new address[](1);
                collAssets[0] = LibLoanCollateral.asset(pl);
                pair.collType = LibLoanCollateral.assetType(pl);
                pair.collTokenId = LibLoanCollateral.tokenId(pl);
            }
            for (uint256 i; i < collAssets.length; ++i) {
                pair.collAsset = collAssets[i];
                // (Codex #729 r3) Re-gate the offer CREATOR against the LIVE
                // tier/consent state: the create-time snapshot goes stale (the
                // gate may have flipped on after create, or the creator may
                // since have down-tiered, revoked the pair consent, or gone
                // stale after a terms bump). Standing consent only. #3744 —
                // the owner of the creator's side is the holder of the offer's
                // token.
                RiskAccessFacet(address(this)).requireActorMayTransact(ctx.offerHolder, pair);
                // The acceptor faces the SAME rule as the creator (#3231): an
                // illiquid pair needs a standing per-pair consent armed before
                // the deal; nothing signed at accept time substitutes for it.
                RiskAccessFacet(address(this)).requireActorMayTransact(acceptingParty, pair);
            }
        }
    }

    /**
     * @dev LTV/HF gating of a single-collateral loan, skipped for lender-sale
     *      vehicles and, by the one rule {LibInitRiskGate.applies}, for any
     *      pair that is not liquid on both legs (admitted on the illiquid
     *      consent every loan carries instead, #2956). A basket's opening
     *      health factor is its host's. Split out so the caller's stack frame
     *      doesn't carry these locals.
     */
    function _maybeRunInitialRiskGates(InitCtx memory ctx) private view returns (uint256 healthFactorAtInit) {
        if (ctx.isLenderSaleVehicle) return 0;
        // #2956 — the one rule every admitting path and preview reads. The
        // illiquid consent is not a term of it: `initiateLoan` has already
        // refused a loan without both parties' consent.
        if (!LibInitRiskGate.applies(ctx.lendingAssetLiquidity, ctx.collateralLiquidity)) return 0;
        address collateralAsset = LibLoanCollateral.asset(LibVaipakam
            .storageSlot()
            .loans[ctx.loanId]);
        // The figure the floor was checked against is the loan's opening
        // health factor (#3851): the opening record states it, never priced
        // again.
        healthFactorAtInit = LibNewLoanRisk.requireAdmissible(ctx.loanId, collateralAsset);
    }

    /**
     * @dev Records both position tokens on the loan.
     *      - Direct accept: the offer's own token becomes the creator's loan
     *        position (flipped to `LoanInitiated`); the offer is consumed by
     *        this one loan.
     *      - Match slice (`fill.isMatch`): the offer may stay open for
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
    function _mintCounterpartyPosition(InitCtx memory ctx, uint256 offerTokenId, bool creatorIsLender) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        uint256 creatorTokenId;
        // #3851 — a side built in the call has no offer token: its loan token
        // is minted fresh to its creator, as a match's is to the offer
        // token's holder.
        if (ctx.fill.isMatch || offerTokenId == 0) {
            creatorTokenId = LibPositionTokenId.next(s);
            _mintPosition(
                offerTokenId == 0 ? ctx.offerHolder : LibPositionNFT.ownerOf(offerTokenId),
                creatorTokenId,
                ctx,
                creatorIsLender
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
        acceptorTokenId = LibPositionTokenId.next(s);
        // #3744 — in a match, the acceptor's side goes to the holder of the
        // matched lender offer's token (the creator still funds it).
        _mintPosition(LibOfferRefund.acceptorSideOwner(ctx.acceptor, ctx.fill.lenderOfferId), acceptorTokenId, ctx, !creatorIsLender);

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
        LibVaipakam.Offer calldata offer,
        InitCtx memory ctx
    ) private {
        uint256 offerId = ctx.offerId;
        // Split across three frames so `--ir-minimum` (no optimizer) doesn't
        // pile every offer SLOAD onto a single stack frame.
        _copyFinancialFields(loan, offer, ctx.loanId, offerId, ctx.fill);
        _copyAssetFields(
            loan,
            offer,
            ctx.acceptorRiskAndTermsConsent,
            ctx.lendingAssetLiquidity
        );
        // The collateral's risk stamps (liquidation loan-to-value, opening
        // cap, concentration level, discounted-liquidation tier) through the
        // one rule the collateral swap re-stamps with (#4191), so the two
        // cannot differ. Each is immutable for the loan's life on this
        // collateral; a later admin retune applies to new loans only. #4475 —
        // taken inside the borrower's bound ({_stampBound}).
        // #4537 — a basket loan's limits are per leg (the caps its host
        // stamps on each leg), not one asset's tier stamps.
        if (!ctx.basket) LibCollateralStamp.stamp(loan, ctx.collateralLiquidity, true, _stampBound(offer, ctx));
        _copyPartyFields(loan, offer, ctx.acceptor);
        _snapshotLenderDiscount(loan);
        _snapshotBorrowerDiscount(loan);
        // #1808 — open the interest ledger at the start time, principal and
        // rate just written. Origination is the one place those two fields are
        // written outside `LibInterestLedger`.
        LibInterestLedger.open(LibVaipakam.storageSlot(), loan);
        // A lender-sale-vehicle accept (offer mapped to an underlying loan)
        // skips the LIF charge, so the receipt must NOT record one.
        bool isSaleVehicle = ctx.isLenderSaleVehicle;
        _snapshotFeeBps(loan, isSaleVehicle);
        // #3722 — the borrower has now opened a loan, so it can no longer
        // bind an inviter. A sale vehicle's "borrower" opens nothing. #3744 —
        // the borrower is whoever holds the borrower side as the loan opens
        // (the borrower offer's token holder, or the acceptor's side owner),
        // not the vault that funds the collateral.
        if (!isSaleVehicle) {
            address borrowerSide = offer.offerType == LibVaipakam.OfferType.Borrower
                ? ctx.offerHolder
                : LibOfferRefund.acceptorSideOwner(ctx.acceptor, ctx.fill.lenderOfferId);
            LibVaipakam.storageSlot().hasBorrowed[borrowerSide] = true;
        }
        // #3744 — the offer's keepers were chosen by its token's holder, from
        // that holder's own approved list.
        if (offerId != 0) _latchOfferKeepersToLoan(loan.id, offerId, ctx.offerHolder);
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
    ///      list (bounded by `MAX_KEEPER_LIST_ENTRIES`) and latches any keeper
    ///      that was marked enabled on the offer into the loan's
    ///      `loanKeeperEnabled` mapping. Post-acceptance, each NFT holder
    ///      can edit their own loan-level enables via
    ///      `ProfileFacet.setLoanKeeperEnabled`. A stopped keeper (#4325) is
    ///      never latched. The loop runs on ProfileFacet
    ///      (`latchOfferKeepersToLoan`).
    function _latchOfferKeepersToLoan(
        uint256 loanId,
        uint256 offerId,
        address offerHolder
    ) private {
        // #4325 — hosted on ProfileFacet (beside the keeper lists and the
        // stop list) so LoanFacet keeps its EIP-170 room.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                ProfileFacet.latchOfferKeepersToLoan.selector, loanId, offerId, offerHolder
            ),
            KeeperLatchFailed.selector
        );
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
        LibVaipakam.Offer calldata offer,
        uint256 loanId,
        uint256 offerId,
        LibCarried.Fill memory fill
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
        // Range Orders Phase 1 — a match carries its agreed terms
        // (amount / rate / collateral) and the matcher in the fill (#3851:
        // a value, no longer a stored record). A direct accept carries an
        // empty fill and takes the offer's own fields. The matcher is
        // stamped here on a match, recording who submitted it.
        // The rate agreed before the link is applied; written once, below.
        uint256 agreedRateBps;
        // The sale link this offer opens a lender-sale vehicle for (0 = none).
        uint256 saleLoanId = offerId == 0 ? 0 : LibVaipakam.storageSlot().saleOfferToLoanId[offerId];
        if (fill.isMatch) {
            loan.principal = fill.amount;
            agreedRateBps = fill.rateBps;
            loan.collateralAmount = fill.collateralAmount;
            loan.matcher = fill.matcher;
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
            loan.principal = saleLoanId != 0
                ? LibVaipakam.storageSlot().loans[saleLoanId].principal
                : (isERC20
                    ? (isLender ? offer.amountMax : offer.amount)
                    : offer.amount);
            agreedRateBps = isERC20
                ? (isLender ? offer.interestRateBps : offer.interestRateBpsMax)
                : offer.interestRateBps;
            loan.collateralAmount = LibLoanCollateral.openingFieldsCd(offer).amount;
            // matcher stamped by the legacy `_acceptOffer` post-init
            // hook (already in PR3-A).
        }
        // #3635 A / #3713 — the rate through its one host: a direct accept of
        // a rate-linked offer opens at the offer's effective endpoint, a match
        // keeps its rate, and a taker step is band-checked on the actual rate
        // with its acknowledgement.
        (loan.interestRateBps, loan.rateFromLink) =
            RateLinkFacet(address(this)).originationRate(
                agreedRateBps,
                LibCarried.RateTerms({
                    isMatch: fill.isMatch,
                    rateFromLink: fill.rateFromLink,
                    isSaleVehicle: saleLoanId != 0,
                    assetType: offer.assetType,
                    isLender: offer.offerType == LibVaipakam.OfferType.Lender,
                    lendingAsset: offer.lendingAsset,
                    durationDays: offer.durationDays,
                    linkKind: offer.linkKind,
                    linkMarginBps: offer.linkMarginBps,
                    interestRateBps: offer.interestRateBps,
                    interestRateBpsMax: offer.interestRateBpsMax
                })
            );
    }

    /// @dev #4475 — the borrower's bound on the opening stamp, always from the
    ///      borrower's side of the step that opens the loan: a borrower's
    ///      offer carries its own (a posted or signed offer, every match side,
    ///      an instant borrow's built side, a refinance request); a lender's
    ///      offer is accepted by its borrower, whose signed acceptance terms
    ///      the accept carried in the fill. A lender-sale vehicle binds no
    ///      borrower (its record carries the sold loan's terms), so it takes
    ///      the bound of none.
    function _stampBound(LibVaipakam.Offer calldata offer, InitCtx memory ctx)
        private
        pure
        returns (LibCollateralStamp.Bound memory b)
    {
        if (ctx.isLenderSaleVehicle) return LibCollateralStamp.none();
        if (offer.offerType == LibVaipakam.OfferType.Borrower) {
            b.minLiquidationLtvBps = offer.minLiquidationLtvBps;
            b.maxLiqDiscountBps = offer.maxLiqDiscountBps;
        } else {
            b.minLiquidationLtvBps = ctx.fill.boundMinLiquidationLtvBps;
            b.maxLiqDiscountBps = ctx.fill.boundMaxLiqDiscountBps;
        }
    }

    function _copyAssetFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer calldata offer,
        bool acceptorRiskAndTermsConsent,
        LibVaipakam.LiquidityStatus lendingAssetLiquidity
    ) private {
        // Split further: each half stays below --ir-minimum's stack budget.
        _copyPrincipalAssetFields(loan, offer, lendingAssetLiquidity);
        _copyCollateralAssetFields(loan, offer, acceptorRiskAndTermsConsent);
    }

    function _copyPrincipalAssetFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer calldata offer,
        LibVaipakam.LiquidityStatus lendingAssetLiquidity
    ) private {
        loan.principalAsset = offer.lendingAsset;
        loan.collateralAsset = LibLoanCollateral.openingFieldsCd(offer).asset;
        loan.tokenId = offer.tokenId;
        loan.quantity = offer.quantity;
        loan.assetType = offer.assetType;
        LibLifecycle.initialize(loan);
        loan.principalLiquidity = lendingAssetLiquidity;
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
    }

    function _copyCollateralAssetFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer calldata offer,
        bool acceptorRiskAndTermsConsent
    ) private {
        loan.riskAndTermsConsentFromBoth =
            acceptorRiskAndTermsConsent && offer.creatorRiskAndTermsConsent;
        LibLoanCollateral.Single memory c = LibLoanCollateral.openingFieldsCd(offer);
        loan.collateralAssetType = c.assetType;
        loan.collateralTokenId = c.tokenId;
        loan.collateralQuantity = c.quantity;
        // Phase 6: no per-side keeper bool to mirror anymore. Offer-level
        // keeper enables latch into loan-level via _latchOfferKeepersToLoan
        // inside the full _copyOfferIntoLoan pipeline below.
    }

    function _copyPartyFields(
        LibVaipakam.Loan storage loan,
        LibVaipakam.Offer calldata offer,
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
