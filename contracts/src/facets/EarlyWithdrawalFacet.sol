// src/facets/EarlyWithdrawalFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTiming} from "../libraries/LibTiming.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibSaleListing} from "../libraries/LibSaleListing.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {OfferCreateFacet} from "./OfferCreateFacet.sol";
import {BasketOfferFacet} from "./BasketOfferFacet.sol";
import {SaleExitVerdictFacet} from "./SaleExitVerdictFacet.sol";

/**
 * @title EarlyWithdrawalFacet
 * @author Vaipakam Developer Team
 * @notice Lender early-withdrawal by the LISTED route — offering the loan
 *         position for sale and letting a new lender take it (Option 2 per
 *         README §9).
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable.
 *      ERC-20 loans only (NFT rental lender-sale requires NFT custody
 *      transfer — not supported in Phase 1).
 *
 *      Option 1 — the DIRECT route, {EarlyWithdrawalDirectFacet.sellLoanViaBuyOffer}
 *      — moved to its own facet in #1780 for EIP-170 headroom. Both routes
 *      still route through the same Diamond and read the same storage; only
 *      the runtime bytecode is split. See that facet's header for why the
 *      seam runs between the routes rather than through the listed route's
 *      two halves.
 *
 *      Option 2 — two-step. This facet hosts step (a); step (b)'s
 *      settlement moved to {EarlyWithdrawalSettleFacet} in #3902 (EIP-170
 *      room), so a grep of this facet for `completeLoanSale` comes back empty:
 *        a) {createLoanSaleOffer}: liam creates a borrower-style sale
 *           offer linked to the live loan via `saleOfferToLoanId`.
 *        b) A new lender accepts the sale offer (via {OfferFacet.acceptOffer},
 *           which atomically calls
 *           {EarlyWithdrawalSettleFacet.completeLoanSale}). The live loan's
 *           lender field is updated to the new lender, new NFTs are minted,
 *           old NFTs burned. The seller's earned-unpaid interest stays a
 *           seller claim on the loan (#1209, {LibInterestLedger}).
 *
 *      Sanctions/KYC enforced via {LibCompliance}. The borrower and loan
 *      terms are unchanged — only the lender relationship transfers.
 */
contract EarlyWithdrawalFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors
{
    using SafeERC20 for IERC20;

    /// @notice Emitted when a loan sale offer is created and linked to a live loan (Option 2, step 1).
    /// @param loanId The live loan being sold.
    /// @param saleOfferId The borrower-style offer created to execute the sale.
    /// @custom:event-category state-change/loan-mutation
    event LoanSaleOfferLinked(
        uint256 indexed loanId,
        uint256 indexed saleOfferId
    );

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    /// @notice #1001 (S3, Codex #1070) — the lender position can't be listed for
    ///         sale while a Preclose Option-3 offset offer is live on the loan;
    ///         cancel the offset to reopen this route — completing it instead
    ///         settles the loan, so there is no position left to list.
    error OffsetActiveOnLoan();
    /// @notice #951 (Codex #959 round-2) — Phase 1 lender-sale is limited to loans
    ///         with ERC-20 collateral. The sale vehicle escrows no fresh collateral
    ///         (it stays on the live loan), so the downstream accept / complete /
    ///         cancel paths would otherwise try to withdraw or refund an
    ///         ERC-721/ERC-1155 the vehicle never held. NFT-collateral lender-sale
    ///         is a tracked follow-up (#974); until then it is rejected at listing.
    error SaleOfferCollateralMustBeERC20();
    /// @notice #951 (redesign) — the lender position could not be consolidated to
    ///         its current holder at listing (it carries unreserved held-for-lender
    ///         VPFI, the #597 `_isExcludedLive` edge). Such a position can't have
    ///         its stored/economic identity unified, so it can't be safely sold
    ///         until the held VPFI is resolved. See LenderSaleVehicleRedesign.md D1.
    error SalePositionNotConsolidatable();
    /// @notice Lender-sale lifecycle (design item 1 + borrower action window) —
    ///         the seller-chosen listing window is outside the permitted
    ///         [MIN_SALE_LISTING_SECONDS, MAX_SALE_LISTING_SECONDS] range, or,
    ///         after clamping at the loan's maturity, shorter than the minimum
    ///         (a loan too close to maturity cannot be listed at all — matching
    ///         the Layer-1 rule that the sale rows go unavailable near
    ///         maturity rather than advertising an unfillable exit).
    error SaleListingWindowInvalid();
    /// @notice Lender-sale lifecycle (borrower action window) — a previous
    ///         listing on this loan ended without completing (cancel, expiry,
    ///         or teardown) and the relist cooldown has not passed. Surfaces
    ///         the timestamp at which listing re-opens so the frontend can say
    ///         when instead of just "no".
    error SaleRelistCooldownActive(uint64 availableAt);
    /// @notice The buy offer being consumed as a sale vehicle is past its GTT
    ///         deadline. Mirrors `OfferAcceptFacet.OfferExpired` (same name +
    ///         same args ⇒ same EVM selector), so a caller decodes identical
    ///         revert data whichever path refused the fill.
    error OfferExpired(uint256 offerId, uint64 expiresAt);
    // NOTE (#1503 PR-A, Codex #1505 r1): the live-maturity gate for a sale
    // fill lives in `OfferAcceptFacet` (`SaleLoanPastMaturity`), enforced at
    // ACCEPT time — before any buyer value moves. The settlement
    // (`EarlyWithdrawalSettleFacet._completeLoanSaleImpl`)
    // deliberately does NOT re-check maturity: completion finishes what
    // acceptance already committed (buyer principal moved, temp vehicle loan
    // live), and refusing there would strand a committed buyer on the
    // documented manual-recovery path.

    /**
     * @notice Allows original lender to create a sale offer mimicking a Borrower Offer (Option 2).
     * @dev WARNING — front-ends MUST surface this to the caller before they
     *      sign: the lender-side position NFT for `loanId` is NATIVELY
     *      LOCKED against transfer/approve from the moment this call
     *      succeeds. The lock persists until either a new lender accepts
     *      the sale offer (at which point the NFT is burned and replaced
     *      via {EarlyWithdrawalSettleFacet.completeLoanSale}) or the initiator cancels via
     *      {OfferFacet.cancelOffer}. During that window the holder cannot
     *      list, sell, transfer, or approve the NFT on any marketplace.
     *      See LibPositionNFT.RouteReason.EarlyWithdrawalSale.
     *
     *      liam creates offer for his loan position; new lender accepts via OfferFacet.acceptOffer.
     *      Terms: Remaining duration, same assets/collateral. Links offer to loan via new mapping.
     *      Callable only by original lender. No event here (emitted on acceptance in OfferFacet).
     *      Lifecycle (LenderEarlyWithdrawalUXDesign item 1 + borrower action
     *      window): every listing carries a MANDATORY finite expiry. The
     *      seller picks `listingSeconds` inside
     *      [MIN_SALE_LISTING_SECONDS, MAX_SALE_LISTING_SECONDS]; the
     *      resulting `expiresAt` is additionally clamped at the loan's own
     *      maturity so a listing can never be accepted inside the grace
     *      window. There is no never-expires option. A loan whose previous
     *      listing ended without completing is under a relist cooldown
     *      (`SALE_RELIST_COOLDOWN_SECONDS`) so the borrower's re-unblocked
     *      partial-repay / collateral-withdrawal paths get a real action
     *      window before the freeze can be re-established.
     *
     *      #1810 / #3412 — the listing is BOUND to what the seller reviewed:
     *      after it records its seller bounds (LibSaleListing.recordSellerBounds)
     *      the recorded figures are checked against what
     *      `SaleAdmissionFacet.quoteSellerBounds` showed the seller, and the
     *      listing reverts on ADVERSE drift only — a floor below the reviewed
     *      one, or a held ceiling above it. Better-than-reviewed passes. This
     *      closes the quote→listing seam (#1812 binds listing→fill): a borrower
     *      partial-repay or parked interest landing between the quote and the
     *      listing would otherwise record a WORSE floor/ceiling than reviewed.
     *      The comparison runs AFTER the impl so it reads the very figures
     *      `recordSellerBounds` persisted — one computation, not a mirror (the
     *      #1801 lesson). A revert unwinds the whole listing atomically, lock
     *      and link included.
     *
     *      This is the ONE listing entry. The unbound variant that kept an
     *      older frontend working was retired with #3412 (prelive: no
     *      compatibility shims), because it accepted no deadline and so left
     *      a price-exposed listing that could land at any time.
     *
     * @param loanId The loan ID to sell.
     * @param interestRateBps The sale interest rate (may differ from original).
     * @param creatorRiskAndTermsConsent Consent for illiquid assets (if applicable).
     * @param listingSeconds Seller-chosen listing window in seconds; bounded
     *        to [MIN_SALE_LISTING_SECONDS, MAX_SALE_LISTING_SECONDS] and
     *        clamped at the loan's maturity.
     * @param reviewedMinSellerNet The floor `quoteSellerBounds` showed the
     *        seller; the recorded floor must be at least this.
     * @param reviewedMaxHeld The held ceiling the seller reviewed; the
     *        recorded ceiling must not exceed it.
     * @param validUntil The caller's MANDATORY transaction deadline (#3412):
     *        a listing is price-exposed, so one that lands after this reverts.
     *        Distinct from `listingSeconds`, which is how long the LISTING
     *        lives once posted.
     */
    function createLoanSaleOffer(
        uint256 loanId,
        uint256 interestRateBps,
        bool creatorRiskAndTermsConsent,
        uint64 listingSeconds,
        uint256 reviewedMinSellerNet,
        uint256 reviewedMaxHeld,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        _createLoanSaleOfferImpl(
            loanId, interestRateBps, creatorRiskAndTermsConsent, listingSeconds
        );
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 recordedFloor = s.saleListingMinSellerNet[loanId];
        if (recordedFloor < reviewedMinSellerNet) {
            revert ListingFloorBelowReviewed(recordedFloor, reviewedMinSellerNet);
        }
        uint256 recordedHeld = s.saleListingMaxHeldTransfer[loanId];
        if (recordedHeld > reviewedMaxHeld) {
            revert ListingHeldAboveReviewed(recordedHeld, reviewedMaxHeld);
        }
    }

    function _createLoanSaleOfferImpl(
        uint256 loanId,
        uint256 interestRateBps,
        bool creatorRiskAndTermsConsent,
        uint64 listingSeconds
    ) private {
        // #1841 — every loan- and caller-level refusal of this route is
        // classified ONCE, in `SaleExitVerdictFacet`, which the lender exit
        // chooser reads too. It reverts with the first refusal, the same error
        // the verdict reports:
        //   • the global and per-asset pauses; the Tier-1 screens of the caller
        //     and of the lender-position holder (#819 — the proceeds settle to
        //     the holder);
        //   • who may list: the current lender-NFT owner only (#3790 K2);
        //   • an Active loan with an ERC-20 principal (NFT rental sale is not
        //     supported) and ERC-20 collateral (#951 — the vehicle escrows no
        //     collateral; NFT-collateral sale is #974);
        //   • one live listing per loan (#951) and no live borrower offset
        //     (#1001 — a sale would be a second settlement racing the first;
        //     the offset is GTC and creator-cancellable only, #1814);
        //   • a loan before maturity, with at least `MIN_SALE_LISTING_SECONDS`
        //     of term left for the listing to run in (design item 1);
        //   • the relist cooldown after a listing ended unfilled (chaining
        //     bounded listings would recreate the indefinite borrower freeze
        //     the mandatory expiry removed; the error names when it lifts);
        //   • a position the consolidation below can move (#597 — unreserved
        //     held-for-lender VPFI cannot be consolidated);
        //   • the offer-duration cap on the remaining term, the vault version,
        //     and sale admission (#1503 PR-E — fail fast rather than publish a
        //     listing that could not lawfully be filled; the BINDING check is
        //     the accept-time one in `OfferAcceptFacet`).
        SaleExitVerdictFacet(address(this)).requireSaleExitOpen(
            loanId, msg.sender, SaleExitVerdictFacet.SaleRoute.Listing
        );
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // The exiting lender (current lender-NFT holder) is the sale offer's
        // creator; the verdict has refused every other caller (#3790 K2: a
        // listing is a price decision, the holder's alone).
        address seller = LibPositionNFT.ownerOf(loan.lenderTokenId);
        // #3339 — a seller under the holder lock lists at the loan's own rate
        // or below (the completion re-checks the shortfall itself).
        LibProtectedAccount.requireLockedSaleRate(seller, interestRateBps, loan.interestRateBps);

        // #951 (redesign D1) — consolidate the lender position to its CURRENT
        // holder (the seller) BEFORE listing, re-anchoring both `loan.lender` and
        // `heldForLender` to `ownerOf(lenderTokenId)`. This removes the
        // stale-`loan.lender` divergence that otherwise splits held-proceeds
        // custody (physically under the stored lender's vault) from accrued /
        // shortfall settlement and who `acceptOffer` pays (the current holder).
        // After this, `loan.lender == seller` for the entire sale, so completion
        // settles uniformly against one identity (see LenderSaleVehicleRedesign.md
        // D1/D2). `Tier1Strict` reverts on a sanctioned current holder — matching
        // this entry's Tier-1 gate. A position carrying unreserved held-for-lender
        // VPFI can't be consolidated (#597) and therefore can't be sold yet.
        // Run on ConsolidationFacet (the orchestrator is inlined once there,
        // the #658 pattern), so this facet keeps its EIP-170 room.
        if (
            abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(ConsolidationFacet.consolidateStrictInternal, (loanId, true)), bytes4(0)
                ),
                (uint8)
            ) == uint8(LibConsolidation.Result.Skipped)
        ) {
            revert SalePositionNotConsolidatable();
        }

        // Remaining term to the loan's EFFECTIVE maturity (the pause credit
        // included, #668 / #935); the verdict above refused a matured loan.
        uint256 remainingDays = LibLoanClock.remainingTermDays(loan);

        // Design item 1 — mandatory finite expiry, clamped at the loan's own
        // maturity. Validated in its own frame (viaIR stack ceiling).
        uint64 listingExpiresAt = _boundListingExpiry(loan, listingSeconds);

        // #951 (Codex #959) — native-lock the lender position NFT BEFORE the
        // cross-facet create hop, not after. Otherwise, if the seller is a
        // contract, a callback fired during offer creation could transfer the
        // still-unlocked lender NFT after auth/sanctions were checked but before
        // the lock lands, splitting cancel/proceeds authority (`saleOffer.creator`
        // stays the pre-callback seller) from the now-relocked position. Locking
        // first closes that window. Lock is released (and the NFT burned) in
        // completeLoanSale via migrateLenderPosition → LibERC721._burn, or
        // released in OfferFacet.cancelOffer. See LibPositionNFT.RouteReason.
        LibPositionNFT.openRoute(loan.lenderTokenId, LibPositionNFT.RouteReason.EarlyWithdrawalSale, true);

        // Create mimicking Borrower Offer via cross-facet call.
        // collateralAmount is set to 0 because this is a lender-position sale,
        // not a real borrower posting collateral.  alice's collateral on the
        // live loan continues to back it after the lender transfer.  Setting 0
        // avoids requiring liam to post fresh capital he shouldn't need.
        // #671 — exempt this protocol-authored sale-vehicle create from the
        // risk-access gate: the offer's risk is the EXITING lender's, already
        // gated at the original loan. The transient is shared storage so it
        // survives the cross-facet `createOfferInternal` hop, and is cleared
        // immediately after (a non-false value at rest is a bug).
        s.saleVehicleCreate = true;
        uint256 saleOfferId = _submitSaleOffer(
            loan,
            seller,
            remainingDays,
            interestRateBps,
            creatorRiskAndTermsConsent,
            listingExpiresAt
        );
        s.saleVehicleCreate = false;
        s.loanToSaleOfferId[loanId] = saleOfferId;
        s.saleOfferToLoanId[saleOfferId] = loanId;
        // #1503 item 4 — record what the seller is agreeing to, so completion
        // is bound by it rather than by whatever the arithmetic comes to at the
        // acceptance block. Hosted in LibSaleListing so the direct route can
        // share the projection rather than re-deriving it — the two routes
        // duplicating settlement algebra is what #1659 had to repair.
        LibSaleListing.recordSellerBounds(
            s, loanId, interestRateBps, listingExpiresAt
        );
        // #951 v2 (Codex #959 bind-to-live) — no collateral snapshot is stored:
        // the buyer's accept binds `collateralAmount` `>=`-style against the LIVE
        // loan in `OfferAcceptFacet._bindTermsToOffer`, so a later collateral
        // reduction fails the buyer's floor structurally at the bind. Nothing to
        // snapshot here, nothing to clean up at completion/cancel.

        emit LoanSaleOfferLinked(loanId, saleOfferId);
    }

    /**
     * @dev Builds the 18-field `CreateOfferParams` struct in its own frame
     *      and fires the cross-facet call. Extracted from
     *      {createLoanSaleOffer} so `forge coverage --ir-minimum` doesn't
     *      pile every `loan.X` SLOAD onto the caller's stack.
     */
    function _submitSaleOffer(
        LibVaipakam.Loan storage loan,
        address creator,
        uint256 remainingDays,
        uint256 interestRateBps,
        bool creatorRiskAndTermsConsent,
        uint64 listingExpiresAt
    ) private returns (uint256 saleOfferId) {
        LibVaipakam.CreateOfferParams memory params = _buildSaleParams(
            loan,
            remainingDays,
            interestRateBps,
            creatorRiskAndTermsConsent
        );
        // Design item 1 — the mandatory bounded expiry rides the offer's own
        // #195 GTT machinery: `isOfferExpired` gates every accept/match
        // consumer, and the permissionless lazy-clear / teardown paths
        // reclaim the listing (and release the borrower-side holds) once it
        // passes. Never 0 (no GTC listings).
        params.expiresAt = listingExpiresAt;
        // #951 — call the INTERNAL create entry, not the external `createOffer`.
        // `createLoanSaleOffer` already holds the diamond-shared `nonReentrant`
        // guard, and the external `createOffer` re-enters that same guard via the
        // `address(this).call` hop → `ReentrancyGuardReentrantCall` every time.
        // `createOfferInternal` is `msg.sender == address(this)`-gated and takes
        // no reentrancy modifier (same pattern as `PrecloseOffsetFacet._submitOffsetOffer`).
        // The explicit `creator` is required because under `address(this).call`
        // `msg.sender` is the diamond — without it `offer.creator` would be
        // corrupted to the diamond instead of the exiting lender.
        bytes memory create;
        if (LibLoanCollateral.isBasket(loan)) {
            // #4537 — a basket loan is listed as a basket offer naming its
            // assets, with no amount on any leg: the loan holds them, and the
            // buyer signs the least each one must hold. All-or-nothing, as
            // every basket request is.
            params.fillMode = LibVaipakam.FillMode.Aon;
            address[] memory assets = LibLoanCollateral.assets(loan);
            LibVaipakam.BasketLeg[] memory legs = new LibVaipakam.BasketLeg[](assets.length);
            for (uint256 i; i < assets.length; ++i) legs[i].asset = assets[i];
            create = abi.encodeCall(BasketOfferFacet.createBasketSaleOffer, (creator, params, legs));
        } else {
            create = abi.encodeCall(OfferCreateFacet.createOfferInternal, (creator, params));
        }
        bytes memory result = LibFacet.crossFacetCallReturn(create, OfferCreationFailed.selector);
        saleOfferId = abi.decode(result, (uint256));
    }

    function _buildSaleParams(
        LibVaipakam.Loan storage loan,
        uint256 remainingDays,
        uint256 interestRateBps,
        bool creatorRiskAndTermsConsent
    ) private view returns (LibVaipakam.CreateOfferParams memory params) {
        // A basket names no single collateral: every field stays zero (type
        // ERC-20) and its assets are the listing's legs.
        LibLoanCollateral.Single memory c;
        if (!LibLoanCollateral.isBasket(loan)) c = LibLoanCollateral.single(loan);
        params.offerType = LibVaipakam.OfferType.Borrower;
        params.lendingAsset = loan.principalAsset;
        params.amount = loan.principal;
        params.interestRateBps = interestRateBps;
        params.collateralAsset = c.asset;
        params.collateralAmount = 0;
        params.durationDays = remainingDays;
        params.assetType = loan.assetType;
        params.tokenId = loan.tokenId;
        params.quantity = loan.quantity;
        params.creatorRiskAndTermsConsent = creatorRiskAndTermsConsent;
        params.prepayAsset = loan.prepayAsset;
        params.collateralAssetType = c.assetType;
        params.collateralTokenId = c.tokenId;
        params.collateralQuantity = c.quantity;
        // #183 (PR #187 Codex P1) — Phase 2 OfferCreateFacet rejects
        // `amountMax == 0` / `interestRateBpsMax == 0`
        // (and `collateralAmountMax == 0` for ERC20+ERC20 non-sale-
        // vehicle offers). Internal builders must ship explicit values
        // matching the floors to preserve single-value semantics
        // byte-identically. The sale vehicle's
        // `collateralAmountMax = 0` mirrors `collateralAmount = 0` —
        // the OfferCreateFacet sale-vehicle exception (BOTH zero is
        // allowed) preserves the existing behaviour where collateral
        // for the resulting loan comes from the linked live loan, not
        // from a new commitment.
        params.amountMax = loan.principal;
        params.interestRateBpsMax = interestRateBps;
        params.collateralAmountMax = 0;
        // #408 / #410 / #413 (2026-06-12), Codex PR #559 round-1
        // P2: inherit the source loan's floor-model election so the
        // replacement loan settles under the same interest model.
        // Without this, a memory-default `false` would silently
        // opt out of the full-term floor on the new lender's books
        // — re-introducing the early-repay under-charge on every
        // internal builder flow (sale vehicle here, offset in
        // PrecloseFacet).
        params.useFullTermInterest = loan.useFullTermInterest;
        // #1503 (design item 23) — the SAME rule, for the three behavioural
        // terms the line above forgot. `_buildSaleParams` assigned only
        // `useFullTermInterest`, so these took struct defaults (`false`,
        // `false`, `None`) on every sale vehicle while the live loan carried
        // its real values.
        //
        // A buyer then reviewed and signed "this position does not allow
        // partial repayment, does not allow prepay listing, and settles no
        // periodic interest", and the accept-time binding compared that against
        // the vehicle and AGREED — because the vehicle genuinely said so. The
        // position they received could permit all three. These are exactly the
        // terms that decide what the borrower may do to the buyer afterwards.
        //
        // Mirroring at LISTING time (rather than binding the live loan at
        // acceptance) is sufficient and permanently correct because all three
        // are immutable for the loan's lifetime: `LoanFacet` writes them once
        // at initiation and nothing else in `src/` ever writes them again.
        // Principal is the field that genuinely needs a live read — a partial
        // repay shrinks it — and these are not like principal.
        //
        // Keeping the vehicle TRUTHFUL also keeps every consumer correct
        // without change: the accept binding, the review screens that display
        // `offer.allowsPartialRepay`, and every other client that reads the
        // offer. Making the loan authoritative at acceptance instead would have
        // required a coordinated change across four separate terms builders and
        // left an upgrade window where old and new halves disagree.
        params.allowsPartialRepay = loan.allowsPartialRepay;
        params.allowsPrepayListing = loan.allowsPrepayListing;
        params.periodicInterestCadence = loan.periodicInterestCadence;
        // Phase 6: keeper enables are per-keeper via
        // `offerKeeperEnabled[offerId][keeper]`. The outgoing lender (sale-
        // offer creator) can enable specific keepers on this sale offer
        // via `ProfileFacet.setOfferKeeperEnabled` after creation.
    }

    /**
     * @dev Design item 1 — validates the seller-chosen listing window and
     *      returns the bounded, maturity-clamped `expiresAt`. Own frame so
     *      the maturity math doesn't deepen `createLoanSaleOffer`'s stack.
     *
     *      Rules:
     *        1. `listingSeconds` must be inside
     *           [MIN_SALE_LISTING_SECONDS, MAX_SALE_LISTING_SECONDS] — there
     *           is no never-expires option and no sub-minimum flash listing.
     *        2. The expiry is clamped at the loan's LIVE maturity
     *           (`LibLoanClock.maturity`, the pause credit included), so a listing can never be
     *           accepted inside the grace window: `isOfferExpired` treats
     *           `now >= expiresAt` as expired, and stamping exactly the
     *           maturity timestamp makes the listing die the second the loan
     *           becomes overdue.
     *        3. If clamping leaves less than the minimum window, the loan is
     *           too close to maturity to list at all — refuse, matching the
     *           Layer-1 rule that the sale rows go unavailable near maturity
     *           instead of advertising an exit that cannot complete.
     */
    function _boundListingExpiry(
        LibVaipakam.Loan storage loan,
        uint64 listingSeconds
    ) private view returns (uint64 expiresAt) {
        if (
            listingSeconds < LibVaipakam.MIN_SALE_LISTING_SECONDS ||
            listingSeconds > LibVaipakam.MAX_SALE_LISTING_SECONDS
        ) revert SaleListingWindowInvalid();
        // The verdict refused a loan with less than `MIN_SALE_LISTING_SECONDS`
        // of term left, so with a window of at least that long the clamped
        // expiry below still leaves the listing that long to run (#1841).
        uint256 maturity = LibLoanClock.maturity(loan);
        uint256 requested = block.timestamp + uint256(listingSeconds);
        expiresAt = uint64(requested < maturity ? requested : maturity);
    }
}
