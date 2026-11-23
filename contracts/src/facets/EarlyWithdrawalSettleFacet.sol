// src/facets/EarlyWithdrawalSettleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {LibSaleListing} from "../libraries/LibSaleListing.sol";
import {LibLoan} from "../libraries/LibLoan.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {ProfileFacet} from "./ProfileFacet.sol";

/**
 * @title EarlyWithdrawalSettleFacet
 * @author Vaipakam Developer Team
 * @notice The settlement half of the lender's LISTED exit: completing a loan
 *         sale once a new lender has accepted the linked sale offer.
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable.
 *
 *      Split off {EarlyWithdrawalFacet} in #3902, which had reached the
 *      EIP-170 ceiling. A pure move: `completeLoanSale` and
 *      `completeLoanSaleInternal` keep their selectors, and the
 *      `LoanSaleCompleted` event and the two settlement-only errors are
 *      declared here byte-identical, so their topic hash and selectors are
 *      unchanged. The listing step, {EarlyWithdrawalFacet.createLoanSaleOffer},
 *      stays where it was; the two halves share no code, only storage (the
 *      `saleOfferToLoanId` link the listing writes and this facet clears).
 *
 *      `OfferAcceptFacet`'s auto-link block self-calls
 *      `completeLoanSaleInternal` after a buyer accepts the sale offer, so
 *      the sale completes in the accept's own transaction; `completeLoanSale`
 *      is the manual recovery entry. Refreshed together with
 *      {EarlyWithdrawalFacet}, {EarlyWithdrawalDirectFacet} and
 *      {SaleExitVerdictFacet} (the lender-exit family).
 */
contract EarlyWithdrawalSettleFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors
{
    /// @notice Emitted when a loan sale is completed via Option 2.
    /// @custom:event-category state-change/loan-mutation
    event LoanSaleCompleted(
        uint256 indexed loanId,
        address indexed originalLender,
        address indexed newLender
    );

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    error SaleNotLinked();
    error SaleOfferNotAccepted();

    /**
     * @notice Step 2: Completes a loan sale after the borrower-style offer has been accepted.
     * @dev Normally invoked atomically from {OfferFacet.acceptOffer} in the
     *      same transaction as acceptance — users do NOT click a separate
     *      "Complete Sale" button under the happy path. This entry point is
     *      retained as a manual recovery hook (e.g., for sales accepted
     *      before auto-completion was introduced, or keeper-driven
     *      retries). Callable by the current lender-NFT holder OR a
     *      keeper with the COMPLETE_LOAN_SALE action bit and the
     *      per-loan enable for this loan (lender-entitled action).
     *      Verifies the linked sale offer was accepted, then:
     *      - Principal: Already transferred from Noah to liam by acceptOffer() (no second transfer).
     *      - Records the seller's earned-unpaid interest as a seller claim (#1209).
     *      - Handles rate shortfall if applicable.
     *      - Updates loan.lender to Noah on the live loan.
     *      - Burns liam's lender NFT and mints one for Noah.
     *      - Cleans up the temporary loan created by acceptOffer() (burns its NFTs,
     *        releases liam's locked collateral, sets dummy claims so ClaimFacet doesn't block).
     * @param loanId The loan ID whose sale to complete.
     */
    function completeLoanSale(
        uint256 loanId
    ) external nonReentrant whenNotPaused {
        _completeLoanSaleImpl(loanId);
    }

    /// @notice #951 (Codex #959) — cross-facet completion entry consumed by
    ///         `OfferAcceptFacet._acceptOffer`'s auto-link block after a buyer
    ///         accepts the linked sale offer. Skips the outer `nonReentrant`
    ///         modifier because `acceptOffer` already holds the diamond guard (a
    ///         second `_enter()` would revert `ReentrancyGuardReentrantCall` and
    ///         break the atomic accept-then-complete entirely). Same
    ///         `address(this)`-only gate as `PrecloseOffsetFacet.completeOffsetInternal`
    ///         / `createOfferInternal`.
    function completeLoanSaleInternal(
        uint256 loanId
    ) external whenNotPaused {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _completeLoanSaleImpl(loanId);
    }

    /// @dev Shared body for `completeLoanSale` (external, `nonReentrant`) and
    ///      `completeLoanSaleInternal` (cross-facet, no outer guard).
    function _completeLoanSaleImpl(uint256 loanId) private {
        // Tier-1 sanctions gate — funds settle to msg.sender on
        // successful sale; sanctioned recipient blocked. (On the cross-facet
        // auto-complete path `msg.sender` is the diamond — a no-op — but both
        // settlement parties are already screened upstream: the buyer at
        // `acceptOffer`, the exiting seller at `createLoanSaleOffer`.)
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active)
            revert LoanNotActive();
        // Design item 1 — the live-maturity gate for a sale fill is enforced
        // at ACCEPT time in OfferAcceptFacet (`SaleLoanPastMaturity`), before
        // any buyer value moves. It is deliberately NOT re-checked here: on
        // the atomic accept-then-complete path both run in one transaction
        // (same timestamp, so a re-check could never differ), and on the
        // manual-recovery path a re-check would permanently strand a buyer
        // whose principal already moved at acceptance (Codex #1505 r1 P1).
        uint256 saleOfferId = s.loanToSaleOfferId[loanId];
        if (saleOfferId == 0) revert SaleNotLinked();

        LibVaipakam.Offer storage saleOffer = s.offers[saleOfferId];
        if (!saleOffer.accepted) revert SaleOfferNotAccepted();
        // #3205 — the sale completes only for the lender holder that listed
        // it: a lender position that moved since (the PositionNFT core's
        // transfer count) reverts the completion.
        LibPositionNFT.requireUnmoved(loan.lenderTokenId, LibPositionNFT.RouteReason.EarlyWithdrawalSale);

        // Phase 6: role-scoped keeper authority. Lender-entitled action, so
        // resolve against the lender NFT holder and require the
        // CompleteLoanSale bit on the holder's approved-keeper bitmask.
        if (LibAuth.requireKeeperFor(
            LibVaipakam.KEEPER_ACTION_COMPLETE_LOAN_SALE,
            loan,
            /* lenderSide */ true
        )) LibServiceCapacity.chargeKeeper(); // #1219 — one keeper action

        // #951 (redesign D2) — `createLoanSaleOffer` consolidated the lender
        // position to its current holder at listing (D1), re-anchoring both
        // `loan.lender` and `heldForLender` to `ownerOf(lenderTokenId)`. So
        // `loan.lender` is now authoritative: it is the seller, it is who
        // `acceptOffer` paid the sale principal to, and it is whose vault
        // physically holds `heldForLender`. Every operation below — the
        // held-proceeds migration, the `releaseLenderProceeds` reservation
        // release, and the shortfall settlement — keys on this single
        // identity, so there is no stored-vs-economic divergence to reconcile.
        // (Codex #959 round-2 tried `ownerOf` here, which split settlement from
        // the held-proceeds custody under the stored lender; consolidating at the
        // source is the correct fix.)
        address originalLender = loan.lender;

        // ── Find the temporary loan via O(1) lookup ─────────────────────────
        uint256 tempLoanId = s.offerIdToLoanId[saleOfferId];
        if (tempLoanId == 0)
            revert LenderResolutionFailed();
        // For a Borrower-type offer: creator=liam is borrower, acceptor=Noah is lender
        address newLender = s.loans[tempLoanId].lender;
        if (newLender == address(0))
            revert LenderResolutionFailed();

        // #393 v1-b — the seller EXITS the loan here (receives sale proceeds and
        // hands the position to the buyer), so release their standing-intent
        // live-principal cap now rather than waiting for the buyer's eventual
        // claim (the buyer might never claim, stranding the seller's cap). Keyed
        // off the ORIGINATING intent so it frees the original owner's counter +
        // deletes the marker. Gated on the cheap per-loan origin check so a
        // non-intent loan skips the cross-facet hop entirely (no wasted gas, and
        // no dependency on LenderIntentFacet being routed).
        // ...unless the buyer IS the origin owner (Codex #1818 r1 P1, applied
        // to both routes): a self-purchase leaves the origin owner holding a
        // live intent loan, and releasing would free its principal from their
        // exposure cap while the exposure is still real. Marker and counter
        // are retained in that case — see the direct route's twin for the
        // full reasoning.
        if (
            s.intentOrigin[loanId].owner != address(0) &&
            s.intentOrigin[loanId].owner != newLender
        ) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    LenderIntentFacet.releaseIntentExposure.selector, loanId
                ),
                bytes4(0)
            );
        }

        // Snapshot pre-existing heldForLender before any new shortfall deposits
        uint256 priorHeldSale = s.heldForLender[loanId];

        // ── Rate shortfall ──────────────────────────────────────────────────
        // #1209 (owner decision 2026-10-28, "seller keeps a claim") — the seller
        // no longer forfeits the interest they earned and were not yet paid.
        // {LibLoan.migrateLenderPosition} below records it as a seller claim on
        // the loan, paid first from the borrower's later interest
        // ({LibInterestLedger}). So the seller's only cost here is the RATE
        // SHORTFALL — the buyer's higher rate over the remaining term, deposited
        // to the buyer's held balance — and the treasury takes nothing at sale:
        // its yield fee is taken once, on each interest slice, when paid.
        // #641 / #668 / #935 — the remaining term runs from the interest clock
        // to the pause-moved end ({LibLoanClock.interestTermEnd}).
        uint256 remainingSecs = LibLoanClock.remainingInterestSeconds(loan, block.timestamp);
        uint256 originalRemainingInterest =
            LibEntitlement.proRataInterestSeconds(loan.principal, loan.interestRateBps, remainingSecs);
        uint256 saleRemainingInterest =
            LibEntitlement.proRataInterestSeconds(loan.principal, saleOffer.interestRateBps, remainingSecs);
        uint256 saleShortfall = saleRemainingInterest > originalRemainingInterest
            ? saleRemainingInterest - originalRemainingInterest
            : 0;
        // #3339 — a seller whose positions are under the holder lock sells
        // only at the loan's own terms: no shortfall, from the escrowed
        // proceeds or otherwise.
        LibProtectedAccount.requireLockedSaleFloor(originalLender, saleShortfall);

        // #1659 — NET SETTLEMENT out of the escrowed proceeds (canonical spec,
        // "Smart Contract Actions": the sale flow prefers net settlement so the
        // shortfall is deducted from the incoming proceeds rather than sourced
        // from the seller's wallet). `OfferAcceptFacet` escrows the buyer's
        // principal in Diamond custody on the resting-listing accept, so the
        // fan-out below matches the direct sale (`sellLoanViaBuyOffer`).
        //
        // The wallet-funded branch further down is the manual-recovery entry
        // (`completeLoanSale` with no escrow), where the seller is the caller.
        uint256 proceeds = s.saleProceedsEscrow[loanId];
        if (proceeds > 0) {
            delete s.saleProceedsEscrow[loanId];
            // #1503 item 4 — the seller's FLOOR and held CEILING, enforced only
            // while the listing's projection still describes the fill. The
            // floor bounds `proceeds − shortfall`; the shortfall only shrinks as
            // the remaining term runs down, so ordinary time inside the listing
            // window cannot trip it — a principal movement the seller never
            // reviewed can. `completeLoanSale` stays callable past the window
            // (the seller's own deliberate act), where the stale projection is
            // not enforced.
            if (
                s.saleListingBoundsRecorded[loanId] &&
                block.timestamp <= s.saleListingBoundsExpiry[loanId]
            ) {
                uint256 sellerNet = proceeds > saleShortfall ? proceeds - saleShortfall : 0;
                uint256 floorNet = s.saleListingMinSellerNet[loanId];
                if (sellerNet < floorNet) {
                    revert SaleBelowSellerFloor(floorNet, sellerNet);
                }
                uint256 heldNow = s.heldForLender[loanId];
                uint256 heldCeiling = s.saleListingMaxHeldTransfer[loanId];
                if (heldNow > heldCeiling) {
                    revert SaleAboveHeldCeiling(heldCeiling, heldNow);
                }
            }
            // The shortfall exceeding what the buyer brought cannot net-settle;
            // fail closed with the named error.
            if (saleShortfall > proceeds) revert RateShortfallTooHigh();

            // #3629 — the seller's net is credited to the seller's OWN vault
            // as free balance, never paid to a wallet. #2440 — measured there:
            // while the listing's projection is enforced, the floor the seller
            // reviewed is checked against what actually arrived.
            {
                uint256 credited =
                    LibFacet.creditOwnVault(loan.principalAsset, originalLender, proceeds - saleShortfall);
                if (
                    s.saleListingBoundsRecorded[loanId] &&
                    block.timestamp <= s.saleListingBoundsExpiry[loanId] &&
                    credited < s.saleListingMinSellerNet[loanId]
                ) revert SaleBelowSellerFloor(s.saleListingMinSellerNet[loanId], credited);
            }
            if (saleShortfall > 0) {
                // #831 — vault-lock the buyer's receive: a buyer flagged AFTER
                // committing the sale must not brick the completion and strand
                // the committed seller. The shortfall parks frozen in the
                // buyer's OWN vault behind the #821 freeze.
                LibSanctionedLock.begin(s, newLender);
                LibFacet.depositForNewLender(
                    loan.principalAsset,
                    newLender,
                    saleShortfall,
                    loanId
                );
                LibSanctionedLock.end(
                    s, newLender, loanId, loan.principalAsset, saleShortfall
                );
            }
        } else if (saleShortfall > 0) {
            // #831 — same buyer-receive vault-lock as the branch above; the
            // seller (the caller here) funds the shortfall from their wallet.
            LibSanctionedLock.begin(s, newLender);
            LibFacet.depositFromPayerForLender(
                loan.principalAsset,
                originalLender,
                newLender,
                saleShortfall,
                loanId
            );
            LibSanctionedLock.end(
                s, newLender, loanId, loan.principalAsset, saleShortfall
            );
        }

        // NOTE: Principal transfer already happened in acceptOffer().
        // For Borrower-type offers, acceptOffer() withdraws principal from
        // Noah's (lender) vault and sends it to liam (borrower=offer.creator).
        // No second transfer needed here.

        // #597 — release the old lender's held-for-lender VPFI reservation
        // BEFORE the physical migration withdraws it below (else the #565
        // chokepoint bricks the withdraw). `loan.lender` is still the old
        // lender here. No-op for a non-VPFI / never-reserved loan. Re-reserved
        // on the new lender after the position migrates (below).
        LibEncumbrance.releaseLenderProceeds(loanId, loan.lender);
        // #998 S10 Class B (Codex fresh-round P2) — migrate the dedicated
        // active-held reservation off the OLD lender NOW, BEFORE the `priorHeldSale`
        // withdrawal below (the withdraw's free-balance guard subtracts
        // `encumbered[oldLender]`, so a still-locked reservation would revert the
        // sale). `loan.lender` is still the old lender here. No-op when nothing was
        // parked.
        LibEncumbrance.migrateActiveHeld(loanId, newLender);

        // Migrate only pre-existing heldForLender from old lender's vault to new lender's
        {
            if (priorHeldSale > 0) {
                _migrateHeldOnCompletion(
                    s, loan, loanId, originalLender, newLender, priorHeldSale
                );
            }
        }

        // #1123 — fail-closed movement gate before the completion-path migration
        // (same rationale as `sellLoanViaBuyOffer`). `from` = live lender holder.
        // #1123 — SALE gate (see the `sellLoanViaBuyOffer` rationale): block a
        // flagged/registered seller; register a flagged buyer (frozen receive
        // completes per #831).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                ProfileFacet.enforcePositionSaleMove.selector,
                LibPositionNFT.ownerOf(loan.lenderTokenId),
                newLender
            ),
            bytes4(0)
        );
        // Migrate live-loan lender position in one shot. (#998 S10 Class B —
        // `migrateLenderPosition` carries the dedicated active-held reservation to
        // `newLender` internally, before it re-anchors `loan.lender`.)
        LibLoan.migrateLenderPosition(loanId, newLender, originalLender);

        // #998 S10 (#1006) — the shortfall + migrated held above were parked into
        // the BUYER's (`newLender`) vault as `heldForLender`, claimed later via
        // `claimAsLender`. A flagged buyer is blocked at purchase while the oracle
        // is up; a buy-during-outage would otherwise slip through, so freeze that
        // held fail-closed keyed to the buyer. Routed through the cross-facet host
        // (Codex #1122-rework r1 P1) — the now registry-aware `mustFreezeParty` /
        // `sanctionsStatus` machinery is too heavy to inline into this
        // EIP-170-tight facet. The migration above made `ownerOf(lenderTokenId)`
        // == `newLender`, which the host resolves — the same address. No-op for a
        // clean buyer or when nothing was parked.
        if (s.heldForLender[loanId] > 0) {
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    EncumbranceMutateFacet.recordSanctionsFrozenClaimant.selector,
                    loanId,
                    true
                ),
                bytes4(0)
            );
        }

        // #597 — re-reserve the held-for-lender VPFI on the NEW lender, where it
        // now physically lives. `loan.lender` is now the new lender. Released to
        // the new lender at claim. Gated on VPFI.
        //
        // #998 S10 Class B (Codex fresh-round P2) — re-reserve only the
        // NON-active-held slice; the Class B active portion was already migrated to
        // the buyer in its dedicated ledger above, so re-reserving the full held
        // would double-count it (subset ⇒ no underflow).
        if (loan.principalAsset == s.vpfiToken) {
            uint256 nonActiveHeld = s.heldForLender[loanId] -
                s.heldForLenderEncumbered[loanId];
            LibEncumbrance.encumberLenderProceeds(
                loanId, loan.lender, loan.principalAsset, nonActiveHeld
            );
            // #1503 item 27 (#1817) — mirror of the direct route: the sale
            // moved VPFI through both parties' vaults (held migration off
            // the seller, held credit + settlement movements on the buyer),
            // so run the post-balance discount / staking checkpoint for
            // each. Cross-facet entry keeps the rollup body off this
            // EIP-170-tight facet. `originalLender` is the seller captured
            // before the migration; `newLender` is the buyer. The seller is
            // stamped only when their vault actually moved (Codex #1819 r3
            // P2) — the held migration is their sale-side vault movement, so
            // with none held their stamp would be an unrelated broadcast-
            // budget spend. (No buyer debit trough exists on THIS route: the
            // buyer's principal was escrowed in Diamond custody at accept,
            // so completion only credits their vault.)
            // No party stamps remain here (r6): the DEPARTED lender is
            // stamped at the held-withdrawal site, and the buyer at each
            // credit site — the rate-shortfall deposit and the held
            // migration. With neither movement (the legacy/manual-recovery
            // completion), nobody's vault moved and nothing may broadcast:
            // an exhausted push budget must not be able to revert the only
            // recovery hook (r6 P2).
        }

        // Old lender forfeits interaction rewards to treasury; new lender
        // gets a fresh entry covering the residual loan window. #1067 — routed
        // through the `transferLenderRewardEntry` self-hook so the O(1)
        // transfer body lives on InteractionRewardsFacet, off this tight
        // facet. ATOMIC with the settlement since #1503 item 12 — see
        // `_rewardHook` for why a failure here must not settle silently.
        _rewardHook(
            abi.encodeWithSelector(
                InteractionRewardsFacet.transferLenderRewardEntry.selector,
                loanId,
                newLender
            )
        );

        // ── Clean up temporary loan created by acceptOffer ──────────────────
        LibVaipakam.Loan storage tempLoan = s.loans[tempLoanId];

        // Burn both NFTs on the temporary loan
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector,
                tempLoan.lenderTokenId
            ),
            NFTBurnFailed.selector
        );
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.retirePosition.selector,
                tempLoan.borrowerTokenId
            ),
            NFTBurnFailed.selector
        );

        // Release liam's collateral that was locked when creating the
        // borrower-style sale offer. liam locked collateral into his vault
        // via createOffer(Borrower, ...) — release it into his own free
        // vault balance (payout rule, owner decision 2026-11-19).
        // #569 §4.6 (2026-06-13) — defensive lien release for the sale-
        // vehicle temp loan before returning its collateral. The lender-
        // side sale vehicle posts ZERO collateral today (`_buildSaleParams`
        // forces `collateralAmount = 0`), so the temp loan's lien is
        // empty and this is a no-op. It is wired defensively so that if
        // a future change ever lets a sale vehicle carry real collateral,
        // the policy's guard on the releases below clears. No-op on
        // NFT rentals (D-1). EncumbranceLifecycleMap.md §4.6.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                CollateralLienFacet.releaseCollateralLien.selector,
                tempLoanId
            ),
            bytes4(0)
        );
        if (tempLoan.collateralAssetType == LibVaipakam.AssetType.ERC20) {
            if (tempLoan.collateralAmount > 0) {
                LibVaultOutflow.releaseOwn(originalLender, LibVaultOutflow.ERC20, tempLoan.collateralAsset, 0, tempLoan.collateralAmount, tempLoanId, OutflowReason.COLLATERAL_RELEASE);
            }
        } else if (
            tempLoan.collateralAssetType == LibVaipakam.AssetType.ERC721
        ) {
            LibVaultOutflow.releaseOwn(originalLender, LibVaultOutflow.ERC721, tempLoan.collateralAsset, tempLoan.collateralTokenId, 1, tempLoanId, OutflowReason.COLLATERAL_RELEASE);
        } else if (
            tempLoan.collateralAssetType == LibVaipakam.AssetType.ERC1155
        ) {
            LibVaultOutflow.releaseOwn(originalLender, LibVaultOutflow.ERC1155, tempLoan.collateralAsset, tempLoan.collateralTokenId, tempLoan.collateralQuantity, tempLoanId, OutflowReason.COLLATERAL_RELEASE);
        }

        // Mark temp loan as Repaid with zeroed-out claim records so
        // ClaimFacet's NothingToClaim check won't create a stuck artifact.
        // #1503 item 26 — the INTERNAL-VEHICLE transition: validated edge,
        // no metrics hook, no LoanStatusChanged. The vehicle was never
        // counted, indexed, or announced at initiation (the paired skips in
        // LoanFacet), so the ordinary transition would decrement an active
        // count it never incremented and hand indexers a status edge for a
        // loan they were never told exists.
        //
        // Routed by REGIME, not by code version, and the regime is read from
        // the vehicle's own durable mark. A vehicle accepted BEFORE item 26
        // carries no mark: its creation was announced, so its terminal must be
        // announced too or the row a consumer built from `LoanInitiated` sits
        // Active forever.
        //
        // Whether it was COUNTED is a SEPARATE question (Codex #1825 r1) and
        // must not be inferred from the same signal: a loan predating the
        // counter layer or its backfill can be announced yet absent from the
        // active set, and deciding both from active-list membership would
        // close such a vehicle silently — reintroducing the exact #1782
        // defect. So membership decides only the decrement.
        if (LibMetricsHooks.isInternalVehicle(s, tempLoanId)) {
            LibLifecycle.transitionInternalVehicle(
                tempLoan,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.Repaid
            );
        } else {
            LibLifecycle.transitionLegacyVehicle(
                tempLoan,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.Repaid,
                s.activeLoanIdsListPos[tempLoanId] != 0
            );
        }
        // Set claimed=true so neither party needs to (or can) claim.
        s.lenderClaims[tempLoanId] = LibVaipakam.ClaimInfo({
            asset: tempLoan.principalAsset,
            amount: 0,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: true
        });
        s.borrowerClaims[tempLoanId] = LibVaipakam.ClaimInfo({
            asset: tempLoan.collateralAsset,
            amount: 0,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: true
        });

        // #951 (Codex #959) — the sale offer is consumed; clear both link
        // directions so the loan is no longer marked as having a live listing.
        // The loan stays Active (the buyer is now its lender), so without this the
        // new owner could never list their freshly-acquired position (the
        // one-listing-per-loan guard in createLoanSaleOffer would reject it).
        delete s.loanToSaleOfferId[loanId];
        delete s.saleOfferToLoanId[saleOfferId];
        // #1503 item 4 — the bounds belong to THIS listing; leaving them would
        // apply them to the next one.
        LibSaleListing.clearSellerBounds(s, loanId);

        emit LoanSaleCompleted(loanId, originalLender, newLender);
    }

    /// @dev The `priorHeldSale > 0` migration leg of `_completeLoanSaleImpl`,
    ///      in its OWN frame: the host sits at the viaIR stack ceiling, and
    ///      the r6 mutation-site checkpoints tipped it over — this leg's
    ///      temporaries (the pay-asset pick, the withdraw encode, the two
    ///      stamps) now live here instead.
    ///
    ///      #597 Codex #672 P2 — the sanctions exemption around the from-side
    ///      withdrawal: the departed `originalLender` is LOSING custody, so
    ///      the Tier-1 vault gate must not brick the sale for the unflagged
    ///      seller. Address-scoped; the host is `nonReentrant`.
    ///
    ///      #1817 (Codex #1819 r6 P1) — the DEPARTED lender is checkpointed
    ///      at their post-withdraw balance, between the held debit and the
    ///      buyer-side redeposit: in a self-purchase (originalLender ==
    ///      newLender) the deposit returns the same vault to positive, and a
    ///      stamp taken only afterwards would observe positive -> positive
    ///      across a real zero. The BUYER is stamped after the credit (r6 P2
    ///      — stamps live where the vault moves, so a completion that moves
    ///      nothing stays broadcast-free).
    ///
    ///      #831 — `depositLocked` vault-locks the buyer-side receive so a
    ///      buyer flagged after committing cannot brick the completion
    ///      (T-051 — the Diamond-side transfer ticks the tracked counter).
    function _migrateHeldOnCompletion(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        address originalLender,
        address newLender,
        uint256 priorHeldSale
    ) private {
        address payAsset = loan.assetType == LibVaipakam.AssetType.ERC20
            ? loan.principalAsset
            : loan.prepayAsset;
        // #2440 — a voluntary sale: both hops are refused unless all of the
        // held amount arrived, so `heldForLender` keeps naming exactly what
        // the buyer's vault holds and nothing is drawn from the Diamond's
        // other balance.
        s.consolidationMoveFromUser = originalLender;
        LibVaultOutflow.toDiamondExact(originalLender, payAsset, priorHeldSale, loanId, OutflowReason.SALE);
        s.consolidationMoveFromUser = address(0);
        LibSanctionedLock.depositLockedInFull(s, newLender, loanId, payAsset, priorHeldSale);
    }

    function _rewardHook(bytes memory data) private {
        // #1503 item 12 — ATOMIC with settlement, no longer best-effort. Every
        // sale quote discloses the seller's reward forfeiture and the buyer's
        // residual entry as a cost line, and a mandatory disclosure of a
        // best-effort effect is a promise the protocol does not keep: a
        // swallowed failure here settles the sale with the seller's entry
        // un-forfeited and no residual for the buyer, in silence. The transfer
        // body (`LibInteractionRewards.transferLenderEntry`) is pure O(1)
        // storage bookkeeping with its own early-returns for "program not
        // active" and "no entry" — on a properly-cut diamond it cannot revert,
        // so the only failure this bubbles in practice is the deploy-drift
        // case (InteractionRewardsFacet's selector unrouted), which is exactly
        // the case that must not settle silently.
        (bool ok, bytes memory ret) = address(this).call(data);
        if (!ok) {
            if (ret.length > 0) {
                assembly {
                    revert(add(32, ret), mload(ret))
                }
            }
            revert RewardMigrationFailed();
        }
    }
}
