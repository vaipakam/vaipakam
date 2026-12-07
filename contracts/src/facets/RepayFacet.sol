// src/facets/RepayFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibRepaymentPayer} from "../libraries/LibRepaymentPayer.sol";
import {LibFallbackCustody} from "../libraries/LibFallbackCustody.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {StandingInstructionFacet} from "./StandingInstructionFacet.sol";
import {VaultRepayFacet} from "./VaultRepayFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {VPFIDiscountFacet} from "./VPFIDiscountFacet.sol";


/**
 * @title RepayFacet
 * @author Vaipakam Developer Team
 * @notice Loan repayment, partial repayment, and NFT auto-deduction for the
 *         Vaipakam P2P lending platform.
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable.
 *
 *      Three entry points:
 *        {repayLoan}        — full repayment closing the loan.
 *        {repayPartial}     — reduces outstanding principal (ERC-20) or
 *                             remaining rental days (NFT).
 *        {autoDeductDaily}  — permissionless daily deduction for NFT
 *                             rentals (deducts one day's fee from the
 *                             borrower's vaulted prepay).
 *
 *      Interest model (per-loan flag `useFullTermInterest`):
 *        true  → full-term interest regardless of elapsed time.
 *        false → pro-rata interest based on actual elapsed days.
 *      Late fees: 1% first overdue day + 0.5%/day, capped at 5% of
 *      principal (see {LibVaipakam.calculateLateFee}).
 *      Fee distribution: {LibEntitlement.splitTreasury} routes the loan's
 *      snapshotted treasury fee to treasury; remainder to the lender.
 *      For ERC-20 loans the settlement math is computed atomically by
 *      {LibSettlement.computeRepayment}.
 *
 *      Grace-period enforcement: repay is allowed up to the loan's
 *      effective grace end ({LibLoanClock.graceEnd}: maturity plus
 *      `gracePeriod(durationDays)`, both moved by any global pause since
 *      the loan started); after that, {DefaultedFacet} is the only
 *      resolution path.
 *
 *      FallbackPending cure: {repayLoan} accepts the FallbackPending
 *      status and transitions to Repaid. #1566 slice 2 — the fallback
 *      custody already rests in the borrower's vault under the collateral
 *      lien (the `fallbackVaultCustody` row), so the cure moves no tokens:
 *      it refuses a legacy Diamond-held row by name
 *      (`FallbackCustodyNotVaultHeld`) and returns the row to the ordinary
 *      pledge.
 *      REFRESH TOGETHER: {FallbackCustodyFacet, RiskFacet, DefaultedFacet,
 *      ClaimFacet, AddCollateralFacet, RepayFacet, RiskMatchLiquidationFacet}
 *      share that one custody rule. Pre-slice-2 code here would re-deposit a
 *      cured row out of the Diamond's own balance although slice-2 producers
 *      left it in the vault.
 */
contract RepayFacet is DiamondReentrancyGuard, IVaipakamErrors {
    using SafeERC20 for IERC20;

    /// @notice Emitted when a loan is successfully repaid.
    /// @param loanId The ID of the repaid loan.
    /// @param repayer The address that submitted the repayment (may differ from borrower).
    /// @param interestPaid The interest paid (full-term or pro-rata based on per-loan config).
    /// @param lateFeePaid The late fee paid (if applicable).
    /// @param outstandingPrincipal Post-repay `loan.principal`. Always 0
    ///        on a successful full repay (the loan transitions to
    ///        `Repaid` / `Settled` here).
    /// @param accruedInterest Interest accrued AT EMIT TIME against the
    ///        post-repay principal. Per D15, emitted as the as-of-emit
    ///        snapshot; consumers must recompute on display freshness.
    ///        Always 0 on full repay (no remaining principal to accrue).
    /// @param newStatus Post-repay `LoanStatus` — `Repaid` for the
    ///        deferred-claim path, otherwise per the lifecycle library.
    /// @param lateFeeFrom #3778 — the due date the late fee was measured
    ///        from: the loan's maturity moved by pauses and by any sequencer
    ///        outage ({LibLoanClock.lateFeeStart}) at the repayment. The
    ///        repayment was on time iff its block time is not after it.
    /// @custom:event-category state-change/loan-mutation
    event LoanRepaid(
        uint256 indexed loanId,
        address indexed repayer,
        uint256 interestPaid,
        uint256 lateFeePaid,
        uint256 outstandingPrincipal,
        uint256 accruedInterest,
        LibVaipakam.LoanStatus newStatus,
        uint256 lateFeeFrom
    );

    /// @notice Full settlement breakdown for an ERC-20 loan being closed
    ///         (repayLoan or precloseDirect). Emitted in addition to the
    ///         status-specific event so indexers can reconstruct the exact
    ///         amounts routed to treasury vs. lender without re-reading storage.
    /// @dev Invariant: `treasuryShare + lenderShare == interest + lateFee`.
    ///      `principal` is the amount returned to the lender's vault as claimable.
    /// @custom:event-category informational/settlement
    event LoanSettlementBreakdown(
        uint256 indexed loanId,
        uint256 principal,
        uint256 interest,
        uint256 lateFee,
        uint256 treasuryShare,
        uint256 lenderShare
    );

    /// @notice Emitted when a partial repayment is made.
    /// @param loanId The ID of the loan.
    /// @param payer Who paid (#3779): the renter on a rental; on an ERC-20
    ///        loan, anyone not on the lender's side.
    /// @param amountRepaid The partial amount repaid (principal or days' fees).
    /// @param newPrincipal The updated principal (for ERC20) or duration (for NFT).
    /// @param accruedInterest Interest accrued at emit time against the
    ///        new (post-repay) principal. The accrual clock is reset
    ///        inside the partial-repay path right before this emit, so
    ///        this value is 0 in the same-block — a confirmation that
    ///        the clock was reset rather than rolled forward.
    ///        EventSourcingAudit §3.10.
    /// @custom:event-category state-change/loan-mutation
    event PartialRepaid(
        uint256 indexed loanId,
        address indexed payer,
        uint256 amountRepaid,
        uint256 newPrincipal,
        uint256 accruedInterest
    );

    /// @notice The late fee a partial repayment paid on the principal it
    ///         retired after the loan's due date: the one late-fee rate
    ///         ({LibVaipakam.lateFeeOnPrincipal}) on that part of the
    ///         principal, so retiring the principal in parts owes the same
    ///         fee the whole would. It is split like interest (the treasury's
    ///         ordinary share, the rest to the lender position) and is part
    ///         of the interest figures the payment's other records carry.
    ///         The principal left keeps its own late fee, charged when it is
    ///         repaid. Not emitted when no late fee is due.
    /// @param loanId           The loan.
    /// @param principalRetired The principal the payment retired.
    /// @param lateFee          The late fee charged on it.
    /// @param lateFeeFrom      The due date the fee was measured from
    ///                         ({LibLoanClock.lateFeeStart}).
    /// @custom:event-category informational/settlement
    event PartialRepayLateFee(
        uint256 indexed loanId,
        uint256 principalRetired,
        uint256 lateFee,
        uint256 lateFeeFrom
    );

    // ─── T-034 Periodic Interest Payment events ───────────────────────────

    // `PeriodicInterestSettled` / `RepayPartialPeriodAdvanced` for the inline
    // advance are declared on {LibPeriodicInterest}, which emits them (#2731).

    // Facet-specific errors (shared errors inherited from IVaipakamErrors)
    error RepaymentPastGracePeriod();
    error InsufficientPrepay();
    error InsufficientPartialAmount();
    /// @notice Reverted when {repayPartial} is asked to retire the full
    ///         remaining ERC-20 principal (`partialAmount >= loan.principal`).
    ///         #921 item 3 — the partial path only decrements principal; it does
    ///         NOT run settlement, collateral release, or NFT burns, so accepting
    ///         a full-principal "partial" left the loan Active at principal 0 (a
    ///         zombie) with close-out stranded behind a separate {repayLoan}.
    ///         Callers retiring the whole principal must use {repayLoan}. Mirrors
    ///         `SwapToRepayPartialFacet.PartialWouldRetireFullPrincipal`.
    error PartialWouldRetireFullPrincipal();
    /// @notice Reverted when {repayPartial} is called on a loan whose
    ///         `allowsPartialRepay` flag is false. The flag is
    ///         lender-controlled — set on the offer at create-time
    ///         (lender offers) or carried from the source offer at
    ///         loan init (borrower offers, where the lender's accept
    ///         is consent to the borrower's create-time request).
    ///         Default-false: every loan must opt in explicitly.
    error PartialRepayNotAllowed();
    /// @notice Pass-2 A2 (#1190) — reverted when a partial repayment would
    ///         LOWER the loan's health factor. A partial reduces principal and
    ///         resets accrued interest with collateral still liened, so HF
    ///         strictly improves in practice; this is a defensive monotonicity
    ///         guard replacing the old (inverted) `HF >= 1.5 admission floor`
    ///         gate, which blocked exactly the deleveraging the lender wants.
    error PartialRepayWorsensHealthFactor(uint256 hfBefore, uint256 hfAfter);

    /**
     * @notice Repays an active loan in full.
     * @dev Caller must approve totalDue (from calculateRepaymentAmount).
     *      Handles ERC20/NFT differently: For ERC20, pays principal + interest/late.
     *      For NFT, deducts accrued rental from prepay, refunds unused + buffer.
     *      Distributes fees: 99% lender, 1% treasury.
     *      Releases collateral/resets renter, burns NFTs, sets status Repaid.
     *      Reverts if past grace. For NFT rentals, reverts if not borrower
     *      (rental fees are deducted from borrower's vaulted prepayment).
     *      For ERC-20 loans, any address may repay on the borrower's behalf
     *      EXCEPT the loan's lender or the current owner of the lender-side
     *      Vaipakam NFT — repaying your own loan is economically degenerate
     *      (you pay yourself principal+interest minus the 1% treasury cut)
     *      and is almost certainly a misclick. Reverts
     *      {LenderCannotRepayOwnLoan} in that case. Collateral claim rights
     *      remain tied to the borrower's Vaipakam NFT.
     *      Emits LoanRepaid.
     *      Open during a global pause (#668 / #935, owner decision D2):
     *      a borrower can always lower their risk, so this route carries no
     *      `whenNotPaused`. Per-asset pause rules, the reentrancy guard and
     *      the sanctions rule still apply, and the grace deadline it checks
     *      is the effective one ({LibLoanClock}), which the pause extends.
     * @param loanId The loan ID to repay.
     */
    function repayLoan(uint256 loanId) external nonReentrant {
        // #3681 — the "repay at the due date" standing instruction reaches
        // this same entry by self-call, having bound the holder whose payment
        // reserve pays (StandingInstructionFacet.runDueRepayment). The
        // reserve then pays exactly what a wallet would: same amounts,
        // splits and events, the holder named as payer. Any other caller,
        // a self-call with no binding included, pays from its wallet.
        // #4211 — and the vault-paid repayment reaches it the same way, bound
        // to the payer whose own free vault balance pays (VaultRepayFacet).
        (address boundPayer, uint8 source) = _takeBoundPayer(loanId);
        address payer = boundPayer == address(0) ? msg.sender : boundPayer;
        // T-090 v1.1 (#389) §5.8 — block voluntary close while an
        // intent-based swap-to-repay commit is live: its lot is promised
        // to a live LOP order that may still fill, so closing the loan
        // here would settle collateral that order can still take.
        LibVaipakam.assertNoLiveIntentCommit(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // #594 — full repay is a BOTH-SIDE close-out: it deposits lender
        // proceeds to `loan.lender`, reads yield-fee VPFI consent from it, and
        // closes lender rewards on it, while the borrower's collateral returns
        // to `loan.borrower`. Consolidate each side whose NFT may have moved so
        // proceeds/collateral route to the current holders. Skip-not-block; a
        // FallbackPending loan is excluded on both sides (cured below).
        // Both sides in one self-call to ConsolidationFacet (same order, same
        // Tier2CloseOut rule), which inlines the orchestrator once (#658).
        _consolidateBothSides(loanId);
        // FallbackPending is accepted: a full repay cures the failed
        // liquidation and clears the snapshot. The fallback custody is
        // already in the borrower vault under the lien (#1566 slice 2), so
        // the cure only returns that row to the ordinary pledge (below).
        if (
            loan.status != LibVaipakam.LoanStatus.Active &&
            loan.status != LibVaipakam.LoanStatus.FallbackPending
        ) revert InvalidLoanStatus();
        bool curingFallback = loan.status == LibVaipakam.LoanStatus.FallbackPending;
        // #998 S10 (#1006) — a cure supersedes the abandoned fallback-ENTRY freeze,
        // so clear the entry markers up front and let the fresh terminal re-stamp
        // below be authoritative (a stale flagged marker must not fail-close a
        // now-clean holder's claim during an oracle outage). No-op for a normal
        // Active repay that never had a marker.
        //
        // Codex r2 P1 — but PRESERVE a LENDER marker that still backs
        // partial-internal-match proceeds: `heldForLender > 0` means an earlier
        // Active partial match parked a leg's proceeds under a legitimately-set
        // frozen claimant unrelated to this fallback episode. Clearing it would let
        // those prior held proceeds release with no fail-closed marker. The borrower
        // side has no such cross-episode accumulator, so it always clears.
        if (curingFallback) {
            // #1566 slice 2 — refuse a legacy Diamond-held fallback row by
            // name before this cure changes any state (owner decision
            // O1 = A: fresh deploys only, no migration). The cure below
            // assumes the custody is in the borrower's vault under the lien;
            // on a Diamond-held row it would close the loan with the custody
            // still resting in the Diamond.
            LibFallbackCustody.requireVaultHeld(loanId);
            if (s.heldForLender[loanId] == 0) {
                LibSanctionedLock.clearFrozenClaimant(s, loanId, true);
            }
            LibSanctionedLock.clearFrozenClaimant(s, loanId, false);
        }

        // Block lender-side self-repayment. Two checks because `loan.lender`
        // and `ownerOf(lenderTokenId)` can diverge after a free-form ERC-721
        // transfer (the storage field is updated by `sellLoanViaBuyOffer`
        // and the loan-sale completion path, but a plain `transferFrom`
        // mid-loan moves NFT custody without touching `loan.lender`). The
        // canonical authority is NFT ownership, but we additionally guard
        // the storage field for defence-in-depth. Skipped for NFT rentals,
        // which intentionally require borrower (= renter) repayment to
        // settle the rental period — the lender-side check has no meaning
        // there since rental fees are deducted from a borrower-funded
        // prepay vault regardless of caller.
        // #3779 — and a payer who is not the borrower position's holder is
        // screened like a new deposit; the holder is never refused.
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            LibAuth.requireRepaymentPayer(loan, payer);
        }

        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        // #1000 (S2) — the grace gate blocks an ORDINARY (Active) repayment past
        // graceEnd (that loan must go through DefaultedFacet). But a
        // FallbackPending CURE only exists past graceEnd (a time-based default
        // fires there), and the spec twice promises the borrower may still fully
        // repay to cancel the fallback before the lender claim executes. So a
        // cure is exempt: it fully compensates the lender (principal + interest
        // incl. grace accrual + late fees), so there is no lender-side harm.
        if (!curingFallback && block.timestamp > graceEnd) {
            revert RepaymentPastGracePeriod();
        }

        uint256 interest; // Or rental fee
        uint256 lateFee = LibVaipakam.calculateLateFee(loanId);

        // #569 Codex #572 round-4 P2 — the collateral-lien release is NO
        // LONGER done here. On the ERC20-loan path the borrower's
        // collateral STAYS in their vault as a `borrowerClaims` row and
        // is withdrawn later by `ClaimFacet.claimAsBorrower`; releasing
        // the lien at this terminal would let the stored borrower drain
        // that collateral (via `withdrawVPFIFromVault`) before a
        // transferee claimant claims it. The release is now done
        // atomically inside `claimAsBorrower`, immediately before the
        // claim withdrawal. The NFT-rental branch below never had a lien
        // to release (D-1: rentals are not liened — its `prepayAsset`
        // withdrawals see `encumbered == 0` at the guard), so dropping
        // the pre-branch release is a no-op for rentals.

        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            // ERC20 loan: Interest + late fee. Build the immutable settlement
            // plan first (phase 1, pure math); all downstream transfers and
            // claim writes consume the plan verbatim (phase 2).
            LibSettlement.ERC20Settlement memory plan = LibSettlement.computeRepayment(
                loan,
                lateFee,
                block.timestamp
            );
            interest = plan.interest;
            // #1832 — terminal seam of the lifetime interest counter.
            LibMetricsHooks.onInterestPaid(loan, plan.interest + plan.lateFee);

            // Lender Yield Fee discount (Tokenomics §6): when the lender has
            // platform-level VPFI-discount consent AND holds >= the required
            // VPFI in vault, the 1% treasury cut is paid in VPFI from the
            // lender's vault and the lender keeps 100% of interest+lateFee
            // in the lending asset. tryApplyYieldFee returns (false, 0) on
            // any precondition failure — we then fall through to the normal
            // ERC-20 split.
            // #1354 §F2 / #1383 — eligibility is `consent OR lenderMode ==
            // Full`; the resolve host runs the whole VPFI-payment-then-direct-
            // reduction delivery and emits the analytics passthrough itself.
            // Keyed on the CURRENT lender-NFT holder (not `loan.lender`): the
            // terminal consolidation is skip-not-block, so keying on the live
            // `ownerOf(lenderTokenId)` resolves the discount + any VPFI debit for
            // the right party even when consolidation was skipped (Codex #1387
            // P1). Routing through the host (rather than inlining
            // `LibVPFIDiscount.resolveLenderYieldFee`) keeps the delivery
            // bytecode off this at-EIP-170 facet — headroom the repayPartial
            // secondary path below also needs (#1383).
            (uint256 lenderExtra, uint256 newTreasury) = _hostResolveLenderYieldFee(
                loan.id,
                LibPositionNFT.ownerOf(loan.lenderTokenId),
                plan.interest + plan.lateFee,
                plan.treasuryShare
            );
            if (lenderExtra > 0) {
                plan.lenderShare += lenderExtra;
                plan.lenderDue = plan.principal + plan.lenderShare;
                plan.treasuryShare = newTreasury;
            }

            // Both legs leave through one host (#3669, #3681): a hand repayment's
            // from the payer's wallet (SettlementLegFacet), a reserve-paid one's
            // from the holder's released reserve (StandingInstructionFacet). The
            // treasury share goes first; a leg the token refuses waits, liened,
            // in the payer's own vault, and the repayment still completes. The
            // lender due lands in the stored lender's vault behind the
            // receive-side exemption (#821), frozen behind the claim gate.
            // The treasury share's floor is cut from the interest (#3649
            // stage 3), so a parked share keeps it.
            ITreasuryFeeHost.FeeBasis memory basis =
                LibFeeFloor.interest(plan.interest + plan.lateFee, LibVaipakam.effectiveTreasuryFeeBps(loan));
            bool parked = abi.decode(
                LibFacet.crossFacetCallReturn(
                    source == LibRepaymentPayer.FROM_RESERVE
                        ? abi.encodeCall(
                            StandingInstructionFacet.payRepaymentFromReserve,
                            (loanId, payer, plan.treasuryShare, plan.lenderDue, basis)
                        )
                        : source == LibRepaymentPayer.FROM_VAULT
                            ? abi.encodeCall(
                                VaultRepayFacet.payRepaymentFromVault,
                                (loanId, payer, plan.treasuryShare, plan.lenderDue, basis)
                            )
                            : abi.encodeCall(
                                SettlementLegFacet.payRepaymentLegs,
                                (loanId, payer, loan.principalAsset, plan.treasuryShare, plan.lenderDue, basis)
                            ),
                    VaultDepositFailed.selector
                ),
                (bool)
            );
            // #998 S10 (#1006 / #1132) — both holders' fail-closed markers are
            // recorded centrally at the `Repaid` transition (terminalizeFromAny).

            // Record lender's claimable (principal + interest). heldForLender handled by ClaimFacet.
            uint256 lenderKept = LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
                asset: loan.principalAsset,
                amount: plan.lenderDue,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            }));
            // #592 — the lender proceeds were just deposited into the
            // (possibly transferred-away) stored lender's vault and are owed to
            // the CURRENT lender-position holder via the claim above. VPFI is
            // the one principal asset with a user-facing tracked-balance exit
            // (`withdrawVPFIFromVault`), so reserve the proceeds against that
            // unstake path until the holder claims (released path-agnostically
            // in `ClaimFacet._claimAsLenderImpl`). No-op for non-VPFI principal.
            if (!parked && loan.principalAsset == s.vpfiToken) {
                LibEncumbrance.encumberLenderProceeds(
                    loanId, loan.lender, loan.principalAsset, lenderKept
                );
            }

            // Record borrower's claimable (collateral stays in borrower's vault)
            s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
                asset: loan.collateralAsset,
                amount: loan.collateralAmount,
                assetType: loan.collateralAssetType,
                tokenId: loan.collateralTokenId,
                quantity: loan.collateralQuantity,
                claimed: false
            });
            // #998 S10 (#1006 / #1132) — the returned collateral is claim-gated
            // (`claimAsBorrower`); repay is a Tier-2 close-out that completes even
            // for a flagged borrower holder. The fail-closed borrower marker is
            // recorded centrally at the `Repaid` transition (terminalizeFromAny).

            emit LoanSettlementBreakdown(
                loanId,
                plan.principal,
                plan.interest,
                plan.lateFee,
                plan.treasuryShare,
                plan.lenderShare
            );

            // #1383 — the yield-fee VPFI-discount analytics event is now emitted
            // by the resolve host (`_hostResolveLenderYieldFee`), so no separate
            // passthrough is needed here.

            // Phase-2 reward accrual close (docs/TokenomicsTechSpec.md §4).
            // Borrower side is CLEAN only on in-grace full repayment; a
            // FallbackPending cure is a post-grace recovery, not a clean
            // term. Lender never forfeits via the repay path — the
            // early-withdrawal sale path is the only lender-forfeit route.
            LibInteractionRewards.closeLoan(
                loanId,
                /* borrowerClean */ !curingFallback,
                /* lenderForfeit */ false
            );
        } else {
            // NFT rental: only borrower can repay (fees come from borrower's vaulted prepayment)
            LibAuth.requireBorrower(loan);
            // Deduct accrued from prepay, excluding days already
            // deducted by autoDeductDaily. lastDeductTime advances by ONE_DAY
            // per auto-deduction, so (lastDeductTime - startTime) / ONE_DAY
            // gives the count of already-paid days (`consumedRentalDays`,
            // the Pass-2 D1 #1188 guarded derivation both branches read).
            // #3170 — no blanket refusal of an empty prepayment: a rental whose
            // whole term was prepaid by a partial repay has `prepayAmount == 0`
            // and owes no rent, only the late fee (from the buffer), so it must
            // still settle here. Rent alone is bounded by the prepayment below.

            if (loan.useFullTermInterest) {
                // Pass-2 D1 (#1188) — `durationDays` is now the IMMUTABLE
                // origination term; the REMAINING (unpaid) full-term days is
                // `remainingRentalDays` (term − days already consumed via
                // `lastDeductTime`). Using `durationDays` here would re-charge
                // the already-deducted days.
                interest = loan.principal * LibVaipakam.remainingRentalDays(loan);
            } else {
                // #901 — accrued, unpaid days capped at the agreed term. Rent
                // past maturity is the late fee's concern below, never extra
                // rent days, so a rental repaid inside grace stays within its
                // prepayment instead of reverting `InsufficientPrepay`.
                interest = loan.principal * LibVaipakam.accruedUnpaidRentalDays(loan);
            }

            // #998 S8 (#1004) — the rental late fee is based on the whole
            // agreed rent (`principal × durationDays`, the immutable term,
            // #3170; capped at the pre-funded buffer), NOT the one-day `loan.principal` base that the shared
            // `calculateLateFee` (computed at the top of this fn for the ERC-20
            // path) uses. Override it here for the rental branch.
            lateFee = LibVaipakam.calculateRentalLateFee(loanId);

            // Rent is paid only out of the prepayment; the buffer funds the
            // late fee alone, so rent never draws on it (#3170).
            if (interest > loan.prepayAmount) revert InsufficientPrepay();

            // The late fee is funded from the pre-funded 5% `bufferAmount`
            // (swept at resolution), not from `prepayAmount`. A full-term late
            // rental has `interest == prepayAmount`, so any positive late fee
            // would revert `InsufficientPrepay` if the buffer weren't in the
            // budget. The rental-fee cap ≤ buffer bps guarantees the buffer
            // covers it; the refund below returns the unused prepay + buffer.
            uint256 totalDue = interest + lateFee;
            if (totalDue > loan.prepayAmount + loan.bufferAmount) {
                revert InsufficientPrepay();
            }

            (uint256 treasuryShare, uint256 lenderShare) = LibEntitlement.splitTreasury(
                loan,
                totalDue
            );

            // The rental's two legs leave the prepay through the settlement
            // host (SettlementLegFacet.payRentalLegs), sourced from the STORED
            // `loan.borrower`'s vault, where the prepay was deposited at
            // origination, never from `msg.sender`'s: after a protected-account
            // replacement the caller is the borrower's manager, whose own vault
            // holds no prepay (the same rule as the rental preclose, #574). The treasury
            // share (#2440 accrued as it arrived, #3669 parked when refused)
            // and the lender's share, exact, into the stored lender's vault
            // behind the receive-side exemption (#821), so a flagged party on
            // either side never bricks the rental repayment.
            LibFacet.crossFacetCall(
                abi.encodeCall(
                    SettlementLegFacet.payRentalLegs,
                    (loanId, loan.borrower, loan.prepayAsset, treasuryShare, lenderShare)
                ),
                VaultDepositFailed.selector
            );
            // #998 S10 (#1006 / #1132) — both holders' fail-closed markers are
            // recorded centrally at the `Repaid` transition (terminalizeFromAny).

            // Record lender's claimable rental fees. heldForLender handled by ClaimFacet.
            LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
                asset: loan.prepayAsset,
                amount: lenderShare,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            }));

            // Borrower's refund (unused prepay + buffer) stays in their vault.
            // Order the subtraction as (prepay + buffer) − totalDue so it can't
            // underflow when the late fee draws on the buffer (totalDue may now
            // exceed prepayAmount alone). Guard above ensures totalDue ≤ pool.
            uint256 refund = (loan.prepayAmount + loan.bufferAmount) - totalDue;
            s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
                asset: loan.prepayAsset,
                amount: refund,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            });
            // #998 S10 (#1006 / #1132) — the rental refund is a borrower claim too;
            // the fail-closed borrower marker is recorded centrally at the `Repaid`
            // transition (terminalizeFromAny) — matching the ERC-20 repay/preclose paths.

            // Reset renter immediately (operational — rental is over)
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaultFactoryFacet.vaultSetRentalUser.selector,
                    loan.id,
                    address(0),
                    0
                ),
                NFTRenterUpdateFailed.selector
            );
            // Note: the rented NFT (ERC-721 or ERC-1155) was vault-escrowed in
            // the lender's vault at rental creation (the vault-custody model —
            // NOT left in the lender's wallet). At repay only the ERC-4907
            // `user` is reset to address(0); the NFT itself needs no movement.

            // Phase-2 reward accrual close (docs/TokenomicsTechSpec.md §4).
            // NFT rentals have no fallback/cure path; reaching repayLoan
            // successfully means the rental closed cleanly.
            LibInteractionRewards.closeLoan(
                loanId,
                /* borrowerClean */ true,
                /* lenderForfeit */ false
            );
        }

        // Update NFT status to Loan Repaid — burns happen in ClaimFacet after claim
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.borrowerTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanRepaid
            ),
            NFTStatusUpdateFailed.selector
        );

        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.lenderTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanRepaid
            ),
            NFTStatusUpdateFailed.selector
        );

        // T-086 follow-up to step 14 — atomically clear any active prepay
        // listing for this loan BEFORE flipping the status. This:
        //   • revokes the vault's ERC-1271 binding for the listing's
        //     orderHash (any subsequent `Seaport.fulfillOrder` reverts)
        //   • releases the borrower-position-NFT lock
        //   • clears the diamond / executor / vault bookkeeping
        // Idempotent no-op when no listing is live. Closes the
        // acknowledged tech-debt comment in
        // {NFTPrepayListingFacet.cancelPrepayListing}: terminals
        // previously left stale listing bookkeeping that only the
        // borrower-side cancel-anytime escape could mop up. Placement
        // is after every safeTransferFrom has committed, so we know
        // the lender is paid before declaring the listing dead.
        LibPrepayCleanup.clearActiveListing(loan, loanId);

        // Active or FallbackPending both legally transition to Repaid here
        // (normal close or cure-by-repay). LibLifecycle validates the edge.
        // #1132 (S10 central enforcement) — route through `terminalizeFromAny`
        // so the validated transition AND both holders' fail-closed markers land
        // in one place (the per-branch standalone registers were folded here).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalizeFromAny.selector,
                loanId,
                LibVaipakam.LoanStatus.Repaid
            ),
            bytes4(0)
        );
        // #407 PR 4 (T-407-B, 2026-06-12) — collateral lien release
        // moved to BEFORE the asset-type branch above (line ~296) so
        // the NFT-rental path's mid-flow vault withdraws clear the
        // {VaultFactoryFacet.vaultWithdrawERC20} guard. See the
        // explanatory comment at the new call site.

        // Fallback cure (#1566 slice 2): the fallback custody never left
        // `loan.borrower`'s vault. `FallbackCustodyFacet.enterFallback`
        // deposited it there under the collateral lien, and every
        // FallbackPending top-up was liened on arrival, so the vault already
        // holds `collateralAmount` under a lien of exactly that size: the
        // borrower claim recorded above is satisfiable as is and stays
        // protected through the Repaid -> claim gap (`claimAsBorrower`
        // releases the lien atomically). Nothing moves. The snapshot is
        // wiped first, so the lender cannot double-dip, then the row returns
        // to the ordinary pledge (`ReturnedToPledge`; its tier notify
        // re-derives the VPFI exclusion against the Repaid status the
        // terminalize above set). The former re-deposit and re-lien by
        // `held` would pay the custody twice and double the lien.
        if (curingFallback) {
            delete s.fallbackSnapshot[loanId];
            LibFallbackCustody.returnToPledge(loanId);
            // #630 — drop any Role-B cash-exit opt-in on cure; a later fallback
            // must be re-authorized by the then-current lender-NFT owner.
            delete s.lenderBackstopOptIn[loanId];
        }

        // §3.7 — full repay terminates the loan: outstandingPrincipal &
        // accruedInterest are both 0; newStatus is whatever the lifecycle
        // library just transitioned to (typically `Repaid`).
        emit LoanRepaid(
            loanId,
            payer,
            interest,
            lateFee,
            /* outstandingPrincipal */ 0,
            /* accruedInterest */ 0,
            loan.status,
            LibLoanClock.lateFeeStart(loan, block.timestamp)
        );
    }

    /**
     * @notice Makes a partial repayment on an active loan.
     * @dev For ERC20: Repays specified principal amount + accrued interest to date. Updates loan.principal.
     *      For NFT: Repays for specified days (deducts days * amount from prepay), reduces durationDays and prepayAmount.
     *      Distributes accrued fees. After the due date it also charges the
     *      late fee on the principal it retires ({LibVaipakam.lateFeeOnPrincipal}),
     *      split like interest; the rest of the principal keeps its own.
     *      Checks post-HF >= min. Reverts if insufficient or past grace.
     *      Emits PartialRepaid.
     *      ERC20: callable by anyone not on the lender side (#3779); NFT rental: the renter only.
     *      Open during a global pause (#668 / #935, owner decision D2):
     *      a borrower can always lower their risk, so this route carries no
     *      `whenNotPaused`. Per-asset pause rules, the reentrancy guard and
     *      the sanctions rule still apply, and the grace deadline it checks
     *      is the effective one ({LibLoanClock}), which the pause extends.
     * @param loanId The loan ID.
     * @param partialAmount The partial principal (ERC20) or days (NFT) to repay.
     */
    function repayPartial(
        uint256 loanId,
        uint256 partialAmount
    ) external nonReentrant {
        // T-090 v1.1 (#389) §5.8 — partial repay still pulls from
        // `loan.borrower`'s vault; block while a v1.1 commit is live.
        LibVaipakam.assertNoLiveIntentCommit(loanId);
        // #2407 — refused while a live refinance request targets the loan.
        LibRefinanceRequest.assertNone(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // #594 — repayPartial is BOTH-SIDE: the ERC-20 partial path pays
        // `partialAmount + lenderShare` directly to `loan.lender`, so a
        // transferred lender NFT mis-routes unless the lender side also
        // consolidates. Run before `requireBorrower` (stored-anchor auth) so it
        // sees the consolidated holder. Skip-not-block.
        // Both sides in one self-call to ConsolidationFacet (same order, same
        // Tier2CloseOut rule), which inlines the orchestrator once (#658).
        _consolidateBothSides(loanId);
        // #3779 — an ERC-20 part repayment is open to the same payers as a
        // full one: anyone not on the lender's side, a payer other than the
        // borrower position's holder screened. A rental's fees come from the
        // renter's own prepaid amount, so only the renter settles it.
        // #4211 — a vault-paid part repayment is the same body, bound to the
        // payer whose own free vault balance pays (VaultRepayFacet, ERC-20
        // loans only).
        (address payer, uint8 source) = _takeBoundPayer(loanId);
        if (payer == address(0)) payer = msg.sender;
        if (loan.assetType == LibVaipakam.AssetType.ERC20) LibAuth.requireRepaymentPayer(loan, payer);
        else LibAuth.requireBorrower(loan);
        if (loan.status != LibVaipakam.LoanStatus.Active)
            revert InvalidLoanStatus();
        // Lender-opt-in gate. The flag was snapshotted onto the loan
        // at init from `Offer.allowsPartialRepay` — see
        // {LibVaipakam.Offer.allowsPartialRepay} for the consent
        // mechanism on each offer side. Default-false: a loan with
        // no explicit opt-in cannot be partial-repaid.
        if (!loan.allowsPartialRepay) revert PartialRepayNotAllowed();
        if (partialAmount == 0) revert InsufficientPartialAmount();
        // #956 (Codex #978) — the asset-level minimum-partial floor is denominated
        // in ERC-20 principal units (`loan.principal * bps`). For an NFT rental
        // `partialAmount` is a DAY count while `loan.principal` is the daily fee in
        // token base units, so applying the floor there would compare days against
        // token units and wrongly revert legitimate rental-day reductions. Scope
        // the floor to ERC-20 loans; the NFT-rental path below has its own
        // day-based validation. (SwapToRepayPartialFacet needs no such guard — its
        // `partialPrincipal` is always a swapped token amount.)
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            uint256 minPartial = (loan.principal *
                s.assetRiskParams[loan.principalAsset].minPartialBps) /
                LibVaipakam.BASIS_POINTS;
            if (partialAmount < minPartial) revert InsufficientPartialAmount();
        }

        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (block.timestamp > graceEnd) revert RepaymentPastGracePeriod();

        // Pass-2 A2 (#1190) — capture the PRE-partial health factor for the
        // monotonicity gate at the end. Only liquid-on-both-legs loans carry an
        // HF (illiquid/NFT-rental legs have none), matching the post-repay gate.
        //
        // #3410 — not inside a sequencer outage or its recovery window. The
        // price read refuses there, and the grace end that fell inside the
        // window has moved to the window's end so the borrower can still repay
        // in full or in part. The gate is defensive only: a partial lowers the
        // debt and leaves the collateral where it is, so it raises the HF at
        // any price, and its verdict never depends on the price it cannot
        // read. Skipping it while the read refuses keeps the repayment the
        // window exists for open; everywhere else the gate runs as before.
        bool hfGated = loan.collateralLiquidity == LibVaipakam.LiquidityStatus.Liquid &&
            loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid &&
            !LibLoanClock.inOutageWindow();
        uint256 hfBefore;
        if (hfGated) {
            hfBefore = abi.decode(
                LibFacet.crossFacetStaticCall(
                    abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
                    HealthFactorCalculationFailed.selector
                ),
                (uint256)
            );
        }

        uint256 accrued;
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            // ERC20: Accrued to now + partial principal.
            // Pass-2 A3 (#1191) — CREDIT any periodic-settled interest so the
            // partial charges only the UNSETTLED accrual. On a periodic-cadence
            // loan an auto-liquidated period credits `interestSettled` while the
            // accrual clock keeps running from the segment start, so the raw
            // `accruedInterestToTime` gross would RE-charge the already-settled
            // days (the audit's M1). `creditSettledInterest` nets it out; the
            // stale `interestSettled` is then zeroed at the clock reset below
            // (mirrors PrecloseFacet / RiskFacet's #915 credit+zero).
            // #3779 — the segment's gross, kept for the one restart writer
            // below ({LibInterestLedger.restartAccrual}), which nets it the
            // same way.
            uint256 segmentGross = LibEntitlement.accruedInterestToTime(loan, block.timestamp);
            (accrued, ) = LibEntitlement.splitSettledInterest(loan, segmentGross);
            // Past the due date, the late fee on the principal this payment
            // retires, by the one late-fee rule: retiring the principal in
            // parts owes what retiring it whole would. Booked as interest
            // from here on (the treasury's ordinary share, seller claims
            // first, the lender's yield-fee discount); the principal left
            // keeps its own fee for its own repayment.
            uint256 lateFee = LibVaipakam.lateFeeOnPrincipal(loan, partialAmount, block.timestamp);
            accrued += lateFee;
            (uint256 treasuryShare, uint256 lenderShare) = LibEntitlement.splitTreasury(
                loan,
                accrued
            );

            // #1383 — honor the lender Full/hold discount (§F2 / #1354) for the
            // CURRENT lender-NFT holder (this partial path does NOT reliably
            // consolidate `loan.lender`). The shift is treasury→lender; the
            // lender payout below reads the increased `lenderShare` and the
            // treasury transfer the reduced `treasuryShare`. Dark until cut-over.
            {
                (uint256 lenderExtra, uint256 newTreasury) = _hostResolveLenderYieldFee(
                    loan.id,
                    LibPositionNFT.ownerOf(loan.lenderTokenId),
                    accrued,
                    treasuryShare
                );
                if (lenderExtra > 0) {
                    lenderShare += lenderExtra;
                    treasuryShare = newTreasury;
                }
            }

            // #921 item 3 — reject a "partial" that would retire the FULL
            // remaining principal (`>=`, not just overshoot). This path only
            // decrements `loan.principal`; it runs no settlement / collateral
            // release / NFT burn, so `partialAmount == loan.principal` would
            // leave the loan Active at principal 0 (a zombie) until a separate
            // `repayLoan`. Force full retirement through `repayLoan`.
            if (partialAmount >= loan.principal)
                revert PartialWouldRetireFullPrincipal();

            // #3629 — hold accrued + partial for the lender position: from the
            // payer into the STORED `loan.lender`'s vault, on the loan's held
            // ledger, reserved, for the position holder's claim
            // (`ClaimFacet.claimHeldForLender`, or the final lender claim).
            // Nothing is paid to a wallet. The held balance follows the
            // position, so a stale `loan.lender` (consolidation skipped, #659)
            // only names the custody vault: the claim pays whoever holds the
            // lender token then. Hosted on `EncumbranceMutateFacet` for size.
            // #4211 — a vault-paid part repayment moves the same two legs out
            // of the payer's own free vault balance, through one host.
            ITreasuryFeeHost.FeeBasis memory basis =
                LibFeeFloor.interest(accrued, LibVaipakam.effectiveTreasuryFeeBps(loan));
            if (source == LibRepaymentPayer.FROM_VAULT) {
                LibFacet.crossFacetCall(
                    abi.encodeCall(
                        VaultRepayFacet.payPartialFromVault,
                        (loan.id, payer, partialAmount + lenderShare, accrued, lenderShare, treasuryShare, basis)
                    ),
                    bytes4(0)
                );
            } else {
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.holdActiveLenderFromPayer.selector,
                        loan.id,
                        payer,
                        loan.principalAsset,
                        partialAmount + lenderShare,
                        // #1209 / #1808 — the interest in the payout: open seller
                        // claims are paid out of it before the holder.
                        accrued,
                        lenderShare
                    ),
                    bytes4(0)
                );
                // #1383 — a yield-fee discount can drive `treasuryShare` to 0 on the
                // VPFI-payment path; the shared pull is a no-op at zero.
                // #1281-011 — and it refuses a short arrival by name.
                LibFacet.transferFromPayerToTreasury(payer, loan.principalAsset, treasuryShare, basis);
            }

            // #1808 — through the ledger's single writer (checkpoint first).
            // `partialAmount < loan.principal` is pinned above.
            LibInterestLedger.reducePrincipal(s, loan, partialAmount, partialAmount);
            // #408 / #641 / #3169 — the accrual restarts at now on the reduced
            // principal; the full-term minimum runs from that restart to the
            // term's end ({LibLoanClock.minimumInterestSeconds}), and the term
            // tuple (maturity, grace) is left untouched.
            //
            // #3779 — the one accrual restart: the new segment starts now on
            // the reduced principal (the term tuple is untouched, #641), and
            // the settled interest beyond this segment's gross (a forced sale
            // or a payment ahead of the accrual) is carried into it, never
            // forfeited and never netted twice (#1191, #1229).
            LibInterestLedger.restartAccrual(loan, segmentGross);

            // §3.10 — accrual clock reset right above (loan.interestAccrualStart
            // = block.timestamp), so accruedInterest at emit is 0.
            emit PartialRepaid(loanId, payer, partialAmount, loan.principal, /* accruedInterest */ 0);
            if (lateFee != 0) {
                emit PartialRepayLateFee(
                    loanId, partialAmount, lateFee, LibLoanClock.lateFeeStart(loan, block.timestamp)
                );
            }

            // T-034 §4.5 / #3779 — every period that is over and now has
            // nothing short closes inline (the one close rule,
            // {LibPeriodicInterest.closeCoveredPeriods}).
            LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true);
        } else {
            // NFT: Deduct for partialDays (partialAmount = days)
            // Pass-2 D1 (#1188) — bound by REMAINING days, not the (now
            // immutable) `durationDays` term. `durationDays` is the fixed
            // maturity; remaining = term − days already consumed (tracked by
            // `lastDeductTime`).
            if (partialAmount > LibVaipakam.remainingRentalDays(loan))
                revert InsufficientPartialAmount();

            accrued = loan.principal * partialAmount; // Daily fee * days

            if (accrued > loan.prepayAmount) revert InsufficientPrepay();

            (uint256 treasuryShare, uint256 lenderShare) = LibEntitlement.splitTreasury(
                loan,
                accrued
            );

            // #1383 — honor the lender Full/hold discount for the CURRENT
            // lender-NFT holder (rentals skip the eager consolidation, so
            // `loan.lender` can be stale). Shift is treasury→lender.
            {
                (uint256 lenderExtra, uint256 newTreasury) = _hostResolveLenderYieldFee(
                    loan.id,
                    LibPositionNFT.ownerOf(loan.lenderTokenId),
                    accrued,
                    treasuryShare
                );
                if (lenderExtra > 0) {
                    lenderShare += lenderExtra;
                    treasuryShare = newTreasury;
                }
            }

            // #569 D-1 (2026-06-13) — NFT rentals carry no collateral
            // lien (the prepay pool is drained by this very mechanism,
            // not protected by a lien), so no decrement here.

            // #3629 — the lender's prepay share moves from the STORED
            // `loan.borrower`'s vault (where the rental prepay lives; after a
            // protected-account replacement `msg.sender` is the manager, whose
            // vault holds none of it) into the STORED `loan.lender`'s vault,
            // held for the lender position's claim. The host arms the from-side
            // move-out exemption so a borrower flagged after init can still
            // service the partial rental (Tier-2 stays open).
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    EncumbranceMutateFacet.holdActiveLenderFromVault.selector,
                    loan.id,
                    loan.borrower,
                    loan.prepayAsset,
                    lenderShare
                ),
                bytes4(0)
            );

            // #821 (Codex #832 r3 P1) — the treasury deduction also pulls the
            // prepay from the payer's own vault; arm the move-out exemption so a
            // borrower flagged after init can still service the partial rental.
            // #1383 — a yield-fee discount can drive `treasuryShare` to 0 on the
            // VPFI-payment path; the fee leg skips a zero amount.
            LibSanctionedLock.beginMoveOut(LibVaipakam.storageSlot(), loan.borrower);
            // #2440 — the treasury accrues what reached it.
            LibFacet.vaultFeeToTreasury(loan.borrower, loan.prepayAsset, treasuryShare);
            LibSanctionedLock.endMoveOut(LibVaipakam.storageSlot());

            // Pass-2 D1 (#1188) — keep `durationDays` immutable (fixed
            // maturity); advance `lastDeductTime` by the days paid so
            // `remainingRentalDays` and consumed-days derivations stay exact,
            // mirroring `autoDeductDaily`'s per-day advance.
            unchecked {
                loan.prepayAmount -= accrued;
                loan.lastDeductTime += uint64(partialAmount * LibVaipakam.ONE_DAY);
            }

            // Update renter expires. With `durationDays` immutable this is the
            // origination maturity (no longer shrinks) — the #893 join. Not
            // moved by a pause (#668 / #935): rent is charged by elapsed day,
            // so the prepaid use ends on the original schedule
            // ({RepayPeriodicFacet.autoDeductDaily}).
            uint64 newExpires = uint64(LibLoanClock.originalMaturity(loan));
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    VaultFactoryFacet.vaultSetRentalUser.selector,
                    loan.id,
                    // The borrower position's holder, as at origination
                    // (#3744), not a manager calling for it.
                    LibPositionNFT.ownerOf(loan.borrowerTokenId),
                    newExpires
                ),
                NFTRenterUpdateFailed.selector
            );

            // NFT-rental partial repay: the third slot reuses `newPrincipal`
            // to carry the remaining duration in days (no ERC-20 principal
            // exists here). accruedInterest is N/A for rentals — emitted as 0.
            // Pass-2 D1 (#1188) — `durationDays` is now the immutable term, so
            // report the DERIVED remaining rental days as the post-partial
            // "newPrincipal" value (event consumers mirror this for remaining
            // duration; the immutable term would mislead them).
            emit PartialRepaid(
                loanId,
                msg.sender,
                partialAmount,
                LibVaipakam.remainingRentalDays(loan),
                /* accruedInterest */ 0
            );
        }

        if (hfGated) {
            // Pass-2 A2 (#1190) — MONOTONICITY gate, not an admission floor. The
            // old check reverted unless post-repay HF >= the 1.5 ADMISSION floor,
            // which was INVERTED: a partial reduces principal + resets accrued
            // interest with collateral still liened, so HF strictly improves —
            // the floor could only bind when the loan was already sub-1.5 and the
            // partial didn't fully restore it, blocking exactly the deleveraging
            // the lender most wants (HF 1.2 → a partial lifting it to 1.4 would
            // revert). Spec §1161-1164 grants partial repayment with no
            // post-payment HF condition; §1362's directional rule is "strictly
            // improve HF", never re-admit at 1.5. So assert only that the partial
            // does not WORSEN HF (defensive; it never should in practice).
            uint256 hfAfter = abi.decode(
                LibFacet.crossFacetStaticCall(
                    abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
                    HealthFactorCalculationFailed.selector
                ),
                (uint256)
            );
            if (hfAfter < hfBefore) revert PartialRepayWorsensHealthFactor(hfBefore, hfAfter);
        }
    }

    /**
     * @notice View function to calculate the repayment amount for a loan.
     * @dev Includes principal, configured interest (per-loan flag), and late fees (if applicable).
     *      For an NFT rental the rent owed is drawn from the borrower's vaulted
     *      prepayment at `repayLoan` and is not part of this figure; only the
     *      rental late fee is quoted (#901).
     * @param loanId The loan ID.
     * @return totalDue The total repayment amount (principal + interest + lateFee for ERC20;
     *         for an NFT rental, the rental late fee alone, zero before maturity).
     */
    function calculateRepaymentAmount(
        uint256 loanId
    ) external view returns (uint256 totalDue) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // #1000 (S2, Codex #1069) — a FallbackPending loan is now curable by full
        // repayment (past grace), so the quote view must price it too; frontends
        // and keepers set the borrower's approval/amount from this view, and a
        // 0 quote would under-approve and brick the cure. The settlement math
        // below (settlementInterestNet + late fee) is identical for the cure.
        if (
            loan.status != LibVaipakam.LoanStatus.Active &&
            loan.status != LibVaipakam.LoanStatus.FallbackPending
        ) return 0;

        uint256 endTime = LibLoanClock.maturity(loan);

        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            // #408 / #410 / #413 (2026-06-12) — route through the
            // unified `settlementInterestNet` so this view matches
            // what `LibSettlement.computeRepayment` charges at
            // actual settlement. Pre-fix this branch used the bare
            // `fullTermInterest` (capped at duration → blocked grace
            // accrual) AND ignored `interestSettled` (over-charged
            // after partial-repay / periodic). Both bugs collapse
            // here too — the view must agree with the settler.
            totalDue = loan.principal + LibEntitlement.settlementInterestNet(
                loan,
                block.timestamp
            );
        }
        // NFT rental (#901): the rent owed is drawn from the vaulted
        // prepayment inside `repayLoan` and never from the wallet, so it is
        // not part of this figure. This branch used to compute it into a local
        // nothing read: a second copy of the settler's rule, carrying the same
        // uncapped-days defect. It is gone, so the settler is the one place
        // the rule lives.

        // Late fee if past endTime. #998 S8 (#1004) — the rental branch quotes
        // the whole-term rental fee (#3170) so this preview matches what
        // `repayLoan` charges at settlement (else a late-rental preview would
        // under-quote the fee).
        uint256 lateFee = 0;
        if (block.timestamp > endTime) {
            lateFee = loan.assetType == LibVaipakam.AssetType.ERC20
                ? LibVaipakam.calculateLateFee(loanId)
                : LibVaipakam.calculateRentalLateFee(loanId);
        }

        totalDue += lateFee;
    }

    /// @dev #1383 — resolve the lender yield-fee discount for `settlingLender`
    ///      via the `VPFIDiscountFacet` host (delivery bytecode stays off this
    ///      at-EIP-170 facet). `repayPartial` does NOT reliably consolidate
    ///      `loan.lender` (the #597 `heldForLender` exclusion), so its call
    ///      sites pass the CURRENT `ownerOf(lenderTokenId)`. Returns the deltas
    ///      to fold in (`lenderShare += lenderExtra; treasuryShare = newTreasury`).
    function _hostResolveLenderYieldFee(
        uint256 loanId,
        address settlingLender,
        uint256 interestForQuote,
        uint256 treasuryShare
    ) private returns (uint256 lenderExtra, uint256 newTreasury) {
        // #1383 — short-circuit the ineligible/dark case with an INLINED
        // eligibility read (`consent OR Full`, no cross-facet routing) before
        // the host call. This keeps the resolve a strict no-op for every
        // unstamped/no-consent loan — including test diamonds that don't cut
        // `VPFIDiscountFacet` — and only routes to the host when a discount can
        // actually apply.
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (
            treasuryShare == 0 ||
            !LibVPFIDiscount.lenderYieldFeeEligible(loan, settlingLender)
        ) {
            return (0, treasuryShare);
        }
        bytes memory ret = LibFacet.crossFacetCallReturn(
            abi.encodeWithSelector(
                VPFIDiscountFacet.resolveLenderYieldFeeFor.selector,
                loanId,
                settlingLender,
                interestForQuote,
                treasuryShare
            ),
            bytes4(0)
        );
        (lenderExtra, newTreasury, ) = abi.decode(ret, (uint256, uint256, uint256));
    }

    /// @dev Consolidate both sides to their current holders, by one self-call
    ///      to ConsolidationFacet (#658), only when a position token has
    ///      moved: with both holders still the stored parties the close-out
    ///      consolidation changes nothing (it returns AlreadyConsolidated, or
    ///      Skipped for a flagged holder), so the call is skipped.
    /// @dev The payer and source a Diamond self-call bound to this
    ///      repayment ({LibRepaymentPayer}), or zeros for any other caller:
    ///      the caller pays from its wallet.
    function _takeBoundPayer(uint256 loanId) private returns (address payer, uint8 source) {
        if (msg.sender == address(this)) return LibRepaymentPayer.take(loanId);
    }

    function _consolidateBothSides(uint256 loanId) private {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (
            LibPositionNFT.holderOrZero(loan.lenderTokenId) != loan.lender
                || LibPositionNFT.holderOrZero(loan.borrowerTokenId) != loan.borrower
        ) {
            LibFacet.crossFacetCall(
                abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
            );
        }
    }
}
